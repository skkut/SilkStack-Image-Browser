/**
 * Restore files that were deleted with `shell.trashItem` back to their
 * original paths — the main-process half of undo-delete.
 *
 * Electron exposes no "untrash" API, so each platform's trash layout is read
 * directly:
 *
 *   Windows  `<drive>:\$Recycle.Bin\<SID>\$I…` (metadata) + `$R…` (data).
 *            The `$I` record holds the original path and the deletion
 *            FILETIME; moving `$R…` back and deleting `$I…` restores it.
 *   macOS    `~/.Trash` (and `<volume>/.Trashes/<uid>`): the file sits there
 *            under its original name (or a collision-renamed variant).
 *   Linux    freedesktop.org trash: `<trash>/info/<name>.trashinfo` carries
 *            the URL-encoded original path and deletion date, and
 *            `<trash>/files/<name>` is the data.
 *
 * Every restore is best-effort and never overwrites an existing file: if the
 * original path is occupied again, or the item is no longer in the trash, the
 * caller gets a typed failure and nothing is moved.
 *
 * The platform handlers are injected with their trash-directory resolvers so
 * the full move logic can be exercised against a fake trash layout in tests.
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const WINDOWS_FILETIME_EPOCH_DIFF_MS = 11644473600000n;

/**
 * @typedef {object} RestoreRequest
 * @property {string} originalPath Absolute path the file had before deletion.
 * @property {number} [trashedAt] When the deletion happened (epoch ms), used
 *   to pick the right entry if the same path was trashed more than once.
 */

/**
 * @typedef {'not-found'|'exists'|'denied'|'failed'|'unsupported'} RestoreCode
 */

/**
 * @typedef {object} RestoreResult
 * @property {string} originalPath
 * @property {boolean} success
 * @property {string} [error]
 * @property {RestoreCode} [code]
 */

/**
 * @typedef {object} TrashCandidate
 * @property {string} dataPath Path to the trashed file's data.
 * @property {string} [infoPath] Trash metadata file to remove after restore.
 * @property {number} [deletedAt] Deletion time in epoch ms, when known.
 */

/**
 * Parse a Windows `$I` recycle-bin metadata file.
 *
 * Layout (little-endian):
 *   v1: int64 version(1), int64 size, int64 deletion FILETIME,
 *       UTF-16LE path (null-terminated, up to 260 chars)
 *   v2 (Windows 10+): int64 version(2), int64 size, int64 deletion FILETIME,
 *       uint32 path length in UTF-16 code units, UTF-16LE path
 *
 * @param {Buffer|Uint8Array} buffer
 * @returns {{ version: number, size: number, deletedAt: number, originalPath: string } | null}
 */
export function parseWindowsRecycleInfo(buffer) {
  if (!buffer || buffer.length < 28) return null;
  try {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    const version = Number(buf.readBigInt64LE(0));
    if (version !== 1 && version !== 2) return null;
    const size = Number(buf.readBigInt64LE(8));
    const deletedFiletime = buf.readBigInt64LE(16);
    const deletedAt = Number(
      deletedFiletime / 10000n - WINDOWS_FILETIME_EPOCH_DIFF_MS,
    );

    let originalPath;
    if (version === 2) {
      const nameLength = buf.readUInt32LE(24);
      const byteLength = nameLength * 2;
      const end =
        byteLength > 0 && 28 + byteLength <= buf.length
          ? 28 + byteLength
          : buf.length;
      originalPath = buf.subarray(28, end).toString("utf16le");
    } else {
      originalPath = buf.subarray(24).toString("utf16le");
    }
    originalPath = originalPath.replace(/\0+$/u, "");
    if (!originalPath) return null;
    return { version, size, deletedAt, originalPath };
  } catch {
    return null;
  }
}

/**
 * Parse a freedesktop.org `.trashinfo` file into its original path and
 * deletion date.
 *
 * @param {string} text
 * @returns {{ originalPath: string, deletionDate?: string, deletedAt?: number } | null}
 */
