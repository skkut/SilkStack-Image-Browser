import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const { deleteFileMock, removeAlbumMock, removeLensMock } = vi.hoisted(() => {
  global.localStorage = {
    getItem: vi.fn().mockReturnValue(null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    length: 0,
    key: vi.fn(),
  } as any;
  return {
    deleteFileMock: vi.fn(),
    removeAlbumMock: vi.fn().mockResolvedValue(undefined),
    removeLensMock: vi.fn().mockResolvedValue({ removed: 1, count: 0 }),
  };
});

vi.mock('../services/fileOperations', () => ({
  FileOperations: { deleteFile: deleteFileMock },
}));

vi.mock('@ai-images-browser/ai-intelligence', () => ({
  removeImagesFromAlbum: removeAlbumMock,
  removeImagesFromLens: removeLensMock,
}));

// The real grid needs a sized layout; this mock keeps the window's own wiring
// (favourite forwarding, viewer, selection bar, deletes) under test.
vi.mock('../components/ImageGrid', () => ({
  default: ({ images, onImageClick, onToggleFavorite }: any) => (
    <div data-testid="grid">
      {images.map((image: any) => (
        <div key={image.id}>
          <button
            type="button"
            data-testid={`open-${image.id}`}
            onClick={(event) => onImageClick(image, event)}
          >
            {image.name}
          </button>
          <button
            type="button"
            data-testid={`fav-${image.id}`}
            onClick={() => onToggleFavorite(image.id)}
          >
            fav
          </button>
          <span data-testid={`star-${image.id}`}>
            {image.isFavorite ? 'starred' : 'unstarred'}
          </span>
        </div>
      ))}
    </div>
  ),
}));

vi.mock('../components/SimilarityStackExpandedViewWrapper', () => ({
  default: ({ images, onBack, backLabel }: any) => (
    <div data-testid="stack-drilldown">
      <button type="button" onClick={onBack}>{`back-${backLabel}`}</button>
      {images.map((image: any) => (
        <span key={image.id}>{image.name}</span>
      ))}
    </div>
  ),
}));

import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CollectionWindow from '../components/CollectionWindow';
import { useImageStore } from '../store/useImageStore';
import { useSettingsStore } from '../store/useSettingsStore';
import type { CollectionWindowPayload } from '../types';

const payloadImage = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: `dir-1::img-${n}.png`,
  name: `img-${n}.png`,
  directoryId: 'dir-1',
  fileType: 'image/png',
  lastModified: 1700000000000 + n,
  isFavorite: false,
  metadata: {},
  metadataString: '',
  ...overrides,
});

const PAYLOAD: CollectionWindowPayload = {
  kind: 'album',
  collectionId: 'album-1',
  name: 'Favourites',
  imageList: [payloadImage(1), payloadImage(2)] as any,
  directoryPaths: { 'dir-1': 'C:\\Images' },
};

let deliver: ((payload: CollectionWindowPayload) => void) | null;
let api: Record<string, ReturnType<typeof vi.fn>>;
const alertMock = vi.fn();

beforeEach(() => {
  deliver = null;
  deleteFileMock.mockReset();
  deleteFileMock.mockResolvedValue({ success: true });
  removeAlbumMock.mockClear();
  removeLensMock.mockClear();
  alertMock.mockReset();
  (window as any).alert = alertMock;
  useSettingsStore.setState({ confirmOnDelete: false } as any);
  useImageStore.setState({
    images: [],
    filteredImages: [],
    selectedImages: new Set(),
    selectedImage: null,
    libraryStackContext: null,
    directories: [],
    annotations: new Map(),
  });
  api = {
    collectionWindowReady: vi.fn(),
    collectionWindowClose: vi.fn(),
    collectionWindowAction: vi.fn(),
    onCollectionWindowUpdate: vi.fn((cb: (p: CollectionWindowPayload) => void) => {
      deliver = cb;
      return () => {};
    }),
    openImageViewer: vi.fn().mockResolvedValue({ success: true }),
    getThumbnail: vi.fn().mockResolvedValue({ success: false }),
    getTheme: vi.fn().mockResolvedValue({ shouldUseDarkColors: true }),
    onThemeUpdated: vi.fn(() => () => {}),
  };
  (window as any).electronAPI = api;
  (URL as any).createObjectURL = vi.fn(() => 'blob:thumb');
  (URL as any).revokeObjectURL = vi.fn();
});

afterEach(() => {
  delete (window as any).electronAPI;
});

const mountWithPayload = async (payload: CollectionWindowPayload = PAYLOAD) => {
  render(<CollectionWindow />);
  await waitFor(() => expect(api.onCollectionWindowUpdate).toHaveBeenCalled());
  await act(async () => {
    deliver?.(payload);
  });
  await screen.findByTestId('grid');
};

