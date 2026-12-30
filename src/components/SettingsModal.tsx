import React, { useState, useEffect, useRef } from 'react';
import { useSettingsStore } from '../store/useSettingsStore';
import { X, Save, RefreshCw, CheckCircle, Cpu, AlertCircle, Trash2, FolderOpen, Wrench, Palette, Keyboard, Eye, ExternalLink, Check, Info, Github, Globe, Smile, Tag, GripVertical, ShieldCheck, Boxes, HardDrive, Search, FileJson, Scale, Pencil } from 'lucide-react';
import RenameFolderDialog from './RenameFolderDialog';
import { resetAllCaches } from '../utils/cacheReset';
import { HotkeySettings } from './HotkeySettings';
import { AiModelCacheSection } from './AiModelCacheSection';
import { PromptCacheSection } from './PromptCacheSection';
import { CheckpointMappingSection } from './CheckpointMappingSection';
import { formatTagModelCapabilities, formatTagModelOptionLabel } from '../utils/tagModelCapabilities';
import AboutSilkCanvas from './AboutSilkCanvas';
import { useImageStore } from '../store/useImageStore';
import { isBaseModelLookupAvailable } from '../services/baseModelTable';
import { Directory, type SettingsTab } from '../types';
import { EMOJI_CATEGORIES } from '../utils/emojiData';
import { normalizePath } from '../utils/pathUtils';
import { THEME_PREFERENCES, THEME_PREFERENCE_LABELS } from '../utils/themePreference';
import { safeLazy } from '../utils/safeLazy';
import { useAiFeaturesEnabled, useAiMasterEnabled, useAiModelFeaturesEnabled, computeLicenseStamp } from '../services/aiFeatureAccess';
import type { LicenseProduct } from '../services/licenseService';
import { classifyGpuDevice, gpuClassLabel, gpuDeviceKey, type AiDevicePreference, type GpuDeviceReport } from '../services/gpuPreference';
import { fetchMainProcessGpuInfo } from '../services/mainProcessGpu';
import {
  getEmbeddingModelOptions,
  getTagModelOptions,
  type EmbeddingModelOption,
  type TagModelOption,
} from '../services/semanticSearchEngine';

// MPL-2.0 §3.2(b) executable-form notice: points at the covered-source drop
// published in the open repository. Shown on the About screen (below) so it is
// visible in every build, independent of the license/AI-features surface.
const MPL_SOURCE_URL =
  'https://github.com/skkut/SilkStack-Image-Browser/tree/main/mpl-covered-sources';

// Product site (features, screenshots, pricing). Lives here rather than in the
// closed ai-intelligence module — About must render in every build, including
// the open-source one where that module is absent.
const WEBSITE_URL = 'https://skkut.github.io/silkstack/';

// ── License Tab — lazy-loaded from the closed-source module ───────────
// When ai-intelligence is absent at build time, dead-code elimination
// strips the import(), the component renders null, and the sidebar
// button is hidden — so the entire license activation path vanishes from
// the open-source build.

const LicenseTabModule = import.meta.env.VITE_AI_FEATURES_AVAILABLE
  ? safeLazy(
      () => import('@ai-images-browser/ai-intelligence'),
      'LicenseTab',
      (mod) => (mod as any).LicenseTab,
    )
  : null;

/** Thin wrapper: reads license state from the Zustand store and passes it
 *  as props to the closed-source LicenseTab component.
 *
 *  Intercepts the onLicenseStateChange callback so that whenever the
 *  license transitions to a valid state, the matching stamp is computed and
 *  stored alongside the state — a premium state without its stamp is read as
 *  no license at all. */
const LicenseSettingsPanel: React.FC = () => {
  const licenseKey = useSettingsStore((s) => s.licenseKey);
  const licenseStatus = useSettingsStore((s) => s.licenseStatus);
  const licenseEmail = useSettingsStore((s) => s.licenseEmail);
  const licenseProduct = useSettingsStore((s) => s.licenseProduct);
  const trialEndsAt = useSettingsStore((s) => s.trialEndsAt);
  const subscriptionCancelled = useSettingsStore((s) => s.subscriptionCancelled);
  const setLicenseState = useSettingsStore((s) => s.setLicenseState);
  const clearLicense = useSettingsStore((s) => s.clearLicense);

  const handleLicenseStateChange = (partial: Partial<{
    licenseKey: string;
    licenseStatus: string;
    licenseEmail: string;
    licensePurchaseDate: string | null;
    licenseLastValidated: number;
    licenseStamp: string;
    licenseProduct: LicenseProduct | null;
    trialEndsAt: number | null;
    subscriptionCancelled: boolean;
  }>) => {
    // When transitioning to a premium status, compute and attach a stamp so
    // the license check can validate the state.
    const status = partial.licenseStatus;
    if (status === 'valid' || status === 'offline-valid') {
      const key = partial.licenseKey ?? licenseKey;
      const ts = partial.licenseLastValidated ?? Date.now();
      // The product is part of the stamped payload because it decides the
      // offline rule. The module always sends it on a premium transition;
      // null (= legacy lifetime semantics) is the safe reading when it
      // doesn't.
      const product = partial.licenseProduct ?? null;
      (partial as Record<string, unknown>).licenseStamp =
        computeLicenseStamp(key, status, ts, product);
    }
    setLicenseState(partial as Record<string, unknown> as Parameters<typeof setLicenseState>[0]);
  };

  if (!import.meta.env.VITE_AI_FEATURES_AVAILABLE || !LicenseTabModule) {
    return null;
  }

  const Inner = LicenseTabModule;
  return (
    <Inner
      licenseKey={licenseKey}
      licenseStatus={licenseStatus}
      licenseEmail={licenseEmail}
      licenseProduct={licenseProduct}
      trialEndsAt={trialEndsAt}
      subscriptionCancelled={subscriptionCancelled}
      onLicenseStateChange={handleLicenseStateChange}
      onClearLicense={clearLicense}
    />
  );
};

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: SettingsTab;
  directories?: Directory[];
  onAddFolder?: () => void;
  onRemoveFolder?: (directoryId: string) => void;
  /**
   * Rename a folder in place (root or excluded subfolder). Resolves after the
   * disk rename + derived-data relocation finish.
   */
  onRenameFolder?: (
    oldFolderPath: string,
    newName: string,
  ) => Promise<{ success: boolean; error?: string }>;
  /** Reprocess Images: wipe derived image data + re-scan + rebuild pipelines. */
  onReprocessImages?: () => Promise<void>;
  /** True while a reprocess run is in flight (spinner + disabled state). */
  reprocessing?: boolean;
}

