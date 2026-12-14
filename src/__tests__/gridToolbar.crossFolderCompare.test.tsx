import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The store is persisted, so localStorage must exist before it is imported.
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

import React from 'react';
import GridToolbar from '../components/GridToolbar';
import { useImageStore } from '../store/useImageStore';
import type { IndexedImage } from '../types';

const access = vi.hoisted(() => ({ enabled: true }));

vi.mock('../services/aiFeatureAccess', () => ({
  useAiFeaturesEnabled: () => access.enabled,
}));

vi.mock('@ai-images-browser/ai-intelligence', () => ({
  canCompareImages: (images: Array<{ dimensions?: string }>) =>
    images.length === 2 &&
    typeof images[0]?.dimensions === 'string' &&
    images[0].dimensions === images[1].dimensions,
}));

const originalElectronAPI = (window as unknown as { electronAPI?: unknown }).electronAPI;

function makeImage(
  id: string,
  name: string,
  directoryId: string,
  filePath: string,
): IndexedImage {
  return {
    id,
    name,
    directoryId,
    dimensions: '1024x1024',
    fileType: 'image/png',
    metadata: {},
    handle: { _filePath: filePath },
  } as unknown as IndexedImage;
}

const imageA = makeImage('dirA::a.png', 'a.png', 'dirA', 'C:\\FolderA\\a.png');
const imageB = makeImage('dirB::b.png', 'b.png', 'dirB', 'C:\\FolderB\\b.png');
const directories = [
  { id: 'dirA', path: 'C:\\FolderA' },
  { id: 'dirB', path: 'C:\\FolderB' },
];

/** Let the lazy compare-module import settle. */
async function flushModuleLoad(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  access.enabled = true;
  (window as any).electronAPI = {
    openCompareWindow: vi.fn(async () => ({ success: true, windowId: 9 })),
  };
  useImageStore.setState({
    images: [imageA, imageB],
    selectedImages: new Set([imageA.id, imageB.id]),
    selectionAnchorId: imageB.id,
    selectedModels: [],
    selectedBaseModels: [],
    selectedLoras: [],
    selectedSchedulers: [],
    selectedTags: [],
    searchQuery: '',
    showFavoritesOnly: false,
    advancedFilters: {},
  });
});

afterEach(() => {
  cleanup();
  if (originalElectronAPI === undefined) {
    delete (window as any).electronAPI;
  } else {
    (window as any).electronAPI = originalElectronAPI;
  }
  vi.clearAllMocks();
});

describe('GridToolbar selection resolution across folders', () => {
  it('offers Compare when the two selected images live in different folders and only one is on screen', async () => {
    const open = (window as any).electronAPI.openCompareWindow as ReturnType<typeof vi.fn>;

    // The sidebar is narrowed to folder B, so only image B is in the grid.
    // Image A was selected earlier in folder A and is still in the selection.
    render(
      <GridToolbar
        selectedImages={new Set([imageA.id, imageB.id])}
        images={[imageB]}
        directories={directories}
        onDeleteSelected={vi.fn()}
      />,
    );

    const button = await screen.findByRole('button', {
      name: 'Compare selected images',
    });
    await act(async () => {
      button.click();
    });

    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    const payload = open.mock.calls[0][0];
    expect(payload.left.name).toBe('a.png');
    expect(payload.right.name).toBe('b.png');
    expect(payload.left.src).toMatch(/^silkstack-media:\/\/local\//);
    expect(payload.right.src).toMatch(/^silkstack-media:\/\/local\//);
  });

  it('keeps the on-screen display order when both selected images are visible', async () => {
    const open = (window as any).electronAPI.openCompareWindow as ReturnType<typeof vi.fn>;

    // Selection order is A then B, but the grid shows B before A.
    render(
      <GridToolbar
        selectedImages={new Set([imageA.id, imageB.id])}
        images={[imageB, imageA]}
        directories={directories}
        onDeleteSelected={vi.fn()}
      />,
    );

    await flushModuleLoad();
    const button = await screen.findByRole('button', {
      name: 'Compare selected images',
    });
    await act(async () => {
      button.click();
    });

    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    const payload = open.mock.calls[0][0];
    expect(payload.left.name).toBe('b.png');
    expect(payload.right.name).toBe('a.png');
  });
});
