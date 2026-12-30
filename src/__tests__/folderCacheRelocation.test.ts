// @vitest-environment node
//
// Whole-folder metadata-cache rewrite (electron/cacheRelocation.mjs →
// relocateFolderCache). Drives the pure module with an in-memory cache store:
// root migration between cache ids, subfolder rewrite in place, inline and
// chunked layouts, and every skip path. A wrong write here would drop or
// duplicate metadata records for an entire folder.
import { describe, expect, it, beforeEach } from 'vitest';
import { relocateFolderCache } from '../../electron/cacheRelocation.mjs';

const PARSER_VERSION = 5;
const NOW = 1_700_000_000_000;

interface FakeRecord {
  id: string;
  name: string;
  lastModified?: number;
  prompt?: string;
  [key: string]: unknown;
}

interface FakeMain {
  id?: string;
  directoryPath?: string;
  directoryName?: string;
  lastScan?: number;
  imageCount?: number;
  chunkCount?: number;
  parserVersion?: number;
  metadata?: FakeRecord[];
  [key: string]: unknown;
}

interface FakeCacheEntry {
  main: FakeMain | null;
  chunks: Map<number, FakeRecord[]>;
}

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

describe('relocateFolderCache', () => {
  let store: Map<string, FakeCacheEntry>;
  let deletedCaches: string[];
  let writtenChunks: string[];

  const io = {
    readMain: async (cacheId: string) => clone(store.get(cacheId)?.main ?? null),
    readChunk: async (cacheId: string, index: number) =>
      clone(store.get(cacheId)?.chunks.get(index) ?? null),
    writeMain: async (cacheId: string, record: FakeMain) => {
      const entry = store.get(cacheId) ?? { main: null, chunks: new Map() };
      entry.main = clone(record);
      store.set(cacheId, entry);
    },
    writeChunk: async (cacheId: string, index: number, records: FakeRecord[]) => {
      writtenChunks.push(`${cacheId}#${index}`);
      const entry = store.get(cacheId) ?? { main: null, chunks: new Map() };
      entry.chunks.set(index, clone(records));
      store.set(cacheId, entry);
    },
    deleteCache: async (cacheId: string) => {
      deletedCaches.push(cacheId);
      store.delete(cacheId);
    },
  };

  beforeEach(() => {
    store = new Map();
    deletedCaches = [];
    writtenChunks = [];
  });

  const rec = (id: string, name: string, extra: Partial<FakeRecord> = {}): FakeRecord => ({
    id,
    name,
    lastModified: 111,
    prompt: 'a test prompt',
    ...extra,
  });

  const seedChunked = (
    cacheId: string,
    chunks: FakeRecord[][],
    overrides: Partial<FakeMain> = {},
  ) => {
    const entry: FakeCacheEntry = { main: null, chunks: new Map() };
    chunks.forEach((chunk, i) => entry.chunks.set(i, clone(chunk)));
    entry.main = {
      id: cacheId,
      directoryPath: 'C:\\Root',
      directoryName: 'Root',
      lastScan: 1,
      imageCount: chunks.reduce((n, c) => n + c.length, 0),
      chunkCount: chunks.length,
      parserVersion: PARSER_VERSION,
      ...overrides,
    };
    store.set(cacheId, entry);
    return entry;
  };

  it('migrates a whole root cache to the new cache id, rewriting every record id', async () => {
    seedChunked(
      'C:\\Old-recursive',
      [
        [
          rec('C:\\Old::a.png', 'a.png'),
          rec('C:\\Old::sub/b.png', 'sub/b.png'),
        ],
        [rec('C:\\Old::sub/c.png', 'sub/c.png', { prompt: 'keep me' })],
      ],
      { directoryPath: 'C:\\Old', directoryName: 'Old' },
    );

    const outcome = await relocateFolderCache(io, {
      sourceCacheId: 'C:\\Old-recursive',
      targetCacheId: 'C:\\New-recursive',
      targetDirectoryPath: 'C:\\New',
      targetDirectoryName: 'New',
      oldIdPrefix: 'C:\\Old::',
      newIdPrefix: 'C:\\New::',
      oldNamePrefix: '',
      newNamePrefix: '',
      parserVersion: PARSER_VERSION,
      now: NOW,
    });

    expect(outcome).toMatchObject({ cacheMoved: true, changedRecords: 3 });
    expect(store.has('C:\\Old-recursive')).toBe(false);
    expect(deletedCaches).toContain('C:\\Old-recursive');

    const target = store.get('C:\\New-recursive')!;
    expect(target.main).toMatchObject({
      id: 'C:\\New-recursive',
      directoryPath: 'C:\\New',
      directoryName: 'New',
      imageCount: 3,
      chunkCount: 2,
      parserVersion: PARSER_VERSION,
      lastScan: NOW,
    });
    expect(target.main?.metadata).toBeUndefined();
    const allRecords = [
      ...(target.chunks.get(0) ?? []),
      ...(target.chunks.get(1) ?? []),
    ];
    expect(allRecords.map((r) => r.id)).toEqual([
      'C:\\New::a.png',
      'C:\\New::sub/b.png',
      'C:\\New::sub/c.png',
    ]);
    // Relative names are unchanged by a root rename.
    expect(allRecords.map((r) => r.name)).toEqual([
      'a.png',
      'sub/b.png',
      'sub/c.png',
    ]);
    expect(allRecords[2].prompt).toBe('keep me');
  });

  it('preserves the legacy inline layout when migrating a root', async () => {
    store.set('C:\\Old-flat', {
      main: {
        id: 'C:\\Old-flat',
        directoryPath: 'C:\\Old',
        directoryName: 'Old',
        lastScan: 1,
        imageCount: 2,
        metadata: [
          rec('C:\\Old::a.png', 'a.png'),
          rec('C:\\Old::b.png', 'b.png'),
        ],
        parserVersion: PARSER_VERSION,
      },
      chunks: new Map(),
    });

    const outcome = await relocateFolderCache(io, {
      sourceCacheId: 'C:\\Old-flat',
      targetCacheId: 'C:\\New-flat',
      targetDirectoryPath: 'C:\\New',
      targetDirectoryName: 'New',
      oldIdPrefix: 'C:\\Old::',
      newIdPrefix: 'C:\\New::',
      parserVersion: PARSER_VERSION,
      now: NOW,
    });

    expect(outcome).toMatchObject({ cacheMoved: true, changedRecords: 2 });
    const target = store.get('C:\\New-flat')!;
    expect(target.chunks.size).toBe(0);
    expect(target.main?.chunkCount).toBeUndefined();
    expect(target.main?.metadata?.map((r) => r.id)).toEqual([
      'C:\\New::a.png',
      'C:\\New::b.png',
    ]);
    expect(store.has('C:\\Old-flat')).toBe(false);
  });

  it('rewrites only the records under a renamed subfolder, in place', async () => {
    seedChunked('C:\\Root-recursive', [
      [
        rec('C:\\Root::cats/a.png', 'cats/a.png'),
        rec('C:\\Root::dogs/b.png', 'dogs/b.png'),
      ],
      [
        rec('C:\\Root::cats/deep/c.png', 'cats/deep/c.png'),
        rec('C:\\Root::cats2/d.png', 'cats2/d.png'),
      ],
    ]);

    const outcome = await relocateFolderCache(io, {
      sourceCacheId: 'C:\\Root-recursive',
      targetCacheId: 'C:\\Root-recursive',
      targetDirectoryPath: 'C:\\Root',
      targetDirectoryName: 'Root',
      oldIdPrefix: 'C:\\Root::',
      newIdPrefix: 'C:\\Root::',
      oldNamePrefix: 'cats',
      newNamePrefix: 'kittens',
      parserVersion: PARSER_VERSION,
      now: NOW,
    });

    expect(outcome).toMatchObject({ cacheMoved: true, changedRecords: 2 });
    expect(deletedCaches).toEqual([]);
    const target = store.get('C:\\Root-recursive')!;
    expect(target.chunks.get(0)).toEqual([
      expect.objectContaining({
        id: 'C:\\Root::kittens/a.png',
        name: 'kittens/a.png',
      }),
      expect.objectContaining({
        id: 'C:\\Root::dogs/b.png',
        name: 'dogs/b.png',
      }),
    ]);
    expect(target.chunks.get(1)).toEqual([
      expect.objectContaining({
        id: 'C:\\Root::kittens/deep/c.png',
        name: 'kittens/deep/c.png',
      }),
      expect.objectContaining({
        id: 'C:\\Root::cats2/d.png',
        name: 'cats2/d.png',
      }),
    ]);
    expect(target.main).toMatchObject({
      id: 'C:\\Root-recursive',
      directoryPath: 'C:\\Root',
      directoryName: 'Root',
      imageCount: 4,
      chunkCount: 2,
    });
  });

  it('rewrites the legacy inline cache in place for a subfolder rename', async () => {
    store.set('C:\\Root-flat', {
      main: {
        id: 'C:\\Root-flat',
        directoryPath: 'C:\\Root',
        directoryName: 'Root',
        lastScan: 1,
        imageCount: 2,
        metadata: [
          rec('C:\\Root::cats/a.png', 'cats/a.png'),
          rec('C:\\Root::dogs/b.png', 'dogs/b.png'),
        ],
        parserVersion: PARSER_VERSION,
      },
      chunks: new Map(),
    });

    const outcome = await relocateFolderCache(io, {
      sourceCacheId: 'C:\\Root-flat',
      targetCacheId: 'C:\\Root-flat',
      targetDirectoryPath: 'C:\\Root',
      targetDirectoryName: 'Root',
      oldIdPrefix: 'C:\\Root::',
      newIdPrefix: 'C:\\Root::',
      oldNamePrefix: 'cats',
      newNamePrefix: 'kittens',
      parserVersion: PARSER_VERSION,
      now: NOW,
    });

    expect(outcome.changedRecords).toBe(1);
    const main = store.get('C:\\Root-flat')!.main!;
    expect(main.metadata?.map((r) => r.name)).toEqual([
      'kittens/a.png',
      'dogs/b.png',
    ]);
    expect(main.chunkCount).toBeUndefined();
  });

  it('leaves a cache untouched when no record matches the renamed subfolder', async () => {
    seedChunked('C:\\Root-recursive', [
      [rec('C:\\Root::dogs/b.png', 'dogs/b.png')],
    ]);

    const outcome = await relocateFolderCache(io, {
      sourceCacheId: 'C:\\Root-recursive',
      targetCacheId: 'C:\\Root-recursive',
      targetDirectoryPath: 'C:\\Root',
      targetDirectoryName: 'Root',
      oldIdPrefix: 'C:\\Root::',
      newIdPrefix: 'C:\\Root::',
      oldNamePrefix: 'cats',
      newNamePrefix: 'kittens',
      parserVersion: PARSER_VERSION,
      now: NOW,
    });

    expect(outcome).toMatchObject({ cacheMoved: true, changedRecords: 0 });
    expect(writtenChunks).toEqual([]);
    expect(store.get('C:\\Root-recursive')!.main?.lastScan).toBe(1);
  });

  it('treats a missing source cache as nothing to preserve', async () => {
    const outcome = await relocateFolderCache(io, {
      sourceCacheId: 'C:\\Missing-recursive',
      targetCacheId: 'C:\\New-recursive',
      targetDirectoryPath: 'C:\\New',
      targetDirectoryName: 'New',
      parserVersion: PARSER_VERSION,
    });
    expect(outcome).toEqual({
      cacheMoved: false,
      changedRecords: 0,
      reason: 'no-source-cache',
    });
    expect(store.size).toBe(0);
  });

  it('skips a cache written by another parser version', async () => {
    seedChunked(
      'C:\\Old-recursive',
      [[rec('C:\\Old::a.png', 'a.png')]],
      { parserVersion: PARSER_VERSION - 1 },
    );
    const outcome = await relocateFolderCache(io, {
      sourceCacheId: 'C:\\Old-recursive',
      targetCacheId: 'C:\\New-recursive',
      targetDirectoryPath: 'C:\\New',
      targetDirectoryName: 'New',
      oldIdPrefix: 'C:\\Old::',
      newIdPrefix: 'C:\\New::',
      parserVersion: PARSER_VERSION,
    });
    expect(outcome).toMatchObject({
      cacheMoved: false,
      changedRecords: 0,
      reason: 'parser-version-mismatch',
    });
    expect(store.has('C:\\Old-recursive')).toBe(true);
    expect(store.has('C:\\New-recursive')).toBe(false);
  });

  it('rewrites in place when source and target share storage (case-only rename)', async () => {
    seedChunked(
      'C:\\Old-recursive',
      [[rec('C:\\Old::a.png', 'a.png')]],
      { directoryPath: 'C:\\Old', directoryName: 'Old' },
    );
    const outcome = await relocateFolderCache(io, {
      sourceCacheId: 'C:\\Old-recursive',
      targetCacheId: 'C:\\OLD-recursive',
      targetDirectoryPath: 'C:\\OLD',
      targetDirectoryName: 'OLD',
      oldIdPrefix: 'C:\\Old::',
      newIdPrefix: 'C:\\OLD::',
      parserVersion: PARSER_VERSION,
      now: NOW,
      sameStorage: true,
    });
    expect(outcome).toMatchObject({ cacheMoved: true, changedRecords: 1 });
    // Nothing was deleted — deleting the source would delete the new cache on
    // a case-insensitive filesystem.
    expect(deletedCaches).toEqual([]);
    expect(store.get('C:\\OLD-recursive')?.main).toMatchObject({
      id: 'C:\\OLD-recursive',
      directoryPath: 'C:\\OLD',
      directoryName: 'OLD',
    });
    expect(store.get('C:\\OLD-recursive')?.chunks.get(0)?.[0].id).toBe(
      'C:\\OLD::a.png',
    );
  });
});
