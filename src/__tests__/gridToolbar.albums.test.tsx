// @vitest-environment jsdom
//
// Albums renders the Library's selection toolbar but hides its active-filter
// pills: the sidebar filters are disabled there, so pills would describe a
// narrowing the album deliberately ignores. This pins both halves of that.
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

import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import GridToolbar from '../components/GridToolbar';
import { useImageStore } from '../store/useImageStore';
import type { IndexedImage } from '../types';

const image = {
  id: 'img-a',
  name: 'a.png',
  directoryId: 'C:/images',
} as unknown as IndexedImage;

const renderToolbar = (
  showActiveFilters: boolean,
  selected = new Set(['img-a']),
) => {
  useImageStore.setState({
    images: [image],
    selectedImages: selected,
    selectedModels: ['flux'],
    selectedBaseModels: [],
    selectedLoras: [],
    selectedSchedulers: [],
    selectedTags: [],
    searchQuery: '',
    showFavoritesOnly: false,
    advancedFilters: {},
    directories: [],
  });

  render(
    <GridToolbar
      selectedImages={selected}
      images={[image]}
      directories={[]}
      onDeleteSelected={vi.fn()}
      onClearSelection={vi.fn()}
      showActiveFilters={showActiveFilters}
    />,
  );
};

describe('GridToolbar in Albums', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows the selection actions without filter pills', () => {
    renderToolbar(false);

    expect(screen.getByTitle('Delete Selected')).toBeTruthy();
    expect(screen.queryByText('flux')).toBeNull();
  });

  it('renders the filter pills outside Albums (default)', () => {
    renderToolbar(true);

    expect(screen.getByTitle('Delete Selected')).toBeTruthy();
    expect(screen.getByText('flux')).toBeTruthy();
  });

  it('stays hidden on active filters alone when pills are disabled', () => {
    renderToolbar(false, new Set());

    expect(screen.queryByTitle('Delete Selected')).toBeNull();
    expect(screen.queryByText('flux')).toBeNull();
  });
});
