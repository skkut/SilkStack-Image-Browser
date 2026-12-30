// @vitest-environment node
//
// Pure folder-rename planning (src/services/folderRename.ts). The fake
// filesystem paths mirror the Windows test fixtures used by the relocation
// tests; the assertions cover both root renames and subfolder renames, plus
// the path-keyed settings re-key and the shared name validation rules.
import { describe, expect, it } from 'vitest';
import {
  buildFolderRenamePlan,
  folderDisplayName,
  parentFolderPath,
  rekeyFolderPreferences,
  rekeyPathSet,
  remapPathKey,
  validateFolderName,
} from '../services/folderRename';
import type { FolderPreference } from '../services/folderPreferencesStorage';
import type { Directory, IndexedImage } from '../types';

const ROOT = 'C:\\Library';
const OTHER = 'C:\\Other';

const makeDirectory = (path: string, name = path.split('\\').pop() || path): Directory => ({
  id: path,
  path,
  name,
  handle: {} as FileSystemDirectoryHandle,
  visible: true,
  isConnected: true,
});

const makeImage = (
  directoryId: string,
  name: string,
  lastModified = 111,
): IndexedImage => ({
  id: `${directoryId}::${name}`,
  name,
  directoryId,
  directoryName: directoryId.split('\\').pop() || directoryId,
  handle: {
    _filePath: `${directoryId}\\${name.split('/').join('\\')}`,
    name: name.split('/').pop(),
    kind: 'file',
  } as unknown as FileSystemFileHandle,
  metadata: {} as IndexedImage['metadata'],
  metadataString: '',
  lastModified,
  models: [],
  loras: [],
  scheduler: '',
});

const scanMap = (entries: Array<[string, boolean]>) =>
  new Map(entries.map(([path, scan]) => [path.replace(/\\/g, '/').toLowerCase(), scan]));

describe('validation and path helpers', () => {
  it('accepts ordinary folder names and trims whitespace', () => {
    expect(validateFolderName('My Folder')).toEqual({ valid: true });
    expect(validateFolderName('  New folder  ')).toEqual({ valid: true });
  });

  it('rejects empty, relative, separator and Windows-reserved names', () => {
    for (const bad of ['', '   ', '.', '..', 'a/b', 'a\\b', 'a:b', 'a*b', 'bad?name', 'trailing.', 'trailing .', 'CON', 'nul.txt']) {
      expect(validateFolderName(bad).valid, bad).toBe(false);
    }
    expect(validateFolderName('x'.repeat(256)).valid).toBe(false);
  });

  it('handles both separator styles at roots and nested folders', () => {
    expect(folderDisplayName('C:\\Library\\cats')).toBe('cats');
    expect(folderDisplayName('/home/user/cats/')).toBe('cats');
    expect(parentFolderPath('C:\\Library\\cats')).toBe('C:\\Library');
    expect(parentFolderPath('C:\\Library')).toBe('C:\\');
    expect(parentFolderPath('/home/user/cats')).toBe('/home/user');
    expect(parentFolderPath('/cats')).toBe('/');
  });
});

