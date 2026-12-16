import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const {
  deleteFileMock,
  removeAlbumMock,
  removeLensMock,
  getAlbumMock,
  listAlbumItemsMock,
  addImagesToAlbumMock,
  updateAlbumMock,
  deleteAlbumMock,
  getLensMock,
  listLensExclusionsMock,
  updateLensMock,
  deleteLensMock,
} = vi.hoisted(() => {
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
    getAlbumMock: vi.fn(),
    listAlbumItemsMock: vi.fn(),
    addImagesToAlbumMock: vi.fn(),
    updateAlbumMock: vi.fn(),
    deleteAlbumMock: vi.fn(),
    getLensMock: vi.fn(),
    listLensExclusionsMock: vi.fn(),
    updateLensMock: vi.fn(),
    deleteLensMock: vi.fn(),
  };
});

vi.mock('../services/fileOperations', () => ({
  FileOperations: { deleteFile: deleteFileMock },
}));

vi.mock('@ai-images-browser/ai-intelligence', async () => {
  const React = await import('react');
  return {
    removeImagesFromAlbum: removeAlbumMock,
    removeImagesFromLens: removeLensMock,
    getAlbum: getAlbumMock,
    listAlbumItems: listAlbumItemsMock,
    addImagesToAlbum: addImagesToAlbumMock,
    updateAlbum: updateAlbumMock,
    deleteAlbum: deleteAlbumMock,
    getLens: getLensMock,
    listLensExclusions: listLensExclusionsMock,
    updateLens: updateLensMock,
    deleteLens: deleteLensMock,
    LensFormModal: (props: any) =>
      React.createElement(
        'div',
        { 'data-testid': 'lens-form-modal' },
        React.createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'lens-rename-submit',
            onClick: () => {
              void props.onSubmit({
                name: 'Foxes Renamed',
                concept: 'new concept',
                description: 'new lens desc',
                matchStrength: 'broad',
              });
            },
          },
          'Save changes',
        ),
        props.onDelete
          ? React.createElement(
              'button',
              {
                type: 'button',
                'data-testid': 'lens-form-delete',
                onClick: () => props.onDelete(),
              },
              'Delete Lens…',
            )
          : null,
      ),
    LensRemovedPhotosModal: (props: any) =>
      React.createElement(
        'div',
        { 'data-testid': 'lens-removed-modal', 'data-count': props.exclusions?.length },
        React.createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'lens-restore-all',
            onClick: () =>
              void props.onRestore((props.exclusions || []).map((entry: any) => entry.imageId)),
          },
          'Restore all',
        ),
        React.createElement(
          'button',
          { type: 'button', onClick: () => props.onClose() },
          'Close',
        ),
      ),
    TAG_MODEL_OPTIONS: [
      {
        modelId: 'gemma-4-E2B-it-vision-q4f16_1-MLC',
        label: 'Gemma 4 E2B',
        vram: '~3.7 GB',
        tier: 'high',
        description: 'vision',
        capabilities: ['vision'],
      },
    ],
    AlbumLoraCaptionsModal: (props: any) =>
      React.createElement(
        'div',
        {
          'data-testid': 'lora-modal',
          'data-album': props.album?.name,
          'data-count': props.images?.length,
        },
        'LoRA captions stub',
      ),
    AlbumImagePickerModal: (props: any) =>
      React.createElement(
        'div',
        { 'data-testid': 'picker-modal', 'data-count': props.images?.length },
        React.createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'picker-add',
            onClick: () => {
              void props.onAdd(['dir-1::img-3.png']).catch(() => {});
            },
          },
          'Add selected',
        ),
      ),
    AlbumFormModal: (props: any) =>
      React.createElement(
        'div',
        { 'data-testid': 'album-form-modal' },
        React.createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'rename-submit',
            onClick: () => {
              void props.onSubmit('Renamed', 'New description');
            },
          },
          'Save changes',
        ),
        props.onDelete
          ? React.createElement(
              'button',
              {
                type: 'button',
                'data-testid': 'album-form-delete',
                onClick: () => props.onDelete(),
              },
              'Delete album…',
            )
          : null,
      ),
    AlbumModal: (props: any) =>
      React.createElement(
        'div',
        {
          'data-testid': 'album-delete-modal',
          role: 'dialog',
          'aria-label': props.title,
        },
        props.children,
        props.footer,
      ),
    AddToAlbumDialog: (props: any) =>
      React.createElement('div', {
        'data-testid': 'add-to-album-modal',
        'data-count': props.images?.length,
      }),
    canCompareImages: () => false,
  };
});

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
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import CollectionWindow from '../components/CollectionWindow';
import { useImageStore } from '../store/useImageStore';
import { useSettingsStore } from '../store/useSettingsStore';
import type { CollectionWindowPayload } from '../types';
import { computeLicenseStamp } from '../services/aiFeatureAccess';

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
  description: 'For training',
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
  getAlbumMock.mockReset().mockResolvedValue({
    id: 'album-1',
    name: 'Favourites',
    description: 'For training',
    imageCount: 2,
    createdAt: 1,
    updatedAt: 1,
  });
  listAlbumItemsMock.mockReset().mockResolvedValue([{ imageId: 'dir-1::img-1.png' }]);
  addImagesToAlbumMock.mockReset().mockResolvedValue(1);
  updateAlbumMock.mockReset().mockImplementation(async (id: string, patch: any) => ({
    id,
    name: patch.name ?? 'Favourites',
    description: patch.description ?? undefined,
    imageCount: 2,
    createdAt: 1,
    updatedAt: 2,
  }));
  deleteAlbumMock.mockReset().mockResolvedValue(undefined);
  getLensMock.mockReset().mockResolvedValue({
    id: 'lens-1',
    name: 'Foxes',
    concept: 'red foxes in snow',
    description: 'Winter animals',
    matchStrength: 'balanced',
    revision: 1,
    matchState: 'ready',
    imageCount: 2,
    createdAt: 1,
    updatedAt: 1,
  });
  listLensExclusionsMock.mockReset().mockResolvedValue([]);
  updateLensMock.mockReset().mockImplementation(async (id: string, patch: any) => ({
    id,
    name: patch.name ?? 'Foxes',
    concept: patch.concept ?? 'red foxes in snow',
    description: patch.description ?? undefined,
    matchStrength: patch.matchStrength ?? 'balanced',
    revision: 2,
    matchState: 'pending',
    imageCount: 2,
    createdAt: 1,
    updatedAt: 2,
  }));
  deleteLensMock.mockReset().mockResolvedValue(undefined);
  alertMock.mockReset();
  (window as any).alert = alertMock;
  useSettingsStore.setState({ confirmOnDelete: false, displayStarredFirst: false } as any);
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
    requestLibrarySnapshot: vi.fn().mockResolvedValue({
      imageList: [payloadImage(1), payloadImage(2), payloadImage(3)],
      directoryPaths: { 'dir-1': 'C:\\Images' },
    }),
    exportLoraDataset: vi.fn().mockResolvedValue({ success: true, canceled: true }),
    openDirectory: vi.fn().mockResolvedValue({ success: true }),
    runCollectionLensAction: vi.fn().mockResolvedValue({ success: true }),
    saveSettings: vi.fn().mockResolvedValue(undefined),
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

