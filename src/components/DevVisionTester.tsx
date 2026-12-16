import { useState, useRef, useCallback, useEffect } from 'react';
import { isTextEntryTarget } from '../utils/keyboardTarget';
import {
  createVisionChatGenerator,
  TAG_GENERATION_MODEL_ID,
  isAiAvailable,
  getAiLoadError,
  type IVisionChatGenerator,
} from '../services/aiBridge';
import {
  getTagModelOptions,
  type TagModelOption,
} from '../services/semanticSearchEngine';
import { useSettingsStore } from '../store/useSettingsStore';
import {
  formatTagModelCapabilities,
  formatTagModelOptionLabel,
  hasVisionCapability,
} from '../utils/tagModelCapabilities';

/**
 * Dev tools page for the Auto-Tag chat models' vision + text capabilities
 * (tab: Vision).
 *
 * Pure harness around the built-in WebLLM engine: picks a model from the
 * Auto-Tag catalog (session-scoped picker defaulting to the Settings choice,
 * every option labelled with its capabilities), loads it on an explicit
 * button click, then offers two one-shot generators sharing that engine:
 *   1. Image → text description — only when the selected model declares the
 *      `vision` capability; text-only models disable this section and the
 *      generator itself rejects image calls.
 *   2. Text generation — plain text prompt → completion, available for any
 *      Auto-Tag chat model.
 *
 * Mounting never downloads or initializes a model; every request is a fresh
 * conversation (the generator resets chat between calls).
 */

/** idle = mounted but the model has NOT been loaded (explicit button). */
type LoadState = 'idle' | 'loading' | 'ready' | 'error';

const TAG_TIER_LABELS = {
  low: 'Low VRAM',
  mid: 'Mid VRAM',
  high: 'High VRAM',
} as const;

const DESCRIPTION_PRESETS = [
  { label: 'Detailed description', value: 'Describe this image in detail.' },
  { label: 'Short caption', value: 'Give a short one-sentence caption for this image.' },
  { label: 'Objects & colors', value: 'List the main objects, colors and visual style in this image.' },
  { label: 'Mood & setting', value: 'Describe the setting, lighting and mood of this image.' },
];

const TEXT_PRESETS = [
  { label: 'Short story', value: 'Write a short story in three sentences about a lighthouse keeper who finds a message in a bottle.' },
  { label: 'Explain', value: 'Explain in simple terms what a diffusion model does.' },
  { label: 'Poem', value: 'Write a four-line poem about autumn rain.' },
  { label: 'Quick check', value: 'What is 2 + 2? Reply with just the number.' },
];

const DEFAULT_DESC_MAX_TOKENS = 160;
const DEFAULT_DESC_TEMPERATURE = 0.2;
const DEFAULT_TEXT_MAX_TOKENS = 240;
const DEFAULT_TEXT_TEMPERATURE = 0.7;

const NO_VISION_MESSAGE =
  'The selected model does not support vision. Choose a vision-capable Auto-Tag model (badged Vision) to describe images; text generation still works.';

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

