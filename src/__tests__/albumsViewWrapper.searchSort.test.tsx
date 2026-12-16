// @vitest-environment jsdom
//
// The host↔package contract for Albums search/sort. The package test suite
// cannot import the host's search helpers, so this pins the wiring: the
// wrapper must pass the global query, sort and random seed through, and the
// matcher it builds must use the library's real search semantics.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  global.localStorage = {
    getItem: vi.fn().mockReturnValue(null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    length: 0,
    key: vi.fn(),
  } as unknown as Storage;
});

const captured = vi.hoisted(() => ({
  props: null as Record<string, unknown> | null,
}));

const captionMocks = vi.hoisted(() => ({
  ensureAlbumCaptionModel: vi.fn(),
  generateAlbumCaptionFromFile: vi.fn(),
  releaseAlbumCaptionModel: vi.fn(),
  getAlbumCaptionModelState: vi.fn(() => ({
    modelId: null,
    status: 'idle',
    progress: 0,
    text: '',
    error: null,
  })),
  useAlbumCaptionModelState: vi.fn(() => ({
    modelId: null,
    status: 'idle',
    progress: 0,
    text: '',
    error: null,
  })),
}));

vi.mock('@ai-images-browser/ai-intelligence', () => ({
  AlbumsView: (props: Record<string, unknown>) => {
    captured.props = props;
    return null;
  },
  TAG_MODEL_OPTIONS: [
    {
      modelId: 'Qwen3-1.7B-q4f16_1-MLC',
      label: 'Qwen3 1.7B',
      vram: '~1.2 GB',
      tier: 'low',
      description: 'text-only',
      capabilities: [],
    },
    {
      modelId: 'gemma-4-E2B-it-vision-q4f16_1-MLC',
      label: 'Gemma 4 E2B',
      vram: '~3.7 GB',
      tier: 'high',
      description: 'vision',
      capabilities: ['vision'],
    },
  ],
}));

vi.mock('../services/albumCaptionService', () => ({
  ensureAlbumCaptionModel: captionMocks.ensureAlbumCaptionModel,
  generateAlbumCaptionFromFile: captionMocks.generateAlbumCaptionFromFile,
  releaseAlbumCaptionModel: captionMocks.releaseAlbumCaptionModel,
  getAlbumCaptionModelState: captionMocks.getAlbumCaptionModelState,
  useAlbumCaptionModelState: captionMocks.useAlbumCaptionModelState,
}));

import React from 'react';
import { render, waitFor, act } from '@testing-library/react';
import AlbumsViewWrapper from '../components/AlbumsViewWrapper';
import { useImageStore } from '../store/useImageStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { computeLicenseStamp } from '../services/aiFeatureAccess';
import type { IndexedImage } from '../types';

const grantLicense = () => {
  const now = Date.now();
  useSettingsStore.setState({
    aiFeaturesEnabled: true,
    licenseStatus: 'valid',
    licenseKey: 'TEST-KEY',
    licenseLastValidated: now,
    licenseStamp: computeLicenseStamp('TEST-KEY', 'valid', now),
    licenseProduct: 'lifetime',
  });
};

const catImage = {
  id: 'img-cat',
  name: 'cat.png',
  tags: ['cat'],
  handle: { _filePath: 'C:\\Images\\cat.png' },
} as unknown as IndexedImage;
const VISION_MODEL_ID = 'gemma-4-E2B-it-vision-q4f16_1-MLC';
const TEXT_MODEL_ID = 'Qwen3-1.7B-q4f16_1-MLC';

