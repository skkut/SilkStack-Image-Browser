import { useSyncExternalStore } from 'react';
import { createVisionChatGenerator, type IVisionChatGenerator } from './aiBridge';

/**
 * Album LoRA captioning engine service.
 *
 * Owns the renderer-side vision model used by the Albums → LoRA captions
 * modal (the selected Auto-Tag model, which must declare the `vision`
 * capability). The engine loads lazily on the first caption request and stays
 * resident for the window session so a batch does not pay the model load per
 * photo; `releaseAlbumCaptionModel()` frees it (VRAM) on demand or when the
 * selected model / AI gates change.
 *
 * State is exposed as a small external store (useSyncExternalStore) so the
 * modal can show live load progress and readiness without coupling the
 * module UI to app internals.
 */

export interface AlbumCaptionModelState {
  modelId: string | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** 0..1 while loading. */
  progress: number;
  text: string;
  error: string | null;
}

/** Prompt used for every generated LoRA caption. Editable afterwards per row. */
export const ALBUM_CAPTION_PROMPT =
  'Write one concise caption for this image for use in LoRA training. ' +
  'Describe the main subject, its appearance and clothing, the action or pose, ' +
  'the setting, and the visual style as a short comma-separated phrase. ' +
  'Do not write a full sentence, do not speculate, and do not mention that this is an image.';

const CAPTION_MAX_TOKENS = 96;
const CAPTION_TEMPERATURE = 0.2;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

let generator: IVisionChatGenerator | null = null;
let activeModelId: string | null = null;
let loadingPromise: Promise<IVisionChatGenerator> | null = null;
let loadingModelId: string | null = null;
/** Bumped by releaseAlbumCaptionModel() so in-flight loads are discarded. */
let loadEpoch = 0;
/** Serializes generation calls (web-llm chat pipelines are single-conversation). */
let generationQueue: Promise<unknown> = Promise.resolve();

let state: AlbumCaptionModelState = {
  modelId: null,
  status: 'idle',
  progress: 0,
  text: '',
  error: null,
};
const listeners = new Set<() => void>();

function setState(next: AlbumCaptionModelState): void {
  state = next;
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch (error) {
      console.warn('[AlbumCaption] State listener failed:', error);
    }
  }
}

export function getAlbumCaptionModelState(): AlbumCaptionModelState {
  return state;
}