export function parseLinuxTrashInfo(text) {
  if (typeof text !== "string") return null;
  const lines = text.split(/\r?\n/u);
  if (!lines.some((line) => line.trim() === "[Trash Info]")) return null;

  let encodedPath = null;
  let deletionDate;
  for (const line of lines) {
    const equals = line.indexOf("=");
    if (equals === -1) continue;
    const key = line.slice(0, equals).trim();
    const value = line.slice(equals + 1).trim();
    if (key === "Path") encodedPath = value;
    else if (key === "DeletionDate") deletionDate = value;
  }
  if (!encodedPath) return null;

  let originalPath;
  try {
    originalPath = decodeURIComponent(encodedPath);
  } catch {
    return null;
  }
  if (!originalPath) return null;

  let deletedAt;
  if (deletionDate) {
    // The format carries no timezone ("YYYY-MM-DDThh:mm:ss", local time).
    const parsed = new Date(deletionDate).getTime();
    if (!Number.isNaN(parsed)) deletedAt = parsed;
  }
  return { originalPath, deletionDate, deletedAt };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when `candidateName` is the trashed name of a file originally called
 * `originalName` on macOS: the exact name, or the collision-renamed
 * "name 2.ext" form macOS creates when the trash already holds that name.
 *
 * @param {string} candidateName
 * @param {string} originalName
 * @returns {boolean}
 */
export function matchesMacTrashName(candidateName, originalName) {
  if (typeof candidateName !== "string" || typeof originalName !== "string") {
    return false;
  }
  const candidate = candidateName.normalize("NFC");
  const original = originalName.normalize("NFC");
  if (candidate.toLowerCase() === original.toLowerCase()) return true;
  const extension = path.posix.extname(original);
  const stem = original.slice(0, original.length - extension.length);
  if (!stem) return false;
  const pattern = new RegExp(
    `^${escapeRegExp(stem)} \\d+${escapeRegExp(extension)}$`,
    "iu",
  );
  return pattern.test(candidate);
}

/**
 * Order candidate trash entries for a request: closest to the recorded
 * deletion time when one is known, otherwise newest first. Candidates with a
 * parseable deletion time always outrank ones without.
 *
 * @template {TrashCandidate} T
 * @param {T[]} candidates
 * @param {number} [trashedAt]
 * @returns {T[]}
 */
export function sortTrashCandidates(candidates, trashedAt) {
  const timeOf = (candidate) =>
    typeof candidate.deletedAt === "number" && Number.isFinite(candidate.deletedAt)
      ? candidate.deletedAt
      : -Infinity;
  return candidates.slice().sort((a, b) => {
    const aTime = timeOf(a);
    const bTime = timeOf(b);
    if (typeof trashedAt === "number" && Number.isFinite(trashedAt)) {
      const aDelta = Math.abs(aTime - trashedAt);
      const bDelta = Math.abs(bTime - trashedAt);
      if (aDelta !== bDelta) return aDelta - bDelta;
    }
    if (aTime !== bTime) return bTime - aTime;
    return 0;
  });
}

async function pathExists(targetPath) {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return false;
    throw err;
  }
}

async function prepareDestination(originalPath) {
  try {
    await fs.lstat(originalPath);
    return {
      ok: false,
      code: /** @type {RestoreCode} */ ("exists"),
      error: "A file already exists at the original location.",
    };
  } catch (err) {
    if (!err || (err.code !== "ENOENT" && err.code !== "ENOTDIR")) {
      return {
        ok: false,
        code: /** @type {RestoreCode} */ ("failed"),
        error: err?.message || "Cannot access the original location.",
      };
    }
  }
  try {
    await fs.mkdir(path.dirname(originalPath), { recursive: true });
  } catch (err) {
    return {
      ok: false,
      code: /** @type {RestoreCode} */ ("failed"),
      error: err?.message || "Cannot create the destination folder.",
    };
  }
  return { ok: true };
}

async function moveRestoredFile(sourcePath, destinationPath) {
  try {
    await fs.rename(sourcePath, destinationPath);
  } catch (err) {
    if (err && err.code === "EXDEV") {
      await fs.copyFile(sourcePath, destinationPath);
      await fs.unlink(sourcePath);
      return;
    }
    throw err;
  }
}