describe('AlbumsViewWrapper search/sort wiring', () => {
  afterEach(() => {
    delete (window as any).electronAPI;
  });

  beforeEach(() => {
    captured.props = null;
    grantLicense();
    useImageStore.setState({
      images: [catImage],
      directories: [],
      searchQuery: 'cat',
      sortOrder: 'asc',
      randomSeed: 42,
      baseModelTableVersion: 0,
      isLoading: false,
      indexingState: 'idle',
    });
  });

  it('passes the global query, sort and random seed to AlbumsView', async () => {
    render(<AlbumsViewWrapper />);

    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    const props = captured.props!;
    expect(props.searchQuery).toBe('cat');
    expect(props.sortOrder).toBe('asc');
    expect(props.randomSeed).toBe(42);
    // The Library grid and its selection store are handed to the package.
    expect(typeof props.renderPhotoGrid).toBe('function');
    expect(props.selectedImageIds).toBeInstanceOf(Set);
    expect(typeof props.onToggleImageSelection).toBe('function');
  });

  it('builds the matcher from the library search rules', async () => {
    render(<AlbumsViewWrapper />);

    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    const matcher = captured.props!.searchMatcher as (entry: unknown) => boolean;
    expect(typeof matcher).toBe('function');
    expect(matcher(catImage)).toBe(true);
    expect(
      matcher({ id: 'img-dog', name: 'dog.png', tags: ['dog'] }),
    ).toBe(false);
  });

  it('passes the starred-first display preference to AlbumsView', async () => {
    useSettingsStore.setState({ displayStarredFirst: true });
    render(<AlbumsViewWrapper />);

    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });
    expect(captured.props!.displayStarredFirst).toBe(true);

    useSettingsStore.setState({ displayStarredFirst: false });
  });

  it('passes a null matcher while the query is empty', async () => {
    useImageStore.setState({ searchQuery: '' });
    render(<AlbumsViewWrapper />);

    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    expect(captured.props!.searchMatcher).toBeNull();
  });

  it('renders the Library ImageGrid for the host grid slot', async () => {
    render(<AlbumsViewWrapper />);

    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    const renderGrid = captured.props!.renderPhotoGrid as (
      spec: Record<string, unknown>,
    ) => React.ReactElement<Record<string, unknown>>;
    const element = renderGrid({
      albumId: 'album-1',
      images: [catImage],
      selectedImageIds: new Set<string>(),
      onImageClick: vi.fn(),
    });

    // AutoSizer wrapper receives the grid props unchanged.
    expect(element.props.images).toEqual([catImage]);
    expect(element.props.imageSizeOverride).toBe(320);
    expect(element.props.scrollKeyOverride).toBe('album:album-1');
    // Stacking follows the global setting now — the old hard disable is gone.
    expect(element.props.disableStacking).toBeUndefined();
    expect(element.props.disableFocus).toBe(true);
  });

  it('drills into a stack opened from the album, narrowed to album members', async () => {
    const stackA = {
      id: 'img-a',
      name: 'a.png',
      stackGroupId: 'group-1',
    } as unknown as IndexedImage;
    const stackB = {
      id: 'img-b',
      name: 'b.png',
      stackGroupId: 'group-1',
    } as unknown as IndexedImage;
    const outsider = {
      id: 'img-c',
      name: 'c.png',
      stackGroupId: 'group-2',
    } as unknown as IndexedImage;
    useImageStore.setState({
      images: [stackA, stackB, outsider],
      annotations: new Map(),
      libraryStackContext: { groupKey: 'group-1', basePrompt: 'prompt' },
      searchQuery: '',
    });

    render(<AlbumsViewWrapper />);
    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    const renderGrid = captured.props!.renderPhotoGrid as (
      spec: Record<string, unknown>,
    ) => React.ReactElement<Record<string, unknown>>;
    const element = renderGrid({
      albumId: 'album-1',
      images: [stackA, stackB, outsider],
      selectedImageIds: new Set<string>(),
      onImageClick: vi.fn(),
    });

    // The drill-down shows only this album's two stack members, labelled
    // for the album it came from.
    expect(element.props.images).toEqual([stackA, stackB]);
    expect(element.props.backLabel).toBe('Album');
    expect(typeof element.props.onBack).toBe('function');

    act(() => {
      (element.props.onBack as () => void)();
    });
    expect(useImageStore.getState().libraryStackContext).toBeNull();
    expect(useSettingsStore.getState().isStackingEnabled).toBe(true);
  });

  it('opens the album in a new window with the resolved member images', async () => {
    const openCollectionWindow = vi.fn().mockResolvedValue({ success: true, windowId: 9 });
    (window as any).electronAPI = { openCollectionWindow };
    const memberA = {
      id: 'img-a',
      name: 'a.png',
      directoryId: 'dir-1',
      lastModified: 10,
    } as unknown as IndexedImage;
    const memberB = {
      id: 'img-b',
      name: 'b.png',
      directoryId: 'dir-1',
      lastModified: 20,
    } as unknown as IndexedImage;
    useImageStore.setState({
      images: [memberA, memberB],
      directories: [{ id: 'dir-1', path: 'C:/Images' } as any],
    });

    render(<AlbumsViewWrapper />);
    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    const handler = captured.props!.onOpenInNewWindow as (info: {
      id: string;
      name: string;
      imageIds: string[];
    }) => void;
    expect(typeof handler).toBe('function');
    handler({ id: 'album-1', name: 'Favourites', imageIds: ['img-a', 'img-b'] });

    await waitFor(() => expect(openCollectionWindow).toHaveBeenCalledTimes(1));
    const payload = openCollectionWindow.mock.calls[0][0];
    expect(payload).toMatchObject({
      kind: 'album',
      collectionId: 'album-1',
      name: 'Favourites',
    });
    expect(payload.imageList.map((raw: any) => raw.id)).toEqual(['img-b', 'img-a']);
  });

  it('puts the Library selection toolbar in the album footer', async () => {
    useImageStore.setState({ selectedImages: new Set(['img-cat']) });
    render(<AlbumsViewWrapper />);

    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    const footer = captured.props!.footer as React.ReactElement<{
      children: unknown;
    }>;
    expect(footer.props.children).toBeTruthy();
  });

  describe('album-aware selection', () => {
    const alpha = { id: 'img-a', name: 'alpha.png' } as unknown as IndexedImage;
    const beta = { id: 'img-b', name: 'beta.png' } as unknown as IndexedImage;
    const gamma = { id: 'img-c', name: 'gamma.png' } as unknown as IndexedImage;
    const order = [alpha, beta, gamma];

    const clickWith = async (
      event: Partial<React.MouseEvent>,
      image: IndexedImage,
    ) => {
      render(<AlbumsViewWrapper />);
      await waitFor(() => {
        expect(captured.props).not.toBeNull();
      });
      const handler = captured.props!.onImageClick as (
        target: unknown,
        event: unknown,
        sequence: unknown,
      ) => void;
      handler(image, event, order);
    };

    beforeEach(() => {
      useImageStore.setState({
        images: order,
        selectedImages: new Set<string>(),
        selectionAnchorId: null,
        selectedImage: null,
        clusterNavigationContext: null,
      });
    });

    it('extends the selection along the album order on Shift+click', async () => {
      useImageStore.setState({
        selectedImages: new Set(['img-c']),
        selectionAnchorId: 'img-c',
      });

      await clickWith({ shiftKey: true }, alpha);

      expect([...useImageStore.getState().selectedImages].sort()).toEqual([
        'img-a',
        'img-b',
        'img-c',
      ]);
    });

    it('toggles a single photo on Ctrl+click without opening it', async () => {
      await clickWith({ ctrlKey: true }, beta);

      expect([...useImageStore.getState().selectedImages]).toEqual(['img-b']);
      expect(useImageStore.getState().selectedImage).toBeNull();
    });

    it('opens the album-scoped viewer sequence on a plain click', async () => {
      await clickWith({}, beta);

      expect(useImageStore.getState().selectedImage?.id).toBe('img-b');
      expect(
        useImageStore
          .getState()
          .clusterNavigationContext?.map((entry) => entry.id),
      ).toEqual(['img-a', 'img-b', 'img-c']);
    });
  });
});

