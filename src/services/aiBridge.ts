/**
 * AI Bridge — optional dependency abstraction layer with premium gating.
 *
 * All AI features (LLM auto-tagging, prompt embeddings, smart stacking) flow
 * through this module. When the `@ai-images-browser/ai-intelligence` package
 * is available AND the user has a valid premium license, real WebLLM-powered
 * implementations are used. When absent, graceful fallbacks ensure the app
 * compiles and runs without AI features.
 *
 * Premium features (require license — everything inside ai-intelligence):
 *   - createLLMTagGenerator()    — LLM-based auto-tagging
 *   - createEmbeddingProvider()  — Semantic prompt embeddings
 *   - createSharedEngine()       — Shared WebLLM engine (chat + embeddings)
 *   - createSemanticSearchEngine() — Natural-language search over prompts/tags
 *   - createSemanticTextBuilder() — Searchable-text build + FNV-1a hash (Δ re-indexing)
 *   - createStackingEngine()     — AI-powered image grouping
 *   - createTagGenerator()       — Rule-based extraction from ai-intelligence
 *
 * Since 2026-08-12 there is NO free fallback: without a license the module's
 * TagGenerator is not returned (decision — no-module/no-license builds get
 * no auto-tagging at all; the open-source BuiltInTagGenerator was removed).
 *
 * Usage:
 *   const llm = await createLLMTagGenerator(modelId, onProgress);
 *   if (!llm) { ... handle unavailable case ... }
 */

import type { AiDevicePreference, DetectedGpuInfo } from './gpuPreference';

// Re-exported so workers and stores consume the types through the bridge.
export type { AiDevicePreference, DetectedGpuInfo };

// ── Local type declarations (mirrored from ai-intelligence) ──────────

/** Progress callback used during model loading. */
export interface LoadProgressReport {
  progress: number; // 0–1
  text: string;
}

/** Interface for rule-based tag extraction (no ML dependency). */
export interface ITagGenerator {
  generateTagsFromPrompt(prompt: string): Promise<string[]>;
}

/** Interface for LLM-powered tag extraction (WebLLM/WebGPU). */
export interface ILLMTagGenerator {
  initialize(): Promise<void>;
  dispose(): void;
  readonly lastRawResponse: string | null;
  /**
   * The merged hidden search-vocabulary list of the most recent call —
   * synonyms followed by the main-subject categories (zebra → "animal"),
   * search-only, hidden from the chip UI. `null` until the first call runs;
   * `[]` after a call that produced none.
   */
  readonly lastSynonyms: string[] | null;
  /**
   * ONE structured completion per image: returns the CONCEPT list (the UI
   * chips, ≤ MAX_TAGS_PER_IMAGE) and caches the SYNONYM + CATEGORY list
   * (≤ MAX_SYNONYMS_PER_IMAGE + ≤ MAX_CATEGORIES_PER_IMAGE) on
   * `lastSynonyms` for the caller to persist as hidden search vocabulary —
   * the single per-image call the auto-tag worker makes. On inference
   * failure returns [].
   */
  generateFlatTags(prompt: string, systemPrompt?: string): Promise<string[]>;
}

/** Options for a single vision chat generation. */
export interface IVisionGenerateOptions {
  maxTokens?: number;
  temperature?: number;
  systemPrompt?: string;
}

/** Interface for vision chat (image → text and text → text via WebLLM). */
export interface IVisionChatGenerator {
  initialize(): Promise<void>;
  dispose(): void;
  readonly lastRawResponse: string;
  /** Image → text: one completion with the image and prompt content parts. */
  generateWithImage(
    imageDataUrl: string,
    prompt: string,
    options?: IVisionGenerateOptions,
  ): Promise<string>;
  /** Text → text: one plain chat completion on the same engine. */
  generateText(prompt: string, options?: IVisionGenerateOptions): Promise<string>;
}

/** Interface for text embedding generation (WebLLM/WebGPU). */
export interface IEmbeddingProvider {
  readonly dimension: number;
  readonly modelId: string;
  initialize(): Promise<void>;
  embed(texts: string[]): Promise<Float32Array[]>;
  dispose(): void;
}

/**
 * Shared ML engine — one WebLLM engine holding two model records
 * (Hermes-3 chat + Arctic embed) under a single WebGPU context.
 * Mirrored from ai-intelligence's SharedMLEngine; the module's own types
 * never flow into the app (see the ambient stub in vite-env.d.ts).
 */