describe('the popped-out collection window', () => {
  it('announces itself and loads the album snapshot into its own store', async () => {
    render(<CollectionWindow />);
    expect(screen.getByText('Loading collection…')).toBeTruthy();
    await waitFor(() => expect(api.collectionWindowReady).toHaveBeenCalledTimes(1));
  });

  it('renders the collection title, count, and images', async () => {
    await mountWithPayload();

    expect(screen.getByText('Album: Favourites')).toBeTruthy();
    expect(screen.getByText('2 images')).toBeTruthy();
    expect(screen.getByText('img-1.png')).toBeTruthy();
    expect(screen.getByText('img-2.png')).toBeTruthy();
    expect(useImageStore.getState().images).toHaveLength(2);
  });

  it('forwards a card favourite and updates the snapshot immediately', async () => {
    await mountWithPayload();

    fireEvent.click(screen.getByTestId('fav-dir-1::img-1.png'));

    expect(screen.getByTestId('star-dir-1::img-1.png').textContent).toBe('starred');
    expect(api.collectionWindowAction).toHaveBeenCalledWith({
      type: 'toggleFavorite',
      imageId: 'dir-1::img-1.png',
    });
  });

  it('opens the image viewer with the collection sequence', async () => {
    await mountWithPayload();

    fireEvent.click(screen.getByTestId('open-dir-1::img-2.png'));

    expect(api.openImageViewer).toHaveBeenCalledTimes(1);
    const call = api.openImageViewer.mock.calls[0][0];
    expect(call.imageId).toBe('dir-1::img-2.png');
    expect(call.currentIndex).toBe(1);
    expect(call.totalImages).toBe(2);
    expect(call.imageList).toHaveLength(2);
    expect(call.imageList[0].handle).toBeUndefined();
  });

  it('deletes selected files to trash, removes them locally, and tells the owner', async () => {
    await mountWithPayload();
    act(() => {
      useImageStore.setState({ selectedImages: new Set(['dir-1::img-1.png']) });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete Selected' }));

    await waitFor(() => expect(api.collectionWindowAction).toHaveBeenCalledWith({
      type: 'delete',
      imageIds: ['dir-1::img-1.png'],
    }));
    expect(deleteFileMock).toHaveBeenCalledTimes(1);
    expect(useImageStore.getState().images.map((image) => image.id)).toEqual([
      'dir-1::img-2.png',
    ]);
  });

  it('removes a selected photo from the album through the shared album storage', async () => {
    await mountWithPayload();
    act(() => {
      useImageStore.setState({ selectedImages: new Set(['dir-1::img-1.png']) });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove from Album' }));

    await waitFor(() =>
      expect(removeAlbumMock).toHaveBeenCalledWith('album-1', ['dir-1::img-1.png']),
    );
    expect(useImageStore.getState().images.map((image) => image.id)).toEqual([
      'dir-1::img-2.png',
    ]);
  });

  it('removes a selected photo from a Lens via the exclusion path', async () => {
    await mountWithPayload({ ...PAYLOAD, kind: 'lens', collectionId: 'lens-1', name: 'Foxes' });
    act(() => {
      useImageStore.setState({ selectedImages: new Set(['dir-1::img-1.png']) });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove from Lens' }));

    await waitFor(() =>
      expect(removeLensMock).toHaveBeenCalledWith('lens-1', [
        { id: 'dir-1::img-1.png', name: 'img-1.png', directoryId: 'dir-1' },
      ]),
    );
  });

  it('applies a live refresh to the snapshot', async () => {
    await mountWithPayload();

    await act(async () => {
      deliver?.({
        ...PAYLOAD,
        imageList: [payloadImage(2, { isFavorite: true }), payloadImage(3)] as any,
      });
    });

    await waitFor(() =>
      expect(useImageStore.getState().images.map((image) => image.id)).toEqual([
        'dir-1::img-2.png',
        'dir-1::img-3.png',
      ]),
    );
    expect(screen.getByText('img-3.png')).toBeTruthy();
    expect(useImageStore.getState().images[0].isFavorite).toBe(true);
  });

  it('drills into a stack with the collection back label and returns to the grid', async () => {
    const a = payloadImage(1, { stackGroupId: 'group-1' });
    const b = payloadImage(2, { stackGroupId: 'group-1' });
    const outsider = payloadImage(3, { stackGroupId: 'group-2' });
    await mountWithPayload({
      ...PAYLOAD,
      imageList: [a, b, outsider] as any,
    });

    act(() => {
      useImageStore.setState({
        libraryStackContext: { groupKey: 'group-1', basePrompt: 'prompt' },
      });
    });

    expect(await screen.findByTestId('stack-drilldown')).toBeTruthy();
    expect(screen.getByText('back-Album')).toBeTruthy();
    expect(screen.getByText('img-1.png')).toBeTruthy();
    expect(screen.getByText('img-2.png')).toBeTruthy();
    expect(screen.queryByText('img-3.png')).toBeNull();

    fireEvent.click(screen.getByText('back-Album'));
    await waitFor(() =>
      expect(useImageStore.getState().libraryStackContext).toBeNull(),
    );
    expect(await screen.findByTestId('grid')).toBeTruthy();
  });
});
