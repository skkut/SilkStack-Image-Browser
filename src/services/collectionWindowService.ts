import type {
  CollectionKind,
  CollectionWindowPayload,
  IndexedImage,
} from '../types';
import {
  collectDirectoryPaths,
  serializeStackImages,
} from './stackWindowService';

/**
 * Popping an Album or a Lens out into its own Electron window.
 *
 * Same contract as the stack window: the child renderer is a separate process
 * with an empty image store, so membership is resolved here and travels as a
 * snapshot of serialized images plus the directory-path map the child needs
 * for file operations and media URLs. The child reads membership changes from
 * the shared collection databases and receives live refreshes from the main
 * window (`useCollectionWindowSync`).
 */

export interface OpenCollectionWindowInput {
  kind: CollectionKind;
  collectionId: string;
  name: string;
  description?: string;
  images: IndexedImage[];
  directories: { id: string; path: string }[];
}

/** Can this window actually be opened? Browser builds have no child windows. */
export function canOpenCollectionWindow(): boolean {
  return typeof window !== 'undefined' && !!window.electronAPI?.openCollectionWindow;
}

/**
 * Build the wire payload for one Album / Lens window.
 *
 * Images are ordered newest-first (the same default the stack window uses),
 * so the child and a live refresh produce the same list for the same
 * membership. Handles, renderer-local blob URLs and thumbnail state are
 * stripped by `serializeStackImages`; the absolute handle path rides along as
 * `handlePath` so the child can rebuild a usable image.
 */
export function buildCollectionWindowPayload(
  kind: CollectionKind,
  collectionId: string,
  name: string,
  images: IndexedImage[],
  directories: { id: string; path: string }[],
  description?: string,
): CollectionWindowPayload {
  const ordered = [...images].sort(
    (a, b) =>
      (b.lastModified || 0) - (a.lastModified || 0) ||
      (a.name || '').localeCompare(b.name || ''),
  );
  return {
    kind,
    collectionId,
    name,
    ...(description !== undefined ? { description } : {}),
    imageList: serializeStackImages(ordered),
    directoryPaths: collectDirectoryPaths(ordered, directories),
  };
}

/**
 * Open one Album / Lens in a new window. Returns false when the build has no
 * child windows or the main process refused, so callers can fall back to the
 * in-app view.
 */
export async function openCollectionInNewWindow(
  input: OpenCollectionWindowInput,
): Promise<boolean> {
  if (!canOpenCollectionWindow() || !input.collectionId) return false;

  const payload = buildCollectionWindowPayload(
    input.kind,
    input.collectionId,
    input.name,
    input.images,
    input.directories,
    input.description,
  );

  try {
    const result = await window.electronAPI!.openCollectionWindow(payload);
    return !!result?.success;
  } catch {
    return false;
  }
}