export interface ISharedMLEngine {
  /** Chat view used by the LLM tag generator (auto-tagging). */
  getChatEngine(): ISharedChatEngine;
  /** Embedding view used by the embedding provider (semantic search). */
  getEmbeddingEngine(): ISharedEmbeddingEngine;
  /** Unload all models and release the WebGPU context. */
  unload(): Promise<void>;
}

/** Structural view of the shared engine's chat surface. */
export interface ISharedChatEngine {
  chat: {
    completions: {
      create(params: {
        messages: Array<{ role: string; content: string }>;
        max_tokens?: number;
        temperature?: number;
        /** Required when the engine holds multiple loaded records. */
        model?: string;
      }): Promise<unknown>;
    };
  };
  unload(): Promise<void>;
}

/** Structural view of the shared engine's embedding surface. */
export interface ISharedEmbeddingEngine {
  embeddings: {
    create(params: { input: string | string[]; model?: string }): Promise<unknown>;
  };
  unload(): Promise<void>;
}

/** Progress report while the shared engine loads its records. */
export interface SharedEngineProgressReport extends LoadProgressReport {
  /** The model record currently loading (best-effort). */
  modelId: string;
}

// ── Semantic search (mirrored from ai-intelligence) ───────────────────

/** Cosine threshold below which semantic hits are dropped. */
export const SEMANTIC_SEARCH_THRESHOLD = 0.55;

/** Maximum semantic hits returned by default. */
export const SEMANTIC_SEARCH_TOP_N = 200;

/** One entry to embed and index (textHash invalidates on content change). */
export interface ISemanticIndexEntry {
  imageId: string;
  text: string;
  textHash: string;
}

/** A persisted vector record — restored at startup without re-embedding. */
export interface ISemanticVectorRecord {
  imageId: string;
  vector: Float32Array;
  textHash: string;
  modelId: string;
  dimension: number;
  updatedAt: number;
}

/** A ranked hit from a semantic query. */
export interface ISemanticSearchHit {
  imageId: string;
  score: number;
}

/**
 * Which AI model records are resident in GPU memory (footer chips + eject).
 * Mirrored from the module's ModelsStatus
 * (ai-intelligence/src/worker/aiWorker.ts) — the module's own types never
 * flow into the app.
 */
export interface AiModelsStatus {
  chatLoaded: boolean;
  embedLoaded: boolean;
  chatModelId: string | null;
  embedModelId: string | null;
  /** Each record's DECLARED VRAM requirement in MB (vram_required_MB) — the footer's per-model "~X GB". */
  chatVramMb: number | null;
  embedVramMb: number | null;
}

/** Interface for semantic search (WebLLM embeddings + in-memory index). */
export interface ISemanticSearchEngine {
  initialize(): Promise<void>;
  addEntries(entries: ISemanticIndexEntry[]): Promise<void>;
  restore(records: ISemanticVectorRecord[]): number;
  remove(imageIds: string[]): void;
  getTextHash(imageId: string): string | undefined;
  query(
    text: string,
    options?: { limit?: number; threshold?: number },
  ): Promise<ISemanticSearchHit[]>;
  getStatus(): {
    initialized: boolean;
    indexedCount: number;
    modelId: string;
    dimension: number;
  };
  dispose(): void;
}

// ── Mirrored constants (always available, even without ai-intelligence) ──

/**
 * Model used for LLM-based tag extraction.
 *
 * Mirrors ai-intelligence's TAG_MODEL_OPTIONS[0] (the catalog default,
 * switched from Hermes 3 3B to Qwen3 1.7B on 2026-10-02) — keep the two in
 * step, the module resolves '' to its own options[0].
 */
export const TAG_GENERATION_MODEL_ID = 'Qwen3-1.7B-q4f16_1-MLC';

/** Model used for prompt embedding generation. */
export const EMBEDDING_MODEL_ID = 'snowflake-arctic-embed-m-q0f32-MLC-b4';

/**
 * The first-party Gemma 4 E2B vision build (mirrors ai-intelligence's
 * GEMMA4_VISION_MODEL_ID). Its custom web-llm record carries
 * `model_manifest: "mlc-model-manifest.json"`, so the engine loads it through
 * the artifact pipeline with an image adapter (768x768 → 256 soft tokens).
 */
export const GEMMA4_VISION_MODEL_ID = 'gemma-4-E2B-it-vision-q4f16_1-MLC';

