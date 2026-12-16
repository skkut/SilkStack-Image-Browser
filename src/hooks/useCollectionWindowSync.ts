import { useEffect, useRef, useState } from 'react';
import type { CollectionKind } from '../types';
import { useImageStore } from '../store/useImageStore';
import { buildCollectionWindowPayload } from '../services/collectionWindowService';
import { createFolderVisibilityPredicate } from '../utils/folderVisibility';

/**
 * Keep popped-out Album / Lens windows in step with the library.
 *
 * The child renderer holds a snapshot and no library store. This hook lives
 * in the main window, tracks which collection windows are open, and pushes a
 * fresh payload whenever either the library changes (images, folder context)
 * or the shared album/Lens databases change (membership, matching, renames).
 * Membership is read from the collection storage, so a photo added/removed in
 * the main window — or removed in the child — reaches the other window.
 */

const PUSH_DEBOUNCE_MS = 400;

interface CollectionStorageModule {
  listAlbumItems?: (albumId: string) => Promise<Array<{ imageId: string }>>;
  getAlbum?: (
    albumId: string,
  ) => Promise<{ name?: string; description?: string | null } | null>;
  listLensItems?: (lensId: string) => Promise<Array<{ imageId: string }>>;
  getLens?: (lensId: string) => Promise<{ name?: string } | null>;
  subscribeAlbums?: (listener: () => void) => () => void;
  subscribeLenses?: (listener: () => void) => () => void;
}

interface OpenCollectionWindow {
  kind: CollectionKind;
  collectionId: string;
}

let modulePromise: Promise<CollectionStorageModule | null> | null = null;

/** Mock/test namespaces are proxies that throw on unknown exports. */
function safeExport<K extends keyof CollectionStorageModule>(
  module: CollectionStorageModule,
  key: K,
): CollectionStorageModule[K] | undefined {
  try {
    return module[key];
  } catch {
    return undefined;
  }
}

function loadCollectionStorageModule(): Promise<CollectionStorageModule | null> {
  if (!import.meta.env.VITE_AI_FEATURES_AVAILABLE) return Promise.resolve(null);
  if (!modulePromise) {
    modulePromise = import('@ai-images-browser/ai-intelligence')
      .then((module) => module as unknown as CollectionStorageModule)
      .catch(() => null);
  }
  return modulePromise;
}

export function useCollectionWindowSync(): void {
  const images = useImageStore((state) => state.images);
  const directories = useImageStore((state) => state.directories);
  const selectedFolders = useImageStore((state) => state.selectedFolders);
  const excludedFolders = useImageStore((state) => state.excludedFolders);
  const includeSubfolders = useImageStore((state) => state.includeSubfolders);
  // Bumped by the album/Lens storage subscriptions below, so membership writes
  // that don't touch the image store still trigger a refresh.
  const [storageVersion, setStorageVersion] = useState(0);

  const openWindowsRef = useRef<Map<number, OpenCollectionWindow>>(new Map());
  const lastSentRef = useRef<Map<number, string>>(new Map());
  const lastLabelRef = useRef<Map<number, string>>(new Map());
  const generationRef = useRef(0);

  // ── Which collection windows are open ────────────────────────────────
  useEffect(() => {
    if (!window.electronAPI?.onCollectionWindowOpened) return;
    const api = window.electronAPI;

    const adopt = (
      windows: Array<{
        windowId: number;
        kind: CollectionKind;
        collectionId: string;
      }>,
    ) => {
      for (const { windowId, kind, collectionId } of windows) {
        if (collectionId && (kind === 'album' || kind === 'lens')) {
          openWindowsRef.current.set(windowId, { kind, collectionId });
        }
      }
    };

    const openList = api.getOpenCollectionWindows?.();
    if (openList) {
      void openList.then(adopt).catch(() => {});
    }

    const unsubscribeOpened = api.onCollectionWindowOpened(
      ({ windowId, kind, collectionId }) => {
        if (collectionId && (kind === 'album' || kind === 'lens')) {
          openWindowsRef.current.set(windowId, { kind, collectionId });
        }
      },
    );
    const unsubscribeClosed = api.onCollectionWindowClosed(({ windowId }) => {
      openWindowsRef.current.delete(windowId);
      lastSentRef.current.delete(windowId);
      lastLabelRef.current.delete(windowId);
    });

    return () => {
      unsubscribeOpened();
      unsubscribeClosed();
    };
  }, []);

  // ── Album / Lens storage changes ─────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    const unsubscribes: Array<() => void> = [];
    void loadCollectionStorageModule().then((module) => {
      if (!module || cancelled) return;
      const bump = () => setStorageVersion((version) => version + 1);
      const subscribeAlbums = safeExport(module, 'subscribeAlbums');
      const subscribeLenses = safeExport(module, 'subscribeLenses');
      if (subscribeAlbums) unsubscribes.push(subscribeAlbums(bump));
      if (subscribeLenses) unsubscribes.push(subscribeLenses(bump));
    });
    return () => {
      cancelled = true;
      unsubscribes.forEach((unsubscribe) => unsubscribe());
    };
  }, []);

  // ── Push refreshed membership ────────────────────────────────────────
  useEffect(() => {
    if (!window.electronAPI?.updateCollectionWindow) return;
    if (openWindowsRef.current.size === 0) return;

    const timer = setTimeout(() => {
      const api = window.electronAPI;
      if (!api?.updateCollectionWindow) return;
      const generation = ++generationRef.current;
      const isVisible = createFolderVisibilityPredicate({
        directories,
        selectedFolders,
        excludedFolders,
        includeSubfolders,
      });

      void (async () => {
        const module = await loadCollectionStorageModule();
        if (!module) return;

        for (const [windowId, identity] of Array.from(
          openWindowsRef.current.entries(),
        )) {
          if (generationRef.current !== generation) return;
          try {
            const listItems =
              identity.kind === 'album'
                ? safeExport(module, 'listAlbumItems')
                : safeExport(module, 'listLensItems');
            const getCollection =
              identity.kind === 'album'
                ? safeExport(module, 'getAlbum')
                : safeExport(module, 'getLens');
            const items = listItems
              ? await listItems(identity.collectionId)
              : [];
            if (generationRef.current !== generation) return;
            const collection = getCollection
              ? await getCollection(identity.collectionId)
              : null;

            const memberIds = new Set(items.map((item) => item.imageId));
            const visibleMembers = images.filter(
              (image) => memberIds.has(image.id) && isVisible(image),
            );
            const name =
              collection?.name ?? lastLabelRef.current.get(windowId) ?? '';
            const albumDescription =
              identity.kind === 'album' &&
              collection &&
              'description' in collection
                ? (collection as { description?: string | null }).description ?? ''
                : undefined;
            const payload = buildCollectionWindowPayload(
              identity.kind,
              identity.collectionId,
              name,
              visibleMembers,
              directories,
              albumDescription,
            );
            const signature = JSON.stringify(payload);
            if (lastSentRef.current.get(windowId) === signature) continue;

            lastSentRef.current.set(windowId, signature);
            lastLabelRef.current.set(windowId, name);
            api.updateCollectionWindow(windowId, payload);
          } catch (error) {
            console.warn(
              '[CollectionWindow] Failed to refresh a collection window:',
              error,
            );
          }
        }
      })();
    }, PUSH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [
    images,
    directories,
    selectedFolders,
    excludedFolders,
    includeSubfolders,
    storageVersion,
  ]);
}
