// @vitest-environment jsdom
//
// Right-click → Rename Folder in the sidebar's folder tree. Pins the entry
// points (library root and subfolder) and the dialog contract: the exact
// clicked path + trimmed name reach the handler, validation stops bad names
// before any IPC, and a failure keeps the dialog open with the reason.
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: {
      getItem: vi.fn().mockReturnValue(null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      length: 0,
      key: vi.fn(),
    },
  });
});

import React from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import DirectoryList from '../components/DirectoryList';
import { useImageStore } from '../store/useImageStore';
import type { Directory, IndexedImage } from '../types';

const ROOT = 'C:\\Library';
const CATS = 'C:\\Library\\cats';
const DOGS = 'C:\\Library\\dogs';

const rootDirectory: Directory = {
  id: ROOT,
  path: ROOT,
  name: 'Library',
} as Directory;

const image = (id: string): IndexedImage =>
  ({
    id,
    name: id.split('/').pop(),
    handle: {} as FileSystemFileHandle,
    metadata: {},
    metadataString: '',
    lastModified: 0,
    models: [],
    loras: [],
    scheduler: '',
    directoryId: ROOT,
  }) as unknown as IndexedImage;

const stubElectronBridge = () => {
  const bridge = {
    listSubfolders: vi.fn().mockResolvedValue({
      success: true,
      subfolders: [
        { name: 'cats', path: CATS },
        { name: 'dogs', path: DOGS },
      ],
    }),
  };
  (window as any).electronAPI = bridge;
  return bridge;
};

const seedStore = () => {
  useImageStore.setState({
    images: [image(`${ROOT}::cats/a.png`), image(`${ROOT}::dogs/b.png`)],
    filteredImages: [],
    directories: [rootDirectory],
    folderPreferences: new Map(),
    excludedFolders: new Set(),
    selectedFolders: new Set(),
    selectedModels: [],
    selectedBaseModels: [],
    selectedLoras: [],
    selectedSchedulers: [],
    selectedTags: [],
    searchQuery: '',
    showFavoritesOnly: false,
    sortOrder: 'date-desc',
    annotations: new Map(),
    success: null,
  });
  useImageStore.getState().filterAndSortImages();
};

const renderTree = (
  onRenameFolder: (
    oldFolderPath: string,
    newName: string,
  ) => Promise<{ success: boolean; error?: string }>,
) =>
  render(
    <DirectoryList
      directories={[rootDirectory]}
      onRemoveDirectory={() => {}}
      onUpdateDirectory={() => {}}
      onRenameFolder={onRenameFolder}
      isFolderSelected={() => false}
      scanSubfolders={true}
      excludedFolders={new Set()}
    />,
  );

const openMenuFor = async (label: string) => {
  const node = await screen.findByText(label);
  fireEvent.contextMenu(node, { clientX: 40, clientY: 60 });
  return node;
};

describe('DirectoryList → Rename Folder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubElectronBridge();
    seedStore();
  });

  afterEach(() => {
    cleanup();
    delete (window as any).electronAPI;
  });

  it('renames a subfolder through the context menu', async () => {
    const onRenameFolder = vi.fn().mockResolvedValue({ success: true });
    renderTree(onRenameFolder);

    await openMenuFor('cats');
    fireEvent.click(screen.getByText('Rename Folder'));

    const input = screen.getByRole('textbox', { name: 'New folder name' });
    expect((input as HTMLInputElement).value).toBe('cats');
    fireEvent.change(input, { target: { value: 'kittens' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    await waitFor(() => {
      expect(onRenameFolder).toHaveBeenCalledWith(CATS, 'kittens');
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('offers Rename Folder on a library root too', async () => {
    const onRenameFolder = vi.fn().mockResolvedValue({ success: true });
    renderTree(onRenameFolder);

    fireEvent.contextMenu(screen.getByText('Library'), {
      clientX: 40,
      clientY: 60,
    });
    fireEvent.click(screen.getByText('Rename Folder'));

    const input = screen.getByRole('textbox', { name: 'New folder name' });
    expect((input as HTMLInputElement).value).toBe('Library');
    fireEvent.change(input, { target: { value: 'Library2' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(onRenameFolder).toHaveBeenCalledWith(ROOT, 'Library2');
    });
  });

  it('validates the name before calling the rename handler', async () => {
    const onRenameFolder = vi.fn().mockResolvedValue({ success: true });
    renderTree(onRenameFolder);

    await openMenuFor('cats');
    fireEvent.click(screen.getByText('Rename Folder'));
    const input = screen.getByRole('textbox', { name: 'New folder name' });
    fireEvent.change(input, { target: { value: 'bad/name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    expect(screen.getByRole('alert').textContent).toMatch(/invalid characters/i);
    expect(onRenameFolder).not.toHaveBeenCalled();
  });

  it('keeps the dialog open and shows the error when the rename fails', async () => {
    const onRenameFolder = vi.fn().mockResolvedValue({
      success: false,
      error: 'A folder with that name already exists.',
    });
    renderTree(onRenameFolder);

    await openMenuFor('cats');
    fireEvent.click(screen.getByText('Rename Folder'));
    const input = screen.getByRole('textbox', { name: 'New folder name' });
    fireEvent.change(input, { target: { value: 'dogs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        'already exists',
      );
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Rename' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