describe('buildFolderRenamePlan — root rename', () => {
  it('re-maps every image id and cache id while keeping relative names', () => {
    const images = [
      makeImage(ROOT, 'a.png'),
      makeImage(ROOT, 'sub/b.png'),
      makeImage(OTHER, 'c.png'),
    ];
    const directories = [makeDirectory(ROOT), makeDirectory(OTHER)];

    const plan = buildFolderRenamePlan({
      images,
      directories,
      oldFolderPath: ROOT,
      newFolderPath: 'C:\\Renamed',
      scanSubfoldersByRoot: scanMap([[ROOT, true], [OTHER, true]]),
    });

    expect(plan.moves).toHaveLength(2);
    const a = plan.moves.find((m) => m.oldName === 'a.png')!;
    expect(a).toMatchObject({
      oldImageId: `${ROOT}::a.png`,
      newImageId: 'C:\\Renamed::a.png',
      newName: 'a.png',
      oldAbsolutePath: 'C:\\Library\\a.png',
      newAbsolutePath: 'C:\\Renamed\\a.png',
      targetRootId: 'C:\\Renamed',
      targetRootName: 'Renamed',
      sourceCacheId: 'C:\\Library-recursive',
      targetCacheId: 'C:\\Renamed-recursive',
      oldLastModified: 111,
      newLastModified: 111,
    });
    const b = plan.moves.find((m) => m.oldName === 'sub/b.png')!;
    expect(b.newImageId).toBe('C:\\Renamed::sub/b.png');
    expect(b.newAbsolutePath).toBe('C:\\Renamed\\sub\\b.png');

    expect(plan.directoryUpdates).toEqual([
      {
        directoryId: ROOT,
        newId: 'C:\\Renamed',
        newPath: 'C:\\Renamed',
        newName: 'Renamed',
      },
    ]);
    expect(plan.affectedDirectoryIds).toEqual([ROOT]);

    // Both cache variants are rewritten so the one not currently selected in
    // preferences is not left behind at the old root path.
    expect(plan.folderCaches).toHaveLength(2);
    expect(plan.folderCaches.map((op) => op.sourceCacheId).sort()).toEqual([
      'C:\\Library-flat',
      'C:\\Library-recursive',
    ]);
    for (const op of plan.folderCaches) {
      expect(op).toMatchObject({
        targetDirectoryPath: 'C:\\Renamed',
        targetDirectoryName: 'Renamed',
        oldIdPrefix: `${ROOT}::`,
        newIdPrefix: 'C:\\Renamed::',
        oldNamePrefix: '',
        newNamePrefix: '',
      });
      expect(op.targetCacheId).toContain('C:\\Renamed-');
    }
  });

  it('re-maps a nested root that lives under the renamed folder', () => {
    const inner = 'C:\\Library\\Sub\\Inner';
    const plan = buildFolderRenamePlan({
      images: [makeImage(inner, 'pic.png')],
      directories: [makeDirectory(inner, 'Inner')],
      oldFolderPath: 'C:\\Library\\Sub',
      newFolderPath: 'C:\\Library\\Renamed',
      scanSubfoldersByRoot: scanMap([[inner, false]]),
    });

    expect(plan.directoryUpdates).toEqual([
      {
        directoryId: inner,
        newId: 'C:\\Library\\Renamed\\Inner',
        newPath: 'C:\\Library\\Renamed\\Inner',
        newName: 'Inner',
      },
    ]);
    expect(plan.moves[0]).toMatchObject({
      oldImageId: `${inner}::pic.png`,
      newImageId: 'C:\\Library\\Renamed\\Inner::pic.png',
      targetRootId: 'C:\\Library\\Renamed\\Inner',
      targetRootName: 'Inner',
      sourceCacheId: 'C:\\Library\\Sub\\Inner-flat',
      targetCacheId: 'C:\\Library\\Renamed\\Inner-flat',
    });
    expect(plan.folderCaches[0]).toMatchObject({
      oldIdPrefix: `${inner}::`,
      newIdPrefix: 'C:\\Library\\Renamed\\Inner::',
      targetDirectoryPath: 'C:\\Library\\Renamed\\Inner',
      targetDirectoryName: 'Inner',
    });
  });

  it('re-maps ids when only the case of a root changes', () => {
    const plan = buildFolderRenamePlan({
      images: [makeImage(ROOT, 'sub/a.png')],
      directories: [makeDirectory(ROOT)],
      oldFolderPath: ROOT,
      newFolderPath: 'C:\\library',
      scanSubfoldersByRoot: scanMap([[ROOT, true]]),
    });
    expect(plan.moves).toHaveLength(1);
    expect(plan.moves[0]).toMatchObject({
      newImageId: 'C:\\library::sub/a.png',
      targetRootId: 'C:\\library',
      targetCacheId: 'C:\\library-recursive',
    });
    expect(plan.directoryUpdates[0].newPath).toBe('C:\\library');
  });
});