const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  initialTab = 'general',
  directories = [],
  onAddFolder,
  onRemoveFolder,
  onRenameFolder,
  onReprocessImages,
  reprocessing = false
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);

  const themePreference = useSettingsStore((state) => state.themePreference);
  const setThemePreference = useSettingsStore((state) => state.setThemePreference);
  const displayStarredFirst = useSettingsStore((state) => state.displayStarredFirst);
  const setDisplayStarredFirst = useSettingsStore((state) => state.setDisplayStarredFirst);
  const autoplayVideoPreviews = useSettingsStore((state) => state.autoplayVideoPreviews);
  const setAutoplayVideoPreviews = useSettingsStore((state) => state.setAutoplayVideoPreviews);
  const alwaysShowFilenames = useSettingsStore((state) => state.alwaysShowFilenames);
  const setAlwaysShowFilenames = useSettingsStore((state) => state.setAlwaysShowFilenames);

  // Checkpoint → base model lookup. Its switch and its maintenance actions
  // live in the Base Models tab itself (`CheckpointMappingSection`) — the only
  // thing decided here is whether that tab exists at all.
  const onlineModelLookupAvailable = isBaseModelLookupAvailable();
  const globalAutoWatch = useSettingsStore((state) => state.globalAutoWatch);
  const toggleGlobalAutoWatch = useSettingsStore((state) => state.toggleGlobalAutoWatch);
  const scanSubfolders = useSettingsStore((state) => state.scanSubfolders);
  const sensitiveTags = useSettingsStore((state) => state.sensitiveTags);
  const setSensitiveTags = useSettingsStore((state) => state.setSensitiveTags);
  const blurSensitiveImages = useSettingsStore((state) => state.blurSensitiveImages);
  const setBlurSensitiveImages = useSettingsStore((state) => state.setBlurSensitiveImages);
  const confirmOnDelete = useSettingsStore((state) => state.confirmOnDelete);
  const setConfirmOnDelete = useSettingsStore((state) => state.setConfirmOnDelete);
  const disableAiFallback = useSettingsStore((state) => state.disableAiFallback);
  const setDisableAiFallback = useSettingsStore((state) => state.setDisableAiFallback);

  // GPU preference — one knob for every AI-Intelligence feature (auto-tag,
  // embeddings, semantic search share one WebLLM engine). The readout shows
  // the adapter the worker actually requested (gpu-info → detectedGpuInfo).
  const aiDevicePreference = useSettingsStore((state) => state.aiDevicePreference);
  const setAiDevicePreference = useSettingsStore((state) => state.setAiDevicePreference);
  const aiDeviceTarget = useSettingsStore((state) => state.aiDeviceTarget);
  const setAiDeviceTarget = useSettingsStore((state) => state.setAiDeviceTarget);
  const detectedGpuInfo = useImageStore((state) => state.detectedGpuInfo);
  const detectedGpuDevices = useImageStore((state) => state.detectedGpuDevices);
  // A worker report naming a card outside the main-process list (the adapter
  // a just-loaded model actually used) gets its own line; cards already on
  // the list are shown there with their active marker.
  const inferenceGpu =
    detectedGpuInfo &&
    !detectedGpuDevices.some(
      (d) => d.vendor === detectedGpuInfo.vendor && d.device === detectedGpuInfo.device,
    )
      ? detectedGpuInfo
      : null;

  // The dropdown shows the picked GPU (aiDeviceTarget) while it's still
  // detected; a stale target (card removed) falls back to the effective
  // class hint — the class still steers until the user picks again.
  const targetInList =
    aiDeviceTarget !== 'auto' &&
    detectedGpuDevices.some((d) => gpuDeviceKey(d) === aiDeviceTarget);
  const selectedGpuValue = targetInList ? aiDeviceTarget : aiDevicePreference;

  // One option per detected card (value = gpuDeviceKey → sets aiDeviceTarget).
  const gpuOption = (gpu: GpuDeviceReport) => (
    <option key={gpuDeviceKey(gpu)} value={gpuDeviceKey(gpu)}>
      {gpu.device} ({gpuClassLabel(classifyGpuDevice(gpu))})
    </option>
  );

  // A detected GPU REPLACES its class's generic option — a real card name
  // beats an abstract hint, so a hybrid machine shows its two cards instead
  // of duplicating "prefer discrete" + "prefer integrated". A class with no
  // detected card keeps its generic entry so every class stays reachable;
  // cards whose vendor classifies to 'auto' get their own entry and replace
  // nothing.
  const renderClassOptions = (preference: 'high-performance' | 'low-power') => {
    const cards = detectedGpuDevices.filter((gpu) => classifyGpuDevice(gpu) === preference);
    if (cards.length > 0) return cards.map(gpuOption);
    return (
      <option value={preference}>
        {preference === 'high-performance'
          ? 'High performance — prefer discrete GPU'
          : 'Low power — prefer integrated GPU'}
      </option>
    );
  };

  const handleDevicePreferenceChange = (value: string) => {
    const gpu = detectedGpuDevices.find((d) => gpuDeviceKey(d) === value);
    if (gpu) {
      // A specific detected card → remember it AND map to its class hint
      // (WebGPU cannot target an adapter by name; the class drives the
      // Chromium switch + request-time powerPreference).
      setAiDeviceTarget(value);
      setAiDevicePreference(classifyGpuDevice(gpu));
      return;
    }
    setAiDeviceTarget('auto');
    setAiDevicePreference(value as AiDevicePreference);
  };

  // Model selection (Settings → AI Intelligence): embedding model (semantic
  // search) + auto-tagging chat model. '' = the module's default.
  const aiEmbeddingModel = useSettingsStore((state) => state.aiEmbeddingModel);
  const setAiEmbeddingModel = useSettingsStore((state) => state.setAiEmbeddingModel);
  const aiTagModel = useSettingsStore((state) => state.aiTagModel);
  const setAiTagModel = useSettingsStore((state) => state.setAiTagModel);
  const applySemanticEmbeddingModel = useImageStore((state) => state.applySemanticEmbeddingModel);

  // Runtime gate: the whole AI section is premium-only
  const aiFeaturesEnabled = useAiFeaturesEnabled();

  // Master AI-features toggle: independent persisted pref (raw, no license)
  // — off means no model may load into GPU memory. The section renders
  // license-gated above, so this card stays reachable while master is off.
  const aiMasterEnabled = useAiMasterEnabled();
  const setAiFeaturesEnabled = useSettingsStore((state) => state.setAiFeaturesEnabled);

  // Re-query the main process whenever Settings opens — catches GPU
  // hotplug / driver changes that happened mid-session. The store setter
  // persists the list only when it actually changed, so the dropdown stays
  // current without churning storage.
  useEffect(() => {
    if (!isOpen || !aiFeaturesEnabled) return;
    fetchMainProcessGpuInfo();
  }, [isOpen, aiFeaturesEnabled]);

  // Phase 6 (§9): semantic search settings — status line (indexed count /
  // last error) and Re-index (force → clearIndex + rebuild). The search-bar
  // sparkles toggles RANKING only; INDEXING is unconditional under the AI
  // model-feature gate (it feeds search, vector stacking and Lenses).
  const aiModelFeaturesEnabled = useAiModelFeaturesEnabled();
  const semanticIndexedCount = useImageStore((state) => state.semanticIndexedCount);
  const semanticLastError = useImageStore((state) => state.semanticLastError);
  const semanticIndexProgress = useImageStore((state) => state.semanticIndexProgress);
  const semanticIndexImages = useImageStore((state) => state.semanticIndexImages);

  // Reprocess Images — disabled while ANY processing is in flight (a wipe
  // mid-scan/auto-tag/pipeline would corrupt the run).
  const indexingState = useImageStore((state) => state.indexingState);
  const isAutoTagging = useImageStore((state) => state.isAutoTagging);
  const enrichmentProgress = useImageStore((state) => state.enrichmentProgress);
  const pipelinePhase = useImageStore((state) => state.pipelinePhase);
  const isProcessing = reprocessing || indexingState === 'indexing' || isAutoTagging
    || enrichmentProgress !== null || pipelinePhase !== null || semanticIndexProgress !== null;

  const handleReindexSemantic = () => {
    // Full rebuild: force → coordinator.clearIndex() then Δ-index (all
    // textHashes mismatch after the wipe). Confirm-free; the button is
    // disabled while a run is active.
    void semanticIndexImages({ force: true });
  };

  const [sensitiveTagsInput, setSensitiveTagsInput] = useState('');
  const [cacheFolderPath, setCacheFolderPath] = useState('');
  const [appVersion, setAppVersion] = useState('');

  // Model catalogs from the ai-intelligence module. null = still loading;
  // [] = module absent (the AI section is gated off anyway).
  const [embeddingModelOptions, setEmbeddingModelOptions] = useState<EmbeddingModelOption[] | null>(null);
  const [tagModelOptions, setTagModelOptions] = useState<TagModelOption[] | null>(null);

  useEffect(() => {
    if (!aiFeaturesEnabled) return;
    let cancelled = false;
    void Promise.all([getEmbeddingModelOptions(), getTagModelOptions()]).then(([embeddings, tags]) => {
      if (!cancelled) {
        setEmbeddingModelOptions(embeddings);
        setTagModelOptions(tags);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [aiFeaturesEnabled]);

  // A stale persisted id (older app version) would not match any option —
  // fall back to the catalog default, exactly as the module resolves it.
  const effectiveEmbeddingModel = embeddingModelOptions?.some((o) => o.modelId === aiEmbeddingModel)
    ? aiEmbeddingModel
    : (embeddingModelOptions?.[0]?.modelId ?? '');
  const effectiveTagModel = tagModelOptions?.some((o) => o.modelId === aiTagModel)
    ? aiTagModel
    : (tagModelOptions?.[0]?.modelId ?? '');
  const selectedTagOption = tagModelOptions?.find((o) => o.modelId === effectiveTagModel) ?? null;

  // VRAM tier labels for the auto-tagging model list (optgroups).
  const TAG_TIER_LABELS: Record<string, string> = {
    low: 'Low VRAM',
    mid: 'Mid VRAM',
    high: 'High VRAM',
  };

  const [activeEmojiPicker, setActiveEmojiPicker] = useState<string | null>(null);
  const [emojiCategory, setEmojiCategory] = useState(EMOJI_CATEGORIES[0].name);
  const folderPreferences = useImageStore((state) => state.folderPreferences);
  const setFolderEmoji = useImageStore((state) => state.setFolderEmoji);
  const setFolderScanSubfolders = useImageStore((state) => state.setFolderScanSubfolders);
  const excludedFolders = useImageStore((state) => state.excludedFolders);
  const removeExcludedFolder = useImageStore((state) => state.removeExcludedFolder);
  const clearAutoTags = useImageStore((state) => state.clearAutoTags);
  const reorderDirectories = useImageStore((state) => state.reorderDirectories);

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [renameDialog, setRenameDialog] = useState<{
    path: string;
    busy: boolean;
    error: string | null;
  } | null>(null);

  const handleConfirmRename = async (newName: string) => {
    if (!renameDialog || !onRenameFolder) return;
    setRenameDialog((prev) => (prev ? { ...prev, busy: true, error: null } : prev));
    const result = await onRenameFolder(renameDialog.path, newName);
    if (result.success) {
      setRenameDialog(null);
    } else {
      setRenameDialog((prev) =>
        prev
          ? { ...prev, busy: false, error: result.error || "Failed to rename folder." }
          : prev,
      );
    }
  };

  useEffect(() => {
    const handleClickOutside = () => setActiveEmojiPicker(null);
    if (activeEmojiPicker) {
      window.addEventListener("click", handleClickOutside);
      return () => window.removeEventListener("click", handleClickOutside);
    }
  }, [activeEmojiPicker]);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (isOpen) {
      window.electronAPI?.getDefaultCachePath().then(result => {
        if (result?.success && result.path) {
          // getDefaultCachePath returns the SilkStackCache subfolder;
          // strip one level to show the actual userData directory
          const parts = result.path.replace(/[\\/]+$/, '').split(/[\\/]/);
          parts.pop();
          setCacheFolderPath(parts.join('\\'));
        }
      }).catch(() => {/* silently ignore */});
      
      window.electronAPI?.getAppVersion().then(setAppVersion).catch(() => {});
    }
  }, [isOpen]);

  useEffect(() => {
    setSensitiveTagsInput((sensitiveTags ?? []).join(', '));
  }, [sensitiveTags]);


  const handleClearCache = async () => {
    const confirmed = window.confirm(
      '⚠️ CLEAR ALL CACHE & RESET APP ⚠️\n\n' +
      'This will completely reset the application:\n\n' +
      '🗑️ DATA:\n' +
      '  • Delete all indexed image metadata (IndexedDB)\n' +
      '  • Remove all loaded directories\n' +
      '  • Clear all search filters and selections\n' +
      '  • Delete existing thumbnails (will be regenerated at higher quality)\n\n' +
      '⚙️ SETTINGS & LICENSE:\n' +
      '  • DELETE YOUR LICENSE — the app returns to the unlicensed state;\n' +
      '    premium/AI features stay locked until you re-enter your license key\n' +
      '  • Reset cache location to default\n' +
      '  • Reset auto-update preference\n' +
      '  • Clear all localStorage preferences\n\n' +
      '📁 YOUR FILES ARE SAFE:\n' +
      '  • Image files will NOT be deleted\n' +
      '  • You will need to re-add directories to start fresh indexing\n\n' +
      '🔄 The app will reload automatically after clearing.\n\n' +
      'This action CANNOT be undone. Continue?'
    );

    if (confirmed) {
      try {
        console.log('Starting cache reset...');
        await resetAllCaches();
        // resetAllCaches() will handle the reload automatically
        // The alert will show briefly before the reload
        alert('✅ Cache cleared successfully!\n\nThe app will now reload to complete the reset.');
        onClose();
      } catch (error) {
        console.error('Failed to clear cache:', error);
        alert('❌ Failed to clear cache. Check console for details.');
      }
    }
  };

  const handleClearAutoTags = async () => {
    const confirmed = window.confirm(
      'Clear all auto-generated tags?\n\n' +
      'This will remove all tags that were automatically generated by the AI auto-tagger.\n' +
      'Manually added tags and metadata tags will be preserved.\n\n' +
      'This action CANNOT be undone. Continue?'
    );

    if (confirmed) {
      try {
        await clearAutoTags();
        alert('Auto-generated tags cleared successfully!');
      } catch (error) {
        console.error('Failed to clear auto-tags:', error);
        alert('Failed to clear auto-tags. Check console for details.');
      }
    }
  };

  const handleReprocessImages = async () => {
    const confirmed = window.confirm(
      'REPROCESS ALL IMAGES?\n\n' +
      'KEPT:\n' +
      '  • Favorites and manually-added tags\n' +
      '  • Library folders and folder monitoring settings\n' +
      '  • License and all other settings\n\n' +
      'CLEARED (rebuilt from scratch):\n' +
      '  • Auto-tags, metadata tags and search enrichment (synonyms)\n' +
      '  • Stacks, similarity groups and the semantic search index\n' +
      '  • Metadata caches and thumbnails\n\n' +
      'All library folders will be fully re-scanned now, then reprocessed in sequence:\n' +
      'metadata → stacking → similarity → auto-tagging → semantic search index.\n\n' +
      'This action CANNOT be undone. Continue?'
    );

    if (confirmed && onReprocessImages) {
      await onReprocessImages();
    }
  };

  if (!isOpen) {
    return null;
  }

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[110] flex justify-center items-center p-4 sm:p-6" onClick={onClose}>
      <div 
        className="bg-gray-900 border border-gray-700 text-gray-100 rounded-xl shadow-2xl w-full max-w-4xl h-[80vh] min-h-[500px] max-h-[800px] flex flex-col overflow-hidden" 
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex justify-between items-center px-6 py-4 border-b border-gray-800 bg-gray-900 shrink-0">
          <h2 className="text-xl font-bold tracking-tight">Settings</h2>
          <button onClick={onClose} className="p-2 rounded-full hover:bg-gray-800 text-gray-400 hover:text-gray-100 transition-colors">
            <X size={20} />
          </button>
        </div>

        {/* Content Area */}
        <div className="flex flex-1 overflow-hidden">
          {/* Sidebar Navigation */}
          <div className="w-64 border-r border-gray-800 bg-gray-900/50 p-4 space-y-2 overflow-y-auto shrink-0 flex flex-col">
            <button
              onClick={() => setActiveTab('general')}
              className={`flex items-center space-x-3 px-4 py-3 rounded-lg text-sm font-medium transition-all duration-200 ${activeTab === 'general' ? 'bg-blue-600/20 text-blue-700 dark:text-blue-400' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'}`}
            >
              <Wrench size={18} />
              <span>General</span>
            </button>
            <button
              onClick={() => setActiveTab('folders')}
              className={`flex items-center space-x-3 px-4 py-3 rounded-lg text-sm font-medium transition-all duration-200 ${activeTab === 'folders' ? 'bg-blue-600/20 text-blue-700 dark:text-blue-400' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'}`}
            >
              <FolderOpen size={18} />
              <span>Folders</span>
            </button>
            <button
              onClick={() => setActiveTab('hotkeys')}
              className={`flex items-center space-x-3 px-4 py-3 rounded-lg text-sm font-medium transition-all duration-200 ${activeTab === 'hotkeys' ? 'bg-blue-600/20 text-blue-700 dark:text-blue-400' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'}`}
            >
              <Keyboard size={18} />
              <span>Keyboard Shortcuts</span>
            </button>

            {onlineModelLookupAvailable && (
            <button
              onClick={() => setActiveTab('baseModels')}
              className={`flex items-center space-x-3 px-4 py-3 rounded-lg text-sm font-medium transition-all duration-200 ${activeTab === 'baseModels' ? 'bg-blue-600/20 text-blue-700 dark:text-blue-400' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'}`}
            >
              <Boxes size={18} />
              <span>Base Models</span>
            </button>
            )}

            {aiFeaturesEnabled && (
            <button
              onClick={() => setActiveTab('ai')}
              className={`flex items-center space-x-3 px-4 py-3 rounded-lg text-sm font-medium transition-all duration-200 ${activeTab === 'ai' ? 'bg-blue-600/20 text-blue-700 dark:text-blue-400' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'}`}
            >
              <Cpu size={18} />
              <span>AI Intelligence</span>
            </button>
            )}

            {import.meta.env.VITE_AI_FEATURES_AVAILABLE && (
            <button
              onClick={() => setActiveTab('license')}
              className={`flex items-center space-x-3 px-4 py-3 rounded-lg text-sm font-medium transition-all duration-200 ${activeTab === 'license' ? 'bg-blue-600/20 text-blue-700 dark:text-blue-400' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'}`}
            >
              <ShieldCheck size={18} />
              <span>License</span>
            </button>
            )}

            <button
              onClick={() => setActiveTab('about')}
              className={`flex items-center space-x-3 px-4 py-3 rounded-lg text-sm font-medium transition-all duration-200 ${activeTab === 'about' ? 'bg-blue-600/20 text-blue-700 dark:text-blue-400' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'}`}
            >
              <Info size={18} />
              <span>About</span>
            </button>
          </div>

          {/* Main Content Area */}
          <div className="flex-1 overflow-y-auto bg-gray-800/50 p-6 md:p-8">
            <div className="max-w-2xl mx-auto h-full">
              {activeTab === 'baseModels' && (
                <div className="animate-in fade-in duration-300 pb-8">
                  <CheckpointMappingSection />
                </div>
              )}

              {activeTab === 'general' && (
                <div className="space-y-8 animate-in fade-in duration-300 pb-8">
                  {/* Display */}
                  <section>
                    <h3 className="text-lg font-semibold mb-4 text-gray-200 border-b border-gray-700/50 pb-2">Display</h3>
                    <div className="space-y-3">
                      <div className="flex items-start justify-between bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                        <div className="pr-6">
                          <p className="text-sm font-medium text-gray-200">Theme</p>
                          <p className="text-sm text-gray-400 mt-1 leading-relaxed">
                            Follow your system's appearance, or keep SilkStack in Light or Dark mode regardless of the system setting.
                          </p>
                        </div>
                        <div
                          className="inline-flex items-center gap-1 shrink-0 mt-0.5"
                          role="group"
                          aria-label="Theme"
                          data-testid="theme-preference-group"
                        >
                          {THEME_PREFERENCES.map((preference) => {
                            const active = themePreference === preference;
                            return (
                              <button
                                key={preference}
                                type="button"
                                onClick={() => setThemePreference(preference)}
                                aria-pressed={active}
                                data-testid={`theme-preference-${preference}`}
                                className={`px-3 py-1.5 text-sm font-medium rounded-lg border transition-colors ${
                                  active
                                    ? 'bg-blue-500/15 border-blue-500/40 text-blue-700 dark:text-blue-300'
                                    : 'bg-gray-800/50 border-gray-700/60 text-gray-400 hover:bg-gray-700/60 hover:text-gray-200'
                                }`}
                              >
                                {THEME_PREFERENCE_LABELS[preference]}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="flex items-start justify-between bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                        <div className="pr-6">
                          <p className="text-sm font-medium text-gray-200">Display Starred images first</p>
                          <p className="text-sm text-gray-400 mt-1 leading-relaxed">
                            Always arrange starred (favorite) images at the beginning of the grid, sorting them according to the active sort order separately.
                          </p>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-1">
                          <input
                            type="checkbox"
                            checked={displayStarredFirst}
                            onChange={(event) => {
                              setDisplayStarredFirst(event.target.checked);
                              useImageStore.getState().filterAndSortImages();
                            }}
                            className="sr-only peer"
                          />
                          <div className="w-11 h-6 bg-gray-700 rounded-full peer peer-focus:ring-2 peer-focus:ring-blue-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-500"></div>
                        </label>
                      </div>

                      <div className="flex items-start justify-between bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                        <div className="pr-6">
                          <p className="text-sm font-medium text-gray-200">Confirm before deleting</p>
                          <p className="text-sm text-gray-400 mt-1 leading-relaxed">
                            Show a confirmation prompt before deleting an image.
                          </p>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-1">
                          <input
                            type="checkbox"
                            checked={confirmOnDelete}
                            onChange={(event) => setConfirmOnDelete(event.target.checked)}
                            className="sr-only peer"
                          />
                          <div className="w-11 h-6 bg-gray-700 rounded-full peer peer-focus:ring-2 peer-focus:ring-blue-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-500"></div>
                        </label>
                      </div>

                      <div className="flex items-start justify-between bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                        <div className="pr-6">
                          <p className="text-sm font-medium text-gray-200">Always show file names</p>
                          <p className="text-sm text-gray-400 mt-1 leading-relaxed">
                            Keep each image's file name visible at the bottom of its card, in the grid and in stack views, instead of showing it only while the card is hovered.
                          </p>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-1">
                          <input
                            type="checkbox"
                            checked={alwaysShowFilenames}
                            onChange={(event) => setAlwaysShowFilenames(event.target.checked)}
                            className="sr-only peer"
                          />
                          <div className="w-11 h-6 bg-gray-700 rounded-full peer peer-focus:ring-2 peer-focus:ring-blue-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-500"></div>
                        </label>
                      </div>

                      <div className="flex items-start justify-between bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                        <div className="pr-6">
                          <p className="text-sm font-medium text-gray-200">Preview videos on hover</p>
                          <p className="text-sm text-gray-400 mt-1 leading-relaxed">
                            Play a muted preview of videos and animated GIFs while the pointer rests on a card in the grid, list and stack views. Turn this off if hovering feels heavy on large libraries.
                          </p>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-1">
                          <input
                            type="checkbox"
                            checked={autoplayVideoPreviews}
                            onChange={(event) => setAutoplayVideoPreviews(event.target.checked)}
                            className="sr-only peer"
                          />
                          <div className="w-11 h-6 bg-gray-700 rounded-full peer peer-focus:ring-2 peer-focus:ring-blue-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-500"></div>
                        </label>
                      </div>
                    </div>
                  </section>

                  {/* Content Filtering */}
                  <section>
                    <h3 className="text-lg font-semibold mb-4 text-gray-200 border-b border-gray-700/50 pb-2">Content Filtering</h3>
                    <div className="space-y-4">
                      <div className="bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                        <label className="text-sm font-medium text-gray-200 block mb-1">Sensitive tags</label>
                        <p className="text-sm text-gray-400 mb-4 leading-relaxed">
                          Comma-separated tags that should be hidden or blurred (e.g., nsfw, private, hidden).
                        </p>
                        <input
                          type="text"
                          value={sensitiveTagsInput}
                          onChange={(event) => {
                            const nextValue = event.target.value;
                            setSensitiveTagsInput(nextValue);
                            const parsedTags = nextValue
                              .split(',')
                              .map(tag => tag.trim().toLowerCase())
                              .filter(Boolean);
                            setSensitiveTags(parsedTags);
                          }}
                          placeholder="nsfw, private, hidden"
                          className="w-full bg-gray-950 border border-gray-700 rounded-lg px-4 py-2.5 text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 transition-colors"
                        />
                      </div>

                      <div className="flex items-start justify-between bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                        <div className="pr-6">
                          <p className="text-sm font-medium text-gray-200">Blur sensitive images instead of hiding</p>
                          <p className="text-sm text-gray-400 mt-1 leading-relaxed">
                            If enabled, sensitive images will be shown with a strong blur effect. If disabled, they will be completely removed from the grid.
                          </p>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-1">
                          <input
                            type="checkbox"
                            checked={blurSensitiveImages}
                            onChange={(event) => setBlurSensitiveImages(event.target.checked)}
                            className="sr-only peer"
                          />
                          <div className="w-11 h-6 bg-gray-700 rounded-full peer peer-focus:ring-2 peer-focus:ring-blue-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-500"></div>
                        </label>
                      </div>
                    </div>
                  </section>

                  {/* Cache Management */}
                  <section>
                    <h3 className="text-lg font-semibold mb-4 text-gray-200 border-b border-gray-700/50 pb-2">Cache Management</h3>
                    <div className="bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm">
                      <p className="text-sm text-gray-300 mb-4 leading-relaxed">
                        Clear all cached image metadata and app settings. Use this if you encounter issues or want to start fresh.
                        This will delete indexed metadata but keep your image files intact.
                      </p>
                      <div className="flex flex-wrap gap-3 mb-4">
                        <button
                          onClick={handleClearAutoTags}
                          className="bg-cyan-500/10 text-cyan-700 dark:text-cyan-400 hover:bg-cyan-500 hover:text-white border border-cyan-500/20 hover:border-cyan-500 px-5 py-2.5 rounded-lg text-sm font-medium transition-colors flex items-center gap-2"
                        >
                          <Tag size={16} />
                          Clear Auto-Tags
                        </button>
                        <button
                          onClick={handleReprocessImages}
                          disabled={isProcessing}
                          title={isProcessing ? 'Wait for the current operation to finish' : undefined}
                          className="bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500 hover:text-white border border-amber-500/20 hover:border-amber-500 px-5 py-2.5 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-amber-500/10 disabled:hover:text-amber-700 dark:disabled:hover:text-amber-400"
                        >
                          <RefreshCw size={16} className={reprocessing ? 'animate-spin' : ''} />
                          Reprocess Images
                        </button>
                        <button
                          onClick={handleClearCache}
                          className="bg-red-500/10 text-red-700 dark:text-red-400 hover:bg-red-500 hover:text-white border border-red-500/20 hover:border-red-500 px-5 py-2.5 rounded-lg text-sm font-medium transition-colors flex items-center gap-2"
                        >
                          <Trash2 size={16} />
                          Clear All Cache
                        </button>
                      </div>
                      
                      {cacheFolderPath && (
                        <div className="bg-gray-950 p-3 rounded-lg border border-gray-800">
                          <p className="text-xs text-gray-500 mb-1.5 uppercase tracking-wider font-semibold">Cache Location</p>
                          <div
                            className="text-xs text-gray-400 font-mono break-all select-all flex items-center gap-2"
                            title="Click to select all, then copy"
                          >
                            <FolderOpen size={14} className="shrink-0 text-gray-500" />
                            {cacheFolderPath}
                          </div>
                        </div>
                      )}
                    </div>
                  </section>
                </div>
              )}

              {activeTab === 'ai' && (
                <div className="space-y-8 animate-in fade-in duration-300 pb-8">
                  {/* AI Intelligence — one place for every AI setting. Ordered
                      for the common workflow: master switch, GPU steering (one
                      knob for ALL AI features — auto-tagging, embeddings, and
                      semantic search share one WebLLM engine), then the two
                      auto-tag cards (LLM fallback policy, tag model), then the
                      semantic-search card (embedding model + the Re-index
                      lever — semantic search itself is switched from the
                      search bar's sparkles), and finally the shared model
                      cache. Premium-gated as a whole: without the module or a
                      license there is nothing to configure. */}
                  {aiFeaturesEnabled && (
                  <>
                  <section>
                    <h3 className="text-lg font-semibold mb-4 text-gray-200 border-b border-gray-700/50 pb-2">AI Intelligence</h3>
                    <div className="space-y-4">

                      {/* Master switch for ALL model-loading AI features.
                          Off = no WebLLM model loads into GPU memory (auto-tag
                          and semantic search disabled). Independent persisted
                          pref so no other toggle can trigger a model load.
                          Stacking is rule-based and unaffected. */}
                      <div className="flex items-start justify-between bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                        <div className="pr-6">
                          <p className="text-sm font-medium text-gray-200">Enable AI features</p>
                          <p className="text-sm text-gray-400 mt-1 leading-relaxed">
                            Master switch for auto-tagging and semantic search. When off, no model is loaded into GPU memory. AI stacking (Stacks view) is rule-based and keeps working.
                          </p>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-1">
                          <input
                            type="checkbox"
                            checked={aiMasterEnabled}
                            onChange={(event) => setAiFeaturesEnabled(event.target.checked)}
                            className="sr-only peer"
                            data-testid="ai-master-toggle-checkbox"
                          />
                          <div className="w-11 h-6 bg-gray-700 rounded-full peer peer-focus:ring-2 peer-focus:ring-blue-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-500"></div>
                        </label>
                      </div>

                      <div className="bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                        <label htmlFor="ai-device-preference" className="text-sm font-medium text-gray-200 block mb-1">
                          GPU for AI models
                        </label>
                        <p className="text-sm text-gray-400 mb-4 leading-relaxed">
                          Steers which GPU Chromium uses for all AI-Intelligence features — auto-tagging, embeddings, and semantic search share one WebLLM engine.
                        </p>
                        <select
                          id="ai-device-preference"
                          data-testid="ai-device-preference-select"
                          value={selectedGpuValue}
                          onChange={(event) => handleDevicePreferenceChange(event.target.value)}
                          className="bg-gray-700 text-gray-200 border border-gray-600 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 hover:bg-gray-600 transition-colors cursor-pointer"
                        >
                          <option value="auto">Auto (browser default)</option>
                          {renderClassOptions('high-performance')}
                          {renderClassOptions('low-power')}
                          {detectedGpuDevices
                            .filter((gpu) => classifyGpuDevice(gpu) === 'auto')
                            .map(gpuOption)}
                          <option value="software">Software rendering (SwiftShader, for debugging)</option>
                        </select>
                        {detectedGpuDevices.length > 0 ? (
                          <div data-testid="detected-gpu-readout" className="text-xs text-gray-500 mt-3 space-y-0.5">
                            <p className="font-medium text-gray-400">Detected GPUs</p>
                            {detectedGpuDevices.map((gpu) => (
                              <p key={`${gpu.vendor}|${gpu.device}`} className={gpu.active ? 'text-gray-300' : undefined}>
                                {gpu.vendor} — {gpu.device}
                                {gpu.active && <span className="text-emerald-700 dark:text-emerald-400"> (active)</span>}
                              </p>
                            ))}
                            {inferenceGpu && (
                              <p className="text-gray-400">
                                Inference GPU (last model load): {inferenceGpu.vendor} — {inferenceGpu.device}
                              </p>
                            )}
                            <p className="text-gray-600">
                              '(active)' is the adapter Chromium's GPU process uses for AI features.
                            </p>
                          </div>
                        ) : detectedGpuInfo?.vendor && detectedGpuInfo.device ? (
                          <p className="text-xs text-gray-500 mt-3">
                            Detected GPU: {detectedGpuInfo.vendor} — {detectedGpuInfo.device}
                          </p>
                        ) : (
                          <p className="text-xs text-gray-500 mt-3">
                            Detected GPU: not reported yet
                          </p>
                        )}
                        <p className="text-xs text-gray-600 mt-1">
                          High/low power re-steer the GPU at app start — restart for the full effect (the request-time
                          preference is re-applied at each model load).
                        </p>
                      </div>

                      <div className="flex items-start justify-between bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                        <div className="pr-6">
                          <p className="text-sm font-medium text-gray-200">Disable AI fallback for auto-tagging</p>
                          <p className="text-sm text-gray-400 mt-1 leading-relaxed">
                            If enabled, auto-tagging will only use AI models (Llama 3.2 3B via WebLLM). Rule-based extraction will not be used as a fallback. Useful for testing or when you want consistent AI-quality tags.
                          </p>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-1">
                          <input
                            type="checkbox"
                            checked={disableAiFallback}
                            onChange={(event) => setDisableAiFallback(event.target.checked)}
                            className="sr-only peer"
                          />
                          <div className="w-11 h-6 bg-gray-700 rounded-full peer peer-focus:ring-2 peer-focus:ring-blue-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-500"></div>
                        </label>
                      </div>

                      <div className="bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                        <label htmlFor="ai-tag-model" className="text-sm font-medium text-gray-200 block mb-1">
                          Choose Auto Tag and Caption Model
                        </label>
                        <p className="text-sm text-gray-400 mb-4 leading-relaxed">
                          Choose the model used to generate tags when you run auto-tagging and to generate LoRA captions for photos in Albums. Vision-capable models are required for image captioning. The worker stays resident between runs — switching models here applies on the next run. Use the footer eject to unload it early.
                        </p>
                        {tagModelOptions === null ? (
                          <select disabled data-testid="ai-tag-model-select" className="bg-gray-700/50 text-gray-400 border border-gray-700 rounded-lg px-3 py-1.5 text-sm cursor-not-allowed">
                            <option>Loading models…</option>
                          </select>
                        ) : tagModelOptions.length === 0 ? (
                          <p className="text-sm text-gray-500">No models available — the AI module is not installed.</p>
                        ) : (
                          <select
                            id="ai-tag-model"
                            data-testid="ai-tag-model-select"
                            value={effectiveTagModel}
                            onChange={(event) => setAiTagModel(event.target.value)}
                            className="bg-gray-700 text-gray-200 border border-gray-600 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 hover:bg-gray-600 transition-colors cursor-pointer"
                          >
                            {(['low', 'mid', 'high'] as const).map((tier) => {
                              const tierOptions = tagModelOptions.filter((option) => option.tier === tier);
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
                            })}
                          </select>
                        )}
                        {selectedTagOption && (
                          <p className="text-xs text-gray-500 mt-2">
                            Capabilities:{' '}
                            <span className="text-gray-400">
                              {formatTagModelCapabilities(selectedTagOption.capabilities)}
                            </span>
                          </p>
                        )}
                        <p className="text-xs text-gray-600 mt-1">
                          Larger chat models give richer tags but load alongside the embedding model — leave VRAM headroom for both.
                        </p>
                      </div>

                      <div className="bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                        <label htmlFor="ai-embedding-model" className="text-sm font-medium text-gray-200 block mb-1">
                          Semantic embedding model
                        </label>
                        <p className="text-sm text-gray-400 mb-4 leading-relaxed">
                          Powers natural-language search over the library — switch it on with the sparkles button in the search bar. Switching models immediately rebuilds the index — a full re-embed with progress and cancel (images stay keyword-searchable while it runs).
                        </p>
                        {embeddingModelOptions === null ? (
                          <select disabled data-testid="ai-embedding-model-select" className="bg-gray-700/50 text-gray-400 border border-gray-700 rounded-lg px-3 py-1.5 text-sm cursor-not-allowed">
                            <option>Loading models…</option>
                          </select>
                        ) : embeddingModelOptions.length === 0 ? (
                          <p className="text-sm text-gray-500">No models available — the AI module is not installed.</p>
                        ) : (
                          <select
                            id="ai-embedding-model"
                            data-testid="ai-embedding-model-select"
                            value={effectiveEmbeddingModel}
                            onChange={(event) => void applySemanticEmbeddingModel(event.target.value)}
                            className="bg-gray-700 text-gray-200 border border-gray-600 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 hover:bg-gray-600 transition-colors cursor-pointer"
                          >
                            {embeddingModelOptions.map((option) => (
                              <option key={option.modelId} value={option.modelId}>
                                {option.label} · {option.vram}
                              </option>
                            ))}
                          </select>
                        )}
                        <p className="text-xs text-gray-600 mt-1">
                          Heavier variants embed more accurately but need more VRAM. {effectiveEmbeddingModel ? 'The index rebuild happens automatically — watch the footer progress.' : ''}
                        </p>
                        {/* The manual rebuild lever, beside the model that
                            owns the index. Gated on the AI model features
                            (master ∧ license ∧ module), NOT on the search
                            ranking toggle — indexing runs regardless of it. */}
                        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1">
                          <button
                            onClick={handleReindexSemantic}
                            disabled={semanticIndexProgress !== null || !aiModelFeaturesEnabled}
                            title={aiModelFeaturesEnabled ? undefined : 'AI model features are disabled — enable them (and a valid license) first'}
                            className="inline-flex items-center gap-2 bg-purple-500/10 text-purple-700 dark:text-purple-400 hover:bg-purple-500 hover:text-white border border-purple-500/20 hover:border-purple-500 px-5 py-2.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-purple-500/10 disabled:hover:text-purple-700 dark:disabled:hover:text-purple-400"
                          >
                            <RefreshCw size={16} className={semanticIndexProgress !== null ? 'animate-spin' : ''} />
                            Re-index library
                          </button>
                          {semanticLastError ? (
                            <p className="text-xs text-red-700 dark:text-red-400">Last error: {semanticLastError}</p>
                          ) : semanticIndexedCount > 0 ? (
                            <p className="text-xs text-gray-500">{semanticIndexedCount} images indexed</p>
                          ) : null}
                        </div>
                      </div>

                    </div>
                  </section>

                  <AiModelCacheSection />
                  <PromptCacheSection />
                  </>
                  )}
                </div>
              )}

              {activeTab === 'folders' && (() => {
                const renderEmojiPicker = (path: string) => {
                  const categories = EMOJI_CATEGORIES;
                  const currentCategory =
                    categories.find((c) => c.name === emojiCategory) || categories[0];

                  return (
                    <div
                      className="absolute right-12 top-2 mt-8 bg-gray-900 border border-gray-700 rounded-lg shadow-2xl z-[100] w-64 overflow-hidden flex flex-col"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {/* Categories Tab */}
                      <div className="flex border-b border-gray-800 overflow-x-auto scrollbar-hide bg-gray-800/50">
                        {categories.map((cat) => (
                          <button
                            key={cat.name}
                            onClick={() => setEmojiCategory(cat.name)}
                            className={`px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors ${
                              emojiCategory === cat.name
                                ? "text-blue-700 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400 bg-gray-800"
                                : "text-gray-400 hover:text-gray-200 hover:bg-gray-800/50"
                            }`}
                          >
                            {cat.name}
                          </button>
                        ))}
                      </div>

                      {/* Emoji Grid */}
                      <div className="p-2 grid grid-cols-6 gap-1 h-48 overflow-y-auto scrollbar-thin scrollbar-thumb-gray-700">
                        <button
                          onClick={() => {
                            setFolderEmoji(path, undefined);
                            setActiveEmojiPicker(null);
                          }}
                          className="col-span-6 py-1.5 mb-1 text-[10px] text-gray-400 hover:text-red-700 dark:hover:text-red-300 hover:bg-red-500/20 rounded transition-colors border border-dashed border-gray-700"
                        >
                          Clear Emoji
                        </button>
                        {currentCategory.emojis.map((emoji) => (
                          <button
                            key={emoji}
                            onClick={() => {
                              setFolderEmoji(path, emoji);
                              setActiveEmojiPicker(null);
                            }}
                            className="w-8 h-8 flex items-center justify-center rounded hover:bg-gray-800 hover:scale-110 transition-all text-lg"
                          >
                            {emoji}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                };

                return (
                <div className="space-y-8 animate-in fade-in duration-300 pb-8 h-full flex flex-col">
                  {/* File Monitoring */}
                  <section className="shrink-0">
                    <h3 className="text-lg font-semibold mb-4 text-gray-200 border-b border-gray-700/50 pb-2">File Monitoring</h3>
                    <div className="flex items-start justify-between bg-gray-900/80 p-5 rounded-xl border border-gray-700/50 shadow-sm transition-all hover:border-gray-600">
                      <div className="pr-6">
                        <p className="text-sm font-medium text-gray-200">Monitor changes in real-time</p>
                        <p className="text-sm text-gray-400 mt-1 leading-relaxed">
                          Automatically watch directories for new or modified images. Disable this if you have very large folders or a slower PC.
                        </p>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-1">
                        <input
                          type="checkbox"
                          checked={globalAutoWatch}
                          onChange={toggleGlobalAutoWatch}
                          className="sr-only peer"
                        />
                        <div className="w-11 h-6 bg-gray-700 rounded-full peer peer-focus:ring-2 peer-focus:ring-blue-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-500"></div>
                      </label>
                    </div>
                  </section>

                  <section className="flex flex-col flex-1 min-h-0">
                    <div className="flex justify-between items-center mb-4 border-b border-gray-700/50 pb-2">
                      <h3 className="text-lg font-semibold text-gray-200">Manage Folders</h3>
                      <button
                        onClick={onAddFolder}
                        className="bg-blue-600/20 text-blue-700 dark:text-blue-400 hover:bg-blue-600 hover:text-white px-3 py-1.5 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 border border-blue-500/20 hover:border-blue-500"
                      >
                        <FolderOpen size={16} />
                        Add Folder
                      </button>
                    </div>

                    <div className="bg-gray-900/80 rounded-xl border border-gray-700/50 shadow-sm flex-1 overflow-y-auto mb-6 p-2">
                       {directories.length === 0 ? (
                         <div className="h-full flex items-center justify-center text-gray-500 text-sm py-10">
                           No folders added yet
                         </div>
                       ) : (
                         <div className="space-y-1">
                             {directories.map((dir, index) => (
                              <div
                                key={dir.id}
                                draggable
                                onDragStart={(e) => {
                                  setDragIndex(index);
                                  e.dataTransfer.effectAllowed = 'move';
                                  e.dataTransfer.setData('text/plain', dir.id);
                                  (e.currentTarget as HTMLElement).style.opacity = '0.4';
                                }}
                                onDragEnd={(e) => {
                                  setDragIndex(null);
                                  setDragOverIndex(null);
                                  (e.currentTarget as HTMLElement).style.opacity = '1';
                                }}
                                onDragOver={(e) => {
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = 'move';
                                  if (dragIndex !== null && dragIndex !== index) {
                                    setDragOverIndex(index);
                                  }
                                }}
                                onDragLeave={() => {
                                  setDragOverIndex(null);
                                }}
                                onDrop={(e) => {
                                  e.preventDefault();
                                  if (dragIndex !== null && dragIndex !== index) {
                                    const newOrder = [...directories.map(d => d.id)];
                                    const [movedId] = newOrder.splice(dragIndex, 1);
                                    newOrder.splice(index, 0, movedId);
                                    reorderDirectories(newOrder);
                                  }
                                  setDragIndex(null);
                                  setDragOverIndex(null);
                                }}
                                onContextMenu={(e) => {
                                  if (!onRenameFolder) return;
                                  e.preventDefault();
                                  setRenameDialog({ path: dir.path, busy: false, error: null });
                                }}
                                className={`flex items-center justify-between p-3 rounded-lg hover:bg-gray-800/50 group border transition-colors bg-gray-800/30 relative ${
                                  dragOverIndex === index
                                    ? 'border-blue-500/50 bg-blue-500/10'
                                    : 'border-transparent hover:border-gray-700/50'
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0 pr-2">
                                  <div
                                    className="p-0.5 rounded cursor-grab active:cursor-grabbing text-gray-500 hover:text-gray-300 hover:bg-gray-700/50 transition-colors shrink-0"
                                    title="Drag to reorder"
                                  >
                                    <GripVertical size={16} />
                                  </div>
                                  <div className="p-2 bg-gray-900 rounded-lg shrink-0 border border-gray-700/50">
                                    {folderPreferences.get(normalizePath(dir.path))?.emoji ? (
                                      <span className="w-4 h-4 flex items-center justify-center text-sm">
                                        {folderPreferences.get(normalizePath(dir.path))?.emoji}
                                      </span>
                                    ) : (
                                      <FolderOpen size={16} className={dir.isConnected === false ? "text-gray-600" : (dir.visible === false ? "text-gray-500" : "text-blue-700 dark:text-blue-400")} />
                                    )}
                                  </div>
                                  <div className="min-w-0 flex flex-col">
                                     <span className={`text-sm font-medium truncate ${dir.isConnected === false ? "text-gray-500" : "text-gray-200"}`}>{dir.name}</span>
                                     <span className="text-xs text-gray-500 truncate">{dir.path}</span>
                                  </div>
                                  {dir.isConnected === false && (
                                    <span className="ml-2 px-2 py-0.5 rounded text-[10px] font-medium bg-red-500/10 text-red-700 dark:text-red-400 border border-red-500/20 shrink-0">Offline</span>
                                  )}
                                </div>
                                <div className="flex items-center gap-4 shrink-0">
                                  <label className="flex items-center gap-2 cursor-pointer px-2 py-1 rounded-md hover:bg-gray-800/80 transition-colors" title="Scan subfolders">
                                    <span className="text-xs text-gray-400 font-medium select-none">Subfolders</span>
                                    <div className="relative inline-flex items-center">
                                      <input
                                        type="checkbox"
                                        checked={folderPreferences.get(normalizePath(dir.path))?.scanSubfolders ?? scanSubfolders}
                                        onChange={(e) => setFolderScanSubfolders(dir.path, e.target.checked)}
                                        className="sr-only peer"
                                      />
                                      <div className="w-8 h-4 bg-gray-700/80 rounded-full peer peer-focus:ring-2 peer-focus:ring-blue-500/50 peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-gray-300 peer-checked:after:bg-white after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-blue-500 shadow-inner group-hover:bg-gray-600"></div>
                                    </div>
                                  </label>

                                  <div className="flex items-center gap-2">
                                    <button
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setActiveEmojiPicker(
                                          activeEmojiPicker === dir.path ? null : dir.path,
                                        );
                                      }}
                                      className={`p-1.5 rounded-md transition-colors ${
                                        activeEmojiPicker === dir.path
                                          ? "text-blue-700 dark:text-blue-400 bg-gray-700"
                                          : "text-gray-500 hover:text-gray-100 hover:bg-gray-700/50"
                                      }`}
                                      title="Set folder emoji"
                                    >
                                      <Smile size={16} />
                                    </button>
                                    {activeEmojiPicker === dir.path &&
                                      renderEmojiPicker(dir.path)}

                                    {onRenameFolder && (
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setRenameDialog({ path: dir.path, busy: false, error: null });
                                        }}
                                        className="p-1.5 text-gray-500 hover:text-gray-100 hover:bg-gray-700/50 rounded-md transition-colors"
                                        title="Rename folder"
                                      >
                                        <Pencil size={16} />
                                      </button>
                                    )}

                                    {onRemoveFolder && (
                                      <button
                                        onClick={() => {
                                          if (window.confirm(`Are you sure you want to remove '${dir.name}' from the library? Files will not be deleted.`)) {
                                            onRemoveFolder(dir.id);
                                          }
                                        }}
                                        className="p-1.5 text-gray-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 rounded-md transition-colors"
                                        title="Remove from library"
                                      >
                                        <Trash2 size={16} />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </div>
                           ))}
                         </div>
                       )}
                    </div>

                  </section>

                  {excludedFolders && excludedFolders.size > 0 && (
                    <section className="flex flex-col min-h-0 shrink-0 max-h-64">
                      <div className="flex justify-between items-center mb-4 border-b border-gray-700/50 pb-2">
                        <h3 className="text-lg font-semibold text-gray-200">Excluded Folders</h3>
                      </div>
                      <div className="bg-gray-900/80 rounded-xl border border-gray-700/50 shadow-sm overflow-y-auto p-2">
                        <div className="space-y-2">
                          {Array.from(excludedFolders).map((folderPath) => (
                            <div
                              key={folderPath}
                              onContextMenu={(e) => {
                                if (!onRenameFolder) return;
                                e.preventDefault();
                                setRenameDialog({ path: folderPath, busy: false, error: null });
                              }}
                              className="flex items-center justify-between p-3 rounded-lg hover:bg-gray-800/50 group border border-transparent hover:border-gray-700/50 transition-colors bg-gray-800/30"
                            >
                              <div className="flex items-center gap-3 min-w-0 pr-4">
                                <div className="p-2 bg-gray-900 rounded-lg shrink-0 border border-gray-700/50">
                                  <FolderOpen size={16} className="text-gray-500" />
                                </div>
                                <div className="min-w-0 flex flex-col">
                                  <span className="text-sm font-medium truncate text-gray-400">{folderPath.split(/[/\\]/).pop()}</span>
                                  <span className="text-xs text-gray-500 truncate">{folderPath}</span>
                                </div>
                              </div>
                              <div className="flex items-center gap-1">
                                {onRenameFolder && (
                                  <button
                                    onClick={() =>
                                      setRenameDialog({ path: folderPath, busy: false, error: null })
                                    }
                                    className="p-1.5 text-gray-500 hover:text-gray-100 hover:bg-gray-700/50 rounded-md transition-colors"
                                    title="Rename folder"
                                  >
                                    <Pencil size={16} />
                                  </button>
                                )}
                                <button
                                  onClick={() => removeExcludedFolder(folderPath)}
                                  className="p-1.5 text-gray-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-500/10 rounded-md transition-colors"
                                  title="Remove from exclusions"
                                >
                                  <X size={16} />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </section>
                  )}
                </div>
                );
              })()}

              {activeTab === 'hotkeys' && (
                <div className="animate-in fade-in duration-300 h-full pb-8">
                  <h3 className="text-lg font-semibold mb-6 text-gray-200 border-b border-gray-700/50 pb-2">Keyboard Shortcuts</h3>
                  <HotkeySettings />
                </div>
              )}



              {activeTab === 'license' && (
                import.meta.env.VITE_AI_FEATURES_AVAILABLE
                  ? <LicenseSettingsPanel />
                  : null
              )}



              {activeTab === 'about' && (
                // Two layouts in one card. Tall windows get the full card
                // (~475px, with three highlight tiles); short windows drop the
                // tiles and tighten spacing so the tab never scrolls, even at
                // the app's 800×600 minimum. The 80vh modal caps at 800px,
                // leaving ~610px for the card when maximised.
                <div className="flex min-h-full flex-col items-center justify-center py-2 [@media(max-height:859px)]:py-1 animate-in fade-in duration-300">
                  <div className="about-card relative w-full max-w-xl overflow-hidden rounded-2xl border border-gray-700/60 bg-gray-900/70 shadow-xl backdrop-blur-sm [@media(max-height:859px)]:max-w-lg">
                    {/* Ambient layers — all decorative, behind the content.
                        The aurora sets the colour wash; the silk canvas draws
                        animated threads that part around the pointer. */}
                    <div aria-hidden="true" className="about-aurora">
                      <span className="about-aurora__blob about-aurora__blob--a" />
                      <span className="about-aurora__blob about-aurora__blob--b" />
                      <span className="about-aurora__blob about-aurora__blob--c" />
                    </div>
                    <AboutSilkCanvas />

                    <div className="relative z-10 p-7 [@media(max-height:859px)]:p-6">
                      {/* Hero: brand mark, product name, tagline, version */}
                      <div className="flex items-center gap-5 [@media(max-height:859px)]:gap-4">
                        <img
                          src="./logo1.png"
                          alt="SilkStack logo"
                          className="h-[88px] w-[88px] shrink-0 rounded-2xl object-contain shadow-lg ring-1 ring-black/10 [@media(max-height:859px)]:h-[72px] [@media(max-height:859px)]:w-[72px]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                            <h3 className="text-2xl font-bold tracking-tight text-gray-50 [@media(max-height:859px)]:text-xl">SilkStack</h3>
                            <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-gray-500">
                              Image Browser
                            </span>
                          </div>
                          <p className="mt-2 text-sm leading-relaxed text-gray-400 [@media(max-height:859px)]:mt-1.5">
                            A privacy-first browser for AI-generated images.
                          </p>
                          <span className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-gray-700/60 bg-gray-800/70 px-2.5 py-0.5 text-[11px] font-medium text-gray-400">
                            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                            Version {appVersion}
                          </span>
                        </div>
                      </div>

                      {/* Highlights — tall windows only */}
                      <div className="mt-6 grid grid-cols-3 gap-3 [@media(max-height:859px)]:hidden">
                        <div className="rounded-xl border border-gray-700/40 bg-gray-900/40 p-3 backdrop-blur-sm">
                          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-500/10 text-accent ring-1 ring-blue-500/20">
                            <HardDrive size={15} />
                          </div>
                          <p className="mt-2.5 text-xs font-semibold text-gray-300">Local &amp; private</p>
                          <p className="mt-1 text-[11px] leading-snug text-gray-400">
                            Your library never leaves this device.
                          </p>
                        </div>
                        <div className="rounded-xl border border-gray-700/40 bg-gray-900/40 p-3 backdrop-blur-sm">
                          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-500/10 text-accent ring-1 ring-blue-500/20">
                            <Search size={15} />
                          </div>
                          <p className="mt-2.5 text-xs font-semibold text-gray-300">Search everything</p>
                          <p className="mt-1 text-[11px] leading-snug text-gray-400">
                            Prompts, models, LoRAs, tags and more.
                          </p>
                        </div>
                        <div className="rounded-xl border border-gray-700/40 bg-gray-900/40 p-3 backdrop-blur-sm">
                          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-500/10 text-accent ring-1 ring-blue-500/20">
                            <FileJson size={15} />
                          </div>
                          <p className="mt-2.5 text-xs font-semibold text-gray-300">Reads AI metadata</p>
                          <p className="mt-1 text-[11px] leading-snug text-gray-400">
                            Every generator format, parsed in place.
                          </p>
                        </div>
                      </div>

                      {/* Actions — fixed blue-600 is intentional: white text
                          stays legible on it in both themes. */}
                      <div className="mt-5 grid grid-cols-2 gap-2.5 [@media(max-height:859px)]:mt-4">
                        <button
                          onClick={() =>
                            window.electronAPI?.openExternal(WEBSITE_URL) ??
                            window.open(WEBSITE_URL, '_blank')
                          }
                          className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
                        >
                          <Globe size={16} />
                          <span>Visit Website</span>
                        </button>
                        <button
                          onClick={() => window.electronAPI?.openExternal('https://github.com/skkut/SilkStack-Image-Browser')}
                          className="inline-flex items-center justify-center gap-2 rounded-xl border border-gray-700 bg-gray-800 px-4 py-2.5 text-sm font-medium text-gray-200 transition-colors hover:border-gray-600 hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
                        >
                          <Github size={16} className="text-gray-400" />
                          <span>View on GitHub</span>
                        </button>
                      </div>

                      {/* MPL-2.0 §3.2(b) executable-form notice — keep visible in every distributed build */}
                      <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-gray-700/50 bg-gray-800/40 px-3.5 py-2.5">
                        <Scale size={14} className="mt-0.5 shrink-0 text-gray-500" />
                        <p className="text-[11px] leading-relaxed text-gray-400">
                          Contains code licensed under the Mozilla Public License 2.0.
                          {' '}Corresponding source:{' '}
                          <button
                            onClick={() =>
                              window.electronAPI?.openExternal(MPL_SOURCE_URL) ??
                              window.open(MPL_SOURCE_URL, '_blank')
                            }
                            className="inline-flex items-center gap-0.5 font-medium text-accent underline decoration-accent/30 underline-offset-2 transition-colors hover:decoration-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-500/50"
                          >
                            mpl-covered-sources
                            <ExternalLink size={10} />
                          </button>
                          .
                        </p>
                      </div>

                      <div className="mt-4 text-center text-[10px] font-medium uppercase tracking-[0.2em] text-gray-500">
                        © {new Date().getFullYear()} skkut
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {renameDialog && onRenameFolder && (
          <RenameFolderDialog
            folderPath={renameDialog.path}
            busy={renameDialog.busy}
            error={renameDialog.error}
            onCancel={() => {
              if (!renameDialog.busy) setRenameDialog(null);
            }}
            onConfirm={handleConfirmRename}
          />
        )}

        {/* Footer */}
        <div className="px-6 py-3 border-t border-gray-800 bg-gray-900 shrink-0 text-center flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs text-gray-500">
            <CheckCircle size={14} className="text-green-600 dark:text-green-500/70" />
            <span>Settings saved automatically</span>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SettingsModal;