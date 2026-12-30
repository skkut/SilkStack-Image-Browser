import { create } from 'zustand';
import { IndexedImage, Directory, ThumbnailStatus, ImageAnnotations, TagInfo, AutoTag, LibraryStackContext, SortOrder, EphemeralSortOrder, ImageRelocationMove, FolderCacheRelocation, LibraryView } from '../types';
import {
    folderDisplayName,
    rekeyFolderPreferences,
    rekeyPathSet,
    stripTrailingSeparators,
} from '../services/folderRename';
import { loadSelectedFolders, saveSelectedFolders, loadExcludedFolders, saveExcludedFolders } from '../services/folderSelectionStorage';
import { loadFolderPreferences, saveFolderPreference, deleteFolderPreference, FolderPreference } from '../services/folderPreferencesStorage';
import {
  loadAllAnnotations,
  saveAnnotation,
  bulkSaveAnnotations,
  getAllTags,
  deleteAnnotation,
  rekeyAnnotations,
} from '../services/imageAnnotationsStorage';

import { normalizePath, isAbsolutePath, joinPathPreservingCase } from '../utils/pathUtils';
import { createFolderVisibilityPredicate } from '../utils/folderVisibility';
import { getAspectRatio as getImageAspectRatio } from '../utils/imageUtils';
import { getMegapixels } from '../utils/megapixels';
import { applyTableSorting, type TableSortField, type TableSortDirection } from '../utils/tableSorting';
import { collectGroupMembers } from '../utils/stackGroupKey';
import { hasPrematureStackStamp, isCatalogStub, isManuallyUnstacked } from '../utils/stackingStamps';
import { computeRangeSelection } from '../utils/selectionRange';
import { useSettingsStore } from './useSettingsStore';
import { isAiFeaturesEnabled, isAiModelFeaturesEnabled, isSemanticSearchEnabled } from '../services/aiFeatureAccess';
import type { ISemanticSearchHit, DetectedGpuInfo, AiModelsStatus } from '../services/aiBridge';
import { SEARCH_ENRICHMENT_VERSION, TAG_GENERATION_MODEL_ID, SIMILARITY_MATCH_THRESHOLD, MAX_TAGS_PER_IMAGE } from '../services/aiBridge';
import type { TaggingImage } from '../services/autoTaggingEngine';
import {
    getPromptEnrichments,
    savePromptEnrichments,
    deletePromptEnrichmentsForPrompts,
    getPromptCacheWarmup,
    markPromptCacheWarmupComplete,
    promptEnrichmentMapKey,
    PROMPT_CACHE_WARMUP_VERSION,
    type PromptEnrichmentRecord,
} from '../services/promptCache';
import type { GpuDeviceReport } from '../services/gpuPreference';
import type { SemanticSearchCoordinator, SemanticIndexProgress } from '../services/semanticSearchEngine';
import cacheManager from '../services/cacheManager';
import { thumbnailManager } from '../services/thumbnailManager';
import {
    getRelativeImagePath,
    matchImageSearch,
    parseSearchTerms,
} from '../utils/imageSearch';
import {
    beginRelocation,
    endRelocation,
    rebaseRelocatedImage,
    rekeyImageVectors,
    relocateDerivedFiles,
} from '../services/imageRelocation';
import { clearSemanticVectorsStore } from '../services/indexedDb';
import { processingQueue } from '../services/processingQueue';
import {
    baseModelForImage,
    clearBaseModelTable as clearBaseModelTableRequest,
    collectCheckpointRefs,
    getBaseModelMap,
    isBaseModelLookupAvailable,
    resolveBaseModels,
    setBaseModelMappings as setBaseModelMappingsRequest,
    subscribeToBaseModelTable,
    type BaseModelResolveStatus,
} from '../services/baseModelTable';

// Search-enrichment idempotency gate. An image needs tagging only when it
// carries NO searchTagVersion stamp — the stamp's VALUE is deliberately not
// compared. Policy: a prompt change (and therefore a prompt-version change)
// must never re-enrich an existing library; old tags and prompt-cache results
// keep serving, and only prompts never seen before run the new prompt. The
// version is still written (and namespaces the prompt cache) for provenance.
// Legacy records with isAutoTagged but no stamp re-tag exactly once. Clear
// Auto-Tags and Reprocess Images are the explicit ways to re-open this gate.
export const needsSearchEnrichment = (annotation?: ImageAnnotations): boolean =>
    annotation?.searchTagVersion === undefined;

// Semantic-index idempotency gate. An image needs embedding when it has never
// been indexed with its current index text. Writers that CHANGE the index
// text (manual/metadata tag edits, auto-tag completion, clear auto-tags,
// Reprocess) clear `isSemanticIndexed` so the next Δ-run re-embeds exactly
// those images; the coordinator's textHash Δ remains as a second layer for
// anything the stamp misses.
export const needsSemanticIndexing = (annotation?: ImageAnnotations): boolean =>
    !annotation?.isSemanticIndexed;

const RECENT_TAGS_STORAGE_KEY = 'image-metahub-recent-tags';
const MAX_RECENT_TAGS = 12;

/**
 * Keep premium album membership attached to in-app moved/renamed images.
 *
 * The album store is owned by the optional ai-intelligence module, so this is
 * a fire-and-forget dynamic import: the open build has no album code at all,
 * and relocation never awaits (or fails on) a premium side-store. Missing
 * album rows are soft — the photo shows as unavailable — so a failed sync
 * degrades instead of blocking the move.
 */
function syncAlbumsAfterRelocation(moves: ImageRelocationMove[]): void {
    if (!import.meta.env.VITE_AI_FEATURES_AVAILABLE || moves.length === 0) return;
    void import('@ai-images-browser/ai-intelligence')
        .then((module) => {
            const rekey = (module as unknown as {
                rekeyAlbumItems?: (items: ImageRelocationMove[]) => Promise<void>;
            }).rekeyAlbumItems;
            return rekey?.(moves);
        })
        .catch((error) => {
            console.warn('[Relocation] Failed to re-key album membership:', error);
        });
}
// The last WebGPU adapter detected by an AI worker — persisted so Settings
// shows the GPU without waiting for the next model load.
const DETECTED_GPU_STORAGE_KEY = 'image-metahub-detected-gpu';
// Every GPU Chromium detected (main-process report) — persisted so the
// Settings dropdown shows the detected cards instantly on load, before the
// async re-fetch completes (which then detects system changes).
const DETECTED_GPUS_STORAGE_KEY = 'image-metahub-detected-gpus';

// Bump this version whenever the similarity algorithm or threshold changes
// to force re-computation of similarityGroupId for all images.
// v3 (2026-09): similarity upgraded from lexical (jaccard+Levenshtein) to
// VECTOR embeddings (prompt cosine clustering). The reset makes every group
// "new" on the first post-upgrade round — the trigger for the one-time
// prompt-vector backfill + re-cluster. Trade-off: pre-upgrade manual merges
// reset (consistent with prior bumps).
// v4 (2026-09): vector no longer REPLACES lexical. Both signals run in the
// same round (lexical first, then vector) and a pair stacks when EITHER
// clears SIMILARITY_MATCH_THRESHOLD, lowered 0.85 → 0.80 — together with the
// threshold-derived jaccard prefilter in hybridSimilarity, which must change
// with it. Vector may only ADD members to a stack, never remove a lexical
// match. The reset is what re-derives the whole partition under the OR rule:
// with every similarityGroupId cleared, the lexical pass runs in FULL mode
// and the vector pass then adds on top.
//
// ⚠️ This bump is only safe BECAUSE v4 makes the vector branch run lexical
// too. Bumping the version without that branch change would reset every
// stack and re-derive the entire partition from the vector signal alone —
// which is precisely the regression v4 exists to undo.
// v5 (2026-09): the VECTOR signal was recalibrated. Prompt text is now
// canonicalized before embedding (quality boilerplate, `(word:1.2)` weights,
// brackets and bare numbers are stripped — the same vocabulary the lexical
// half already used), scoring subtracts the corpus mean to correct embedding
// anisotropy, the vector bar is no longer the app's SIMILARITY_MATCH_THRESHOLD
// (it is the module's own, now 0.90 on the CENTERED scale), and a new
// loose-tier vocabulary guard sits under it. Triggered by the module's
// prompt-vector quality work; the reset re-derives the partition once.
// The one-time cost is a full re-embed of the PROMPT half — automatic, since
// this reset re-opens the clustering pass and `embedPromptVectors` Δ-checks
// `textVersion`.
//
// ⚠️ The SEARCH half is NOT covered by this reset, even though the canonical
// text also feeds the searchable document. `runSemanticIndexNow` filters its
// payload by the `isSemanticIndexed` stamp BEFORE any coordinator round-trip,
// so a fully-indexed library sends nothing and the coordinator's `textHash` Δ
// never runs — clearing this version does not change that (a similarity-id
// write is not an index-text write). Without a manual **Settings → Re-index**,
// search keeps matching boilerplate-laden text while stacking matches
// canonical text, and the two halves silently disagree. Deliberate decision
// (2026-09-19): manual over a reset lever that would force a full library
// re-embed on every user's first launch after the update.
const SIMILARITY_GROUP_VERSION = 5;
const SIMILARITY_VERSION_KEY = 'similarityGroupVersion';

// Mirror of NON_LATIN_SCRIPT_RE (ai-intelligence semantic-search.ts — a
// CLOSED module file): non-Latin-script prompts get a relaxed clustering
// threshold (cross-lingual delta). The module computes the flag for NEW
// groups from its own copy; the app supplies it for EXISTING groups (it
// holds the prompt texts in memory).
// The full script-block ranges deliberately include combining marks (Hebrew
// niqqud, Devanagari matras) — no-misleading-character-class false-positives
// on them.
// eslint-disable-next-line no-misleading-character-class
const NON_LATIN_SCRIPT_RE = /[Ͱ-ϿЀ-ӿ֐-׿؀-ۿऀ-ॿ฀-๿぀-ヿ㐀-鿿가-힯豈-﫿]/;

/**
 * The tag model id a run will ACTUALLY use, for cache keying. The worker
 * resolves the setting through the module's catalog (`resolveTagModel`);
 * an unknown/empty setting falls back to the catalog default. Mirror that
 * resolution here, or a stale setting would file the default model's output
 * under a model id that never ran.
 */
async function resolveTagModelIdForCache(setting: string): Promise<string> {
    try {
        const { getTagModelOptions } = await import('../services/semanticSearchEngine');
        const options = await getTagModelOptions();
        if (options.some((option) => option.modelId === setting)) return setting;
        return options[0]?.modelId ?? TAG_GENERATION_MODEL_ID;
    } catch {
        return setting || TAG_GENERATION_MODEL_ID;
    }
}

/** Prompt resolution chain (same as useImageStacking.ts:122). */
const resolveImagePrompt = (image: IndexedImage): string =>
    image.prompt
    || image.metadata?.normalizedMetadata?.prompt
    || image.metadata?.positive_prompt
    || '';

// Deferred old-id sweep window for in-app relocations (move/rename). The
// re-key itself is immediate, but LATE WRITERS can still write the OLD id
// afterwards: a running auto-tag round persists annotations it captured before
// the move, and an in-flight semantic round persists vectors under old ids.
// Sweeping once the processing queue has drained makes those writes harmless
// without racing the re-key. Exported so tests can advance fake timers.
export const RELOCATION_SWEEP_DELAY_MS = 15_000;

// Module-level concurrency guards. Must be module-scoped (not on state) because
// Zustand's get() returns a new snapshot after every set(), making state-attached
// flags invisible to subsequent calls.
let __syncInProgress = false;
let __similaritySyncInProgress = false;
let __similaritySyncQueued = false;
// Vector-similarity reentrancy guard (same pattern as the lexical action's).
let __vectorSimilarityInProgress = false;
let __vectorSimilarityQueued = false;
// Pipeline + semantic serialization now live in processingQueue (the global
// sequencer) — the queue guarantees one phase-set at a time app-wide, so the
// old in-progress/queued setTimeout-replay flags are gone. syncNewImagesToStacks
// and computeSimilarityGroups keep their own guards because they can also be
// invoked directly (not only through the round).

// ── Semantic search (Phase 5) ──────────────────────────────────────────
// Debounce window for runSemanticSearch — coalesces keystrokes so the
// worker only sees the settled query (the coordinator's latest-query-wins
// backs this up when searches do overlap).
const SEMANTIC_SEARCH_DEBOUNCE_MS = 300;
// Must match the module coordinator's SEMANTIC_INDEX_CANCELLED
// (ai-intelligence/src/coordinator/semanticSearchEngine.ts) — used to
// swallow a user-cancelled run without surfacing it as a failure.
const SEMANTIC_INDEX_CANCELLED = 'Semantic indexing cancelled by user';

// A force (Settings → Re-index) requested while a run is in flight — the
// queued run must also clear the index or the rebuild silently degrades
// to a Δ run. Survives coalescing into a pending non-force job.
let __semanticIndexQueuedForce = false;
// Chunked-run progress composition state: the engine reports per-call
// progress in IMAGE space (current/total relative to the chunk it was handed —
// an image needing both its searchable-text and prompt halves counts once,
// when the last half lands), and the coordinator callback composes it into
// global run progress (offset + current over the full payload) so the footer
// bar advances monotonically across chunks and reads as "image n of N".
// Non-null only while a chunked run is active.
let __semanticChunkRun: { offset: number; chunkLength: number; total: number } | null = null;
// True while a semantic index run owns the coordinator's progress channel.
// That channel is SHARED by every coordinator operation: the vector-similarity
// phase's prompt-vector backfill (embedPromptVectors) and the model load a
// semantic search triggers both report through it. Only a run that will reach
// its `finally` may drive the footer pill — an unowned report opens
// "Semantic indexing N/N images" and nothing ever closes it (the stuck
// "Reused 0 cached prompt vectors" pill is exactly that leak).
let __semanticIndexRunActive = false;

/**
 * Δ-index chunk size. Stamps are persisted per chunk DURING the run — the
 * write for chunk N overlaps the engine embedding chunk N+1, and a crash or
 * app close leaves completed chunks stamped so the next run embeds only the
 * remainder. Tests force small chunks via options.chunkSize.
 */
const SEMANTIC_INDEX_CHUNK_SIZE = 32;
// Auto-tag in-flight bookkeeping: the run's promise (resolved on 'complete'/
// 'error'/cancel) lets callers await the run — the round awaits it before its
// semantic phase. Module-scoped for the same reason as the guards above.
let __autoTagInFlight: Promise<void> | null = null;
let __autoTagResolve: (() => void) | null = null;
// Run token for cache hydration. Clear Auto-Tags cancels an in-flight run
// before wiping annotations; a hydration batch that resolves after that wipe
// must not write the old tags back (the worker path is terminated, but
// hydration is plain async main-thread work with nothing to terminate).
let __autoTagRunSeq = 0;
let __semanticSearchTimer: ReturnType<typeof setTimeout> | null = null;
// Monotonic sequence for latest-query-wins: results from a superseded
// search (or a search invalidated by clearSemanticSearch) are discarded.
let __semanticSearchSeq = 0;
// One coordinator per app lifetime — owns the AI worker + progress callbacks.
let __semanticCoordinator: SemanticSearchCoordinator | null = null;

// Footer chips (aiModelsLoaded): which workers hold AI models in GPU memory.
// Tracked per source — the long-lived semantic coordinator worker and the
// per-run auto-tag worker each report their own residency, and the footer
// shows the union. Both engines carry BOTH records (CreateMLCEngine
// ([chatId, embedId])), so each source's flags flip together; the union
// clears a source when its worker is terminated (auto-tag eject, cancel,
// error — the auto-tag worker now stays resident between runs).
let __semanticModelsStatus: AiModelsStatus | null = null;
let __autoTagModelsStatus: AiModelsStatus | null = null;

const EMPTY_AI_MODELS_STATUS: AiModelsStatus = {
    chatLoaded: false,
    embedLoaded: false,
    chatModelId: null,
    embedModelId: null,
    chatVramMb: null,
    embedVramMb: null,
};

function recomputeAiModelsLoaded(): void {
    const chatModelId =
        (__semanticModelsStatus?.chatLoaded ? __semanticModelsStatus.chatModelId : null) ??
        (__autoTagModelsStatus?.chatLoaded ? __autoTagModelsStatus.chatModelId : null);
    const embedModelId =
        (__semanticModelsStatus?.embedLoaded ? __semanticModelsStatus.embedModelId : null) ??
        (__autoTagModelsStatus?.embedLoaded ? __autoTagModelsStatus.embedModelId : null);
    // VRAM figures pair with their model id — take them from whichever source
    // contributed the id (same precedence: semantic first, auto-tag fallback).
    const chatVramMb =
        (__semanticModelsStatus?.chatLoaded ? __semanticModelsStatus.chatVramMb : null) ??
        (__autoTagModelsStatus?.chatLoaded ? __autoTagModelsStatus.chatVramMb : null);
    const embedVramMb =
        (__semanticModelsStatus?.embedLoaded ? __semanticModelsStatus.embedVramMb : null) ??
        (__autoTagModelsStatus?.embedLoaded ? __autoTagModelsStatus.embedVramMb : null);
    useImageStore.setState({
        aiModelsLoaded: {
            chatLoaded: chatModelId !== null,
            embedLoaded: embedModelId !== null,
            chatModelId,
            embedModelId,
            chatVramMb,
            embedVramMb,
        },
    });
}

const getSemanticCoordinator = async (): Promise<SemanticSearchCoordinator> => {
    if (!__semanticCoordinator) {
        const { SemanticSearchCoordinator } = await import('../services/semanticSearchEngine');
        __semanticCoordinator = new SemanticSearchCoordinator((progress) => {
            // Only the semantic index run owns this channel (see
            // __semanticIndexRunActive). Reports from the prompt-vector
            // backfill in the vector-similarity phase — and model loads fired
            // by a semantic search — have no completion hook that would close
            // the pill, so they must not open it.
            if (!__semanticIndexRunActive) return;
            // Chunked runs report progress relative to the current chunk, in
            // image space: the engine's per-chunk total is the number of images
            // it was handed, so it matches chunkLength exactly. Offset it into
            // the full payload so the footer bar advances monotonically and
            // counts images rather than the two texts each one can contribute.
            // Model-loading phases carry `loadingModel` and report on the
            // percent scale — that flag is checked FIRST, because a chunk of
            // exactly 100 images otherwise satisfies the composition test below
            // and would fold a load report into image space.
            const run = __semanticChunkRun;
            if (
                run
                && !progress.loadingModel
                && progress.total === run.chunkLength
                && progress.current <= run.chunkLength
            ) {
                useImageStore.getState().setSemanticIndexProgress({
                    ...progress,
                    current: run.offset + progress.current,
                    total: run.total,
                });
            } else {
                useImageStore.getState().setSemanticIndexProgress(progress);
            }
        }, (info) => {
            // The shared engine loads in the worker — its detected adapter
            // (from the requestAdapter patch) comes back via gpu-info.
            useImageStore.getState().setDetectedGpuInfo(info);
        }, undefined, (status) => {
            // The worker reports which records its engine holds (pushed after
            // every load); unloadModels() clears it when the worker dies.
            useImageStore.getState().setSemanticModelsStatus(status);
        });
    }
    return __semanticCoordinator;
};

// ── Lens matching bridge (premium module, separate from Albums) ───────
// The Lens implementation lives in ai-intelligence (its own IndexedDB,
// matcher and view). The app owns the ONE semantic coordinator, so it lends
// the module the query-space embedding it cannot create for itself.

interface LensMatchingContextShape {
    embeddingModelId?: string;
    imageRefs: Map<string, { id: string; name?: string; directoryId?: string }>;
    embedQueryTexts: (texts: string[]) => Promise<{
        vectors: Float32Array[];
        modelId: string;
        dimension: number;
    }>;
}

interface LensModuleShape {
    refreshLens?: (lensId: string, context: LensMatchingContextShape) => Promise<void>;
    ensureLensConceptVectors?: (
        context: LensMatchingContextShape,
        options?: { fullMatch?: boolean },
    ) => Promise<void>;
    matchLensesForImageIds?: (
        imageIds: string[],
        context: LensMatchingContextShape,
    ) => Promise<void>;
    restoreLensImagesAndMatch?: (
        lensId: string,
        imageIds: string[],
        context: LensMatchingContextShape,
    ) => Promise<void>;
    rekeyLensItems?: (moves: ImageRelocationMove[]) => Promise<void>;
    removeImagesFromLenses?: (imageIds: string[]) => Promise<void>;
}

const LENS_PRESENCE_STORAGE_KEY = 'silkstack-lenses-exist';

/**
 * Cheap gate before dynamic-importing the premium module in the indexing /
 * relocation paths. The key is set by the Lenses storage when a Lens exists
 * and cleared when the last one is deleted; libraries without Lenses never
 * pay the import cost.
 */
function lensesMayExist(): boolean {
    try {
        return localStorage.getItem(LENS_PRESENCE_STORAGE_KEY) === '1';
    } catch {
        // Storage unavailable — try the module rather than silently skipping.
        return true;
    }
}

async function loadLensModule(): Promise<LensModuleShape | null> {
    if (!import.meta.env.VITE_AI_FEATURES_AVAILABLE) return null;
    if (!lensesMayExist()) return null;
    try {
        return (await import('@ai-images-browser/ai-intelligence')) as unknown as LensModuleShape;
    } catch (error) {
        console.warn('[Lenses] ai-intelligence module unavailable:', error);
        return null;
    }
}

/**
 * Mock/test namespaces are proxies that THROW when a newer export is read.
 * Property access must therefore be guarded, not just truthiness-checked.
 */
function lensModuleExport<K extends keyof LensModuleShape>(
    module: LensModuleShape,
    key: K,
): LensModuleShape[K] | undefined {
    try {
        return module[key];
    } catch {
        return undefined;
    }
}

/** Snapshot image refs for matching — the full library, or just the chunk. */
function buildLensImageRefs(
    imageIds?: Iterable<string>,
): Map<string, { id: string; name?: string; directoryId?: string }> {
    const images = useImageStore.getState().images;
    const wanted = imageIds ? new Set(imageIds) : null;
    const refs = new Map<string, { id: string; name?: string; directoryId?: string }>();
    for (const image of images) {
        if (wanted && !wanted.has(image.id)) continue;
        refs.set(image.id, {
            id: image.id,
            name: image.name,
            directoryId: image.directoryId,
        });
    }
    return refs;
}

async function buildLensMatchingContext(
    imageIds?: Iterable<string>,
): Promise<{ module: LensModuleShape; context: LensMatchingContextShape } | null> {
    const module = await loadLensModule();
    if (!module) return null;
    const coordinator = await getSemanticCoordinator();
    return {
        module,
        context: {
            embeddingModelId: useSettingsStore.getState().aiEmbeddingModel || undefined,
            imageRefs: buildLensImageRefs(imageIds),
            embedQueryTexts: (texts) => coordinator.embedQueryTexts(texts),
        },
    };
}

/**
 * Recompute ONE Lens from the current semantic index (creation, concept /
 * strength edit, manual Recompute). Errors propagate to the caller so the
 * Lenses view can show them.
 */
export async function refreshLensMatches(lensId: string): Promise<void> {
    // Matching needs a model load, so the master AI toggle (and license) must
    // be on. The Lenses view defers in this state; this guard catches any
    // other caller and gives an actionable message.
    if (!isAiModelFeaturesEnabled()) {
        throw new Error('AI features are off. Turn on AI features to compute matches.');
    }
    const built = await buildLensMatchingContext();
    if (!built) return;
    const refresh = lensModuleExport(built.module, 'refreshLens');
    if (!refresh) return;
    await refresh(lensId, built.context);
}

/**
 * Restore photos the user removed from a Lens. Deletes their exclusion rows
 * and re-evaluates ONLY those photos against the stored concept vector — no
 * embedding model is needed, so this works even while AI features are off.
 */
export async function restoreRemovedLensImages(
    lensId: string,
    imageIds: string[],
): Promise<void> {
    if (imageIds.length === 0) return;
    const built = await buildLensMatchingContext(imageIds);
    if (!built) return;
    const restore = lensModuleExport(built.module, 'restoreLensImagesAndMatch');
    if (!restore) return;
    await restore(lensId, imageIds, built.context);
}

/** Preserve Lens membership across in-app moves/renames. */
function syncLensesAfterRelocation(moves: ImageRelocationMove[]): void {
    if (!import.meta.env.VITE_AI_FEATURES_AVAILABLE || moves.length === 0) return;
    void loadLensModule()
        .then((module) => {
            if (!module) return;
            const rekey = lensModuleExport(module, 'rekeyLensItems');
            return rekey?.(moves);
        })
        .catch((error) => {
            console.warn('[Relocation] Failed to re-key Lens membership:', error);
        });
}

/** Drop deleted images from every Lens (alongside vector cleanup). */
function syncLensesAfterDeletion(imageIds: Iterable<string>): void {
    const ids = Array.from(imageIds);
    if (!import.meta.env.VITE_AI_FEATURES_AVAILABLE || ids.length === 0) return;
    void loadLensModule()
        .then((module) => {
            if (!module) return;
            const remove = lensModuleExport(module, 'removeImagesFromLenses');
            return remove?.(ids);
        })
        .catch((error) => {
            console.warn('[Lenses] Failed to remove deleted images from Lenses:', error);
        });
}

/**
 * Re-embed concept vectors that belong to a different model/version before a
 * semantic index run. `fullMatch: false` during a forced re-index — the index
 * is being rebuilt chunk by chunk, so the chunk matcher repopulates members.
 */
async function ensureLensesReadyForIndexRun(force: boolean): Promise<void> {
    const built = await buildLensMatchingContext();
    if (!built) return;
    const ensure = lensModuleExport(built.module, 'ensureLensConceptVectors');
    if (!ensure) return;
    await ensure(built.context, { fullMatch: !force });
}

/**
 * Evaluate one freshly indexed chunk against every Lens with a current
 * concept vector. Fail-soft: indexing must never fail because Lens matching
 * did.
 */
async function matchLensesForIndexedChunk(imageIds: string[]): Promise<void> {
    if (imageIds.length === 0) return;
    const built = await buildLensMatchingContext(imageIds);
    if (!built) return;
    const match = lensModuleExport(built.module, 'matchLensesForImageIds');
    if (!match) return;
    await match(imageIds, built.context);
}

// ── One-time prompt-cache warm-up (upgrade path) ─────────────────────
// Runs once per PROMPT_CACHE_WARMUP_VERSION, on the first pipeline round
// after the cache database is created/upgraded. Module-scoped so concurrent
// rounds share one run.
let __promptCacheWarmupInFlight: Promise<void> | null = null;
// Set after a successful pass so environments where the marker cannot be
// persisted (private mode / IndexedDB unavailable) do not redo the scan on
// every pipeline round within one session.
let __promptCacheWarmupCompletedThisSession = false;

/**
 * Seed the prompt cache from the EXISTING library.
 *
 * The cache would otherwise fill lazily, on the next AI trigger — but a
 * library of thousands of already-tagged/embedded images is exactly the
 * knowledge the cache exists to preserve, so the feature's first start
 * backfills it in one pass:
 *
 *   1. one enrichment row per distinct prompt that any image was already
 *      enriched for at the current SEARCH_ENRICHMENT_VERSION;
 *   2. one vector row per distinct content identity, promoted from the
 *      existing `semanticVectors` / `promptVectors` records (active model
 *      only) by the module — storage reads, no worker and no model load.
 *
 * The marker is written only after both parts succeed; a failure leaves it
 * unset so the next pipeline round retries. Every write is an idempotent
 * upsert, so a partial run is harmless.
 *
 * A "Clear prompt cache" deliberately does NOT reset the marker: otherwise
 * the next start would immediately refill the cache from the same per-image
 * data and silently undo the clear.
 */
export async function warmPromptCacheFromLibrary(): Promise<void> {
    if (__promptCacheWarmupInFlight) return __promptCacheWarmupInFlight;
    if (__promptCacheWarmupCompletedThisSession) return;

    __promptCacheWarmupInFlight = (async () => {
        try {
            const marker = await getPromptCacheWarmup();
            if (marker && marker.version === PROMPT_CACHE_WARMUP_VERSION) {
                __promptCacheWarmupCompletedThisSession = true;
                return;
            }

            const { images, annotations, isAnnotationsLoaded } = useImageStore.getState();
            // The app's startup pipeline fires only after annotations load;
            // if images are not in memory yet, a later round retries.
            if (!isAnnotationsLoaded || images.length === 0) return;

            // ── 1. Auto-tag enrichment from existing annotations ────────
            const tagModelId = await resolveTagModelIdForCache(
                useSettingsStore.getState().aiTagModel,
            );
            const promptByImageId = new Map(images.map(img => [img.id, img.prompt || '']));
            const byPrompt = new Map<string, { tags: string[]; synonyms: string[] }>();
            for (const [imageId, annotation] of annotations) {
                // Any stamp is authoritative: a version change never invalidates
                // existing tags (gate policy). Skip only never-enriched records.
                if (annotation.searchTagVersion === undefined) continue;
                const prompt = promptByImageId.get(imageId) || '';
                if (!prompt.trim() || byPrompt.has(prompt)) continue;
                const tags = annotation.autoTags ?? [];
                const synonyms = annotation.synonymTags ?? [];
                if (tags.length === 0 && synonyms.length === 0) continue;
                byPrompt.set(prompt, { tags, synonyms });
            }
            const warmedAt = Date.now();
            const rows: PromptEnrichmentRecord[] = [...byPrompt].map(([prompt, enrichment]) => ({
                modelId: tagModelId,
                enrichmentVersion: SEARCH_ENRICHMENT_VERSION,
                prompt,
                concepts: enrichment.tags.slice(0, MAX_TAGS_PER_IMAGE),
                synonyms: enrichment.synonyms,
                source: 'llm' as const,
                createdAt: warmedAt,
                updatedAt: warmedAt,
            }));
            for (let i = 0; i < rows.length; i += 500) {
                await savePromptEnrichments(rows.slice(i, i + 500));
            }

            // ── 2. Vectors from the existing per-image stores ──────────
            const coordinator = await getSemanticCoordinator();
            const promoted = await coordinator.warmEmbeddingCache();

            await markPromptCacheWarmupComplete({
                enrichmentCount: rows.length,
                textPromoted: promoted.textPromoted,
                promptPromoted: promoted.promptPromoted,
            });
            __promptCacheWarmupCompletedThisSession = true;
            console.log(
                `[PromptCache] One-time warm-up: ${rows.length} prompts, `
                + `${promoted.textPromoted} search vectors, ${promoted.promptPromoted} prompt vectors`,
            );
        } catch (error) {
            // Do not mark complete — the next pipeline round retries.
            console.warn('[PromptCache] One-time warm-up failed (will retry):', error);
        } finally {
            __promptCacheWarmupInFlight = null;
        }
    })();

    return __promptCacheWarmupInFlight;
}

/**
 * RAW semantic Δ-index run — the implementation behind the queue-wrapped
 * `semanticIndexImages` action. Call this directly from inside queued jobs
 * (the pipeline round): awaiting the wrapped action there would deadlock
 * (FIFO — the semantic job can't start until the outer job finishes).
 *
 * Idempotency: the isSemanticIndexed stamp gate filters the payload BEFORE
 * any coordinator round-trip — images embedded by an earlier run are never
 * re-sent, so a fully-indexed library sends nothing at all and the coordina-
 * tor never loads its embed model. Images whose index text changed have had
 * their stamp cleared by the writer, so the next run re-embeds exactly them.
 *
 * The payload is embedded in chunks (SEMANTIC_INDEX_CHUNK_SIZE) and each
 * chunk's stamps are persisted as soon as its indexImages resolves — the
 * write for chunk N overlaps the engine embedding chunk N+1, and a crash or
 * app close mid-run leaves completed chunks stamped so the next run embeds
 * only the remainder. Chunk stamping is safe because indexImages resolves
 * only after the chunk's vectors are persisted (Δ-skip ≡ embedded), so the
 * stamp cannot outrun the vector write. options.chunkSize is an internal
 * knob (tests force small chunks).
 */
export async function runSemanticIndexNow(options?: { force?: boolean; chunkSize?: number }): Promise<void> {
    // Semantic INDEXING is unconditional whenever AI model features are
    // available — it feeds semantic search, vector stacking AND Lenses. The
    // search-bar sparkles only toggles whether results are RANKED
    // semantically; it must not stop the index (and therefore Lens matching)
    // from running.
    if (!isAiModelFeaturesEnabled()) {
        console.log('[SemanticIndex] AI model features disabled — skipping');
        return;
    }

    if (!useImageStore.getState().isAnnotationsLoaded) {
        console.log('[SemanticIndex] Annotations not yet loaded — deferring');
        return;
    }

    // force = wipe the persisted vectors first, then re-embed EVERYTHING
    // (Settings → embedding model switch, Reprocess). The flag arrives via
    // options (queue-wrapped action) or the queued-while-running latch.
    const force = !!options?.force || __semanticIndexQueuedForce;
    if (force) __semanticIndexQueuedForce = false;

    const chunkSize = Math.max(1, options?.chunkSize ?? SEMANTIC_INDEX_CHUNK_SIZE);

    // This run owns the coordinator's progress channel until the finally
    // below — every report outside this window is some other operation's.
    __semanticIndexRunActive = true;

    try {
        const coordinator = await getSemanticCoordinator();
        if (force) {
            await coordinator.clearIndex();
        }
        // Split each image's index text into its weighted segments — the
        // module weights auto-tags (0.9) separately from manual + metadata
        // tags (0.8), so the merged IndexedImage.tags can't be passed whole.
        // Images never annotated fall back to their stored tags.
        const { images, annotations } = useImageStore.getState();
        const payload = images
            .filter(img => force || needsSemanticIndexing(annotations.get(img.id)))
            .map(img => {
                const ann = annotations.get(img.id);
                return {
                    id: img.id,
                    prompt: img.prompt,
                    tags: ann ? [...(ann.tags ?? []), ...(ann.metadataTags ?? [])] : (img.tags ?? []),
                    autoTags: ann?.autoTags ?? img.autoTags ?? [],
                    synonyms: img.synonymTags ?? [],
                };
            });
        // Lens concept vectors live in the same space as the index. A model
        // switch (or a concept embedded before the feature was ready) leaves
        // them stale; re-embed before matching any chunks. This also repairs
        // a Lens left pending by an interrupted concept/strength edit, so it
        // runs even when no image needs embedding. No Lenses → the module is
        // never imported (cheap presence-marker check).
        try {
            await ensureLensesReadyForIndexRun(force);
        } catch (error) {
            // Fail-soft: indexing continues; the Lenses view can recompute.
            console.warn('[SemanticIndex] Lens concept preparation failed:', error);
        }
        if (payload.length === 0) {
            // Every image is already stamped — skip the coordinator entirely
            // (Δ-only would also skip them, but only after a module round-trip).
            console.log('[SemanticIndex] All images already indexed — nothing to embed');
            return;
        }
        // Δ-only: the coordinator computes the delta BEFORE loading the
        // embed model, so the remaining images cost zero model load when
        // their text is unchanged (e.g. stamp-cleared by a no-op writer).
        for (let offset = 0; offset < payload.length; offset += chunkSize) {
            const chunk = payload.slice(offset, offset + chunkSize);
            __semanticChunkRun = { offset, chunkLength: chunk.length, total: payload.length };

            const result = await coordinator.indexImages(chunk);
            const status = coordinator.getStatus(); // authoritative persisted count
            useImageStore.setState({ semanticIndexedCount: status.indexed, semanticLastError: null });
            console.log(
                `[SemanticIndex] Chunk ${offset / chunkSize + 1}/${Math.ceil(payload.length / chunkSize)}: ` +
                `indexed ${result.indexed}, skipped ${result.skipped} (total ${status.indexed})`,
            );

            // Stamp + persist exactly this chunk: every image sent in it is
            // now embedded (or Δ-skipped as textHash-identical — equivalent
            // for idempotency), so the NEXT run's payload filter excludes it
            // before any round-trip. Spread-first so the rebuilt record
            // keeps every other annotation field (see toggleFavorite).
            // Annotation-less images are skipped — the coordinator's Δ
            // handles them and we must not invent annotation records here.
            const stampedAt = Date.now();
            const stamped: ImageAnnotations[] = [];
            const { annotations: anns } = useImageStore.getState();
            for (const img of chunk) {
                const ann = anns.get(img.id);
                if (!ann) continue;
                stamped.push({ ...ann, imageId: img.id, isSemanticIndexed: true, updatedAt: stampedAt });
            }
            if (stamped.length > 0) {
                try {
                    await bulkSaveAnnotations(stamped);
                } catch (error) {
                    console.error('Failed to persist semantic index stamps:', error);
                }
                useImageStore.setState(state => {
                    const newAnnotations = new Map(state.annotations);
                    for (const a of stamped) newAnnotations.set(a.imageId, a);
                    return { ...state, annotations: newAnnotations };
                });
            }

            // Lens matching is part of the semantic index pipeline: every
            // image that just got (or refreshed) a vector is re-evaluated
            // against all Lenses. Vectors are persisted by indexImages before
            // it resolves, so this also covers cache-served chunks without
            // starting the embedding model. Fail-soft — indexing wins.
            try {
                await matchLensesForIndexedChunk(chunk.map((img) => img.id));
            } catch (error) {
                console.warn('[SemanticIndex] Lens matching failed for this chunk:', error);
            }
        }
    } catch (error) {
        if (error instanceof Error && error.message === SEMANTIC_INDEX_CANCELLED) {
            // User cancel — a normal outcome, not an error.
            console.log('[SemanticIndex] Indexing cancelled by user');
        } else {
            // A missing module lands here — report but don't fail the
            // pipeline. Completed chunks are already stamped, so the next
            // run picks up exactly the remainder (crash resume).
            console.error('[SemanticIndex] Indexing failed:', error);
            useImageStore.setState({ semanticLastError: error instanceof Error ? error.message : String(error) });
        }
    } finally {
        // Always close the progress bar — success, failure, or cancel.
        // Without this the bar sticks at the last progress event
        // (e.g. "100/100 — Finish loading on WebGPU") forever. Close the
        // channel FIRST so a late report cannot reopen the pill after it.
        __semanticIndexRunActive = false;
        __semanticChunkRun = null;
        useImageStore.getState().setSemanticIndexProgress(null);
    }
}