describe('buildFolderRenamePlan — subfolder rename', () => {
  it('rewrites only images under the renamed prefix, keeping the root id', () => {
    const images = [
      makeImage(ROOT, 'cats/a.png'),
      makeImage(ROOT, 'cats/deep/b.png'),
      makeImage(ROOT, 'dogs/c.png'),
    ];
    const plan = buildFolderRenamePlan({
      images,
      directories: [makeDirectory(ROOT)],
      oldFolderPath: 'C:\\Library\\cats',
      newFolderPath: 'C:\\Library\\kittens',
      scanSubfoldersByRoot: scanMap([[ROOT, true]]),
    });

    expect(plan.directoryUpdates).toEqual([]);
    expect(plan.affectedDirectoryIds).toEqual([ROOT]);
    expect(plan.moves).toHaveLength(2);
    expect(plan.moves.map((m) => m.newName).sort()).toEqual([
      'kittens/a.png',
      'kittens/deep/b.png',
    ]);
    for (const move of plan.moves) {
      expect(move.targetRootId).toBe(ROOT);
      expect(move.sourceCacheId).toBe('C:\\Library-recursive');
      expect(move.targetCacheId).toBe('C:\\Library-recursive');
      expect(move.newImageId).toBe(`${ROOT}::${move.newName}`);
    }
    const deep = plan.moves.find((m) => m.newName === 'kittens/deep/b.png')!;
    expect(deep.newAbsolutePath).toBe('C:\\Library\\kittens\\deep\\b.png');

    expect(plan.folderCaches).toHaveLength(2);
    for (const op of plan.folderCaches) {
      expect(op).toMatchObject({
        sourceCacheId: op.targetCacheId,
        targetDirectoryPath: ROOT,
        targetDirectoryName: 'Library',
        oldIdPrefix: `${ROOT}::`,
        newIdPrefix: `${ROOT}::`,
        oldNamePrefix: 'cats',
        newNamePrefix: 'kittens',
      });
    }
  });

  it('rewrites only the casing for a case-only subfolder rename', () => {
    const plan = buildFolderRenamePlan({
      images: [makeImage(ROOT, 'cats/a.png'), makeImage(ROOT, 'dogs/b.png')],
      directories: [makeDirectory(ROOT)],
      oldFolderPath: 'C:\\Library\\cats',
      newFolderPath: 'C:\\Library\\Cats',
      scanSubfoldersByRoot: scanMap([[ROOT, true]]),
    });
    expect(plan.moves).toHaveLength(1);
    expect(plan.moves[0]).toMatchObject({
      oldName: 'cats/a.png',
      newName: 'Cats/a.png',
      newImageId: `${ROOT}::Cats/a.png`,
    });
    expect(plan.folderCaches[0]).toMatchObject({
      oldNamePrefix: 'cats',
      newNamePrefix: 'Cats',
    });
  });

  it('still matches an image name whose folder casing differs from the OS path', () => {
    const plan = buildFolderRenamePlan({
      images: [makeImage(ROOT, 'CATS/a.png')],
      directories: [makeDirectory(ROOT)],
      oldFolderPath: 'C:\\Library\\cats',
      newFolderPath: 'C:\\Library\\kittens',
      scanSubfoldersByRoot: scanMap([[ROOT, true]]),
    });
    expect(plan.moves).toHaveLength(1);
    expect(plan.moves[0].newName).toBe('kittens/a.png');
  });

  it('returns an empty plan for a folder outside every root', () => {
    const plan = buildFolderRenamePlan({
      images: [makeImage(ROOT, 'a.png')],
      directories: [makeDirectory(ROOT)],
      oldFolderPath: 'D:\\Elsewhere\\cats',
      newFolderPath: 'D:\\Elsewhere\\kittens',
      scanSubfoldersByRoot: scanMap([[ROOT, true]]),
    });
    expect(plan.moves).toEqual([]);
    expect(plan.folderCaches).toEqual([]);
    expect(plan.affectedDirectoryIds).toEqual([]);
  });
});

describe('path-keyed folder settings re-key', () => {
  it('maps exact and descendant paths, leaves siblings alone', () => {
    expect(
      remapPathKey('C:\\Library\\Cats', 'C:\\Library\\Cats', 'C:\\Library\\Kittens'),
    ).toBe('c:/library/kittens');
    expect(
      remapPathKey(
        'C:\\Library\\Cats\\Deep',
        'C:\\Library\\Cats',
        'C:\\Library\\Kittens',
      ),
    ).toBe('c:/library/kittens/deep');
    expect(
      remapPathKey('C:\\Library\\Cats2', 'C:\\Library\\Cats', 'C:\\Library\\Kittens'),
    ).toBeNull();
    expect(
      remapPathKey('C:\\Library\\Dogs', 'C:\\Library\\Cats', 'C:\\Library\\Kittens'),
    ).toBeNull();
  });

  it('rekeys selected and excluded folder sets', () => {
    const selected = new Set([
      'c:/library/cats',
      'c:/library/cats/deep',
      'c:/library/dogs',
    ]);
    const result = rekeyPathSet(selected, 'C:\\Library\\Cats', 'C:\\Library\\Kittens');
    expect(result.changed).toBe(true);
    expect(Array.from(result.values).sort()).toEqual([
      'c:/library/dogs',
      'c:/library/kittens',
      'c:/library/kittens/deep',
    ]);

    const untouched = rekeyPathSet(
      new Set(['c:/library/dogs']),
      'C:\\Library\\Cats',
      'C:\\Library\\Kittens',
    );
    expect(untouched.changed).toBe(false);
  });

  it('rekeys folder preferences and reports what must be re-saved', () => {
    const oldKey = 'c:/library/cats';
    const deepKey = 'c:/library/cats/deep';
    const dogKey = 'c:/library/dogs';
    const map = new Map<string, FolderPreference>([
      [oldKey, { path: oldKey, emoji: '🐱', scanSubfolders: true }],
      [deepKey, { path: deepKey, emoji: '🌙' }],
      [dogKey, { path: dogKey, emoji: '🐶' }],
    ]);

    const { preferences, changed } = rekeyFolderPreferences(
      map,
      'C:\\Library\\Cats',
      'C:\\Library\\Kittens',
    );

    expect(Array.from(preferences.keys()).sort()).toEqual([
      'c:/library/dogs',
      'c:/library/kittens',
      'c:/library/kittens/deep',
    ]);
    expect(preferences.get('c:/library/kittens')).toEqual({
      path: 'c:/library/kittens',
      emoji: '🐱',
      scanSubfolders: true,
    });
    expect(preferences.get('c:/library/kittens/deep')?.emoji).toBe('🌙');
    expect(preferences.get('c:/library/dogs')?.emoji).toBe('🐶');
    expect(changed.map((entry) => entry.oldKey).sort()).toEqual([oldKey, deepKey]);
  });
});
