import { type IndexedImage, type CompareWindowImagePayload, type CompareWindowPayload } from '../types';
import { getImageMediaUrl } from '../utils/mediaUrl';
import { isVideoFileName } from '../utils/mediaTypes';

/**
 * Open a compare window for exactly two same-shaped images.
 *
 * The child window is a separate renderer with an empty image store, so the
 * pair travels as already-resolved `silkstack-media://` URLs. That is also why
 * the button is desktop-only: a browser build has no media protocol and no
 * second window, so there is nothing to hand the surface.
 */

/** Desktop-only: browser builds have no child windows. */
export function canOpenCompareWindow(): boolean {
  return typeof window !== 'undefined' && !!window.electronAPI?.openCompareWindow;
}

/**
 * The comparison is an image-only surface. Videos (and other animated media
 * the app indexes) have no meaningful overlaid split, so a pair containing one
 * is not offered. GIFs stay eligible — they index as images.
 */
export function isComparableImage(image: IndexedImage): boolean {
  return !isVideoFileName(image.name, image.fileType);
}

/**
 * The indexer's `"WxH"` string, normalized, with the same metadata fallback
 * order the module's ratio rule uses. Undefined when the shape is unknown —
 * the caller must not invent one, or the child would size its box wrong.
 */
function dimensionsForWindow(image: IndexedImage): string | undefined {
  const direct = image.dimensions?.trim();
  if (direct && /^\d+\s*[x×]\s*\d+$/i.test(direct)) {
    return direct.replace(/\s+/g, '').replace('×', 'x');
  }

  const meta = image.metadata as {
    width?: unknown;
    height?: unknown;
    normalizedMetadata?: { width?: unknown; height?: unknown } | null;
  } | null | undefined;
  const width = meta?.width ?? meta?.normalizedMetadata?.width;
  const height = meta?.height ?? meta?.normalizedMetadata?.height;
  if (
    typeof width === 'number' &&
    typeof height === 'number' &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
  ) {
    return `${width}x${height}`;
  }

  return undefined;
}

function toPayloadImage(
  image: IndexedImage,
  directories: readonly { id: string; path: string }[],
): CompareWindowImagePayload | null {
  const directoryPath = directories.find(
    (directory) => directory.id === image.directoryId,
  )?.path;
  const src = getImageMediaUrl(image, directoryPath);
  if (!src) return null;

  const payload: CompareWindowImagePayload = {
    name: image.name || 'Image',
    src,
  };
  const dimensions = dimensionsForWindow(image);
  if (dimensions) payload.dimensions = dimensions;
  return payload;
}

/** Build the IPC payload, or null when either image has no loadable source. */
export function buildCompareWindowPayload(
  images: readonly IndexedImage[],
  directories: readonly { id: string; path: string }[],
): CompareWindowPayload | null {
  if (images.length !== 2) return null;

  // `images.filter(...)` over a Set keeps the library's display order, so
  // "left" is the first image as shown and "right" the second. That order is
  // stable for a given selection, which matters — reopening the same pair
  // must not silently swap the overlay.
  const left = toPayloadImage(images[0], directories);
  const right = toPayloadImage(images[1], directories);
  if (!left || !right) return null;

  return { left, right };
}

/**
 * Open the comparison window. Returns false when this build cannot (browser,
 * unresolved paths) or the main process refused, so the caller can stay quiet
 * rather than claim a window exists.
 */
export async function openCompareInNewWindow(
  images: readonly IndexedImage[],
  directories: readonly { id: string; path: string }[],
): Promise<boolean> {
  if (!canOpenCompareWindow() || images.length !== 2) return false;
  if (!images.every(isComparableImage)) return false;

  const payload = buildCompareWindowPayload(images, directories);
  if (!payload) return false;

  try {
    const result = await window.electronAPI!.openCompareWindow(payload);
    return !!result?.success;
  } catch {
    return false;
  }
}
