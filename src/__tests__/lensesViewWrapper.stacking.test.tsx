// @vitest-environment jsdom
//
// The Lenses tab hands the same ImageGrid to the package as the Library and
// Albums tabs do. Stacking is driven by the global setting, and a stack card
// drills into the Library's expanded stack view narrowed to the Lens's own
// members.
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

vi.mock('@ai-images-browser/ai-intelligence', () => ({
  LensesView: (props: Record<string, unknown>) => {
    captured.props = props;
    return null;
  },
}));

import React from 'react';
import { render, waitFor, act } from '@testing-library/react';
import LensesViewWrapper from '../components/LensesViewWrapper';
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

const plainImage = {
  id: 'img-plain',
  name: 'plain.png',
} as unknown as IndexedImage;

beforeEach(() => {
  captured.props = null;
  grantLicense();
  useImageStore.setState({
    images: [plainImage],
    directories: [],
    annotations: new Map(),
    libraryStackContext: null,
    selectedImages: new Set(),
    searchQuery: '',
    sortOrder: 'date-desc',
    randomSeed: 1,
    baseModelTableVersion: 0,
    isLoading: false,
    indexingState: 'idle',
  });
});

afterEach(() => {
  delete (window as any).electronAPI;
});

describe('LensesViewWrapper stacking wiring', () => {
  it('hands ImageGrid to the package without the old stacking disable', async () => {
    render(<LensesViewWrapper />);
    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    const renderGrid = captured.props!.renderPhotoGrid as (
      spec: Record<string, unknown>,
    ) => React.ReactElement<Record<string, unknown>>;
    const element = renderGrid({
      lensId: 'lens-1',
      images: [plainImage],
      selectedImageIds: new Set<string>(),
      onImageClick: vi.fn(),
    });

    expect(element.props.images).toEqual([plainImage]);
    expect(element.props.imageSizeOverride).toBe(320);
    expect(element.props.scrollKeyOverride).toBe('lens:lens-1');
    expect(element.props.disableStacking).toBeUndefined();
    expect(element.props.disableFocus).toBe(true);
  });

  it('passes the starred-first display preference to LensesView', async () => {
    useSettingsStore.setState({ displayStarredFirst: true });
    render(<LensesViewWrapper />);

    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });
    expect(captured.props!.displayStarredFirst).toBe(true);

    useSettingsStore.setState({ displayStarredFirst: false });
  });

  it('drills into a stack opened from the Lens, narrowed to Lens members', async () => {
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
    });

    render(<LensesViewWrapper />);
    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    const renderGrid = captured.props!.renderPhotoGrid as (
      spec: Record<string, unknown>,
    ) => React.ReactElement<Record<string, unknown>>;
    const element = renderGrid({
      lensId: 'lens-1',
      images: [stackA, stackB, outsider],
      selectedImageIds: new Set<string>(),
      onImageClick: vi.fn(),
    });

    expect(element.props.images).toEqual([stackA, stackB]);
    expect(element.props.backLabel).toBe('Lens');
    expect(typeof element.props.onBack).toBe('function');

    act(() => {
      (element.props.onBack as () => void)();
    });
    expect(useImageStore.getState().libraryStackContext).toBeNull();
    expect(useSettingsStore.getState().isStackingEnabled).toBe(true);
  });

  it('opens the Lens in a new window with the resolved member images', async () => {
    const openCollectionWindow = vi.fn().mockResolvedValue({ success: true, windowId: 9 });
    (window as any).electronAPI = { openCollectionWindow };
    const member = {
      id: 'img-a',
      name: 'a.png',
      directoryId: 'dir-1',
      lastModified: 10,
    } as unknown as IndexedImage;
    useImageStore.setState({
      images: [member],
      directories: [{ id: 'dir-1', path: 'C:/Images' } as any],
    });

    render(<LensesViewWrapper />);
    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    const handler = captured.props!.onOpenInNewWindow as (info: {
      id: string;
      name: string;
      imageIds: string[];
    }) => void;
    expect(typeof handler).toBe('function');
    handler({ id: 'lens-1', name: 'Foxes', imageIds: ['img-a'] });

    await waitFor(() => expect(openCollectionWindow).toHaveBeenCalledTimes(1));
    const payload = openCollectionWindow.mock.calls[0][0];
    expect(payload).toMatchObject({
      kind: 'lens',
      collectionId: 'lens-1',
      name: 'Foxes',
    });
    expect(payload.imageList.map((raw: any) => raw.id)).toEqual(['img-a']);
  });
});
