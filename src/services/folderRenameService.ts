/**
 * Orchestrates an in-app folder rename.
 *
 * A renamed folder must behave as a MOVE of every image it contains, not as
 * a delete + add: image ids are path-derived, so the app re-keys annotations,
 * vectors, album/lens membership, thumbnails and the metadata cache instead
 * of letting the watcher re-index them. The steps, in order:
 *
 *  1. validate the name and build a pre-rename plan (is the folder part of
 *     the library? which roots are affected?);
 *  2. pause the file watchers of every affected root — a folder rename makes
 *     the watcher report unlink(old)+add(new) for the whole subtree, and for a
 *     large folder that burst can outlive the relocation registry window;
 *  3. rename on disk via `rename-folder` (main also re-points its allow-list);
 *  4. relocate every path-derived record (`relocateImages` + the folder-level
 *     cache rewrite in main), then apply the folder-management mapping
 *     (root path/id, preferences, selections, exclusions, watcher storage);
 *  5. re-sync the allow-list and restart the paused watchers at their new
 *     paths.
 *
 * Nothing here re-parses a file or triggers the AI pipeline — the bytes did
 * not change.
 */

import { useImageStore } from '../store/useImageStore';
import { joinPathPreservingCase, normalizePath } from '../utils/pathUtils';
import {
  buildFolderRenamePlan,
  folderDisplayName,
  normalizeFolderName,
  parentFolderPath,
  stripTrailingSeparators,
  validateFolderName,
} from './folderRename';
import type { Directory } from '../types';

export interface RenameFolderResult {
  success: boolean;
  error?: string;
  oldPath?: string;
  newPath?: string;
  name?: string;
}

function planForPaths(oldFolderPath: string, newFolderPath: string) {
  const state = useImageStore.getState();
  const scanSubfoldersByRoot = new Map<string, boolean>();
  for (const directory of state.directories) {
    const key = normalizePath(directory.path);
    scanSubfoldersByRoot.set(
      key,
      state.folderPreferences.get(key)?.scanSubfolders ?? state.scanSubfolders,
    );
  }
  return buildFolderRenamePlan({
    images: state.images,
    directories: state.directories,
    oldFolderPath,
    newFolderPath,
    scanSubfoldersByRoot,
  });
}

export async function renameFolderInLibrary(
  oldFolderPath: string,
  rawNewName: string,
): Promise<RenameFolderResult> {
  const api =
    typeof window !== 'undefined'
      ? (window as unknown as { electronAPI?: typeof window.electronAPI }).electronAPI
      : undefined;
  if (!api || typeof api.renameFolder !== 'function') {
    return {
      success: false,
      error: 'Folder renaming is only available in the desktop app.',
    };
  }

  const validation = validateFolderName(rawNewName);
  if (!validation.valid) {
    return { success: false, error: validation.error };
  }
  const newName = normalizeFolderName(rawNewName);
  const oldName = folderDisplayName(oldFolderPath);
  if (newName === oldName) {
    return { success: true, oldPath: oldFolderPath, newPath: oldFolderPath, name: oldName };
  }

  const state = useImageStore.getState();
  if (state.indexingState === 'indexing' || state.indexingState === 'paused') {
    return {
      success: false,
      error: 'Wait for indexing to finish before renaming a folder.',
    };
  }

  const predictedNewPath = joinPathPreservingCase(
    parentFolderPath(oldFolderPath),
    newName,
  );
  const prePlan = planForPaths(oldFolderPath, predictedNewPath);
  if (prePlan.affectedDirectoryIds.length === 0) {
    return {
      success: false,
      error: 'This folder is not part of a library folder.',
    };
  }

  // 2. Pause watchers for every affected root. `stopWatching` is idempotent.
  const watchedRoots: Array<{ directoryId: string; path: string }> = [];
  for (const directoryId of prePlan.affectedDirectoryIds) {
    const directory = state.directories.find((d) => d.id === directoryId);
    if (!directory?.autoWatch) continue;
    watchedRoots.push({ directoryId: directory.id, path: directory.path });
  }
  for (const root of watchedRoots) {
    try {
      await api.stopWatchingDirectory({ directoryId: root.directoryId });
    } catch {
      // best effort — the rename itself must not be blocked by a watcher teardown
    }
  }

  const restartOldWatchers = async () => {
    for (const root of watchedRoots) {
      try {
        await api.startWatchingDirectory({
          directoryId: root.directoryId,
          dirPath: root.path,
        });
      } catch (error) {
        console.error(`Failed to restart watcher for ${root.path}:`, error);
      }
    }
  };

  // 3. Rename on disk.
  let renameResult: Awaited<ReturnType<typeof api.renameFolder>>;
  try {
    renameResult = await api.renameFolder(oldFolderPath, newName);
  } catch (error) {
    renameResult = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to rename folder.',
    };
  }
  if (!renameResult?.success) {
    await restartOldWatchers();
    return {
      success: false,
      error: renameResult?.error || 'Failed to rename folder.',
    };
  }

  const actualOldPath = stripTrailingSeparators(renameResult.oldPath || oldFolderPath);
  const actualNewPath = stripTrailingSeparators(
    renameResult.newPath || predictedNewPath,
  );

  // 4. Re-key every derived record, then apply the folder mapping.
  const plan = planForPaths(actualOldPath, actualNewPath);

  try {
    await useImageStore.getState().relocateImages(plan.moves, {
      folderCaches: plan.folderCaches,
    });
  } catch (error) {
    console.error('[FolderRename] Derived-data relocation failed:', error);
  }

  try {
    await useImageStore.getState().applyFolderRenameState(actualOldPath, actualNewPath);
  } catch (error) {
    console.error('[FolderRename] Failed to apply folder path mapping:', error);
  }

  // 5. Keep main's allow-list in sync (the rename handler already re-pointed
  //    it; this makes the two lists converge on the renderer's directory list)
  //    and restart the paused watchers at their mapped paths.
  const updatedDirectories = useImageStore.getState().directories;
  if (typeof api.updateAllowedPaths === 'function') {
    try {
      await api.updateAllowedPaths(updatedDirectories.map((d) => d.path));
    } catch (error) {
      console.warn('[FolderRename] updateAllowedPaths failed:', error);
    }
  }

  const directoryUpdates = new Map(
    plan.directoryUpdates.map((update) => [update.directoryId, update]),
  );
  for (const root of watchedRoots) {
    const update = directoryUpdates.get(root.directoryId);
    const mappedId = update?.newId ?? root.directoryId;
    const mappedDir = useImageStore
      .getState()
      .directories.find(
        (directory) =>
          directory.id === mappedId ||
          normalizePath(directory.id) === normalizePath(mappedId),
      ) as Directory | undefined;
    if (!mappedDir?.autoWatch) continue;
    try {
      await api.startWatchingDirectory({
        directoryId: mappedDir.id,
        dirPath: mappedDir.path,
      });
    } catch (error) {
      console.error(`Failed to restart watcher for ${mappedDir.path}:`, error);
    }
  }

  const finalName = folderDisplayName(actualNewPath);
  useImageStore.getState().setSuccess(`Renamed folder to "${finalName}".`);
  return {
    success: true,
    oldPath: actualOldPath,
    newPath: actualNewPath,
    name: finalName,
  };
}