/**
 * RAW pipeline round — the implementation behind the queue-wrapped
 * `processPostIndexingPipeline` action. One strictly sequential round:
 *
 *   Phase 1/2 — stacking (exact prompt hashing → stackGroupId), then
 *               reconcilePromptHashes (BOTH branches — prompt edits on
 *               re-scan re-open stacking/similarity/indexing)
 *
 *   Phase 2 — LEXICAL similarity grouping (BOTH branches). Pure string work
 *               — no model load, no embedding — so it runs as early as
 *               possible: freshly indexed images join (or mint) their stacks
 *               immediately instead of waiting behind the model phases
 *               below, which is what makes the library, the Stacks tab and
 *               an open drill-down agree the moment images arrive.
 *               Safe to run BEFORE auto-tag/semantic: both writers preserve
 *               the group fields (spread-first records), and tags never
 *               change the prompt.
 *
 *   VECTOR branch (isSemanticSearchEnabled()) continues:
 *     Phase 3 — auto-tagging (AI enrichment, LIBRARY scope)
 *     Phase 4 — semantic search indexing (isSemanticIndexed gate +
 *               textHash/promptHash Δ → semanticVectors + promptVectors)
 *     Phase 5 — VECTOR similarity clustering on top of the phase-2 lexical
 *               partition. Must run AFTER semantic: new images' prompt
 *               vectors only exist once the pass embeds them. Lexical stays
 *               the floor — vector may only ADD merges. It consumes the
 *               candidate set the lexical pass returned.
 *
 *   LEXICAL branch (semantic disabled):
 *     Phase 3 — auto-tagging
 *     Phase 4 — semantic search indexing
 *     (no vector pass — it needs prompt vectors)
 *
 * Auto-tag sits before semantic so enrichment results feed the index — and
 * so it always completes before the semantic index consumes tag changes.
 * Only images that actually need each phase (e.g. un-stacked images, changed
 * text, un-stamped semantic payloads) do work — an idle round is cheap.
 *
 * Called from INSIDE queued jobs (reprocess, watcher events, reconnect):
 * awaiting the queue-wrapped `processPostIndexingPipeline` action here
 * would deadlock (FIFO — the pipeline job can't start until the outer job
 * finishes), so the raw function is what queued jobs await. `pipelinePhase`
 * drives the Footer's "Phase N/M" label one phase at a time (M differs per
 * branch — see the label maps in Footer.tsx).
 */
export async function runPipelineRound(): Promise<void> {
    const store = useImageStore.getState();

    if (!store.isAnnotationsLoaded) {
        console.log('[Pipeline] Annotations not yet loaded — deferring (will retry on next trigger)');
        return;
    }

    // One-time upgrade backfill: seed the prompt cache from the existing
    // library BEFORE the AI phases run (no-op once the marker is set). This
    // is what lets thousands of already-tagged/embedded images contribute
    // their results instead of waiting for the next AI trigger.
    await warmPromptCacheFromLibrary();

    // Phase B results reach the store through debounced queues (batch adds and
    // enrichment merges: 3 s, 15 s on very large libraries). A round fired by
    // `phaseB.then()` therefore used to read the store while it still held
    // Phase A catalog stubs — prompt-less images that every stacking pass then
    // mistook for manual unmerges, which is how freshly indexed stacks were
    // permanently unstacked. Pull both queues in first so the passes below
    // judge the freshest state.
    store.flushPendingImages();
    store.flushPendingMerges();

    try {
        // Phase 1: Exact-prompt hash stacking (syncNewImagesToStacks)
        // Only processes images where isStackAnalyzed is false.
        console.log('[Pipeline] Phase 1: Prompt stacking (exact-match hashing)...');
        store.setPipelinePhase('stacking');
        await store.syncNewImagesToStacks();

        // Both branches: reconcile prompt hashes — a prompt edit on re-scan
        // re-opens stacking/similarity/indexing for exactly those images.
        await store.reconcilePromptHashes();

        // Phase 2 — LEXICAL similarity clustering, in BOTH branches and as
        // early as it can go. It is pure string work (no model load, no
        // embedding), so new images join — or mint — their stacks right after
        // being indexed instead of queueing behind the model phases below.
        // Running it before auto-tag/semantic is safe: neither writer touches
        // the group fields (their annotation records spread-first), and tags
        // never change the prompt. The VECTOR branch consumes the candidate
        // set it returns for its add-only merge pass.
        console.log('[Pipeline] Phase 2: Similarity grouping (lexical clustering)...');
        store.setPipelinePhase('similarity');
        const lexical = await store.computeSimilarityGroups();

        if (isSemanticSearchEnabled()) {
            // VECTOR branch — the vector pass is LAST: prompt vectors for new
            // images only exist once the semantic pass has embedded them.
            console.log('[Pipeline] Phase 3/5: Auto-tagging (library scope)...');
            store.setPipelinePhase('autoTag');
            await store.startAutoTagging('', false, { scope: 'library' });

            console.log('[Pipeline] Phase 4/5: Semantic search indexing...');
            store.setPipelinePhase('semantic');
            await runSemanticIndexNow();

            // Vector only ADDS merges on top of the phase-2 lexical partition
            // — it never removes a lexical match (the pre-vector behaviour is
            // the floor, not an alternative). Order is not swappable: the
            // vector pass consumes the lexical pass's candidate set, and every
            // group it might merge INTO must already exist.
            console.log('[Pipeline] Phase 5/5: Similarity grouping (vector)...');
            store.setPipelinePhase('vectorSimilarity');
            await store.computeVectorSimilarityGroups(lexical?.processedStackGroupIds);
        } else {
            // LEXICAL branch — no vector pass (it needs prompt vectors).
            console.log('[Pipeline] Phase 3/4: Auto-tagging (library scope)...');
            store.setPipelinePhase('autoTag');
            await store.startAutoTagging('', false, { scope: 'library' });

            console.log('[Pipeline] Phase 4/4: Semantic search indexing...');
            store.setPipelinePhase('semantic');
            await runSemanticIndexNow();
        }

        console.log('[Pipeline] All phases complete.');
    } catch (error) {
        console.error('[Pipeline] Post-indexing pipeline failed:', error);
    } finally {
        useImageStore.getState().setPipelinePhase(null);
    }
}

/**
 * Pure §8.2 merge: overlay ranked semantic hits on the synchronous text
 * results. `curationVisible` is the filterAndSort scope after the curation
 * filters (directory visibility, folder selection + exclusions, favorites,
 * safe mode, tags) — the filters semantic results must respect. Semantic
 * hits are NOT keyword-filtered (that is the point of semantic search).
 *
 *   off / no hits → textResults unchanged
 *   semantic      → union: all hits ∩ curation-visible (score order) FIRST,
 *                   then the keyword-only textResults appended below
 *                   (deduped by id) — a keyword match is never hidden by a
 *                   semantic miss.
 */
export function applySemanticMerge(
    textResults: IndexedImage[],
    hits: ISemanticSearchHit[] | null,
    curationVisible: IndexedImage[],
    mode: 'semantic' | 'off',
): IndexedImage[] {
    if (mode === 'off' || !hits || hits.length === 0) return textResults;

    const imagesById = new Map(curationVisible.map((img) => [img.id, img] as const));

    // Hits arrive ranked from the coordinator, but re-sort defensively so the
    // final ordering never depends on worker message order.
    const orderedHits = [...hits].sort((a, b) => b.score - a.score);

    const merged: IndexedImage[] = [];
    const seen = new Set<string>();
    for (const hit of orderedHits) {
        if (seen.has(hit.imageId)) continue; // defensive dedupe
        seen.add(hit.imageId);
        const image = imagesById.get(hit.imageId);
        if (!image) continue; // hit outside the curation-visible scope → drop
        merged.push(image);
    }

    // Union: keyword-only results — curation+keyword filtered and already
    // sorted — append below the hits. textResults ⊆ curationVisible (sorted
    // derives from the curation-filtered `results`), so every image here is
    // in scope; only the id dedupe matters.
    for (const image of textResults) {
        if (seen.has(image.id)) continue;
        seen.add(image.id);
        merged.push(image);
    }

    return merged; // semantic mode — hits ∩ curation-visible (score order) ∪ keyword-only
}

// ── Undo stack (session-only) ───────────────────────────────────────────
// The last actions the user can take back with Ctrl+Z / File → Undo. Entries
// are a discriminated union so one LIFO stack preserves "last action":
//
//   'annotations' — pre-merge / pre-unmerge snapshots for stack operations
//                   (premium; restoring them still requires the AI gate).
//   'delete'      — files moved to the OS trash, with the annotation record
//                   captured before removal so favorites/tags/stack membership
//                   return when the files are restored and re-indexed.
interface AnnotationUndoEntry {
  kind: 'annotations';
  description: string;
  previousAnnotations: Array<{
    imageId: string;
    stackGroupId?: string;
    similarityGroupId?: string;
    isSimilarityAnalyzed?: boolean;
  }>;
}

interface DeleteUndoRecord {
  id: string;
  name: string;
  directoryId: string;
  lastModified?: number;
  /** Annotation snapshot taken before `removeImage(s)` cleared it. */
  annotation?: ImageAnnotations;
}

interface DeleteUndoEntry {
  kind: 'delete';
  description: string;
  records: DeleteUndoRecord[];
}

type UndoEntry = AnnotationUndoEntry | DeleteUndoEntry;
const __undoStack: UndoEntry[] = [];
const MAX_UNDO_STACK = 20;

export interface UndoResult {
  /** Something was actually undone (annotations restored or files undeleted). */
  performed: boolean;
  kind?: 'annotations' | 'delete';
  /**
   * Directory ids whose files were restored on disk and must be rescanned so
   * the library picks them up again (the caller owns the loader).
   */
  restoredDirectoryIds?: string[];
  restoredCount?: number;
  failedCount?: number;
}

/**
 * Restore the last detected WebGPU adapter (Settings → AI Intelligence).
 * Detection fires only when a model first loads into a worker, so the value
 * is persisted on detection and restored here — Settings shows the GPU
 * without waiting for another load. Corrupt/absent data → null (same as
 * never detected).
 */
export function loadDetectedGpuInfo(): DetectedGpuInfo | null {
    if (typeof window === 'undefined') return null;
    try {
        const raw = localStorage.getItem(DETECTED_GPU_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Record<string, unknown> | null;
        if (parsed && typeof parsed.vendor === 'string' && typeof parsed.device === 'string') {
            return parsed as unknown as DetectedGpuInfo;
        }
        return null;
    } catch {
        return null;
    }
}

/** Restore the last main-process GPU list (Settings dropdown options).
 *  Corrupt/absent data → [] (the async re-fetch repopulates it). */
export function loadDetectedGpuDevices(): GpuDeviceReport[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = localStorage.getItem(DETECTED_GPUS_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return [];
        const devices = parsed.filter(
            (d): d is GpuDeviceReport =>
                typeof d === 'object' &&
                d !== null &&
                typeof (d as Record<string, unknown>).vendor === 'string' &&
                typeof (d as Record<string, unknown>).device === 'string',
        );
        return devices.map((d) => ({
            vendor: d.vendor,
            device: d.device,
            description: typeof d.description === 'string' ? d.description : undefined,
            vendorId: typeof d.vendorId === 'number' ? d.vendorId : undefined,
            active: d.active === true,
        }));
    } catch {
        return [];
    }
}

const loadRecentTags = (): string[] => {
    if (typeof window === 'undefined') {
        return [];
    }

    try {
        const raw = localStorage.getItem(RECENT_TAGS_STORAGE_KEY);
        if (!raw) {
            return [];
        }
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            return [];
        }
        return parsed
            .map(tag => (typeof tag === 'string' ? tag.trim().toLowerCase() : ''))
            .filter(Boolean)
            .slice(0, MAX_RECENT_TAGS);
    } catch (error) {
        console.warn('Failed to load recent tags:', error);
        return [];
    }
};

const persistRecentTags = (tags: string[]) => {
    if (typeof window === 'undefined') {
        return;
    }

    try {
        localStorage.setItem(RECENT_TAGS_STORAGE_KEY, JSON.stringify(tags));
    } catch (error) {
        console.warn('Failed to persist recent tags:', error);
    }
};

const updateRecentTags = (currentTags: string[], tag: string): string[] => {
    const normalizedTag = tag.trim().toLowerCase();
    if (!normalizedTag) {
        return currentTags;
    }

    const next = [normalizedTag, ...currentTags.filter(existing => existing !== normalizedTag)];
    return next.slice(0, MAX_RECENT_TAGS);
};


const detectSeparator = (path: string) => (path.includes('\\') && !path.includes('/')) ? '\\' : '/';

const joinPath = (base: string, relative: string) => {
    if (!relative) {
        return normalizePath(base);
    }
    const separator = detectSeparator(base);
    const normalizedBase = normalizePath(base);
    const normalizedRelative = relative
        .split(/[/\\]/)
        .filter(segment => segment.length > 0)
        .join(separator);
    if (!normalizedBase) {
        return normalizedRelative;
    }
    return `${normalizedBase}${separator}${normalizedRelative}`;
};

interface ImageState {
  // Core Data
  images: IndexedImage[];
  filteredImages: IndexedImage[];
  selectionTotalImages: number;
  selectionDirectoryCount: number;
  directories: Directory[];
  selectedFolders: Set<string>;
  excludedFolders: Set<string>;
  isFolderSelectionLoaded: boolean;
  includeSubfolders: boolean;
  folderPreferences: Map<string, FolderPreference>;

  // UI State
  isLoading: boolean;
  progress: { current: number; total: number; message?: string } | null;
  enrichmentProgress: { processed: number; total: number; message?: string } | null;
  indexingState: 'idle' | 'indexing' | 'paused' | 'completed';
  error: string | null;
  success: string | null;
  selectedImage: IndexedImage | null;
  selectedImages: Set<string>;
  /**
   * Anchor for Shift+click ranges: the most recently *picked* image.
   * `selectedImage` is the wrong anchor — Ctrl+click, the checkbox, drag-box
   * and Shift itself never write it, so it goes stale the moment a selection
   * is built any other way.
   */
  selectionAnchorId: string | null;
  focusedImageIndex: number | null;
  isStackingEnabled: boolean;
  undoAvailable: boolean;
  scanSubfolders: boolean;
  libraryStackContext: LibraryStackContext | null;  // For Back to Stacks navigation (ID-based, preserves search bar)
  isFullscreenMode: boolean;
  activeView: LibraryView;
  /**
   * The Lens detail currently open in the Lenses tab (null = overview or
   * another tab). Ephemeral, never persisted. The top bar uses it to show the
   * Relevance sort only while a Lens's photos are on screen.
   */
  openLensId: string | null;



  // Filter & Sort State
  searchQuery: string;
  /**
   * Ids of the images in `filteredImages` that the active search found only
   * through hidden AI vocabulary (`synonymTags` — synonyms and subject
   * categories) — not through the catalog or prompt text. Rebuilt on every
   * filter pass, so it empties the moment the query is cleared. Drives the
   * "AI tag" badge in the grid and list.
   */
  aiTagHitIds: Set<string>;
  availableModels: string[];
  availableLoras: string[];
  availableSchedulers: string[];
  availableDimensions: string[];
  availableAspectRatios: string[];
  /**
   * Distinct base models among the visible images (`SD 1.5`, `SDXL 1.0`,
   * `Krea 2`, `ZImageTurbo`, …), derived from the offline checkpoint table.
   * Empty until the table loads — see `baseModelTableVersion`.
   */
  availableBaseModels: string[];
  selectedModels: string[];
  selectedLoras: string[];
  selectedSchedulers: string[];
  /**
   * Base-model facet selection. Like `selectedModels`, the empty string is a
   * live sentinel meaning "images whose base model is not known".
   */
  selectedBaseModels: string[];
  /** Progress of the last/current base-model resolution run, for the toolbar chip. */
  baseModelResolveStatus: BaseModelResolveStatus;
  /**
   * Bumped every time the offline checkpoint table gains or loses entries.
   *
   * The table itself lives in `services/baseModelTable` rather than in this
   * store: it is keyed by checkpoint, not by image, so it is a few dozen
   * entries and every image reads through a lookup. What this counter exists
   * for is *reactivity* — the resolved base model arrives after the images do,
   * so rows, facets and the sort all have to be recomputed when it lands. It
   * is the dependency to key those memos on.
   */
  baseModelTableVersion: number;
  sortOrder: SortOrder;
  randomSeed: number;
  advancedFilters: any;
  /**
   * The list view's column sort, session-only and owned by ImageTable while
   * it is mounted (the table clears it on unmount). While set,
   * `filterAndSort` re-sorts `filteredImages` with it, so the viewer window
   * and the in-app modal navigate in the order the rows are drawn in.
   * null/null means "no column sort — use `sortOrder`". Never persisted.
   */
  tableSortField: TableSortField | null;
  tableSortDirection: TableSortDirection;

  // Annotations State
  annotations: Map<string, ImageAnnotations>;
  availableTags: TagInfo[];
  recentTags: string[];
  selectedTags: string[];
  showFavoritesOnly: boolean;
  selectionFavoriteCount: number;
  isAnnotationsLoaded: boolean;
  activeWatchers: Set<string>; // IDs das pastas sendo monitoradas
  refreshingDirectories: Set<string>;

  // Smart Clustering State (Phase 2)
  // Clustering state retained for backward compatibility (no longer used)
  clusters: any[];
  clusteringProgress: { current: number; total: number; message: string } | null;
  clusteringWorker: Worker | null;
  isClustering: boolean;
  clusterNavigationContext: IndexedImage[] | null;

  // Similarity Grouping State
  similarityGroupProgress: { current: number; total: number; message: string } | null;

  // Pipeline State
  pipelinePhase: 'idle' | 'stacking' | 'similarity' | 'autoTag' | 'semantic' | 'vectorSimilarity' | null;

  // Auto-Tagging State (Phase 3)

  /**
   * Auto-tag progress. `loadingModel` marks the GPU model-load phase, whose
   * report is on the percent scale (`total: 100`, `current` = percent) — the
   * footer renders that as a load bar instead of an image counter. A report
   * with `total: 0` is the worker's "no active job" sentinel (cancel) and
   * clears this state rather than storing it.
   */
  autoTaggingProgress: {
    current: number;
    total: number;
    message: string;
    loadingModel?: boolean;
  } | null;
  autoTaggingWorker: Worker | null;
  isAutoTagging: boolean;
  /** Which tag model id the resident auto-tag worker was loaded with
   *  (resolved — '' is stored as the default id). Drives worker reuse:
   *  runs with the same model keep the worker; a different id spawns a
   *  fresh one. Cleared when the worker is terminated (eject, cancel,
   *  error). */
  autoTagWorkerModelId: string | null;

  // Semantic Search State (Phase 5)
  semanticMode: 'semantic' | 'off';
  semanticHits: ISemanticSearchHit[] | null;
  semanticSearchStatus: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';
  semanticIndexProgress: SemanticIndexProgress | null;
  semanticIndexedCount: number;
  semanticLastError: string | null;
  /** Detected WebGPU adapter (vendor/device) reported by the AI worker. */
  detectedGpuInfo: DetectedGpuInfo | null;
  /** Every GPU Chromium detected (main-process report) — the readout lists
   *  all of them with the active one marked. */
  detectedGpuDevices: GpuDeviceReport[];
  /** Which AI model records are resident in GPU memory — footer chips + eject.
   *  Union of the semantic coordinator worker and the per-run auto-tag
   *  worker; each worker reports its own residency (models-status). */
  aiModelsLoaded: AiModelsStatus;

  // Actions
  addDirectory: (directory: Directory) => void;
  updateDirectoryStatus: (directoryId: string, isConnected: boolean) => void;
  removeDirectory: (directoryId: string) => void;
  markReprocessPending: (directoryId: string, pending: boolean) => void;
  reorderDirectories: (orderedIds: string[]) => void;
  toggleDirectoryVisibility: (directoryId: string) => void;
  toggleAutoWatch: (directoryId: string) => void;
  initializeFolderSelection: () => Promise<void>;
  toggleFolderSelection: (path: string, ctrlKey: boolean) => void;
  clearFolderSelection: () => void;
  // Excluded Folders Actions
  addExcludedFolder: (path: string) => void;
  removeExcludedFolder: (path: string) => void;
  isFolderSelected: (path: string) => boolean;
  setFolderEmoji: (path: string, emoji: string | undefined) => Promise<void>;
  setFolderScanSubfolders: (path: string, scanSubfolders: boolean) => Promise<void>;
  toggleIncludeSubfolders: () => void;
  setLoading: (loading: boolean) => void;
  setProgress: (progress: { current: number; total: number } | null) => void;
  setEnrichmentProgress: (progress: { processed: number; total: number; message?: string } | null) => void;
  setIndexingState: (indexingState: 'idle' | 'indexing' | 'paused' | 'completed') => void;
  setError: (error: string | null) => void;
  setSuccess: (success: string | null) => void;
  setImages: (images: IndexedImage[]) => void;
  addImages: (newImages: IndexedImage[]) => void;
  replaceDirectoryImages: (directoryId: string, newImages: IndexedImage[]) => void;
  mergeImages: (updatedImages: IndexedImage[]) => void;
  removeImage: (imageId: string) => void;
  removeImages: (imageIds: string[]) => void;
  removeImagesByPaths: (paths: string[]) => void;
  /**
   * Remember a batch of image deletions for Ctrl+Z. Call while the images and
   * their annotations are still in the store (before `removeImage(s)` drops
   * both); the files have already been moved to the OS trash and Undo asks the
   * main process to put them back.
   */
  recordDeletedImagesForUndo: (
    images: ReadonlyArray<
      Pick<IndexedImage, 'id' | 'name' | 'directoryId' | 'lastModified'>
    >,
    options?: {
      /**
       * Annotation map snapshot taken BEFORE the delete started. Pass this for
       * a batch whose file operations allow the watcher's debounced deletion
       * pass to clear annotations mid-loop.
       */
      annotations?: ReadonlyMap<string, ImageAnnotations>;
    },
  ) => void;
  updateImage: (imageId: string, newName: string) => void;
  /**
   * Preserve an image's derived data across an in-app move/rename.
   *
   * Image identity is path-derived, so a move changes the id every derived
   * record hangs off. This re-keys annotations, vectors, thumbnail
   * bookkeeping and the main-process files (thumbnail + JSON metadata cache)
   * from each move's old id to its new one BEFORE the watcher/rescan delete
   * paths fire — they then find nothing to destroy, and the pipeline gates
   * (`searchTagVersion`, `isSemanticIndexed`) make every phase skip the file.
   * Real deletions keep their clearing behavior (see
   * clearAnnotationsForRemovedImages).
   */
  relocateImages: (
    moves: ImageRelocationMove[],
    options?: { folderCaches?: FolderCacheRelocation[] },
  ) => Promise<void>;
  /**
   * Persist the mapping side of a folder rename (root path/id/name, folder
   * preferences, selections/exclusions, watcher/reprocess storage). Image
   * identities and derived data are re-keyed separately by `relocateImages`.
   */
  applyFolderRenameState: (
    oldFolderPath: string,
    newFolderPath: string,
  ) => Promise<void>;
  updateImageDimensions: (imageId: string, dimensions: string) => void;
  clearImages: (directoryId?: string) => void;
  setImageThumbnail: (
    imageId: string,
    data: {
      thumbnailUrl?: string | null;
      thumbnailHandle?: FileSystemFileHandle | null;
      status: ThumbnailStatus;
      error?: string | null;
    }
  ) => void;
  clearAllThumbnails: () => void;

  // Filter & Sort Actions
  setSearchQuery: (query: string) => void;
  setFilterOptions: (options: { models: string[]; loras: string[]; schedulers: string[]; dimensions: string[] }) => void;
  setSelectedFilters: (filters: { models?: string[]; baseModels?: string[]; loras?: string[]; schedulers?: string[] }) => void;
  /**
   * Resolves the base model of every distinct checkpoint in the library.
   *
   * Per checkpoint, not per image, and against the offline table first: a
   * library of tens of thousands of images collapses to a few dozen lookups,
   * and a second call after the table is warm issues no requests at all.
   */
  resolveBaseModelsNow: (options?: { allowNetwork?: boolean }) => Promise<void>;
  /** Drops the looked-up entries, keeping any checkpoint mappings the user wrote by hand. */
  clearBaseModelTable: () => Promise<void>;
  /**
   * Maps one checkpoint to a base model by hand, or clears that mapping when
   * `baseModel` is empty.
   *
   * This is the escape hatch for the checkpoints Civitai and HuggingFace cannot
   * answer — most often because the model was deleted from disk long ago, which
   * is exactly when the base model is still worth knowing. Nothing is requested
   * from the network, and the answer applies to every image using that
   * checkpoint at once: the service notifies its subscribers, and this store's
   * subscription re-filters and rebuilds the sidebar facet.
   */
  setBaseModelMapping: (
    key: string,
    baseModel: string | null,
    checkpointName?: string | null,
  ) => Promise<void>;
  setSortOrder: (order: SortOrder) => void;
  /**
   * The list view's column sort. Called by ImageTable on a column click
   * (asc → desc → clear) and with `(null, null)` when the table unmounts,
   * which hands the library back to the header's `sortOrder`.
   */
  setTableSort: (field: TableSortField | null, direction: TableSortDirection) => void;
  reshuffle: () => void;
  setAdvancedFilters: (filters: any) => void;
  filterAndSortImages: () => void;

  // Selection Actions
  setSelectedImage: (image: IndexedImage | null) => void;
  toggleImageSelection: (imageId: string) => void;
  /** Replace the selection with a single image and re-anchor Shift ranges to it. */
  selectSingleImage: (imageId: string) => void;
  /**
   * Shift+click: union the run between the anchor and this image into the
   * selection, measured in the order the cards are displayed.
   *
   * `displayOrder` is the id of every card the grid is currently showing, in
   * layout order. It is required for correctness whenever the displayed list is
   * not `filteredImages` one-to-one — with stacking on, a stack collapses its
   * members
   * into a single card and the stacking hook re-sorts the items, so a run
   * measured over `filteredImages` would cover images the user cannot see and
   * miss cards they can. Callers that render a plain list may omit it; the
   * action then falls back to `filteredImages`.
   */
  selectImageRange: (imageId: string, displayOrder?: string[]) => void;
  selectAllImages: () => void;
  /**
   * Replace the selection with exactly these image ids.
   *
   * The stack-level "Select All in Stack" actions use this instead of
   * `selectAllImages`: outside the library drill-down, `filteredImages` spans
   * the whole library (the Stacks tab) or holds no images at all (the popped-
   * out stack window), so "select everything filtered" is not the stack.
   */
  selectImagesByIds: (imageIds: Iterable<string>) => void;
  /**
   * Add these image ids to the selection, keeping everything already selected
   * — the stack card's Ctrl+click. The clicked card becomes the Shift+click
   * anchor, exactly as a single Ctrl+click would.
   */
  addImagesToSelection: (imageIds: readonly string[], anchorId?: string) => void;
  /**
   * Remove these ids from the selection, leaving the rest untouched.
   *
   * Used when images are deleted through another window (a popped-out stack):
   * they leave this store too, and a selection holding their dead ids would
   * keep the footer's count and bulk actions pointed at nothing.
   */
  deselectImages: (imageIds: readonly string[]) => void;
  clearImageSelection: () => void;
  deleteSelectedImages: () => Promise<void>; // This will require file operations logic
  setScanSubfolders: (scan: boolean) => void;
  setFocusedImageIndex: (index: number | null) => void;
  setLibraryStackContext: (context: LibraryStackContext | null) => void;
  syncNewImagesToStacks: () => Promise<void>;
  /**
   * Re-derive stackGroupId from each image's current prompt (both pipeline
   * branches, right after stacking). Fixes the pre-existing gap where prompt
   * edits on re-scan never re-opened stacking/similarity/indexing.
   */
  reconcilePromptHashes: () => Promise<void>;
  handleStackImageDeletion: (deletedImageIds: string[]) => void;
  mergeSelectedToStack: () => Promise<void>;
  unmergeSelectedFromStack: () => Promise<void>;
  /**
   * Remove SPECIFIC images from whatever stack they belong to by clearing
   * their stack/similarity group ids.
   *
   * The selection-based action above resolves its ids from the library
   * drill-down's context, which a popped-out stack window does not have — it
   * holds a snapshot and forwards the ids the user removed. Resolves to true
   * when the annotations were changed and persisted, so a caller that owns its
   * own selection only clears it on a real change.
   */
  unmergeImagesFromStack: (imageIds: readonly string[]) => Promise<boolean>;
  tryUndo: () => Promise<UndoResult>;
  /**
   * LEXICAL similarity pass — the hybrid Jaccard/Levenshtein clustering.
   * Runs in BOTH pipeline branches (it is no longer the semantic-off
   * alternative). See the return-value doc on the implementation: it hands
   * back the exact-prompt groups it considered so the vector pass can build
   * its candidate set from them.
   */
  computeSimilarityGroups: () => Promise<{ processedStackGroupIds: Set<string> } | undefined>;
  /**
   * VECTOR similarity (prompt-embedding clustering) — ADDS merges on top of
   * the lexical pass, which must have run first this round. Never removes a
   * lexical match: it only ever writes to a group the lexical pass just
   * offered AND that is still standalone, so a write can pull a group into a
   * cluster but never out of one. Falls back to lexical on coordinator
   * failure so stacks still form without AI.
   *
   * @param candidateStackGroupIds Exact-prompt groups the lexical pass
   *   considered this round (its `processedStackGroupIds`). Omitted → every
   *   never-analyzed group is a candidate (direct-call behaviour).
   */
  computeVectorSimilarityGroups: (candidateStackGroupIds?: ReadonlySet<string>) => Promise<void>;
  processPostIndexingPipeline: () => Promise<void>;
  setFullscreenMode: (isFullscreen: boolean) => void;

  // Clustering Actions (Phase 2)
  startClustering: (directoryPath: string, scanSubfolders: boolean, threshold: number) => Promise<void>;
  cancelClustering: () => void;
  setClusters: (clusters: any[]) => void;
  setClusteringProgress: (progress: { current: number; total: number; message: string } | null) => void;
  setSimilarityGroupProgress: (progress: { current: number; total: number; message: string } | null) => void;
  setPipelinePhase: (phase: 'idle' | 'stacking' | 'similarity' | 'autoTag' | 'semantic' | 'vectorSimilarity' | null) => void;
  setSemanticMode: (mode: 'semantic' | 'off') => void;
  runSemanticSearch: (query: string) => Promise<void>;
  clearSemanticSearch: () => void;
  semanticIndexImages: (options?: { force?: boolean; chunkSize?: number }) => Promise<void>;
  cancelSemanticIndexing: () => void;
  applySemanticEmbeddingModel: (modelId: string) => Promise<void>;
  setSemanticIndexProgress: (progress: SemanticIndexProgress | null) => void;
  /** Footer chips: the semantic coordinator worker's model residency. */
  setSemanticModelsStatus: (status: AiModelsStatus) => void;
  /** Footer chips: the per-run auto-tag worker's model residency (null = worker gone). */
  setAutoTagModelsStatus: (status: AiModelsStatus | null) => void;
  /** Footer eject: terminate the auto-tag worker (if running) and unload the
   *  semantic coordinator's engine from GPU memory. */
  unloadAiModels: () => Promise<void>;
  setDetectedGpuInfo: (info: DetectedGpuInfo | null) => void;
  setDetectedGpuDevices: (devices: GpuDeviceReport[]) => void;
  handleClusterImageDeletion: (deletedImageIds: string[]) => void;
  setClusterNavigationContext: (images: IndexedImage[] | null) => void;

  // Auto-Tagging Actions (Phase 3)
  startAutoTagging: (
    directoryPath: string,
    scanSubfolders: boolean,
    options?: { topN?: number; minScore?: number; scope?: 'view' | 'library' }
  ) => Promise<void>;
  cancelAutoTagging: () => void;
  setAutoTaggingProgress: (progress: { current: number; total: number; message: string; loadingModel?: boolean } | null) => void;
  restoreSmartLibraryCache: (directoryPath: string, scanSubfolders: boolean) => Promise<void>;



  // Annotations Actions
  loadAnnotations: () => Promise<void>;
  toggleFavorite: (imageId: string) => Promise<void>;
  bulkToggleFavorite: (imageIds: string[], isFavorite: boolean) => Promise<void>;
  addTagToImage: (imageId: string, tag: string) => Promise<void>;
  removeTagFromImage: (imageId: string, tag: string) => Promise<void>;
  bulkAddTag: (imageIds: string[], tag: string) => Promise<void>;
  bulkRemoveTag: (imageIds: string[], tag: string) => Promise<void>;
  setSelectedTags: (tags: string[]) => void;
  setShowFavoritesOnly: (show: boolean) => void;
  getImageAnnotations: (imageId: string) => ImageAnnotations | null;
  refreshAvailableTags: () => Promise<void>;
  clearAutoTags: () => Promise<void>;
  /** Reprocess Images: wipe all derived image data (caches, thumbnails,
   *  semantic vectors, auto-tags, stack/similarity groups) — keeps favorites,
   *  manual tags, folders, license and settings. The caller then re-scans and
   *  the post-indexing pipeline rebuilds everything. Throws when a scan,
   *  pipeline, or semantic run is in flight. */
  clearDerivedImageData: () => Promise<void>;
  importMetadataTags: (images: IndexedImage[]) => Promise<void>;
  flushPendingImages: () => void;
  /**
   * Apply queued Phase B enrichment results immediately.
   *
   * Enrichment reaches the store through a debounced merge queue (3 s, or
   * 15 s on very large libraries), so after Phase B completes the store can
   * still hold Phase A catalog stubs — no prompt yet. Every pipeline round
   * flushes this before reading the image list; judging a stale stub is what
   * used to permanently unstack freshly indexed images.
   */
  flushPendingMerges: () => void;
  setDirectoryRefreshing: (directoryId: string, isRefreshing: boolean) => void;

  // Navigation Actions
  handleNavigateNext: () => void;
  handleNavigatePrevious: () => void;

  // Cleanup invalid images
  cleanupInvalidImages: () => void;
  setStackingEnabled: (enabled: boolean) => void;

