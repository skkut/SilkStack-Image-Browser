/**
 * Destination-name rule for the `move-files` IPC.
 *
 * A drag payload's `name` is a display name, not a path:
 *  - images from a recursively scanned library carry the path relative to the
 *    library root (`thumbs/pic.webp`) — see directoryScanner / IndexedImage.name;
 *  - an external Explorer drop carries a basename;
 *  - anything a renderer sends over IPC is untrusted.
 *
 * `path.join(targetDir, name)` with a relative name nests the destination under
 * `targetDir/thumbs/` — ENOENT when that folder does not exist (the sidebar drop
 * then silently does nothing), or a file moved into the wrong folder when a
 * same-named subfolder does exist. A `..` segment could escape the target
 * entirely. Only the final segment of `name` is ever a legal destination.
 *
 * @param {unknown} name Display name from the drag payload.
 * @param {unknown} sourcePath Absolute source path, used when `name` has no
 *   usable final segment.
 * @returns {string} A bare file name, or "" when neither input yields one.
 */
export function destinationName(name, sourcePath) {
  const segment = String(name ?? "")
    .split(/[\\/]+/)
    .filter((part) => part.length > 0 && part !== "." && part !== "..")
    .pop();
  if (segment) return segment;

  const fallback = String(sourcePath ?? "").split(/[\\/]+/).pop() ?? "";
  return fallback && fallback !== "." && fallback !== ".." ? fallback : "";
}
