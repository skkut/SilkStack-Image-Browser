// @vitest-environment jsdom
//
// The host↔package contract for Albums search/sort. The package test suite
// cannot import the host's search helpers, so this pins the wiring: the
// wrapper must pass the global query, sort and random seed through, and the
// matcher it builds must use the library's real search semantics.
import { describe, it, expect, vi, beforeEach } from 'vitest';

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

vi.mock('@ai-images-browser/ai-intelligence', () => ({
  AlbumsView: (props: Record<string, unknown>) => {
    captured.props = props;
    return null;
  },
}));

import React from 'react';
import { render, waitFor } from '@testing-library/react';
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
} as unknown as IndexedImage;

describe('AlbumsViewWrapper search/sort wiring', () => {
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
    expect(typeof props.onClearImageSelection).toBe('function');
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
    expect(element.props.disableStacking).toBe(true);
    expect(element.props.disableFocus).toBe(true);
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
