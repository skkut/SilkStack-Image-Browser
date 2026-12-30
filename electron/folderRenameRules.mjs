/**
 * Folder-rename name rules shared by the main process and the renderer.
 *
 * The renderer validates before asking main to touch the disk so the user gets
 * an instant message; main re-validates because it is the security boundary.
 * Both sides must agree on what a valid folder name is, so the rule lives here
 * (the same pattern electron/checkpointKeys.mjs uses for checkpoint keys).
 *
 * The character set is deliberately the cross-platform one: even though only
 * `/` is special on POSIX, a name containing `:` or `*` would be valid on
 * Linux and impossible to rename again on Windows.
 */

/** Characters rejected on every platform (Windows' superset + control chars). */
// eslint-disable-next-line no-control-regex
export const INVALID_FOLDER_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;

/** Windows device names are reserved in every directory (and with an extension). */
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

const MAX_FOLDER_NAME_LENGTH = 255;

/**
 * @typedef {{ valid: boolean, error?: string }} FolderNameValidation
 */

/**
 * Validate a user-supplied folder name (the basename only, never a path).
 *
 * @param {unknown} rawName
 * @returns {FolderNameValidation}
 */
export function validateFolderName(rawName) {
  if (typeof rawName !== "string") {
    return { valid: false, error: "Folder name is required." };
  }

  const name = rawName.trim();
  if (!name) {
    return { valid: false, error: "Folder name cannot be empty." };
  }
  if (name === "." || name === "..") {
    return { valid: false, error: "Invalid folder name." };
  }
  if (INVALID_FOLDER_NAME_CHARS.test(name)) {
    return {
      valid: false,
      error: 'Folder name contains invalid characters: < > : " / \\ | ? *',
    };
  }
  if (/[. ]$/.test(name)) {
    return {
      valid: false,
      error: "Folder name cannot end with a space or period.",
    };
  }
  if (WINDOWS_RESERVED_NAME.test(name)) {
    return { valid: false, error: "That folder name is reserved by the system." };
  }
  if (name.length > MAX_FOLDER_NAME_LENGTH) {
    return {
      valid: false,
      error: `Folder name is too long (max ${MAX_FOLDER_NAME_LENGTH} characters).`,
    };
  }

  return { valid: true };
}

/**
 * The trimmed name callers should actually use after validation.
 *
 * @param {string} rawName
 * @returns {string}
 */
export function normalizeFolderName(rawName) {
  return typeof rawName === "string" ? rawName.trim() : "";
}