/**
 * The LEXICAL prompt-grouping bar — and ONLY the lexical one.
 *
 * Two exact-prompt groups join one stack when the lexical hybrid
 * (0.6·jaccard + 0.4·Levenshtein) OR the vector cosine clears its bar. The
 * merge is an OR, so vector can only ADD members to a stack — never remove a
 * lexical match. That invariant is enforced by the candidate-set rule in
 * computeVectorSimilarityGroups (see useImageStore.ts).
 *
 * ⚠️ It is NOT the vector bar, and the two must not be re-synced. Until v5
 * (2026-09) this constant was passed explicitly into clusterPromptGroups on the
 * reasoning that OR-ed signals should share a bar. That was wrong on the
 * metric: 0.80 is calibrated for the lexical hybrid, while the vector signal is
 * a cosine — a different metric on a different scale — and since v5 it is a
 * cosine of MEAN-CENTERED vectors, whose numbers are not comparable to a raw
 * cosine at all. The vector bar lives in the module
 * (PROMPT_GROUPING_VECTOR_THRESHOLD, ai-intelligence/src/core/types.ts) and is
 * resolved there per model; the app passes no threshold into clustering.
 *
 * The lexical prefilter in hybridSimilarity is derived from THIS value as
 * (threshold − 0.4) / 0.6 — change one and the other must follow, or matches
 * silently vanish.
 *
 * v4 (2026-09): 0.85 → 0.80.
 */
export const SIMILARITY_MATCH_THRESHOLD = 0.8;

/**
 * Enrichment version for the auto-tag pass — must match ai-intelligence's
 * SEARCH_ENRICHMENT_VERSION (ai-intelligence/src/modules/llm-tag-generator.ts,
 * the source of truth). Images with NO annotation.searchTagVersion stamp are
 * tagged by the next auto-tag run; any stamp counts as done.
 *
 * POLICY — prompt edits NEVER re-enrich. Changing TAGS_PROMPT must NOT bump
 * this constant: already-enriched images keep their tags and cached prompt
 * results; only prompts never seen before run the new prompt. The gate
 * (needsSearchEnrichment) checks for a stamp's PRESENCE, not its value, so an
 * accidental bump cannot re-enrich an existing library either; the value is
 * still written and namespaces the prompt cache. Bump only to label a changed
 * persisted tag contract (response shape, MAX_* caps, validation).
 *
 * v2: tags + search synonyms merged into ONE bounded flat list.
 * v3: structured split — one completion returns
 *     {"concepts":[…≤15], "synonyms":[…≤6]}. The flat merge silently starved
 *     synonyms: the shared 15-item budget plus the validator's source-overlap
 *     rule dropped most multi-word synonyms (the prompt's own example "one
 *     girl" fails the rule because "1girl" is a single token). v3 reinstates
 *     the hidden search-vocabulary list, persisted into the legacy
 *     annotation.synonymTags field (concept overlap rule only — no
 *     source-overlap rule).
 * v4: the hidden vocabulary gains CATEGORY hypernyms of the main subjects
 *     (zebra → animal, tulip → flower) — a third "categories" array in the
 *     same completion (≤ MAX_CATEGORIES_PER_IMAGE), merged after synonyms
 *     into the persisted synonymTags field.
 * v5: the prompt is tightened — up to 10 concepts (was 15) and up to 10
 *     synonyms (was 6), explicit "(tag:1.2)" weight/parenthesis stripping,
 *     and duplicate-synonym removal. The MAX_* caps follow the prompt.
 * v5 (same version): the few-shot Examples block was removed — the model
 *     was reusing the examples' wording instead of describing the actual
 *     content. Deliberately NOT bumped: already-enriched images keep their
 *     tags and cached prompts keep their results.
 */
export const SEARCH_ENRICHMENT_VERSION = 5;

/**
 * Mirrored from the module (llm-tag-generator.ts — the source of truth): the
 * structured auto-tag system prompt. The module's own export wins at runtime
 * for the worker, but the tester passes THIS copy as its explicit override —
 * so it must stay byte-identical to the module's TAGS_PROMPT, or the tester
 * would judge a different prompt than the worker runs. The prompt carries no
 * worked examples — the former few-shot block biased outputs toward its own
 * wording.
 *
 * Editing this text must NOT bump SEARCH_ENRICHMENT_VERSION (see its POLICY
 * note): existing tags and cached prompt results are kept; only prompts never
 * seen before run the new prompt.
 */