describe('AlbumsViewWrapper LoRA captions adapter', () => {
  beforeEach(() => {
    captured.props = null;
    grantLicense();
    useSettingsStore.setState({ aiTagModel: VISION_MODEL_ID });
    useImageStore.setState({
      images: [catImage],
      directories: [],
      searchQuery: '',
      sortOrder: 'asc',
      randomSeed: 42,
      baseModelTableVersion: 0,
      isLoading: false,
      indexingState: 'idle',
    });
    captionMocks.ensureAlbumCaptionModel.mockReset().mockResolvedValue(undefined);
    captionMocks.generateAlbumCaptionFromFile.mockReset().mockResolvedValue('a cat on a sofa');
    captionMocks.releaseAlbumCaptionModel.mockReset();
  });

  afterEach(() => {
    delete (window as any).electronAPI;
  });

  async function renderWrapper() {
    render(<AlbumsViewWrapper />);
    await waitFor(() => expect(captured.props).not.toBeNull());
    // Wait for the async Auto-Tag catalog to settle.
    await waitFor(() =>
      expect((captured.props!.loraCaptions as any).model.available).toBe(true),
    );
    return captured.props!.loraCaptions as any;
  }

  it('reports the selected vision model as available with its label', async () => {
    const adapter = await renderWrapper();
    expect(adapter.model).toMatchObject({
      available: true,
      modelId: VISION_MODEL_ID,
      label: 'Gemma 4 E2B',
    });
    adapter.loadModel();
    await waitFor(() => expect(captionMocks.ensureAlbumCaptionModel).toHaveBeenCalledWith(VISION_MODEL_ID));
  });

  it('disables captioning when the selected Auto-Tag model has no vision capability', async () => {
    useSettingsStore.setState({ aiTagModel: TEXT_MODEL_ID });
    render(<AlbumsViewWrapper />);
    await waitFor(() => expect(captured.props).not.toBeNull());
    await waitFor(() => {
      const adapter = captured.props!.loraCaptions as any;
      expect(adapter.model.available).toBe(false);
    });
    const adapter = captured.props!.loraCaptions as any;
    expect(adapter.model.reason).toMatch(/no vision capability/);
    await expect(adapter.loadModel()).rejects.toThrow(/no vision capability/);
    await expect(adapter.generateCaption(catImage)).rejects.toThrow(/no vision capability/);
    expect(captionMocks.ensureAlbumCaptionModel).not.toHaveBeenCalled();
  });

  it('generates captions through the service with the resolved image path', async () => {
    const adapter = await renderWrapper();
    const caption = await adapter.generateCaption(catImage);
    expect(caption).toBe('a cat on a sofa');
    expect(captionMocks.generateAlbumCaptionFromFile).toHaveBeenCalledWith(
      'C:\\Images\\cat.png',
      VISION_MODEL_ID,
      undefined,
    );
  });

  it('exports captioned entries through the Electron IPC with the trigger-word prefix', async () => {
    const exportLoraDataset = vi.fn().mockResolvedValue({
      success: true,
      canceled: false,
      folder: 'D:\\out',
      exported: 1,
      errors: [],
    });
    const openDirectory = vi.fn().mockResolvedValue({ success: true });
    (window as any).electronAPI = { exportLoraDataset, openDirectory };
    const adapter = await renderWrapper();

    const result = await adapter.exportDataset(
      'Training set',
      [{ image: catImage, caption: 'a cat on a sofa' }],
      { triggerWord: 'tok_style' },
    );

    expect(exportLoraDataset).toHaveBeenCalledWith({
      items: [
        {
          sourcePath: 'C:\\Images\\cat.png',
          fileName: 'cat.png',
          caption: 'tok_style, a cat on a sofa',
        },
      ],
    });
    expect(result).toMatchObject({ success: true, folder: 'D:\\out', exported: 1 });
    adapter.openFolder('D:\\out');
    expect(openDirectory).toHaveBeenCalledWith('D:\\out');
  });
});

