import { describe, expect, it, vi, beforeEach } from 'vitest';

// Persisted-store tests need a localStorage mock before ANY store import.
// This one is a real in-memory map (unlike the 'true'-always stub in the
// other files) so markReprocessPending round-trips can be asserted.
vi.hoisted(() => {
  const storage = new Map<string, string>();
  global.localStorage = {
    getItem: vi.fn((k: string) => storage.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => { storage.set(k, String(v)); }),
    removeItem: vi.fn((k: string) => { storage.delete(k); }),
    clear: vi.fn(() => { storage.clear(); }),
    length: 0,
    key: vi.fn(),
  } as any;
});

const featureAccessMocks = vi.hoisted(() => ({
  isAiFeaturesEnabled: vi.fn(() => true),
  isAiMasterEnabled: vi.fn(() => true),
  isAiModelFeaturesEnabled: vi.fn(() => true),
  isSemanticSearchEnabled: vi.fn(() => true),
  useSemanticSearchEnabled: vi.fn(() => true),
}));

const coordinatorMock = vi.hoisted(() => ({
  ensureInitialized: vi.fn(),
  indexImages: vi.fn().mockResolvedValue({ indexed: 0, skipped: 0 }),
  search: vi.fn(),
  clearIndex: vi.fn().mockResolvedValue(undefined),
  cancelIndexing: vi.fn(),
  unloadModels: vi.fn().mockResolvedValue(undefined),
  getStatus: vi.fn(() => ({ ready: true, indexed: 0, modelId: 'm', dimension: 768, error: null })),
  dispose: vi.fn(),
  // Vector similarity (prompt clustering) boundary methods — the vector
  // pipeline branch calls embed + cluster on the same coordinator. Defaults
  // persist across clearAllMocks (implementations, not call history).
  embedPromptVectors: vi.fn().mockResolvedValue({ embedded: 0, skipped: 0 }),
  getPromptVectors: vi.fn().mockResolvedValue([]),
  getPromptSimilarityGroups: vi.fn().mockResolvedValue([]),
  clusterPromptGroups: vi.fn().mockResolvedValue({ groupIdToSimId: new Map(), updatedRepresentatives: [] }),
  removeImages: vi.fn().mockResolvedValue(undefined),
  switchStorageDb: vi.fn().mockResolvedValue(undefined),
}));

// Captures the constructor callbacks so tests can drive the engine's per-run
// progress events (chunked-run composition test). The shape mirrors
// SemanticIndexProgress — keep `loadingModel` here or the load-phase cases
// fail to type-check even though vitest (no type-check) runs them.
const semanticConstructorCallbacks = vi.hoisted(() => ({
  onProgress: null as null | ((p: { current: number; total: number; message: string; loadingModel?: boolean }) => void),
}));

vi.mock('../services/aiFeatureAccess', () => featureAccessMocks);

// The store lazy-loads the coordinator via dynamic import — every `new
// SemanticSearchCoordinator(...)` returns the same mock instance, mirroring
// the module-level singleton in useImageStore. Constructable via `function`.
vi.mock('../services/semanticSearchEngine', () => ({
  SemanticSearchCoordinator: vi.fn(function SemanticSearchCoordinator(
    onProgress?: (p: { current: number; total: number; message: string; loadingModel?: boolean }) => void,
  ) {
    semanticConstructorCallbacks.onProgress = onProgress ?? null;
    return coordinatorMock;
  }),
}));

vi.mock('../services/aiBridge', () => ({
  createStackingEngine: vi.fn().mockResolvedValue({
    generatePromptHash: (prompt: string) => `hash-${prompt}`,
    computeSimilarityGroupIds: vi.fn().mockResolvedValue({
      groupIdToSimId: new Map(),
    }),
    computePromptSimilarity: vi.fn().mockResolvedValue(0.9),
  }),
  // Mirrored by the store's enrichment gate — keep in sync with the real
  // constant (src/services/aiBridge.ts). Pre-enriched test annotations carry
  // this version so a second auto-tag pass no-ops.
  SEARCH_ENRICHMENT_VERSION: 2,
  MAX_TAGS_PER_IMAGE: 15,
  TAG_GENERATION_MODEL_ID: 'Hermes-3-Llama-3.2-3B-q4f16_1-MLC',
  // Mirrored too — a full-replacement mock must export every constant the
  // store reads at runtime, or the similarity phase throws mid-round.
  SIMILARITY_MATCH_THRESHOLD: 0.8,
}));

vi.mock('../services/imageAnnotationsStorage', () => ({
  bulkSaveAnnotations: vi.fn().mockResolvedValue(true),
  saveAnnotation: vi.fn().mockResolvedValue(true),
  getAllTags: vi.fn().mockResolvedValue([]),
  loadAllAnnotations: vi.fn().mockResolvedValue(new Map()),
}));

// The AI worker factory lives in the closed-source ai-intelligence module;
// mock it so startAutoTagging constructs the fake worker directly.
class FakeTaggingWorker {
  static lastInstance: FakeTaggingWorker | null = null;
  posted: Array<{ type: string; payload: Record<string, unknown> }> = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  terminate = vi.fn();
  postMessage(message: { type: string; payload: Record<string, unknown> }): void {
    this.posted.push(message);
  }
  constructor() {
    FakeTaggingWorker.lastInstance = this;
  }
}

vi.mock('@ai-images-browser/ai-intelligence', () => ({
  createAiWorker: () => new FakeTaggingWorker(),
}));

import { useImageStore } from '../store/useImageStore';
import { processingQueue } from '../services/processingQueue';
import { useSettingsStore } from '../store/useSettingsStore';
import { bulkSaveAnnotations } from '../services/imageAnnotationsStorage';
import { resolveStackGroupKey } from '../utils/stackGroupKey';
import { type IndexedImage, type ImageAnnotations } from '../types';

const createImage = (overrides: Partial<IndexedImage>): IndexedImage => ({
  id: overrides.id || 'id',
  name: overrides.name || 'name',
  handle: {} as FileSystemFileHandle,
  metadata: {
    normalizedMetadata: {
      prompt: overrides.prompt || '',
      negativePrompt: overrides.negativePrompt || '',
    },
  } as any,
  metadataString: '',
  lastModified: overrides.lastModified || Date.now(),
  models: [],
  loras: [],
  scheduler: '',
  prompt: overrides.prompt,
  negativePrompt: overrides.negativePrompt,
  isFavorite: overrides.isFavorite,
  stackGroupId: overrides.stackGroupId,
  isStackAnalyzed: overrides.isStackAnalyzed,
  similarityGroupId: overrides.similarityGroupId,
  ...overrides,
});