export const TAGS_PROMPT = `You are an expert image tagging and analyzing system. From an image generation prompt you extract, summarize the core visual concept tags, list search-friendly synonyms and categories for those concepts.

Return ONLY a valid JSON object with three arrays of lowercase strings, concepts, synonyms AND categories. It must be in format: {"concepts": [...], "synonyms": [...], "categories": [...]}. No markdown, no explanations, no other text.

Concepts rules:
- Extract only meaningful visual concepts — subjects, clothing, objects, settings, and styles. Keep tags simple and concise (no more than 2 words); remove adjectives from subjects.
- For weighted tags like (cyberpunk city:1.2), extract just the descriptive text: "cyberpunk city". concepts must not be enclosed in (). it must also remove the weight numbers.
- If the provided text is explicitly adult oriented and may not be safe for viewing at work, add "nsfw" to concepts.
- Ignore quality keywords (masterpiece, 8k, award winning, etc.), technical tokens (<lora:...>, etc.), and gibberish and noise: random character strings (e.g. "xjqkz"), repeated letters (e.g. "aaaa"), symbol and emoji runs, URL fragments, camera/software metadata tokens, and any other text that does not describe a visual concept.
- No more than 10 concepts. Prefer quality over quantity: 5-10 strong concepts beat 15 weak ones.

Synonyms rules:
- For 3-6 of the main concepts in the prompt, list alternate synonyms and search phrasings a searcher might type: formal or scientific names, foreign words, colloquial terms, or plain-English rephrasings.
- Synonym words must NOT simply repeat words from the input prompt — they are alternate vocabulary (e.g. for "red fox": "vulpes", "foxy", "crimson fox"; for "1girl": "one girl", "single female").
- No synonym may duplicate a concept already listed. 1-3 words each. remove any duplicates.
- No more than 10 synonyms. Prefer quality over quantity: 5 strong synonyms beat 10 weak ones.

Categories rules:
- For the main subjects — the primary content of the image: people, animals, plants, objects, and settings — list the category class(es) a searcher would type, most specific useful class first: a dragonfly is an "insect" and an "animal", a zebra is a "mammal" and an "animal", a tulip is a "flower" and a "plant". Never settle for a class too broad to pick the image out of a search — a macro photo of a dragonfly tagged only "animal" would be lost among all animal images.
- Add the broader class only when a search for it would plausibly want this image; skip background props and minor elements (a fox in a forest gets no category for the trees).
- For people the useful class is "person" — re-describing the subject is a synonym, not a category.
- Plain common words, 1-2 words each. No more than 4 categories. No category may duplicate a concept or a synonym.`;

/** Hard cap on the auto-tag CONCEPT list — the chips shown in the UI (mirrors the module's MAX_TAGS_PER_IMAGE). */
export const MAX_TAGS_PER_IMAGE = 10;

/** Hard cap on the auto-tag SYNONYM list — hidden search-only vocabulary, NOT bounded by the concept cap (mirrors the module's MAX_SYNONYMS_PER_IMAGE). */
export const MAX_SYNONYMS_PER_IMAGE = 10;

/** Hard cap on the auto-tag CATEGORY list — main-subject class terms, specific-first per the prompt (zebra → "mammal" and "animal"), search-only, merged after synonyms into the hidden vocabulary (mirrors the module's MAX_CATEGORIES_PER_IMAGE). */
export const MAX_CATEGORIES_PER_IMAGE = 4;

// ── Dynamic module loader ───────────────────────────────────────────

let loadError: string | null = null;
// The load PROMISE is cached, not a started-flag + namespace pair: when two
// callers fire concurrently (e.g. the Settings modal's options fetch and a
// boot-time factory), the flag pattern lets the second caller observe the
// namespace before the import settles and treat the module as missing.
let aiModuleLoadPromise: Promise<Record<string, unknown> | null> | null = null;

// ── License gate ─────────────────────────────────────────────────────

/**
 * Lazy-imported check to avoid a circular dependency between aiBridge and
 * useSettingsStore. The check is deferred until first use so the store
 * singleton is guaranteed to exist.
 */
async function checkPremiumLicense(): Promise<boolean> {
  try {
    const { isPremiumUnlocked } = await import('../services/aiFeatureAccess');
    return isPremiumUnlocked();
  } catch {
    // Dynamic import failed — likely running in a context where the settings
    // store cannot be initialized (e.g. a Web Worker without `window`).
    // Premium features are unavailable; callers fall back to free alternatives.
    return false;
  }
}
/**
 * Master AI-features switch: when the user turned the toggle off, NO model
 * may load — checked UNCONDITIONALLY (unlike the license gate, which
 * trusted callers may skip via `skipPremiumCheck`), because this is the
 * "models must never take VRAM" safety switch.
 */
