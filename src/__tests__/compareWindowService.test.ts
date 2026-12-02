import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { IndexedImage } from '../types';
import {
  buildCompareWindowPayload,
  canOpenCompareWindow,
  isComparableImage,
  openCompareInNewWindow,
} from '../services/compareWindowService';

const originalElectronAPI = (window as unknown as { electronAPI?: unknown }).electronAPI;

function makeImage(overrides: Partial<Record<string, unknown>> = {}): IndexedImage {
  return {
    id: 'dir1::a.png',
    name: 'a.png',
    directoryId: 'dir1',
    dimensions: '1024x1024',
    fileType: 'image/png',
    metadata: {},
    handle: { _filePath: 'C:\\Images\\a.png' },
    ...overrides,
  } as unknown as IndexedImage;
}

const directories = [{ id: 'dir1', path: 'C:\\Images' }];

beforeEach(() => {
  (window as any).electronAPI = {
    openCompareWindow: vi.fn(async () => ({ success: true, windowId: 7 })),
  };
});

afterEach(() => {
  if (originalElectronAPI === undefined) {
    delete (window as any).electronAPI;
  } else {
    (window as any).electronAPI = originalElectronAPI;
  }
  vi.restoreAllMocks();
});

describe('isComparableImage', () => {
  it('accepts stills, including GIFs', () => {
    expect(isComparableImage(makeImage({ fileType: 'image/png' }))).toBe(true);
    expect(isComparableImage(makeImage({ name: 'a.gif', fileType: 'image/gif' }))).toBe(true);
  });

  it('refuses video containers', () => {
    expect(isComparableImage(makeImage({ fileType: 'video/mp4' }))).toBe(false);
    expect(isComparableImage(makeImage({ name: 'clip.mp4', fileType: undefined }))).toBe(false);
    expect(isComparableImage(makeImage({ name: 'clip.webm', fileType: undefined }))).toBe(false);
  });
});

describe('buildCompareWindowPayload', () => {
  it('resolves both images to media URLs, left then right', () => {
    const payload = buildCompareWindowPayload(
      [makeImage({ id: 'dir1::left.png', name: 'left.png' }), makeImage({ id: 'dir1::right.png', name: 'right.png' })],
      directories,
    );

    expect(payload).not.toBeNull();
    expect(payload!.left.name).toBe('left.png');
    expect(payload!.right.name).toBe('right.png');
    expect(payload!.left.src).toMatch(/^silkstack-media:\/\/local\//);
    expect(payload!.right.src).toMatch(/^silkstack-media:\/\/local\//);
    expect(payload!.left.dimensions).toBe('1024x1024');
  });

  it('normalizes the display multiplication sign', () => {
    const payload = buildCompareWindowPayload(
      [
        makeImage({ dimensions: '1024×1536' }),
        makeImage({ id: 'dir1::b.png', name: 'b.png', dimensions: '1024×1536' }),
      ],
      directories,
    );

    expect(payload?.left.dimensions).toBe('1024x1536');
    expect(payload?.right.dimensions).toBe('1024x1536');
  });

  it('falls back to metadata width/height when the string is missing', () => {
    const payload = buildCompareWindowPayload(
      [
        makeImage({ dimensions: undefined, metadata: { width: 512, height: 768 } }),
        makeImage({
          id: 'dir1::b.png',
          name: 'b.png',
          dimensions: undefined,
          metadata: {},
        }),
      ],
      directories,
    );

    expect(payload?.left.dimensions).toBe('512x768');
    // Unknown shape stays unknown rather than inventing "1x1".
    expect(payload?.right.dimensions).toBeUndefined();
  });

  it('returns null unless exactly two images are given', () => {
    expect(buildCompareWindowPayload([makeImage()], directories)).toBeNull();
    expect(buildCompareWindowPayload([], directories)).toBeNull();
  });

  it('returns null when a path cannot be resolved', () => {
    const payload = buildCompareWindowPayload(
      [
        makeImage({ handle: {} }),
        makeImage({ id: 'dir-unknown::b.png', name: 'b.png', directoryId: 'dir-unknown', handle: {} }),
      ],
      directories,
    );

    // No handle path and no absolute id tail → `getImageMediaUrl` refuses.
    expect(payload).toBeNull();
  });
});

describe('openCompareInNewWindow', () => {
  it('hands the pair to the main process', async () => {
    const opened = await openCompareInNewWindow(
      [
        makeImage({ id: 'dir1::left.png', name: 'left.png' }),
        makeImage({ id: 'dir1::right.png', name: 'right.png' }),
      ],
      directories,
    );

    expect(opened).toBe(true);
    const open = (window as any).electronAPI.openCompareWindow as ReturnType<typeof vi.fn>;
    expect(open).toHaveBeenCalledTimes(1);

    const payload = open.mock.calls[0][0];
    expect(payload.left.name).toBe('left.png');
    expect(payload.right.name).toBe('right.png');
    expect(payload.left.src).toContain('silkstack-media://');
  });

  it('refuses videos and non-pairs without touching IPC', async () => {
    expect(
      await openCompareInNewWindow(
        [makeImage({ name: 'clip.mp4', fileType: 'video/mp4' }), makeImage({ id: 'dir1::b.png' })],
        directories,
      ),
    ).toBe(false);
    expect(
      await openCompareInNewWindow([makeImage()], directories),
    ).toBe(false);

    expect((window as any).electronAPI.openCompareWindow).not.toHaveBeenCalled();
  });

  it('reports false when the main process refuses', async () => {
    (window as any).electronAPI.openCompareWindow = vi.fn(async () => ({
      success: false,
      error: 'nope',
    }));

    const opened = await openCompareInNewWindow(
      [makeImage(), makeImage({ id: 'dir1::b.png', name: 'b.png' })],
      directories,
    );

    expect(opened).toBe(false);
  });
});

describe('canOpenCompareWindow', () => {
  it('is true when the preload exposes the IPC', () => {
    expect(canOpenCompareWindow()).toBe(true);
  });

  it('is false without the desktop bridge', () => {
    delete (window as any).electronAPI;
    expect(canOpenCompareWindow()).toBe(false);
  });
});
