// @vitest-environment node
//
// Covers electron/trashRestore.mjs — the main-process half of undo-delete.
// The pure parsers and name matchers are exercised everywhere; the full
// restore flows run against a fake trash layout in a temp directory using
// the injected trash-directory resolvers, so they don't touch the real
// Recycle Bin / Trash (and the Windows layout test is Windows-only because
// `$Recycle.Bin` paths are win32 paths).
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  matchesMacTrashName,
  parseLinuxTrashInfo,
  parseWindowsRecycleInfo,
  restoreLinuxTrash,
  restoreMacTrash,
  restoreTrashedFiles,
  restoreWindowsTrash,
} from '../../electron/trashRestore.mjs';

const WINDOWS_EPOCH_DIFF_MS = 11644473600000n;

const windowsFiletime = (epochMs: number): bigint =>
  BigInt(epochMs + Number(WINDOWS_EPOCH_DIFF_MS)) * 10000n;

/** Build a Windows 10+ (version 2) `$I` metadata record. */
const buildWindowsInfo = (originalPath: string, deletedAtMs: number): Buffer => {
  const pathBytes = Buffer.from(`${originalPath}\0`, 'utf16le');
  const buffer = Buffer.alloc(28 + pathBytes.length);
  buffer.writeBigInt64LE(2n, 0);
  buffer.writeBigInt64LE(1234n, 8);
  buffer.writeBigInt64LE(windowsFiletime(deletedAtMs), 16);
  buffer.writeUInt32LE(pathBytes.length / 2, 24);
  pathBytes.copy(buffer, 28);
  return buffer;
};

/** Convert a native temp path to forward-slash form so posix helpers work on Windows. */
const toPosix = (value: string): string => value.split(path.sep).join('/');

let root = '';

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'silkstack-trash-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('parseWindowsRecycleInfo', () => {
  it('parses a version 2 record with a UTF-16 path', () => {
    const info = parseWindowsRecycleInfo(
      buildWindowsInfo('C:\\images\\cat.png', 1700000000000),
    );
    expect(info).not.toBeNull();
    expect(info).toMatchObject({
      version: 2,
      size: 1234,
      originalPath: 'C:\\images\\cat.png',
      deletedAt: 1700000000000,
    });
  });

  it('parses a version 1 record with a null-terminated path', () => {
    const pathBytes = Buffer.from('D:\\pics\\dog.jpg\0', 'utf16le');
    const buffer = Buffer.alloc(24 + pathBytes.length);
    buffer.writeBigInt64LE(1n, 0);
    buffer.writeBigInt64LE(99n, 8);
    buffer.writeBigInt64LE(windowsFiletime(1700000000000), 16);
    pathBytes.copy(buffer, 24);

    expect(parseWindowsRecycleInfo(buffer)).toMatchObject({
      version: 1,
      originalPath: 'D:\\pics\\dog.jpg',
      size: 99,
    });
  });

  it('rejects truncated or unknown-version buffers', () => {
    expect(parseWindowsRecycleInfo(Buffer.alloc(10))).toBeNull();
    const bad = Buffer.alloc(64);
    bad.writeBigInt64LE(7n, 0);
    expect(parseWindowsRecycleInfo(bad)).toBeNull();
  });
});

describe('parseLinuxTrashInfo', () => {
  it('decodes the URL-encoded original path and local deletion date', () => {
    const info = parseLinuxTrashInfo(
      '[Trash Info]\nPath=%2Fhome%2Fme%2FMy%20Pics%2Fcat.png\nDeletionDate=2026-12-15T10:30:00\n',
    );
    expect(info).not.toBeNull();
    expect(info?.originalPath).toBe('/home/me/My Pics/cat.png');
    expect(info?.deletionDate).toBe('2026-12-15T10:30:00');
    expect(info?.deletedAt).toBe(new Date(2026, 11, 15, 10, 30, 0).getTime());
  });

  it('returns null without the [Trash Info] header or a Path', () => {
    expect(parseLinuxTrashInfo('Path=/tmp/x\n')).toBeNull();
    expect(parseLinuxTrashInfo('[Trash Info]\nDeletionDate=2026-01-01T00:00:00\n')).toBeNull();
  });
});