async function checkMasterEnabled(): Promise<boolean> {
  try {
    const { isAiMasterEnabled } = await import('../services/aiFeatureAccess');
    return isAiMasterEnabled();
  } catch {
    // Dynamic import failed (e.g. worker context without a settings store) —
    // fail closed: no AI features rather than accidentally loading models.
    return false;
  }
}
function loadAiModule(): Promise<Record<string, unknown> | null> {
  if (!aiModuleLoadPromise) {
    aiModuleLoadPromise = (async () => {
      // Compile-time guard: when ai-intelligence wasn't present at build
      // time, Vite dead-code-eliminates the import() below, so the module is
      // never resolved. This is what makes the dependency truly optional.
      if (!import.meta.env.VITE_AI_FEATURES_AVAILABLE) {
        loadError = 'AI features not available (ai-intelligence package not present at build time)';
        console.warn('[aiBridge] AI intelligence module not available at build time');
        return null;
      }

      try {
        return await import('@ai-images-browser/ai-intelligence');
      } catch (err) {
        loadError = err instanceof Error ? err.message : String(err);
        console.warn('[aiBridge] AI intelligence module unavailable:', loadError);
        return null;
      }
    })();
  }
  return aiModuleLoadPromise;
}

// ── Factory functions ────────────────────────────────────────────────

/**
 * Create an LLM-powered tag generator.
 * Returns `null` if the ai-intelligence module is unavailable or WebGPU
 * isn't supported.
 *
 * Pass `sharedEngine` (from createSharedEngine()) to reuse the shared
 * WebGPU context instead of loading the chat model standalone.
 */
export async function createLLMTagGenerator(
  modelId: string = TAG_GENERATION_MODEL_ID,
  onProgress?: (report: LoadProgressReport) => void,
  opts?: {
    skipPremiumCheck?: boolean;
    /** DevAutoTaggingTester only — bypasses the master toggle; the premium
     *  check below still applies. The dev-tools window is itself premium-
     *  gated at entry (Ctrl+Y), and the master toggle governs the MAIN APP,
     *  not the testers, whose loads are explicit button clicks. No app flow
     *  may pass this. */
    skipMasterCheck?: boolean;
    sharedEngine?: ISharedMLEngine;
    devicePreference?: AiDevicePreference;
  },
): Promise<ILLMTagGenerator | null> {
  // Master switch: unconditional (except the dev-tester exception above) —
  // the user turned model-loading AI off, so nothing may load, even for
  // callers that skip the license check below.
  if (!opts?.skipMasterCheck && !(await checkMasterEnabled())) return null;

  // Premium gate: LLM-based tag generation requires a valid license.
  // Trusted callers (e.g. the auto-tagging worker) may skip this check when
  // the main thread has already verified premium status — the worker's own
  // Zustand store is a separate instance and cannot see the user's license.
  if (!opts?.skipPremiumCheck && !(await checkPremiumLicense())) return null;

  const mod = await loadAiModule();
  if (!mod) return null;

  // Steer the WebGPU adapter before the engine requests one — the patch
  // implementation lives in the module (gpu/gpuPreference.ts).
  (mod as any).applyGpuPreference?.(opts?.devicePreference ?? 'auto');

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const LLMTagGenerator = (mod as any).LLMTagGenerator;
    if (!LLMTagGenerator) return null;
    // Only pass the engine when one exists — the standalone call shape
    // stays identical so the module owns its own engine (and lifecycle).
    const chatEngine = opts?.sharedEngine?.getChatEngine();
    return (
      (chatEngine
        ? new LLMTagGenerator(modelId, onProgress, chatEngine)
        : new LLMTagGenerator(modelId, onProgress)) as ILLMTagGenerator
    );
  } catch (err) {
    console.warn('[aiBridge] Failed to create LLMTagGenerator:', err);
    return null;
  }
}

/**
 * Create the vision chat generator (Gemma 4 E2B vision via WebLLM).
 * Returns `null` if the ai-intelligence module is unavailable or the user
 * lacks a premium license.
 *
 * The dev tester passes skipMasterCheck: true for the same reason as
 * createLLMTagGenerator — the dev-tools window is premium-gated at entry and
 * loads only on an explicit button click; the master toggle governs the main
 * app, not the testers.
 */
