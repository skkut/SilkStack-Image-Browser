// @vitest-environment jsdom
//
// Wiring guard: deleting a selection through useImageSelection feeds the
// delete into the undo stack before the images leave the store, so Ctrl+Z can
// undelete them.
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

vi.mock('../services/fileOperations', () => ({
  FileOperations: { deleteFile: vi.fn() },
}));

import { renderHook } from '@testing-library/react';
import { FileOperations } from '../services/fileOperations';
import type { FileOperationsResult } from '../services/fileOperations';
import { useImageSelection } from '../hooks/useImageSelection';
import { useImageStore } from '../store/useImageStore';
import { useSettingsStore } from '../store/useSettingsStore';
import type { IndexedImage } from '../types';

describe('useImageSelection delete feeds undo', () => {
  const image = {
    id: 'dir-1::a.webp',
    name: 'a.webp',
    directoryId: 'dir-1',
    lastModified: 1,
  } as unknown as IndexedImage;

  const restoreMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({ confirmOnDelete: false });
    restoreMock.mockResolvedValue({
      success: true,
      results: [{ originalPath: 'dir-1/a.webp', success: true }],
    });
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      restoreTrashedFiles: restoreMock,
    };
    useImageStore.setState({
      images: [image],
      filteredImages: [image],
      selectedImages: new Set([image.id]),
      selectionAnchorId: null,
      annotations: new Map(),
      undoAvailable: false,
      error: null,
      success: null,
      removeImage: vi.fn(),
      setError: vi.fn(),
    } as any);
  });

  it('records the deleted batch so tryUndo restores it', async () => {
    vi.mocked(FileOperations.deleteFile).mockResolvedValue({ success: true });

    const { result } = renderHook(() => useImageSelection());
    await result.current.handleDeleteSelectedImages();

    expect(useImageStore.getState().undoAvailable).toBe(true);

    const undoResult = await useImageStore.getState().tryUndo();
    expect(restoreMock).toHaveBeenCalledWith([{ originalPath: 'dir-1/a.webp' }]);
    expect(undoResult).toMatchObject({
      performed: true,
      kind: 'delete',
      restoredDirectoryIds: ['dir-1'],
    });
    expect(useImageStore.getState().undoAvailable).toBe(false);
  });

  it('does not record failed deletes', async () => {
    vi.mocked(FileOperations.deleteFile).mockResolvedValue({
      success: false,
      error: 'disk locked',
    } as FileOperationsResult);

    const { result } = renderHook(() => useImageSelection());
    await result.current.handleDeleteSelectedImages();

    expect(useImageStore.getState().undoAvailable).toBe(false);
    expect(restoreMock).not.toHaveBeenCalled();
  });
});