const waitForButton = async (name: string | RegExp): Promise<HTMLButtonElement> => {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  return button as HTMLButtonElement;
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

  it.each(['album', 'lens'] as const)(
    'orders starred photos first in a popped-out %s window',
    async (kind) => {
      useSettingsStore.setState({ displayStarredFirst: true } as any);
      const payload: CollectionWindowPayload = {
        ...PAYLOAD,
        kind,
        collectionId: kind === 'album' ? 'album-1' : 'lens-1',
        name: kind === 'album' ? 'Favourites' : 'Foxes',
        description: '',
        imageList: [
          payloadImage(1),
          payloadImage(2, { isFavorite: true }),
          payloadImage(3),
        ] as any,
      };
      await mountWithPayload(payload);

      const openButtons = within(screen.getByTestId('grid'))
        .getAllByRole('button')
        .filter((button) => button.getAttribute('data-testid')?.startsWith('open-'));
      expect(openButtons.map((button) => button.textContent)).toEqual([
        'img-2.png',
        'img-1.png',
        'img-3.png',
      ]);
    },
  );

  describe('album controls', () => {
    it('shows the album name, description and header actions only for albums', async () => {
      await mountWithPayload();

      const controls = screen.getByTestId('album-window-controls');
      expect(controls).toBeTruthy();
      expect(within(controls).getByRole('heading', { name: 'Favourites' })).toBeTruthy();
      expect(within(controls).getByText('For training')).toBeTruthy();
      expect(await screen.findByRole('button', { name: /LoRA captions/ })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Add photos' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Edit album' })).toBeTruthy();
      // Delete lives inside the Edit album dialog, not in the header.
      expect(screen.queryByRole('button', { name: 'Delete album' })).toBeNull();
    });

    it('does not show album controls in a popped-out Lens window', async () => {
      await mountWithPayload({
        ...PAYLOAD,
        kind: 'lens',
        collectionId: 'lens-1',
        name: 'Foxes',
      });

      expect(screen.queryByTestId('album-window-controls')).toBeNull();
      expect(screen.queryByRole('button', { name: /LoRA captions/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Add photos' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Edit album' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Delete album' })).toBeNull();
    });

    it('opens the LoRA captions modal with the album and its images', async () => {
      await mountWithPayload();

      fireEvent.click(await waitForButton(/LoRA captions/));

      const modal = await screen.findByTestId('lora-modal');
      expect(modal.getAttribute('data-album')).toBe('Favourites');
      expect(modal.getAttribute('data-count')).toBe('2');
    });

    it('renames the album through shared storage and updates the title', async () => {
      await mountWithPayload();

      fireEvent.click(await waitForButton('Edit album'));
      fireEvent.click(await screen.findByTestId('rename-submit'));

      await waitFor(() =>
        expect(updateAlbumMock).toHaveBeenCalledWith('album-1', {
          name: 'Renamed',
          description: 'New description',
        }),
      );
      await waitFor(() => expect(screen.getByText('Album: Renamed')).toBeTruthy());
      expect(api.collectionWindowAction).toHaveBeenCalledWith({ type: 'albumsChanged' });
    });

    it('offers album deletion inside the Edit album dialog and confirms it', async () => {
      await mountWithPayload();

      fireEvent.click(await waitForButton('Edit album'));
      const editModal = await screen.findByTestId('album-form-modal');
      fireEvent.click(within(editModal).getByTestId('album-form-delete'));

      const modal = await screen.findByTestId('album-delete-modal');
      fireEvent.click(within(modal).getByRole('button', { name: 'Delete album' }));

      await waitFor(() => expect(deleteAlbumMock).toHaveBeenCalledWith('album-1'));
      expect(api.collectionWindowAction).toHaveBeenCalledWith({ type: 'albumsChanged' });
      expect(api.collectionWindowClose).toHaveBeenCalled();
    });

    it('adds photos from a main-window snapshot through the picker', async () => {
      await mountWithPayload();

      fireEvent.click(await waitForButton('Add photos'));

      await waitFor(() => expect(api.requestLibrarySnapshot).toHaveBeenCalledTimes(1));
      const picker = await screen.findByTestId('picker-modal');
      expect(picker.getAttribute('data-count')).toBe('3');
      expect(listAlbumItemsMock).toHaveBeenCalledWith('album-1');

      fireEvent.click(within(picker).getByTestId('picker-add'));

      await waitFor(() =>
        expect(addImagesToAlbumMock).toHaveBeenCalledWith('album-1', [
          { id: 'dir-1::img-3.png', name: 'img-3.png', directoryId: 'dir-1' },
        ]),
      );
      expect(api.collectionWindowAction).toHaveBeenCalledWith({ type: 'albumsChanged' });
      await waitFor(() => expect(screen.queryByTestId('picker-modal')).toBeNull());
    });

    it('offers Add to Album for a selection through the shared dialog', async () => {
      await mountWithPayload();
      act(() => {
        useImageStore.setState({
          selectedImages: new Set(['dir-1::img-1.png', 'dir-1::img-2.png']),
        });
      });

      const addButton = await screen.findByRole('button', { name: 'Add to Album' });
      fireEvent.click(addButton);

      const dialog = await screen.findByTestId('add-to-album-modal');
      expect(dialog.getAttribute('data-count')).toBe('2');
    });
  });

  describe('Lens controls', () => {
    const LENS_PAYLOAD: CollectionWindowPayload = {
      ...PAYLOAD,
      kind: 'lens',
      collectionId: 'lens-1',
      name: 'Foxes',
      description: 'Winter animals',
    };

    const grantAiModelFeatures = () => {
      const now = Date.now();
      useSettingsStore.setState({
        aiFeaturesEnabled: true,
        licenseStatus: 'valid',
        licenseKey: 'TEST-KEY',
        licenseLastValidated: now,
        licenseStamp: computeLicenseStamp('TEST-KEY', 'valid', now),
        licenseProduct: 'lifetime',
      } as any);
    };

    it('shows Lens controls and no LoRA captioning in a Lens window', async () => {
      listLensExclusionsMock.mockResolvedValue([
        {
          id: 'lens-1::dir-1::img-3.png',
          lensId: 'lens-1',
          imageId: 'dir-1::img-3.png',
          imageName: 'img-3.png',
          excludedAt: 1,
        },
      ]);
      await mountWithPayload(LENS_PAYLOAD);

      const controls = screen.getByTestId('lens-window-controls');
      expect(controls).toBeTruthy();
      expect(await within(controls).findByRole('heading', { name: 'Foxes' })).toBeTruthy();
      await within(controls).findByText('red foxes in snow');
      expect(within(controls).getByText('Balanced')).toBeTruthy();
      expect(within(controls).getByRole('button', { name: '1 removed' })).toBeTruthy();
      expect(within(controls).getByRole('button', { name: /Recompute/ })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Edit Lens' })).toBeTruthy();
      // Album controls (especially LoRA captions) stay out of Lens windows.
      expect(screen.queryByTestId('album-window-controls')).toBeNull();
      expect(screen.queryByRole('button', { name: /LoRA captions/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Add photos' })).toBeNull();
    });

    it('does not show Lens controls in an Album window', async () => {
      await mountWithPayload();
      expect(screen.queryByTestId('lens-window-controls')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Edit Lens' })).toBeNull();
    });

    it('recomputes matches through the main window', async () => {
      grantAiModelFeatures();
      await mountWithPayload(LENS_PAYLOAD);

      const button = await screen.findByRole('button', { name: /Recompute/ });
      await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(button);

      await waitFor(() =>
        expect(api.runCollectionLensAction).toHaveBeenCalledWith({
          type: 'recompute',
          lensId: 'lens-1',
        }),
      );
    });

    it('edits Lens details and requests a recompute when concept or strength changes', async () => {
      await mountWithPayload(LENS_PAYLOAD);

      fireEvent.click(await waitForButton('Edit Lens'));
      fireEvent.click(await screen.findByTestId('lens-rename-submit'));

      await waitFor(() =>
        expect(updateLensMock).toHaveBeenCalledWith('lens-1', {
          name: 'Foxes Renamed',
          concept: 'new concept',
          description: 'new lens desc',
          matchStrength: 'broad',
        }),
      );
      await waitFor(() =>
        expect(api.runCollectionLensAction).toHaveBeenCalledWith({
          type: 'recompute',
          lensId: 'lens-1',
        }),
      );
      expect(api.collectionWindowAction).toHaveBeenCalledWith({ type: 'lensesChanged' });
      await waitFor(() => expect(screen.getByText('Lens: Foxes Renamed')).toBeTruthy());
    });

    it('deletes a Lens from inside Edit Lens after confirmation', async () => {
      await mountWithPayload(LENS_PAYLOAD);

      fireEvent.click(await waitForButton('Edit Lens'));
      const editModal = await screen.findByTestId('lens-form-modal');
      fireEvent.click(within(editModal).getByTestId('lens-form-delete'));

      const deleteModal = await screen.findByTestId('album-delete-modal');
      fireEvent.click(within(deleteModal).getByRole('button', { name: 'Delete Lens' }));

      await waitFor(() => expect(deleteLensMock).toHaveBeenCalledWith('lens-1'));
      expect(api.collectionWindowAction).toHaveBeenCalledWith({ type: 'lensesChanged' });
      expect(api.collectionWindowClose).toHaveBeenCalled();
    });

    it('opens Removed photos and restores through the main window', async () => {
      const exclusion = {
        id: 'lens-1::dir-1::img-3.png',
        lensId: 'lens-1',
        imageId: 'dir-1::img-3.png',
        imageName: 'img-3.png',
        excludedAt: 1,
      };
      listLensExclusionsMock
        .mockResolvedValueOnce([exclusion])
        .mockResolvedValueOnce([exclusion])
        .mockResolvedValue([]);
      await mountWithPayload(LENS_PAYLOAD);

      fireEvent.click(await screen.findByRole('button', { name: '1 removed' }));
      await waitFor(() => expect(api.requestLibrarySnapshot).toHaveBeenCalled());
      const modal = await screen.findByTestId('lens-removed-modal');
      expect(modal.getAttribute('data-count')).toBe('1');

      fireEvent.click(within(modal).getByTestId('lens-restore-all'));
      await waitFor(() =>
        expect(api.runCollectionLensAction).toHaveBeenCalledWith({
          type: 'restore',
          lensId: 'lens-1',
          imageIds: ['dir-1::img-3.png'],
        }),
      );
    });

    it('tells the main window when photos are removed from a Lens', async () => {
      await mountWithPayload(LENS_PAYLOAD);
      act(() => {
        useImageStore.setState({ selectedImages: new Set(['dir-1::img-1.png']) });
      });

      fireEvent.click(screen.getByRole('button', { name: 'Remove from Lens' }));

      await waitFor(() =>
        expect(api.collectionWindowAction).toHaveBeenCalledWith({ type: 'lensesChanged' }),
      );
    });
  });
});