export async function createVisionChatGenerator(
  modelId: string = GEMMA4_VISION_MODEL_ID,
  onProgress?: (report: LoadProgressReport) => void,
  opts?: {
    skipPremiumCheck?: boolean;
    /** DevVisionTester only — see createLLMTagGenerator's skipMasterCheck doc. */
    skipMasterCheck?: boolean;
    devicePreference?: AiDevicePreference;
  },
): Promise<IVisionChatGenerator | null> {
  // Master switch: unconditional (except the dev-tester exception above).
  if (!opts?.skipMasterCheck && !(await checkMasterEnabled())) return null;

  // Premium gate: vision chat requires a valid license.
  if (!opts?.skipPremiumCheck && !(await checkPremiumLicense())) return null;

  const mod = await loadAiModule();
  if (!mod) return null;

  // Steer the WebGPU adapter before the engine requests one — the patch
  // implementation lives in the module (gpu/gpuPreference.ts).
  (mod as any).applyGpuPreference?.(opts?.devicePreference ?? 'auto');

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const LLMVisionGenerator = (mod as any).LLMVisionGenerator;
    if (!LLMVisionGenerator) return null;
    return new LLMVisionGenerator(modelId, onProgress) as IVisionChatGenerator;
  } catch (err) {
    console.warn('[aiBridge] Failed to create LLMVisionGenerator:', err);
    return null;
  }
}

/**
 * Create the module's rule-based tag generator.
 * Returns `null` unless the ai-intelligence module is available AND the user
 * has a valid premium license — decision (2026-08-12): the free fallback was
 * dropped, so no-module/no-license builds get NO auto-tagging at all (the
 * open-source BuiltInTagGenerator was removed).
 *
 * Trusted callers (e.g. the app's auto-tagging worker consumer) may skip the
 * license check when the main thread has already verified premium status.
 */
export async function createTagGenerator(
  opts?: { skipPremiumCheck?: boolean },
): Promise<ITagGenerator | null> {
  // Master switch: unconditional — no auto-tagging capability when the user
  // turned model-loading AI off.
  if (!(await checkMasterEnabled())) return null;

  if (opts?.skipPremiumCheck || await checkPremiumLicense()) {
    const mod = await loadAiModule();

    if (mod) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const TagGenerator = (mod as any).TagGenerator;
        if (TagGenerator) return new TagGenerator() as ITagGenerator;
      } catch (err) {
        console.warn('[aiBridge] Failed to create TagGenerator:', err);
      }
    }
  }

  return null;
}

/**
 * Create a WebLLM embedding provider.
 * Returns `null` if the ai-intelligence module is unavailable.
 *
 * Pass `sharedEngine` (from createSharedEngine()) to reuse the shared
 * WebGPU context instead of loading the embed model standalone.
 */
export async function createEmbeddingProvider(
  modelId: string = EMBEDDING_MODEL_ID,
  dimension: number = 768,
  onProgress?: (report: LoadProgressReport) => void,
  opts?: { sharedEngine?: ISharedMLEngine; skipPremiumCheck?: boolean; devicePreference?: AiDevicePreference },
): Promise<IEmbeddingProvider | null> {
  // Master switch: unconditional — no embedding model may load when the
  // user turned model-loading AI off.
  if (!(await checkMasterEnabled())) return null;

  // Premium gate: embedding generation requires a valid license.
  // Trusted callers (e.g. the AI worker) may skip this check when the
  // main thread has already verified premium status.
  if (!opts?.skipPremiumCheck && !(await checkPremiumLicense())) return null;

  const mod = await loadAiModule();
  if (!mod) return null;

  // Steer the WebGPU adapter before the engine requests one — the patch
  // implementation lives in the module (gpu/gpuPreference.ts).
  (mod as any).applyGpuPreference?.(opts?.devicePreference ?? 'auto');

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const WebLLMEmbeddingProvider = (mod as any).WebLLMEmbeddingProvider;
    if (!WebLLMEmbeddingProvider) return null;
    // Only pass the engine when one exists — the standalone call shape
    // stays identical so the provider owns its own engine (and lifecycle).
    const embeddingEngine = opts?.sharedEngine?.getEmbeddingEngine();
    return (
      (embeddingEngine
        ? new WebLLMEmbeddingProvider(modelId, dimension, onProgress, embeddingEngine)
        : new WebLLMEmbeddingProvider(modelId, dimension, onProgress)) as IEmbeddingProvider
    );
  } catch (err) {
    console.warn('[aiBridge] Failed to create EmbeddingProvider:', err);
    return null;
  }
}