const dir = (id: string, path: string, isConnected: boolean): any => ({
  id,
  name: id,
  path,
  handle: {} as any,
  visible: true,
  autoWatch: true,
  isConnected,
});

// Already-enriched annotation — needsSearchEnrichment sees the stamp (any
// value) and skips, so auto-tag no-ops for this image.
const enrichedAnnotation = (imageId: string): ImageAnnotations => ({
  imageId,
  isFavorite: false,
  tags: [],
  autoTags: ['already-tagged'],
  metadataTags: [],
  isAutoTagged: true,
  synonymTags: [],
  searchTagVersion: 2,
  addedAt: 1000,
  updatedAt: 1000,
});

const completeRun = (worker: FakeTaggingWorker, autoTags: Record<string, unknown> = {}) => {
  worker.onmessage?.({ data: { type: 'complete', payload: { autoTags } } } as MessageEvent);
};

beforeEach(() => {
  vi.clearAllMocks(); // call history only — implementations persist
  FakeTaggingWorker.lastInstance = null;
  useSettingsStore.setState({ aiTagModel: '' });
  useImageStore.setState({
    images: [],
    filteredImages: [],
    annotations: new Map(),
    isAnnotationsLoaded: true,
    indexingState: 'idle',
    isAutoTagging: false,
    autoTaggingWorker: null,
    autoTagWorkerModelId: null,
    autoTaggingProgress: null,
    semanticIndexProgress: null,
    pipelinePhase: null,
    directories: [],
    selectedFolders: new Set(),
    excludedFolders: new Set(),
    error: null,
  });
});

describe('runPipelineRound — canonical sequential round', () => {
  it('runs one vector-branch round in order: stacking → similarity (lexical) → autoTag → semantic → similarity (vector) → idle', async () => {
    // The semantic gate is open (this file's default) → VECTOR branch. The
    // lexical pass runs EARLY — right after stacking — so new images join
    // their stacks without waiting behind the model phases; the vector pass
    // still runs LAST because prompt vectors only exist after the semantic
    // pass. The lexical-branch order (same first four, no vector pass) is
    // covered by the parametrized test in semanticSearchStore.test.ts.
    const phases: Array<string | null> = [];
    const unsub = useImageStore.subscribe((s) => phases.push(s.pipelinePhase));
    // One never-indexed (but enriched) image so phase 4 actually reaches the
    // coordinator — an all-stamped library sends an empty payload and skips
    // it entirely.
    const img = createImage({ id: 'imgA', name: 'fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    useImageStore.setState({
      images: [img],
      filteredImages: [img],
      directories: [dir('dir1', 'C:/lib', true)],
      annotations: new Map([['imgA', enrichedAnnotation('imgA')]]),
    });
    await useImageStore.getState().processPostIndexingPipeline();
    unsub();

    const iStacking = phases.indexOf('stacking');
    const iLexical = phases.indexOf('similarity');
    const iAutoTag = phases.indexOf('autoTag');
    const iSemantic = phases.indexOf('semantic');
    const iVector = phases.indexOf('vectorSimilarity');
    expect(iStacking).toBeGreaterThan(-1);
    expect(iLexical).toBeGreaterThan(iStacking);
    expect(iAutoTag).toBeGreaterThan(iLexical);
    expect(iSemantic).toBeGreaterThan(iAutoTag);
    expect(iVector).toBeGreaterThan(iSemantic);
    expect(phases[phases.length - 1]).toBeNull(); // the round resets the phase
    expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(1);
  });

  it('awaits the auto-tag run before the semantic phase starts', async () => {
    const img = createImage({ id: 'imgA', name: 'red fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    useImageStore.setState({
      images: [img],
      filteredImages: [img],
      directories: [dir('dir1', 'C:/lib', true)],
    });

    const round = useImageStore.getState().processPostIndexingPipeline();
    await vi.waitFor(() => {
      expect(FakeTaggingWorker.lastInstance).toBeTruthy();
      expect(useImageStore.getState().pipelinePhase).toBe('autoTag');
    });
    const worker = FakeTaggingWorker.lastInstance!;
    expect(worker.posted.some((m) => m.type === 'start')).toBe(true);
    // Phase 3 is in flight — the semantic phase must NOT have started yet.
    expect(coordinatorMock.indexImages).not.toHaveBeenCalled();

    completeRun(worker);
    await round;

    expect(useImageStore.getState().pipelinePhase).toBeNull();
    expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(1);
  });

  it('auto-tag completion alone does NOT trigger semantic indexing', async () => {
    const img = createImage({ id: 'imgA', name: 'red fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    useImageStore.setState({
      images: [img],
      filteredImages: [img],
      directories: [dir('dir1', 'C:/lib', true)],
    });

    const run = useImageStore.getState().startAutoTagging('', false, { scope: 'library' });
    await vi.waitFor(() => { expect(FakeTaggingWorker.lastInstance).toBeTruthy(); });
    completeRun(FakeTaggingWorker.lastInstance!);
    await run;

    expect(coordinatorMock.indexImages).not.toHaveBeenCalled();
  });
});

describe('master AI toggle — flip ON runs the pipeline, auto-tag before semantic', () => {
  it('holds the semantic phase open until auto-tagging completes, then embeds the fresh tags', async () => {
    // The regression: the toggle used to call semanticIndexImages() directly,
    // embedding never-enriched images from their prompt+tags text (no
    // autoTags at weight 0.9, no synonyms) — then the tag writer cleared the
    // stamp and forced a second, full re-embed. The ON branch must enter the
    // SAME pipeline startup uses, so enrichment lands in the FIRST embed.
    const img = createImage({ id: 'imgA', name: 'red fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    useImageStore.setState({
      images: [img],
      filteredImages: [img],
      directories: [dir('dir1', 'C:/lib', true)],
    });

    // A REAL settings transition — the subscription latch only acts on a flip.
    useSettingsStore.setState({ aiFeaturesEnabled: false });
    useSettingsStore.setState({ aiFeaturesEnabled: true });

    // Phase 2 open: the auto-tag worker is running and the semantic phase
    // has NOT started — the old code reached the coordinator immediately.
    await vi.waitFor(() => { expect(FakeTaggingWorker.lastInstance).toBeTruthy(); });
    expect(coordinatorMock.indexImages).not.toHaveBeenCalled();

    completeRun(FakeTaggingWorker.lastInstance!, { imgA: [{ tag: 'fox', sourceType: 'prompt' }] });

    // Phase 3 opens only after the completion, and its payload carries the
    // tag the worker just produced — the whole point of the ordering.
    await vi.waitFor(() => { expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(1); });
    const payload = coordinatorMock.indexImages.mock.calls[0][0] as Array<{ id: string; autoTags: string[] }>;
    expect(payload.find((p) => p.id === 'imgA')?.autoTags).toContain('fox');
  });
});

