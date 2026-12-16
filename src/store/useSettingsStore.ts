import { create } from 'zustand';
import { persist, createJSONStorage, StateStorage } from 'zustand/middleware';

// --- Electron IPC-based storage for Zustand ---
// This storage adapter will be used if the app is running in Electron.
const electronStorage: StateStorage = {
  getItem: async (name: string): Promise<string | null> => {
    if (window.electronAPI) {
      const settings = await window.electronAPI.getSettings();

      // If settings is empty (e.g., after cache reset), return null
      // This forces Zustand to use default values instead of merging with {}
      if (!settings || Object.keys(settings).length === 0) {
        console.log('📋 Settings file is empty or missing, using defaults');
        return null;
      }

      return JSON.stringify({ state: settings });
    }
    return null;
  },
  setItem: async (name: string, value: string): Promise<void> => {
    if (window.electronAPI) {
      const { state } = JSON.parse(value);
      await window.electronAPI.saveSettings(state);
    }
  },
  removeItem: async (name: string): Promise<void> => {
    // This would clear all settings, which is probably not what we want.
    // For now, it's a no-op.
    console.warn('Clearing all settings is not implemented.');
  },
};

import { Keymap, StackGroupByDimension, type CompareViewMode, type ThemePreference } from '../types';
import type { LicenseState, LicenseStatus, LicenseProduct } from '../services/licenseService';
import { getDefaultLicenseState } from '../services/licenseService';
import { AI_DEVICE_PREFERENCES, type AiDevicePreference } from '../services/gpuPreference';
import { isThemePreference } from '../utils/themePreference';

const detectDefaultIndexingConcurrency = (): number => {
  if (typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number') {
    const cores = navigator.hardwareConcurrency;
    if (Number.isFinite(cores) && cores > 0) {
      // Cap at 4: enrichment metadata parsing competes with the UI thread,
      // and the sequential processing queue already serializes rounds — more
      // concurrent workers per directory only multiplied the freeze.
      return Math.max(1, Math.min(4, Math.floor(cores)));
    }
  }
  return 4;
};

const defaultIndexingConcurrency = detectDefaultIndexingConcurrency();

// Define the state shape
interface SettingsState {
  // App settings
  /** Appearance override (Settings → General → Theme). `'system'` follows the
   *  OS dark-mode setting (the historical behavior); `'light'` / `'dark'` pin
   *  the theme for the whole app. */
  themePreference: ThemePreference;
  sortOrder: 'asc' | 'desc' | 'date-asc' | 'date-desc' | 'random' | 'relevance';
  scanSubfolders: boolean;
  imageSize: number; // For backward compatibility
  viewZoomLevels: {
    library: number;
    smart: number;
    model: number;
    /** The Albums tab's own bucket. Albums used to follow `library`; a
     *  separate value keeps resizing album cards from moving the library
     *  grid (the album detail grid follows this too). */
    albums: number;
    /** The Lenses tab's own bucket (cards and the open Lens's grid). */
    lenses: number;
  };

  viewMode: 'grid' | 'list';
  keymap: Keymap;
  indexingConcurrency: number;
  disableThumbnails: boolean;
  globalAutoWatch: boolean;
  sensitiveTags: string[];
  blurSensitiveImages: boolean;
  enableSafeMode: boolean;
  displayStarredFirst: boolean;
  /** Keep each card's file-name strip visible at all times instead of only on
   *  hover. Applies to the library grid and the stack views (in-app drill-down
   *  and the popped-out window, which read the same persisted setting). */
  alwaysShowFilenames: boolean;
  confirmOnDelete: boolean;
  disableAiFallback: boolean;
  aiDevicePreference: AiDevicePreference;
  /** The specific detected GPU the user picked in Settings (gpuDeviceKey,
   *  e.g. 'NVIDIA|GeForce RTX 3060'), or 'auto' when no specific card was
   *  chosen. The effective Chromium hint lives in aiDevicePreference (a GPU
   *  selection maps to its class — WebGPU cannot target an adapter by name). */
  aiDeviceTarget: string;
  /** User-selected semantic embedding model id (Settings → AI Intelligence); '' = module default. */
  aiEmbeddingModel: string;
  /** User-selected auto-tagging chat model id (Settings → AI Intelligence); '' = module default. */
  aiTagModel: string;