describe('matchesMacTrashName', () => {
  it('matches the original name and macOS collision renames', () => {
    expect(matchesMacTrashName('cat.png', 'cat.png')).toBe(true);
    expect(matchesMacTrashName('cat 2.png', 'cat.png')).toBe(true);
    expect(matchesMacTrashName('cat 12.png', 'cat.png')).toBe(true);
    expect(matchesMacTrashName('cat 2', 'cat.png')).toBe(false);
  });

  it('does not match unrelated names', () => {
    expect(matchesMacTrashName('dog.png', 'cat.png')).toBe(false);
    expect(matchesMacTrashName('cat.png.bak', 'cat.png')).toBe(false);
    expect(matchesMacTrashName('cat copy.png', 'cat.png')).toBe(false);
  });
});

describe.skipIf(process.platform !== 'win32')('restoreWindowsTrash', () => {
  it('restores the newest matching $R entry and removes its $I metadata', async () => {
    const libraryDir = path.join(root, 'library');
    const recycleRoot = path.join(root, 'recycle');
    const sidDir = path.join(recycleRoot, 'S-1-5-21-test');
    await fs.mkdir(libraryDir, { recursive: true });
    await fs.mkdir(sidDir, { recursive: true });

    const originalPath = path.join(libraryDir, 'pic.png');
    await fs.writeFile(path.join(sidDir, '$IOLD.png'), buildWindowsInfo(originalPath, 1000));
    await fs.writeFile(path.join(sidDir, '$ROLD.png'), 'old-bytes');
    await fs.writeFile(path.join(sidDir, '$INEW.png'), buildWindowsInfo(originalPath, 5000));
    await fs.writeFile(path.join(sidDir, '$RNEW.png'), 'new-bytes');

    const results = await restoreWindowsTrash(
      [{ originalPath }],
      { recycleRootFor: () => recycleRoot },
    );

    expect(results).toEqual([{ originalPath, success: true }]);
    expect(await fs.readFile(originalPath, 'utf8')).toBe('new-bytes');
    await expect(fs.access(path.join(sidDir, '$INEW.png'))).rejects.toThrow();
    await expect(fs.access(path.join(sidDir, '$RNEW.png'))).rejects.toThrow();
    // The older entry with the same original path stays in the bin.
    expect(await fs.readFile(path.join(sidDir, '$ROLD.png'), 'utf8')).toBe('old-bytes');
  });

  it('matches the original path case-insensitively and honours trashedAt', async () => {
    const libraryDir = path.join(root, 'library');
    const recycleRoot = path.join(root, 'recycle');
    const sidDir = path.join(recycleRoot, 'S-1-5-21-test');
    await fs.mkdir(libraryDir, { recursive: true });
    await fs.mkdir(sidDir, { recursive: true });

    const originalPath = path.join(libraryDir, 'Pic.PNG');
    // Deliberately store a different case in $I, as Windows entries sometimes do.
    const storedPath = originalPath.toLowerCase();
    await fs.writeFile(path.join(sidDir, '$IA.png'), buildWindowsInfo(storedPath, 1000));
    await fs.writeFile(path.join(sidDir, '$RA.png'), 'first');
    await fs.writeFile(path.join(sidDir, '$IB.png'), buildWindowsInfo(storedPath, 9000));
    await fs.writeFile(path.join(sidDir, '$RB.png'), 'second');

    const results = await restoreWindowsTrash(
      [{ originalPath, trashedAt: 1000 }],
      { recycleRootFor: () => recycleRoot },
    );

    expect(results[0].success).toBe(true);
    expect(await fs.readFile(originalPath, 'utf8')).toBe('first');
  });

  it('refuses to overwrite an existing file and leaves the trash entry intact', async () => {
    const libraryDir = path.join(root, 'library');
    const recycleRoot = path.join(root, 'recycle');
    const sidDir = path.join(recycleRoot, 'S-1-5-21-test');
    await fs.mkdir(libraryDir, { recursive: true });
    await fs.mkdir(sidDir, { recursive: true });

    const originalPath = path.join(libraryDir, 'pic.png');
    await fs.writeFile(originalPath, 'replacement');
    await fs.writeFile(path.join(sidDir, '$IABC.png'), buildWindowsInfo(originalPath, 5000));
    await fs.writeFile(path.join(sidDir, '$RABC.png'), 'trashed');

    const results = await restoreWindowsTrash(
      [{ originalPath }],
      { recycleRootFor: () => recycleRoot },
    );

    expect(results[0]).toMatchObject({ success: false, code: 'exists' });
    expect(await fs.readFile(originalPath, 'utf8')).toBe('replacement');
    expect(await fs.readFile(path.join(sidDir, '$RABC.png'), 'utf8')).toBe('trashed');
  });

  it('reports not-found when no trashed entry matches', async () => {
    const libraryDir = path.join(root, 'library');
    const recycleRoot = path.join(root, 'recycle');
    await fs.mkdir(libraryDir, { recursive: true });
    await fs.mkdir(recycleRoot, { recursive: true });

    const originalPath = path.join(libraryDir, 'gone.png');
    const results = await restoreWindowsTrash(
      [{ originalPath }],
      { recycleRootFor: () => recycleRoot },
    );

    expect(results[0]).toMatchObject({ success: false, code: 'not-found' });
  });
});

