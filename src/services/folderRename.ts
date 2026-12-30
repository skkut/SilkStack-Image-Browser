/**
 * Pure folder-rename planning.
 *
 * Image identity is path-derived (`{root}::{relativePath}`) and the metadata
 * cache keys both its file (`{root}-{recursive|flat}.json`) and every record
 * (`{root}::{name}`) by the same paths. Renaming a folder therefore has to
 * re-map identities for every image under it — but it must NOT re-parse or
 * re-run AI processing, because the bytes on disk did not change.
 *
 * Everything in this module is pure so the mapping rules can be tested
 * without Electron, IndexedDB, or the store:
 *   - `buildFolderRenamePlan` turns the current store snapshot into the
 *     relocation moves + per-cache rewrite descriptors;
 *   - `remapPathKey` / `rekeyPathSet` / `rekeyFolderPreferences` move the
 *     path-keyed folders settings (selection, exclusions, emoji, scan flag).
 *
 * The orchestration that touches disk/IPC/store lives in
 * folderRenameService.ts.
 */

import {
  getImageAbsolutePath,
  joinPathPreservingCase,
  normalizePath,
} from '../utils/pathUtils';
import { buildCacheId, relativePathPreservingCase } from './imageRelocation';
import type {
  Directory,
  FolderCacheRelocation,
  ImageRelocationMove,
  IndexedImage,
} from '../types';
import type { FolderPreference } from './folderPreferencesStorage';
import {
  normalizeFolderName,
  validateFolderName,
} from '../../electron/folderRenameRules.mjs';

export { normalizeFolderName, validateFolderName };

const TRAILING_SEPARATORS = /[\\/]+$/;

/** Strip trailing separators but keep filesystem roots (`/`, `C:\`). */
export function stripTrailingSeparators(value: string): string {
  if (!value) return value;
  if (value === '/' || /^[A-Za-z]:[\\/]$/.test(value)) return value;
  let out = value;
  while (out.length > 1 && TRAILING_SEPARATORS.test(out)) {
    out = out.slice(0, -1);
  }
  return out || value;
}