/** Draw a simple shapes test image so the tab can be exercised without files. */
function createSampleImageDataUrl(): string {
  const size = 768;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not available');
  ctx.fillStyle = '#143cc8';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#e61e1e';
  ctx.beginPath();
  ctx.arc(290, 290, 110, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fadc1e';
  ctx.fillRect(470, 200, 210, 360);
  ctx.fillStyle = '#1ec83c';
  ctx.beginPath();
  ctx.moveTo(100, 700);
  ctx.lineTo(400, 480);
  ctx.lineTo(620, 700);
  ctx.closePath();
  ctx.fill();
  return canvas.toDataURL('image/png');
}

export default function DevVisionTester() {
  const [loadState, setLoadState] = useState<LoadState>('idle');
  const [loadProgress, setLoadProgress] = useState(0);
  const [loadText, setLoadText] = useState('Initializing...');
  const [loadError, setLoadError] = useState<string | null>(null);

  const llmRef = useRef<IVisionChatGenerator | null>(null);

  // ── Model picker (session-scoped, mirrors DevAutoTaggingTester) ────
  const [modelOptions, setModelOptions] = useState<TagModelOption[]>([]);
  const [selectedModelId, setSelectedModelId] = useState<string>(
    () => useSettingsStore.getState().aiTagModel || TAG_GENERATION_MODEL_ID,
  );

  // ── Image input ────────────────────────────────────────────────────
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [imageLabel, setImageLabel] = useState('');
  const [imageDims, setImageDims] = useState<{ width: number; height: number } | null>(null);
  const [imageSource, setImageSource] = useState('');
  const [imageError, setImageError] = useState<string | null>(null);

  // ── Image → text description ───────────────────────────────────────
  const [descPrompt, setDescPrompt] = useState(DESCRIPTION_PRESETS[0].value);
  const [descMaxTokens, setDescMaxTokens] = useState(DEFAULT_DESC_MAX_TOKENS);
  const [descTemperature, setDescTemperature] = useState(DEFAULT_DESC_TEMPERATURE);
  const [description, setDescription] = useState('');
  const [descMs, setDescMs] = useState<number | null>(null);
  const [descGenerating, setDescGenerating] = useState(false);
  const [descError, setDescError] = useState<string | null>(null);

  // ── Text generation ────────────────────────────────────────────────
  const [textPrompt, setTextPrompt] = useState(TEXT_PRESETS[0].value);
  const [textMaxTokens, setTextMaxTokens] = useState(DEFAULT_TEXT_MAX_TOKENS);
  const [textTemperature, setTextTemperature] = useState(DEFAULT_TEXT_TEMPERATURE);
  const [textOutput, setTextOutput] = useState('');
  const [textMs, setTextMs] = useState<number | null>(null);
  const [textGenerating, setTextGenerating] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);

  // Apply theme on mount (same pattern as ImageModalWindow)
  useEffect(() => {
    const applyTheme = (systemShouldUseDark: boolean) => {
      if (systemShouldUseDark) {
        document.documentElement.classList.add('dark');
        document.documentElement.setAttribute('data-theme', 'dark');
      } else {
        document.documentElement.classList.remove('dark');
        document.documentElement.setAttribute('data-theme', 'light');
      }
    };

    if (window.electronAPI) {
      window.electronAPI.getTheme().then(({ shouldUseDarkColors }) => {
        applyTheme(shouldUseDarkColors);
      });

      const unsubscribe = window.electronAPI.onThemeUpdated(
        ({ shouldUseDarkColors }) => {
          applyTheme(shouldUseDarkColors);
        }
      );

      return () => {
        if (unsubscribe) unsubscribe();
      };
    } else {
      applyTheme(window.matchMedia('(prefers-color-scheme: dark)').matches);
    }
  }, []);

  // Module availability check on mount only — the model itself is loaded
  // exclusively via the "Load models" button (handleLoadModels): opening the
  // tester must not trigger the model download/initialization.
  useEffect(() => {
    let cancelled = false;

    async function init() {
      const available = await isAiAvailable();
      if (!available && !cancelled) {
        const errMsg = await getAiLoadError();
        setLoadState('error');
        setLoadError(
          'AI intelligence module is not available. ' +
          'The ai-intelligence package must be installed for the model tester. ' +
          (errMsg ? `(${errMsg})` : ''),
        );
        setLoadText('AI module unavailable');
      }
    }

    init();

    return () => {
      cancelled = true;
      llmRef.current?.dispose();
    };
  }, []);

  // Catalog fetch for the model picker — options only; the model itself is
  // still loaded exclusively via the "Load models" button.
  useEffect(() => {
    let cancelled = false;
    getTagModelOptions().then((options) => {
      if (cancelled || options.length === 0) return;
      setModelOptions(options);
      setSelectedModelId((prev) =>
        options.some((o) => o.modelId === prev) ? prev : options[0].modelId,
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const effectiveModelId = modelOptions.some((o) => o.modelId === selectedModelId)
    ? selectedModelId
    : (modelOptions[0]?.modelId ?? selectedModelId ?? TAG_GENERATION_MODEL_ID);
  const effectiveModelOption = modelOptions.find((o) => o.modelId === effectiveModelId) ?? null;
  // Vision functions are allowed only for models that declare the capability.
  const visionCapable = hasVisionCapability(effectiveModelOption?.capabilities);

  /**
   * Model picker change. While a model is loaded ('ready'), switching models
   * means the loaded engine belongs to the old model: dispose it, clear both
   * outputs, and drop back to 'idle' so loading the new model is an explicit
   * button click (downloads must stay user-initiated).
   */
  const handleModelChange = useCallback(
    (modelId: string) => {
      if (modelId === effectiveModelId) return;
      setSelectedModelId(modelId);
      llmRef.current?.dispose();
      llmRef.current = null;
      setDescription('');
      setDescMs(null);
      setDescError(null);
      setTextOutput('');
      setTextMs(null);
      setTextError(null);
      setLoadState('idle');
      setLoadProgress(0);
      setLoadText('Initializing...');
      setLoadError(null);
    },
    [effectiveModelId],
  );

  /**
   * Explicit model load — the generator is created and initialized (WebGPU
   * engine + model package) only when this button is clicked, never on mount.
   * A failed load disposes the broken generator so a retry starts clean.
   */
  const handleLoadModels = useCallback(async () => {
    if (loadState === 'loading' || loadState === 'ready') return;
    llmRef.current?.dispose();
    llmRef.current = null;
    setLoadState('loading');
    setLoadText('Initializing...');
    setLoadProgress(0);
    setLoadError(null);
    try {
      const generator = await createVisionChatGenerator(
        effectiveModelId,
        (report) => {
          setLoadProgress(Math.round(report.progress * 100));
          setLoadText(report.text);
        },
        {
          // skipMasterCheck: this harness is premium-gated at its entry
          // (Ctrl+Y is license-only) and loads only on explicit click — the
          // master AI toggle governs the MAIN APP, not the dev tester.
          skipMasterCheck: true,
        },
      );
      if (!generator) {
        setLoadState('error');
        setLoadError(
          'Failed to create the model generator. Check that the AI module is available and a premium license is active.',
        );
        setLoadText('Generator creation failed');
        return;
      }
      llmRef.current = generator;
      await generator.initialize();
      setLoadState('ready');
      setLoadText('Model ready');
    } catch (err: any) {
      llmRef.current?.dispose();
      llmRef.current = null;
      setLoadState('error');
      setLoadError(`Model initialization failed: ${err?.message || err}`);
      setLoadText('Model failed to load');
    }
  }, [loadState, effectiveModelId]);

  // ── Image loading ──────────────────────────────────────────────────

  const applyImage = useCallback((dataUrl: string, label: string) => {
    setImageDataUrl(dataUrl);
    setImageLabel(label);
    setImageDims(null);
    setImageError(null);
    setDescError(null);
  }, []);

  const handleFileChange = useCallback(async (file: File | undefined) => {
    if (!file) return;
    setImageError(null);
    try {
      if (file.type && !file.type.startsWith('image/')) {
        throw new Error(`Not an image file: ${file.name} (${file.type})`);
      }
      const dataUrl = await readFileAsDataUrl(file);
      applyImage(dataUrl, file.name);
    } catch (err: any) {
      setImageError(`Image load failed: ${err?.message || err}`);
    }
  }, [applyImage]);

  const handleLoadImageSource = useCallback(() => {
    const value = imageSource.trim();
    if (!value) {
      setImageError('Enter an image URL, or choose a file.');
      return;
    }
    if (/^data:image\//i.test(value)) {
      applyImage(value, 'data URL');
      return;
    }
    if (/^https?:\/\//i.test(value)) {
      applyImage(value, value);
      return;
    }
    setImageError('Enter an http(s) or data:image URL, or choose a file.');
  }, [imageSource, applyImage]);

  const handleUseSample = useCallback(() => {
    try {
      applyImage(createSampleImageDataUrl(), 'sample shapes');
      setImageSource('');
    } catch (err: any) {
      setImageError(`Sample image failed: ${err?.message || err}`);
    }
  }, [applyImage]);

  // ── Generation ─────────────────────────────────────────────────────

  const handleDescribe = useCallback(async () => {
    const generator = llmRef.current;
    if (!generator || loadState !== 'ready' || descGenerating) return;
    if (!visionCapable) {
      setDescError(NO_VISION_MESSAGE);
      return;
    }
    if (!imageDataUrl) {
      setDescError('Load an image first.');
      return;
    }
    if (!descPrompt.trim()) {
      setDescError('Enter a description prompt.');
      return;
    }

    setDescGenerating(true);
    setDescError(null);

    const start = performance.now();
    try {
      const result = await generator.generateWithImage(imageDataUrl, descPrompt, {
        maxTokens: Number.isFinite(descMaxTokens) ? descMaxTokens : DEFAULT_DESC_MAX_TOKENS,
        temperature: Number.isFinite(descTemperature) ? descTemperature : DEFAULT_DESC_TEMPERATURE,
      });
      setDescription(result);
      setDescMs(Math.round(performance.now() - start));
    } catch (err: any) {
      setDescError(`Description failed: ${err?.message || err}`);
      setDescription('');
      setDescMs(null);
    } finally {
      setDescGenerating(false);
    }
  }, [loadState, descGenerating, visionCapable, imageDataUrl, descPrompt, descMaxTokens, descTemperature]);

  const handleGenerateText = useCallback(async () => {
    const generator = llmRef.current;
    if (!generator || loadState !== 'ready' || textGenerating) return;
    if (!textPrompt.trim()) {
      setTextError('Enter a text prompt.');
      return;
    }

    setTextGenerating(true);
    setTextError(null);

    const start = performance.now();
    try {
      const result = await generator.generateText(textPrompt, {
        maxTokens: Number.isFinite(textMaxTokens) ? textMaxTokens : DEFAULT_TEXT_MAX_TOKENS,
        temperature: Number.isFinite(textTemperature) ? textTemperature : DEFAULT_TEXT_TEMPERATURE,
      });
      setTextOutput(result);
      setTextMs(Math.round(performance.now() - start));
    } catch (err: any) {
      setTextError(`Text generation failed: ${err?.message || err}`);
      setTextOutput('');
      setTextMs(null);
    } finally {
      setTextGenerating(false);
    }
  }, [loadState, textGenerating, textPrompt, textMaxTokens, textTemperature]);

  // Ctrl+Enter inside a prompt runs its generator
  const onDescKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.ctrlKey && e.key === 'Enter') {
      e.preventDefault();
      handleDescribe();
    }
  }, [handleDescribe]);

  const onTextKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.ctrlKey && e.key === 'Enter') {
      e.preventDefault();
      handleGenerateText();
    }
  }, [handleGenerateText]);

  // Ctrl+Y closes this window
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (isTextEntryTarget(e.target)) return; // Ctrl+Y is redo while typing
      if (e.ctrlKey && !e.shiftKey && e.key === 'y') {
        e.preventDefault();
        window.close();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const handleClose = () => {
    window.close();
  };

  // Shared class sets to keep things DRY
  const cardClass = 'bg-gray-900 rounded-xl border border-gray-800 p-5';
  const btnChipClass = 'px-3 py-1 text-xs bg-gray-800 border border-gray-700 rounded-lg text-gray-300 hover:bg-gray-700 hover:text-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors';
  const btnPresetClass = 'px-3 py-1 text-xs bg-gray-800 border border-gray-700 rounded-full text-gray-300 hover:bg-gray-700 hover:text-gray-100 transition-colors';
  const textareaClass = 'w-full bg-gray-950 border border-gray-800 rounded-lg px-4 py-3 text-sm text-gray-200 placeholder-gray-500 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/30 resize-y scrollbar-adaptive';
  const labelClass = 'block text-sm font-medium text-gray-200 mb-2';
  const helperClass = 'text-xs text-gray-400';
  const numInputClass = 'w-20 bg-gray-950 border border-gray-800 rounded-lg px-2 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-blue-500 disabled:opacity-50';
  const resultBoxClass = 'text-sm text-gray-200 bg-gray-950 border border-gray-800 rounded-lg p-3 whitespace-pre-wrap break-words min-h-[120px] max-h-80 overflow-auto scrollbar-adaptive font-mono';
  const errorBannerClass = 'p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800/40 rounded-lg text-sm text-red-600 dark:text-red-400 shrink-0';

  const modelsReady = loadState === 'ready';

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-gray-950 text-gray-200 font-sans">
      {/* Header — draggable region (titleBarStyle: hidden needs explicit drag region) */}
      <div
        className="px-6 py-4 border-b border-gray-800 flex items-center gap-4 shrink-0"
        style={{ WebkitAppRegion: 'drag', paddingTop: '36px' } as React.CSSProperties}
      >
        <button
          onClick={handleClose}
          className={btnChipClass + ' shrink-0'}
          title="Ctrl+Y"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          &#8592; Close
        </button>
        <div>
          <h1 className="text-lg font-semibold text-gray-100 flex items-center gap-2">
            Vision Model Test
            <span className="px-2 py-0.5 text-xs font-mono bg-gray-800 text-gray-400 rounded-md border border-gray-700 font-normal">
              {effectiveModelId}
            </span>
          </h1>
          <p className="text-sm text-gray-500">Auto-Tag models · vision &amp; text via the built-in WebLLM engine</p>
        </div>
        <div className="ml-auto flex items-center gap-3">
          {loadState === 'idle' || loadState === 'error' ? (
            <button
              onClick={handleLoadModels}
              className="px-4 py-1.5 bg-blue-600 text-white text-xs font-medium rounded-lg hover:bg-blue-500 transition-colors"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            >
              {loadState === 'error' ? 'Retry: load models' : 'Load models'}
            </button>
          ) : (
            <div className={`w-2 h-2 rounded-full ${
              loadState === 'loading' ? 'bg-yellow-500' :
              loadState === 'ready' ? 'bg-green-500' : 'bg-red-500'
            }`} />
          )}
          <span className="text-sm text-gray-400">
            {loadState === 'idle'
              ? 'model not loaded'
              : loadState === 'loading'
                ? loadProgress > 0
                  ? `Loading: ${loadProgress}% — ${loadText}`
                  : 'Loading model...'
                : loadText}
          </span>
          {loadState === 'loading' && (
            <div className="w-32 h-1 bg-gray-800 rounded-full overflow-hidden">
              <div className="h-full bg-blue-500 transition-all duration-300" style={{ width: `${loadProgress}%` }} />
            </div>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
        {/* Left Column — image → text description */}
        <div className="w-full lg:w-1/2 flex flex-col overflow-y-auto scrollbar-adaptive p-6 space-y-6 border-b lg:border-b-0 lg:border-r border-gray-800">
          {loadError && (
            <div className={errorBannerClass}>{loadError}</div>
          )}

          {/* Image input card */}
          <div className={`${cardClass} shrink-0`}>
            <div className="flex items-center justify-between mb-2">
              <label className={labelClass + ' mb-0'}>Image</label>
              {imageLabel && (
                <span className="text-xs text-gray-400 font-mono truncate max-w-[60%]" title={imageLabel}>
                  {imageLabel}{imageDims ? ` · ${imageDims.width}×${imageDims.height}` : ''}
                </span>
              )}
            </div>

            {imageDataUrl ? (
              <img
                src={imageDataUrl}
                alt="Selected image"
                className="w-full max-h-64 object-contain rounded-lg border border-gray-800 bg-gray-950 mb-3"
                onLoad={(e) =>
                  setImageDims({
                    width: e.currentTarget.naturalWidth,
                    height: e.currentTarget.naturalHeight,
                  })
                }
              />
            ) : (
              <div className="w-full h-32 rounded-lg border border-dashed border-gray-700 bg-gray-950 mb-3 flex items-center justify-center text-sm text-gray-500">
                No image selected
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 mb-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                aria-label="Choose image file"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  // Allow re-picking the same file after clearing/reloading.
                  e.target.value = '';
                  handleFileChange(file);
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={btnChipClass}
              >
                Choose image file…
              </button>
              <button type="button" onClick={handleUseSample} className={btnChipClass}>
                Use sample image
              </button>
            </div>

            <label className={helperClass + ' block mb-1'} htmlFor="vision-image-source">
              or an image URL
            </label>
            <div className="flex items-center gap-2">
              <input
                id="vision-image-source"
                type="text"
                value={imageSource}
                onChange={(e) => setImageSource(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleLoadImageSource();
                  }
                }}
                placeholder="https://example.com/image.png"
                className="flex-1 bg-gray-950 border border-gray-800 rounded-lg px-3 py-1.5 text-sm text-gray-200 placeholder-gray-500 focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={handleLoadImageSource}
                disabled={!imageSource.trim()}
                className={btnChipClass}
              >
                Load image
              </button>
            </div>
            {imageError && (
              <p className="text-xs text-red-700 dark:text-red-400 mt-2" role="alert">{imageError}</p>
            )}
            <p className={`${helperClass} mt-2`}>
              Vision models accept a fixed 768×768 input (256 soft tokens).
            </p>
          </div>

          {/* Image → text card */}
          <div className={`${cardClass} flex-1 flex flex-col min-h-[280px]`}>
            <label className={labelClass} htmlFor="vision-desc-prompt">
              Image → text description
            </label>
            {!visionCapable && (
              <p
                className="text-xs text-amber-500 dark:text-amber-400 mb-3"
                role="status"
                data-testid="vision-capability-notice"
              >
                {NO_VISION_MESSAGE}
              </p>
            )}
            <textarea
              id="vision-desc-prompt"
              value={descPrompt}
              onChange={(e) => setDescPrompt(e.target.value)}
              onKeyDown={onDescKeyDown}
              rows={3}
              className={textareaClass}
              placeholder="Ask the model about the image..."
            />
            <div className="flex flex-wrap gap-2 mt-3">
              {DESCRIPTION_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => setDescPrompt(p.value)}
                  className={btnPresetClass}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {descError && (
              <p className="text-xs text-red-700 dark:text-red-400 mt-3" role="alert">{descError}</p>
            )}

            <div className="flex flex-wrap items-center gap-3 mt-4">
              <button
                type="button"
                onClick={handleDescribe}
                disabled={!visionCapable || !modelsReady || descGenerating || !imageDataUrl || !descPrompt.trim()}
                title={!visionCapable ? 'The selected model has no vision capability' : undefined}
                className="px-5 py-2 bg-green-600 text-white text-sm font-medium rounded-lg hover:bg-green-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                {descGenerating ? 'Generating…' : 'Generate description'}
              </button>
              <label className="text-xs text-gray-400 flex items-center gap-1">
                max
                <input
                  type="number"
                  aria-label="Description max tokens"
                  min={1}
                  max={2048}
                  value={descMaxTokens}
                  onChange={(e) => setDescMaxTokens(Number(e.target.value))}
                  disabled={descGenerating}
                  className={numInputClass}
                />
              </label>
              <label className="text-xs text-gray-400 flex items-center gap-1">
                temp
                <input
                  type="number"
                  aria-label="Description temperature"
                  min={0}
                  max={2}
                  step={0.1}
                  value={descTemperature}
                  onChange={(e) => setDescTemperature(Number(e.target.value))}
                  disabled={descGenerating}
                  className={numInputClass}
                />
              </label>
              <span className="text-xs text-gray-400 ml-auto">Ctrl+Enter</span>
            </div>

            <div className="mt-4 border-t border-gray-800 pt-3 flex flex-col flex-1 min-h-[120px]">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-medium text-gray-400">Description</h3>
                {descMs !== null && (
                  <span className="text-xs text-gray-500">{description.length} chars in {descMs}ms</span>
                )}
              </div>
              <pre data-testid="vision-description-output" className={resultBoxClass + ' flex-1'}>
                {description || (descGenerating
                  ? 'Generating…'
                  : !visionCapable
                    ? 'Vision is not available for the selected model.'
                    : modelsReady
                      ? 'Pick an image and click "Generate description".'
                      : 'Load the model first (top right).')}
              </pre>
            </div>
          </div>
        </div>

        {/* Right Column — model picker/info + text generation */}
        <div className="w-full lg:w-1/2 flex flex-col overflow-y-auto scrollbar-adaptive p-6 space-y-6">
          {/* Model card — session-scoped Auto-Tag model picker with capabilities */}
          <div className={`${cardClass} shrink-0`}>
            <label className={labelClass} htmlFor="vision-auto-tag-model">
              Auto-Tag model
            </label>
            <select
              id="vision-auto-tag-model"
              aria-label="Auto-tag model"
              value={effectiveModelId}
              onChange={(e) => handleModelChange(e.target.value)}
              disabled={modelOptions.length === 0 || loadState === 'loading'}
              className="w-full bg-gray-950 border border-gray-800 rounded-lg px-3 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-blue-500 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {modelOptions.length === 0 ? (
                <option value={effectiveModelId}>{effectiveModelId}</option>
              ) : (
                (['low', 'mid', 'high'] as const).map((tier) => {
                  const tierOptions = modelOptions.filter((o) => o.tier === tier);
                  if (tierOptions.length === 0) return null;
                  return (
                    <optgroup key={tier} label={TAG_TIER_LABELS[tier]}>
                      {tierOptions.map((option) => (
                        <option key={option.modelId} value={option.modelId}>
                          {formatTagModelOptionLabel(option)}
                        </option>
                      ))}
                    </optgroup>
                  );
                })
              )}
            </select>
            {effectiveModelOption && (
              <p className={`${helperClass} mt-2`}>
                Capabilities:{' '}
                <span className="text-gray-300" data-testid="vision-model-capabilities">
                  {formatTagModelCapabilities(effectiveModelOption.capabilities)}
                </span>
              </p>
            )}
            <p className="text-sm text-gray-300 mt-3">
              <span className="font-mono text-xs text-gray-400">{effectiveModelId}</span>
            </p>
            {effectiveModelOption && (
              <p className={`${helperClass} mt-1`}>{effectiveModelOption.description}</p>
            )}
            <p className={`${helperClass} mt-2`}>
              Session-scoped picker — defaults to the Settings auto-tag model and never changes it.
              Loaded once per tester session; weights are cached after the first download.
            </p>
            <p className={`${helperClass} mt-2`}>
              {loadState === 'ready'
                ? 'Model is ready — the text generator below uses this engine.'
                : 'Click "Load models" (top right) to download and initialize the engine.'}
            </p>
          </div>

          {/* Text generation card */}
          <div className={`${cardClass} flex-1 flex flex-col min-h-[340px]`}>
            <label className={labelClass} htmlFor="vision-text-prompt">
              Text generation
            </label>
            <textarea
              id="vision-text-prompt"
              value={textPrompt}
              onChange={(e) => setTextPrompt(e.target.value)}
              onKeyDown={onTextKeyDown}
              rows={4}
              className={textareaClass}
              placeholder="Enter a text prompt..."
            />
            <div className="flex flex-wrap gap-2 mt-3">
              {TEXT_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => setTextPrompt(p.value)}
                  className={btnPresetClass}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {textError && (
              <p className="text-xs text-red-700 dark:text-red-400 mt-3" role="alert">{textError}</p>
            )}

            <div className="flex flex-wrap items-center gap-3 mt-4">
              <button
                type="button"
                onClick={handleGenerateText}
                disabled={!modelsReady || textGenerating || !textPrompt.trim()}
                className="px-5 py-2 bg-green-600 text-white text-sm font-medium rounded-lg hover:bg-green-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                {textGenerating ? 'Generating…' : 'Generate text'}
              </button>
              <label className="text-xs text-gray-400 flex items-center gap-1">
                max
                <input
                  type="number"
                  aria-label="Text generation max tokens"
                  min={1}
                  max={2048}
                  value={textMaxTokens}
                  onChange={(e) => setTextMaxTokens(Number(e.target.value))}
                  disabled={textGenerating}
                  className={numInputClass}
                />
              </label>
              <label className="text-xs text-gray-400 flex items-center gap-1">
                temp
                <input
                  type="number"
                  aria-label="Text generation temperature"
                  min={0}
                  max={2}
                  step={0.1}
                  value={textTemperature}
                  onChange={(e) => setTextTemperature(Number(e.target.value))}
                  disabled={textGenerating}
                  className={numInputClass}
                />
              </label>
              <span className="text-xs text-gray-400 ml-auto">Ctrl+Enter</span>
            </div>

            <div className="mt-4 border-t border-gray-800 pt-3 flex flex-col flex-1 min-h-[140px]">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-medium text-gray-400">Generated text</h3>
                {textMs !== null && (
                  <span className="text-xs text-gray-500">{textOutput.length} chars in {textMs}ms</span>
                )}
              </div>
              <pre data-testid="vision-text-output" className={resultBoxClass + ' flex-1'}>
                {textOutput || (textGenerating
                  ? 'Generating…'
                  : modelsReady
                    ? 'Enter a prompt and click "Generate text".'
                    : 'Load the model first (top right).')}
              </pre>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