/**
 * Create the shared WebLLM engine — one engine holding two model records
 * (Hermes-3 chat + Arctic embed) under a single WebGPU context. This is
 * the "one engine, two records" foundation for auto-tagging and semantic
 * search: pass the result to createLLMTagGenerator() / createEmbeddingProvider()
 * so both features reuse one context instead of each loading their own
 * model (~2.8 GB VRAM combined).
 *
 * Returns `null` if the ai-intelligence module is unavailable or the user
 * lacks a premium license. The engine is created lazily — nothing loads
 * until this factory is called, and both records load in one call.
 */
export async function createSharedEngine(opts?: {
  onProgress?: (report: SharedEngineProgressReport) => void;
  skipPremiumCheck?: boolean;
  devicePreference?: AiDevicePreference;
  /** Receives the detected adapter (vendor/device) when the engine requests one. */
  onAdapterInfo?: (info: DetectedGpuInfo) => void;
}): Promise<ISharedMLEngine | null> {
  // Master switch: unconditional — the shared engine loads BOTH model
  // records (chat + embed), so it must never be created when the user
  // turned model-loading AI off.
  if (!(await checkMasterEnabled())) return null;

  // Premium gate: the shared engine serves premium features (semantic
  // search + LLM auto-tagging). Trusted callers may skip this check when
  // the main thread has already verified premium status.
  if (!opts?.skipPremiumCheck && !(await checkPremiumLicense())) return null;

  const mod = await loadAiModule();
  if (!mod) return null;

  // Steer the WebGPU adapter before the engine requests one — the patch
  // implementation lives in the module (gpu/gpuPreference.ts).
  (mod as any).applyGpuPreference?.(opts?.devicePreference ?? 'auto', opts?.onAdapterInfo);

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const SharedMLEngine = (mod as any).SharedMLEngine;
    if (!SharedMLEngine) return null;
    return (await SharedMLEngine.create({ onProgress: opts?.onProgress })) as ISharedMLEngine;
  } catch (err) {
    console.warn('[aiBridge] Failed to create SharedMLEngine:', err);
    return null;
  }
}

/**
 * Create the semantic search engine — the module's SemanticSearchEngine
 * backed by the Arctic embed provider. Pass `sharedEngine` (from
 * createSharedEngine()) to reuse the shared WebGPU context; without one the
 * provider loads the embed model standalone (devtools/tests unchanged).
 *
 * Returns `null` if the ai-intelligence module is unavailable or the user
 * lacks a premium license. The caller is responsible for `initialize()` —
 * on the standalone path that loads the embed model; with a shared engine
 * it is a no-op (both records load when the engine is created).
 */
export async function createSemanticSearchEngine(opts?: {
  sharedEngine?: ISharedMLEngine;
  onProgress?: (report: LoadProgressReport) => void;
  skipPremiumCheck?: boolean;
  devicePreference?: AiDevicePreference;
}): Promise<ISemanticSearchEngine | null> {
  // Master switch: unconditional — no embedding model may load when the
  // user turned model-loading AI off.
  if (!(await checkMasterEnabled())) return null;

  // Premium gate: semantic search requires a valid license.
  if (!opts?.skipPremiumCheck && !(await checkPremiumLicense())) return null;

  const mod = await loadAiModule();
  if (!mod) return null;

  // Steer the WebGPU adapter before the engine requests one — the patch
  // implementation lives in the module (gpu/gpuPreference.ts).
  (mod as any).applyGpuPreference?.(opts?.devicePreference ?? 'auto');

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const WebLLMEmbeddingProvider = (mod as any).WebLLMEmbeddingProvider;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const SemanticSearchEngine = (mod as any).SemanticSearchEngine;
    if (!WebLLMEmbeddingProvider || !SemanticSearchEngine) return null;

    // Both constructions flow through the bridge so no file outside
    // aiBridge.ts ever imports the module directly.
    const embeddingEngine = opts?.sharedEngine?.getEmbeddingEngine();
    const provider = embeddingEngine
      ? new WebLLMEmbeddingProvider(EMBEDDING_MODEL_ID, 768, opts?.onProgress, embeddingEngine)
      : new WebLLMEmbeddingProvider(EMBEDDING_MODEL_ID, 768, opts?.onProgress);
    return new SemanticSearchEngine(provider) as ISemanticSearchEngine;
  } catch (err) {
    console.warn('[aiBridge] Failed to create SemanticSearchEngine:', err);
    return null;
  }
}

