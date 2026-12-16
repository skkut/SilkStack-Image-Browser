import { describe, expect, it, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  exportLoraDatasetToDirectory,
  sanitizeFileName,
} from '../../electron/loraDatasetExport.mjs';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lora-export-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function writeSource(dir: string, name: string, bytes: string): string {
  const full = path.join(dir, name);
  fs.writeFileSync(full, bytes);
  return full;
}

describe('exportLoraDatasetToDirectory', () => {
  it('copies each photo with a same-stem .txt caption next to it', async () => {
    const source = makeTempDir();
    const dest = makeTempDir();
    const a = writeSource(source, 'fox.png', 'PNG-A');
    const b = writeSource(source, 'cat.webp', 'WEBP-B');

    const result = await exportLoraDatasetToDirectory(dest, [
      { sourcePath: a, fileName: 'fox.png', caption: '  a red fox in snow  ' },
      { sourcePath: b, fileName: 'cat.webp', caption: 'an orange cat' },
    ]);

    expect(result).toEqual({ exported: 2, errors: [] });
    expect(fs.readFileSync(path.join(dest, 'fox.png'), 'utf8')).toBe('PNG-A');
    expect(fs.readFileSync(path.join(dest, 'fox.txt'), 'utf8')).toBe('a red fox in snow');
    expect(fs.readFileSync(path.join(dest, 'cat.webp'), 'utf8')).toBe('WEBP-B');
    expect(fs.readFileSync(path.join(dest, 'cat.txt'), 'utf8')).toBe('an orange cat');
  });

  it('deduplicates stems across images so no two photos share a caption file', async () => {
    const source = makeTempDir();
    const dest = makeTempDir();
    const png = writeSource(source, 'a.png', 'png');
    const jpg = writeSource(source, 'a.jpg', 'jpg');

    const result = await exportLoraDatasetToDirectory(dest, [
      { sourcePath: png, fileName: 'a.png', caption: 'first caption' },
      { sourcePath: jpg, fileName: 'a.jpg', caption: 'second caption' },
    ]);

    expect(result).toEqual({ exported: 2, errors: [] });
    expect(fs.readdirSync(dest).sort()).toEqual(['a-2.jpg', 'a-2.txt', 'a.png', 'a.txt']);
    expect(fs.readFileSync(path.join(dest, 'a.txt'), 'utf8')).toBe('first caption');
    expect(fs.readFileSync(path.join(dest, 'a-2.txt'), 'utf8')).toBe('second caption');
  });

  it('never overwrites existing files in the destination folder', async () => {
    const source = makeTempDir();
    const dest = makeTempDir();
    fs.writeFileSync(path.join(dest, 'fox.png'), 'EXISTING IMAGE');
    fs.writeFileSync(path.join(dest, 'fox.txt'), 'EXISTING CAPTION');
    const fox = writeSource(source, 'fox.png', 'NEW IMAGE');

    const result = await exportLoraDatasetToDirectory(dest, [
      { sourcePath: fox, fileName: 'fox.png', caption: 'new caption' },
    ]);

    expect(result).toEqual({ exported: 1, errors: [] });
    expect(fs.readFileSync(path.join(dest, 'fox.png'), 'utf8')).toBe('EXISTING IMAGE');
    expect(fs.readFileSync(path.join(dest, 'fox.txt'), 'utf8')).toBe('EXISTING CAPTION');
    expect(fs.readFileSync(path.join(dest, 'fox-2.png'), 'utf8')).toBe('NEW IMAGE');
    expect(fs.readFileSync(path.join(dest, 'fox-2.txt'), 'utf8')).toBe('new caption');
  });

  it('never loses content when stems would collide with an existing .txt only', async () => {
    const source = makeTempDir();
    const dest = makeTempDir();
    fs.writeFileSync(path.join(dest, 'photo.txt'), 'taken');
    const photo = writeSource(source, 'photo.png', 'img');

    const result = await exportLoraDatasetToDirectory(dest, [
      { sourcePath: photo, fileName: 'photo.png', caption: 'caption' },
    ]);

    expect(result.exported).toBe(1);
    expect(fs.existsSync(path.join(dest, 'photo-2.png'))).toBe(true);
    expect(fs.readFileSync(path.join(dest, 'photo.txt'), 'utf8')).toBe('taken');
    expect(fs.readFileSync(path.join(dest, 'photo-2.txt'), 'utf8')).toBe('caption');
  });

  it('sanitizes file names and writes into a new destination folder', async () => {
    const source = makeTempDir();
    const parent = makeTempDir();
    const dest = path.join(parent, 'dataset');
    const img = writeSource(source, 'weird.png', 'img');

    const result = await exportLoraDatasetToDirectory(dest, [
      { sourcePath: img, fileName: '../evil:name.png', caption: 'c' },
      { sourcePath: img, fileName: 'CON.png', caption: 'reserved' },
    ]);

    expect(result.exported).toBe(2);
    const files = fs.readdirSync(dest).sort();
    expect(files.some((name) => name.includes('evil'))).toBe(true);
    expect(files.some((name) => name.startsWith('_CON'))).toBe(true);
    expect(fs.readdirSync(source)).toEqual(['weird.png']);
  });

  it('skips missing files and empty captions, reporting them, and continues', async () => {
    const source = makeTempDir();
    const dest = makeTempDir();
    const good = writeSource(source, 'good.png', 'good');

    const result = await exportLoraDatasetToDirectory(dest, [
      { sourcePath: path.join(source, 'missing.png'), fileName: 'missing.png', caption: 'x' },
      { sourcePath: good, fileName: 'good.png', caption: '   ' },
      { sourcePath: good, fileName: 'good.png', caption: 'real caption' },
    ]);

    expect(result.exported).toBe(1);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toContain('missing.png');
    expect(result.errors[1]).toContain('empty caption');
    expect(fs.readFileSync(path.join(dest, 'good.txt'), 'utf8')).toBe('real caption');
  });

  it('sanitizeFileName strips directories, invalid characters and reserved names', () => {
    expect(sanitizeFileName('C:\\folder\\pic.png')).toBe('pic.png');
    expect(sanitizeFileName('../../x.png')).toBe('x.png');
    expect(sanitizeFileName('a<b>c:d.png')).toBe('a_b_c_d.png');
    expect(sanitizeFileName('CON.png')).toBe('_CON.png');
    expect(sanitizeFileName('   ')).toBe('image');
  });
});