/** Last path segment of a folder path (works with `/` and `\`). */
export function folderDisplayName(folderPath: string): string {
  const trimmed = stripTrailingSeparators(folderPath);
  const parts = trimmed.split(/[/\\]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : trimmed;
}

/** Parent directory of a folder path, keeping the original separator style. */
export function parentFolderPath(folderPath: string): string {
  const trimmed = stripTrailingSeparators(folderPath);
  const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (lastSlash < 0) return '';
  if (lastSlash === 0) return trimmed[0];
  const parent = trimmed.slice(0, lastSlash);
  if (/^[A-Za-z]:$/.test(parent)) return `${parent}\\`;
  return parent;
}

export interface FolderRenameDirectoryUpdate {
  directoryId: string;
  newId: string;
  newPath: string;
  newName: string;
}

export interface FolderRenamePlan {
  moves: ImageRelocationMove[];
  folderCaches: FolderCacheRelocation[];
  directoryUpdates: FolderRenameDirectoryUpdate[];
  /**
   * Every root whose state can be affected: roots whose path changes, and
   * roots that merely contain the renamed subfolder. Watchers for these are
   * paused around the rename, and image paths shift inside all of them.
   */
  affectedDirectoryIds: string[];
}

export interface BuildFolderRenamePlanInput {
  images: IndexedImage[];
  directories: Directory[];
  oldFolderPath: string;
  newFolderPath: string;
  /** scanSubfolders preference per root, keyed by normalizePath(rootPath). */
  scanSubfoldersByRoot: Map<string, boolean>;
}

interface RootRenameInfo {
  oldDir: Directory;
  newId: string;
  newPath: string;
  newName: string;
}

interface ContainingRootInfo {
  oldDir: Directory;
  /** Root-relative path of the old/new folder, forward slashes. */
  oldRel: string;
  newRel: string;
}

const CACHE_VARIANTS = ['recursive', 'flat'] as const;

/**
 * Plan every identity change for renaming `oldFolderPath` to `newFolderPath`.
 *
 * Handles both cases the library can present:
 *  - the renamed folder IS a library root (or an ancestor of nested roots):
 *    those roots' paths/ids change and every image in them gets a new
 *    `root::name` id while keeping its relative name;
 *  - the renamed folder is a SUBFOLDER of one or more roots: the root stays,
 *    and only images under that prefix get a new relative path/id.
 * Overlapping roots are handled per image via the image's own `directoryId`.
 */
export function buildFolderRenamePlan(
  input: BuildFolderRenamePlanInput,
): FolderRenamePlan {
  const oldClean = stripTrailingSeparators(input.oldFolderPath);
  const newClean = stripTrailingSeparators(input.newFolderPath);
  const oldNorm = normalizePath(oldClean);
  const newNorm = normalizePath(newClean);

  const moves: ImageRelocationMove[] = [];
  const folderCaches: FolderCacheRelocation[] = [];
  const directoryUpdates: FolderRenameDirectoryUpdate[] = [];
  const affectedDirectoryIds = new Set<string>();
  const rootRenames = new Map<string, RootRenameInfo>();
  const containingRoots = new Map<string, ContainingRootInfo>();

  if (!oldNorm || !newNorm || oldClean === newClean) {
    return { moves, folderCaches, directoryUpdates, affectedDirectoryIds: [] };
  }

  const isSameOrDescendant = (pathNorm: string, ancestorNorm: string) =>
    pathNorm === ancestorNorm || pathNorm.startsWith(`${ancestorNorm}/`);

  for (const dir of input.directories) {
    const dirClean = stripTrailingSeparators(dir.path);
    const dirNorm = normalizePath(dirClean);
    if (!dirNorm) continue;

    if (isSameOrDescendant(dirNorm, oldNorm)) {
      // The root itself (or a nested root inside it) moves with the folder.
      const suffix = dirClean.slice(oldClean.length);
      const newDirPath = newClean + suffix;
      const newDirName = folderDisplayName(newDirPath);
      const isPathId = normalizePath(dir.id) === dirNorm;
      const newId = isPathId ? newDirPath : dir.id;

      directoryUpdates.push({
        directoryId: dir.id,
        newId,
        newPath: newDirPath,
        newName: newDirName,
      });
      affectedDirectoryIds.add(dir.id);
      rootRenames.set(dir.id, {
        oldDir: dir,
        newId,
        newPath: newDirPath,
        newName: newDirName,
      });

      for (const variant of CACHE_VARIANTS) {
        folderCaches.push({
          sourceCacheId: `${dirClean}-${variant}`,
          targetCacheId: `${newDirPath}-${variant}`,
          targetDirectoryPath: newDirPath,
          targetDirectoryName: newDirName,
          oldIdPrefix: `${dir.id}::`,
          newIdPrefix: `${newId}::`,
          oldNamePrefix: '',
          newNamePrefix: '',
        });
      }
      continue;
    }

    if (oldNorm.startsWith(`${dirNorm}/`)) {
      // Renamed subfolder lives inside this root.
      const oldRel = relativePathPreservingCase(dir.path, oldClean);
      const newRel = relativePathPreservingCase(dir.path, newClean);
      affectedDirectoryIds.add(dir.id);
      containingRoots.set(dir.id, { oldDir: dir, oldRel, newRel });

      for (const variant of CACHE_VARIANTS) {
        folderCaches.push({
          sourceCacheId: `${dirClean}-${variant}`,
          targetCacheId: `${dirClean}-${variant}`,
          targetDirectoryPath: dir.path,
          targetDirectoryName: dir.name,
          oldIdPrefix: `${dir.id}::`,
          newIdPrefix: `${dir.id}::`,
          oldNamePrefix: oldRel,
          newNamePrefix: newRel,
        });
      }
    }
  }

  if (rootRenames.size === 0 && containingRoots.size === 0) {
    return { moves, folderCaches, directoryUpdates, affectedDirectoryIds: [] };
  }

  const dirById = new Map<string, Directory>();
  const dirByNormId = new Map<string, Directory>();
  for (const dir of input.directories) {
    dirById.set(dir.id, dir);
    dirByNormId.set(normalizePath(dir.id), dir);
  }

  for (const image of input.images) {
    const directoryId = image.directoryId || '';
    const dir =
      dirById.get(directoryId) || dirByNormId.get(normalizePath(directoryId));
    if (!dir) continue;

    const rootRename = rootRenames.get(dir.id);
    const containing = containingRoots.get(dir.id);
    if (!rootRename && !containing) continue;

    let newName = image.name;
    let newRootId = dir.id;
    let newRootName = dir.name;
    let newRootPath = dir.path;
    let sourceCacheId: string | undefined;
    let targetCacheId: string | undefined;

    if (rootRename) {
      const scan = input.scanSubfoldersByRoot.get(normalizePath(dir.path)) ?? false;
      newRootId = rootRename.newId;
      newRootName = rootRename.newName;
      newRootPath = rootRename.newPath;
      sourceCacheId = buildCacheId(dir.path, scan);
      targetCacheId = buildCacheId(rootRename.newPath, scan);
    } else if (containing) {
      const scan = input.scanSubfoldersByRoot.get(normalizePath(dir.path)) ?? false;
      const nameNorm = normalizePath(image.name);
      const oldRelNorm = normalizePath(containing.oldRel);
      if (nameNorm === oldRelNorm) {
        newName = containing.newRel;
      } else if (nameNorm.startsWith(`${oldRelNorm}/`)) {
        newName = `${containing.newRel}${image.name.slice(containing.oldRel.length)}`;
      } else {
        continue;
      }
      sourceCacheId = buildCacheId(dir.path, scan);
      targetCacheId = sourceCacheId;
    }

    const oldImageId = image.id;
    const newImageId = `${newRootId}::${newName}`;
    if (oldImageId === newImageId && image.name === newName) continue;

    const oldAbsolutePath = getImageAbsolutePath(image, dir.path);
    const newAbsolutePath = joinPathPreservingCase(newRootPath, newName);

    moves.push({
      oldImageId,
      newImageId,
      oldName: image.name,
      newName,
      oldAbsolutePath,
      newAbsolutePath,
      oldLastModified: image.lastModified,
      newLastModified: image.lastModified,
      targetRootId: newRootId,
      targetRootName: newRootName,
      sourceCacheId,
      targetCacheId,
    });
  }

  return {
    moves,
    folderCaches,
    directoryUpdates,
    affectedDirectoryIds: Array.from(affectedDirectoryIds),
  };
}

/**
 * Map a path-keyed folder setting (selection, exclusion, preference) through
 * a folder rename. Returns the normalized new key, or `null` when the path is
 * outside the renamed folder and should be left alone.
 */
export function remapPathKey(
  path: string,
  oldFolderPath: string,
  newFolderPath: string,
): string | null {
  const oldNorm = normalizePath(stripTrailingSeparators(oldFolderPath));
  const newNorm = normalizePath(stripTrailingSeparators(newFolderPath));
  const pathNorm = normalizePath(path);
  if (!oldNorm || !newNorm || !pathNorm) return null;
  if (pathNorm === oldNorm) return newNorm;
  if (pathNorm.startsWith(`${oldNorm}/`)) {
    return `${newNorm}${pathNorm.slice(oldNorm.length)}`;
  }
  return null;
}

export interface FolderPreferenceRekey {
  preferences: Map<string, FolderPreference>;
  /** Preferences whose key/path changed — persist these, deleting oldKey. */
  changed: Array<{ oldKey: string; pref: FolderPreference }>;
}

/** Re-key folder preferences (emoji, scanSubfolders) under a renamed folder. */
export function rekeyFolderPreferences(
  preferences: Map<string, FolderPreference>,
  oldFolderPath: string,
  newFolderPath: string,
): FolderPreferenceRekey {
  const next = new Map<string, FolderPreference>();
  const changed: Array<{ oldKey: string; pref: FolderPreference }> = [];

  for (const [key, pref] of preferences) {
    const mapped =
      remapPathKey(pref.path || key, oldFolderPath, newFolderPath) ??
      remapPathKey(key, oldFolderPath, newFolderPath);

    if (!mapped) {
      next.set(key, pref);
      continue;
    }

    const newKey = normalizePath(mapped);
    const newPref: FolderPreference = { ...pref, path: newKey };
    next.set(newKey, newPref);
    if (newKey !== key || newPref.path !== pref.path) {
      changed.push({ oldKey: key, pref: newPref });
    }
  }

  return { preferences: next, changed };
}

/** Re-key a normalized folder-path Set (selected or excluded folders). */
export function rekeyPathSet(
  entries: ReadonlySet<string>,
  oldFolderPath: string,
  newFolderPath: string,
): { values: Set<string>; changed: boolean } {
  const values = new Set<string>();
  let changed = false;
  for (const entry of entries) {
    const mapped = remapPathKey(entry, oldFolderPath, newFolderPath);
    if (!mapped) {
      values.add(entry);
      continue;
    }
    const normalized = normalizePath(mapped);
    if (normalized !== entry) changed = true;
    values.add(normalized);
  }
  return { values, changed };
}