/**
 * Walk the ordered candidates for one request and restore the first one whose
 * data still exists. Shared by all three platform handlers.
 *
 * @param {RestoreRequest} request
 * @param {TrashCandidate[]} candidates
 * @param {string} notFoundMessage
 * @returns {Promise<RestoreResult>}
 */
async function restoreFromCandidates(request, candidates, notFoundMessage) {
  const originalPath = request.originalPath;
  if (candidates.length === 0) {
    return { originalPath, success: false, code: "not-found", error: notFoundMessage };
  }

  for (const candidate of candidates) {
    const hasData = await pathExists(candidate.dataPath).catch(() => false);
    if (!hasData) continue;

    const prepared = await prepareDestination(originalPath);
    if (!prepared.ok) {
      return {
        originalPath,
        success: false,
        code: prepared.code,
        error: prepared.error,
      };
    }

    try {
      await moveRestoredFile(candidate.dataPath, originalPath);
    } catch (err) {
      return {
        originalPath,
        success: false,
        code: "failed",
        error: err?.message || "Failed to restore the file.",
      };
    }
    if (candidate.infoPath) {
      await fs.unlink(candidate.infoPath).catch(() => {});
    }
    return { originalPath, success: true };
  }

  return { originalPath, success: false, code: "not-found", error: notFoundMessage };
}

// ── Windows ─────────────────────────────────────────────────────────────

function normalizeWindowsPathKey(value) {
  return path.win32.normalize(value).replace(/\\+$/u, "").toLowerCase();
}

