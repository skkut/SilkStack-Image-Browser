import path from "path";

/**
 * Resolve a `start-file-drag` payload to the absolute file list the OS drag
 * should carry.
 *
 * Two payload forms exist, and the one handler now serves both:
 *  - the grid card, table row and stack expanded view send the actual
 *    selection as `files` (absolute source paths). The list is authoritative:
 *    it is what the user selected, in display order.
 *  - the viewer's drag-near-the-border gesture sends only the legacy
 *    `directoryPath` + `relativePath` pair (the relative half may contain
 *    subfolders, e.g. "thumbs/pic.webp").
 *
 * Pure so the precedence rule — the selection list wins over the legacy pair,
 * which is the fallback — has a regression test.
 *
 * @param {unknown} payload
 * @returns {string[]} Absolute paths, possibly empty.
 */
export function dragFilePaths(payload) {
  const listedFiles = Array.isArray(payload?.files)
    ? payload.files.filter(
        (value) => typeof value === "string" && value.length > 0,
      )
    : [];
  if (listedFiles.length > 0) {
    return listedFiles.map((value) => path.resolve(value));
  }

  const directoryPath = payload?.directoryPath;
  const relativePath = payload?.relativePath;
  if (
    typeof directoryPath === "string" &&
    directoryPath.length > 0 &&
    typeof relativePath === "string" &&
    relativePath.length > 0
  ) {
    return [path.resolve(directoryPath, relativePath)];
  }

  return [];
}
