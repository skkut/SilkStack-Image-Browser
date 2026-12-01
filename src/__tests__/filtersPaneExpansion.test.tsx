// @vitest-environment jsdom
//
// The filters sidebar is rebuilt from scratch when it is collapsed and
// expanded, so a panel's open/closed flag must live outside the component.
// These tests render the panels that used to reset, collapse them, unmount the
// tree exactly as a sidebar collapse does, and check the panel comes back the
// way it was left. The hook's own contract is covered in
// usePersistedExpansion.test.ts; this file pins the wiring.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The stores and the panels read localStorage — stub it, as the other store
// tests do, before any module import.
const storage = vi.hoisted(() => {
  const map = new Map<string, string>();
  const mock = {
    getItem: vi.fn((key: string) => map.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      map.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      map.delete(key);
    }),
    clear: vi.fn(() => {
      map.clear();
    }),
    key: vi.fn(() => null),
    length: 0,
  };
  global.localStorage = mock as unknown as Storage;
  return { map, mock };
});

import React from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import DirectoryList from '../components/DirectoryList';
import TagsAndFavorites from '../components/TagsAndFavorites';
import AdvancedFilters from '../components/AdvancedFilters';
import { useImageStore } from '../store/useImageStore';
import { FILTERS_PANEL_STORAGE_KEYS } from '../hooks/usePersistedExpansion';
import type { Directory } from '../types';

const ROOT = 'C:\\Library';

const rootDirectory = {
  id: 'root1',
  path: ROOT,
  name: 'Library',
} as Directory;

const renderFolders = () =>
  render(
    <DirectoryList
      directories={[rootDirectory]}
      onRemoveDirectory={() => {}}
      onUpdateDirectory={() => {}}
      isFolderSelected={() => false}
      scanSubfolders={false}
    />,
  );

beforeEach(() => {
  storage.map.clear();
  vi.clearAllMocks();
  useImageStore.setState({
    folderPreferences: new Map(),
    excludedFolders: new Set(),
    selectedFolders: new Set(),
    images: [],
    filteredImages: [],
    availableTags: [{ name: 'cat', count: 3 }],
    selectedTags: [],
    showFavoritesOnly: false,
    selectionFavoriteCount: 1,
  });
});

afterEach(() => {
  cleanup();
});

describe('filters-pane panels remember their open/closed state', () => {
  it('Folders stays collapsed after the sidebar tree is rebuilt', () => {
    const first = renderFolders();
    expect(screen.getByTitle(`Select folder: ${ROOT}`)).toBeTruthy();

    fireEvent.click(screen.getByText('Folders'));
    expect(
      storage.map.get(FILTERS_PANEL_STORAGE_KEYS.folders),
    ).toBe('false');

    // A sidebar collapse/expand unmounts and remounts the whole tree.
    first.unmount();
    renderFolders();

    expect(screen.queryByTitle(`Select folder: ${ROOT}`)).toBeNull();
  });

  it('Favorites & Tags stays collapsed after the sidebar tree is rebuilt', () => {
    const first = render(<TagsAndFavorites />);
    expect(screen.getByText('Show Favorites Only')).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: /favorites & tags/i }),
    );
    expect(
      storage.map.get(FILTERS_PANEL_STORAGE_KEYS.favoritesTags),
    ).toBe('false');

    first.unmount();
    render(<TagsAndFavorites />);

    expect(screen.queryByText('Show Favorites Only')).toBeNull();
  });

  it('Advanced Filters stays open after the sidebar tree is rebuilt', () => {
    const props = {
      advancedFilters: {},
      onAdvancedFiltersChange: vi.fn(),
      onClearAdvancedFilters: vi.fn(),
      availableDimensions: ['512x512'],
      availableAspectRatios: ['1:1'],
    };

    const first = render(<AdvancedFilters {...props} />);
    expect(screen.queryByText('Dimensions')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: /advanced filters/i }),
    );
    expect(
      storage.map.get(FILTERS_PANEL_STORAGE_KEYS.advancedFilters),
    ).toBe('true');

    first.unmount();
    render(<AdvancedFilters {...props} />);

    expect(screen.getByText('Dimensions')).toBeTruthy();
  });
});
