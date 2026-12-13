import { describe, it, expect, beforeEach, vi } from 'vitest';

const storageMock = vi.hoisted(() => {
  const values = new Map<string, string>();
  const localStorage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => values.set(key, String(value))),
    removeItem: vi.fn((key: string) => values.delete(key)),
    clear: vi.fn(() => values.clear()),
    length: 0,
    key: vi.fn(),
  };
  global.localStorage = localStorage as any;
  return { values, localStorage };
});

const featureAccessMocks = vi.hoisted(() => ({
  isAiFeaturesEnabled: vi.fn(() => true),
  isAiMasterEnabled: vi.fn(() => true),
  isAiModelFeaturesEnabled: vi.fn(() => true),
  isSemanticSearchEnabled: vi.fn(() => true),
  useSemanticSearchEnabled: vi.fn(() => true),
}));

const coordinatorMock = vi.hoisted(() => ({
  ensureInitialized: vi.fn().mockResolvedValue(undefined),
  indexImages: vi.fn().mockResolvedValue({ indexed: 1, skipped: 0 }),
  search: vi.fn().mockResolvedValue([]),
  clearIndex: vi.fn().mockResolvedValue(undefined),
  cancelIndexing: vi.fn(),
  unloadModels: vi.fn().mockResolvedValue(undefined),
  getStatus: vi.fn(() => ({
    ready: true,
    indexed: 1,
    modelId: 'model-a',
    dimension: 768,
    error: null,
  })),
  dispose: vi.fn(),
  embedQueryTexts: vi.fn().mockResolvedValue({
    vectors: [new Float32Array(768)],
    modelId: 'model-a',
    dimension: 768,
  }),
  removeImages: vi.fn().mockResolvedValue(undefined),
  switchStorageDb: vi.fn().mockResolvedValue(undefined),
}));

const lensMocks = vi.hoisted(() => ({
  ensureLensConceptVectors: vi.fn().mockResolvedValue(undefined),
  matchLensesForImageIds: vi.fn().mockResolvedValue(undefined),
  refreshLens: vi.fn().mockResolvedValue(undefined),
  rekeyLensItems: vi.fn().mockResolvedValue(undefined),
  removeImagesFromLenses: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/aiFeatureAccess', () => featureAccessMocks);
vi.mock('../services/semanticSearchEngine', () => ({
  SemanticSearchCoordinator: vi.fn(function SemanticSearchCoordinator() {
    return coordinatorMock;
  }),
}));
vi.mock('../services/imageAnnotationsStorage', () => ({
  loadAllAnnotations: vi.fn().mockResolvedValue([]),
  saveAnnotation: vi.fn().mockResolvedValue(undefined),
  bulkSaveAnnotations: vi.fn().mockResolvedValue(undefined),
  getAllTags: vi.fn().mockResolvedValue([]),
  deleteAnnotation: vi.fn().mockResolvedValue(undefined),
  rekeyAnnotations: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@ai-images-browser/ai-intelligence', () => ({
  createAiWorker: vi.fn(),
  ...lensMocks,
}));

import { runSemanticIndexNow, useImageStore } from '../store/useImageStore';
import type { ImageAnnotations, IndexedImage } from '../types';

const image = {
  id: 'img1',
  name: 'fox.png',
  directoryId: 'dir1',
  prompt: 'a red fox',
  tags: [],
  autoTags: [],
} as unknown as IndexedImage;

const annotation: ImageAnnotations = {
  imageId: 'img1',
  isFavorite: false,
  tags: [],
  autoTags: [],
  metadataTags: [],
  addedAt: 1,
  updatedAt: 1,
};

function seedLibrary(): void {
  useImageStore.setState({
    images: [image],
    filteredImages: [image],
    annotations: new Map([['img1', annotation]]),
    isAnnotationsLoaded: true,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  featureAccessMocks.isAiModelFeaturesEnabled.mockReturnValue(true);
  featureAccessMocks.isSemanticSearchEnabled.mockReturnValue(true);
  storageMock.values.clear();
  storageMock.values.set('silkstack-lenses-exist', '1');
  seedLibrary();
});

describe('semantic index pipeline → Lens matching', () => {
  it('prepares concept vectors and matches every indexed chunk', async () => {
    await runSemanticIndexNow({ chunkSize: 10 });

    expect(lensMocks.ensureLensConceptVectors).toHaveBeenCalledTimes(1);
    expect(lensMocks.ensureLensConceptVectors).toHaveBeenCalledWith(
      expect.objectContaining({
        imageRefs: expect.any(Map),
        embedQueryTexts: expect.any(Function),
      }),
      { fullMatch: true },
    );

    expect(lensMocks.matchLensesForImageIds).toHaveBeenCalledTimes(1);
    expect(lensMocks.matchLensesForImageIds).toHaveBeenCalledWith(
      ['img1'],
      expect.objectContaining({ imageRefs: expect.any(Map) }),
    );
    const refs = lensMocks.matchLensesForImageIds.mock.calls[0][1].imageRefs as Map<
      string,
      { id: string }
    >;
    expect(refs.get('img1')?.id).toBe('img1');
  });

  it('skips the Lens module entirely while no Lens exists', async () => {
    storageMock.values.clear();

    await runSemanticIndexNow({ chunkSize: 10 });

    expect(lensMocks.ensureLensConceptVectors).not.toHaveBeenCalled();
    expect(lensMocks.matchLensesForImageIds).not.toHaveBeenCalled();
  });

  it('does not full-match during a forced re-index (chunks rebuild membership)', async () => {
    await runSemanticIndexNow({ force: true, chunkSize: 10 });

    expect(coordinatorMock.clearIndex).toHaveBeenCalledTimes(1);
    expect(lensMocks.ensureLensConceptVectors).toHaveBeenCalledWith(
      expect.anything(),
      { fullMatch: false },
    );
  });

  it('never lets Lens matching fail the index run', async () => {
    lensMocks.matchLensesForImageIds.mockRejectedValueOnce(new Error('lens db down'));

    await expect(runSemanticIndexNow({ chunkSize: 10 })).resolves.toBeUndefined();

    expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(1);
    expect(useImageStore.getState().annotations.get('img1')?.isSemanticIndexed).toBe(true);
  });
});