describe('auto-tag idempotency — the enrichment gate holds across a round', () => {
  // A fully pipeline-processed image: stack + similarity analyzed, enriched
  // at the CURRENT version. Phases 1-2 skip it, phase 3 must skip it too.
  // stackGroupId must MATCH the engine hash of the image's prompt — that is
  // the invariant reconcilePromptHashes enforces, and a fake id would make
  // reconciliation rewrite the annotation mid-round (re-opening similarity
  // and clearing the semantic stamp).
  const fullyAnalyzed = (id: string, prompt: string): ImageAnnotations => ({
    ...enrichedAnnotation(id),
    stackGroupId: `hash-${prompt}`,
    isStackAnalyzed: true,
    similarityGroupId: `sim-${id}`,
    isSimilarityAnalyzed: true,
  });

  it('a round sends ONLY never-enriched images to the auto-tag worker', async () => {
    const tagged = createImage({ id: 'tagged', name: 'fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    const stale = createImage({ id: 'stale', name: 'owl.png', directoryId: 'dir1', prompt: 'a blue owl' });
    const fresh = createImage({ id: 'fresh', name: 'whale.png', directoryId: 'dir1', prompt: 'a blue whale' });
    useImageStore.setState({
      images: [tagged, stale, fresh],
      filteredImages: [tagged, stale, fresh],
      directories: [dir('dir1', 'C:/lib', true)],
      annotations: new Map([
        ['tagged', fullyAnalyzed('tagged', 'a red fox')],
        // An older stamp is just as closed as the current one — prompt
        // changes must never re-enrich (gate policy).
        ['stale', { ...fullyAnalyzed('stale', 'a blue owl'), searchTagVersion: 1 }],
        // 'fresh' deliberately has NO annotation → needs tagging
      ]),
    });

    const round = useImageStore.getState().processPostIndexingPipeline();
    await vi.waitFor(() => { expect(FakeTaggingWorker.lastInstance).toBeTruthy(); });
    const start = FakeTaggingWorker.lastInstance!.posted.find((m) => m.type === 'start');
    const ids = (start!.payload.images as Array<{ id: string }>).map((i) => i.id).sort();
    expect(ids).toEqual(['fresh']); // both stamped images are skipped — any version closes the gate
    completeRun(FakeTaggingWorker.lastInstance!, { fresh: [{ tag: 'whale', sourceType: 'prompt' }] });
    await round;
  });

  it('does NOT re-tag an already-enriched image that is missing stack analysis (regression)', async () => {
    // A tagged image whose isStackAnalyzed was never set — e.g. it was tagged
    // by a manual run before stacking ran for it. Phase 1 stack-analyzes it,
    // phase 2 similarity-groups it, and BOTH must preserve the v2 stamp so
    // phase 3 sees an enriched image and skips it. Before the fix, phases 1-2
    // rebuilt the annotation without searchTagVersion, so phase 3 re-tagged
    // the image on EVERY run.
    const tagged = createImage({ id: 'tagged', name: 'fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    useImageStore.setState({
      images: [tagged],
      filteredImages: [tagged],
      directories: [dir('dir1', 'C:/lib', true)],
      annotations: new Map([['tagged', enrichedAnnotation('tagged')]]), // v2, no stack/sim flags
    });

    const round = useImageStore.getState().processPostIndexingPipeline();

    // The round must settle on its own: with the fix, phase 3 no-ops and the
    // round completes without ever creating a worker. With the bug, phase 3
    // spawns a worker for the already-tagged image and blocks on it — detect
    // either outcome, release the buggy worker so the queue drains, then
    // assert which one happened.
    await vi.waitFor(() => {
      const done = useImageStore.getState().pipelinePhase === null;
      const spawned = FakeTaggingWorker.lastInstance !== null;
      expect(done || spawned).toBe(true);
    });
    if (FakeTaggingWorker.lastInstance) {
      completeRun(FakeTaggingWorker.lastInstance!);
    }
    await round;

    expect(FakeTaggingWorker.lastInstance).toBeNull(); // phase 3 never spawned a worker
    const ann = useImageStore.getState().annotations.get('tagged')!;
    expect(ann.searchTagVersion).toBe(2);   // stamp survived phases 1-2
    expect(ann.isStackAnalyzed).toBe(true); // their own work still completed
    expect(ann.isSimilarityAnalyzed).toBe(true);
    expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(1); // phase 4 ran as usual
  });

  it('the auto-tag writer leaves the image in its stack (grouping fields survive)', async () => {
    // The writer REPLACES the annotation record. Rebuilding it field by field
    // silently dropped stackGroupId / similarityGroupId, so an image fell out
    // of its stack the moment its tags finished — nothing about its prompt had
    // changed. The grouping fields are carried by the `...existing` spread.
    // stackGroupId matches the engine hash, so reconciliation mid-round is a
    // no-op and this test observes ONLY the writer (see the note on
    // fullyAnalyzed above).
    // The image object carries the same grouping fields as its annotation —
    // that is the normal post-applyAnnotationsToImages shape, and it is what
    // the views group by. The writer's surgical patch spreads `...img`, so
    // those fields must survive it untouched.
    const img = createImage({
      id: 'imgA',
      name: 'fox.png',
      directoryId: 'dir1',
      prompt: 'a red fox',
      stackGroupId: 'hash-a red fox',
      similarityGroupId: 'sim-imgA',
      isStackAnalyzed: true,
      isSimilarityAnalyzed: true,
    });
    useImageStore.setState({
      images: [img],
      filteredImages: [img],
      directories: [dir('dir1', 'C:/lib', true)],
      annotations: new Map([['imgA', {
        ...fullyAnalyzed('imgA', 'a red fox'),
        // needsSearchEnrichment keys off the VERSION STAMP, not isAutoTagged:
        // dropping it back below the current version is what re-queues an
        // image for tagging while it stays stacked.
        isAutoTagged: false,
        searchTagVersion: undefined,
        autoTags: [],
        synonymTags: [],
      }]]),
    });

    const round = useImageStore.getState().processPostIndexingPipeline();
    await vi.waitFor(() => { expect(FakeTaggingWorker.lastInstance).toBeTruthy(); });
    completeRun(FakeTaggingWorker.lastInstance!, { imgA: [{ tag: 'fox', sourceType: 'prompt' }] });
    await round;

    const ann = useImageStore.getState().annotations.get('imgA')!;
    expect(ann.isAutoTagged).toBe(true);                                  // the tags DID land
    expect(ann.autoTags).toEqual(['fox']);
    expect(ann.stackGroupId).toBe('hash-a red fox');                      // grouping survived
    expect(ann.isStackAnalyzed).toBe(true);
    // The image object the views group by still resolves to the same key —
    // annotation and image agreeing is what keeps the grid, the Stacks tab and
    // an open drill-down in step.
    const image = useImageStore.getState().images.find(i => i.id === 'imgA')!;
    expect(resolveStackGroupKey(image)).toBe('sim-imgA');
  });
});

describe('semantic-index idempotency — the isSemanticIndexed gate holds across a round', () => {
  // A fully pipeline-processed AND already-embedded image: stack + similarity
  // analyzed, enriched at the current version, isSemanticIndexed true — phase
  // 4 must exclude it from the payload before any coordinator round-trip.
  // stackGroupId matches the engine hash (reconcilePromptHashes invariant —
  // a fake id would be rewritten mid-round and clear the stamp).
  const indexedAnnotation = (id: string, prompt: string): ImageAnnotations => ({
    ...enrichedAnnotation(id),
    stackGroupId: `hash-${prompt}`,
    isStackAnalyzed: true,
    similarityGroupId: `sim-${id}`,
    isSimilarityAnalyzed: true,
    isSemanticIndexed: true,
  });

  const setupRoundImages = () => {
    const indexed = createImage({ id: 'indexed', name: 'fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    const fresh = createImage({ id: 'fresh', name: 'whale.png', directoryId: 'dir1', prompt: 'a blue whale' });
    useImageStore.setState({
      images: [indexed, fresh],
      filteredImages: [indexed, fresh],
      directories: [dir('dir1', 'C:/lib', true)],
      annotations: new Map([
        ['indexed', indexedAnnotation('indexed', 'a red fox')], // stamped → phase 4 must skip
        // 'fresh' is enriched but NEVER indexed (no stamp) → phase 4 must embed
        ['fresh', { ...indexedAnnotation('fresh', 'a blue whale'), isSemanticIndexed: undefined }],
      ]),
    });
  };

  it('a round sends ONLY never-indexed images to the semantic coordinator', async () => {
    setupRoundImages();
    // Both images are enriched at the current version — phase 3 no-ops, so
    // the round completes on its own (no worker, no manual release).
    await useImageStore.getState().processPostIndexingPipeline();

    expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(1);
    const payload = coordinatorMock.indexImages.mock.calls[0][0] as Array<{ id: string }>;
    expect(payload.map((p) => p.id)).toEqual(['fresh']);
  });

  it('stamps embedded images and the NEXT round sends nothing at all', async () => {
    setupRoundImages();

    await useImageStore.getState().processPostIndexingPipeline();
    const ann = useImageStore.getState().annotations.get('fresh')!;
    expect(ann.isSemanticIndexed).toBe(true); // stamped in memory
    expect(bulkSaveAnnotations).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ imageId: 'fresh', isSemanticIndexed: true }),
    ])); // and persisted — survives an app restart

    // Round 2 over the same library: every image is stamped → the payload is
    // empty → the coordinator is never even consulted (zero model load).
    await useImageStore.getState().processPostIndexingPipeline();
    expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(1); // unchanged
  });

  it('force re-embeds EVERYTHING even when every image is stamped (model switch / Reprocess)', async () => {
    // Both images fully stamped — only force bypasses the gate.
    const indexed = createImage({ id: 'indexed', name: 'fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    const fresh = createImage({ id: 'fresh', name: 'whale.png', directoryId: 'dir1', prompt: 'a blue whale' });
    useImageStore.setState({
      images: [indexed, fresh],
      filteredImages: [indexed, fresh],
      annotations: new Map([
        ['indexed', indexedAnnotation('indexed', 'a red fox')],
        ['fresh', indexedAnnotation('fresh', 'a blue whale')],
      ]),
    });

    await useImageStore.getState().semanticIndexImages({ force: true });

    expect(coordinatorMock.clearIndex).toHaveBeenCalled(); // vectors wiped first
    const payload = coordinatorMock.indexImages.mock.calls[0][0] as Array<{ id: string }>;
    expect(payload.map((p) => p.id).sort()).toEqual(['fresh', 'indexed']);
    // And re-stamped, so the next normal run is empty again.
    expect(useImageStore.getState().annotations.get('indexed')!.isSemanticIndexed).toBe(true);
    expect(useImageStore.getState().annotations.get('fresh')!.isSemanticIndexed).toBe(true);
  });

  it('auto-tag completion clears isSemanticIndexed so phase 4 re-embeds the fresh tags', async () => {
    // Never-enriched record (NO version stamp) that was already indexed — the
    // new auto-tags change the index text, so the completion must clear the
    // semantic stamp and phase 4 must re-embed.
    const img = createImage({ id: 'imgA', name: 'red fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    useImageStore.setState({
      images: [img],
      filteredImages: [img],
      directories: [dir('dir1', 'C:/lib', true)],
      annotations: new Map([['imgA', { ...indexedAnnotation('imgA', 'a red fox'), searchTagVersion: undefined }]]),
    });

    // Hold phase 4 open so we can observe the cleared stamp mid-round.
    let resolveIndex!: (v: { indexed: number; skipped: number }) => void;
    coordinatorMock.indexImages.mockReturnValueOnce(new Promise((r) => { resolveIndex = r; }));

    const round = useImageStore.getState().processPostIndexingPipeline();
    await vi.waitFor(() => { expect(FakeTaggingWorker.lastInstance).toBeTruthy(); });
    completeRun(FakeTaggingWorker.lastInstance!, { imgA: [{ tag: 'fox', sourceType: 'prompt' }] });

    await vi.waitFor(() => { expect(coordinatorMock.indexImages).toHaveBeenCalled(); });
    const payload = coordinatorMock.indexImages.mock.calls[0][0] as Array<{ id: string }>;
    expect(payload.map((p) => p.id)).toEqual(['imgA']); // the completion re-opened the gate
    expect(useImageStore.getState().annotations.get('imgA')!.isSemanticIndexed).toBe(false);

    resolveIndex({ indexed: 1, skipped: 0 });
    await round;
    expect(useImageStore.getState().annotations.get('imgA')!.isSemanticIndexed).toBe(true); // re-stamped
    expect(useImageStore.getState().annotations.get('imgA')!.searchTagVersion).toBe(2);
  });

  it('vector clustering preserves the semantic stamp and triggers no extra semantic round', async () => {
    // Vector branch: semantic runs BEFORE similarity. The clustering pass
    // writes similarityGroupId/isSimilarityAnalyzed and must NOT clear
    // isSemanticIndexed (stamp contract — only index-text writers clear it,
    // and clustering is not one). A cleared stamp would re-open the gate and
    // force a second semantic round on the next pipeline trigger.
    const img = createImage({ id: 'imgA', name: 'red fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    useImageStore.setState({
      images: [img],
      filteredImages: [img],
      directories: [dir('dir1', 'C:/lib', true)],
      annotations: new Map([['imgA', {
        ...indexedAnnotation('imgA', 'a red fox'),
        isSemanticIndexed: undefined,  // unstamped → phase 3 embeds it
        similarityGroupId: undefined,  // never similarity-merged → new group
        isSimilarityAnalyzed: false,
      }]]),
    });

    await useImageStore.getState().processPostIndexingPipeline();

    const ann = useImageStore.getState().annotations.get('imgA')!;
    expect(ann.isSemanticIndexed).toBe(true); // stamp survived clustering
    expect(ann.isSimilarityAnalyzed).toBe(true); // clustering did its own work
    expect(ann.similarityGroupId).toBe(ann.stackGroupId); // self-assign: no existing groups
    expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(1); // no extra semantic round
    expect(coordinatorMock.embedPromptVectors).toHaveBeenCalledTimes(1); // vector path ran
    expect(coordinatorMock.clusterPromptGroups).toHaveBeenCalledTimes(1);
  });
});

describe('semantic chunked Δ-indexing — per-chunk stamps persist DURING the run', () => {
  // Enriched + fully-analyzed but UNSTAMPED (never embedded) — the Δ-run must
  // send them. Chunked runs are exercised via the action's internal
  // `chunkSize` knob (production defaults to SEMANTIC_INDEX_CHUNK_SIZE = 32).
  const unstamped = (id: string): ImageAnnotations => ({
    ...enrichedAnnotation(id),
    stackGroupId: `sg-${id}`,
    isStackAnalyzed: true,
    similarityGroupId: `sim-${id}`,
    isSimilarityAnalyzed: true,
    isSemanticIndexed: undefined,
  });

  const setupImages = (ids: string[]) => {
    const images = ids.map((id) => createImage({ id, name: `${id}.png`, directoryId: 'dir1', prompt: `a ${id}` }));
    useImageStore.setState({
      images,
      filteredImages: images,
      annotations: new Map(ids.map((id) => [id, unstamped(id)])),
    });
  };

  it('splits a large payload into chunks and stamps each chunk as its vectors persist', async () => {
    setupImages(['a', 'b', 'c', 'd', 'e']);

    await useImageStore.getState().semanticIndexImages({ chunkSize: 2 });

    // Three coordinator calls, each carrying exactly its chunk (order preserved).
    const ids = coordinatorMock.indexImages.mock.calls.map((c) =>
      (c[0] as Array<{ id: string }>).map((p) => p.id),
    );
    expect(ids).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
    // Each chunk is stamped + persisted as it resolves — one write per chunk,
    // not one giant write at the end of the run.
    expect(bulkSaveAnnotations).toHaveBeenCalledTimes(3);
    const saved = vi.mocked(bulkSaveAnnotations).mock.calls.map((c) =>
      (c[0] as ImageAnnotations[]).map((a) => a.imageId),
    );
    expect(saved).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
    expect((vi.mocked(bulkSaveAnnotations).mock.calls[0][0] as ImageAnnotations[]).every((a) => a.isSemanticIndexed)).toBe(true);
    // In-memory state agrees — a later round would send nothing at all.
    expect([...useImageStore.getState().annotations.values()].every((a) => a.isSemanticIndexed)).toBe(true);
  });

  it('a mid-run failure leaves completed chunks stamped — the next run embeds only the rest (crash resume)', async () => {
    setupImages(['a', 'b', 'c']);
    // Once-values are consumed in arming order by the NEXT call, so arm a
    // resolving value for chunk 1 first, then the crash for chunk 2
    // (app close / worker death mid-run).
    coordinatorMock.indexImages
      .mockResolvedValueOnce({ indexed: 1, skipped: 0 })
      .mockRejectedValueOnce(new Error('worker died'));

    await useImageStore.getState().semanticIndexImages({ chunkSize: 1 });
    // Chunk 1 (a) completed and was stamped before the crash; b never got
    // its vectors and must be re-sent by the next run.
    expect(useImageStore.getState().annotations.get('a')!.isSemanticIndexed).toBe(true);
    expect(useImageStore.getState().annotations.get('b')!.isSemanticIndexed).toBeUndefined();
    expect(useImageStore.getState().semanticLastError).toBe('worker died');

    // "Restart": the gate excludes a and sends exactly b, then c.
    await useImageStore.getState().semanticIndexImages({ chunkSize: 1 });
    const ids = coordinatorMock.indexImages.mock.calls.map((c) =>
      (c[0] as Array<{ id: string }>).map((p) => p.id),
    );
    expect(ids).toEqual([['a'], ['b'], ['b'], ['c']]);
    expect([...useImageStore.getState().annotations.values()].every((a) => a.isSemanticIndexed)).toBe(true);
    expect(useImageStore.getState().semanticLastError).toBeNull();
  });

  it('composes per-chunk engine progress into global run progress', async () => {
    setupImages(['a', 'b', 'c', 'd', 'e']);

    // Hold chunk 2's embed open so the run pauses inside it — only then can
    // we deterministically observe the composed offset (no timing race on
    // fast-resolving mocks). Arming order: call 1 resolves normally, call 2
    // is the held promise.
    let resolveSecond!: (v: { indexed: number; skipped: number }) => void;
    coordinatorMock.indexImages
      .mockResolvedValueOnce({ indexed: 1, skipped: 0 })
      .mockReturnValueOnce(new Promise((r) => { resolveSecond = r; }));

    const run = useImageStore.getState().semanticIndexImages({ chunkSize: 2 });
    // Wait until the run is inside chunk 2 (offset 2, chunkLength 2, total 5).
    await vi.waitFor(() => { expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(2); });

    try {
      const engine = semanticConstructorCallbacks.onProgress!;
      // Per-chunk {1, 2} of chunk 2 composes to global {3, 5}. The engine
      // reports IMAGE space — a chunk's total is the number of images in it —
      // which is what makes `total === chunkLength` the indexing-report match.
      engine({ current: 1, total: 2, message: 'embedding' });
      expect(useImageStore.getState().semanticIndexProgress).toEqual({ current: 3, total: 5, message: 'embedding' });

      // The engine's loading phases are flagged `loadingModel` and carry the
      // percent scale — they pass through untouched (flag included) instead of
      // being offset into image space.
      engine({ current: 100, total: 100, message: 'Finish loading on WebGPU', loadingModel: true });
      expect(useImageStore.getState().semanticIndexProgress).toEqual({ current: 100, total: 100, message: 'Finish loading on WebGPU', loadingModel: true });

      // Collision regression: the offset discriminator matches on
      // `total === chunkLength`, and a load report for a 2-image chunk would
      // satisfy it numerically. The flag must win — an unflagged check here
      // would compose this into {3, 5} and the footer would read
      // "indexing 3/5 images" during a model load.
      engine({ current: 1, total: 2, message: 'Loading model: fetching', loadingModel: true });
      expect(useImageStore.getState().semanticIndexProgress).toEqual({ current: 1, total: 2, message: 'Loading model: fetching', loadingModel: true });
    } finally {
      // Release the run even if an assertion above fails — a held Once that
      // survives a failed test poisons the next test's first indexImages call.
      resolveSecond({ indexed: 1, skipped: 0 });
    }

    await run;
    expect(useImageStore.getState().semanticIndexProgress).toBeNull(); // closed in finally
  });

  it('ignores coordinator progress reports once the run has closed the channel (stuck-pill regression)', async () => {
    setupImages(['a']);
    await useImageStore.getState().semanticIndexImages({ chunkSize: 1 });
    expect(useImageStore.getState().semanticIndexProgress).toBeNull();

    const engine = semanticConstructorCallbacks.onProgress!;
    // The vector-similarity phase backfills prompt vectors through the SAME
    // coordinator channel. That report used to stick in the footer as
    // "Semantic indexing 2/2 images — Reused 0 cached prompt vectors" because
    // nothing closes the pill after a backfill finishes.
    engine({ current: 2, total: 2, message: 'Reused 0 cached prompt vectors' });
    expect(useImageStore.getState().semanticIndexProgress).toBeNull();

    // A semantic search can trigger a model load, which reports here too —
    // search has no completion hook of its own, so it must not open the pill.
    engine({ current: 100, total: 100, message: 'Finish loading on WebGPU', loadingModel: true });
    expect(useImageStore.getState().semanticIndexProgress).toBeNull();
  });
});

describe('startAutoTagging scope (view vs library)', () => {
  const setupImages = () => {
    const imgA = createImage({ id: 'imgA', name: 'a.png', directoryId: 'dir1', prompt: 'one' });
    const imgB = createImage({ id: 'imgB', name: 'b.png', directoryId: 'dir2', prompt: 'two' });
    const imgC = createImage({ id: 'imgC', name: 'c.png', directoryId: 'dir3', prompt: 'three' });
    useImageStore.setState({
      images: [imgA, imgB, imgC],
      filteredImages: [imgB], // the view shows only the offline dir's image
      directories: [dir('dir1', 'C:/on1', true), dir('dir2', 'C:/off', false), dir('dir3', 'C:/on2', true)],
    });
  };

  it('library scope tags images from connected dirs only — offline dirs are excluded', async () => {
    setupImages();
    const run = useImageStore.getState().startAutoTagging('', false, { scope: 'library' });
    await vi.waitFor(() => { expect(FakeTaggingWorker.lastInstance).toBeTruthy(); });
    const start = FakeTaggingWorker.lastInstance!.posted.find((m) => m.type === 'start');
    const ids = (start!.payload.images as Array<{ id: string }>).map((i) => i.id).sort();
    expect(ids).toEqual(['imgA', 'imgC']);
    completeRun(FakeTaggingWorker.lastInstance!);
    await run;
  });

  it('the default scope is the current view (manual Auto-Tag button behavior)', async () => {
    setupImages();
    const run = useImageStore.getState().startAutoTagging('', false, {}); // no scope option
    await vi.waitFor(() => { expect(FakeTaggingWorker.lastInstance).toBeTruthy(); });
    const start = FakeTaggingWorker.lastInstance!.posted.find((m) => m.type === 'start');
    const ids = (start!.payload.images as Array<{ id: string }>).map((i) => i.id).sort();
    expect(ids).toEqual(['imgB']); // filteredImages only
    completeRun(FakeTaggingWorker.lastInstance!);
    await run;
  });
});

describe('startAutoTagging promise semantics', () => {
  it('resolves on complete / error / cancel, no-ops immediately, and coalesces in-flight calls', async () => {
    const img = createImage({ id: 'imgA', name: 'red fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    useImageStore.setState({
      images: [img],
      filteredImages: [img],
      directories: [dir('dir1', 'C:/lib', true)],
    });

    // `isAutoTagging` flips true exactly when a run's body has committed its
    // worker + in-flight promise — a stronger wait than `lastInstance`, which
    // survives terminate() and would let the next segment fire into a stale
    // handler.
    const waitForRun = () => vi.waitFor(() => {
      expect(useImageStore.getState().isAutoTagging).toBe(true);
    });

    // Resolves when the worker reports 'complete'.
    const run1 = useImageStore.getState().startAutoTagging('', false, {});
    await waitForRun();
    completeRun(FakeTaggingWorker.lastInstance!);
    await expect(run1).resolves.toBeUndefined();

    // A second call while a run is in flight JOINS the running run instead
    // of clobbering the worker's onmessage: no new 'start' is posted, and
    // both callers settle on the same completion.
    const p1 = useImageStore.getState().startAutoTagging('', false, {});
    await waitForRun();
    const startsBefore = FakeTaggingWorker.lastInstance!.posted.filter((m) => m.type === 'start').length;
    const p2 = useImageStore.getState().startAutoTagging('', false, {});
    expect(FakeTaggingWorker.lastInstance!.posted.filter((m) => m.type === 'start').length).toBe(startsBefore);
    completeRun(FakeTaggingWorker.lastInstance!);
    await p1;
    await p2;

    // Resolves (never rejects) when the worker reports 'error'.
    const p3 = useImageStore.getState().startAutoTagging('', false, {});
    await waitForRun();
    FakeTaggingWorker.lastInstance!.onmessage?.({ data: { type: 'error', payload: { error: 'boom' } } } as MessageEvent);
    await expect(p3).resolves.toBeUndefined();
    expect(useImageStore.getState().error).toContain('boom');

    // Resolves when the user cancels (terminate() means 'complete' never fires).
    const p4 = useImageStore.getState().startAutoTagging('', false, {});
    await waitForRun();
    useImageStore.getState().cancelAutoTagging();
    await expect(p4).resolves.toBeUndefined();
    expect(useImageStore.getState().isAutoTagging).toBe(false);

    // No-op: nothing needs enrichment → settles immediately, no worker, no post.
    const workerBefore = FakeTaggingWorker.lastInstance;
    const startsBeforeNoOp = workerBefore?.posted.filter((m) => m.type === 'start').length ?? 0;
    useImageStore.setState({ annotations: new Map([['imgA', enrichedAnnotation('imgA')]]) });
    const noOp = await useImageStore.getState().startAutoTagging('', false, {});
    expect(noOp).toBeUndefined();
    expect(FakeTaggingWorker.lastInstance).toBe(workerBefore);
    expect(FakeTaggingWorker.lastInstance?.posted.filter((m) => m.type === 'start').length).toBe(startsBeforeNoOp);
  });
});

describe('semanticIndexImages — queue semantics', () => {
  it('appends a second run behind a RUNNING one (never coalesced away)', async () => {
    let resolveFirst!: (v: { indexed: number; skipped: number }) => void;
    coordinatorMock.indexImages.mockReturnValueOnce(new Promise((r) => { resolveFirst = r; }));
    // One unstamped image so the run reaches the coordinator — an empty
    // payload short-circuits before indexImages.
    const img = createImage({ id: 'imgA', name: 'fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    useImageStore.setState({ images: [img], filteredImages: [img] });

    const p1 = useImageStore.getState().semanticIndexImages();
    await vi.waitFor(() => { expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(1); });

    const p2 = useImageStore.getState().semanticIndexImages(); // running → appended
    expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(1); // still waiting its turn

    resolveFirst({ indexed: 1, skipped: 0 });
    await p1;
    await p2;
    expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(2);
  });

  it('cancelSemanticIndexing drops the queued job; the running one finishes normally', async () => {
    let resolveFirst!: (v: { indexed: number; skipped: number }) => void;
    coordinatorMock.indexImages.mockReturnValueOnce(new Promise((r) => { resolveFirst = r; }));
    const img = createImage({ id: 'imgA', name: 'fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    useImageStore.setState({ images: [img], filteredImages: [img] });

    const p1 = useImageStore.getState().semanticIndexImages();
    await vi.waitFor(() => { expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(1); });
    const p2 = useImageStore.getState().semanticIndexImages(); // queued behind p1

    useImageStore.getState().cancelSemanticIndexing(); // drops the QUEUED job
    resolveFirst({ indexed: 1, skipped: 0 });
    await p1;
    await p2; // dropped jobs resolve as no-ops
    expect(coordinatorMock.indexImages).toHaveBeenCalledTimes(1);
  });
});

describe('processPostIndexingPipeline — enqueueOnce coalescing', () => {
  it('coalesces a 10-call burst into one round; a call during a RUNNING round appends one more', async () => {
    const phases: Array<string | null> = [];
    const unsub = useImageStore.subscribe((s) => phases.push(s.pipelinePhase));

    // 10 synchronous calls: the first job is PENDING, the other 9 coalesce
    // into it — exactly one round runs.
    const calls = Array.from({ length: 10 }, () => useImageStore.getState().processPostIndexingPipeline());
    await Promise.all(calls);
    expect(phases.filter((p) => p === 'stacking')).toHaveLength(1);

    // A call while a round is RUNNING is appended (running-not-swallowed)…
    phases.length = 0; // fresh counter for this scenario
    // One fully-analyzed, enriched-but-never-indexed image so phase 4
    // genuinely blocks on the coordinator (an empty library short-circuits
    // the semantic phase before indexImages). Phases 1-3 no-op for it, so
    // the phase label is pushed exactly once per phase per round.
    const img = createImage({ id: 'imgB', name: 'fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    useImageStore.setState({
      images: [img],
      filteredImages: [img],
      annotations: new Map([['imgB', {
        ...enrichedAnnotation('imgB'),
        // Matches the engine hash so reconcilePromptHashes no-ops (a fake id
        // would re-open similarity for the image).
        stackGroupId: 'hash-a red fox',
        isStackAnalyzed: true,
        similarityGroupId: 'sim-imgB',
        isSimilarityAnalyzed: true,
      }]]),
    });
    let resolveIndex!: (v: { indexed: number; skipped: number }) => void;
    coordinatorMock.indexImages.mockReturnValueOnce(new Promise((r) => { resolveIndex = r; }));
    const first = useImageStore.getState().processPostIndexingPipeline();
    await vi.waitFor(() => { expect(useImageStore.getState().pipelinePhase).toBe('semantic'); });
    const second = useImageStore.getState().processPostIndexingPipeline();

    // …so a burst plus one running-time call still tops out at 2 rounds.
    resolveIndex({ indexed: 0, skipped: 0 });
    await Promise.all([first, second]);
    expect(phases.filter((p) => p === 'stacking')).toHaveLength(2);
    unsub();
  });
});

describe('markReprocessPending (offline reprocess bookkeeping)', () => {
  it('marks a directory pending and persists the id list for a restart round-trip', () => {
    useImageStore.setState({
      directories: [dir('dir1', 'C:/a', false), dir('dir2', 'C:/b', true)],
    });

    useImageStore.getState().markReprocessPending('dir1', true);
    expect(useImageStore.getState().directories.find((d) => d.id === 'dir1')?.reprocessPending).toBe(true);
    expect(localStorage.getItem('image-metahub-reprocess-pending')).toBe('["dir1"]');

    // Simulate a restart: whatever was persisted is what startup re-marks.
    useImageStore.getState().markReprocessPending('dir1', true);
    expect(JSON.parse(localStorage.getItem('image-metahub-reprocess-pending')!)).toEqual(['dir1']);

    // Reconnect handled → pending cleared and persisted.
    useImageStore.getState().markReprocessPending('dir1', false);
    expect(useImageStore.getState().directories.find((d) => d.id === 'dir1')?.reprocessPending).toBe(false);
    expect(localStorage.getItem('image-metahub-reprocess-pending')).toBe('[]');
  });

  it('removeDirectory drops a pending entry so a re-added folder is not auto-reprocessed', () => {
    useImageStore.setState({
      directories: [dir('dir1', 'C:/a', false)],
    });
    useImageStore.getState().markReprocessPending('dir1', true);
    expect(localStorage.getItem('image-metahub-reprocess-pending')).toBe('["dir1"]');

    useImageStore.getState().removeDirectory('dir1');
    expect(localStorage.getItem('image-metahub-reprocess-pending')).toBe('[]');
  });
});

describe('clearDerivedImageData — queue guards (Reprocess Images)', () => {
  it('refuses to wipe while a pipeline round is RUNNING', async () => {
    let release!: () => void;
    const gated = new Promise<void>((r) => { release = r; });
    const job = processingQueue.enqueueOnce('pipeline', () => gated, { label: 'gated round' });
    await vi.waitFor(() => { expect(processingQueue.hasRunning('pipeline')).toBe(true); });

    await expect(useImageStore.getState().clearDerivedImageData())
      .rejects.toThrow(/Processing is in progress/);

    release();
    await job; // drain the queue so later tests start idle
  });

  it('drops queued pipeline/semantic jobs before wiping (they never run)', async () => {
    const pipelineSpy = vi.fn();
    const semanticSpy = vi.fn();
    const p = processingQueue.enqueueOnce('pipeline', pipelineSpy, {});
    const s = processingQueue.enqueueOnce('semantic', semanticSpy, {});
    // The guards + dropQueued run synchronously before the first await —
    // the queue pump (a microtask) has not started either job yet.
    await useImageStore.getState().clearDerivedImageData();
    await p;
    await s;
    expect(pipelineSpy).not.toHaveBeenCalled();
    expect(semanticSpy).not.toHaveBeenCalled();
  });
});

describe('license arrival — kicks the AI pipeline in order', () => {
  // A license activation reaches the store subscription as a settings write
  // (setLicenseState writes to useSettingsStore, which is what the AI
  // subscription listens to). Premium flipping false → true across two
  // writes is that transition.
  const licenseArrives = () => {
    featureAccessMocks.isAiFeaturesEnabled.mockReturnValue(false);
    useSettingsStore.getState().setSortOrder('asc');
    featureAccessMocks.isAiFeaturesEnabled.mockReturnValue(true);
    useSettingsStore.getState().setSortOrder('desc');
  };

  it('starts auto-tagging even with semantic search switched off', async () => {
    // The master toggle is the user's switch on the wall; they never turned
    // semantic search on. Activation must still start the enrichment pass —
    // the bare semantic index this path used to call is a no-op for them.
    const img = createImage({ id: 'imgA', name: 'red fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    useImageStore.setState({
      images: [img],
      filteredImages: [img],
      directories: [dir('dir1', 'C:/lib', true)],
    });

    featureAccessMocks.isSemanticSearchEnabled.mockReturnValue(false);
    useSettingsStore.setState({ isSemanticSearchEnabled: false });

    licenseArrives();

    // Lexical branch: the enrichment phase opens; semantic stays out.
    await vi.waitFor(() => { expect(FakeTaggingWorker.lastInstance).toBeTruthy(); });
    expect(coordinatorMock.indexImages).not.toHaveBeenCalled();

    completeRun(FakeTaggingWorker.lastInstance!, { imgA: [{ tag: 'fox', sourceType: 'prompt' }] });
    await processingQueue.waitForIdle();
    expect(coordinatorMock.indexImages).not.toHaveBeenCalled();
    expect(useImageStore.getState().annotations.get('imgA')?.autoTags).toContain('fox');

    // Restore: pref back on while the gate mock is still closed (the restore
    // is inert), then reopen the gate for any later file order.
    useSettingsStore.setState({ isSemanticSearchEnabled: true });
    await processingQueue.waitForIdle();
    featureAccessMocks.isSemanticSearchEnabled.mockReturnValue(true);
  });

  it('re-activating a license over an already-processed library re-runs nothing', async () => {
    // Premium existed before: the image is enriched and semantic-indexed.
    // The stamps must skip it on the way back in — no model load, no embed.
    const img = createImage({ id: 'imgA', name: 'red fox.png', directoryId: 'dir1', prompt: 'a red fox' });
    const processed: ImageAnnotations = {
      ...enrichedAnnotation('imgA'),
      stackGroupId: 'hash-a red fox',
      isStackAnalyzed: true,
      similarityGroupId: 'sim-imgA',
      isSimilarityAnalyzed: true,
      isSemanticIndexed: true,
    };
    useImageStore.setState({
      images: [img],
      filteredImages: [img],
      directories: [dir('dir1', 'C:/lib', true)],
      annotations: new Map([['imgA', processed]]),
    });

    licenseArrives();
    await processingQueue.waitForIdle();

    expect(FakeTaggingWorker.lastInstance).toBeNull();
    expect(coordinatorMock.indexImages).not.toHaveBeenCalled();
  });
});
