// @vitest-environment jsdom
//
// Albums disables the library filters. Folder rows stay on screen (and keep
// their management actions), but clicking one must not change the library's
// folder filter while Albums ignores it.
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// The store reads localStorage at module load — stub it before any import.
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
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import DirectoryList from '../components/DirectoryList';
import { useImageStore } from '../store/useImageStore';
import { ALBUMS_FILTERS_DISABLED_HINT } from '../utils/albumsFilterHint';
import type { Directory } from '../types';

const ROOT = 'C:\\Library';

const rootDirectory = {
  id: 'root1',
  path: ROOT,
  name: 'Library',
} as Directory;

const seedStore = () => {
  useImageStore.setState({
    folderPreferences: new Map(),
    excludedFolders: new Set(),
    selectedFolders: new Set(),
    images: [],
    filteredImages: [],
  });
};

const renderList = (selectionDisabled: boolean, onToggle = vi.fn()) => {
  render(
    <DirectoryList
      directories={[rootDirectory]}
      onRemoveDirectory={() => {}}
      onUpdateDirectory={() => {}}
      onToggleFolderSelection={onToggle}
      isFolderSelected={() => false}
      scanSubfolders={false}
      selectionDisabled={selectionDisabled}
    />,
  );
  return onToggle;
};

describe('DirectoryList in Albums', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedStore();
  });

  afterEach(() => {
    cleanup();
    delete (window as { electronAPI?: unknown }).electronAPI;
  });

  it('does not change the folder filter while selection is disabled', () => {
    const onToggle = renderList(true);

    fireEvent.click(screen.getByTitle(ALBUMS_FILTERS_DISABLED_HINT));

    expect(onToggle).not.toHaveBeenCalled();
  });

  it('toggles the folder filter normally when selection is enabled', () => {
    const onToggle = renderList(false);

    fireEvent.click(screen.getByTitle(`Select folder: ${ROOT}`));

    expect(onToggle).toHaveBeenCalledWith(ROOT, false);
  });
});
