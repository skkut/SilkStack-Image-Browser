import { beforeEach, describe, expect, it, vi } from 'vitest';

// useSettingsStore is persisted — it needs a localStorage stub before import.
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

/**
 * Regression guard for overlapping delete runs.
 *
 * A held Delete key repeats keydown events. Without a guard each repeat starts
 * another `handleDeleteSelectedImages` over the same not-yet-cleared selection,
 * so two trash calls race for one file. On Windows the loser rejects with
 * "Operation was aborted" after the winner has already deleted it — the user
 * sees an error for a file that is gone. The second call must be ignored while
 * the first is still working.
 */
describe('delete selection runs once at a time', () => {
  const image = {
    id: 'img-a',
    name: 'a.webp',
    directoryId: 'dir-1',
    lastModified: 1,
  } as unknown as IndexedImage;

  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({ confirmOnDelete: false });
    useImageStore.setState({
      images: [image],
      filteredImages: [image],
      selectedImages: new Set([image.id]),
      selectionAnchorId: null,
      // The delete run must not need the real removal pipeline in this test;
      // clearImageSelection stays real so the end state is observable.
      removeImage: vi.fn(),
      setError: vi.fn(),
    } as any);
  });

  it('ignores a second call while the first is still deleting', async () => {
    let resolveDelete!: (value: FileOperationsResult) => void;
    vi.mocked(FileOperations.deleteFile).mockImplementation(
      () => new Promise<FileOperationsResult>((resolve) => { resolveDelete = resolve; }),
    );

    const { result } = renderHook(() => useImageSelection());

    const first = result.current.handleDeleteSelectedImages();
    const second = result.current.handleDeleteSelectedImages();

    expect(FileOperations.deleteFile).toHaveBeenCalledTimes(1);

    resolveDelete({ success: true });
    await first;
    await second;

    expect(FileOperations.deleteFile).toHaveBeenCalledTimes(1);
    expect(useImageStore.getState().selectedImages.size).toBe(0);
  });
});