  // Drag and Drop State (Internal)
  //
  // `id` + `directoryId` are carried so a drop on a folder can resolve each
  // dragged file to its store image EXACTLY (relocation source resolution
  // falls back to path matching, but ids survive case/separator differences).
  draggedItems: { sourcePath: string; name: string; id?: string; directoryId?: string }[];
  setDraggedItems: (items: { sourcePath: string; name: string; id?: string; directoryId?: string }[]) => void;
  clearDraggedItems: () => void;

  // Scroll Positions
  folderScrollPositions: Record<string, number>;
  setFolderScrollPosition: (key: string, position: number) => void;
  setActiveView: (view: LibraryView) => void;
  setOpenLensId: (lensId: string | null) => void;

  // Reset Actions
  resetState: () => void;
}

// ── Ephemeral sort orders ──────────────────────────────────────────────
// Sorts that are only meaningful while a particular view/overlay is on
// screen. They are never persisted (see setSortOrder) and are restored to
// the durable settings sort when their view/overlay goes away (see
// setActiveView for the Stacks view, clearSemanticSearch for 'relevance').
// Module scope so the useSettingsStore subscription at the bottom of this
// file can apply the same guard.
const isStackSizeSort = (order: SortOrder): boolean =>
    order === 'stack-desc' || order === 'stack-asc';

// The type predicate is what lets setSortOrder narrow to DurableSortOrder
// before writing to useSettingsStore, whose setter only accepts durable
// values — that is what makes "ephemeral is never persisted" a compile-time
// guarantee rather than a convention.
const isEphemeralSort = (order: SortOrder): order is EphemeralSortOrder =>
    order === 'relevance' || isStackSizeSort(order);

// Shared empty status. Never mutated — a resolution run always assigns a fresh
// object, so the identity is only ever read.
const EMPTY_BASE_MODEL_STATUS: BaseModelResolveStatus = {
    state: 'idle',
    total: 0,
    resolved: 0,
    fetched: 0,
    error: null,
};