export function subscribeAlbumCaptionModel(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAlbumCaptionModelState(): AlbumCaptionModelState {
  return useSyncExternalStore(
    subscribeAlbumCaptionModel,
    getAlbumCaptionModelState,
    getAlbumCaptionModelState,
  );
}

/** Dispose the resident caption model and discard any in-flight load. */
export function releaseAlbumCaptionModel(): void {
  loadEpoch += 1;
  const previous = generator;
  generator = null;
  activeModelId = null;
  loadingPromise = null;
  loadingModelId = null;
  if (previous) {
    try {
      previous.dispose();
    } catch {
      /* ignore */
    }
  }
  if (state.status !== 'idle' || state.modelId !== null) {
    setState({ modelId: null, status: 'idle', progress: 0, text: '', error: null });
  }
}

/**
 * Make sure the selected vision model is loaded (lazy first call; a ready
 * engine for the same model resolves immediately). Concurrent calls for the
 * same model share one load. A failed load disposes the broken generator so a
 * retry starts clean.
 */
export async function ensureAlbumCaptionModel(
  modelId: string,
  onProgress?: (progress: number, text: string) => void,
): Promise<IVisionChatGenerator> {
  if (generator && activeModelId === modelId && state.status === 'ready') {
    onProgress?.(1, 'Model ready');
    return generator;
  }
  if (loadingPromise && loadingModelId === modelId) {
    const shared = await loadingPromise;
    onProgress?.(1, 'Model ready');
    return shared;
  }
  if (generator && activeModelId !== modelId) {
    releaseAlbumCaptionModel();
  }

  const requestEpoch = ++loadEpoch;
  loadingModelId = modelId;
  setState({
    modelId,
    status: 'loading',
    progress: 0,
    text: 'Initializing...',
    error: null,
  });

  const loadTask = (async (): Promise<IVisionChatGenerator> => {
    const created = await createVisionChatGenerator(
      modelId,
      (report) => {
        if (requestEpoch !== loadEpoch) return;
        const progress = Number.isFinite(report.progress)
          ? Math.max(0, Math.min(1, report.progress))
          : 0;
        const text = report.text || 'Loading model...';
        setState({ modelId, status: 'loading', progress, text, error: null });
        onProgress?.(progress, text);
      },
      {},
    );
    if (!created) {
      throw new Error(
        'AI captioning is unavailable. Enable AI features with a valid license and select a vision-capable Auto-Tag model.',
      );
    }
    if (requestEpoch !== loadEpoch) {
      created.dispose();
      throw new Error('Model load was cancelled.');
    }
    try {
      await created.initialize();
    } catch (error) {
      created.dispose();
      throw error;
    }
    if (requestEpoch !== loadEpoch) {
      created.dispose();
      throw new Error('Model load was cancelled.');
    }
    generator = created;
    activeModelId = modelId;
    setState({ modelId, status: 'ready', progress: 1, text: 'Model ready', error: null });
    return created;
  })();

  loadingPromise = loadTask;
  try {
    return await loadTask;
  } catch (error) {
    if (requestEpoch === loadEpoch) {
      setState({
        modelId,
        status: 'error',
        progress: 0,
        text: 'Model failed to load',
        error: error instanceof Error ? error.message : String(error),
      });
    }
    throw error;
  } finally {
    if (loadingPromise === loadTask) {
      loadingPromise = null;
      loadingModelId = null;
    }
  }
}

function toArrayBuffer(data: ArrayBuffer | ArrayBufferView): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  const view = data as ArrayBufferView;
  const copy = new Uint8Array(view.byteLength);
  copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return copy.buffer;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Read a library image off disk as a base64 data URL for web-llm's image input. */
export async function readCaptionImageDataUrl(
  sourcePath: string,
  mimeHint?: string,
): Promise<string> {
  const ext = sourcePath.split('.').pop()?.toLowerCase() ?? '';
  const mime =
    IMAGE_MIME_BY_EXT[ext] ||
    (mimeHint && mimeHint.startsWith('image/') ? mimeHint : '');
  if (!mime) {
    throw new Error(`Unsupported image type: ${ext || sourcePath}`);
  }
  if (!window.electronAPI?.readFile) {
    throw new Error('Captions need the desktop app to read local image files.');
  }
  const response = await window.electronAPI.readFile(sourcePath);
  if (!response.success || !response.data) {
    throw new Error(
      response.error || response.errorType || 'The image file could not be read.',
    );
  }
  const buffer = toArrayBuffer(response.data as ArrayBuffer | ArrayBufferView);
  return `data:${mime};base64,${bytesToBase64(new Uint8Array(buffer))}`;
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = generationQueue.then(task, task);
  generationQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Generate one LoRA caption for an image file with the selected vision model.
 * Serialized so concurrent requests never interleave the single chat pipeline.
 */
export function generateAlbumCaptionFromFile(
  sourcePath: string,
  modelId: string,
  mimeHint?: string,
): Promise<string> {
  return enqueue(async () => {
    const engine = await ensureAlbumCaptionModel(modelId);
    const dataUrl = await readCaptionImageDataUrl(sourcePath, mimeHint);
    const raw = await engine.generateWithImage(dataUrl, ALBUM_CAPTION_PROMPT, {
      maxTokens: CAPTION_MAX_TOKENS,
      temperature: CAPTION_TEMPERATURE,
    });
    return raw.trim();
  });
}