  // A1111 Integration settings
  a1111ServerUrl: string;
  a1111AutoStart: boolean;
  a1111LastConnectionStatus: 'unknown' | 'connected' | 'error';

  // ComfyUI Integration settings
  comfyUIServerUrl: string;
  comfyUILastConnectionStatus: 'unknown' | 'connected' | 'error';

  isSidebarCollapsed: boolean;
  isStackingEnabled: boolean;
  /**
   * Resolve each distinct checkpoint's base model (SD 1.5, SDXL 1.0, Pony, …)
   * from Civitai / HuggingFace, and cache the answers in an offline table.
   *
   * Ships ON: the lookup is per *checkpoint*, not per image — a whole library
   * is a few dozen requests, and only the first run makes any at all. Turning
   * it off leaves the table that already exists in place and simply stops new
   * lookups, so the column keeps whatever it already knows.
   */
  onlineModelLookupEnabled: boolean;
  stackGroupByDimensions: StackGroupByDimension[];
  /** Highlight the words that differ between prompts in the stack drill-down,
   *  when grouping by Prompt. Pure render-time markup over data already in
   *  memory — no model load — so it ships ON by default. */
  stackHighlightPromptVariations: boolean;
  /** Play a muted preview of a video or animated GIF while the pointer rests on
   *  a grid card. Ships ON, but every preview reads the whole media file, so
   *  this is the switch that turns the behaviour off entirely. */
  autoplayVideoPreviews: boolean;
  /** Models tab: group the cards under the base model their images resolve to,
   *  with that base model's card leading each group. Off by default so the tab
   *  keeps its flat, count-ranked grid until the user opts in. */
  modelViewGroupByBaseModel: boolean;
  /** Compare-window layout last used: the overlay wipe or two synchronized
   *  side-by-side panes. Persisted so the next comparison opens the same way. */
  compareViewMode: CompareViewMode;
  /** Semantic search on/off — mirrored by the search bar's sparkles button
   *  (the only control); enabling it kicks the Δ-index build. Premium-gated:
   *  effective only with the master AI pref AND a valid license. */
  isSemanticSearchEnabled: boolean;
  semanticRerankEnabled: boolean;
  /** Master switch for ALL model-loading AI features (auto-tagging, semantic
   *  search embeddings). Independent of isSemanticSearchEnabled / license —
   *  when off, no WebLLM model may load into GPU memory. Stacking (rule-based,
   *  no model load) is NOT gated by this flag. */
  aiFeaturesEnabled: boolean;

  // License / Premium feature state
  licenseKey: string;
  licenseStatus: LicenseStatus;
  licenseEmail: string;
  licensePurchaseDate: string | null;
  licenseLastValidated: number;
  licenseStamp: string;
  /** Product the key was activated against; null = pre-field state (lifetime). */
  licenseProduct: LicenseProduct | null;
  /** Display-only free-trial end (ms); never gates. */
  trialEndsAt: number | null;
  /** Display-only: subscription cancelled inside a still-paid period. */
  subscriptionCancelled: boolean;

  // Actions
  setThemePreference: (preference: ThemePreference) => void;
  setSortOrder: (order: 'asc' | 'desc' | 'date-asc' | 'date-desc' | 'random') => void;
  toggleScanSubfolders: () => void;
  setImageSize: (size: number) => void;
  /** Remember the compare-window layout for the next window. */
  setCompareViewMode: (mode: CompareViewMode) => void;
  setViewZoomLevel: (view: 'library' | 'smart' | 'model' | 'albums' | 'lenses', size: number) => void;

