// @vitest-environment jsdom
//
// Undo of a file delete: the store records the deleted batch (images +
// annotations) while they are still in the store, then Ctrl+Z asks the main
// process to restore the files from the OS trash and re-applies the saved
// annotations so the rescan brings the images back with their curation.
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

const storageMocks = vi.hoisted(() => ({
  bulkSaveAnnotations: vi.fn().mockResolvedValue(undefined),
  saveAnnotation: vi.fn().mockResolvedValue(undefined),
  loadAllAnnotations: vi.fn().mockResolvedValue(new Map()),
  getAllTags: vi.fn().mockResolvedValue([]),
  deleteAnnotation: vi.fn().mockResolvedValue(undefined),
  rekeyAnnotations: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/imageAnnotationsStorage', () => storageMocks);

vi.mock('../services/aiBridge', () => ({
  createStackingEngine: vi.fn().mockResolvedValue({
    generatePromptHash: (prompt: string) => `hash-${prompt}`,
    computeSimilarityGroupIds: vi.fn().mockResolvedValue({ groupIdToSimId: new Map() }),
    computePromptSimilarity: vi.fn().mockResolvedValue(0.9),
  }),
  SEARCH_ENRICHMENT_VERSION: 2,
  MAX_TAGS_PER_IMAGE: 15,
  TAG_GENERATION_MODEL_ID: 'Hermes-3-Llama-3.2-3B-q4f16_1-MLC',
  SIMILARITY_MATCH_THRESHOLD: 0.8,
}));

// Premium off by default: file-delete undo must not depend on the licence.
const aiFeatureMocks = vi.hoisted(() => ({
  isAiFeaturesEnabled: vi.fn(() => false),
  isAiMasterEnabled: vi.fn(() => false),
  isAiModelFeaturesEnabled: vi.fn(() => false),
  isSemanticSearchEnabled: vi.fn(() => false),
}));

vi.mock('../services/aiFeatureAccess', () => aiFeatureMocks);

import { useImageStore } from '../store/useImageStore';
import type { ImageAnnotations, IndexedImage } from '../types';

const DIR = 'C:\\libs\\A';
const NAME = 'sub/pic.png';
const ID = `${DIR}::${NAME}`;
const ORIGINAL_PATH = 'C:\\libs\\A\\sub\\pic.png';

const image = {
  id: ID,
  name: NAME,
  directoryId: DIR,
  lastModified: 42,
} as IndexedImage;

const annotation: ImageAnnotations = {
  imageId: ID,
  isFavorite: true,
  tags: ['keeper'],
  autoTags: ['dragon'],
  metadataTags: [],
  isAutoTagged: true,
  synonymTags: ['wyvern'],
  searchTagVersion: 2,
  isSemanticIndexed: true,
  stackGroupId: 'stack-1',
  isStackAnalyzed: true,
  similarityGroupId: 'sim-1',
  isSimilarityAnalyzed: true,
  addedAt: 1000,
  updatedAt: 1000,
};

const restoreMock = vi.fn();

const resetStoreWithImage = () => {
  useImageStore.setState({
    images: [image],
    filteredImages: [image],
    annotations: new Map([[ID, annotation]]),
    undoAvailable: false,
    error: null,
    success: null,
  });
};

/** Simulate the store-side deletion that follows the successful file trashing. */
const simulateRemoval = () => {
  useImageStore.setState({ images: [], filteredImages: [] });
};

beforeEach(() => {
  vi.clearAllMocks();
  storageMocks.bulkSaveAnnotations.mockResolvedValue(undefined);
  restoreMock.mockReset();
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    restoreTrashedFiles: restoreMock,
  };
  aiFeatureMocks.isAiFeaturesEnabled.mockReturnValue(false);
  resetStoreWithImage();
});

describe('undo delete', () => {
  it('undeletes files and restores their annotations without a licence', async () => {
    restoreMock.mockResolvedValue({
      success: true,
      results: [{ originalPath: ORIGINAL_PATH, success: true }],
    });

    useImageStore.getState().recordDeletedImagesForUndo([image]);
    expect(useImageStore.getState().undoAvailable).toBe(true);
    simulateRemoval();

    const result = await useImageStore.getState().tryUndo();

    expect(result).toMatchObject({
      performed: true,
      kind: 'delete',
      restoredDirectoryIds: [DIR],
      restoredCount: 1,
      failedCount: 0,
    });
    expect(restoreMock).toHaveBeenCalledWith([{ originalPath: ORIGINAL_PATH }]);
    expect(useImageStore.getState().undoAvailable).toBe(false);

    // Curation is restored, but the semantic gate re-opens so the re-index
    // rebuilds the vectors deleted with the image.
    expect(storageMocks.bulkSaveAnnotations).toHaveBeenCalledTimes(1);
    const saved = storageMocks.bulkSaveAnnotations.mock.calls[0][0] as ImageAnnotations[];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      imageId: ID,
      isFavorite: true,
      tags: ['keeper'],
      autoTags: ['dragon'],
      stackGroupId: 'stack-1',
      isSemanticIndexed: false,
    });
    expect(useImageStore.getState().annotations.get(ID)).toEqual(saved[0]);
  });

  it('reports a failed restore and consumes the undo entry', async () => {
    restoreMock.mockResolvedValue({
      success: true,
      results: [
        {
          originalPath: ORIGINAL_PATH,
          success: false,
          code: 'not-found',
          error: 'Could not find the deleted file in the Recycle Bin.',
        },
      ],
    });

    useImageStore.getState().recordDeletedImagesForUndo([image]);
    simulateRemoval();

    const result = await useImageStore.getState().tryUndo();

    expect(result).toMatchObject({
      performed: false,
      kind: 'delete',
      restoredCount: 0,
      failedCount: 1,
      restoredDirectoryIds: [],
    });
    expect(useImageStore.getState().error).toContain('Could not restore 1 deleted file');
    expect(useImageStore.getState().undoAvailable).toBe(false);
    expect(storageMocks.bulkSaveAnnotations).not.toHaveBeenCalled();
  });

  it('keeps the entry for a retry when the restore IPC rejects', async () => {
    restoreMock.mockRejectedValueOnce(new Error('bridge closed'));

    useImageStore.getState().recordDeletedImagesForUndo([image]);
    simulateRemoval();

    const first = await useImageStore.getState().tryUndo();
    expect(first.performed).toBe(false);
    expect(useImageStore.getState().undoAvailable).toBe(true);
    expect(useImageStore.getState().error).toContain('bridge closed');

    restoreMock.mockResolvedValueOnce({
      success: true,
      results: [{ originalPath: ORIGINAL_PATH, success: true }],
    });
    const second = await useImageStore.getState().tryUndo();
    expect(second.performed).toBe(true);
    expect(useImageStore.getState().undoAvailable).toBe(false);
  });

  it('returns to the previous stack action after delete undo', async () => {
    // Two deletes recorded back-to-back: undo is LIFO.
    const secondImage = {
      id: 'C:\\libs\\B::b.png',
      name: 'b.png',
      directoryId: 'C:\\libs\\B',
      lastModified: 7,
    } as IndexedImage;

    restoreMock.mockResolvedValue({
      success: true,
      results: [{ originalPath: ORIGINAL_PATH, success: true }],
    });
    useImageStore.getState().recordDeletedImagesForUndo([image]);
    useImageStore.getState().recordDeletedImagesForUndo([secondImage]);
    simulateRemoval();

    // First undo restores the second image, second undo the first.
    restoreMock.mockResolvedValueOnce({
      success: true,
      results: [{ originalPath: 'C:\\libs\\B\\b.png', success: true }],
    });
    const firstUndo = await useImageStore.getState().tryUndo();
    expect(firstUndo.restoredDirectoryIds).toEqual(['C:\\libs\\B']);
    expect(useImageStore.getState().undoAvailable).toBe(true);

    const secondUndo = await useImageStore.getState().tryUndo();
    expect(secondUndo.restoredDirectoryIds).toEqual([DIR]);
    expect(useImageStore.getState().undoAvailable).toBe(false);
  });
});