describe('restoreMacTrash', () => {
  it('restores a collision-renamed file from the trash', async () => {
    const libraryDir = toPosix(path.join(root, 'library'));
    const trashDir = toPosix(path.join(root, 'trash'));
    await fs.mkdir(libraryDir, { recursive: true });
    await fs.mkdir(trashDir, { recursive: true });

    const originalPath = `${libraryDir}/photo.png`;
    await fs.writeFile(`${trashDir}/photo 2.png`, 'trashed-bytes');

    const results = await restoreMacTrash(
      [{ originalPath }],
      { trashDirsFor: async () => [trashDir] },
    );

    expect(results).toEqual([{ originalPath, success: true }]);
    expect(await fs.readFile(originalPath, 'utf8')).toBe('trashed-bytes');
    await expect(fs.access(`${trashDir}/photo 2.png`)).rejects.toThrow();
  });
});

describe('restoreLinuxTrash', () => {
  it('restores via the freedesktop .trashinfo record', async () => {
    const libraryDir = toPosix(path.join(root, 'library'));
    const trashDir = toPosix(path.join(root, 'Trash'));
    await fs.mkdir(libraryDir, { recursive: true });
    await fs.mkdir(`${trashDir}/files`, { recursive: true });
    await fs.mkdir(`${trashDir}/info`, { recursive: true });

    const originalPath = `${libraryDir}/shot with space.png`;
    await fs.writeFile(`${trashDir}/files/shot 2.png`, 'linux-bytes');
    await fs.writeFile(
      `${trashDir}/info/shot 2.png.trashinfo`,
      `[Trash Info]\nPath=${encodeURIComponent(originalPath)}\nDeletionDate=2026-12-15T10:30:00\n`,
    );

    const results = await restoreLinuxTrash(
      [{ originalPath }],
      { trashDirsFor: async () => [trashDir] },
    );

    expect(results).toEqual([{ originalPath, success: true }]);
    expect(await fs.readFile(originalPath, 'utf8')).toBe('linux-bytes');
    await expect(fs.access(`${trashDir}/files/shot 2.png`)).rejects.toThrow();
    await expect(fs.access(`${trashDir}/info/shot 2.png.trashinfo`)).rejects.toThrow();
  });
});

describe('restoreTrashedFiles', () => {
  it('reports unsupported platforms as typed failures', async () => {
    const results = await restoreTrashedFiles(
      [{ originalPath: '/tmp/x.png' }],
      { platform: 'aix' as NodeJS.Platform },
    );
    expect(results).toEqual([
      expect.objectContaining({ success: false, code: 'unsupported' }),
    ]);
  });
});