/**
 * Pure text-building + hashing for semantic indexing. Both functions are
 * closed-source module code, so they flow through the bridge like every
 * other module capability — the coordinator never imports the module.
 *
 * `buildSearchableText` produces the per-image text that gets embedded
 * (prompt ×10, tags ×8, models ×5 repetitions, capped 1600 chars);
 * `buildTextHash` is the FNV-1a hash of that text, which drives
 * incremental re-indexing (Δ by textHash: a stored vector is only stale
 * when its hash no longer matches).
 */
export interface ISemanticTextBuilder {
  buildSearchableText(input: ISearchableTextInput): string;
  buildTextHash(text: string): string;
}

/** The per-image searchable content — same shape as the module's input. */
export interface ISearchableTextInput {
  prompt?: string;
  tags?: string[];
  models?: string[];
}

/**
 * Create the semantic text builder (premium-gated like every module
 * capability). Returns `null` when the ai-intelligence module is absent or
 * the user lacks a valid license — the coordinator then reports the
 * feature as unavailable.
 */
export async function createSemanticTextBuilder(opts?: {
  skipPremiumCheck?: boolean;
}): Promise<ISemanticTextBuilder | null> {
  // Master switch: unconditional — the text builder only serves semantic
  // search, a model-loading feature.
  if (!(await checkMasterEnabled())) return null;

  // Premium gate: the module's text builder is closed-source code and only
  // serves semantic search, a premium feature. Trusted callers (worker)
  // may skip the check when the main thread already verified premium.
  if (!opts?.skipPremiumCheck && !(await checkPremiumLicense())) return null;

  const mod = await loadAiModule();
  if (!mod) return null;

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const buildSearchableText = (mod as any).buildSearchableText;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const buildTextHash = (mod as any).buildTextHash;
    if (typeof buildSearchableText !== 'function' || typeof buildTextHash !== 'function') {
      return null;
    }
    return { buildSearchableText, buildTextHash } as ISemanticTextBuilder;
  } catch (err) {
    console.warn('[aiBridge] Failed to create semantic text builder:', err);
    return null;
  }
}

// ── Stacking Engine ──────────────────────────────────────────────────

export type StackingProgressCallback = (current: number, total: number, message: string) => void;

export interface ISimilarityGroupInput {
  groups: Array<{ groupId: string; prompt: string }>;
  threshold?: number;
  onProgress?: StackingProgressCallback;
}

export interface ISimilarityGroupResult {
  groupIdToSimId: Map<string, string>;
}

export interface IStackingEngine {
  generatePromptHash(prompt: string): string;
  normalizePrompt(prompt: string): string;
  /**
   * Lexical hybrid score (0.6·jaccard + 0.4·Levenshtein) over normalized
   * prompts. `threshold` tunes only the internal jaccard prefilter — pass the
   * value you will compare the score against (SIMILARITY_MATCH_THRESHOLD), or
   * the prefilter can skip a pair that would have cleared your bar.
   */
  computePromptSimilarity(promptA: string, promptB: string, threshold?: number): number;
  computeSimilarityGroupIds(input: ISimilarityGroupInput): Promise<ISimilarityGroupResult>;
}

/**
 * Create a stacking engine for prompt-based image grouping.
 * Returns `null` if the ai-intelligence module is unavailable.
 */
export async function createStackingEngine(): Promise<IStackingEngine | null> {
  // Premium gate: AI stacking engine requires a valid license
  if (!(await checkPremiumLicense())) return null;

  const mod = await loadAiModule();
  if (!mod) return null;

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const StackingEngine = (mod as any).StackingEngine;
    if (!StackingEngine) return null;
    return new StackingEngine() as IStackingEngine;
  } catch (err) {
    console.warn('[aiBridge] Failed to create StackingEngine:', err);
    return null;
  }
}

// ── Diagnostics ──────────────────────────────────────────────────────

/** Check whether the ai-intelligence module is available at runtime. */
export async function isAiAvailable(): Promise<boolean> {
  return (await loadAiModule()) !== null;
}

/** Get the error message from the last load attempt, or null if successful. */
export async function getAiLoadError(): Promise<string | null> {
  await loadAiModule();
  return loadError;
}

// ── Built-in rule-based tag generator ────────────────────────────────
// Removed 2026-08-12 by decision: the free rule-based auto-tagging fallback
// was dropped — no-module/no-license builds get no auto-tagging at all.
// The module's TagGenerator (ai-intelligence/src/modules/tag-generator.ts)
// is the only rule-based extractor, reachable only with a premium license.