  toggleViewMode: () => void;
  updateKeybinding: (scope: string, action: string, keybinding: string) => void;
  resetKeymap: () => void;
  setIndexingConcurrency: (value: number) => void;
  setDisableThumbnails: (value: boolean) => void;
  toggleGlobalAutoWatch: () => void;
  setSensitiveTags: (tags: string[]) => void;
  setBlurSensitiveImages: (value: boolean) => void;
  setEnableSafeMode: (value: boolean) => void;
  setDisplayStarredFirst: (value: boolean) => void;
  setAlwaysShowFilenames: (value: boolean) => void;
  setA1111ServerUrl: (url: string) => void;
  toggleA1111AutoStart: () => void;
  setA1111ConnectionStatus: (status: 'unknown' | 'connected' | 'error') => void;
  setComfyUIServerUrl: (url: string) => void;
  setComfyUIConnectionStatus: (status: 'unknown' | 'connected' | 'error') => void;
  setConfirmOnDelete: (value: boolean) => void;
  setDisableAiFallback: (value: boolean) => void;
  setAiDevicePreference: (value: AiDevicePreference) => void;
  setAiDeviceTarget: (value: string) => void;
  setAiEmbeddingModel: (value: string) => void;
  setAiTagModel: (value: string) => void;
  setSidebarCollapsed: (value: boolean) => void;
  setStackingEnabled: (enabled: boolean) => void;
  setOnlineModelLookupEnabled: (enabled: boolean) => void;
  setStackGroupByDimensions: (dimensions: StackGroupByDimension[]) => void;
  setStackHighlightPromptVariations: (value: boolean) => void;
  setAutoplayVideoPreviews: (value: boolean) => void;
  setModelViewGroupByBaseModel: (value: boolean) => void;
  setSemanticSearchEnabled: (enabled: boolean) => void;
  setSemanticRerankEnabled: (enabled: boolean) => void;
  setAiFeaturesEnabled: (enabled: boolean) => void;
  setLicenseState: (state: Partial<LicenseState>) => void;
  clearLicense: () => void;
  resetState: () => void;
}

// Check if running in Electron.
// Guard against missing `window` — this module may be imported in a Web Worker
// context (e.g. by the auto-tagging worker via aiBridge → aiFeatureAccess),
// where `window` is undefined and `self` is the global scope.
const isElectron = typeof window !== 'undefined' && !!window.electronAPI;

