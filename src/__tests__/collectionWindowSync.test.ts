import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  global.localStorage = {
    getItem: vi.fn().mockReturnValue(null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    length: 0,
    key: vi.fn(),
  } as any;
});

const storageMocks = vi.hoisted(() => ({
  listAlbumItems: vi.fn(),
  getAlbum: vi.fn(),
  listLensItems: vi.fn(),
  getLens: vi.fn(),
  subscribeAlbums: vi.fn(),
  subscribeLenses: vi.fn(),
}));

vi.mock('@ai-images-browser/ai-intelligence', () => storageMocks);

import { renderHook, act } from '@testing-library/react';
import { useCollectionWindowSync } from '../hooks/useCollectionWindowSync';
import { useImageStore } from '../store/useImageStore';
import type { CollectionKind, CollectionWindowPayload, IndexedImage } from '../types';

const image = (id: string, lastModified: number, overrides: Partial<IndexedImage> = {}): IndexedImage =>
  ({
    id,
    name: id.split('::').pop() ?? id,
    directoryId: 'dir-1',
    metadata: {},
    metadataString: '',
    lastModified,
    models: [],
    loras: [],
    scheduler: '',
    dimensions: '512x512',
    handle: {} as FileSystemFileHandle,
    ...overrides,
  }) as IndexedImage;

const DIRECTORY = { id: 'dir-1', path: 'C:\\Images', name: 'Images' } as any;

let opened: ((data: { windowId: number; kind: CollectionKind; collectionId: string }) => void) | null;
let closed: ((data: { windowId: number }) => void) | null;
let updateCollectionWindow: ReturnType<typeof vi.fn>;
let getOpenCollectionWindows: ReturnType<typeof vi.fn>;
let albumsListener: (() => void) | null;

const flushPush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const mountWithOpenWindow = async (
  windowId = 11,
  kind: CollectionKind = 'album',
  collectionId = 'album-1',
) => {
  renderHook(() => useCollectionWindowSync());
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  act(() => {
    opened?.({ windowId, kind, collectionId });
  });
};

const lastPayload = (): CollectionWindowPayload =>
  updateCollectionWindow.mock.calls.at(-1)?.[1] as CollectionWindowPayload;

beforeEach(() => {
  vi.useFakeTimers();
  opened = null;
  closed = null;
  albumsListener = null;
  updateCollectionWindow = vi.fn();
  getOpenCollectionWindows = vi.fn().mockResolvedValue([]);

  storageMocks.listAlbumItems.mockReset().mockResolvedValue([{ imageId: 'dir-1::a.png' }]);
  storageMocks.getAlbum
    .mockReset()
    .mockResolvedValue({ name: 'Favourites', description: 'For training' });
  storageMocks.listLensItems.mockReset().mockResolvedValue([{ imageId: 'dir-1::a.png' }]);
  storageMocks.getLens.mockReset().mockResolvedValue({ name: 'Foxes' });
  storageMocks.subscribeAlbums.mockReset().mockImplementation((callback: () => void) => {
    albumsListener = callback;
    return () => {};
  });
  storageMocks.subscribeLenses.mockReset().mockReturnValue(() => {});

  (window as any).electronAPI = {
    onCollectionWindowOpened: (callback: typeof opened) => {
      opened = callback;
      return () => {};
    },
    onCollectionWindowClosed: (callback: typeof closed) => {
      closed = callback;
      return () => {};
    },
    getOpenCollectionWindows,
    updateCollectionWindow,
  };

  useImageStore.setState({
    images: [image('dir-1::a.png', 100), image('dir-1::other.png', 50)],
    annotations: new Map(),
    directories: [DIRECTORY],
    selectedFolders: new Set(),
    excludedFolders: new Set(),
    includeSubfolders: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
  delete (window as any).electronAPI;
});

describe('keeping an open collection window current', () => {
  it('pushes the album members the library holds now, newest first', async () => {
    await mountWithOpenWindow();

    act(() => {
      useImageStore.setState({
        images: [
          image('dir-1::a.png', 100),
          image('dir-1::b.png', 200),
          image('dir-1::other.png', 50),
        ],
      });
    });
    storageMocks.listAlbumItems.mockResolvedValue([
      { imageId: 'dir-1::a.png' },
      { imageId: 'dir-1::b.png' },
    ]);
    await flushPush();

    expect(updateCollectionWindow).toHaveBeenCalledTimes(1);
    const [windowId, payload] = updateCollectionWindow.mock.calls[0];
    expect(windowId).toBe(11);
    expect(payload).toMatchObject({
      kind: 'album',
      collectionId: 'album-1',
      name: 'Favourites',
      description: 'For training',
    });
    expect(payload.imageList.map((raw: any) => raw.id)).toEqual([
      'dir-1::b.png',
      'dir-1::a.png',
    ]);
  });

  it('refreshes when the album storage changes even if the library did not', async () => {
    await mountWithOpenWindow();
    act(() => {
      useImageStore.setState({
        images: [image('dir-1::a.png', 100), image('dir-1::b.png', 200)],
      });
    });
    await flushPush();
    updateCollectionWindow.mockClear();

    storageMocks.listAlbumItems.mockResolvedValue([
      { imageId: 'dir-1::a.png' },
      { imageId: 'dir-1::b.png' },
    ]);
    await act(async () => {
      albumsListener?.();
    });
    await flushPush();

    expect(updateCollectionWindow).toHaveBeenCalledTimes(1);
    expect(lastPayload().imageList.map((raw: any) => raw.id)).toEqual([
      'dir-1::b.png',
      'dir-1::a.png',
    ]);
  });

  it('uses the Lens storage and name for a Lens window', async () => {
    storageMocks.listLensItems.mockResolvedValue([{ imageId: 'dir-1::a.png' }]);
    await mountWithOpenWindow(12, 'lens', 'lens-1');

    act(() => {
      useImageStore.setState({ images: [image('dir-1::a.png', 100)] });
    });
    await flushPush();

    expect(lastPayload()).toMatchObject({
      kind: 'lens',
      collectionId: 'lens-1',
      name: 'Foxes',
    });
  });

  it('stops pushing after the window closes', async () => {
    await mountWithOpenWindow();
    act(() => {
      closed?.({ windowId: 11 });
    });
    act(() => {
      useImageStore.setState({ images: [image('dir-1::a.png', 150)] });
    });
    await flushPush();

    expect(updateCollectionWindow).not.toHaveBeenCalled();
  });
});