async function collectWindowsRecycleEntries(recycleRoots) {
  const entries = [];
  for (const recycleRoot of recycleRoots) {
    /** @type {import('node:fs').Dirent[]} */
    let subdirs;
    try {
      subdirs = await fs.readdir(recycleRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of subdirs) {
      if (!dirent.isDirectory()) continue;
      const sidDir = path.win32.join(recycleRoot, dirent.name);
      let names;
      try {
        names = await fs.readdir(sidDir);
      } catch {
        // Another user's SID folder — not ours to read.
        continue;
      }
      for (const name of names) {
        if (!name.toUpperCase().startsWith("$I")) continue;
        const infoPath = path.win32.join(sidDir, name);
        try {
          const info = parseWindowsRecycleInfo(await fs.readFile(infoPath));
          if (!info) continue;
          entries.push({
            originalPath: info.originalPath,
            deletedAt: info.deletedAt,
            key: normalizeWindowsPathKey(info.originalPath),
            infoPath,
            dataPath: path.win32.join(sidDir, `$R${name.slice(2)}`),
          });
        } catch {
          // Unreadable or partial metadata — skip the entry.
        }
      }
    }
  }
  return entries;
}

/**
 * Restore Windows recycle-bin entries.
 *
 * @param {RestoreRequest[]} requests
 * @param {{ recycleRootFor?: (originalPath: string) => string }} [options]
 * @returns {Promise<RestoreResult[]>}
 */
export async function restoreWindowsTrash(requests, options = {}) {
  const recycleRootFor =
    options.recycleRootFor ??
    ((originalPath) =>
      path.win32.join(path.win32.parse(originalPath).root, "$Recycle.Bin"));

  const roots = new Set();
  for (const request of requests) {
    if (request?.originalPath) roots.add(recycleRootFor(request.originalPath));
  }
  const entries = await collectWindowsRecycleEntries(Array.from(roots));

  /** @type {RestoreResult[]} */
  const results = [];
  for (const request of requests) {
    const key = normalizeWindowsPathKey(request.originalPath);
    const candidates = sortTrashCandidates(
      entries.filter((entry) => entry.key === key),
      request.trashedAt,
    );
    results.push(
      await restoreFromCandidates(
        request,
        candidates,
        "Could not find the deleted file in the Recycle Bin.",
      ),
    );
  }
  return results;
}

// ── macOS ───────────────────────────────────────────────────────────────

async function collectMacTrashEntries(trashDir) {
  let names;
  try {
    names = await fs.readdir(trashDir);
  } catch {
    return [];
  }
  /** @type {Array<{ name: string, dataPath: string, deletedAt: number }>} */
  const entries = [];
  for (const name of names) {
    const dataPath = path.posix.join(trashDir, name);
    try {
      const stats = await fs.stat(dataPath);
      if (!stats.isFile()) continue;
      // macOS preserves the file's mtime on trash; ctime moves to the rename.
      entries.push({ name, dataPath, deletedAt: stats.ctimeMs });
    } catch {
      // Entry vanished or is unreadable.
    }
  }
  return entries;
}

/**
 * Restore files from the macOS trash.
 *
 * @param {RestoreRequest[]} requests
 * @param {{
 *   trashDirsFor?: (originalPath: string) => Promise<string[]> | string[],
 *   homeDir?: string,
 *   mountRootFor?: (originalPath: string) => Promise<string | null> | string | null,
 *   uid?: number,
 * }} [options]
 * @returns {Promise<RestoreResult[]>}
 */
export async function restoreMacTrash(requests, options = {}) {
  const uid =
    typeof options.uid === "number"
      ? options.uid
      : typeof process.getuid === "function"
        ? process.getuid()
        : 0;
  const homeDir = options.homeDir ?? os.homedir();

  const resolveDirs = async (originalPath) => {
    if (options.trashDirsFor) {
      return await options.trashDirsFor(originalPath);
    }
    const dirs = [path.posix.join(homeDir, ".Trash")];
    const mountRoot = options.mountRootFor
      ? await options.mountRootFor(originalPath)
      : await findPosixMountRoot(originalPath);
    if (mountRoot && mountRoot !== "/") {
      dirs.push(path.posix.join(mountRoot, ".Trashes", String(uid)));
    }
    return dirs;
  };

  /** @type {Map<string, Promise<Array<{name:string,dataPath:string,deletedAt:number}>>>} */
  const trashCache = new Map();
  const entriesFor = (trashDir) => {
    let pending = trashCache.get(trashDir);
    if (!pending) {
      pending = collectMacTrashEntries(trashDir);
      trashCache.set(trashDir, pending);
    }
    return pending;
  };

  /** @type {RestoreResult[]} */
  const results = [];
  for (const request of requests) {
    const originalName = path.posix.basename(request.originalPath);
    const dirs = await resolveDirs(request.originalPath);
    /** @type {Array<{name:string,dataPath:string,deletedAt:number}>} */
    const matches = [];
    for (const trashDir of dirs) {
      const entries = await entriesFor(trashDir);
      for (const entry of entries) {
        if (matchesMacTrashName(entry.name, originalName)) matches.push(entry);
      }
    }
    const candidates = sortTrashCandidates(matches, request.trashedAt);
    results.push(
      await restoreFromCandidates(
        request,
        candidates,
        "Could not find the deleted file in the Trash.",
      ),
    );
  }
  return results;
}

// ── Linux ───────────────────────────────────────────────────────────────

async function collectLinuxTrashEntries(trashDir) {
  const infoDir = path.posix.join(trashDir, "info");
  let names;
  try {
    names = await fs.readdir(infoDir);
  } catch {
    return [];
  }
  /** @type {Array<{ originalPath: string, deletedAt?: number, dataPath: string, infoPath: string }>} */
  const entries = [];
  for (const name of names) {
    if (!name.endsWith(".trashinfo")) continue;
    const infoPath = path.posix.join(infoDir, name);
    try {
      const info = parseLinuxTrashInfo(await fs.readFile(infoPath, "utf8"));
      if (!info) continue;
      const dataName = name.slice(0, -".trashinfo".length);
      entries.push({
        originalPath: info.originalPath,
        deletedAt: info.deletedAt,
        dataPath: path.posix.join(trashDir, "files", dataName),
        infoPath,
      });
    } catch {
      // Unreadable or malformed info file — skip it.
    }
  }
  return entries;
}

async function findPosixMountRoot(originalPath) {
  let current = path.posix.dirname(originalPath);
  let stats = null;
  while (current) {
    try {
      stats = await fs.stat(current);
      break;
    } catch {
      const parent = path.posix.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  if (!stats) return null;
  const device = stats.dev;
  let root = current;
  while (root && root !== "/") {
    const parent = path.posix.dirname(root);
    if (parent === root) break;
    try {
      const parentStats = await fs.stat(parent);
      if (parentStats.dev !== device) break;
    } catch {
      break;
    }
    root = parent;
  }
  return root;
}

/**
 * Restore files from the freedesktop.org trash.
 *
 * @param {RestoreRequest[]} requests
 * @param {{
 *   trashDirsFor?: (originalPath: string) => Promise<string[]> | string[],
 *   homeTrashDir?: string,
 *   mountRootFor?: (originalPath: string) => Promise<string | null> | string | null,
 *   uid?: number,
 * }} [options]
 * @returns {Promise<RestoreResult[]>}
 */
export async function restoreLinuxTrash(requests, options = {}) {
  const xdgDataHome = process.env.XDG_DATA_HOME;
  const homeTrashDir =
    options.homeTrashDir ??
    path.posix.join(
      xdgDataHome || path.posix.join(os.homedir(), ".local", "share"),
      "Trash",
    );
  const uid =
    typeof options.uid === "number"
      ? options.uid
      : typeof process.getuid === "function"
        ? process.getuid()
        : 0;

  const resolveDirs = async (originalPath) => {
    if (options.trashDirsFor) {
      return await options.trashDirsFor(originalPath);
    }
    const dirs = [homeTrashDir];
    const mountRoot = options.mountRootFor
      ? await options.mountRootFor(originalPath)
      : await findPosixMountRoot(originalPath);
    if (mountRoot) {
      dirs.push(path.posix.join(mountRoot, ".Trash", String(uid)));
      dirs.push(path.posix.join(mountRoot, `.Trash-${uid}`));
    }
    return Array.from(new Set(dirs));
  };

  /** @type {Map<string, Promise<Array<{originalPath:string,deletedAt?:number,dataPath:string,infoPath:string}>>>} */
  const trashCache = new Map();
  const entriesFor = (trashDir) => {
    let pending = trashCache.get(trashDir);
    if (!pending) {
      pending = collectLinuxTrashEntries(trashDir);
      trashCache.set(trashDir, pending);
    }
    return pending;
  };

  const normalize = (value) => path.posix.normalize(value);

  /** @type {RestoreResult[]} */
  const results = [];
  for (const request of requests) {
    const wanted = normalize(request.originalPath);
    const dirs = await resolveDirs(request.originalPath);
    /** @type {Array<{originalPath:string,deletedAt?:number,dataPath:string,infoPath:string}>} */
    const matches = [];
    for (const trashDir of dirs) {
      const entries = await entriesFor(trashDir);
      for (const entry of entries) {
        if (normalize(entry.originalPath) === wanted) matches.push(entry);
      }
    }
    const candidates = sortTrashCandidates(matches, request.trashedAt);
    results.push(
      await restoreFromCandidates(
        request,
        candidates,
        "Could not find the deleted file in the Trash.",
      ),
    );
  }
  return results;
}

// ── Dispatcher ──────────────────────────────────────────────────────────

/**
 * Restore a batch of trashed files to their original paths. Results are in
 * the same order as `requests`.
 *
 * @param {RestoreRequest[]} requests
 * @param {object} [options]
 * @param {NodeJS.Platform} [options.platform]
 * @returns {Promise<RestoreResult[]>}
 */
export async function restoreTrashedFiles(requests, options = {}) {
  if (!Array.isArray(requests) || requests.length === 0) return [];
  const platform = options.platform ?? process.platform;

  if (platform === "win32") return restoreWindowsTrash(requests, options);
  if (platform === "darwin") return restoreMacTrash(requests, options);
  if (platform === "linux") return restoreLinuxTrash(requests, options);

  return requests.map((request) => ({
    originalPath: typeof request?.originalPath === "string" ? request.originalPath : "",
    success: false,
    code: /** @type {RestoreCode} */ ("unsupported"),
    error: "Restoring deleted files is not supported on this platform.",
  }));
}