import { getDefaultKeymap } from '../services/hotkeyConfig';

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      // Initial state
      themePreference: 'system',
      sortOrder: 'date-desc',
      scanSubfolders: true,
      imageSize: 320, // Default to maximum zoom
      viewZoomLevels: {
        library: 320,
        smart: 320,
        model: 320,
        albums: 320,
        lenses: 320,
      },

      viewMode: 'grid',
      keymap: getDefaultKeymap(),
      indexingConcurrency: defaultIndexingConcurrency,
      disableThumbnails: false,
      globalAutoWatch: true,
      sensitiveTags: ['nsfw', 'private', 'hidden'],
      blurSensitiveImages: true,
      enableSafeMode: true,
      displayStarredFirst: false,
      alwaysShowFilenames: false,
      confirmOnDelete: true,
      disableAiFallback: false,
      aiDevicePreference: 'auto',
      aiDeviceTarget: 'auto', // 'auto' = no specific detected GPU chosen
      aiEmbeddingModel: '', // '' = the module's default embedding model
      aiTagModel: '', // '' = the module's default auto-tag model

      // A1111 Integration initial state
      a1111ServerUrl: 'http://127.0.0.1:7860',
      a1111AutoStart: false,
      a1111LastConnectionStatus: 'unknown',

      // ComfyUI Integration initial state
      comfyUIServerUrl: 'http://127.0.0.1:8188',
      comfyUILastConnectionStatus: 'unknown',

      isSidebarCollapsed: true,
      isStackingEnabled: true,
      onlineModelLookupEnabled: true,
      stackGroupByDimensions: ['prompt'],
      stackHighlightPromptVariations: true,
      autoplayVideoPreviews: true,
      modelViewGroupByBaseModel: false,
      compareViewMode: 'overlay',

      // Semantic search — premium, opt-in. Off until the user clicks the
      // search bar's sparkles (requires a valid license + the ai-intelligence
      // module).
      isSemanticSearchEnabled: false,
      semanticRerankEnabled: false,
      // Master AI-features switch — ON by default (preserves current behavior).
      aiFeaturesEnabled: true,

      // License state — starts as "unchecked" until user enters a key
      ...getDefaultLicenseState(),

      // Actions
      setThemePreference: (preference) =>
        set({ themePreference: isThemePreference(preference) ? preference : 'system' }),
      setSortOrder: (order) => set({ sortOrder: order }),
      toggleScanSubfolders: () => set((state) => ({ scanSubfolders: !state.scanSubfolders })),
      setImageSize: (size) => set({ imageSize: size }),
      setCompareViewMode: (mode) => set({
        compareViewMode: mode === 'side-by-side' ? 'side-by-side' : 'overlay',
      }),
      setViewZoomLevel: (view, size) => set((state) => ({
        viewZoomLevels: {
          ...state.viewZoomLevels,
          [view]: size,
        },
        // Also update legacy imageSize for now to keep global consistency if needed, 
        // though components will prefer viewZoomLevels
        imageSize: view === 'library' ? size : state.imageSize
      })),
    
      toggleViewMode: () => set((state) => ({ viewMode: state.viewMode === 'grid' ? 'list' : 'grid' })),
      setIndexingConcurrency: (value) =>
        set({
          indexingConcurrency: Number.isFinite(value)
            ? Math.max(1, Math.floor(value))
            : 1,
        }),
      setDisableThumbnails: (value) => set({ disableThumbnails: !!value }),
      toggleGlobalAutoWatch: () => set((state) => ({ globalAutoWatch: !state.globalAutoWatch })),
      setSensitiveTags: (tags) => {
        const normalized = (Array.isArray(tags) ? tags : [])
          .map(tag => (typeof tag === 'string' ? tag.trim().toLowerCase() : ''))
          .filter(Boolean);
        set({ sensitiveTags: normalized });
      },
      setBlurSensitiveImages: (value) => set({ blurSensitiveImages: !!value }),
      setEnableSafeMode: (value) => set({ enableSafeMode: !!value }),
      setDisplayStarredFirst: (value) => set({ displayStarredFirst: !!value }),
      setAlwaysShowFilenames: (value) => set({ alwaysShowFilenames: !!value }),
      setConfirmOnDelete: (value) => set({ confirmOnDelete: !!value }),
      setDisableAiFallback: (value) => set({ disableAiFallback: !!value }),
      setAiDevicePreference: (value) => set({ aiDevicePreference: value }),
      setAiDeviceTarget: (value) => set({ aiDeviceTarget: value }),
      setAiEmbeddingModel: (value) => set({ aiEmbeddingModel: value }),
      setAiTagModel: (value) => set({ aiTagModel: value }),
      setSidebarCollapsed: (value) => set({ isSidebarCollapsed: !!value }),
      setStackingEnabled: (enabled) => set({ isStackingEnabled: enabled }),
      setOnlineModelLookupEnabled: (enabled) => set({ onlineModelLookupEnabled: enabled }),
      setStackGroupByDimensions: (dimensions) => set({ stackGroupByDimensions: dimensions }),
      setStackHighlightPromptVariations: (value) => set({ stackHighlightPromptVariations: !!value }),
      setAutoplayVideoPreviews: (value) => set({ autoplayVideoPreviews: !!value }),
      setModelViewGroupByBaseModel: (value) => set({ modelViewGroupByBaseModel: !!value }),
      setSemanticSearchEnabled: (enabled) => set({ isSemanticSearchEnabled: enabled }),
      setSemanticRerankEnabled: (enabled) => set({ semanticRerankEnabled: enabled }),
      setAiFeaturesEnabled: (enabled) => set({ aiFeaturesEnabled: enabled }),
      setLicenseState: (partial) => set(partial),
      clearLicense: () => set(getDefaultLicenseState()),
      updateKeybinding: (scope, action, keybinding) =>
        set((state) => ({
          keymap: {
            ...state.keymap,
            [scope]: {
              ...(state.keymap[scope] as object),
              [action]: keybinding,
            },
          },
        })),
      resetKeymap: () => set({ keymap: getDefaultKeymap() }),

      // A1111 Integration actions
      setA1111ServerUrl: (url) => set({ a1111ServerUrl: url }),
      toggleA1111AutoStart: () => set((state) => ({ a1111AutoStart: !state.a1111AutoStart })),
      setA1111ConnectionStatus: (status) => set({ a1111LastConnectionStatus: status }),

      // ComfyUI Integration actions
      setComfyUIServerUrl: (url) => set({ comfyUIServerUrl: url }),
      setComfyUIConnectionStatus: (status) => set({ comfyUILastConnectionStatus: status }),

      resetState: () => set({
        themePreference: 'system',
        sortOrder: 'date-desc',
        scanSubfolders: true,
        imageSize: 320,
        viewZoomLevels: {
          library: 320,
          smart: 320,
          model: 320,
          albums: 320,
          lenses: 320,
        },

        viewMode: 'grid',
        keymap: getDefaultKeymap(),
        indexingConcurrency: defaultIndexingConcurrency,
        disableThumbnails: false,
        autoplayVideoPreviews: true,
        modelViewGroupByBaseModel: false,
        globalAutoWatch: true,
        sensitiveTags: ['nsfw', 'private', 'hidden'],
        blurSensitiveImages: true,
        enableSafeMode: true,
        displayStarredFirst: false,
        alwaysShowFilenames: false,
        a1111ServerUrl: 'http://127.0.0.1:7860',
        a1111AutoStart: false,
        a1111LastConnectionStatus: 'unknown',
        comfyUIServerUrl: 'http://127.0.0.1:8188',
        comfyUILastConnectionStatus: 'unknown',
        confirmOnDelete: true,
        disableAiFallback: false,
        aiDevicePreference: 'auto',
        aiDeviceTarget: 'auto',
        aiEmbeddingModel: '',
        aiTagModel: '',
        isSidebarCollapsed: true,
        isStackingEnabled: false,
        isSemanticSearchEnabled: false,
        semanticRerankEnabled: false,
        aiFeaturesEnabled: true,
        ...getDefaultLicenseState(),
      }),
    }),
    {
      name: 'image-metahub-settings',
      storage: createJSONStorage(() => isElectron ? electronStorage : localStorage),
      onRehydrateStorage: () => (state) => {



        // Shipped after users existed — 'system' reproduces the old OS-driven
        // behavior. Use an explicit check so a hand-edited unknown value also
        // falls back to the default instead of being applied as-is.
        if (state && !isThemePreference(state.themePreference)) {
          state.themePreference = 'system';
        }

        if (state && !Array.isArray(state.sensitiveTags)) {
          state.sensitiveTags = ['nsfw', 'private', 'hidden'];
        }

        if (state && typeof state.blurSensitiveImages !== 'boolean') {
          state.blurSensitiveImages = true;
        }

        if (state && typeof state.enableSafeMode !== 'boolean') {
          state.enableSafeMode = true;
        }

        if (state && typeof state.displayStarredFirst !== 'boolean') {
          state.displayStarredFirst = false;
        }

        // The Albums zoom bucket shipped after users existed. Persist merges
        // shallowly, so a stored `viewZoomLevels` replaces the whole default
        // object — the missing key would be `undefined` at every read site.
        // Normalise every bucket here instead of leaning on `??` in the
        // slider, the wrappers and the views.
        if (state) {
          const levels = state.viewZoomLevels as
            | Partial<SettingsState['viewZoomLevels']>
            | undefined;
          state.viewZoomLevels = {
            library: typeof levels?.library === 'number' ? levels.library : 320,
            smart: typeof levels?.smart === 'number' ? levels.smart : 320,
            model: typeof levels?.model === 'number' ? levels.model : 320,
            albums: typeof levels?.albums === 'number' ? levels.albums : 320,
            lenses: typeof levels?.lenses === 'number' ? levels.lenses : 320,
          };
        }

        // Shipped after users existed — hover-only is the established behavior,
        // so an old settings record (no field at all) keeps it. A `typeof`
        // check, not truthiness, so a user who turned it on keeps it on.
        if (state && typeof state.alwaysShowFilenames !== 'boolean') {
          state.alwaysShowFilenames = false;
        }

        if (state && typeof state.confirmOnDelete !== 'boolean') {
          state.confirmOnDelete = true;
        }

        if (state && typeof state.disableAiFallback !== 'boolean') {
          state.disableAiFallback = false;
        }

        if (state && !AI_DEVICE_PREFERENCES.includes(state.aiDevicePreference)) {
          // New pref (ships after users exist) — backfill anything unknown.
          state.aiDevicePreference = 'auto';
        }

        if (state && typeof state.isSidebarCollapsed !== 'boolean') {
          state.isSidebarCollapsed = true;
        }

        if (state && typeof state.isStackingEnabled !== 'boolean') {
          // Fall back to localStorage (synchronous backup), then default to true.
          // Stacking should be ON by default — it's the primary library view mode.
          try {
            const backup = localStorage.getItem('silkstack-stacking-enabled');
            state.isStackingEnabled = backup !== null ? backup === 'true' : true;
          } catch {
            state.isStackingEnabled = true;
          }
        }

        // Shipped after users existed. A `typeof` check, not truthiness: the
        // preference is ON by default, so an old settings record (no field at
        // all) gets true while a user who switched it off keeps false.
        if (state && typeof state.onlineModelLookupEnabled !== 'boolean') {
          state.onlineModelLookupEnabled = true;
        }

        if (state && !Array.isArray(state.stackGroupByDimensions)) {
          state.stackGroupByDimensions = ['prompt'];
        }

        // Shipped after users existed — ON by default so the drill-down
        // explains itself. A `typeof` check (not truthiness) so a user who
        // turned it off keeps it off across restarts.
        if (state && typeof state.stackHighlightPromptVariations !== 'boolean') {
          state.stackHighlightPromptVariations = true;
        }

        // Also shipped after users existed. A `typeof` check, for the same
        // reason: a user who turned hover previews off must stay off.
        if (state && typeof state.autoplayVideoPreviews !== 'boolean') {
          state.autoplayVideoPreviews = true;
        }

        // New view preference (ships after users exist). Off is the
        // established layout, so a settings record without the field keeps
        // the flat grid; a `typeof` check lets an explicit `true` survive.
        if (state && typeof state.modelViewGroupByBaseModel !== 'boolean') {
          state.modelViewGroupByBaseModel = false;
        }

        // Shipped after users existed; the wipe is the established compare
        // layout, and any unknown value from a hand-edited file is ignored.
        if (state && state.compareViewMode !== 'side-by-side') {
          state.compareViewMode = 'overlay';
        }

        if (state && typeof state.isSemanticSearchEnabled !== 'boolean') {
          // Premium, opt-in feature — never default it on for existing users.
          state.isSemanticSearchEnabled = false;
        }

        if (state && typeof state.semanticRerankEnabled !== 'boolean') {
          state.semanticRerankEnabled = false;
        }

        if (state && typeof state.aiFeaturesEnabled !== 'boolean') {
          // New setting (ships after users exist) — AI features stay ON by
          // default so nothing silently changes for existing users.
          state.aiFeaturesEnabled = true;
        }

        // License state migration — ensure all fields exist
        if (state) {
          if (typeof state.licenseKey !== 'string') state.licenseKey = '';
          if (typeof state.licenseStatus !== 'string') state.licenseStatus = 'unchecked';
          if (typeof state.licenseEmail !== 'string') state.licenseEmail = '';
          if (state.licensePurchaseDate === undefined) state.licensePurchaseDate = null;
          if (typeof state.licenseLastValidated !== 'number') state.licenseLastValidated = 0;
          if (typeof state.licenseStamp !== 'string') state.licenseStamp = '';
          // null is correct for a pre-upgrade state: no product was recorded,
          // and before the membership existed every key WAS lifetime. The
          // offline rule and stamp verification both read null that way, so
          // existing customers keep working without re-entering their key.
          if (state.licenseProduct !== 'lifetime' && state.licenseProduct !== 'subscription') {
            state.licenseProduct = null;
          }
          if (typeof state.trialEndsAt !== 'number') state.trialEndsAt = null;
          if (typeof state.subscriptionCancelled !== 'boolean') state.subscriptionCancelled = false;
        }
      },
    }
  )
);

// ── Cross-window settings sync ─────────────────────────────────────────
// Each renderer (the main window, the popped-out stack window, the viewer)
// instantiates this store independently and holds its own in-memory copy.
// Without this subscription, a persisted preference changed in one window —
// the stack view's Group by selection is the one users notice — would not
// reach the others until they were reloaded. The main process announces
// every `save-settings` write; `rehydrate()` applies the file through
// persist's raw setter, which does NOT write back, so applying the change
// cannot start an echo loop between windows.
if (typeof window !== 'undefined' && window.electronAPI?.onSettingsChanged) {
  window.electronAPI.onSettingsChanged(() => {
    void useSettingsStore.persist.rehydrate();
  });
}

/**
 * @deprecated Import from '../services/aiFeatureAccess' instead.
 * The authoritative stamp-validating check lives there.
 */