export const useImageStore = create<ImageState>((set, get) => {
    // --- Throttle map to prevent excessive setImageThumbnail calls ---
    const thumbnailUpdateTimestamps = new Map<string, { count: number; lastUpdate: number }>();
    const thumbnailUpdateInProgress = new Set<string>();
    const lastThumbnailState = new Map<string, {
        url: string | undefined;
        handle: FileSystemFileHandle | undefined;
        status: ThumbnailStatus;
        error: string | null | undefined;
    }>();
    let pendingImagesQueue: IndexedImage[] = [];
    let pendingFlushTimer: ReturnType<typeof setTimeout> | null = null;
    const FLUSH_INTERVAL_MS = 100;
    let pendingMergeQueue: IndexedImage[] = [];
    let pendingMergeTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingFilterRecomputeTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingDimensionUpdates = new Map<string, string>();
    let pendingDimensionTimer: ReturnType<typeof setTimeout> | null = null;
    const MERGE_FLUSH_INTERVAL_MS = 250;
    const MERGE_FLUSH_INTERVAL_INDEXING_MS = 3000;
    const MERGE_FLUSH_INTERVAL_INDEXING_LARGE_MS = 15000;
    const MERGE_FLUSH_LARGE_THRESHOLD = 8000;
    const FILTER_RECOMPUTE_INDEXING_MS = 5000;

    const clearPendingQueue = () => {
        pendingImagesQueue = [];
        if (pendingFlushTimer) {
            clearTimeout(pendingFlushTimer);
            pendingFlushTimer = null;
        }
        pendingMergeQueue = [];
        if (pendingMergeTimer) {
            clearTimeout(pendingMergeTimer);
            pendingMergeTimer = null;
        }
        if (pendingFilterRecomputeTimer) {
            clearTimeout(pendingFilterRecomputeTimer);
            pendingFilterRecomputeTimer = null;
        }
        pendingDimensionUpdates.clear();
        if (pendingDimensionTimer) {
            clearTimeout(pendingDimensionTimer);
            pendingDimensionTimer = null;
        }
    };

    const flushPendingImages = () => {
        if (pendingImagesQueue.length === 0) {
            return;
        }

        const imagesToAdd = pendingImagesQueue;
        pendingImagesQueue = [];
        if (pendingFlushTimer) {
            clearTimeout(pendingFlushTimer);
            pendingFlushTimer = null;
        }

        let addedImages: IndexedImage[] = [];
        set(state => {
            const deduped = new Map<string, IndexedImage>();
            for (const img of imagesToAdd) {
                if (img?.id && !deduped.has(img.id.toLowerCase())) {
                    deduped.set(img.id.toLowerCase(), img);
                }
            }
            const queuedUnique = Array.from(deduped.values());
            const existingIdsLower = new Set(state.images.map(img => img.id.toLowerCase()));
            const uniqueNewImages = queuedUnique.filter(img => !existingIdsLower.has(img.id.toLowerCase()));

            if (uniqueNewImages.length === 0) {

                return state;
            }
            addedImages = uniqueNewImages;
            const allImages = [...state.images, ...uniqueNewImages];

            const newState = _updateState(state, allImages);

            return newState;
        });

        // Import tags from metadata after images are added to store
        if (addedImages.length > 0) {
            get().importMetadataTags(addedImages);
        }
    };

    // Removing an image because its FILE is gone or changed (delete, move,
    // replace) must drop its annotation too. The derived stamps
    // (searchTagVersion, isSemanticIndexed, isStackAnalyzed, stackGroupId,
    // similarityGroupId) are keyed by the path-derived id — if they survive,
    // a LATER file that reuses the path (re-download, rename-save, watch
    // replace) inherits "already processed" and every pipeline phase skips it:
    // auto-tag reports "No images need enrichment", semantic reports
    // "All images already indexed". Clearing here re-opens all four gates.
    const clearAnnotationsForRemovedImages = (state: ImageState, ids: Set<string>) => {
        if (ids.size === 0) return state;
        const newAnnotations = new Map(state.annotations);
        let changed = false;
        for (const id of ids) {
            if (newAnnotations.delete(id)) changed = true;
        }
        for (const id of ids) {
            void deleteAnnotation(id);
        }
        // Best-effort vector cleanup: annotation deletion is the app-side
        // signal that an image is gone, so its semantic + prompt vectors go
        // with it (closes the pre-existing stale-semantic-vector gap).
        // Group representatives are kept — identity-preserving. The module's
        // removeImages touches only storage + an optional worker message (no
        // ensureInitialized), so this never starts a model load; failures are
        // logged, never thrown into the removal path.
        void getSemanticCoordinator()
            .then((coordinator) => coordinator.removeImages(Array.from(ids)))
            .catch((error) => console.warn('[Stacks] Failed to remove vectors for deleted images:', error));
        // Lenses are derived from the index; drop the deleted ids' rows too.
        syncLensesAfterDeletion(ids);
        return changed ? { ...state, annotations: newAnnotations } : state;
    };

    const scheduleFlush = () => {
        if (pendingFlushTimer) {
            return;
        }
        pendingFlushTimer = setTimeout(() => {
            flushPendingImages();
        }, FLUSH_INTERVAL_MS);
    };

    const flushPendingMerges = (forceFullRecompute: boolean = false) => {
        if (pendingMergeQueue.length === 0) {
            return;
        }

        const updatesToMerge = pendingMergeQueue;
        pendingMergeQueue = [];
        if (pendingMergeTimer) {
            clearTimeout(pendingMergeTimer);
            pendingMergeTimer = null;
        }

        set(state => {
            const updates = new Map<string, IndexedImage>();
            for (const img of updatesToMerge) {
                if (img?.id) {
                    updates.set(img.id, img);
                }
            }
            if (updates.size === 0) {
                return state;
            }

            let hasChanges = false;
            const merged = state.images.map(img => {
                const updated = updates.get(img.id);
                if (updated) {
                    hasChanges = true;
                    // Preserve annotation-derived fields from the existing image.
                    // Enrichment merges (metadata parsing results) do not carry
                    // stackGroupId, similarityGroupId, tags, isFavorite, etc.
                    // Without this preservation, stacks visually ungroup whenever
                    // enrichment results overwrite store images during indexing.
                    return {
                        ...updated,
                        isFavorite: img.isFavorite,
                        tags: img.tags,
                        autoTags: img.autoTags,
                        isAutoTagged: img.isAutoTagged,
                        metadataTags: img.metadataTags,
                        stackGroupId: img.stackGroupId,
                        isStackAnalyzed: img.isStackAnalyzed,
                        similarityGroupId: img.similarityGroupId,
                        isSimilarityAnalyzed: img.isSimilarityAnalyzed,
                    };
                }
                return img;
            });

            if (!hasChanges) {
                return state;
            }

            const isIndexing = state.indexingState === 'indexing';
            if (isIndexing && !forceFullRecompute) {
                const filtersActive = isFilteringActive(state);
                let nextFilteredImages = state.filteredImages;
                let availableFiltersUpdate: Partial<ImageState> = {};

                if (!filtersActive) {
                    nextFilteredImages = merged;
                    const models = new Set(state.availableModels);
                    const loras = new Set(state.availableLoras);
                    const schedulers = new Set(state.availableSchedulers);
                    const dimensions = new Set(state.availableDimensions);
                    const aspectRatios = new Set(state.availableAspectRatios);
                    const baseModels = new Set(state.availableBaseModels);

                    for (const img of updates.values()) {
                        img.models?.forEach(model => { if (typeof model === 'string' && model) models.add(model); });
                        // Best effort: during a first index the table may not
                        // be loaded yet, in which case this adds nothing and
                        // the table-change subscription rebuilds the facet.
                        const baseModel = baseModelForImage(img);
                        if (baseModel) baseModels.add(baseModel);
                        img.loras?.forEach(lora => {
                            if (typeof lora === 'string' && lora) {
                                loras.add(lora);
                            } else if (lora && typeof lora === 'object' && lora.name) {
                                loras.add(lora.name);
                            }
                        });
                        if (img.scheduler) {
                            schedulers.add(img.scheduler);
                        }
                        if (img.dimensions) {
                            dimensions.add(img.dimensions);
                            const [w, h] = img.dimensions.split('x').map(Number);
                            if (w > 0 && h > 0) {
                                const ar = getImageAspectRatio(w, h);
                                if (ar) aspectRatios.add(ar);
                            }
                        }
                    }

                    availableFiltersUpdate = {
                        availableModels: Array.from(models),
                        availableBaseModels: Array.from(baseModels),
                        availableLoras: Array.from(loras),
                        availableSchedulers: Array.from(schedulers),
                        availableDimensions: Array.from(dimensions),
                        availableAspectRatios: Array.from(aspectRatios),
                    };
                } else {
                    nextFilteredImages = state.filteredImages.map(img => {
                        const updated = updates.get(img.id);
                        if (updated) {
                            // Same annotation-field preservation as the `merged`
                            // array above — prevents temporary ungrouping during
                            // the window before scheduleFilterRecompute fires.
                            return {
                                ...updated,
                                isFavorite: img.isFavorite,
                                tags: img.tags,
                                autoTags: img.autoTags,
                                isAutoTagged: img.isAutoTagged,
                                metadataTags: img.metadataTags,
                                stackGroupId: img.stackGroupId,
                                isStackAnalyzed: img.isStackAnalyzed,
                                similarityGroupId: img.similarityGroupId,
                                isSimilarityAnalyzed: img.isSimilarityAnalyzed,
                            };
                        }
                        return img;
                    });
                    scheduleFilterRecompute();
                }

                return {
                    ...state,
                    images: merged,
                    filteredImages: nextFilteredImages,
                    selectionTotalImages: merged.length,
                    selectionDirectoryCount: state.directories.length,
                    ...availableFiltersUpdate,
                };
            }

            return _updateState(state, merged);
        });
    };

    const scheduleMergeFlush = () => {
        if (pendingMergeTimer) {
            return;
        }
        const isIndexing = get().indexingState === 'indexing';
        const interval = isIndexing
            ? (get().images.length >= MERGE_FLUSH_LARGE_THRESHOLD
                ? MERGE_FLUSH_INTERVAL_INDEXING_LARGE_MS
                : MERGE_FLUSH_INTERVAL_INDEXING_MS)
            : MERGE_FLUSH_INTERVAL_MS;
        pendingMergeTimer = setTimeout(() => {
            flushPendingMerges();
        }, interval);
    };

    const isFilteringActive = (state: ImageState) => {
        if (state.searchQuery) return true;
        if (state.libraryStackContext) return true;
        if (state.showFavoritesOnly) return true;
        if (state.selectedTags?.length) return true;

        if (state.selectedModels?.length || state.selectedLoras?.length || state.selectedSchedulers?.length) return true;
        if (state.selectedBaseModels?.length) return true;
        if (state.advancedFilters && Object.keys(state.advancedFilters).length > 0) return true;
        if (state.selectedFolders && state.selectedFolders.size > 0) return true;
        if (state.directories.some(dir => dir.visible === false)) return true;
        return false;
    };

    const scheduleFilterRecompute = () => {
        if (pendingFilterRecomputeTimer) {
            return;
        }
        pendingFilterRecomputeTimer = setTimeout(() => {
            pendingFilterRecomputeTimer = null;
            set(state => {
                const filteredResult = filterAndSort(state);
                const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);
                return { ...state, ...filteredResult, ...availableFilters };
            });
        }, FILTER_RECOMPUTE_INDEXING_MS);
    };

    const getImageById = (state: ImageState, imageId: string): IndexedImage | undefined => {
        return state.images.find(img => img.id === imageId) || state.filteredImages.find(img => img.id === imageId);
    };

    // --- Helper function to recalculate available filters from visible images ---
    const recalculateAvailableFilters = (visibleImages: IndexedImage[]) => {
        const models = new Set<string>();
        const loras = new Set<string>();
        const schedulers = new Set<string>();
        const dimensions = new Set<string>();
        const aspectRatios = new Set<string>();
        const baseModels = new Set<string>();

        for (const image of visibleImages) {
            image.models?.forEach(model => { if(typeof model === 'string' && model) models.add(model) });
            const baseModel = baseModelForImage(image);
            if (baseModel) baseModels.add(baseModel);
            image.loras?.forEach(lora => {
                if (typeof lora === 'string' && lora) {
                    loras.add(lora);
                } else if (lora && typeof lora === 'object' && lora.name) {
                    loras.add(lora.name);
                }
            });
            if (image.scheduler) schedulers.add(image.scheduler);
            if (image.dimensions && image.dimensions !== '0x0') {
                dimensions.add(image.dimensions);
                const [w, h] = image.dimensions.split('x').map(Number);
                if (w > 0 && h > 0) {
                    const ar = getImageAspectRatio(w, h);
                    if (ar) aspectRatios.add(ar);
                }
            }
        }

        // Case-insensitive alphabetical comparator
        const caseInsensitiveSort = (a: string, b: string) => {
            return a.toLowerCase().localeCompare(b.toLowerCase());
        };

        return {
            availableModels: Array.from(models).sort(caseInsensitiveSort),
            availableBaseModels: Array.from(baseModels).sort(caseInsensitiveSort),
            availableLoras: Array.from(loras).sort(caseInsensitiveSort),
            availableSchedulers: Array.from(schedulers).sort(caseInsensitiveSort),
            availableDimensions: Array.from(dimensions).sort((a, b) => {
                // Sort dimensions by total pixels (width * height)
                const [aWidth, aHeight] = a.split('x').map(Number);
                const [bWidth, bHeight] = b.split('x').map(Number);
                return (aWidth * aHeight) - (bWidth * bHeight);
            }),
            availableAspectRatios: Array.from(aspectRatios).sort((a, b) => {
                // Sort by ratio value (width/height)
                const [aW, aH] = a.split(':').map(Number);
                const [bW, bH] = b.split(':').map(Number);
                return (aW / aH) - (bW / bH);
            }),
        };
    };

    const mergeAnnotationTags = (annotation: ImageAnnotations): string[] => {
        return [...new Set([
            ...(annotation.tags || []),
            ...(annotation.autoTags || []),
            ...(annotation.metadataTags || []),
        ])];
    };

    // --- Helper function to apply annotations to images ---
    const applyAnnotationsToImages = (images: IndexedImage[], annotations: Map<string, ImageAnnotations>): IndexedImage[] => {
        let hasChanges = false;
        const result = images.map(img => {
            const annotation = annotations.get(img.id);
            if (annotation) {
                // Check if annotation values are different from current image values
                const isFavoriteChanged = img.isFavorite !== annotation.isFavorite;
                const mergedTags = mergeAnnotationTags(annotation);
                const tagsChanged = JSON.stringify(img.tags || []) !== JSON.stringify(mergedTags);
                const stackChanged = img.stackGroupId !== annotation.stackGroupId
                    || img.isStackAnalyzed !== annotation.isStackAnalyzed
                    || img.similarityGroupId !== annotation.similarityGroupId
                    || img.isSimilarityAnalyzed !== annotation.isSimilarityAnalyzed;

                if (isFavoriteChanged || tagsChanged || stackChanged) {
                    hasChanges = true;
                    return {
                        ...img,
                        isFavorite: annotation.isFavorite,
                        tags: mergedTags,
                        autoTags: annotation.autoTags || [],
                        metadataTags: annotation.metadataTags || [],
                        stackGroupId: annotation.stackGroupId,
                        isStackAnalyzed: annotation.isStackAnalyzed,
                        similarityGroupId: annotation.similarityGroupId,
                        isSimilarityAnalyzed: annotation.isSimilarityAnalyzed,
                        // Enrichment metadata rides annotations → images so the
                        // indexer's Δ pass sees stable text after a restart.
                        synonymTags: annotation.synonymTags ?? [],
                        searchTagVersion: annotation.searchTagVersion,
                    };
                }
            }
            return img;
        });

        // Only return new array if there were actual changes
        return hasChanges ? result : images;
    };

    // --- Helper function for recalculating all derived state ---
    const _updateState = (currentState: ImageState, newImages: IndexedImage[]) => {
        // Apply annotations to new images
        const imagesWithAnnotations = applyAnnotationsToImages(newImages, currentState.annotations);

        // Early return if images didn't change (prevents unnecessary recalculations)
        if (imagesWithAnnotations === currentState.images) {
            return currentState;
        }

        const newState: Partial<ImageState> = {
            images: imagesWithAnnotations,
        };

        const combinedState = { ...currentState, ...newState };

        // First, get filtered images based on folder selection

        const filteredResult = filterAndSort(combinedState);


        // Then, recalculate available filters based on the filtered images (after folder selection)
        const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);

        return {
            ...combinedState,
            ...filteredResult,
            ...availableFilters,
        };
    };

    // --- Helper for calculating available tags and favorites in a given image set ---
    const calculateTagInfo = (images: IndexedImage[]): TagInfo[] => {
        const tagCounts = new Map<string, number>();
        for (const img of images) {
            if (img.tags && img.tags.length > 0) {
                // Count each image ONCE per tag — a tag that appears twice in
                // one image's array must not inflate the badge (the click
                // filter would still return that image only once).
                for (const tag of new Set(img.tags)) {
                    tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
                }
            }
        }

        const result: TagInfo[] = Array.from(tagCounts.entries()).map(([name, count]) => ({
            name,
            count,
        }));

        return result.sort((a, b) => a.name.localeCompare(b.name));
    };

    // --- Helper function for basic filtering and sorting ---
    const filterAndSort = (state: ImageState) => {
        const { images, annotations, searchQuery, libraryStackContext, selectedModels, selectedBaseModels, selectedLoras, selectedSchedulers, sortOrder, advancedFilters, directories, selectedFolders, excludedFolders, includeSubfolders } = state;

        // ── Live drill-down membership ─────────────────────────────────────
        // The stack drill-down is scoped by its GROUP KEY, resolved against
        // the current images on every pass — never a snapshot of member IDs.
        // Anything the pipeline assigns to the group later (a watcher-added
        // generation, a vector merge, an undone unmerge) is therefore already
        // visible the moment the store publishes it. Resolved once here and
        // reused by the non-tag filters and the semantic overlay below.
        const stackContextImageIds = libraryStackContext
            ? collectGroupMembers(images, annotations, libraryStackContext.groupKey)
            : null;

        // Rebuilt on every pass, so a cleared query publishes an empty set and
        // the badges disappear with the results they explain. Populated only
        // by the synonym branch in applyNonTagFilters below.
        const aiTagHitIds = new Set<string>();

        // ── Filtering helpers ──────────────────────────────────────────────
        // The non-tag filters below (stack/search, models, LoRAs, schedulers,
        // advanced) are AND-intersections, so they commute with the tag
        // filter. They are factored out so the tag-badge counts can run them
        // over a population that does NOT yet exclude the clicked tag —
        // making badge N mean "clicking this tag returns N images", which is
        // only true if counts see the same narrower population the click
        // result does.
        const applyNonTagFilters = (list: IndexedImage[]): IndexedImage[] => {
            let out = list;

            // Group-key stack filtering (preserves search bar state)
            if (stackContextImageIds) {
                out = out.filter(image => stackContextImageIds.has(image.id));
            } else if (searchQuery) {
                const searchTerms = parseSearchTerms(searchQuery);

                if (searchTerms.length > 0) {
                    out = out.filter(image => {
                        // Shared with the Albums tab (utils/imageSearch), so the
                        // same query returns the same photos in both places.
                        const match = matchImageSearch(image, searchTerms);
                        if (match.viaSynonyms) {
                            // A hit that only the hidden auto-tag vocabulary
                            // explains is what the "AI tag" badge reports.
                            aiTagHitIds.add(image.id);
                        }
                        return match.matched;
                    });
                }
            }

            if (selectedModels.length > 0) {
                out = out.filter(image => {
                    // '' is the 'no model' sentinel: match images without any model metadata
                    if (selectedModels.includes('') && (!image.models || image.models.filter(Boolean).length === 0)) {
                        return true;
                    }
                    return image.models?.length > 0 && selectedModels.some(sm => sm && image.models.includes(sm));
                });
            }

            if (selectedBaseModels.length > 0) {
                out = out.filter(image => {
                    const baseModel = baseModelForImage(image);
                    // '' is the "not resolved" sentinel here — it covers both
                    // images with no checkpoint metadata at all and images
                    // whose checkpoint simply isn't in the table yet.
                    if (!baseModel) return selectedBaseModels.includes('');
                    return selectedBaseModels.includes(baseModel);
                });
            }

            if (selectedLoras.length > 0) {
                out = out.filter(image => {
                    if (!image.loras || image.loras.length === 0) return false;

                    // Extract LoRA names from both strings and LoRAInfo objects
                    const loraNames = image.loras.map(lora =>
                        typeof lora === 'string' ? lora : (lora?.name || '')
                    ).filter(Boolean);

                    return selectedLoras.some(sl => loraNames.includes(sl));
                });
            }

            if (selectedSchedulers.length > 0) {
                out = out.filter(image =>
                    selectedSchedulers.includes(image.scheduler)
                );
            }

            if (advancedFilters) {
                if (advancedFilters.dimension) {
                    out = out.filter(image => {
                        if (!image.dimensions) return false;
                        // Normalize dimensions format (handle both "512x512" and "512 x 512")
                        const imageDim = image.dimensions.replace(/\s+/g, '');
                        const filterDim = advancedFilters.dimension.replace(/\s+/g, '');
                        return imageDim === filterDim;
                    });
                }
                if (advancedFilters.aspectRatio) {
                    out = out.filter(image => {
                        if (!image.dimensions) return false;
                        const [w, h] = image.dimensions.split('x').map(Number);
                        if (!w || !h) return false;
                        // Handle orientation-based filters
                        if (advancedFilters.aspectRatio === 'portrait') return h > w;
                        if (advancedFilters.aspectRatio === 'landscape') return w > h;
                        if (advancedFilters.aspectRatio === 'square') return w === h;
                        return getImageAspectRatio(w, h) === advancedFilters.aspectRatio;
                    });
                }
                if (advancedFilters.megapixels) {
                    out = out.filter(image => {
                        // Unknown dimensions count as outside every range —
                        // the image's size cannot be proven to fit.
                        const megapixels = getMegapixels(image.dimensions);
                        if (megapixels === null) return false;
                        const min = advancedFilters.megapixels.min ?? 0;
                        const max = advancedFilters.megapixels.max ?? Infinity;
                        return megapixels >= min && megapixels <= max;
                    });
                }
                if (advancedFilters.steps) {
                     out = out.filter(image => {
                        const steps = image.steps;
                        if (steps !== null && steps !== undefined) {
                            return steps >= advancedFilters.steps.min && steps <= advancedFilters.steps.max;
                        }
                        return false;
                    });
                }
                if (advancedFilters.cfg) {
                     out = out.filter(image => {
                        const cfg = image.cfgScale;
                        if (cfg !== null && cfg !== undefined) {
                            return cfg >= advancedFilters.cfg.min && cfg <= advancedFilters.cfg.max;
                        }
                        return false;
                    });
                }
                if (advancedFilters.date && (advancedFilters.date.from || advancedFilters.date.to)) {
                    out = out.filter(image => {
                        const imageTime = image.lastModified;

                        // Check "from" date if provided
                        if (advancedFilters.date!.from) {
                            const fromTime = new Date(advancedFilters.date!.from).getTime();
                            if (imageTime < fromTime) return false;
                        }

                        // Check "to" date if provided
                        if (advancedFilters.date!.to) {
                            const toDate = new Date(advancedFilters.date!.to);
                            toDate.setDate(toDate.getDate() + 1); // Include full end date
                            const toTime = toDate.getTime();
                            if (imageTime >= toTime) return false;
                        }

                        return true;
                    });
                }
            }

            return out;
        };

        const applyTagFilter = (list: IndexedImage[]): IndexedImage[] => {
            if (!state.selectedTags || state.selectedTags.length === 0) return list;
            return list.filter(img => {
                if (!img.tags || img.tags.length === 0) return false;
                // Match ANY selected tag (OR logic)
                return state.selectedTags.some(tag => img.tags!.includes(tag));
            });
        };

        // Folder-selection filtering is shared with the stack-window paths
        // (`utils/folderVisibility`) so all of them apply the same rule: hidden
        // folders and disconnected drives contribute nothing, exclusions win
        // over selection, and `includeSubfolders` extends a selection downward.
        const selectionFiltered = images.filter(
            createFolderVisibilityPredicate({
                directories,
                selectedFolders,
                excludedFolders,
                includeSubfolders,
            }),
        );

        const selectionFavoriteCount = selectionFiltered.filter(img => img.isFavorite).length;

        let results = selectionFiltered;

        // Step 2: Favorites filter
        if (state.showFavoritesOnly) {
            results = results.filter(img => img.isFavorite === true);
        }

        // Step 3: Sensitive tags filter (safe mode)
        const { sensitiveTags, blurSensitiveImages, enableSafeMode, displayStarredFirst } = useSettingsStore.getState();
        const normalizedSensitiveTags = (sensitiveTags ?? [])
            .map(tag => (typeof tag === 'string' ? tag.trim().toLowerCase() : ''))
            .filter(Boolean);
        const sensitiveTagSet = new Set(normalizedSensitiveTags);
        const shouldFilterSensitive = enableSafeMode && !blurSensitiveImages && sensitiveTagSet.size > 0;
        if (shouldFilterSensitive) {
            results = results.filter(img => {
                if (!img.tags || img.tags.length === 0) return true;
                return !img.tags.some(tag => sensitiveTagSet.has(tag.toLowerCase()));
            });
        }

        // Tag-click population & tag filter. The badge on a tag must equal
        // what clicking it returns, so the counts are taken over the FULL
        // filter stack (favorites/safe-mode above + every non-tag filter in
        // applyNonTagFilters) with ONLY the tag filter itself left out —
        // every one of those filters also runs after a tag click. Tag
        // filtering is an AND-intersection like the others, so applying it
        // last changes nothing about the final results. (Semantic scope is
        // still captured WITHOUT the keyword/metadata filters, so vector
        // hits are never clipped by a search text they cannot match.)
        const tagBase = results; // favorites + safe-mode already applied
        const nonTagFiltered = applyNonTagFilters(tagBase);
        const availableTags = calculateTagInfo(nonTagFiltered);

        // Step 4: Tags filter — the OR-union of any selected tags.
        results = applyTagFilter(nonTagFiltered);

        // Semantic search scope (Phase 5): the curation-visible set that
        // semantic hits must respect (directory visibility, folder selection
        // + exclusions, favorites, safe mode, tags).
        const curationVisible = applyTagFilter(tagBase);

        const totalInScope = images.length; // Total absoluto de imagens indexadas
        const selectionDirectoryCount = state.directories.length;

        const compareById = (a: IndexedImage, b: IndexedImage) => a.id.localeCompare(b.id);
        const compareByNameAsc = (a: IndexedImage, b: IndexedImage) => {
            const nameComparison = (a.name || '').localeCompare(b.name || '');
            if (nameComparison !== 0) {
                return nameComparison;
            }
            return compareById(a, b);
        };
        const compareByNameDesc = (a: IndexedImage, b: IndexedImage) => {
            const nameComparison = (b.name || '').localeCompare(a.name || '');
            if (nameComparison !== 0) {
                return nameComparison;
            }
            return compareById(a, b);
        };
        const compareByDateAsc = (a: IndexedImage, b: IndexedImage) => {
            const dateComparison = a.lastModified - b.lastModified;
            if (dateComparison !== 0) {
                return dateComparison;
            }
            return compareByNameAsc(a, b);
        };
        const compareByDateDesc = (a: IndexedImage, b: IndexedImage) => {
            const dateComparison = b.lastModified - a.lastModified;
            if (dateComparison !== 0) {
                return dateComparison;
            }
            return compareByNameAsc(a, b);
        };

        // Seeded random number generator helper
        const seededRandom = (seed: number) => {
            const x = Math.sin(seed) * 10000;
            return x - Math.floor(x);
        };

        // Simple string hash function
        const stringHash = (str: string) => {
            let hash = 0;
            for (let i = 0; i < str.length; i++) {
                const char = str.charCodeAt(i);
                hash = ((hash << 5) - hash) + char;
                hash = hash & hash; // Convert to 32bit integer
            }
            return hash;
        };

        // Hash string with a seed, mixing it non-linearly at each step.
        // DJB2 is purely linear: stringHash(a + suffix) - stringHash(b + suffix) ≈
        // (stringHash(a) - stringHash(b)) * 33^len(suffix), so appending or prepending
        // the seed doesn't change the relative ordering for same-length IDs.
        // By XOR-ing the seed into each iteration the hash becomes non-separable
        // (hash(str,S) ≠ f(S) + g(str)), guaranteeing different seeds reorder images.
        const hashWithSeed = (str: string, seed: number): number => {
            let hash = 0;
            for (let i = 0; i < str.length; i++) {
                hash = ((hash << 5) - hash) + str.charCodeAt(i);
                hash = (hash ^ seed) | 0; // XOR seed non-linearly at each step
            }
            return hash;
        };

        const compareRandom = (a: IndexedImage, b: IndexedImage) => {
            const seed = state.randomSeed || 0;
            const hashA = hashWithSeed(a.id, seed);
            const hashB = hashWithSeed(b.id, seed);

            if (hashA !== hashB) {
                return hashA - hashB;
            }
            return a.id.localeCompare(b.id);
        };

        const sorted = [...results].sort((a, b) => {
            if (displayStarredFirst) {
                if (a.isFavorite && !b.isFavorite) return -1;
                if (!a.isFavorite && b.isFavorite) return 1;
            }

            if (sortOrder === 'asc') return compareByNameAsc(a, b);
            if (sortOrder === 'desc') return compareByNameDesc(a, b);
            if (sortOrder === 'date-asc') return compareByDateAsc(a, b);
            if (sortOrder === 'date-desc') return compareByDateDesc(a, b);
            if (sortOrder === 'random') return compareRandom(a, b);
            // 'relevance' outside a semantic overlay (stale state from an
            // ended search) behaves like the app default — newest first.
            // The Stacks-view sorts have their own comparators in
            // useImageStacking; here (the flat library list) they are likewise
            // stale state and fall back the same way.
            if (sortOrder === 'relevance') return compareByDateDesc(a, b);
            if (isStackSizeSort(sortOrder)) return compareByDateDesc(a, b);
            return compareById(a, b);
        });

        // Semantic overlay (§8.2): ranked hits lead the results whenever
        // semantic mode is on, with keyword-only results appended below
        // (union merge — see applySemanticMerge). No hits → the merge returns
        // the keyword results unchanged, so an empty/missed semantic run
        // still shows every keyword match.
        let filteredImages = sorted;
        if (state.semanticMode === 'semantic') {
            // Stack drill-down is group-scoped: curationVisible is captured
            // above (BEFORE the stack restriction), so the overlay would
            // otherwise resurrect every hit — including images from other
            // stacks — into the drill-down. Intersect the hit set with the
            // active stack's LIVE membership before merging.
            let mergeHits = state.semanticHits;
            if (stackContextImageIds && mergeHits) {
                mergeHits = mergeHits.filter(h => stackContextImageIds.has(h.imageId));
            }
            filteredImages = applySemanticMerge(sorted, mergeHits, curationVisible, state.semanticMode);
            // The sort box is honest in semantic mode: 'relevance' (the
            // auto-selected default while hits are on screen) keeps the
            // merge's score order; any other chosen sort re-orders the hit
            // subset so the box never claims an order the grid doesn't show.
            if (filteredImages.length > 1 && state.sortOrder !== 'relevance') {
                const compareHit =
                    state.sortOrder === 'asc' ? compareByNameAsc :
                    state.sortOrder === 'desc' ? compareByNameDesc :
                    state.sortOrder === 'date-asc' ? compareByDateAsc :
                    state.sortOrder === 'date-desc' ? compareByDateDesc :
                    state.sortOrder === 'random' ? compareRandom : null;
                if (compareHit) filteredImages = [...filteredImages].sort(compareHit);
            }
        }

        // List view's column sort (ImageTable owns it while mounted): the
        // library's own order IS the column order there, so the viewer
        // window / modal walks the same sequence the rows are drawn in.
        // Applied last — an explicitly clicked column outranks the header
        // sort, including 'relevance' — and stable, so ties keep the
        // header-sort order (favorites-first, dates, …) exactly as the
        // table drew them.
        if (state.tableSortField && state.tableSortDirection) {
            filteredImages = applyTableSorting(
                filteredImages,
                state.tableSortField,
                state.tableSortDirection,
                baseModelForImage,
            );
        }

        return {
            filteredImages,
            aiTagHitIds,
            selectionTotalImages: totalInScope,
            selectionDirectoryCount,
            selectionFavoriteCount,
            availableTags,
        };
    };

    const flushDimensionUpdates = () => {
        if (pendingDimensionUpdates.size === 0) return;
        if (pendingDimensionTimer) {
            clearTimeout(pendingDimensionTimer);
            pendingDimensionTimer = null;
        }

        set(state => {
            let changed = false;
            const updatedImages = state.images.map(img => {
                const newDim = pendingDimensionUpdates.get(img.id);
                if (newDim && img.dimensions !== newDim) {
                    changed = true;
                    return { ...img, dimensions: newDim };
                }
                return img;
            });
            
            pendingDimensionUpdates.clear();
            
            if (!changed) return state;
            return _updateState(state, updatedImages);
        });
    };

    // ── Base-model table changes ───────────────────────────────────────────
    // The offline table is loaded (and later extended by a resolution run)
    // *after* the images are on screen, so the base model for every row
    // arrives asynchronously. The table itself lives in
    // services/baseModelTable — it is keyed by checkpoint rather than by
    // image, so it is a few dozen entries that every image reads through, and
    // copying it into state would only create a second place to keep in sync.
    //
    // What this subscription supplies is the missing reactivity: a full
    // re-filter (so `selectedBaseModels` sees the new values), a rebuilt facet
    // list, and a version bump for anything memoized on it. There are only a
    // few dozen distinct checkpoints, so this runs a handful of times per
    // library — not per image.
    subscribeToBaseModelTable(() => {
        set(state => {
            const filteredResult = filterAndSort(state);
            const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);
            return {
                ...filteredResult,
                ...availableFilters,
                baseModelTableVersion: state.baseModelTableVersion + 1,
            };
        });
    });

    return {
        // Initial State
        images: [],
        filteredImages: [],
        selectionTotalImages: 0,
        selectionDirectoryCount: 0,
        selectionFavoriteCount: 0,
        directories: [],
        selectedFolders: new Set(),
        excludedFolders: new Set(),
        isFolderSelectionLoaded: false,
        includeSubfolders: localStorage.getItem('image-metahub-include-subfolders') !== 'false', // Default to true
        folderPreferences: new Map(),
        isLoading: false,
        progress: null,
        enrichmentProgress: null,
        indexingState: 'idle',
        error: null,
        success: null,
        selectedImage: null,
        selectedImages: new Set(),
        selectionAnchorId: null,
        focusedImageIndex: null,
        isStackingEnabled: true,
        undoAvailable: false,
        searchQuery: '',
        aiTagHitIds: new Set<string>(),
        semanticMode: 'off',
        semanticHits: null,
        semanticSearchStatus: 'idle',
        semanticIndexProgress: null,
        semanticIndexedCount: 0,
        semanticLastError: null,
        detectedGpuInfo: loadDetectedGpuInfo(),
        detectedGpuDevices: loadDetectedGpuDevices(),
        aiModelsLoaded: EMPTY_AI_MODELS_STATUS,
        availableModels: [],
        availableBaseModels: [],
        availableLoras: [],
        availableSchedulers: [],
        availableDimensions: [],
        availableAspectRatios: [],
        selectedModels: [],
        selectedBaseModels: [],
        selectedLoras: [],
        selectedSchedulers: [],
        baseModelResolveStatus: EMPTY_BASE_MODEL_STATUS,
        baseModelTableVersion: 0,
        sortOrder: 'date-desc',
        randomSeed: Date.now(),
        advancedFilters: {},
        tableSortField: null,
        tableSortDirection: null,
        scanSubfolders: localStorage.getItem('image-metahub-scan-subfolders') !== 'false', // Default to true
        libraryStackContext: null,
        activeView: 'library',
        openLensId: null,
        isFullscreenMode: false,

        // Annotations initial values
        annotations: new Map(),
        availableTags: [],
        recentTags: loadRecentTags(),
        selectedTags: [],
        showFavoritesOnly: false,
        isAnnotationsLoaded: false,
        activeWatchers: new Set(),
        refreshingDirectories: new Set(),

        // Smart Clustering initial values (Phase 2)
        clusters: [],
        clusteringProgress: null,
        clusteringWorker: null,
        isClustering: false,
        clusterNavigationContext: null,

        // Similarity Grouping initial value
        similarityGroupProgress: null,
        pipelinePhase: null,

        // Auto-Tagging initial values (Phase 3)

        autoTaggingProgress: null,
        autoTaggingWorker: null,
        autoTagWorkerModelId: null,
        isAutoTagging: false,
        draggedItems: [],

        // --- ACTIONS ---

        addDirectory: (directory) => set(state => {
            // Case-insensitive check for duplicates
            const normalizedNewId = normalizePath(directory.id);
            if (state.directories.some(d => normalizePath(d.id) === normalizedNewId)) {
                return state; // Prevent adding duplicates
            }
            const newDirectories = [...state.directories, { ...directory, visible: directory.visible ?? true }];
            const newState = { ...state, directories: newDirectories };
            return { ...newState, ...filterAndSort(newState) };
        }),


        updateDirectoryStatus: (directoryId, isConnected) => set(state => {
            const updatedDirectories = state.directories.map(dir =>
                dir.id === directoryId ? { ...dir, isConnected } : dir
            );
            
            // Only trigger re-render if status actually changed
            const changed = state.directories.some(dir => 
                dir.id === directoryId && dir.isConnected !== isConnected
            );
            
            if (!changed) return state;

            const newState = { ...state, directories: updatedDirectories };
            return { ...newState, ...filterAndSort(newState) };
        }),

        // Reprocess Images marks offline dirs as pending — when the drive
        // reconnects (5s connection poll) the canonical round re-runs for it.
        // The pending ids survive a restart via localStorage.
        markReprocessPending: (directoryId, pending) => set(state => {
            const directories = state.directories.map(dir =>
                dir.id === directoryId ? { ...dir, reprocessPending: pending } : dir
            );
            try {
                localStorage.setItem(
                    'image-metahub-reprocess-pending',
                    JSON.stringify(directories.filter(d => d.reprocessPending).map(d => d.id)),
                );
            } catch { /* storage unavailable */ }
            return { directories };
        }),

        toggleDirectoryVisibility: (directoryId) => set(state => {
            const updatedDirectories = state.directories.map(dir =>
                dir.id === directoryId ? { ...dir, visible: !(dir.visible ?? true) } : dir
            );
            const newState = { ...state, directories: updatedDirectories };
            return { ...newState, ...filterAndSort(newState) };
        }),

        toggleAutoWatch: (directoryId) => {
            set((state) => {
                const directories = state.directories.map((dir) =>
                    dir.id === directoryId
                        ? { ...dir, autoWatch: !dir.autoWatch }
                        : dir
                );

                // Persistir directories no localStorage
                if (typeof window !== 'undefined') {
                    const paths = directories.map(d => d.path);
                    localStorage.setItem('image-metahub-directories', JSON.stringify(paths));

                    // Persistir estado de autoWatch separadamente para manter sincronizado
                    const watchStates = Object.fromEntries(
                        directories.map(d => [d.id, { enabled: !!d.autoWatch, path: d.path }])
                    );
                    localStorage.setItem('image-metahub-directory-watchers', JSON.stringify(watchStates));
                }

                return { directories };
            });
        },

        initializeFolderSelection: async () => {
            Promise.all([
                loadSelectedFolders(),
                loadExcludedFolders(),
                loadFolderPreferences()
            ]).then(([selectedPaths, excludedPaths, preferences]) => {
                set(state => {
                    // Only update if not already loaded to avoid overwriting current selection during re-renders
                    if (state.isFolderSelectionLoaded) {
                        return state;
                    }

                    const prefMap = new Map<string, FolderPreference>();
                    preferences.forEach(p => {
                        const normalizedP = normalizePath(p.path);
                        prefMap.set(normalizedP, { ...p, path: normalizedP });
                    });

                    const newState = {
                        selectedFolders: new Set(selectedPaths.map(p => normalizePath(p))),
                        excludedFolders: new Set(excludedPaths.map(p => normalizePath(p))),
                        folderPreferences: prefMap,
                        isFolderSelectionLoaded: true
                    };
                    
                    return _updateState({ ...state, ...newState }, state.images); // Re-run filtering
                });
            });
        },

        addExcludedFolder: (path: string) => {
            const normalizedPath = normalizePath(path);
            set(state => {
                const newExcluded = new Set(state.excludedFolders);
                newExcluded.add(normalizedPath);

                // If the folder was selected, deselect it
                const newSelected = new Set(state.selectedFolders);
                if (newSelected.has(normalizedPath)) {
                    newSelected.delete(normalizedPath);
                }

                saveExcludedFolders(Array.from(newExcluded));
                saveSelectedFolders(Array.from(newSelected));

                // Exclusion is a filter input, not an image change, so
                // `_updateState` would early-return on the unchanged image
                // array and leave `filteredImages` stale. Filter directly —
                // the same way the folder-selection setters below do.
                const newState = { ...state, excludedFolders: newExcluded, selectedFolders: newSelected };
                const resultState = { ...newState, ...filterAndSort(newState) };
                const availableFilters = recalculateAvailableFilters(resultState.filteredImages);
                return { ...resultState, ...availableFilters };
            });
        },

        removeExcludedFolder: (path: string) => {
            const normalizedPath = normalizePath(path);
            set(state => {
                const newExcluded = new Set(state.excludedFolders);
                newExcluded.delete(normalizedPath);
                saveExcludedFolders(Array.from(newExcluded));

                // Removing an exclusion must restore its images immediately,
                // for the same reason as `addExcludedFolder` above.
                const newState = { ...state, excludedFolders: newExcluded };
                const resultState = { ...newState, ...filterAndSort(newState) };
                const availableFilters = recalculateAvailableFilters(resultState.filteredImages);
                return { ...resultState, ...availableFilters };
            });
        },

        toggleFolderSelection: (path: string, ctrlKey: boolean) => {
            const normalizedPath = normalizePath(path);
            set(state => {
                const selection = new Set(state.selectedFolders);

                if (ctrlKey) {
                    // Multi-select: toggle this folder
                    if (selection.has(normalizedPath)) {
                        selection.delete(normalizedPath);
                    } else {
                        selection.add(normalizedPath);
                    }
                } else {
                    // Single select: replace all with this folder
                    // If clicking the same folder that's already the only selection, clear it
                    if (selection.size === 1 && selection.has(normalizedPath)) {
                        selection.clear();
                    } else {
                        selection.clear();
                        selection.add(normalizedPath);
                    }
                }

                const newState = { ...state, selectedFolders: selection };
                const resultState = { ...newState, ...filterAndSort(newState) };

                // Recalculate available filters based on the new filtered images
                const availableFilters = recalculateAvailableFilters(resultState.filteredImages);
                const finalState = { ...resultState, ...availableFilters };

                // Persist to IndexedDB
                saveSelectedFolders(Array.from(selection)).catch((error) => {
                    console.error('Failed to persist folder selection state', error);
                });

                return finalState;
            });
        },

        clearFolderSelection: () => {
            set(state => {
                const selection = new Set<string>();

                const newState = { ...state, selectedFolders: selection };
                const resultState = { ...newState, ...filterAndSort(newState) };

                // Recalculate available filters based on the new filtered images
                const availableFilters = recalculateAvailableFilters(resultState.filteredImages);
                const finalState = { ...resultState, ...availableFilters };

                // Persist to IndexedDB
                saveSelectedFolders([]).catch((error) => {
                    console.error('Failed to persist folder selection state', error);
                });

                return finalState;
            });
        },

        isFolderSelected: (path) => {
            const normalizedPath = normalizePath(path);
            return get().selectedFolders.has(normalizedPath);
        },



        setFolderEmoji: async (path, emoji) => {
            const normalizedPath = normalizePath(path);
            const { folderPreferences } = get();

            const existingPref = folderPreferences.get(normalizedPath) || { path: normalizedPath };
            const pref: FolderPreference = {
                ...existingPref,
                emoji
            };

            set(state => {
                const newPrefs = new Map(state.folderPreferences);
                if (emoji === undefined && pref.scanSubfolders === undefined) {
                    newPrefs.delete(normalizedPath);
                } else {
                    newPrefs.set(normalizedPath, pref);
                }
                return { folderPreferences: newPrefs };
            });

            if (emoji === undefined && pref.scanSubfolders === undefined) {
                await deleteFolderPreference(normalizedPath);
            } else {
                await saveFolderPreference(pref);
            }
        },

        setFolderScanSubfolders: async (path, scanSubfolders) => {
            const normalizedPath = normalizePath(path);
            const { folderPreferences } = get();
            
            const existingPref = folderPreferences.get(normalizedPath) || { path: normalizedPath };
            const pref: FolderPreference = {
                ...existingPref,
                scanSubfolders
            };

            set(state => {
                const newPrefs = new Map(state.folderPreferences);
                newPrefs.set(normalizedPath, pref);
                return { folderPreferences: newPrefs };
            });

            await saveFolderPreference(pref);
        },

        toggleIncludeSubfolders: () => {
            set(state => {
                const newValue = !state.includeSubfolders;
                localStorage.setItem('image-metahub-include-subfolders', String(newValue));
                const newState = { ...state, includeSubfolders: newValue };
                return { ...newState, ...filterAndSort(newState) };
            });
        },

        removeDirectory: (directoryId) => {
            const { directories, images, selectedFolders, folderPreferences } = get();
            const targetDirectory = directories.find(d => d.id === directoryId);
            const newDirectories = directories.filter(d => d.id !== directoryId);
            if (window.electronAPI) {
                localStorage.setItem('image-metahub-directories', JSON.stringify(newDirectories.map(d => d.path)));
            }
            const newImages = images.filter(img => img.directoryId !== directoryId);

            // Remove all selected folders belonging to this directory
            const updatedSelection = new Set(selectedFolders);
            const updatedPrefs = new Map(folderPreferences);

            if (targetDirectory) {
                const normalizedPath = normalizePath(targetDirectory.path);
                for (const folderPath of Array.from(updatedSelection)) {
                    const normalizedFolder = normalizePath(folderPath);
                    // Remove if it's the directory itself or starts with the directory path
                    if (normalizedFolder === normalizedPath || normalizedFolder.startsWith(normalizedPath + '/') || normalizedFolder.startsWith(normalizedPath + '\\')) {
                        updatedSelection.delete(folderPath);
                    }
                }

                for (const [folderPath, pref] of Array.from(updatedPrefs.entries())) {
                    const normalizedFolder = normalizePath(folderPath);
                    if (normalizedFolder === normalizedPath || normalizedFolder.startsWith(normalizedPath + '/') || normalizedFolder.startsWith(normalizedPath + '\\')) {
                        updatedPrefs.delete(folderPath);
                        
                        // Delete both the raw key and the normalized key to ensure we catch old stored records
                        // that didn't apply normalizePath before saving.
                        deleteFolderPreference(folderPath).catch(err => {
                            console.error('Failed to delete folder preference for', folderPath, err);
                        });
                        
                        if (folderPath !== normalizedFolder) {
                            deleteFolderPreference(normalizedFolder).catch(err => {
                                console.error('Failed to delete folder preference for', normalizedFolder, err);
                            });
                        }
                    }
                }
            }

            set(state => {
                const baseState = { ...state, directories: newDirectories, selectedFolders: updatedSelection, folderPreferences: updatedPrefs };
                return _updateState(baseState, newImages);
            });

            // Hygiene: a removed dir must not stay in the reprocess-pending
            // list (ids are paths, so a re-added folder would otherwise
            // rescan on connect).
            try {
                localStorage.setItem(
                    'image-metahub-reprocess-pending',
                    JSON.stringify(newDirectories.filter(d => d.reprocessPending).map(d => d.id)),
                );
            } catch { /* storage unavailable */ }

            saveSelectedFolders(Array.from(updatedSelection)).catch((error) => {
                console.error('Failed to persist folder selection state', error);
            });
        },

        reorderDirectories: (orderedIds) => set(state => {
            const orderedDirs = orderedIds
                .map(id => state.directories.find(d => d.id === id))
                .filter((d): d is Directory => d !== undefined);
            const remaining = state.directories.filter(d => !orderedIds.includes(d.id));
            const newDirectories = [...orderedDirs, ...remaining];

            if (window.electronAPI) {
                localStorage.setItem('image-metahub-directories', JSON.stringify(newDirectories.map(d => d.path)));
            }

            return { directories: newDirectories };
        }),

        setLoading: (loading) => set({ isLoading: loading }),
        setProgress: (progress) => set({ progress }),
        setEnrichmentProgress: (progress) => set({ enrichmentProgress: progress }),
        setIndexingState: (indexingState) => {
            if (indexingState !== 'indexing') {
                flushPendingMerges(true);
            }
            set({ indexingState });
        },
        setError: (error) => set({ error, success: null }),
        setSuccess: (success) => set({ success, error: null }),

        filterAndSortImages: () => set(state => filterAndSort(state)),

        resolveBaseModelsNow: async (options) => {
            if (!isBaseModelLookupAvailable()) return;

            // Collected over the whole library, not the filtered list: the
            // facet should offer every base model present in the collection,
            // even while a filter is narrowing the grid.
            const refs = collectCheckpointRefs(get().images);

            set({
                baseModelResolveStatus: {
                    state: 'resolving',
                    total: refs.length,
                    resolved: Object.keys(getBaseModelMap()).length,
                    fetched: 0,
                    error: null,
                },
            });

            const { resolved, fetched } = await resolveBaseModels(refs, options);
            if (refs.length === 0) {
                set({ baseModelResolveStatus: EMPTY_BASE_MODEL_STATUS });
                return;
            }

            // The table-change subscription has already refreshed the facets
            // and the filtered list by the time this resolves.
            set({
                baseModelResolveStatus: {
                    state: 'done',
                    total: refs.length,
                    resolved: Object.keys(getBaseModelMap()).length,
                    fetched,
                    error: resolved === 0 && fetched > 0 ? 'No base models could be resolved' : null,
                },
            });
        },

        clearBaseModelTable: async () => {
            await clearBaseModelTableRequest();
            set({ baseModelResolveStatus: EMPTY_BASE_MODEL_STATUS });
        },

        setBaseModelMapping: async (key, baseModel, checkpointName) => {
            if (!key) return;
            await setBaseModelMappingsRequest([{ key, baseModel, checkpointName }]);
            // No `set` here on purpose: writing the mapping notifies the table's
            // subscribers, and this store is one of them — it re-filters and
            // rebuilds the facet itself (see the subscription at the bottom of
            // this file). Setting state here too would just duplicate that pass.
        },

        setImages: (images) => {
            clearPendingQueue();
            set(state => _updateState(state, images));
        },

        addImages: (newImages) => {
            if (!newImages || newImages.length === 0) {
                return;
            }
            pendingImagesQueue.push(...newImages);
            scheduleFlush();
        },

        replaceDirectoryImages: (directoryId, newImages) => {
            clearPendingQueue();
            set(state => {
                // Remove all images from this directory
                const otherImages = state.images.filter(img => img.directoryId !== directoryId);
                // Add new images for this directory
                const allImages = [...otherImages, ...newImages];
                return _updateState(state, allImages);
            });
        },

        mergeImages: (updatedImages) => {
            if (!updatedImages || updatedImages.length === 0) {
                return;
            }

            const isIndexing = get().indexingState === 'indexing';
            if (isIndexing) {
                pendingMergeQueue.push(...updatedImages);
                scheduleMergeFlush();
                return;
            }

            flushPendingImages();
            flushPendingMerges();
            set(state => {
                const updates = new Map(updatedImages.map(img => [img.id, img]));
                const merged = state.images.map(img => {
                    const updated = updates.get(img.id);
                    if (updated) {
                        return {
                            ...updated,
                            isFavorite: img.isFavorite,
                            tags: img.tags,
                            autoTags: img.autoTags,
                            isAutoTagged: img.isAutoTagged,
                            metadataTags: img.metadataTags,
                            stackGroupId: img.stackGroupId,
                            isStackAnalyzed: img.isStackAnalyzed,
                            similarityGroupId: img.similarityGroupId,
                            isSimilarityAnalyzed: img.isSimilarityAnalyzed,
                        };
                    }
                    return img;
                });
                return _updateState(state, merged);
            });
        },

        clearImages: (directoryId?: string) => set(state => {
            clearPendingQueue();
            if (directoryId) {
                const newImages = state.images.filter(img => img.directoryId !== directoryId);
                return _updateState(state, newImages);
            } else {
                return _updateState(state, []);
            }
        }),

        removeImages: (imageIds) => {
            const idsToRemove = new Set(imageIds);
            flushPendingImages();
            set(state => {
                // The file behind each id is gone or changed — its
                // annotation (and pipeline stamps) dies with it.
                const withClearedAnnotations = clearAnnotationsForRemovedImages(state, idsToRemove);
                const remainingImages = withClearedAnnotations.images.filter(img => !idsToRemove.has(img.id));
                return _updateState(withClearedAnnotations, remainingImages);
            });
        },

        removeImagesByPaths: (paths) => {
            const pathsToRemove = new Set(paths.map(p => normalizePath(p).toLowerCase())); // Normalize and lowercase
            flushPendingImages();

            set(state => {
                const { directories } = state;
                // Create directory map for fast lookup
                const dirMap = new Map<string, string>();
                directories.forEach(dir => dirMap.set(dir.id, normalizePath(dir.path)));

                const removedIds = new Set<string>();
                const remainingImages = state.images.filter(img => {
                    const dirPath = dirMap.get(img.directoryId || '');
                    if (!dirPath) return true; // Keep if we can't determine path

                    const relativePath = getRelativeImagePath(img);
                    const fullPath = joinPath(dirPath, relativePath);
                    const normalizedFullPath = normalizePath(fullPath).toLowerCase();

                    if (pathsToRemove.has(normalizedFullPath)) {
                        removedIds.add(img.id);
                        return false;
                    }
                    return true;
                });

                const withClearedAnnotations = clearAnnotationsForRemovedImages(state, removedIds);
                if (remainingImages.length === state.images.length && withClearedAnnotations === state) return state;
                return _updateState(withClearedAnnotations, remainingImages);
            });
        },

        removeImage: (imageId) => {
            flushPendingImages();
            set(state => {
                const withClearedAnnotations = clearAnnotationsForRemovedImages(state, new Set([imageId]));
                const remainingImages = withClearedAnnotations.images.filter(img => img.id !== imageId);
                return _updateState(withClearedAnnotations, remainingImages);
            });
        },

        recordDeletedImagesForUndo: (images, options) => {
            const sourceAnnotations = options?.annotations ?? get().annotations;
            const records: DeleteUndoRecord[] = [];
            for (const image of images) {
                if (!image?.id || !image?.directoryId) continue;
                records.push({
                    id: image.id,
                    name: image.name,
                    directoryId: image.directoryId,
                    lastModified: image.lastModified,
                    annotation: sourceAnnotations.get(image.id),
                });
            }
            if (records.length === 0) return;
            __undoStack.push({
                kind: 'delete',
                description: `Delete ${records.length} image${records.length > 1 ? 's' : ''}`,
                records,
            });
            while (__undoStack.length > MAX_UNDO_STACK) {
                __undoStack.shift();
            }
            set({ undoAvailable: __undoStack.length > 0 });
        },

        updateImage: (imageId, newName) => {
            set(state => {
                const updatedImages = state.images.map(img => img.id === imageId ? { ...img, name: newName } : img);
                // No need to recalculate filters for a simple name change
                return { ...state, ...filterAndSort({ ...state, images: updatedImages }), images: updatedImages };
            });
        },

        /**
         * Preserve derived data across an in-app move/rename — see the
         * ImageState doc block. Ordering is the design:
         *
         *  1. beginRelocation runs SYNCHRONOUSLY, before the first await, so
         *     the watcher's debounced rename compound (unlink old + add new)
         *     can never catch a half-registered batch.
         *  2. The re-key completes BEFORE the in-memory remap: store images
         *     and the annotations map stay mutually consistent (both still on
         *     the old ids) across every await, so an intervening watcher or
         *     timer update can never pair a new id with an old annotation.
         *  3. The main-process IPC is awaited before the single set() so the
         *     moved file's fresh mtime (stat'ed in main — an EXDEV copy+delete
         *     resets birthtime, which the thumbnail key and cache diff both
         *     rely on) folds into the same write.
         */
        relocateImages: async (moves, options) => {
            const folderCaches = options?.folderCaches ?? [];
            if (!moves || moves.length === 0) {
                // A folder rename can affect an (almost) empty folder whose
                // metadata cache still needs its cache-level rewrite.
                if (folderCaches.length > 0) {
                    await relocateDerivedFiles([], folderCaches);
                }
                return;
            }

            beginRelocation(moves);

            // A semantic round in flight captured its payload BEFORE the move
            // (old ids): its vectors land under the old ids, and its
            // per-chunk stamping loop looks up annotations by the payload's
            // old ids — which the re-key removes, so it silently stamps
            // nothing. The moved images drop their stamp instead, and the
            // follow-up round enqueued below re-embeds them under the new ids.
            const semanticBusy = processingQueue.hasPendingOrRunning('semantic');
            const preMoveAnnotations = new Map(get().annotations);
            const unstamped: ImageAnnotations[] = [];
            if (semanticBusy) {
                const unstampedAt = Date.now();
                for (const move of moves) {
                    const annotation = preMoveAnnotations.get(move.oldImageId);
                    if (!annotation) continue;
                    unstamped.push({
                        ...annotation,
                        imageId: move.newImageId,
                        isSemanticIndexed: false,
                        updatedAt: unstampedAt,
                    });
                }
            }

            try {
                await rekeyAnnotations(moves);
                await rekeyImageVectors(moves);
                syncAlbumsAfterRelocation(moves);
                syncLensesAfterRelocation(moves);
                // Persist the un-stamp as well as setting it in memory: if the
                // app closes before the follow-up round, the surviving DB
                // record must still carry the open gate (a stamped record with
                // no vectors would otherwise never re-embed).
                if (unstamped.length > 0) {
                    await bulkSaveAnnotations(unstamped).catch((error) => {
                        console.warn('[Relocation] Failed to persist semantic un-stamps:', error);
                    });
                }

                for (const move of moves) {
                    thumbnailManager.renameEntry(move.oldImageId, move.newImageId);
                }

                // Main-process artifacts: thumbnail .webp + JSON metadata-cache
                // record. A miss is benign — the file just re-parses.
                const results = await relocateDerivedFiles(moves, folderCaches);
                const freshLastModified = new Map<string, number>();
                const cacheMissErrors = new Set<string>();
                for (const result of results) {
                    if (typeof result.newLastModified === 'number') {
                        freshLastModified.set(result.newImageId, result.newLastModified);
                    }
                    if (!result.cacheMoved) {
                        if (folderCaches.length > 0) {
                            // A folder-level failure affects every move alike;
                            // aggregate it instead of logging once per image.
                            cacheMissErrors.add(result.error || 'unknown error');
                        } else {
                            console.warn(
                                `[Relocation] Metadata cache not moved for ${result.newImageId}` +
                                `${result.error ? ` (${result.error})` : ''} — the file will be re-parsed.`,
                            );
                        }
                    }
                }
                if (folderCaches.length > 0 && cacheMissErrors.size > 0) {
                    console.warn(
                        `[Relocation] Folder metadata cache not moved for ${moves.length} image(s): ` +
                        `${Array.from(cacheMissErrors).join(', ')} — files will be re-parsed.`,
                    );
                }

                const byOldId = new Map<string, ImageRelocationMove>();
                for (const move of moves) byOldId.set(move.oldImageId, move);
                const remapId = (id: string) => byOldId.get(id)?.newImageId ?? id;

                set(state => {
                    const relocatedTargetIds = new Set(
                        moves.map(move => move.newImageId.toLowerCase()),
                    );
                    const images: IndexedImage[] = [];
                    for (const img of state.images) {
                        const move = byOldId.get(img.id);
                        if (move) {
                            const rebased = rebaseRelocatedImage(img, move);
                            const fresh = freshLastModified.get(move.newImageId);
                            images.push(typeof fresh === 'number' ? { ...rebased, lastModified: fresh } : rebased);
                            continue;
                        }
                        // A pre-existing entry for the new identity is either a
                        // stale leftover for that path or a watcher 'add' that
                        // raced the remap (dedupe saw the old ids). The re-keyed
                        // entry replaces it — same rule the cache relocation uses.
                        if (relocatedTargetIds.has(img.id.toLowerCase())) continue;
                        images.push(img);
                    }

                    const annotations = new Map(state.annotations);
                    for (const move of moves) {
                        const annotation = annotations.get(move.oldImageId);
                        if (!annotation) continue;
                        annotations.delete(move.oldImageId);
                        annotations.set(move.newImageId, semanticBusy
                            ? { ...annotation, imageId: move.newImageId, isSemanticIndexed: false }
                            : { ...annotation, imageId: move.newImageId });
                    }

                    const selectedImages = new Set<string>();
                    for (const id of state.selectedImages) selectedImages.add(remapId(id));

                    const selectedImage = state.selectedImage && byOldId.has(state.selectedImage.id)
                        ? rebaseRelocatedImage(state.selectedImage, byOldId.get(state.selectedImage.id)!)
                        : state.selectedImage;

                    // The drill-down context needs no id remapping: it holds
                    // the stack's GROUP KEY, and the re-keyed annotations
                    // (above) carry the moved images' group fields with them —
                    // live membership follows the move on its own.

                    const semanticHits = state.semanticHits
                        ? state.semanticHits.map(hit => {
                            const move = byOldId.get(hit.imageId);
                            return move ? { ...hit, imageId: move.newImageId } : hit;
                        })
                        : state.semanticHits;

                    const draggedItems = state.draggedItems.map(item => {
                        const move = item.id ? byOldId.get(item.id) : undefined;
                        return move
                            ? { ...item, id: move.newImageId, name: move.newName, directoryId: move.targetRootId, sourcePath: move.newAbsolutePath }
                            : item;
                    });

                    // Images already carry their merged annotation fields, but
                    // re-apply anyway: it also catches an annotation that was
                    // loaded from the DB without ever being merged onto its image.
                    const imagesWithAnnotations = applyAnnotationsToImages(images, annotations);
                    const next = {
                        ...state,
                        images: imagesWithAnnotations,
                        annotations,
                        selectedImages,
                        selectedImage,
                        selectionAnchorId: state.selectionAnchorId ? remapId(state.selectionAnchorId) : null,
                        semanticHits,
                        draggedItems,
                    };
                    // filterAndSort directly (the updateImage pattern), never
                    // _updateState: the latter early-outs when
                    // applyAnnotationsToImages reports "no changes" and would
                    // leave filteredImages holding the OLD ids.
                    return {
                        ...next,
                        ...filterAndSort(next),
                        images: imagesWithAnnotations,
                    };
                });

                if (semanticBusy) {
                    // Re-embed the moved images under their new ids, after the
                    // running round (enqueueOnce appends — a RUNNING job never
                    // swallows a new enqueue).
                    void get().semanticIndexImages();
                }

                // Late writers: a running auto-tag round persists annotations
                // captured with the old ids, and the semantic round above can
                // still persist old-id vectors. Sweep the old ids once the
                // processing queue has drained, then realign the worker's
                // vector heap with the re-keyed DB — only when the module was
                // actually loaded; otherwise its next ensureInitialized()
                // restores the re-keyed records anyway.
                setTimeout(() => {
                    void (async () => {
                        await processingQueue.waitForIdle(120_000);
                        const live = new Set(get().images.map(img => img.id.toLowerCase()));
                        // Guard against a move-back: an old id that has become
                        // live again must not be swept.
                        const staleIds = moves
                            .map(move => move.oldImageId)
                            .filter(id => !live.has(id.toLowerCase()));
                        try {
                            const coordinator = await getSemanticCoordinator();
                            if (staleIds.length > 0) {
                                for (const id of staleIds) void deleteAnnotation(id);
                                await coordinator.removeImages(staleIds);
                            }
                            if (
                                staleIds.length > 0
                                && !processingQueue.hasPendingOrRunning('semantic')
                                && coordinator.getStatus().indexed > 0
                            ) {
                                await coordinator.refreshIndex();
                            }
                        } catch (error) {
                            console.warn('[Relocation] Deferred cleanup failed:', error);
                        }
                    })();
                }, RELOCATION_SWEEP_DELAY_MS);
            } catch (error) {
                // A failed relocation must never break the move flow — the
                // files have already moved on disk; at worst the pipeline
                // reprocesses them (the pre-refactor behaviour).
                console.error('[Relocation] Failed to relocate derived data:', error);
            } finally {
                endRelocation(moves);
            }
        },

        /**
         * Move the folder-management side of a rename: the root's own path/id,
         * folder preferences, selected/excluded paths, and the localStorage
         * records that key roots by path (library list, watcher enablement,
         * reprocess-pending flags). Image ids and derived data are handled by
         * relocateImages — this action must run with the same old/new paths.
         */
        applyFolderRenameState: async (oldFolderPath, newFolderPath) => {
            const oldClean = stripTrailingSeparators(oldFolderPath);
            const newClean = stripTrailingSeparators(newFolderPath);
            const oldNorm = normalizePath(oldClean);
            const newNorm = normalizePath(newClean);
            if (!oldNorm || !newNorm || oldClean === newClean) return;

            const state = get();
            const directoryIdRemap = new Map<string, string>();
            const pathRemapByNorm = new Map<string, string>();

            const hasDirectoryPathChange = state.directories.some((dir) => {
                const dirNorm = normalizePath(stripTrailingSeparators(dir.path));
                return dirNorm === oldNorm || dirNorm.startsWith(`${oldNorm}/`);
            });
            const directories = !hasDirectoryPathChange
                ? state.directories
                : state.directories.map((dir) => {
                const dirClean = stripTrailingSeparators(dir.path);
                const dirNorm = normalizePath(dirClean);
                const affected =
                    dirNorm === oldNorm || dirNorm.startsWith(`${oldNorm}/`);
                if (!affected) return dir;

                const suffix = dirClean.slice(oldClean.length);
                const newPath = newClean + suffix;
                const newName = folderDisplayName(newPath);
                const isPathId = normalizePath(dir.id) === dirNorm;
                const newId = isPathId ? newPath : dir.id;
                directoryIdRemap.set(dir.id, newId);
                pathRemapByNorm.set(dirNorm, newPath);

                const updated: Directory = {
                    ...dir,
                    id: newId,
                    path: newPath,
                    name: newName,
                };
                // Electron's mock directory handle is a plain object; keep its
                // display name in sync when it can be copied safely.
                if (dir.handle && typeof dir.handle === 'object') {
                    try {
                        updated.handle = {
                            ...(dir.handle as unknown as Record<string, unknown>),
                            name: newName,
                        } as unknown as FileSystemDirectoryHandle;
                    } catch {
                        // Native (browser) handles are not spreadable — keep it.
                    }
                }
                return updated;
            });

            const {
                preferences: folderPreferences,
                changed: changedPreferences,
            } = rekeyFolderPreferences(
                state.folderPreferences,
                oldFolderPath,
                newFolderPath,
            );
            const selectedRekey = rekeyPathSet(
                state.selectedFolders,
                oldFolderPath,
                newFolderPath,
            );
            const excludedRekey = rekeyPathSet(
                state.excludedFolders,
                oldFolderPath,
                newFolderPath,
            );

            const nextState = {
                ...state,
                directories,
                folderPreferences,
                selectedFolders: selectedRekey.values,
                excludedFolders: excludedRekey.values,
            };
            // Folders are a visibility filter input, so re-run filtering
            // directly (the addExcludedFolder pattern) rather than relying on
            // an image-list change.
            set({ ...nextState, ...filterAndSort(nextState) });

            // ── Persistence (best-effort; the in-memory state is the truth) ──
            const storage =
                typeof localStorage !== 'undefined'
                    ? localStorage
                    : typeof window !== 'undefined' && window.localStorage
                      ? window.localStorage
                      : null;

            const mapStoredId = (id: string): string => {
                const direct = directoryIdRemap.get(id);
                if (direct) return direct;
                const byPath = pathRemapByNorm.get(normalizePath(id));
                return byPath ?? id;
            };

            if (storage) {
                if (directoryIdRemap.size > 0) {
                    try {
                        storage.setItem(
                            'image-metahub-directories',
                            JSON.stringify(directories.map((d) => d.path)),
                        );
                    } catch { /* storage unavailable */ }
                }

                try {
                    const rawWatchers = storage.getItem('image-metahub-directory-watchers');
                    if (rawWatchers) {
                        const parsed = JSON.parse(rawWatchers) as Record<
                            string,
                            { enabled?: boolean; path?: string }
                        >;
                        const remapped: Record<string, { enabled?: boolean; path?: string }> = {};
                        let changed = false;
                        for (const [id, value] of Object.entries(parsed)) {
                            const mappedId = mapStoredId(id);
                            const mappedPath = value?.path
                                ? mapStoredId(value.path)
                                : value?.path;
                            if (mappedId !== id || mappedPath !== value?.path) {
                                changed = true;
                            }
                            remapped[mappedId] = {
                                ...value,
                                ...(mappedPath ? { path: mappedPath } : {}),
                            };
                        }
                        if (changed) {
                            storage.setItem(
                                'image-metahub-directory-watchers',
                                JSON.stringify(remapped),
                            );
                        }
                    }
                } catch { /* malformed or unavailable — best-effort */ }

                try {
                    const rawPending = storage.getItem('image-metahub-reprocess-pending');
                    if (rawPending) {
                        const parsed = JSON.parse(rawPending);
                        if (Array.isArray(parsed)) {
                            const remapped = parsed.map((id) =>
                                typeof id === 'string' ? mapStoredId(id) : id,
                            );
                            if (remapped.some((id, i) => id !== parsed[i])) {
                                storage.setItem(
                                    'image-metahub-reprocess-pending',
                                    JSON.stringify(remapped),
                                );
                            }
                        }
                    }
                } catch { /* malformed or unavailable — best-effort */ }
            }

            if (selectedRekey.changed) {
                saveSelectedFolders(Array.from(selectedRekey.values)).catch((error) => {
                    console.error('Failed to persist folder selection state', error);
                });
            }
            if (excludedRekey.changed) {
                saveExcludedFolders(Array.from(excludedRekey.values)).catch((error) => {
                    console.error('Failed to persist excluded folders', error);
                });
            }
            if (changedPreferences.length > 0) {
                for (const { oldKey, pref } of changedPreferences) {
                    void deleteFolderPreference(oldKey)
                        .catch((error) => {
                            console.error('Failed to delete folder preference for', oldKey, error);
                        })
                        .then(() => saveFolderPreference(pref))
                        .catch((error) => {
                            console.error('Failed to save folder preference for', pref.path, error);
                        });
                }
            }
        },

        updateImageDimensions: (imageId, dimensions) => {
            pendingDimensionUpdates.set(imageId, dimensions);
            if (!pendingDimensionTimer) {
                pendingDimensionTimer = setTimeout(() => {
                    flushDimensionUpdates();
                }, 200); // Batch every 200ms
            }
        },

        clearAllThumbnails: () => {
            set(state => {
                const nextImages = state.images.map(img => {
                    if (img.thumbnailStatus === 'ready' || img.thumbnailUrl) {
                        return {
                            ...img,
                            thumbnailStatus: undefined as any,
                            thumbnailUrl: undefined
                        };
                    }
                    return img;
                });
                
                let nextSelectedImage = state.selectedImage;
                if (nextSelectedImage && (nextSelectedImage.thumbnailStatus === 'ready' || nextSelectedImage.thumbnailUrl)) {
                    nextSelectedImage = {
                        ...nextSelectedImage,
                        thumbnailStatus: undefined as any,
                        thumbnailUrl: undefined
                    };
                }

                return {
                    ..._updateState(state, nextImages),
                    selectedImage: nextSelectedImage
                };
            });
        },

        setImageThumbnail: (imageId, data) => {
            const preState = get();
            const preImage = getImageById(preState, imageId);

            if (!preImage) {
                return;
            }

            const nextThumbnailUrl = data.thumbnailUrl ?? preImage.thumbnailUrl;
            const nextThumbnailHandle = data.thumbnailHandle ?? preImage.thumbnailHandle;
            const nextThumbnailStatus = data.status;
            const nextThumbnailError = data.error ?? (data.status === 'error'
                ? 'Failed to load thumbnail'
                : preImage.thumbnailError);

            const lastState = lastThumbnailState.get(imageId);
            if (
                lastState &&
                lastState.url === nextThumbnailUrl &&
                lastState.handle === nextThumbnailHandle &&
                lastState.status === nextThumbnailStatus &&
                lastState.error === nextThumbnailError
            ) {
                return; // Identical to last applied payload
            }

            if (
                preImage.thumbnailUrl === nextThumbnailUrl &&
                preImage.thumbnailHandle === nextThumbnailHandle &&
                preImage.thumbnailStatus === nextThumbnailStatus &&
                preImage.thumbnailError === nextThumbnailError
            ) {
                lastThumbnailState.set(imageId, {
                    url: nextThumbnailUrl,
                    handle: nextThumbnailHandle,
                    status: nextThumbnailStatus,
                    error: nextThumbnailError,
                });
                return;
            }

            if (thumbnailUpdateInProgress.has(imageId)) {
                return;
            }

            thumbnailUpdateInProgress.add(imageId);

            try {
                set(state => {
                    // CIRCUIT BREAKER: Prevent excessive updates
                    const now = Date.now();
                    const stats = thumbnailUpdateTimestamps.get(imageId) || { count: 0, lastUpdate: now };

                    if (now - stats.lastUpdate > 1000) {
                        stats.count = 0;
                        stats.lastUpdate = now;
                    }

                    stats.count++;
                    thumbnailUpdateTimestamps.set(imageId, stats);

                    if (stats.count > 10) {
                        console.warn(`⚠️ Circuit breaker activated: ${imageId} received ${stats.count} updates in 1s. Blocking update.`);
                        return state;
                    }

                    const currentImage = getImageById(state, imageId);

                    if (!currentImage) {
                        return state;
                    }

                    const nextThumbnailUrl = data.thumbnailUrl ?? currentImage.thumbnailUrl;
                    const nextThumbnailHandle = data.thumbnailHandle ?? currentImage.thumbnailHandle;
                    const nextThumbnailStatus = data.status;
                    const nextThumbnailError = data.error ?? (data.status === 'error'
                        ? 'Failed to load thumbnail'
                        : currentImage.thumbnailError);

                    if (
                        currentImage.thumbnailUrl === nextThumbnailUrl &&
                        currentImage.thumbnailHandle === nextThumbnailHandle &&
                        currentImage.thumbnailStatus === nextThumbnailStatus &&
                        currentImage.thumbnailError === nextThumbnailError
                    ) {
                        return state;
                    }

                    const updateList = (list: IndexedImage[]) => {
                        const index = list.findIndex(img => img.id === imageId);
                        if (index === -1) {
                            return list;
                        }

                        const current = list[index];

                        if (
                            current.thumbnailUrl === nextThumbnailUrl &&
                            current.thumbnailHandle === nextThumbnailHandle &&
                            current.thumbnailStatus === nextThumbnailStatus &&
                            current.thumbnailError === nextThumbnailError
                        ) {
                            return list;
                        }

                        const newList = [...list];
                        newList[index] = {
                            ...list[index],
                            thumbnailUrl: nextThumbnailUrl,
                            thumbnailHandle: nextThumbnailHandle,
                            thumbnailStatus: nextThumbnailStatus,
                            thumbnailError: nextThumbnailError,
                        };
                        return newList;
                    };

                    const updatedImages = updateList(state.images);
                    const updatedFilteredImages = updateList(state.filteredImages);

                    if (updatedImages === state.images && updatedFilteredImages === state.filteredImages) {
                        return state;
                    }

                    lastThumbnailState.set(imageId, {
                        url: nextThumbnailUrl,
                        handle: nextThumbnailHandle,
                        status: nextThumbnailStatus,
                        error: nextThumbnailError,
                    });

                    return {
                        ...state,
                        images: updatedImages,
                        filteredImages: updatedFilteredImages,
                    };
                });
            } finally {
                thumbnailUpdateInProgress.delete(imageId);
            }
        },

        setSearchQuery: (query) => {
            if (!(query ?? '').trim()) {
                // Clearing the search bar also clears semantic hits and any
                // pending search. Delegating to clearSemanticSearch keeps the
                // two clear paths in lockstep — it restores the previous
                // (durable) sort order when 'relevance' was active (§8.2).
                get().clearSemanticSearch();
                set(state => ({ ...filterAndSort({ ...state, searchQuery: query }), searchQuery: query }));
                return;
            }
            set(state => ({ ...filterAndSort({ ...state, searchQuery: query }), searchQuery: query }));
            // Phase 6 (§9): typing → semantic search, but only in semantic
            // mode. Fire-and-forget — the action has its own 300 ms debounce
            // + latest-query-wins seq and gates internally (status
            // 'unavailable' when the feature is off, which the hidden toggle
            // never surfaces). In 'off' mode the query stays pure keyword.
            if (get().semanticMode === 'semantic') {
                void get().runSemanticSearch(query);
            }
        },

        setFilterOptions: (options) => set({
            availableModels: options.models,
            availableLoras: options.loras,
            availableSchedulers: options.schedulers,
            availableDimensions: options.dimensions,
        }),

        setSelectedFilters: (filters) => set(state => ({
            ...filterAndSort({
                ...state,
                selectedModels: filters.models ?? state.selectedModels,
                selectedBaseModels: filters.baseModels ?? state.selectedBaseModels,
                selectedLoras: filters.loras ?? state.selectedLoras,
                selectedSchedulers: filters.schedulers ?? state.selectedSchedulers,
            }),
            selectedModels: filters.models ?? state.selectedModels,
            selectedBaseModels: filters.baseModels ?? state.selectedBaseModels,
            selectedLoras: filters.loras ?? state.selectedLoras,
            selectedSchedulers: filters.schedulers ?? state.selectedSchedulers,
        })),

        setAdvancedFilters: (filters) => set(state => ({
            ...filterAndSort({ ...state, advancedFilters: filters }),
            advancedFilters: filters,
        })),

        setSortOrder: (order) => {
          set(state => ({ ...filterAndSort({ ...state, sortOrder: order }), sortOrder: order }));
          // Persist to settings — except the ephemeral sorts, which exist
          // only while their view/overlay is on screen ('relevance' for
          // semantic hits, 'stack-desc'/'stack-asc' for the Stacks view).
          // Persisting one would re-inject it on every launch (App.tsx syncs
          // settings → store) and leave the Library sort box showing a value
          // its option list doesn't contain.
          if (!isEphemeralSort(order)) useSettingsStore.getState().setSortOrder(order);
        },

        setTableSort: (field, direction) => set(state => ({
            // The new field/direction must be merged BEFORE filterAndSort
            // runs, or the returned list would be ordered by the previous
            // column for one update.
            ...filterAndSort({ ...state, tableSortField: field, tableSortDirection: direction }),
            tableSortField: field,
            tableSortDirection: direction,
        })),

        reshuffle: () => set(state => {
            const newSeed = Date.now();
            return {
                ...filterAndSort({ ...state, randomSeed: newSeed }),
                randomSeed: newSeed
            };
        }),

        setSelectedImage: (image) => {
            set({ selectedImage: image });
        },
        setFocusedImageIndex: (index) => set({ focusedImageIndex: index }),
        setFullscreenMode: (isFullscreen) => set({ isFullscreenMode: isFullscreen }),

        // Clustering removed — these are no-ops retained for interface compatibility
        startClustering: async (_directoryPath: string, _scanSubfolders: boolean, _threshold: number) => {
            console.warn('Clustering has been removed. Use library similarity stacks instead.');
        },

        cancelClustering: () => {
            // No-op: clustering removed
        },

        setClusters: (clusters) => set({ clusters }),

        setClusteringProgress: (progress) => set({ clusteringProgress: progress }),

        setSimilarityGroupProgress: (progress) => set({ similarityGroupProgress: progress }),
        setPipelinePhase: (phase) => set({ pipelinePhase: phase }),

        setClusterNavigationContext: (images) => set({ clusterNavigationContext: images }),

        handleClusterImageDeletion: (deletedImageIds: string[]) => {
            const { clusters } = get();
            if (clusters.length === 0) return;

            // clusteringEngine removed — handleClusterImageDeletion is a no-op
        },

        // Auto-Tagging Actions (Phase 3)
        startAutoTagging: async (directoryPath, scanSubfolders, options) => {
            // In-flight coalesce: a second request (e.g. the manual button
            // while the round's library-scoped phase runs) joins the running
            // run instead of clobbering the worker's onmessage.
            if (get().isAutoTagging && __autoTagInFlight) {
                return __autoTagInFlight;
            }

            // Premium-only AND master-toggle-gated — there is no fallback
            // without the ai-intelligence module, so skip before doing any
            // work (no-op for non-premium or when the user turned model-
            // loading AI features off).
            if (!isAiModelFeaturesEnabled()) {
                console.log('[AutoTag] AI features not enabled — skipping');
                return;
            }

            const { images, filteredImages, annotations, directories, autoTaggingWorker: existingWorker } = get();

            // Scope: the pipeline round tags the WHOLE library ('library' —
            // connected dirs only, so offline drives aren't re-tagged from
            // stale memory); the manual Auto-Tag button tags the current view.
            const scope = options?.scope ?? 'view';
            const sourceImages = scope === 'library'
                ? images.filter(img =>
                    directories.some(d => d.id === img.directoryId && d.isConnected !== false))
                : filteredImages;

            if (sourceImages.length === 0) {
                console.log(`[AutoTag] No images in ${scope} scope to auto-tag`);
                return;
            }

            // Filter to images that still need auto-tagging (or search
            // enrichment) BEFORE creating the worker. The enrichment gate
            // re-includes previously-tagged, version-less images exactly once
            // so they pick up the structured pass — concept chips plus the
            // hidden synonym vocabulary for the semantic index.
            const taggingImages = sourceImages.filter(img => {
                const annotation = annotations.get(img.id);
                return needsSearchEnrichment(annotation);
            }).map(img => ({
                id: img.id,
                prompt: img.prompt,
                models: img.models,
                loras: img.loras,
            }));

            if (taggingImages.length === 0) {
                console.log(`[AutoTag] No images need enrichment (${scope} scope) — nothing to do`);
                return;
            }

            // Resolve the model this run would use. The default lives in
            // aiBridge (TAG_GENERATION_MODEL_ID); '' (fresh install) means
            // "the default" — compare the RESOLVED id so '' and the default
            // id reuse each other's worker. The cache key must use the same
            // resolved id the module will actually run.
            const aiTagModel = useSettingsStore.getState().aiTagModel;
            const resolvedTagModelId = await resolveTagModelIdForCache(aiTagModel);
            // Cache the untruncated result (module cap) and apply the run's
            // display cap at persistence time — otherwise a one-off topN
            // would permanently truncate the cached concepts.
            const topN = options?.topN ?? MAX_TAGS_PER_IMAGE;

            // A run token makes cache hydration abortable: Clear Auto-Tags /
            // Reprocess cancel an in-flight run before wiping annotations,
            // and a hydration batch that resolves after that wipe must not
            // write the old tags back.
            const runSeq = ++__autoTagRunSeq;

            // Resolve-on-complete: the returned promise settles when the run
            // ends ('complete' / 'error' / cancel). The pipeline round awaits
            // it before running the semantic phase so the fresh tags and
            // synonyms land in the index — strictly sequenced. Created BEFORE
            // any async work so a concurrent caller coalesces onto the run.
            const runPromise = new Promise<void>((resolve) => {
                __autoTagResolve = resolve;
            });
            __autoTagInFlight = runPromise;

            set({
                isAutoTagging: true,
                autoTaggingProgress: { current: 0, total: taggingImages.length, message: 'Checking prompt cache...' },
            });

            const finishRun = (): void => {
                const resolveAutoTag = __autoTagResolve;
                __autoTagResolve = null;
                __autoTagInFlight = null;
                resolveAutoTag?.();
            };

            // ── Group by the EXACT prompt the worker would receive ────────
            // The LLM sees `image.prompt` and nothing else (models/loras are
            // unused on that path), so one representative per distinct prompt
            // is enough — and prompt-less images need no model at all.
            const promptGroups = new Map<string, TaggingImage[]>();
            const emptyPromptImages: TaggingImage[] = [];
            for (const image of taggingImages) {
                const prompt = image.prompt || '';
                if (!prompt.trim()) {
                    emptyPromptImages.push(image);
                    continue;
                }
                const group = promptGroups.get(prompt);
                if (group) group.push(image);
                else promptGroups.set(prompt, [image]);
            }

            // ── Batch persistence ─────────────────────────────────────────
            // Hydration can land thousands of images at once; the streaming
            // path's per-image `set` is O(n) per image (O(n²) per run). One
            // annotation rewrite + one state patch per batch keeps a
            // cache-served library fast. The record shape is the streaming
            // path's (spread-first, stamp + semantic re-index included).
            const persistEnrichmentBatch = (
                items: Array<{ imageId: string; tags: string[]; synonyms?: string[] }>,
                generatedAt: number,
            ): void => {
                if (items.length === 0) return;
                const { annotations: currentAnnotations } = get();
                const updated: ImageAnnotations[] = [];
                for (const item of items) {
                    const current = currentAnnotations.get(item.imageId);
                    const existingAutoTags = current?.autoTags ?? [];
                    updated.push({
                        // Spread first — preserves stackGroupId /
                        // similarityGroupId / isStackAnalyzed /
                        // isSimilarityAnalyzed (see toggleFavorite).
                        ...current,
                        imageId: item.imageId,
                        isFavorite: current?.isFavorite ?? false,
                        tags: current?.tags ?? [],
                        autoTags: [...new Set([...existingAutoTags, ...item.tags.slice(0, topN)])],
                        metadataTags: current?.metadataTags ?? [],
                        addedAt: current?.addedAt ?? generatedAt,
                        updatedAt: generatedAt,
                        isAutoTagged: true,
                        // A fresh model list REPLACES prior-pass vocabulary —
                        // the field is a per-run product of the model, never
                        // user-edited. Absent (rule-based fallback) keeps the
                        // previous vocabulary: clearing it would be permanent
                        // because the stamp below closes the gate.
                        synonymTags: item.synonyms ?? current?.synonymTags ?? [],
                        searchTagVersion: SEARCH_ENRICHMENT_VERSION,
                        // Fresh auto-tags feed the index text — clearing the
                        // stamp re-queues the image for the semantic phase.
                        isSemanticIndexed: false,
                    });
                }

                // bulkSaveAnnotations updates its in-memory map synchronously
                // and chunks the IndexedDB write; the state patch below is
                // what the pipeline reads, so the write can be fire-and-forget.
                void bulkSaveAnnotations(updated)
                    .catch(error => console.warn('Failed to persist auto-tags as annotations:', error));

                set(state => {
                    const newAnnotations = new Map(state.annotations);
                    for (const annotation of updated) newAnnotations.set(annotation.imageId, annotation);
                    const byId = new Map(updated.map(annotation => [annotation.imageId, annotation]));
                    const patchList = (list: IndexedImage[]) => list.map(img => {
                        const annotation = byId.get(img.id);
                        return annotation
                            ? { ...img, tags: mergeAnnotationTags(annotation), autoTags: annotation.autoTags, metadataTags: annotation.metadataTags, isAutoTagged: annotation.isAutoTagged, synonymTags: annotation.synonymTags ?? [], searchTagVersion: annotation.searchTagVersion }
                            : img;
                    });
                    return {
                        ...state,
                        annotations: newAnnotations,
                        images: patchList(state.images),
                        filteredImages: patchList(state.filteredImages),
                    };
                });
            };

            // ── Resolve the enrichment for every distinct prompt ──────────
            const promptList = [...promptGroups.keys()];
            let cacheHits = new Map<string, PromptEnrichmentRecord>();
            try {
                cacheHits = await getPromptEnrichments(promptList.map(prompt => ({
                    modelId: resolvedTagModelId,
                    enrichmentVersion: SEARCH_ENRICHMENT_VERSION,
                    prompt,
                })));
            } catch (error) {
                console.warn('[AutoTag] Prompt cache read failed — continuing without it:', error);
            }
            if (__autoTagRunSeq !== runSeq) return runPromise;

            // Upgrade bridge / partial-library bridge: a stamped sibling
            // annotation carries this prompt's result even when the cache has
            // no row yet. ANY version is trusted — a version change never
            // invalidates existing tags (gate policy) — so an older-stamped
            // library still seeds newer siblings without a model call.
            const annotatedEnrichmentByPrompt = new Map<string, { tags: string[]; synonyms: string[] }>();
            if (cacheHits.size < promptList.length) {
                const promptByImageId = new Map(images.map(img => [img.id, img.prompt || '']));
                for (const [imageId, annotation] of annotations) {
                    if (annotation.searchTagVersion === undefined) continue;
                    const tags = annotation.autoTags ?? [];
                    const synonyms = annotation.synonymTags ?? [];
                    if (tags.length === 0 && synonyms.length === 0) continue;
                    const prompt = promptByImageId.get(imageId) || '';
                    if (!prompt.trim() || annotatedEnrichmentByPrompt.has(prompt)) continue;
                    annotatedEnrichmentByPrompt.set(prompt, { tags, synonyms });
                }
            }

            const hydratedItems: Array<{ imageId: string; tags: string[]; synonyms?: string[] }> = [];
            const cacheWrites: PromptEnrichmentRecord[] = [];
            const uncachedGroups: Array<{ prompt: string; images: TaggingImage[] }> = [];
            const hydratedAt = Date.now();

            for (const [prompt, groupImages] of promptGroups) {
                const key = promptEnrichmentMapKey({
                    modelId: resolvedTagModelId,
                    enrichmentVersion: SEARCH_ENRICHMENT_VERSION,
                    prompt,
                });
                const hit = cacheHits.get(key);
                if (hit) {
                    for (const image of groupImages) {
                        hydratedItems.push({ imageId: image.id, tags: hit.concepts, synonyms: hit.synonyms });
                    }
                    continue;
                }
                const fallback = annotatedEnrichmentByPrompt.get(prompt);
                if (fallback) {
                    for (const image of groupImages) {
                        hydratedItems.push({ imageId: image.id, tags: fallback.tags, synonyms: fallback.synonyms });
                    }
                    // Warm the cache from what the library already knows.
                    cacheWrites.push({
                        modelId: resolvedTagModelId,
                        enrichmentVersion: SEARCH_ENRICHMENT_VERSION,
                        prompt,
                        concepts: fallback.tags.slice(0, MAX_TAGS_PER_IMAGE),
                        synonyms: fallback.synonyms,
                        source: 'llm',
                        createdAt: hydratedAt,
                        updatedAt: hydratedAt,
                    });
                    continue;
                }
                uncachedGroups.push({ prompt, images: groupImages });
            }
            // Prompt-less images get the "processed, no tags" stamp — the
            // worker would produce exactly that, without any model call.
            for (const image of emptyPromptImages) {
                hydratedItems.push({ imageId: image.id, tags: [], synonyms: [] });
            }

            if (hydratedItems.length > 0 && __autoTagRunSeq === runSeq) {
                persistEnrichmentBatch(hydratedItems, hydratedAt);
            }
            if (cacheWrites.length > 0) {
                void savePromptEnrichments(cacheWrites).catch(error =>
                    console.warn('[AutoTag] Failed to warm the prompt cache:', error));
            }

            let imagesDone = hydratedItems.length;
            const setTagProgress = (message: string): void => {
                set({ autoTaggingProgress: { current: imagesDone, total: taggingImages.length, message } });
            };
            if (hydratedItems.length > 0) {
                console.log(`[AutoTag] Reused prompt results for ${hydratedItems.length} images`);
            }

            if (uncachedGroups.length === 0) {
                // The biggest win: no chat model load at all.
                set({ isAutoTagging: false, autoTaggingProgress: null });
                console.log(`[AutoTag] All ${taggingImages.length} images resolved from the prompt cache — no model call needed`);
                finishRun();
                return runPromise;
            }
            if (__autoTagRunSeq !== runSeq) return runPromise;

            // ── Worker setup (reuse the resident engine when possible) ────
            let activeWorker = existingWorker;
            if (existingWorker && get().autoTagWorkerModelId !== resolvedTagModelId) {
                existingWorker.terminate();
                // Its engine dies with it — the footer chips lose this source.
                useImageStore.getState().setAutoTagModelsStatus(null);
                activeWorker = null;
            }

            if (!activeWorker) {
                // The AI worker lives in the closed-source ai-intelligence
                // module (moved 2026-08-12). Guarded load: no-module builds
                // fall through here — auto-tagging is premium-only, so there
                // is no fallback.
                let createAiWorker: ((...args: unknown[]) => Worker) | null = null;
                try {
                    createAiWorker = (await import('@ai-images-browser/ai-intelligence')).createAiWorker ?? null;
                } catch { /* module absent */ }
                if (!createAiWorker) {
                    console.warn('AI auto-tagging unavailable: ai-intelligence module not present');
                    set({ isAutoTagging: false, autoTaggingProgress: null });
                    finishRun();
                    return runPromise;
                }
                // Chat-scoped worker: the auto-tag route never calls the
                // embed pipeline, so the engine loads the chat record alone
                // (2026-09-13) — the semantic coordinator's worker owns the
                // embedding record. Roughly halves the app's combined AI
                // VRAM vs. the old always-both shape.
                activeWorker = createAiWorker({ role: 'chat' });
            }
            const worker = activeWorker;

            set({
                autoTaggingWorker: worker,
                autoTagWorkerModelId: resolvedTagModelId,
                isAutoTagging: true,
                autoTaggingProgress: { current: imagesDone, total: taggingImages.length, message: 'Initializing...' }
            });

            // One representative per uncached prompt; the result is fanned
            // out to every image that shares it.
            const repGroups = new Map<string, { prompt: string; imageIds: string[] }>();
            const workerImages: TaggingImage[] = [];
            for (const group of uncachedGroups) {
                const representative = group.images[0];
                repGroups.set(representative.id, {
                    prompt: group.prompt,
                    imageIds: group.images.map(image => image.id),
                });
                workerImages.push(representative);
            }

            // ── Incremental persistence ────────────────────────────────────
            // Each finished representative — and every sibling that shares
            // its prompt — is persisted in one batch, so an interrupted run
            // (cancel / crash / worker error) resumes from the first
            // un-stamped image instead of restarting. `persistedIds` dedupes
            // the trailing 'complete' map.
            const persistedIds = new Set<string>();

            const applyTagsForGroup = (
                representativeId: string,
                newTags: string[],
                synonyms?: string[],
            ): void => {
                const group = repGroups.get(representativeId);
                if (!group) {
                    // Unexpected / legacy id — still persist that one image.
                    persistEnrichmentBatch([{ imageId: representativeId, tags: newTags, synonyms }], Date.now());
                    imagesDone += 1;
                    return;
                }
                persistEnrichmentBatch(
                    group.imageIds.map(imageId => ({ imageId, tags: newTags, synonyms })),
                    Date.now(),
                );
                imagesDone += group.imageIds.length;
                setTagProgress('Generating AI tags...');
            };

            worker.onmessage = (e: MessageEvent) => {
                const { type, payload } = e.data;

                switch (type) {
                    case 'progress':
                        // `total: 0` is the worker's "no active job" sentinel
                        // (posted on cancel) — clear rather than store it, so a
                        // late-delivered cancel cannot leave a pill behind.
                        if (!(payload.total > 0)) {
                            set({ autoTaggingProgress: null });
                            break;
                        }
                        // Only model-load reports use the worker's percent
                        // scale. The run itself reports REPRESENTATIVES, so an
                        // ordinary report is re-expressed in IMAGE space from
                        // the app's own fan-out-aware counter — the footer
                        // keeps reading "image n of N".
                        if (payload.loadingModel) {
                            set({
                                autoTaggingProgress: {
                                    current: payload.current,
                                    total: payload.total,
                                    message: payload.message || 'Loading model…',
                                    loadingModel: true,
                                },
                            });
                        } else {
                            set({
                                autoTaggingProgress: {
                                    current: imagesDone,
                                    total: taggingImages.length,
                                    message: payload.message || 'Generating tags…',
                                    loadingModel: false,
                                },
                            });
                        }
                        break;
                    case 'image-tagged': {
                        // One PROMPT finished in the worker (a representative
                        // image). Persist the cache row first, then fan the
                        // result out to every image that shares the prompt.
                        const streamedTags = (payload.tags || []) as AutoTag[];
                        const newTags = [...new Set(streamedTags.map((tag) => tag.tag).filter(Boolean))];
                        // Hidden search vocabulary (LLM path only — the
                        // rule-based fallback has no engine and omits it).
                        const synonyms = Array.isArray(payload.synonyms)
                            ? payload.synonyms as string[]
                            : undefined;
                        persistedIds.add(payload.id);

                        if (synonyms) {
                            const group = repGroups.get(payload.id);
                            if (group) {
                                const cachedAt = Date.now();
                                void savePromptEnrichments([{
                                    modelId: resolvedTagModelId,
                                    enrichmentVersion: SEARCH_ENRICHMENT_VERSION,
                                    prompt: group.prompt,
                                    concepts: newTags.slice(0, MAX_TAGS_PER_IMAGE),
                                    synonyms,
                                    source: 'llm',
                                    createdAt: cachedAt,
                                    updatedAt: cachedAt,
                                }]).catch(error =>
                                    console.warn('[AutoTag] Failed to cache prompt enrichment:', error));
                            }
                        }

                        applyTagsForGroup(payload.id, newTags, synonyms);
                        break;
                    }
                    case 'complete': {
                        const tagMap = new Map<string, string[]>();
                        Object.entries(payload.autoTags || {}).forEach(([id, tags]: [string, AutoTag[]]) => {
                            const normalizedTags = [...new Set((tags || []).map((tag) => tag.tag).filter(Boolean))];
                            tagMap.set(id, normalizedTags);
                        });

                        // The worker streams every representative via
                        // 'image-tagged' (cached + fanned out as it lands) and
                        // 'complete' carries the full map for backward
                        // compatibility — only ids that did NOT stream in
                        // (legacy/other hosts) are applied here.
                        for (const [imageId, newTags] of tagMap) {
                            if (persistedIds.has(imageId)) continue;
                            applyTagsForGroup(imageId, newTags);
                        }

                        set({ autoTaggingProgress: null, isAutoTagging: false });

                        // Worker reuse: KEEP the worker alive — the engine is
                        // designed to stay resident for the worker's lifetime,
                        // and the next run with the same model reuses it (no
                        // reload). The footer chips keep reporting this source;
                        // only eject (unloadAiModels) releases it.
                        console.log(`Auto-tagging complete: ${tagMap.size} prompts tagged`);

                        // NOTE: the semantic Δ re-index is NOT fired here
                        // anymore — the pipeline round awaits this run's
                        // promise and then runs its semantic phase
                        // (runSemanticIndexNow), so the fresh tags + synonyms
                        // land in the index strictly sequenced.
                        finishRun();
                        break;
                    }
                    case 'gpu-info':
                        // Route through the setter so the detection persists
                        // (Settings shows it without waiting for another load).
                        useImageStore.getState().setDetectedGpuInfo(payload);
                        break;
                    case 'models-status':
                        // This worker's engine holds the tag model (and the
                        // embed record — CreateMLCEngine loads both together).
                        useImageStore.getState().setAutoTagModelsStatus(payload);
                        break;
                    case 'error': {
                        console.error('Auto-tagging error:', payload.error);
                        set({
                            autoTaggingProgress: null,
                            isAutoTagging: false,
                            error: `Auto-tagging failed: ${payload.error}`,
                        });
                        worker.terminate();
                        set({ autoTaggingWorker: null, autoTagWorkerModelId: null });
                        useImageStore.getState().setAutoTagModelsStatus(null);
                        // Resolve, not reject — the error is already surfaced
                        // in store.error; the round must still proceed to
                        // semantic with whatever was tagged before the failure.
                        finishRun();
                        break;
                    }
                }
            };

            const disableAiFallback = useSettingsStore.getState().disableAiFallback;
            const aiDevicePreference = useSettingsStore.getState().aiDevicePreference;

            worker.postMessage({
                type: 'start',
                payload: {
                    // ONE representative per distinct prompt — the result is
                    // fanned out to every image that shares it.
                    images: workerImages,
                    // Keep the ENTIRE concept list the module can return (the
                    // module bounds concepts at MAX_TAGS_PER_IMAGE) so a cache
                    // row is never truncated by a one-off topN. The caller's
                    // cap is applied at persistence time.
                    topN: MAX_TAGS_PER_IMAGE,
                    minScore: options?.minScore,
                    disableFallback: disableAiFallback,
                    devicePreference: aiDevicePreference,
                    tagModelId: aiTagModel || undefined,
                    // The worker cannot check premium itself — its Zustand store
                    // is a separate instance without the user's license data.
                    isPremium: isAiFeaturesEnabled(),
                },
            });
            return runPromise;
        },

        cancelAutoTagging: () => {
            // Abort in-flight cache hydration as well: the worker dies with
            // terminate(), but hydration is plain main-thread async work with
            // nothing to terminate. Bumping the token makes it discard its
            // batch instead of writing tags back after a wipe.
            __autoTagRunSeq += 1;
            const { autoTaggingWorker } = get();
            if (autoTaggingWorker) {
                autoTaggingWorker.postMessage({ type: 'cancel' });
                autoTaggingWorker.terminate();
                // The worker's engine died with it — clear this source of the
                // footer chips (the semantic worker, if loaded, still reports
                // its own residency).
                useImageStore.getState().setAutoTagModelsStatus(null);
            }
            set({
                autoTaggingWorker: null,
                autoTagWorkerModelId: null,
                autoTaggingProgress: null,
                isAutoTagging: false,
            });
            // Resolve any in-flight run's promise so a cancelled round phase
            // doesn't hang the queue job awaiting it (terminate() means the
            // worker's 'complete'/'error' handlers will never fire).
            __autoTagResolve?.();
            __autoTagResolve = null;
            __autoTagInFlight = null;
        },

        setAutoTaggingProgress: (progress) => set({ autoTaggingProgress: progress }),

        // restoreSmartLibraryCache removed — clustering and cache manager deleted
        restoreSmartLibraryCache: async (_directoryPath, _scanSubfolders) => {
            // No-op: clustering and smart library cache have been removed.
            // Auto-tag cache restoration was previously part of this function;
            // it can be re-added here if needed from a new cache source.
        },



        // Annotations Actions
        loadAnnotations: async () => {
            const annotationsMap = await loadAllAnnotations();
            const tags = await getAllTags();

            set(state => {
                // Denormalize annotations into images array using helper
                const updatedImages = applyAnnotationsToImages(state.images, annotationsMap);

                const newState = {
                    ...state,
                    annotations: annotationsMap,
                    availableTags: tags,
                    isAnnotationsLoaded: true,
                    images: updatedImages,
                };

                return { ...newState, ...filterAndSort(newState) };
            });

            // After loading annotations, schedule similarity group computation.
            // Wrapped in try/catch — any error here must not prevent images from loading.
            try {
                const state = get();
                const annValues = Array.from(state.annotations.values());
                const withStackId = annValues.filter(a => !!a.stackGroupId).length;
                const withSimId = annValues.filter(a => !!a.similarityGroupId).length;
                console.log(`[SimilarityGroups] Annotations loaded: ${annValues.length} total, ${withStackId} with stackGroupId, ${withSimId} with similarityGroupId`);

                // Check if similarity algorithm version changed — if so, clear old
                // similarityGroupId values and force re-computation with new threshold.
                const storedVersion = localStorage.getItem(SIMILARITY_VERSION_KEY);
                if (storedVersion !== String(SIMILARITY_GROUP_VERSION) && withSimId > 0) {
                    console.log(`[SimilarityGroups] Version changed (${storedVersion} → ${SIMILARITY_GROUP_VERSION}), resetting similarity groups...`);
                    const { bulkSaveAnnotations } = await import('../services/imageAnnotationsStorage');
                    const resetAnnotations: ImageAnnotations[] = [];
                    const resetMap = new Map(state.annotations);
                    for (const [id, ann] of resetMap) {
                        if (ann.similarityGroupId) {
                            const updated = { ...ann, similarityGroupId: undefined, isSimilarityAnalyzed: false, updatedAt: Date.now() };
                            resetAnnotations.push(updated);
                            resetMap.set(id, updated);
                        }
                    }
                    if (resetAnnotations.length > 0) {
                        await bulkSaveAnnotations(resetAnnotations);
                        const currentImages = get().images;
                        const currentState = get();
                        const imagesWithAnnotations = applyAnnotationsToImages(currentImages, resetMap);
                        const filteredResult = filterAndSort({ ...currentState, images: imagesWithAnnotations, annotations: resetMap });
                        const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);
                        set({ ...filteredResult, ...availableFilters, images: imagesWithAnnotations, annotations: resetMap });
                        console.log(`[SimilarityGroups] Reset ${resetAnnotations.length} similarityGroupId values`);
                    }
                }
                localStorage.setItem(SIMILARITY_VERSION_KEY, String(SIMILARITY_GROUP_VERSION));

                // Migrate existing annotations: if similarityGroupId is set
                // but isSimilarityAnalyzed flag is missing (from a prior version),
                // mark them as analyzed so they aren't re-processed.
                const migrationAnnotations: ImageAnnotations[] = [];
                const migrateMap = new Map(get().annotations);
                for (const [id, ann] of migrateMap) {
                    if (ann.similarityGroupId && !ann.isSimilarityAnalyzed) {
                        const updated = { ...ann, isSimilarityAnalyzed: true, updatedAt: Date.now() };
                        migrationAnnotations.push(updated);
                        migrateMap.set(id, updated);
                    }
                }
                if (migrationAnnotations.length > 0) {
                    const { bulkSaveAnnotations } = await import('../services/imageAnnotationsStorage');
                    await bulkSaveAnnotations(migrationAnnotations);
                    const currentImages = get().images;
                    const currentState = get();
                    const imagesWithAnnotations = applyAnnotationsToImages(currentImages, migrateMap);
                    const filteredResult = filterAndSort({ ...currentState, images: imagesWithAnnotations, annotations: migrateMap });
                    const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);
                    set({ ...filteredResult, ...availableFilters, images: imagesWithAnnotations, annotations: migrateMap });
                    console.log(`[Pipeline] Migrated ${migrationAnnotations.length} annotations: set isSimilarityAnalyzed=true`);
                }

                // Post-load processing is now handled by the unified
                // processPostIndexingPipeline() — invoked from App.tsx after
                // both annotations and images are loaded. This prevents the
                // race where similarity was scheduled before stacking completed.
                const updatedState = get();
                const needsPipeline = Array.from(updatedState.annotations.values()).some(
                    a => (!a.isStackAnalyzed) || (a.stackGroupId && !a.isSimilarityAnalyzed)
                );
                if (needsPipeline) {
                    console.log('[Pipeline] Images need post-indexing processing — will be handled by unified pipeline');
                } else {
                    console.log('[Pipeline] All processing already complete — skipping');
                }
            } catch (err) {
                console.error('[SimilarityGroups] Post-load processing failed (images still loaded):', err);
                // Ensure version is still written so we don't retry the failing migration
                try { localStorage.setItem(SIMILARITY_VERSION_KEY, String(SIMILARITY_GROUP_VERSION)); } catch { /* version marker is best-effort */ }
            }
        },

        toggleFavorite: async (imageId) => {
            const { annotations, images } = get();

            const currentAnnotation = annotations.get(imageId);
            const newIsFavorite = !(currentAnnotation?.isFavorite ?? false);

            const updatedAnnotation: ImageAnnotations = {
                // Spread first: preserves synonymTags/searchTagVersion and the
                // stack/similarity fields — a hardcoded rebuild drops them,
                // which re-queues enriched images on every auto-tag run.
                ...currentAnnotation,
                imageId,
                isFavorite: newIsFavorite,
                tags: currentAnnotation?.tags ?? [],
                autoTags: currentAnnotation?.autoTags ?? [],
                isAutoTagged: currentAnnotation?.isAutoTagged ?? false,
                metadataTags: currentAnnotation?.metadataTags ?? [],
                addedAt: currentAnnotation?.addedAt ?? Date.now(),
                updatedAt: Date.now(),
            };

            // Update in-memory state
            set(state => {
                const newAnnotations = new Map(state.annotations);
                newAnnotations.set(imageId, updatedAnnotation);

                const updatedImages = state.images.map(img =>
                    img.id === imageId ? { ...img, isFavorite: newIsFavorite } : img
                );

                const newState = {
                    ...state,
                    annotations: newAnnotations,
                    images: updatedImages,
                };

                return { ...newState, ...filterAndSort(newState) };
            });

            // Persist to IndexedDB
            try {
                await saveAnnotation(updatedAnnotation);
            } catch (error) {
                console.error('Failed to save annotation:', error);
            }
        },

        bulkToggleFavorite: async (imageIds, isFavorite) => {
            const { annotations } = get();
            const updatedAnnotations: ImageAnnotations[] = [];

            for (const imageId of imageIds) {
                const current = annotations.get(imageId);
                updatedAnnotations.push({
                    // Spread first — preserves synonymTags/searchTagVersion
                    // and the stack/similarity fields (see toggleFavorite).
                    ...current,
                    imageId,
                    isFavorite,
                    tags: current?.tags ?? [],
                    autoTags: current?.autoTags ?? [],
                    isAutoTagged: current?.isAutoTagged ?? false,
                    metadataTags: current?.metadataTags ?? [],
                    addedAt: current?.addedAt ?? Date.now(),
                    updatedAt: Date.now(),
                });
            }

            // Update state
            set(state => {
                const newAnnotations = new Map(state.annotations);
                for (const annotation of updatedAnnotations) {
                    newAnnotations.set(annotation.imageId, annotation);
                }

                const updatedImages = state.images.map(img => {
                    const annotation = newAnnotations.get(img.id);
                    if (annotation && imageIds.includes(img.id)) {
                        return { ...img, isFavorite: annotation.isFavorite };
                    }
                    return img;
                });

                const newState = {
                    ...state,
                    annotations: newAnnotations,
                    images: updatedImages,
                };

                return { ...newState, ...filterAndSort(newState) };
            });

            // Persist to IndexedDB
            try {
                await bulkSaveAnnotations(updatedAnnotations);
            } catch (error) {
                console.error('Failed to bulk save annotations:', error);
            }
        },

        addTagToImage: async (imageId, tag) => {
            const normalizedTag = tag.trim().toLowerCase();
            if (!normalizedTag) return;

            const { annotations } = get();
            const currentAnnotation = annotations.get(imageId);

            // Don't add duplicate across any tag source
            const allExisting = [
                ...(currentAnnotation?.tags ?? []),
                ...(currentAnnotation?.autoTags ?? []),
                ...(currentAnnotation?.metadataTags ?? []),
            ];
            if (allExisting.includes(normalizedTag)) {
                return;
            }

            const updatedAnnotation: ImageAnnotations = {
                // Spread first — preserves synonymTags/searchTagVersion and
                // the stack/similarity fields (see toggleFavorite).
                ...currentAnnotation,
                imageId,
                isFavorite: currentAnnotation?.isFavorite ?? false,
                tags: [...(currentAnnotation?.tags ?? []), normalizedTag],
                autoTags: currentAnnotation?.autoTags ?? [],
                isAutoTagged: currentAnnotation?.isAutoTagged ?? false,
                metadataTags: currentAnnotation?.metadataTags ?? [],
                isSemanticIndexed: false, // index text changed — Δ-run re-embeds
                addedAt: currentAnnotation?.addedAt ?? Date.now(),
                updatedAt: Date.now(),
            };

            let nextRecentTags = get().recentTags;

            // Update state
            set(state => {
                const newAnnotations = new Map(state.annotations);
                newAnnotations.set(imageId, updatedAnnotation);

                const mergedTags = mergeAnnotationTags(updatedAnnotation);
                const updatedImages = state.images.map(img =>
                    img.id === imageId ? { ...img, tags: mergedTags, autoTags: updatedAnnotation.autoTags, metadataTags: updatedAnnotation.metadataTags } : img
                );

                nextRecentTags = updateRecentTags(state.recentTags, normalizedTag);
                const newState = {
                    ...state,
                    annotations: newAnnotations,
                    images: updatedImages,
                    recentTags: nextRecentTags,
                };

                return { ...newState, ...filterAndSort(newState) };
            });

            persistRecentTags(nextRecentTags);

            // Persist and refresh tags
            try {
                await saveAnnotation(updatedAnnotation);
                await get().refreshAvailableTags();
            } catch (error) {
                console.error('Failed to save annotation:', error);
            }

            // Tag text feeds the semantic index — Δ-re-index so the edit is
            // immediately searchable (no-op when semantic search is off).
            void get().semanticIndexImages();
        },

        removeTagFromImage: async (imageId, tag) => {
            const { annotations } = get();
            const currentAnnotation = annotations.get(imageId);

            if (!currentAnnotation) return;

            // Remove from whichever source contains it
            const inManual = currentAnnotation.tags.includes(tag);
            const inAuto = (currentAnnotation.autoTags || []).includes(tag);
            const inMetadata = (currentAnnotation.metadataTags || []).includes(tag);

            if (!inManual && !inAuto && !inMetadata) return;

            const updatedAnnotation: ImageAnnotations = {
                ...currentAnnotation,
                tags: inManual ? currentAnnotation.tags.filter(t => t !== tag) : currentAnnotation.tags,
                autoTags: inAuto ? (currentAnnotation.autoTags || []).filter(t => t !== tag) : (currentAnnotation.autoTags || []),
                metadataTags: inMetadata ? (currentAnnotation.metadataTags || []).filter(t => t !== tag) : (currentAnnotation.metadataTags || []),
                isSemanticIndexed: false, // index text changed — Δ-run re-embeds
                updatedAt: Date.now(),
            };

            const mergedTags = mergeAnnotationTags(updatedAnnotation);

            // Update state
            set(state => {
                const newAnnotations = new Map(state.annotations);
                newAnnotations.set(imageId, updatedAnnotation);

                const updatedImages = state.images.map(img =>
                    img.id === imageId ? { ...img, tags: mergedTags, autoTags: updatedAnnotation.autoTags, metadataTags: updatedAnnotation.metadataTags } : img
                );

                const newState = {
                    ...state,
                    annotations: newAnnotations,
                    images: updatedImages,
                };

                return { ...newState, ...filterAndSort(newState) };
            });

            // Persist and refresh tags
            try {
                await saveAnnotation(updatedAnnotation);
                await get().refreshAvailableTags();
            } catch (error) {
                console.error('Failed to save annotation:', error);
            }

            // Tag text feeds the semantic index — Δ-re-index so the edit is
            // immediately searchable (no-op when semantic search is off).
            void get().semanticIndexImages();
        },

        bulkAddTag: async (imageIds, tag) => {
            const normalizedTag = tag.trim().toLowerCase();
            if (!normalizedTag || imageIds.length === 0) return;

            const { annotations } = get();
            const updatedAnnotations: ImageAnnotations[] = [];

            for (const imageId of imageIds) {
                const current = annotations.get(imageId);
                const allExisting = [
                    ...(current?.tags ?? []),
                    ...(current?.autoTags ?? []),
                    ...(current?.metadataTags ?? []),
                ];
                if (allExisting.includes(normalizedTag)) {
                    continue; // Skip if already tagged in any source
                }

                updatedAnnotations.push({
                    // Spread first — preserves synonymTags/searchTagVersion
                    // and the stack/similarity fields (see toggleFavorite).
                    ...current,
                    imageId,
                    isFavorite: current?.isFavorite ?? false,
                    tags: [...(current?.tags ?? []), normalizedTag],
                    autoTags: current?.autoTags ?? [],
                    isAutoTagged: current?.isAutoTagged ?? false,
                    metadataTags: current?.metadataTags ?? [],
                    isSemanticIndexed: false, // index text changed — Δ-run re-embeds
                    addedAt: current?.addedAt ?? Date.now(),
                    updatedAt: Date.now(),
                });
            }

            let nextRecentTags = get().recentTags;

            // Update state
            set(state => {
                const newAnnotations = new Map(state.annotations);
                for (const annotation of updatedAnnotations) {
                    newAnnotations.set(annotation.imageId, annotation);
                }

                const updatedImages = state.images.map(img => {
                    const annotation = newAnnotations.get(img.id);
                    if (annotation && imageIds.includes(img.id)) {
                        const mergedTags = mergeAnnotationTags(annotation);
                        return { ...img, tags: mergedTags, autoTags: annotation.autoTags, metadataTags: annotation.metadataTags };
                    }
                    return img;
                });

                nextRecentTags = updateRecentTags(state.recentTags, normalizedTag);
                const newState = {
                    ...state,
                    annotations: newAnnotations,
                    images: updatedImages,
                    recentTags: nextRecentTags,
                };

                return { ...newState, ...filterAndSort(newState) };
            });

            persistRecentTags(nextRecentTags);

            // Persist and refresh tags
            try {
                await bulkSaveAnnotations(updatedAnnotations);
                await get().refreshAvailableTags();
            } catch (error) {
                console.error('Failed to bulk save annotations:', error);
            }

            // Tag text feeds the semantic index — Δ-re-index so the edit is
            // immediately searchable (no-op when semantic search is off).
            void get().semanticIndexImages();
        },

        bulkRemoveTag: async (imageIds, tag) => {
            const { annotations } = get();
            const updatedAnnotations: ImageAnnotations[] = [];

            for (const imageId of imageIds) {
                const current = annotations.get(imageId);
                if (!current) continue;

                const inManual = current.tags.includes(tag);
                const inAuto = (current.autoTags || []).includes(tag);
                const inMetadata = (current.metadataTags || []).includes(tag);
                if (!inManual && !inAuto && !inMetadata) continue;

                updatedAnnotations.push({
                    ...current,
                    tags: inManual ? current.tags.filter(t => t !== tag) : current.tags,
                    autoTags: inAuto ? (current.autoTags || []).filter(t => t !== tag) : (current.autoTags || []),
                    metadataTags: inMetadata ? (current.metadataTags || []).filter(t => t !== tag) : (current.metadataTags || []),
                    isSemanticIndexed: false, // index text changed — Δ-run re-embeds
                    updatedAt: Date.now(),
                });
            }

            // Update state
            set(state => {
                const newAnnotations = new Map(state.annotations);
                for (const annotation of updatedAnnotations) {
                    newAnnotations.set(annotation.imageId, annotation);
                }

                const updatedImages = state.images.map(img => {
                    const annotation = newAnnotations.get(img.id);
                    if (annotation && imageIds.includes(img.id)) {
                        const mergedTags = mergeAnnotationTags(annotation);
                        return { ...img, tags: mergedTags, autoTags: annotation.autoTags, metadataTags: annotation.metadataTags };
                    }
                    return img;
                });

                const newState = {
                    ...state,
                    annotations: newAnnotations,
                    images: updatedImages,
                };

                return { ...newState, ...filterAndSort(newState) };
            });

            // Persist and refresh tags
            try {
                await bulkSaveAnnotations(updatedAnnotations);
                await get().refreshAvailableTags();
            } catch (error) {
                console.error('Failed to bulk save annotations:', error);
            }

            // Tag text feeds the semantic index — Δ-re-index so the edit is
            // immediately searchable (no-op when semantic search is off).
            void get().semanticIndexImages();
        },

        setSelectedTags: (tags) => set(state => {
            const newState = { ...state, selectedTags: tags };
            return { ...newState, ...filterAndSort(newState) };
        }),

        setShowFavoritesOnly: (show) => set(state => {
            const newState = { ...state, showFavoritesOnly: show };
            return { ...newState, ...filterAndSort(newState) };
        }),

        getImageAnnotations: (imageId) => {
            return get().annotations.get(imageId) || null;
        },

        refreshAvailableTags: async () => {
            // Now handled automatically by filterAndSort
            // We just need to trigger a recompute if somehow the tags changed but no other state did
            set(state => ({ ...filterAndSort(state) }));
        },

        importMetadataTags: async (images) => {
            if (!images || images.length === 0) return;

            const { annotations } = get();
            const updatedAnnotations: ImageAnnotations[] = [];

            // Collect all tags to import from metadata
            for (const image of images) {
                const rawTags = image.metadata?.normalizedMetadata?.tags;
                if (!rawTags || rawTags.length === 0) continue;

                const currentAnnotation = annotations.get(image.id);
                const existingMetadataTags = currentAnnotation?.metadataTags ?? [];
                const allExisting = [
                    ...(currentAnnotation?.tags ?? []),
                    ...(currentAnnotation?.autoTags ?? []),
                    ...existingMetadataTags,
                ];

                // Normalize and filter out duplicates across all sources
                const newTags = rawTags
                    .map((tag: string) => tag.trim().toLowerCase())
                    .filter((tag: string) => tag && !allExisting.includes(tag));

                if (newTags.length === 0) continue;

                const updatedAnnotation: ImageAnnotations = {
                    // Spread first — preserves synonymTags/searchTagVersion
                    // (see toggleFavorite): a hardcoded rebuild drops them,
                    // re-queueing enriched images on every auto-tag run.
                    ...currentAnnotation,
                    imageId: image.id,
                    isFavorite: currentAnnotation?.isFavorite ?? false,
                    tags: currentAnnotation?.tags ?? [],
                    autoTags: currentAnnotation?.autoTags ?? [],
                    isAutoTagged: currentAnnotation?.isAutoTagged ?? false,
                    metadataTags: [...existingMetadataTags, ...newTags],
                    isSemanticIndexed: false, // index text changed — Δ-run re-embeds
                    addedAt: currentAnnotation?.addedAt ?? Date.now(),
                    updatedAt: Date.now(),
                };

                updatedAnnotations.push(updatedAnnotation);
            }

            if (updatedAnnotations.length === 0) return;

            // Update state
            set(state => {
                const newAnnotations = new Map(state.annotations);
                for (const annotation of updatedAnnotations) {
                    newAnnotations.set(annotation.imageId, annotation);
                }

                const updatedImages = state.images.map(img => {
                    const annotation = newAnnotations.get(img.id);
                    if (annotation) {
                        const mergedTags = mergeAnnotationTags(annotation);
                        return { ...img, tags: mergedTags, autoTags: annotation.autoTags, metadataTags: annotation.metadataTags };
                    }
                    return img;
                });

                const newState = {
                    ...state,
                    annotations: newAnnotations,
                    images: updatedImages,
                };

                return { ...newState, ...filterAndSort(newState) };
            });

            // Persist annotations
            bulkSaveAnnotations(updatedAnnotations).catch(error => {
                console.error('Failed to import metadata tags:', error);
            });

            // Refresh available tags
            get().refreshAvailableTags();

            // Tag text feeds the semantic index — Δ-re-index so the edit is
            // immediately searchable (no-op when semantic search is off).
            void get().semanticIndexImages();
        },

        clearAutoTags: async () => {
            const { annotations, directories } = get();
            const updatedAnnotations: ImageAnnotations[] = [];

            for (const [, annotation] of annotations) {
                const autoTags = annotation.autoTags || [];
                if (autoTags.length > 0 || annotation.isAutoTagged) {
                    updatedAnnotations.push({
                        imageId: annotation.imageId,
                        isFavorite: annotation.isFavorite,
                        tags: annotation.tags || [],
                        autoTags: [],
                        isAutoTagged: false,
                        metadataTags: annotation.metadataTags || [],
                        addedAt: annotation.addedAt,
                        updatedAt: Date.now(),
                        // Synonyms die with the auto-tags; dropping the
                        // searchTagVersion re-opens the enrichment gate so a
                        // future run re-enriches from scratch. Clearing the
                        // semantic stamp re-embeds the cleared text.
                        synonymTags: [],
                        isSemanticIndexed: false,
                    });
                }
            }

            if (updatedAnnotations.length === 0) {
                // No auto-tags in annotations, but there may still be stale cache
                // files on disk. Fall through to invalidate caches.
            } else {
                // Persist to IndexedDB
                try {
                    await bulkSaveAnnotations(updatedAnnotations);
                } catch (error) {
                    console.error('Failed to clear auto-tags:', error);
                }

                // Update in-memory state — only replace what changed
                set(state => {
                    const newAnnotations = new Map(state.annotations);
                    for (const annotation of updatedAnnotations) {
                        newAnnotations.set(annotation.imageId, annotation);
                    }

                    const changedIds = new Set(updatedAnnotations.map(a => a.imageId));
                    const updatedImages = state.images.map(img => {
                        if (!changedIds.has(img.id)) return img;
                        const annotation = newAnnotations.get(img.id);
                        if (!annotation) return img;
                        const mergedTags = mergeAnnotationTags(annotation);
                        return {
                            ...img,
                            tags: mergedTags,
                            autoTags: [],
                            metadataTags: annotation.metadataTags,
                            isAutoTagged: false,
                            // Drop the spread-inherited stale enrichment state
                            // so the indexer stops embedding these synonyms.
                            synonymTags: [],
                            searchTagVersion: undefined,
                        };
                    });

                    return {
                        annotations: newAnnotations,
                        images: updatedImages,
                    };
                });

                // Re-run filter/sort to refresh availableTags etc.
                set(state => filterAndSort(state));

                console.log(`Cleared auto-tags from ${updatedAnnotations.length} images`);
            }

            if (updatedAnnotations.length > 0) {
                // Clear Auto-Tags is an explicit intent to discard the
                // enriched result. Purge the affected prompts from the cache
                // too — otherwise the next pipeline run would silently
                // re-hydrate exactly what the user just cleared. Other
                // prompts' cached results are untouched.
                const clearedIds = new Set(updatedAnnotations.map(annotation => annotation.imageId));
                const prompts = new Set<string>();
                for (const image of get().images) {
                    if (!clearedIds.has(image.id)) continue;
                    const prompt = image.prompt || '';
                    if (prompt.trim()) prompts.add(prompt);
                }
                if (prompts.size > 0) {
                    void deletePromptEnrichmentsForPrompts([...prompts]).catch(error =>
                        console.warn('[PromptCache] Failed to purge cleared prompts:', error));
                }
            }

            // Auto-tag text feeds the semantic index — Δ-re-index so the
            // cleared state is searchable immediately.
            void get().semanticIndexImages();

            // clusterCacheManager removed — auto-tag cache invalidation disabled
        },

        clearDerivedImageData: async () => {
            const state = get();

            // ── Guards ─────────────────────────────────────────────────────
            // An in-flight auto-tag run would WRITE autoTags/synonymTags back
            // through its 'complete' handler mid-wipe — terminate it (its
            // results are derived data being cleared anyway).
            if (state.isAutoTagging) get().cancelAutoTagging();
            if (state.indexingState === 'indexing') {
                throw new Error('An indexing operation is in progress — wait for it to finish.');
            }
            if (__syncInProgress || __similaritySyncInProgress) {
                throw new Error('Stacking/similarity processing is in progress — try again shortly.');
            }
            // Pipeline/semantic work lives on the global serial queue — refuse
            // to wipe while a round or an index job is RUNNING, and drop any
            // queued ones so nothing replays stale data after the wipe.
            if (processingQueue.hasRunning('pipeline') || processingQueue.hasRunning('semantic')) {
                throw new Error('Processing is in progress — wait for the current phase to finish.');
            }
            processingQueue.dropQueued('pipeline');
            processingQueue.dropQueued('semantic');
            __semanticIndexQueuedForce = false;

            // ── 0. Promote per-image enrichment into the prompt cache BEFORE
            //    anything is wiped. Reprocess is the operation that destroys
            //    per-image derived data; promoting it makes the rebuild free —
            //    the auto-tag phase re-hydrates from the cache instead of
            //    calling the model again. (The semantic coordinator performs
            //    the same promotion for its vectors inside clearIndex.)
            try {
                const promotionState = get();
                const resolvedTagModelId = await resolveTagModelIdForCache(
                    useSettingsStore.getState().aiTagModel,
                );
                const promptByImageId = new Map(promotionState.images.map(img => [img.id, img.prompt || '']));
                const byPrompt = new Map<string, { tags: string[]; synonyms: string[] }>();
                for (const [imageId, annotation] of promotionState.annotations) {
                    // Any stamp counts — Reprocess must not lose older-version results.
                    if (annotation.searchTagVersion === undefined) continue;
                    const prompt = promptByImageId.get(imageId) || '';
                    if (!prompt.trim() || byPrompt.has(prompt)) continue;
                    const tags = annotation.autoTags ?? [];
                    const synonyms = annotation.synonymTags ?? [];
                    if (tags.length === 0 && synonyms.length === 0) continue;
                    byPrompt.set(prompt, { tags, synonyms });
                }
                if (byPrompt.size > 0) {
                    const promotedAt = Date.now();
                    await savePromptEnrichments([...byPrompt].map(([prompt, enrichment]) => ({
                        modelId: resolvedTagModelId,
                        enrichmentVersion: SEARCH_ENRICHMENT_VERSION,
                        prompt,
                        concepts: enrichment.tags.slice(0, MAX_TAGS_PER_IMAGE),
                        synonyms: enrichment.synonyms,
                        source: 'llm' as const,
                        createdAt: promotedAt,
                        updatedAt: promotedAt,
                    })));
                    console.log(`[PromptCache] Promoted ${byPrompt.size} prompts before clearing derived data`);
                }
            } catch (error) {
                console.warn('[PromptCache] Failed to promote prompts before clearing:', error);
            }

            // ── 1. Disk caches: per-directory metadata (BOTH scan variants —
            //    main <cacheRoot>/<cacheId>.json + json_cache chunks) and the
            //    whole thumbnails dir. clearDirectoryCache self-guards
            //    !isElectron; the window.electronAPI check is belt-and-braces.
            if (window.electronAPI) {
                for (const dir of state.directories) {
                    try {
                        await cacheManager.clearDirectoryCache(dir.path, true);
                        await cacheManager.clearDirectoryCache(dir.path, false);
                    } catch (error) {
                        console.error(`Failed to clear metadata cache for ${dir.path}:`, error);
                    }
                }
                try {
                    await window.electronAPI.clearThumbnailCache();
                } catch (error) {
                    console.error('Failed to clear thumbnail cache:', error);
                }
            }
            // Revoke in-memory blob URLs so stale thumbnails can't be served.
            thumbnailManager.clearAllUrls();

            // ── 2. Semantic vectors: coordinator (worker memory + IndexedDB
            //    store) when it exists or the feature is enabled; direct store
            //    clear otherwise (the module may be unusable when disabled).
            try {
                if (__semanticCoordinator) {
                    await __semanticCoordinator.clearIndex();
                } else if (isSemanticSearchEnabled()) {
                    const coordinator = await getSemanticCoordinator();
                    await coordinator.clearIndex();
                } else {
                    await clearSemanticVectorsStore();
                }
                set({ semanticIndexedCount: 0, semanticLastError: null });
            } catch (error) {
                console.error('Failed to clear semantic vectors:', error);
            }

            // ── 3. Surgical annotation rewrite — keep user data (favorites,
            //    manual tags, addedAt), zero the 10 derived fields. Zeroing
            //    searchTagVersion re-opens the auto-tag enrichment gate and
            //    the stack/similarity flags re-open those pipeline gates, so
            //    the post-rescan pipeline genuinely reprocesses every image.
            const updatedAnnotations: ImageAnnotations[] = [];
            const newAnnotations = new Map(state.annotations);
            const now = Date.now();
            for (const [imageId, annotation] of state.annotations) {
                const hasDerived = (annotation.autoTags?.length ?? 0) > 0
                    || !!annotation.isAutoTagged
                    || (annotation.synonymTags?.length ?? 0) > 0
                    || annotation.searchTagVersion !== undefined
                    || !!annotation.isSemanticIndexed
                    || (annotation.metadataTags?.length ?? 0) > 0
                    || annotation.stackGroupId !== undefined
                    || !!annotation.isStackAnalyzed
                    || annotation.similarityGroupId !== undefined
                    || !!annotation.isSimilarityAnalyzed;
                if (!hasDerived) continue; // already clean — skip the write

                const updated: ImageAnnotations = {
                    imageId: annotation.imageId,
                    isFavorite: annotation.isFavorite,   // KEEP
                    tags: annotation.tags ?? [],        // KEEP — manual tags
                    autoTags: [],                       // CLEAR
                    isAutoTagged: false,                // CLEAR
                    synonymTags: [],                    // CLEAR
                    searchTagVersion: undefined,        // CLEAR — enrichment gate
                    isSemanticIndexed: false,           // CLEAR — semantic gate re-opens
                    metadataTags: [],                   // CLEAR — re-extracted on rescan
                    stackGroupId: undefined,            // CLEAR — re-stack
                    isStackAnalyzed: false,             // CLEAR
                    similarityGroupId: undefined,       // CLEAR — re-group
                    isSimilarityAnalyzed: false,        // CLEAR
                    addedAt: annotation.addedAt,        // KEEP
                    updatedAt: now,                     // bump
                };
                updatedAnnotations.push(updated);
                newAnnotations.set(imageId, updated);
            }
            if (updatedAnnotations.length > 0) {
                try {
                    await bulkSaveAnnotations(updatedAnnotations);
                } catch (error) {
                    console.error('Failed to save cleared annotations:', error);
                }
            }

            // ── 4. In-memory state: re-apply annotations to images + filters.
            //    (Same shape as loadAnnotations — applyAnnotationsToImages
            //    re-merges the zeroed annotation onto each IndexedImage.)
            set(state => {
                const newState = {
                    ...state,
                    annotations: newAnnotations,
                    images: applyAnnotationsToImages(state.images, newAnnotations),
                };
                return { ...newState, ...filterAndSort(newState) };
            });
            await get().refreshAvailableTags();

            console.log(`[Reprocess] Cleared derived data for ${updatedAnnotations.length} images`);
        },

        flushPendingImages: () => {
            flushPendingImages();
        },

        flushPendingMerges: () => {
            flushPendingMerges();
        },

        setDirectoryRefreshing: (directoryId, isRefreshing) => {
            set(state => {
                const next = new Set(state.refreshingDirectories);
                if (isRefreshing) {
                    next.add(directoryId);
                } else {
                    next.delete(directoryId);
                }
                return { refreshingDirectories: next };
            });
        },

        toggleImageSelection: (imageId) => {
            set(state => {
                const newSelection = new Set(state.selectedImages);
                if (newSelection.has(imageId)) {
                    newSelection.delete(imageId);
                    // Deselecting never moves the anchor: the rest of the
                    // selection keeps its own, and a removed anchor is
                    // re-derived on the next Shift+click.
                    return { selectedImages: newSelection };
                }
                newSelection.add(imageId);
                // Picking makes this the most recent selection — the Shift anchor.
                return { selectedImages: newSelection, selectionAnchorId: imageId };
            });
        },

        selectSingleImage: (imageId) => set({
            selectedImages: new Set([imageId]),
            selectionAnchorId: imageId,
        }),

        /**
         * Shift+click. The run rule itself lives in `utils/selectionRange` so
         * the popped-out stack window — which has no store to call — selects
         * the identical run over its identical cards.
         */
        selectImageRange: (imageId, displayOrder) => set(state => {
            const order = displayOrder ?? state.filteredImages.map(img => img.id);
            const next = computeRangeSelection(
                state.selectedImages,
                state.selectionAnchorId,
                imageId,
                order,
            );
            // Not on screen: nothing to measure a run to. Leave the selection
            // alone rather than adding an image no card represents.
            return next ?? {};
        }),

        selectAllImages: () => set(state => {
            const allImageIds = new Set(state.filteredImages.map(img => img.id));
            return { selectedImages: allImageIds };
        }),

        selectImagesByIds: (imageIds) => set({
            selectedImages: new Set(imageIds),
            // A bulk selection has no "last picked" anchor for Shift+click.
            selectionAnchorId: null,
        }),

        addImagesToSelection: (imageIds, anchorId) => set(state => {
            const newSelection = new Set(state.selectedImages);
            for (const imageId of imageIds) newSelection.add(imageId);
            // The clicked card is the pick that made the addition, so it
            // anchors the next Shift+click (toggleImageSelection's rule).
            return anchorId
                ? { selectedImages: newSelection, selectionAnchorId: anchorId }
                : { selectedImages: newSelection };
        }),

        deselectImages: (imageIds) => set(state => {
            const idsToRemove = new Set(imageIds);
            let changed = false;
            const selectedImages = new Set(state.selectedImages);
            for (const imageId of idsToRemove) {
                if (selectedImages.delete(imageId)) changed = true;
            }
            // Nothing was selected from that list — return the state object
            // itself so Zustand does not notify subscribers for a no-op.
            if (!changed) return state;
            // The anchor is left as it was, deliberately: a removed anchor is
            // re-derived on the next Shift+click (see resolveSelectionAnchorId),
            // which is the same rule toggleImageSelection follows when the
            // anchor is deselected by hand.
            return { selectedImages };
        }),

        clearImageSelection: () => set({ selectedImages: new Set(), selectionAnchorId: null }),

        deleteSelectedImages: async () => {
            get().clearImageSelection();
        },

        setScanSubfolders: (scan) => {
            localStorage.setItem('image-metahub-scan-subfolders', String(scan));
            set({ scanSubfolders: scan });
        },

        handleNavigateNext: () => {
            const state = get();
            if (!state.selectedImage) return;

            // Use cluster context if available, otherwise use filtered images
            const imagesToNavigate = state.clusterNavigationContext || state.filteredImages;
            const currentIndex = imagesToNavigate.findIndex(img => img.id === state.selectedImage!.id);

            if (currentIndex < imagesToNavigate.length - 1) {
                const nextImage = imagesToNavigate[currentIndex + 1];
                set({ selectedImage: nextImage });
            }
        },

        handleNavigatePrevious: () => {
            const state = get();
            if (!state.selectedImage) return;

            // Use cluster context if available, otherwise use filtered images
            const imagesToNavigate = state.clusterNavigationContext || state.filteredImages;
            const currentIndex = imagesToNavigate.findIndex(img => img.id === state.selectedImage!.id);

            if (currentIndex > 0) {
                const prevImage = imagesToNavigate[currentIndex - 1];
                set({ selectedImage: prevImage });
            }
        },

        // Drag and Drop (Internal)
        setDraggedItems: (items) => set({ draggedItems: items }),
        clearDraggedItems: () => set({ draggedItems: [] }),

        folderScrollPositions: {},
        setFolderScrollPosition: (key, position) => set(state => ({
            folderScrollPositions: { ...state.folderScrollPositions, [key]: position }
        })),

        setActiveView: (view) => set(state => {
            // Reactive detail state belongs to the Lenses tab only. Entering
            // the tab starts on the overview; re-clicking the active tab keeps
            // the open Lens; leaving it clears the flag so the top bar stops
            // offering Relevance.
            const openLensId =
                view === 'lenses' && state.activeView === 'lenses'
                    ? state.openLensId
                    : null;

            // 'stack-desc'/'stack-asc' exist only in the Stacks view, so
            // leaving it restores the durable settings sort — otherwise the
            // shared sort box would show a value the next view's option list
            // doesn't contain (a native select renders blank). Done in the
            // updater rather than by calling get().setSortOrder, which would
            // nest set() calls, write settings twice and re-fire the sync
            // subscription below. Guarded on view !== 'smart' because
            // re-clicking the already-active Stacks tab calls this with
            // 'smart' and must not wipe the user's selection.
            if (view !== 'smart' && isStackSizeSort(state.sortOrder)) {
                const durable: SortOrder = useSettingsStore.getState().sortOrder || 'date-desc';
                // Defensive: a stack sort can never be persisted, but never
                // restore *to* one if settings somehow hold it.
                const restored: SortOrder = isStackSizeSort(durable) ? 'date-desc' : durable;
                return {
                    ...filterAndSort({ ...state, sortOrder: restored }),
                    activeView: view,
                    openLensId,
                    sortOrder: restored,
                };
            }
            return { activeView: view, openLensId };
        }),

        setOpenLensId: (lensId) => set({ openLensId: lensId }),

        resetState: () => {
            try {
                localStorage.removeItem(DETECTED_GPU_STORAGE_KEY);
                localStorage.removeItem(DETECTED_GPUS_STORAGE_KEY);
            } catch {
                // storage failure — the in-memory state is cleared regardless
            }
            set({
            images: [],
            filteredImages: [],
            selectionTotalImages: 0,
            selectionDirectoryCount: 0,
            directories: [],
            selectedFolders: new Set(),
            isFolderSelectionLoaded: false,
            isLoading: false,
            progress: { current: 0, total: 0 },
            enrichmentProgress: null,
            error: null,
            success: null,
            selectedImage: null,
            selectedImages: new Set(),
            selectionAnchorId: null,
            searchQuery: '',
            availableModels: [],
            availableBaseModels: [],
            availableLoras: [],
            availableSchedulers: [],
            availableDimensions: [],
            availableAspectRatios: [],
            selectedModels: [],
            selectedBaseModels: [],
            selectedLoras: [],
            selectedSchedulers: [],
            baseModelResolveStatus: EMPTY_BASE_MODEL_STATUS,
            baseModelTableVersion: 0,
            advancedFilters: {},
            indexingState: 'idle',
            focusedImageIndex: null,
            scanSubfolders: true,
            libraryStackContext: null,
            sortOrder: useSettingsStore.getState().sortOrder || 'date-desc',
            // resetState does not run filterAndSort, so the table's column
            // sort must be cleared here explicitly or it would survive a
            // cache reset and re-apply to the reloaded images.
            tableSortField: null,
            tableSortDirection: null,
            isFullscreenMode: false,
            undoAvailable: false,
            annotations: new Map(),
            availableTags: [],
            selectionFavoriteCount: 0,
            recentTags: loadRecentTags(),
            selectedTags: [],
            showFavoritesOnly: false,
            isAnnotationsLoaded: false,
            activeWatchers: new Set(),
            refreshingDirectories: new Set(),
            clusters: [],
            clusteringProgress: null,
            clusteringWorker: null,
            isClustering: false,
            clusterNavigationContext: null,

            autoTaggingWorker: null,
            autoTagWorkerModelId: null,
            isAutoTagging: false,
            detectedGpuInfo: null,
            detectedGpuDevices: [],
            aiModelsLoaded: EMPTY_AI_MODELS_STATUS,
            draggedItems: [],
            clearAllThumbnails: () => {},
        });
        },

        cleanupInvalidImages: () => {
            const state = get();
            const isElectron = typeof window !== 'undefined' && window.electronAPI;
            
            const validImages = state.images.filter(image => {
                const fileHandle = image.thumbnailHandle || image.handle;
                return isElectron || (fileHandle && typeof fileHandle.getFile === 'function');
            });
            
            if (validImages.length !== state.images.length) {
                set(state => ({
                    ...state,
                    images: validImages,
                    ...filterAndSort({ ...state, images: validImages })
                }));

            }
        },

        setStackingEnabled: (enabled: boolean) => {
            // Without ai-intelligence or a premium license, stacking cannot be enabled
            if (enabled && !isAiFeaturesEnabled()) return;
            set({ isStackingEnabled: enabled });
            // Persist synchronously via localStorage as a backup so the setting
            // survives even when the Electron IPC saveSettings call is delayed
            // or skipped (e.g. during rehydration window, or IPC congestion).
            try { localStorage.setItem('silkstack-stacking-enabled', String(enabled)); } catch { /* best-effort; the settings-store write below is the primary path */ }
            // Also persist to the settings store (async, via Electron IPC)
            useSettingsStore.getState().setStackingEnabled(enabled);
        },

        setLibraryStackContext: (context: LibraryStackContext | null) => {
            set(state => ({ ...filterAndSort({ ...state, libraryStackContext: context }), libraryStackContext: context }));
        },

        syncNewImagesToStacks: async () => {
            const state = get();
            const { images, annotations } = state;

            // Premium gate: stacking is an AI feature — without a valid
            // license nothing here may run. (The aiBridge factory also
            // returns null, but the gate must be explicit and testable at
            // this layer — defense in depth.)
            if (!isAiFeaturesEnabled()) {
                console.log('[Stacks] Premium not enabled — skipping stack sync');
                return;
            }

            // Prevent concurrent runs (module-level guard — survives state updates)
            if (__syncInProgress) return;

            // Guard: do not process until annotations are loaded from IndexedDB.
            // Without this, all images appear unanalyzed (annotations is empty),
            // and we would overwrite existing stack data with fresh assignments.
            // This also prevents the race where loadAnnotations later overwrites
            // the in-memory state with stale DB data, discarding our writes.
            if (!state.isAnnotationsLoaded) {
                console.log('[Stacks] Annotations not yet loaded — deferring stack sync');
                return;
            }

            __syncInProgress = true;

            try {
                const { createStackingEngine } = await import('../services/aiBridge');
                const engine = await createStackingEngine();
                if (!engine) {
                    console.log('[Stacks] AI intelligence not available — skipping stack sync');
                    return;
                }

                const { bulkSaveAnnotations } = await import('../services/imageAnnotationsStorage');

                const now = Date.now();
                const updatedAnnotations: ImageAnnotations[] = [];
                const newAnnotations = new Map(annotations);

                for (const image of images) {
                    // A Phase A catalog stub has no metadata yet, so it has no
                    // prompt. Stamping it here would write "analyzed, no
                    // group" — the exact shape of a manual unmerge — and the
                    // image would then be skipped by every later pass, even
                    // after its metadata arrived: it would never stack again.
                    // Leave it unanalyzed; the round that runs after Phase B
                    // (and prompt reconciliation) will stack it.
                    if (isCatalogStub(image)) continue;

                    const existing = annotations.get(image.id);

                    // Skip already-analyzed images (same pattern as isAutoTagged)
                    if (existing?.isStackAnalyzed) continue;

                    const prompt = image.prompt
                        || image.metadata?.normalizedMetadata?.prompt
                        || image.metadata?.positive_prompt;

                    const stackGroupId = prompt && prompt.trim()
                        ? engine.generatePromptHash(prompt)
                        : undefined;

                    const updated: ImageAnnotations = {
                        // Spread first — preserves synonymTags/searchTagVersion
                        // and the similarity fields (see toggleFavorite). A
                        // hardcoded rebuild drops them, which re-queues
                        // enriched images on every auto-tag run.
                        ...existing,
                        imageId: image.id,
                        isFavorite: existing?.isFavorite ?? false,
                        tags: existing?.tags ?? [],
                        autoTags: existing?.autoTags ?? [],
                        metadataTags: existing?.metadataTags ?? [],
                        isAutoTagged: existing?.isAutoTagged,
                        // New stack fields
                        stackGroupId,
                        similarityGroupId: existing?.similarityGroupId,
                        isSimilarityAnalyzed: existing?.isSimilarityAnalyzed,
                        isStackAnalyzed: true,
                        addedAt: existing?.addedAt ?? now,
                        updatedAt: now,
                    };

                    updatedAnnotations.push(updated);
                    newAnnotations.set(image.id, updated);
                }

                if (updatedAnnotations.length > 0) {
                    // Persist to IndexedDB (same path as auto-tags)
                    await bulkSaveAnnotations(updatedAnnotations);

                    // Update in-memory state — use get().images so we don't overwrite
                    // thumbnail URLs loaded concurrently during IndexedDB write.
                    const currentImages = get().images;
                    const imagesWithAnnotations = applyAnnotationsToImages(currentImages, newAnnotations);
                    const filteredResult = filterAndSort({ ...state, images: imagesWithAnnotations, annotations: newAnnotations });
                    const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);

                    set({
                        ...filteredResult,
                        ...availableFilters,
                        images: imagesWithAnnotations,
                        annotations: newAnnotations,
                    });

                    // Similarity grouping is now handled by the unified
                    // processPostIndexingPipeline() coordinator, which runs
                    // syncNewImagesToStacks → computeSimilarityGroups sequentially.
                    // This prevents the race where similarity was scheduled
                    // before stacking fully completed.
                }
            } catch (error) {
                console.error('Failed to sync new images to stacks:', error);
            } finally {
                __syncInProgress = false;
            }
        },

        /**
         * Re-derive stackGroupId from each image's CURRENT prompt (both
         * pipeline branches, right after stacking). Fixes the pre-existing
         * gap where a prompt edited on re-scan never re-opened stacking:
         * syncNewImagesToStacks only processes isStackAnalyzed=false images,
         * so an edited prompt kept its stale hash forever.
         *
         * A mismatched hash patches {stackGroupId, similarityGroupId:
         * undefined, isSimilarityAnalyzed: false, isSemanticIndexed: false}
         * — the prompt is part of the index text, so the semantic stamp must
         * clear (stamp contract: only index-text writers clear it, and this
         * is one). The intentional-unstack guard is respected: manually
         * unstacked images (isStackAnalyzed, no stackGroupId, and the
         * isSimilarityAnalyzed:false marker an unmerge writes) are skipped.
         * A stamp with NO similarity flag was written before enrichment for a
         * now-prompt-bearing image; that record is repaired here (see
         * utils/stackingStamps.ts) instead of being skipped forever.
         * Catalog stubs are never judged — they have no prompt yet, and doing
         * so used to permanently unstack the newest images mid-index.
         * Processed in chunks with event-loop yields (100k images on the
         * main thread must not freeze the UI).
         */
        reconcilePromptHashes: async () => {
            const state = get();
            if (!state.isAnnotationsLoaded) {
                console.log('[Pipeline] Annotations not yet loaded — deferring prompt reconciliation');
                return;
            }

            // Premium gate: prompt-hash reconciliation is part of stacking —
            // without a valid license nothing here may run (same
            // defense-in-depth as syncNewImagesToStacks; the aiBridge factory
            // also returns null).
            if (!isAiFeaturesEnabled()) {
                console.log('[Stacks] Premium not enabled — skipping prompt reconciliation');
                return;
            }

            try {
                const { createStackingEngine } = await import('../services/aiBridge');
                const engine = await createStackingEngine();
                if (!engine) {
                    console.log('[Stacks] AI intelligence not available — skipping prompt reconciliation');
                    return;
                }

                const { bulkSaveAnnotations } = await import('../services/imageAnnotationsStorage');

                const updatedAnnotations: ImageAnnotations[] = [];
                const newAnnotations = new Map(state.annotations);

                for (const image of state.images) {
                    // An image whose metadata has not been read yet has no
                    // prompt. Judging it here would clear (or refuse) a hash
                    // that is about to become derivable — the permanent
                    // unstacking this pass used to cause for images caught
                    // mid-index. The next round runs after enrichment.
                    if (isCatalogStub(image)) continue;

                    const ann = newAnnotations.get(image.id);

                    // Intentional unmerge guard: do NOT re-assign a hash the
                    // user deliberately removed. The isSimilarityAnalyzed
                    // marker separates that decision from a stamp written
                    // before enrichment (which has no flag at all); the
                    // equality check below no-ops for genuinely prompt-less
                    // images, so only a repairable stamp is rewritten.
                    if (isManuallyUnstacked(ann)) continue;

                    const prompt = resolveImagePrompt(image);
                    const expected = prompt.trim()
                        ? engine.generatePromptHash(prompt)
                        : undefined;
                    if (ann?.stackGroupId === expected) continue;

                    const updated: ImageAnnotations = {
                        // Spread first — preserves synonymTags/searchTagVersion
                        // (see toggleFavorite).
                        ...ann,
                        imageId: image.id,
                        isFavorite: ann?.isFavorite ?? false,
                        tags: ann?.tags ?? [],
                        autoTags: ann?.autoTags ?? [],
                        metadataTags: ann?.metadataTags ?? [],
                        isAutoTagged: ann?.isAutoTagged,
                        stackGroupId: expected,
                        isStackAnalyzed: true,
                        // The old similarity assignment is void — the image
                        // re-enters clustering as part of its (new) group.
                        similarityGroupId: undefined,
                        isSimilarityAnalyzed: false,
                        // Prompt is part of the index text → the semantic
                        // stamp must clear (stamp contract).
                        isSemanticIndexed: false,
                        addedAt: ann?.addedAt ?? Date.now(),
                        updatedAt: Date.now(),
                    };
                    updatedAnnotations.push(updated);
                    newAnnotations.set(image.id, updated);
                }

                if (updatedAnnotations.length === 0) return;

                // Chunked persistence with event-loop yields (same yield
                // pattern as the lexical similarity loop).
                const CHUNK = 200;
                for (let i = 0; i < updatedAnnotations.length; i += CHUNK) {
                    await bulkSaveAnnotations(updatedAnnotations.slice(i, i + CHUNK));
                    await new Promise(r => setTimeout(r, 0));
                }

                // Update in-memory state — use get().images so we don't
                // overwrite thumbnail URLs loaded concurrently.
                const currentImages = get().images;
                const currentState = get();
                const imagesWithAnnotations = applyAnnotationsToImages(currentImages, newAnnotations);
                const filteredResult = filterAndSort({ ...currentState, images: imagesWithAnnotations, annotations: newAnnotations });
                const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);

                set({
                    ...filteredResult,
                    ...availableFilters,
                    images: imagesWithAnnotations,
                    annotations: newAnnotations,
                });

                console.log(`[Pipeline] Prompt hashes reconciled: ${updatedAnnotations.length} annotations re-opened for stacking/similarity/indexing`);
            } catch (error) {
                console.error('[Pipeline] Failed to reconcile prompt hashes:', error);
            }
        },

        handleStackImageDeletion: (deletedImageIds: string[]) => {
            const { annotations } = get();
            const deletedSet = new Set(deletedImageIds);

            // Build updated annotations: clear stackGroupId for deleted images
            const updatedList: ImageAnnotations[] = [];
            const newAnnotations = new Map(annotations);

            for (const [imageId, annotation] of annotations) {
                if (deletedSet.has(imageId) && (annotation.stackGroupId || annotation.isStackAnalyzed || annotation.similarityGroupId)) {
                    const updated = {
                        ...annotation,
                        stackGroupId: undefined,
                        isStackAnalyzed: false,
                        similarityGroupId: undefined,
                        isSimilarityAnalyzed: false,
                        updatedAt: Date.now(),
                    };
                    updatedList.push(updated);
                    newAnnotations.set(imageId, updated);
                }
            }

            if (updatedList.length > 0) {
                import('../services/imageAnnotationsStorage').then(({ bulkSaveAnnotations }) => {
                    bulkSaveAnnotations(updatedList);
                }).catch(() => {});

                const state = get();
                const imagesWithAnnotations = applyAnnotationsToImages(state.images, newAnnotations);
                const filteredResult = filterAndSort({ ...state, images: imagesWithAnnotations, annotations: newAnnotations });
                const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);

                set({
                    ...filteredResult,
                    ...availableFilters,
                    images: imagesWithAnnotations,
                    annotations: newAnnotations,
                });
            }
        },

        /**
         * Merge selected images and/or stacks into a single stack.
         *
         * Collects all directly-selected images AND all images belonging to
         * any selected stack (identified via its coverImage.id) and assigns
         * them a common similarityGroupId so the stacking engine groups them
         * together.  Also clears the selection on success.
         */
        mergeSelectedToStack: async () => {
            if (!isAiFeaturesEnabled()) return;
            const state = get();
            const { selectedImages, images, annotations } = state;

            if (selectedImages.size < 2) return;

            // ── 1. Collect all image IDs involved in the selection ─────────
            const directlySelected = new Set(selectedImages);
            const involvedImageIds = new Set<string>();

            // Collect stack group IDs of directly selected images so we can
            // pull in every image belonging to those stacks.
            const selectedStackGroupIds = new Set<string>();

            for (const img of images) {
                if (directlySelected.has(img.id)) {
                    involvedImageIds.add(img.id);
                    if (img.similarityGroupId) selectedStackGroupIds.add(img.similarityGroupId);
                    if (img.stackGroupId) selectedStackGroupIds.add(img.stackGroupId);
                }
            }

            // Add all sibling images from the same stacks
            for (const img of images) {
                if (
                    (img.similarityGroupId && selectedStackGroupIds.has(img.similarityGroupId)) ||
                    (img.stackGroupId && selectedStackGroupIds.has(img.stackGroupId))
                ) {
                    involvedImageIds.add(img.id);
                }
            }

            if (involvedImageIds.size < 2) return;

            // ── 1a. Save pre-merge snapshot for Ctrl+Z undo ───────────────
            const preMergeSnapshot: AnnotationUndoEntry['previousAnnotations'] = [];
            for (const imageId of involvedImageIds) {
                const ann = annotations.get(imageId);
                preMergeSnapshot.push({
                    imageId,
                    stackGroupId: ann?.stackGroupId,
                    similarityGroupId: ann?.similarityGroupId,
                    isSimilarityAnalyzed: ann?.isSimilarityAnalyzed,
                });
            }

            // ── 2. Choose a target similarityGroupId ──────────────────────
            // Reuse an existing similarityGroupId from one of the selected
            // stacks if available; otherwise generate a fresh one.
            let targetGroupId = '';
            for (const gid of selectedStackGroupIds) {
                if (gid) { targetGroupId = gid; break; }
            }
            if (!targetGroupId) {
                targetGroupId = `merged-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
            }

            // ── 3. Build updated annotations ──────────────────────────────
            const updatedAnnotations: ImageAnnotations[] = [];
            const newAnnotations = new Map(annotations);

            for (const imageId of involvedImageIds) {
                const existing = annotations.get(imageId);
                // Skip if already in the target group
                if (existing?.similarityGroupId === targetGroupId) continue;

                const updated: ImageAnnotations = {
                    // Spread first — preserves synonymTags/searchTagVersion
                    // (see toggleFavorite): a hardcoded rebuild drops them,
                    // re-queueing enriched images on every auto-tag run.
                    ...existing,
                    imageId,
                    isFavorite: existing?.isFavorite ?? false,
                    tags: existing?.tags ?? [],
                    autoTags: existing?.autoTags ?? [],
                    isAutoTagged: existing?.isAutoTagged ?? false,
                    metadataTags: existing?.metadataTags ?? [],
                    stackGroupId: existing?.stackGroupId,
                    similarityGroupId: targetGroupId,
                    isSimilarityAnalyzed: true,
                    isStackAnalyzed: existing?.isStackAnalyzed ?? false,
                    addedAt: existing?.addedAt ?? Date.now(),
                    updatedAt: Date.now(),
                };
                updatedAnnotations.push(updated);
                newAnnotations.set(imageId, updated);
            }

            if (updatedAnnotations.length === 0) return;

            // ── 4. Persist ───────────────────────────────────────────────
            try {
                const { bulkSaveAnnotations } = await import('../services/imageAnnotationsStorage');
                await bulkSaveAnnotations(updatedAnnotations);

                // Push undo entry only after persistence succeeds
                __undoStack.push({
                    kind: 'annotations',
                    description: `Merge ${involvedImageIds.size} images into stack`,
                    previousAnnotations: preMergeSnapshot,
                });
                // Keep the stack bounded
                while (__undoStack.length > MAX_UNDO_STACK) {
                    __undoStack.shift();
                }
            } catch (err) {
                console.error('[mergeSelectedToStack] Failed to persist annotations:', err);
            }

            // ── 5. Update in-memory state + clear selection ──────────────
            const updatedImages = applyAnnotationsToImages(images, newAnnotations);
            const filteredResult = filterAndSort({ ...state, images: updatedImages, annotations: newAnnotations });
            const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);

            set({
                ...filteredResult,
                ...availableFilters,
                images: updatedImages,
                annotations: newAnnotations,
                selectedImages: new Set(),
                selectionAnchorId: null,
                undoAvailable: __undoStack.length > 0,
            });
        },

        /**
         * Remove SPECIFIC images from their current stack by clearing their
         * similarityGroupId / stackGroupId.
         *
         * This is the explicit-id half of the unmerge pair. The library's
         * drill-down delegates to it after resolving its selection against the
         * group key; a popped-out stack window calls it directly because its
         * selection lives in the child renderer, not in this store.
         *
         * Returns true only when annotations were actually changed AND
         * persisted — a no-op or a failed write leaves the images where they
         * are, and callers keep their selection so the click stays retryable.
         */
        unmergeImagesFromStack: async (imageIds) => {
            if (!isAiFeaturesEnabled()) return false;

            const state = get();
            const { annotations } = state;

            if (imageIds.length === 0) return false;

            // Save pre-unmerge snapshot for Ctrl+Z undo
            const preUnmergeSnapshot: AnnotationUndoEntry['previousAnnotations'] = [];
            for (const imageId of imageIds) {
                const ann = annotations.get(imageId);
                preUnmergeSnapshot.push({
                    imageId,
                    stackGroupId: ann?.stackGroupId,
                    similarityGroupId: ann?.similarityGroupId,
                    isSimilarityAnalyzed: ann?.isSimilarityAnalyzed,
                });
            }

            const updatedAnnotations: ImageAnnotations[] = [];
            const newAnnotations = new Map(annotations);

            for (const imageId of imageIds) {
                const existing = annotations.get(imageId);
                if (!existing?.similarityGroupId && !existing?.stackGroupId) continue; // already standalone

                const updated: ImageAnnotations = {
                    ...existing,
                    stackGroupId: undefined,
                    similarityGroupId: undefined,
                    // Explicit marker of a MANUAL detach. The pipeline treats
                    // this exact shape as the user's decision and never
                    // re-assigns a hash; a record with NO isSimilarityAnalyzed
                    // key is a stamp written before enrichment, which the
                    // pipeline repairs once a prompt exists. See
                    // utils/stackingStamps.ts — do not drop this field.
                    isSimilarityAnalyzed: false,
                    // Keep isStackAnalyzed true — prevents the image from
                    // being automatically re-grouped on the next sync.
                    updatedAt: Date.now(),
                };
                updatedAnnotations.push(updated);
                newAnnotations.set(imageId, updated);
            }

            if (updatedAnnotations.length === 0) return false;

            // Persist before touching memory: a failed write must leave the
            // stack exactly as the user found it.
            try {
                const { bulkSaveAnnotations } = await import('../services/imageAnnotationsStorage');
                await bulkSaveAnnotations(updatedAnnotations);

                // Push undo entry
                __undoStack.push({
                    kind: 'annotations',
                    description: `Unmerge ${updatedAnnotations.length} image${updatedAnnotations.length > 1 ? 's' : ''} from stack`,
                    previousAnnotations: preUnmergeSnapshot,
                });
                while (__undoStack.length > MAX_UNDO_STACK) {
                    __undoStack.shift();
                }
            } catch (err) {
                console.error('[unmergeImagesFromStack] Failed to persist:', err);
                return false;
            }

            // No context surgery needed: the unmerged images just lost their
            // group ids, and drill-down membership is resolved live from that
            // group key — they drop out of the view on this very set().

            const updatedImages = applyAnnotationsToImages(state.images, newAnnotations);
            const filteredResult = filterAndSort({ ...state, images: updatedImages, annotations: newAnnotations });
            const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);

            set({
                ...filteredResult,
                ...availableFilters,
                images: updatedImages,
                annotations: newAnnotations,
                undoAvailable: __undoStack.length > 0,
            });
            return true;
        },

        /**
         * Remove selected images from their current stack by clearing
         * their similarityGroupId.  Only meaningful when viewing a stack
         * drill-down (libraryStackContext is set).
         */
        unmergeSelectedFromStack: async () => {
            const state = get();
            const { selectedImages, annotations, libraryStackContext } = state;

            if (selectedImages.size === 0 || !libraryStackContext) return;

            // Only unmerge images that are actually in the current stack —
            // membership resolved live from the group key.
            const stackImageIds = collectGroupMembers(state.images, annotations, libraryStackContext.groupKey);
            const toUnmerge = [...selectedImages].filter(id => stackImageIds.has(id));
            if (toUnmerge.length === 0) return;

            const unmerged = await get().unmergeImagesFromStack(toUnmerge);
            // The selection named images that just left the view; hold it until
            // the write lands so a failed unmerge stays retryable.
            if (unmerged) {
                set({ selectedImages: new Set(), selectionAnchorId: null });
            }
        },

        /**
         * Undo the most recent action on the session stack: put back files
         * that were deleted to the OS trash, or restore the pre-merge /
         * pre-unmerge annotation snapshot of a stack operation.
         */
        tryUndo: async (): Promise<UndoResult> => {
            const top = __undoStack[__undoStack.length - 1];
            if (!top) return { performed: false };
            // Stack-merge undo remains premium; file-delete undo is a core
            // file operation and stays available without a licence.
            if (top.kind !== 'delete' && !isAiFeaturesEnabled()) {
                return { performed: false };
            }
            __undoStack.pop();

            if (top.kind === 'delete') {
                const records = top.records;
                const restoreApi =
                    typeof window !== 'undefined' ? window.electronAPI : undefined;
                if (!restoreApi?.restoreTrashedFiles) {
                    set({ undoAvailable: __undoStack.length > 0 });
                    get().setError('Restoring deleted files is only available in the desktop app.');
                    return { performed: false, kind: 'delete' };
                }

                const requests = records.map((record) => ({
                    originalPath: isAbsolutePath(record.name)
                        ? record.name
                        : joinPathPreservingCase(record.directoryId, record.name),
                }));

                let response: Awaited<ReturnType<typeof restoreApi.restoreTrashedFiles>>;
                try {
                    response = await restoreApi.restoreTrashedFiles(requests);
                } catch (err) {
                    // Unexpected IPC failure: keep the entry so the user can retry.
                    __undoStack.push(top);
                    set({ undoAvailable: true });
                    get().setError(
                        `Failed to restore deleted files: ${err instanceof Error ? err.message : 'Unknown error'}`,
                    );
                    return { performed: false, kind: 'delete' };
                }
                if (!response?.success) {
                    __undoStack.push(top);
                    set({ undoAvailable: true });
                    get().setError(
                        `Failed to restore deleted files: ${response?.error ?? 'Unknown error'}`,
                    );
                    return { performed: false, kind: 'delete' };
                }

                const outcomes = Array.isArray(response.results) ? response.results : [];
                const restoredRecords: DeleteUndoRecord[] = [];
                const failures: string[] = [];
                const restoredDirectoryIds = new Set<string>();
                records.forEach((record, index) => {
                    const outcome = outcomes[index];
                    if (outcome?.success) {
                        restoredRecords.push(record);
                        restoredDirectoryIds.add(record.directoryId);
                    } else {
                        failures.push(
                            `${record.name}: ${outcome?.error ?? 'The file could not be restored.'}`,
                        );
                    }
                });

                // Put the user's curation back before the rescan re-adds the
                // files: the annotation map is what `_updateState` merges into
                // freshly indexed rows. Semantic vectors were deleted with the
                // image, so re-open the semantic gate for the re-index.
                const restoredAnnotations: ImageAnnotations[] = [];
                for (const record of restoredRecords) {
                    if (!record.annotation) continue;
                    restoredAnnotations.push({
                        ...record.annotation,
                        isSemanticIndexed: false,
                        updatedAt: Date.now(),
                    });
                }
                if (restoredAnnotations.length > 0) {
                    try {
                        const { bulkSaveAnnotations } = await import('../services/imageAnnotationsStorage');
                        await bulkSaveAnnotations(restoredAnnotations);
                    } catch (err) {
                        console.warn('[tryUndo] Failed to persist restored annotations:', err);
                    }
                    set((state) => {
                        const newAnnotations = new Map(state.annotations);
                        for (const annotation of restoredAnnotations) {
                            newAnnotations.set(annotation.imageId, annotation);
                        }
                        return { annotations: newAnnotations };
                    });
                }

                if (failures.length > 0) {
                    get().setError(
                        `Could not restore ${failures.length} deleted file${failures.length > 1 ? 's' : ''}: ${failures.join('; ')}`,
                    );
                }
                set({ undoAvailable: __undoStack.length > 0 });

                return {
                    performed: restoredRecords.length > 0,
                    kind: 'delete',
                    restoredDirectoryIds: Array.from(restoredDirectoryIds),
                    restoredCount: restoredRecords.length,
                    failedCount: failures.length,
                };
            }

            const entry = top;
            const state = get();
            const { annotations } = state;

            // Build restored annotations from the snapshot
            const restoredAnnotations: ImageAnnotations[] = [];
            const newAnnotations = new Map(annotations);

            for (const snap of entry.previousAnnotations) {
                const existing = annotations.get(snap.imageId);
                if (!existing) continue;

                // Skip if nothing changed (shouldn't happen, but safe)
                if (
                    existing.stackGroupId === snap.stackGroupId &&
                    existing.similarityGroupId === snap.similarityGroupId &&
                    existing.isSimilarityAnalyzed === snap.isSimilarityAnalyzed
                ) continue;

                const restored: ImageAnnotations = {
                    ...existing,
                    stackGroupId: snap.stackGroupId,
                    similarityGroupId: snap.similarityGroupId,
                    isSimilarityAnalyzed: snap.isSimilarityAnalyzed,
                    updatedAt: Date.now(),
                };
                restoredAnnotations.push(restored);
                newAnnotations.set(snap.imageId, restored);
            }

            if (restoredAnnotations.length === 0) {
                set({ undoAvailable: __undoStack.length > 0 });
                return { performed: false, kind: 'annotations' };
            }

            // Persist the restored annotations
            try {
                const { bulkSaveAnnotations } = await import('../services/imageAnnotationsStorage');
                await bulkSaveAnnotations(restoredAnnotations);
            } catch (err) {
                console.error('[tryUndo] Failed to persist restored annotations:', err);
                // Put the entry back so the user can retry
                __undoStack.push(entry);
                return { performed: false, kind: 'annotations' };
            }

            // An undo performed inside a stack view needs no re-add pass: the
            // restored group ids make the images members again, and the
            // drill-down resolves membership live from the group key.
            const updatedImages = applyAnnotationsToImages(state.images, newAnnotations);
            const filteredResult = filterAndSort({
                ...state,
                images: updatedImages,
                annotations: newAnnotations,
            });
            const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);

            set({
                ...filteredResult,
                ...availableFilters,
                images: updatedImages,
                annotations: newAnnotations,
                undoAvailable: __undoStack.length > 0,
            });

            return { performed: true, kind: 'annotations' };
        },

        /**
         * Compute LEXICAL similarity groupings from existing exact-match
         * stackGroupIds. Runs in BOTH pipeline branches — it is no longer the
         * semantic-off alternative to the vector pass.
         *
         * INCREMENTAL MODE: When existing similarity groups are already present,
         * only the newly-assigned stackGroupIds are compared against existing
         * group representatives — avoiding a full O(n²) reclustering.
         *
         * FULL MODE (first run): When no similarity groups exist yet, delegates
         * to the engine for full token-bucketed Union-Find clustering.
         *
         * Returns the exact-prompt groups this run CONSIDERED — Step 0's
         * `newStackGroupIds`, i.e. groups that had no similarityGroupId when
         * the pass started (plus any it backfilled a stackGroupId for).
         *
         * The vector pass consumes that set as its candidate list. It cannot
         * recover it from annotations afterwards: once this pass stamps every
         * group `isSimilarityAnalyzed`, "had no similarity id a moment ago" and
         * "was already a permanent singleton" become indistinguishable, and
         * offering the latter would re-offer every single-image group in the
         * library on every round.
         *
         * `undefined` = the pass did not run (premium gate, reentrancy,
         * annotations not loaded, engine unavailable) — the vector pass then
         * falls back to its never-analyzed candidate rule.
         */
        computeSimilarityGroups: async (): Promise<{ processedStackGroupIds: Set<string> } | undefined> => {
            const state = get();
            const { images, annotations } = state;

            // Premium gate: similarity grouping is an AI feature — skip
            // BEFORE any progress reporting so non-premium users never see
            // a "Loading similarity engine..." flash for work that can't run.
            if (!isAiFeaturesEnabled()) {
                console.log('[SimilarityGroups] Premium not enabled — skipping similarity computation');
                return undefined;
            }

            // Prevent concurrent runs (module-level guard — survives state updates)
            if (__similaritySyncInProgress) {
                __similaritySyncQueued = true;
                return undefined;
            }

            // Guard: do not run before annotations are loaded from IndexedDB.
            // Prevents the same race described in syncNewImagesToStacks.
            if (!state.isAnnotationsLoaded) {
                console.log('[SimilarityGroups] Annotations not yet loaded — deferring');
                return undefined;
            }

            __similaritySyncInProgress = true;

            const reportProgress = (current: number, total: number, message: string) => {
                get().setSimilarityGroupProgress({ current, total, message });
            };

            try {
                reportProgress(0, 1, 'Loading similarity engine...');

                const { createStackingEngine } = await import('../services/aiBridge');
                const engine = await createStackingEngine();
                if (!engine) {
                    console.log('[Stacks] AI intelligence not available — skipping similarity computation');
                    return undefined;
                }

                const { bulkSaveAnnotations } = await import('../services/imageAnnotationsStorage');

                const currentAnnotations = new Map(annotations);

                // ── Step 0: Ensure all images have stackGroupId ──────────
                // Also tracks which stackGroupIds need similarity assignment
                // (images with stackGroupId but no similarityGroupId yet).
                reportProgress(0, images.length, 'Assigning prompt IDs...');
                const missingStackIds: ImageAnnotations[] = [];
                const newStackGroupIds = new Set<string>();
                for (const img of images) {
                    // A Phase A catalog stub has no metadata, hence no prompt.
                    // Judging it here stamps "analyzed, no group" — the shape
                    // of a manual unmerge — and permanently unstacks an image
                    // that is about to become stackable. The round after
                    // enrichment handles it.
                    if (isCatalogStub(img)) continue;

                    const ann = currentAnnotations.get(img.id);
                    const prompt = img.prompt
                        || img.metadata?.normalizedMetadata?.prompt
                        || img.metadata?.positive_prompt;

                    // ── Guard: respect intentional unmerging ─────────────────
                    // When a user manually unmerges an image, the group ids
                    // are cleared but isStackAnalyzed stays true AND
                    // isSimilarityAnalyzed is written as false. That flag is
                    // the marker of a user decision — do NOT re-assign a hash
                    // behind their back. A stamp with no similarity flag was
                    // written before enrichment; it is repaired here once a
                    // prompt exists (see utils/stackingStamps.ts), and left
                    // alone otherwise so a genuinely prompt-less image does
                    // not get rewritten every round.
                    if (isManuallyUnstacked(ann)) continue;
                    if (hasPrematureStackStamp(ann) && !(prompt && prompt.trim())) continue;

                    if (!ann?.stackGroupId) {
                        // Image was never analyzed — assign stackGroupId now
                        const stackGroupId = prompt && prompt.trim()
                            ? engine.generatePromptHash(prompt)
                            : undefined;

                        const updated: ImageAnnotations = {
                            // Spread first — preserves synonymTags/searchTagVersion
                            // (see toggleFavorite): a hardcoded rebuild drops
                            // them, re-queueing enriched images on every run.
                            ...ann,
                            imageId: img.id,
                            isFavorite: ann?.isFavorite ?? false,
                            tags: ann?.tags ?? [],
                            autoTags: ann?.autoTags ?? [],
                            metadataTags: ann?.metadataTags ?? [],
                            isAutoTagged: ann?.isAutoTagged,
                            stackGroupId,
                            similarityGroupId: ann?.similarityGroupId,
                            isStackAnalyzed: true,
                            addedAt: ann?.addedAt ?? Date.now(),
                            updatedAt: Date.now(),
                        };
                        missingStackIds.push(updated);
                        currentAnnotations.set(img.id, updated);
                        if (stackGroupId) {
                            if (!ann?.similarityGroupId) {
                                newStackGroupIds.add(stackGroupId);
                            }
                        }
                    } else if (ann.stackGroupId && !ann.similarityGroupId) {
                        // Image has exact-match group but was never similarity-merged.
                        // This happens when syncNewImagesToStacks already ran and
                        // assigned stackGroupId, but computeSimilarityGroups was
                        // deferred — the image needs incremental matching now.
                        newStackGroupIds.add(ann.stackGroupId);
                    }
                }

                if (missingStackIds.length > 0) {
                    console.log(`[SimilarityGroups] Assigned stackGroupId to ${missingStackIds.length} images that were missing it`);
                    await bulkSaveAnnotations(missingStackIds);

                    const currentImages = get().images;
                    const currentState = get();
                    const imagesWithAnnotations = applyAnnotationsToImages(currentImages, currentAnnotations);
                    const filteredResult = filterAndSort({ ...currentState, images: imagesWithAnnotations, annotations: currentAnnotations });
                    const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);

                    set({
                        ...filteredResult,
                        ...availableFilters,
                        images: imagesWithAnnotations,
                        annotations: currentAnnotations,
                    });
                }

                if (newStackGroupIds.size === 0) {
                    // Nothing new to cluster — but still hand back the (empty)
                    // candidate set so the vector pass knows this pass RAN and
                    // found nothing, rather than never having run at all.
                    return { processedStackGroupIds: newStackGroupIds };
                }

                // ── Step 1: Build existing similarity group map ──────────
                // existingSimGroups: similarityGroupId → all distinct prompts
                // Using ALL prompts per group (not just one representative)
                // ensures new prompts match reliably even when groups contain
                // diverse prompt variations.
                const existingSimGroups = new Map<string, Set<string>>();
                for (const img of images) {
                    const ann = currentAnnotations.get(img.id);
                    const simId = ann?.similarityGroupId;
                    if (!simId) continue;

                    let prompts = existingSimGroups.get(simId);
                    if (!prompts) {
                        prompts = new Set();
                        existingSimGroups.set(simId, prompts);
                    }

                    const prompt = img.prompt
                        || img.metadata?.normalizedMetadata?.prompt
                        || img.metadata?.positive_prompt;
                    if (prompt && prompt.trim()) {
                        prompts.add(prompt.trim());
                    }
                }

                // ── Step 2: Build new group entries ──────────────────────
                const newEntries: Array<{ groupId: string; prompt: string }> = [];
                for (const img of images) {
                    const ann = currentAnnotations.get(img.id);
                    const sgId = ann?.stackGroupId;
                    if (!sgId || !newStackGroupIds.has(sgId) || newEntries.some(e => e.groupId === sgId)) continue;

                    const prompt = img.prompt
                        || img.metadata?.normalizedMetadata?.prompt
                        || img.metadata?.positive_prompt;
                    if (prompt && prompt.trim()) {
                        newEntries.push({ groupId: sgId, prompt });
                    }
                }

                console.log(`[SimilarityGroups] ${newEntries.length} new prompt groups, ${existingSimGroups.size} existing similarity groups`);

                // ── Step 3: Assign similarityGroupIds ────────────────────
                let groupIdToSimId: Map<string, string>;

                if (existingSimGroups.size === 0) {
                    // First run — full clustering of all groups
                    const allGroups = new Map<string, string>();
                    for (const img of images) {
                        const ann = currentAnnotations.get(img.id);
                        const sgId = ann?.stackGroupId;
                        if (!sgId || allGroups.has(sgId)) continue;
                        const prompt = img.prompt
                            || img.metadata?.normalizedMetadata?.prompt
                            || img.metadata?.positive_prompt;
                        if (prompt && prompt.trim()) {
                            allGroups.set(sgId, prompt);
                        }
                    }

                    if (allGroups.size <= 1) {
                        groupIdToSimId = new Map<string, string>();
                        if (allGroups.size === 1) {
                            const [sgId] = allGroups.keys();
                            groupIdToSimId.set(sgId, sgId);
                        }
                    } else {
                        const result = await engine.computeSimilarityGroupIds({
                            groups: Array.from(allGroups.entries()).map(([groupId, prompt]) => ({ groupId, prompt })),
                            threshold: SIMILARITY_MATCH_THRESHOLD,
                            onProgress: reportProgress,
                        });
                        groupIdToSimId = result.groupIdToSimId;
                    }
                } else {
                    // Incremental — compare new prompts against ALL prompts in
                    // each existing similarity group (not just one representative).
                    groupIdToSimId = new Map<string, string>();

                    // Pre-index new entries by groupId — the per-pair `.find`
                    // made this loop O(n²); a Map lookup keeps it O(n).
                    const newEntriesById = new Map(newEntries.map(e => [e.groupId, e] as const));

                    // Yield to the event loop every 50 pairs — synchronous
                    // similarity math over a large library visibly froze the UI.
                    // Progress is reported on the same cadence: after a
                    // reprocess this loop can cover thousands of groups, and
                    // without a message the footer pins on the stale
                    // "Assigning prompt IDs..." from Step 0.
                    let pairsSinceYield = 0;
                    let processedEntries = 0;
                    for (const entry of newEntries) {
                        let bestMatch: string | null = null;
                        let bestScore = 0;

                        // Check against ALL prompts in each existing similarity group
                        for (const [simId, prompts] of existingSimGroups) {
                            for (const groupPrompt of prompts) {
                                const score = engine.computePromptSimilarity(entry.prompt, groupPrompt, SIMILARITY_MATCH_THRESHOLD);
                                if (score >= SIMILARITY_MATCH_THRESHOLD && score > bestScore) {
                                    bestScore = score;
                                    bestMatch = simId;
                                }
                                if (++pairsSinceYield % 50 === 0) {
                                    reportProgress(0, 1, `Comparing prompt similarity… (${processedEntries + 1}/${newEntries.length} groups)`);
                                    await new Promise(r => setTimeout(r, 0));
                                }
                            }
                        }

                        // Also check against other new entries (already-processed ones)
                        for (const [sgId, simId] of groupIdToSimId) {
                            const otherEntry = newEntriesById.get(sgId);
                            if (!otherEntry) continue;
                            const score = engine.computePromptSimilarity(entry.prompt, otherEntry.prompt, SIMILARITY_MATCH_THRESHOLD);
                            if (score >= SIMILARITY_MATCH_THRESHOLD && score > bestScore) {
                                bestScore = score;
                                bestMatch = simId;
                            }
                            if (++pairsSinceYield % 50 === 0) {
                                reportProgress(0, 1, `Comparing prompt similarity… (${processedEntries + 1}/${newEntries.length} groups)`);
                                await new Promise(r => setTimeout(r, 0));
                            }
                        }

                        groupIdToSimId.set(entry.groupId, bestMatch || entry.groupId);
                        processedEntries++;
                    }
                }

                // ── Step 4: Seed existing mappings so they pass through unchanged ──
                // Without this, existing stackGroupIds not in groupIdToSimId would
                // fall back to their own stackGroupId, ejecting them from their
                // similarity groups.
                for (const [imageId, annotation] of currentAnnotations) {
                    const sgId = annotation.stackGroupId;
                    if (!sgId || groupIdToSimId.has(sgId)) continue;
                    // Preserve the existing similarityGroupId mapping for unchanged groups
                    const existingSimId = annotation.similarityGroupId || sgId;
                    groupIdToSimId.set(sgId, existingSimId);
                }

                // ── Step 5: Apply results to annotations ─────────────────
                reportProgress(0, 1, 'Saving similarity groups...');
                const now = Date.now();
                const updatedAnnotations: ImageAnnotations[] = [];

                for (const [imageId, annotation] of currentAnnotations) {
                    const sgId = annotation.stackGroupId;
                    
                    // Prevent silent unstacking of manually merged images.
                    // If an image has no stackGroupId (e.g. manually unstacked),
                    // the clustering engine should not forcefully remove its similarityGroupId.
                    if (!sgId) continue;

                    const simId = groupIdToSimId.get(sgId);
                    const targetId = simId || sgId;

                    if (annotation.similarityGroupId !== targetId || !annotation.isSimilarityAnalyzed) {
                        const updated = { ...annotation, similarityGroupId: targetId, isSimilarityAnalyzed: true, updatedAt: now };
                        updatedAnnotations.push(updated);
                    }
                }

                if (updatedAnnotations.length > 0) {
                    await bulkSaveAnnotations(updatedAnnotations);

                    // Fetch the freshest state to prevent overwriting concurrent user actions
                    const currentState = get();
                    const freshAnnotations = new Map(currentState.annotations);
                    
                    // Apply ONLY our specific updates to the fresh state
                    for (const updated of updatedAnnotations) {
                        // Merge with the freshest version of the annotation
                        const current = freshAnnotations.get(updated.imageId) || updated;
                        freshAnnotations.set(updated.imageId, { ...current, similarityGroupId: updated.similarityGroupId, isSimilarityAnalyzed: updated.isSimilarityAnalyzed, updatedAt: now });
                    }

                    const imagesWithAnnotations = applyAnnotationsToImages(currentState.images, freshAnnotations);
                    const filteredResult = filterAndSort({ ...currentState, images: imagesWithAnnotations, annotations: freshAnnotations });
                    const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);

                    set({
                        ...filteredResult,
                        ...availableFilters,
                        images: imagesWithAnnotations,
                        annotations: freshAnnotations,
                    });

                    console.log(`Similarity groups updated: ${newEntries.length} new prompts → ${updatedAnnotations.length} annotations changed`);
                }

                return { processedStackGroupIds: newStackGroupIds };
            } catch (error) {
                console.error('Failed to compute similarity groups:', error);
                reportProgress(0, 0, 'Similarity grouping failed');
                return undefined;
            } finally {
                __similaritySyncInProgress = false;
                if (__similaritySyncQueued) {
                    __similaritySyncQueued = false;
                    console.log('[SimilarityGroups] Running queued similarity computation');
                    setTimeout(() => get().computeSimilarityGroups(), 100);
                }
                // Clear progress after a short delay so the user sees completion
                setTimeout(() => get().setSimilarityGroupProgress(null), 1500);
            }
        },

        /**
         * Vector similarity — the embedding-based clustering that ADDS merges
         * ON TOP of the lexical pass. Runs after the semantic pass (prompt
         * vectors only exist once it has embedded them) and after
         * `computeSimilarityGroups`, whose candidate set it consumes.
         *
         * ⚠️ INVARIANT — vector may only ADD members to a stack, never remove
         * a lexical match. The pre-vector lexical partition is the floor.
         * Two rules enforce it:
         *   • Only STANDALONE groups — sole occupants of their similarity
         *     bucket — become candidates, whichever arm admits them. An
         *     already-clustered group is a merge TARGET, never a source:
         *     offering it would let the module's single best-match target
         *     repoint it out of its own cluster, i.e. silently split a stack.
         *     The requirement applies to the never-analyzed arm too — an
         *     un-analyzed group can still carry a similarity id inherited from
         *     a partial reset.
         *   • A write is skipped for any group outside the candidate set, so
         *     every unconsidered group keeps exactly the id lexical gave it.
         * Together these make the write provably monotone.
         *
         * Flow:
         *   1. Collect candidate groups (deduped by stackGroupId — one vector
         *      per exact prompt) and existing similarity groups (with members).
         *   2. embedPromptVectors backfills rep vectors — Δ-skipped in steady
         *      state, so a normal round embeds 0 texts.
         *   3. clusterPromptGroups merges candidates into existing groups by
         *      cosine similarity (union-only: manual merges never split).
         *   4. Apply similarityGroupId per image in a candidate group.
         *      isSemanticIndexed is deliberately NOT touched — writing a
         *      similarity id is not an index-text write (stamp contract), and
         *      the semantic phase already ran this round.
         *
         * On coordinator/cluster failure the lexical computeSimilarityGroups()
         * is re-run as a safety net; since lexical already ran this round it
         * typically no-ops, but stacks still form when this is called directly.
         */
        computeVectorSimilarityGroups: async (candidateStackGroupIds) => {
            // Branch gate: vector clustering only runs when semantic search is
            // fully enabled (master ∧ license ∧ settings pref).
            if (!isSemanticSearchEnabled()) {
                console.log('[VectorSimilarity] Semantic search disabled — skipping vector clustering');
                return;
            }

            // Reentrancy guard (same pattern as the lexical action's).
            if (__vectorSimilarityInProgress) {
                __vectorSimilarityQueued = true;
                return;
            }

            if (!get().isAnnotationsLoaded) {
                console.log('[VectorSimilarity] Annotations not yet loaded — deferring');
                return;
            }

            __vectorSimilarityInProgress = true;

            const reportProgress = (current: number, total: number, message: string) => {
                get().setSimilarityGroupProgress({ current, total, message });
            };

            try {
                reportProgress(0, 1, 'Loading semantic coordinator...');

                const coordinator = await getSemanticCoordinator();
                const { bulkSaveAnnotations } = await import('../services/imageAnnotationsStorage');

                const currentAnnotations = new Map(get().annotations);
                const images = get().images;
                const imagesById = new Map(images.map((img) => [img.id, img]));

                // ── Step 1: collect groups ────────────────────────────────
                // Candidates: images with a stackGroupId that can still be
                // merged into a stack (dedupe by stackGroupId — the
                // representative image stands for the group's prompt; the
                // intentional-unstack guard is the existing "no stackGroupId
                // → skip" rule). Everything else is a merge TARGET, bucketed
                // by the similarity group it already belongs to.
                //
                // A group is a candidate when it is standalone AND either:
                //   • it was never analyzed (direct calls, first round after a
                //     version bump) — the pre-union rule, preserved so callers
                //     that pass no candidate set behave exactly as before; or
                //   • the lexical pass just offered it.
                // Standalone is REQUIRED for both arms: only a group nobody
                // else shares an id with can be helped by a vector merge, and
                // only such a group is safe to offer as a source.
                reportProgress(0, images.length, 'Collecting prompt groups...');
                const newGroups: Array<{ groupId: string; prompt: string; representativeImageId: string }> = [];
                const seenStackIds = new Set<string>();
                const existingMemberImages = new Map<string, string[]>();

                // How many exact-prompt groups share each similarity bucket. A
                // group is STANDALONE — a legal merge source — only when it is
                // alone in its bucket.
                //
                // ⚠️ Do NOT test `similarityGroupId === stackGroupId` for this.
                // The root member of a merged cluster keeps its OWN stackGroupId
                // as the cluster id (the module's "root member id wins"), so the
                // root satisfies that equality forever while its siblings do not
                // — it would be offered as a standalone candidate and the
                // module's single best-match target could repoint it OUT of its
                // own cluster, orphaning the siblings. Cardinality is the
                // property that actually distinguishes merged from standalone.
                const stackGroupIdsBySimId = new Map<string, Set<string>>();
                for (const image of images) {
                    const ann = currentAnnotations.get(image.id);
                    if (!ann?.stackGroupId) continue;
                    // A catalog stub has no prompt yet — it can neither be a
                    // representative (its prompt is empty) nor be judged as a
                    // target. Skip it; the round after enrichment sees it.
                    if (isCatalogStub(image)) continue;
                    const bucketId = ann.similarityGroupId ?? ann.stackGroupId;
                    const sgIds = stackGroupIdsBySimId.get(bucketId);
                    if (sgIds) sgIds.add(ann.stackGroupId);
                    else stackGroupIdsBySimId.set(bucketId, new Set([ann.stackGroupId]));
                }

                const isStandaloneGroup = (sgId: string, simId: string | undefined) =>
                    (stackGroupIdsBySimId.get(simId ?? sgId)?.size ?? 1) === 1;

                for (const image of images) {
                    const ann = currentAnnotations.get(image.id);
                    if (!ann?.stackGroupId) continue;
                    // Same stub rule as the bucket loop: an unread image must
                    // not claim the representative slot (empty prompt) and
                    // hide its enriched siblings from this round.
                    if (isCatalogStub(image)) continue;

                    // A source must be standalone whichever arm admits it: a
                    // group already sharing a bucket with siblings is a merge
                    // TARGET, and offering it back is the split described above.
                    const isCandidate = (!ann.isSimilarityAnalyzed
                            || (!!candidateStackGroupIds && candidateStackGroupIds.has(ann.stackGroupId)))
                        && isStandaloneGroup(ann.stackGroupId, ann.similarityGroupId);

                    if (isCandidate) {
                        if (seenStackIds.has(ann.stackGroupId)) continue;
                        seenStackIds.add(ann.stackGroupId);
                        const prompt = resolveImagePrompt(image).trim();
                        if (!prompt) continue;
                        newGroups.push({ groupId: ann.stackGroupId, prompt, representativeImageId: image.id });
                    } else {
                        // `?? stackGroupId` matters: an analyzed group that was
                        // backfilled a stackGroupId but never got a similarity
                        // id still forms its own target bucket rather than
                        // being dropped from the existing-group set.
                        const targetId = ann.similarityGroupId ?? ann.stackGroupId;
                        const members = existingMemberImages.get(targetId);
                        if (members) members.push(image.id);
                        else existingMemberImages.set(targetId, [image.id]);
                    }
                }

                if (newGroups.length === 0) {
                    console.log('[VectorSimilarity] No new prompt groups — nothing to cluster');
                    return;
                }

                // Cross-lingual relaxation: any member with a non-Latin prompt
                // lowers the merge threshold for its group (mirrors the
                // module's PROMPT_GROUPING_CROSSLINGUAL_DELTA handling).
                const existingGroups = Array.from(existingMemberImages.entries()).map(
                    ([groupId, memberImageIds]) => ({
                        groupId,
                        memberImageIds,
                        nonLatin: memberImageIds.some((id) => {
                            const img = imagesById.get(id);
                            return !!img && NON_LATIN_SCRIPT_RE.test(resolveImagePrompt(img));
                        }),
                    }),
                );

                // ── Step 2: demand-embed any missing rep vectors ──────────
                // The semantic pass already embedded these prompts (same
                // batches), so this is Δ-skipped in steady state. It exists
                // for the upgrade backfill: the library was stamped before
                // prompt vectors existed (similarity version 2→3 reset).
                reportProgress(0, newGroups.length, 'Embedding prompt vectors...');
                const embedResult = await coordinator.embedPromptVectors(
                    newGroups.map((g) => ({ id: g.representativeImageId, prompt: g.prompt })),
                );
                console.log(
                    `[VectorSimilarity] Prompt vectors: ${embedResult.embedded} embedded, ${embedResult.skipped} current`,
                );

                // ── Step 3: cluster (chunked in-module, centroids persisted) ─
                reportProgress(0, newGroups.length, 'Clustering prompt groups...');
                const result = await coordinator.clusterPromptGroups({
                    newGroups,
                    existingGroups,
                    // NO threshold. The vector bar is the MODULE's own constant
                    // (PROMPT_GROUPING_VECTOR_THRESHOLD, 0.90 on the CENTERED
                    // scale), deliberately not this app's
                    // SIMILARITY_MATCH_THRESHOLD (0.80). The two signals merge
                    // on OR, which once argued for a shared bar — but 0.80 is
                    // calibrated for the lexical hybrid (0.6·jaccard +
                    // 0.4·levenshtein) while the cosine is a different metric on
                    // a different scale. Sharing the number was itself part of
                    // the over-merging: passing it here re-imposed a lexical bar
                    // on a cosine. The dev tester still passes one explicitly —
                    // that is its threshold sweep, and the calibration vehicle
                    // for the module's default.
                    onProgress: (p) => reportProgress(p.current, p.total, p.message ?? 'Clustering prompt groups...'),
                });

                // ── Step 4: apply similarityGroupId per image ─────────────
                // ONLY the candidate groups collected in Step 1 are written.
                // Every other group keeps exactly the similarityGroupId the
                // lexical pass gave it — that is the "vector may only add"
                // invariant, enforced here rather than trusted upstream.
                //
                // A candidate the module omitted (no usable vector, or a
                // model/dimension mismatch) keeps its current id instead of
                // being self-assigned; it still converges (isSimilarityAnalyzed
                // is stamped either way) rather than being re-embedded forever.
                const now = Date.now();
                const updatedAnnotations: ImageAnnotations[] = [];

                for (const [imageId, annotation] of currentAnnotations) {
                    const sgId = annotation.stackGroupId;
                    if (!sgId || !seenStackIds.has(sgId)) continue;

                    const simId = result.groupIdToSimId.get(sgId);
                    const targetId = simId || annotation.similarityGroupId || sgId;
                    if (annotation.similarityGroupId !== targetId || !annotation.isSimilarityAnalyzed) {
                        updatedAnnotations.push({
                            ...annotation,
                            similarityGroupId: targetId,
                            isSimilarityAnalyzed: true,
                            updatedAt: now,
                        });
                    }
                }

                if (updatedAnnotations.length > 0) {
                    // Chunked persistence with event-loop yields (same yield
                    // pattern as the lexical similarity loop).
                    const CHUNK = 200;
                    for (let i = 0; i < updatedAnnotations.length; i += CHUNK) {
                        await bulkSaveAnnotations(updatedAnnotations.slice(i, i + CHUNK));
                        await new Promise(r => setTimeout(r, 0));
                    }

                    // Fetch the freshest state to prevent overwriting concurrent user actions
                    const currentState = get();
                    const freshAnnotations = new Map(currentState.annotations);

                    // Apply ONLY our specific updates to the fresh state
                    for (const updated of updatedAnnotations) {
                        const current = freshAnnotations.get(updated.imageId) || updated;
                        freshAnnotations.set(updated.imageId, {
                            ...current,
                            similarityGroupId: updated.similarityGroupId,
                            isSimilarityAnalyzed: updated.isSimilarityAnalyzed,
                            updatedAt: now,
                        });
                    }

                    const imagesWithAnnotations = applyAnnotationsToImages(currentState.images, freshAnnotations);
                    const filteredResult = filterAndSort({ ...currentState, images: imagesWithAnnotations, annotations: freshAnnotations });
                    const availableFilters = recalculateAvailableFilters(filteredResult.filteredImages);

                    set({
                        ...filteredResult,
                        ...availableFilters,
                        images: imagesWithAnnotations,
                        annotations: freshAnnotations,
                    });

                    console.log(`[VectorSimilarity] Similarity groups updated: ${newGroups.length} new prompt groups → ${updatedAnnotations.length} annotations changed`);
                }
            } catch (error) {
                console.error('Failed to compute vector similarity groups:', error);
                reportProgress(0, 0, 'Vector clustering failed');
                // Lexical safety net — stacks still form without AI embeddings.
                // In the pipeline this re-entry normally no-ops: lexical already
                // ran this round and the store's in-progress/late-exit guards
                // short-circuit it. It still matters for DIRECT callers, which
                // have no lexical pass behind them.
                console.log('[VectorSimilarity] Falling back to lexical similarity computation');
                await get().computeSimilarityGroups();
            } finally {
                __vectorSimilarityInProgress = false;
                if (__vectorSimilarityQueued) {
                    __vectorSimilarityQueued = false;
                    console.log('[VectorSimilarity] Running queued vector similarity computation');
                    setTimeout(() => get().computeVectorSimilarityGroups(), 100);
                }
                // Clear progress after a short delay so the user sees completion
                setTimeout(() => get().setSimilarityGroupProgress(null), 1500);
            }
        },

        /**
         * Unified post-indexing pipeline coordinator — a thin queue wrapper
         * around the raw `runPipelineRound()` (module level, above).
         *
         * Runs processing phases SEQUENTIALLY for images that need them:
         *   1. Stacking (exact prompt hashing → stackGroupId)
         *   2. Similarity grouping (semantic clustering → similarityGroupId)
         *   3. Auto-tagging (AI enrichment, library scope)
         *   4. Semantic search indexing (textHash Δ → semanticVectors)
         *
         * Called from:
         *   - App.tsx on startup (when annotations loaded + indexing idle)
         *   - useImageLoader.ts after file watcher detects new images
         *
         * Serialization: the global processingQueue runs ONE job at a time,
         * FIFO — no more module-level flags + 500 ms setTimeout replays.
         * Rapid calls coalesce while a round is PENDING, but a call arriving
         * while a round RUNS is appended, so freshly added images always get
         * their own pass.
         *
         * ⚠️ Never `await` this from INSIDE a queued job — FIFO would
         * deadlock. Queued jobs call the raw `runPipelineRound()` instead.
         */
        processPostIndexingPipeline: () =>
            processingQueue.enqueueOnce('pipeline', runPipelineRound, { label: 'post-indexing pipeline' }),

        // ── Semantic Search Actions (Phase 5) ─────────────────────────

        setSemanticMode: (mode) => {
            // Turning OFF must invalidate the semantic pipeline. A search
            // fired while ON (300 ms debounce + WebGPU inference can take
            // seconds) must not land after the toggle: without the cancel +
            // seq bump it resurrects hits and the relevance sort under a
            // gray sparkle, and the next ON instantly merges those stale
            // hits before the fresh search lands. clearSemanticSearch drops
            // hits + restores the durable sort — re-enabling re-runs the
            // query, so nothing is lost.
            if (mode === 'off' && get().semanticMode === 'semantic') {
                get().clearSemanticSearch();
            }
            set(state => ({
                ...filterAndSort({ ...state, semanticMode: mode }),
                semanticMode: mode,
                ...(mode === 'off' && state.sortOrder === 'relevance'
                    ? { sortOrder: useSettingsStore.getState().sortOrder || 'date-desc' }
                    : {}),
            }));
            // Phase 6: re-run the current query in the new mode so results
            // reflect the switched ranking ('semantic' replaces the keyword
            // filter entirely). Debounced + seq-guarded; no-op when 'off' or
            // no query.
            if (mode === 'semantic') {
                const query = get().searchQuery;
                if (query && query.trim()) {
                    void get().runSemanticSearch(query);
                }
            }
        },

        /**
         * Debounced semantic query (§8.1). The 300ms window coalesces
         * keystrokes so the worker only sees the settled query; the
         * coordinator's latest-query-wins (§5.1) backs it up when searches
         * do overlap. Results from a superseded search are discarded via
         * the __semanticSearchSeq guard.
         */
        runSemanticSearch: async (query) => {
            if (__semanticSearchTimer) {
                clearTimeout(__semanticSearchTimer);
                __semanticSearchTimer = null;
            }

            const trimmed = (query ?? '').trim();
            if (!trimmed) {
                get().clearSemanticSearch();
                return;
            }

            if (!isSemanticSearchEnabled()) {
                set({ semanticHits: null, semanticSearchStatus: 'unavailable', semanticLastError: null });
                return;
            }

            const seq = ++__semanticSearchSeq;
            set({ semanticSearchStatus: 'loading' });

            __semanticSearchTimer = setTimeout(async () => {
                __semanticSearchTimer = null;
                try {
                    const coordinator = await getSemanticCoordinator();
                    const hits = await coordinator.search(trimmed);
                    if (seq !== __semanticSearchSeq) return; // superseded by a newer query
                    const state = get();
                    set({
                        semanticHits: hits,
                        semanticSearchStatus: 'ready',
                        semanticLastError: null,
                        // Semantic results default to relevance order — the
                        // sort box shows "Relevance" while they're on screen.
                        sortOrder: 'relevance',
                        ...filterAndSort({ ...state, semanticHits: hits, sortOrder: 'relevance' }),
                    });
                } catch (error) {
                    if (seq !== __semanticSearchSeq) return;
                    console.error('Semantic search failed:', error);
                    set({
                        semanticHits: null,
                        semanticSearchStatus: 'error',
                        semanticLastError: error instanceof Error ? error.message : String(error),
                    });
                }
            }, SEMANTIC_SEARCH_DEBOUNCE_MS);
        },

        /** Clear hits + pending work; restores the normal (keyword/sort) flow. */
        clearSemanticSearch: () => {
            if (__semanticSearchTimer) {
                clearTimeout(__semanticSearchTimer);
                __semanticSearchTimer = null;
            }
            __semanticSearchSeq++; // invalidate any in-flight search
            set(state => ({
                ...filterAndSort({ ...state, semanticHits: null }),
                semanticHits: null,
                semanticSearchStatus: 'idle',
                semanticLastError: null,
                // 'relevance' exists only while semantic hits are on screen;
                // restore the user's durable sort (last persisted choice)
                // when the search ends or the mode turns off.
                ...(state.sortOrder === 'relevance'
                    ? { sortOrder: useSettingsStore.getState().sortOrder || 'date-desc' }
                    : {}),
            }));
        },

        /**
         * Queue-wrapped semantic indexing (§8.3 — pipeline phase, Settings →
         * Re-index, tag edits). Serialized app-wide by processingQueue:
         * pending duplicates coalesce by key; a run in flight does NOT
         * swallow a new request (the queue appends it after).
         *
         * ⚠️ NEVER await this from inside a queued job (FIFO deadlock) — call
         * the raw `runSemanticIndexNow` implementation instead.
         *
         * `options.force` (Settings → Re-index): wipes the index first, so
         * the Δ run becomes a full re-embed.
         *
         * `options.chunkSize` is an internal knob (tests force small chunks);
         * production runs embed in SEMANTIC_INDEX_CHUNK_SIZE batches, stamping
         * each chunk as it resolves so a crash resumes at the last chunk.
         */
        semanticIndexImages: (options?: { force?: boolean; chunkSize?: number }) => {
            if (options?.force) {
                // Survives coalescing into a pending non-force job: the run
                // must also clear the index or the rebuild silently degrades
                // to a Δ run.
                __semanticIndexQueuedForce = true;
            }
            return processingQueue.enqueueOnce('semantic', () => runSemanticIndexNow(options), { label: 'semantic indexing' });
        },

        /**
         * Cancel an in-flight semantic indexing run (Footer × button): clears
         * the progress bar immediately, drops a queued replay, and asks the
         * coordinator to abort — it stops sending new embed batches, persists
         * the completed ones, and rejects the run (swallowed as a cancel by
         * semanticIndexImages).
         */
        cancelSemanticIndexing: () => {
            set({ semanticIndexProgress: null });
            __semanticIndexQueuedForce = false;
            processingQueue.dropQueued('semantic');
            __semanticCoordinator?.cancelIndexing();
        },

        /**
         * Settings → AI Intelligence embedding-model switch: persist the new
         * model, stop any in-flight run, release the worker, and force a full
         * re-index. The engine is a per-worker singleton — it loads once from
         * the first init's model id and cannot reload a different record
         * (web-llm has no per-record load-without-unload) — so the worker must
         * be recreated. The coordinator's model-aware Δ then re-embeds every
         * image because the stored records' modelId/dimension no longer match
         * the new target. The re-index runs through the normal progress-bar +
         * cancel path.
         */
        applySemanticEmbeddingModel: async (modelId: string) => {
            useSettingsStore.getState().setAiEmbeddingModel(modelId);
            // Cancel BEFORE dispose: dispose rejects pending embeds as a plain
            // error (would surface as semanticLastError), while cancelIndexing
            // rejects with the swallowed SEMANTIC_INDEX_CANCELLED path.
            get().cancelSemanticIndexing();
            __semanticCoordinator?.dispose();
            __semanticCoordinator = null;
            await get().semanticIndexImages({ force: true });
        },

        setSemanticIndexProgress: (progress) => set({ semanticIndexProgress: progress }),
        setSemanticModelsStatus: (status) => {
            __semanticModelsStatus = status;
            recomputeAiModelsLoaded();
        },
        setAutoTagModelsStatus: (status) => {
            __autoTagModelsStatus = status;
            recomputeAiModelsLoaded();
        },
        unloadAiModels: async () => {
            // Stop an in-flight auto-tag run first — the resident worker holds
            // its own engine, so terminating it frees that context too.
            const { autoTaggingWorker } = get();
            if (autoTaggingWorker) {
                autoTaggingWorker.terminate();
                set({ autoTaggingWorker: null, autoTagWorkerModelId: null, isAutoTagging: false, autoTaggingProgress: null });
                __autoTagModelsStatus = null;
                recomputeAiModelsLoaded();
            }
            // Resolve any in-flight run's promise (same as cancelAutoTagging):
            // a terminated worker never fires 'complete'/'error', so a
            // mid-run eject (footer button, master toggle off) would otherwise
            // hang the queue job awaiting startAutoTagging.
            __autoTagResolve?.();
            __autoTagResolve = null;
            __autoTagInFlight = null;
            // The long-lived semantic worker: the coordinator terminates it
            // (releasing the WebGPU device) and resets ready state — the next
            // semantic use reloads lazily and re-restores the persisted index.
            if (__semanticCoordinator) {
                try {
                    await __semanticCoordinator.unloadModels();
                } catch (error) {
                    console.warn('Failed to unload AI models:', error);
                }
            }
        },
        setDetectedGpuInfo: (info) => {
            // WebGPU adapter.info exposes vendor/device as opaque ids that
            // some drivers leave empty — a blank report is worse than none
            // (it would flip the readout to "not reported yet"), so ignore
            // it and keep the previous value. null still clears (reset).
            if (info && (!info.vendor || !info.device)) return;
            try {
                if (info) {
                    localStorage.setItem(DETECTED_GPU_STORAGE_KEY, JSON.stringify(info));
                } else {
                    localStorage.removeItem(DETECTED_GPU_STORAGE_KEY);
                }
            } catch (error) {
                console.warn('Failed to persist detected GPU info:', error);
            }
            set({ detectedGpuInfo: info });
        },
        setDetectedGpuDevices: (devices) => {
            // Skip the write when nothing changed — the startup re-fetch runs
            // on every launch, so an unchanged list would otherwise re-persist
            // (and re-render) pointlessly.
            const current = get().detectedGpuDevices;
            const unchanged =
                current.length === devices.length &&
                current.every((d, i) => JSON.stringify(d) === JSON.stringify(devices[i]));
            if (unchanged) return;
            try {
                localStorage.setItem(DETECTED_GPUS_STORAGE_KEY, JSON.stringify(devices));
            } catch (error) {
                console.warn('Failed to persist detected GPU devices:', error);
            }
            set({ detectedGpuDevices: devices });
        },

        /**
         * Internal helper — delegates to the engine for hybrid similarity
         * scoring between two prompts. Used by the incremental clustering path.
         */
    };
});

// Sync sort order from settings changes (e.g. rehydration or settings UI).
// The ephemeral sorts ('relevance' for semantic hits, 'stack-*' for the
// Stacks view) are never persisted, so settings.sortOrder still holds the
// durable value while one of them is selected — and this subscription fires
// on EVERY settings write, not just sortOrder changes. Without the guard,
// any unrelated write (the Footer's view-mode toggle or size slider, or
// setStackingEnabled from the Escape key / drill-down back button) would
// silently reset the sort underneath the user. The durable sort resumes via
// setActiveView's restore and clearSemanticSearch's instead.
useSettingsStore.subscribe((state) => {
    const currentSortOrder = useImageStore.getState().sortOrder;
    if (isEphemeralSort(currentSortOrder)) return;
    if (state.sortOrder && state.sortOrder !== currentSortOrder) {
        useImageStore.getState().setSortOrder(state.sortOrder);
    }
});

// Sync stacking enabled from settings changes (e.g. rehydration on app restart)
let prevStackingEnabled: boolean | undefined = undefined;
useSettingsStore.subscribe((state) => {
    if (typeof state.isStackingEnabled === 'boolean' && state.isStackingEnabled !== prevStackingEnabled) {
        prevStackingEnabled = state.isStackingEnabled;
        const imageState = useImageStore.getState();
        if (state.isStackingEnabled !== imageState.isStackingEnabled) {
            imageState.setStackingEnabled(state.isStackingEnabled);
        }
    }
});

// Sync semantic search from settings changes (e.g. rehydration on app
// restart). The effective gate is the user pref AND premium (license ∧
// module), and either side can flip independently — react to both so the
// feature clears when disabled AND kicks the post-indexing pipeline the
// moment it becomes usable. The kick is the PIPELINE, not the bare index:
// the pipeline may already have run without the premium phases (startup
// beats an async license check), and its phase order puts auto-tagging
// first, while its stamps skip whatever an earlier licensed session
// already processed.
let prevSemanticSearchEnabled: boolean | undefined = undefined;
let prevSemanticSearchUsable: boolean | undefined = undefined;
useSettingsStore.subscribe((state) => {
    if (typeof state.isSemanticSearchEnabled === 'boolean' && state.isSemanticSearchEnabled !== prevSemanticSearchEnabled) {
        prevSemanticSearchEnabled = state.isSemanticSearchEnabled;
        if (state.isSemanticSearchEnabled) {
            // Just toggled on — Δ-index now. Idempotent (textHash Δ) and
            // premium-gated inside, so a no-op without a license.
            useImageStore.getState().semanticIndexImages();
        } else {
            useImageStore.getState().clearSemanticSearch();
        }
    }
    const usable = isAiFeaturesEnabled();
    if (usable !== prevSemanticSearchUsable) {
        prevSemanticSearchUsable = usable;
        if (usable) {
            // License/module arrived — the AI phases just became possible, so
            // kick the post-indexing PIPELINE (the owner of the phase order),
            // not the bare semantic index. Auto-tagging had been gated off
            // until now, so those images have no autoTags/synonyms yet and a
            // direct semantic pass would embed them from their weaker
            // prompt+tags text, then re-embed them once the tag writer
            // cleared the stamp. No semantic-pref check: with semantic search
            // off the round still auto-tags and stops before any coordinator
            // is created. Gated on the master toggle so a license landing
            // while the user has AI switched off does no work — their flip
            // back on runs the same round. Already-processed images are
            // skipped by their enrichment/semantic stamps, so re-activating a
            // license over an existing library is cheap.
            if (isAiModelFeaturesEnabled()) {
                useImageStore.getState().processPostIndexingPipeline();
            }
        } else {
            // Premium lost (revoked license, missing module) — drop hits.
            useImageStore.getState().clearSemanticSearch();
        }
    }
});

// Master AI-features toggle — one switch can kill ALL model loading.
// Flip OFF: cancel in-flight runs (auto-tag, semantic index), terminate
// workers and unload resident models (freeing VRAM), and drop any
// on-screen semantic hits. Flip ON: run the post-indexing PIPELINE — the
// same entry point startup and the file watcher use — rather than the bare
// semantic index. The pipeline is the owner of the AI phase order:
// auto-tagging completes BEFORE the semantic pass, so the index text
// includes the fresh autoTags (weight 0.9) and synonym vocabulary (0.8)
// from the first embed instead of reading an enrichment-less text and
// being re-embedded once the tag writer clears the stamp. Every phase is
// idempotent (stamp/textHash Δ gates), so an already-processed library
// costs one cheap round; with the semantic pref off the pipeline's lexical
// branch stops after auto-tagging (runSemanticIndexNow's master-aware gate
// returns before any coordinator is created).
// The latch is pre-initialized to the current pref so the FIRST settings
// write is a no-op: with the pref already on at startup, firing the
// pipeline would run AI phases at rehydrate time. Only real flips may act.
let prevAiFeaturesMaster: boolean | undefined = useSettingsStore.getState().aiFeaturesEnabled;
useSettingsStore.subscribe((state) => {
    if (typeof state.aiFeaturesEnabled === 'boolean' && state.aiFeaturesEnabled !== prevAiFeaturesMaster) {
        prevAiFeaturesMaster = state.aiFeaturesEnabled;
        if (state.aiFeaturesEnabled) {
            useImageStore.getState().processPostIndexingPipeline();
        } else {
            useImageStore.getState().cancelAutoTagging();
            useImageStore.getState().cancelSemanticIndexing();
            useImageStore.getState().unloadAiModels();
            useImageStore.getState().clearSemanticSearch();
        }
    }
});

