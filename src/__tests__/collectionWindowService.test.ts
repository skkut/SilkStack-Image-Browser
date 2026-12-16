import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  buildCollectionWindowPayload,
  canOpenCollectionWindow,
  openCollectionInNewWindow,
} from '../services/collectionWindowService';
import type { IndexedImage } from '../types';

const image = (id: string, lastModified: number, extra: Record<string, unknown> = {}) =>
  ({
    id,
    name: `${id}.png`,
    directoryId: 'C:/images',
    lastModified,
    handle: { _filePath: `${id}-abs.png`, getFile: vi.fn() },
    thumbnailUrl: 'blob:renderer-local',
    thumbnailStatus: 'ready',
    ...extra,
  }) as unknown as IndexedImage;

beforeEach(() => {
  (window as any).electronAPI = {
    openCollectionWindow: vi.fn().mockResolvedValue({ success: true, windowId: 12 }),
  };
});

afterEach(() => {
  delete (window as any).electronAPI;
});

describe('collectionWindowService', () => {
  it('builds a newest-first payload with stripped handles and directory paths', () => {
    const payload = buildCollectionWindowPayload(
      'album',
      'album-1',
      'Favourites',
      [image('old', 100), image('new', 300)],
      [{ id: 'C:/images', path: 'C:/images' }],
      'For training',
    );

    expect(payload.kind).toBe('album');
    expect(payload.collectionId).toBe('album-1');
    expect(payload.name).toBe('Favourites');
    expect(payload.description).toBe('For training');
    expect(payload.imageList.map((entry: any) => entry.id)).toEqual(['new', 'old']);
    expect((payload.imageList[0] as any).handle).toBeUndefined();
    expect((payload.imageList[0] as any).thumbnailUrl).toBeUndefined();
    expect((payload.imageList[0] as any).handlePath).toBe('new-abs.png');
    expect(payload.directoryPaths).toEqual({ 'C:/images': 'C:/images' });
  });

  it('opens the window for a Lens with the same payload shape', async () => {
    const opened = await openCollectionInNewWindow({
      kind: 'lens',
      collectionId: 'lens-1',
      name: 'Foxes',
      images: [image('a', 1)],
      directories: [{ id: 'C:/images', path: 'C:/images' }],
    });

    expect(opened).toBe(true);
    const call = (window as any).electronAPI.openCollectionWindow.mock.calls[0][0];
    expect(call).toMatchObject({ kind: 'lens', collectionId: 'lens-1', name: 'Foxes' });
  });

  it('reports unavailable builds and refused windows without throwing', async () => {
    (window as any).electronAPI = {};
    expect(canOpenCollectionWindow()).toBe(false);
    expect(
      await openCollectionInNewWindow({
        kind: 'album',
        collectionId: 'a',
        name: 'A',
        images: [],
        directories: [],
      }),
    ).toBe(false);

    (window as any).electronAPI = {
      openCollectionWindow: vi.fn().mockResolvedValue({ success: false, error: 'nope' }),
    };
    expect(
      await openCollectionInNewWindow({
        kind: 'album',
        collectionId: 'a',
        name: 'A',
        images: [],
        directories: [],
      }),
    ).toBe(false);
  });
});
