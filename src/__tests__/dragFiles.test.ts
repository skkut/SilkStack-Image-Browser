// @vitest-environment node
//
// Covers electron/dragFiles.mjs — the payload-precedence rule of the single
// `start-file-drag` handler. The app has two drag payload forms: the grid /
// table / stack views send the actual selection as `files`, while the viewer's
// drag-near-the-border gesture sends only the legacy directoryPath +
// relativePath pair. Both must keep working now that one handler serves them,
// and the selection list must win so a multi-file drag carries every file.
import { describe, expect, it } from 'vitest';
import path from 'path';

import { dragFilePaths } from '../../electron/dragFiles.mjs';

const ROOT = path.resolve('libs', 'A');
const OTHER_ROOT = path.resolve('libs', 'B');
const FILE_ONE = path.join(ROOT, 'one.png');
const FILE_TWO = path.join(ROOT, 'thumbs', 'two.webp');

describe('dragFilePaths', () => {
  it('uses the selection list and ignores the legacy pair when both exist', () => {
    const paths = dragFilePaths({
      files: [FILE_ONE, FILE_TWO],
      directoryPath: OTHER_ROOT,
      relativePath: 'legacy.png',
    });

    expect(paths).toEqual([path.resolve(FILE_ONE), path.resolve(FILE_TWO)]);
  });

  it('drops non-string and empty entries from the selection list', () => {
    const paths = dragFilePaths({
      files: [null, '', 42, FILE_ONE, undefined],
    });

    expect(paths).toEqual([path.resolve(FILE_ONE)]);
  });

  it('resolves the legacy pair, subfolder included (the viewer drag)', () => {
    const paths = dragFilePaths({
      directoryPath: ROOT,
      relativePath: 'thumbs/two.webp',
    });

    expect(paths).toHaveLength(1);
    expect(path.basename(paths[0])).toBe('two.webp');
    expect(path.basename(path.dirname(paths[0]))).toBe('thumbs');
  });

  it('falls back to the legacy pair when every listed file is unusable', () => {
    const paths = dragFilePaths({
      files: ['', null],
      directoryPath: ROOT,
      relativePath: 'one.png',
    });

    expect(paths).toEqual([path.resolve(ROOT, 'one.png')]);
  });

  it('returns nothing for an empty or malformed payload', () => {
    expect(dragFilePaths(undefined)).toEqual([]);
    expect(dragFilePaths(null)).toEqual([]);
    expect(dragFilePaths({})).toEqual([]);
    expect(dragFilePaths({ files: [] })).toEqual([]);
    expect(dragFilePaths({ directoryPath: 1, relativePath: 2 })).toEqual([]);
    expect(dragFilePaths({ directoryPath: ROOT })).toEqual([]);
  });
});
