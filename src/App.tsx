import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  useImageStore,
  runPipelineRound,
  refreshLensMatches,
  restoreRemovedLensImages,
} from './store/useImageStore';
import { useSettingsStore } from './store/useSettingsStore';
import { resolveDarkMode } from './utils/themePreference';
import { useImageLoader } from './hooks/useImageLoader';
import { useImageSelection } from './hooks/useImageSelection';
import { useBaseModelResolution } from './hooks/useBaseModelResolution';
import { useStackWindowSync } from './hooks/useStackWindowSync';
import { useCollectionWindowSync } from './hooks/useCollectionWindowSync';
import { useHotkeys } from './hooks/useHotkeys';
import { useContextMenu } from './hooks/useContextMenu';
import { Directory, IndexedImage, ImageRelocationMove, type SettingsTab } from './types';
import { X, ArrowLeft, CheckSquare, Copy, ExternalLink, Folder, Layers } from 'lucide-react';

import FolderSelector from './components/FolderSelector';
import ImageGrid from './components/ImageGrid';
import ImageModal from './components/ImageModal';
import Sidebar from './components/Sidebar';
import BrowserCompatibilityWarning from './components/BrowserCompatibilityWarning';

import Toast from './components/Toast';
import SettingsModal from './components/SettingsModal';

import Footer from './components/Footer';
import cacheManager from './services/cacheManager';
import DirectoryList from './components/DirectoryList';
import CommandPalette from './components/CommandPalette';
import HotkeyHelp from './components/HotkeyHelp';
import Stacks from './components/SmartLibrary';
import AlbumsViewWrapper from './components/AlbumsViewWrapper';
import LensesViewWrapper from './components/LensesViewWrapper';
import AddToAlbumDialogWrapper from './components/AddToAlbumDialogWrapper';
import { ModelView } from './components/ModelView';
import GridToolbar from './components/GridToolbar';
import TopMenuBar from './components/TopMenuBar';

import ImageTable from './components/ImageTable';
import SimilarityStackExpandedView from './components/SimilarityStackExpandedViewWrapper';

import { isTextEntryTarget } from './utils/keyboardTarget';
import { normalizePath } from './utils/pathUtils';
import { clearStackingState } from './utils/stackingReset';
import { collectGroupMembers } from './utils/stackGroupKey';
import { libraryStackBackLabel } from './utils/stackBackLabel';
import { partitionWatchedFiles } from './utils/watchedFiles';
import { useAiFeaturesEnabled } from './services/aiFeatureAccess';
import { fetchMainProcessGpuInfo } from './services/mainProcessGpu';
import { revalidateLicenseIfDue } from './services/licenseRevalidation';
import { processingQueue } from './services/processingQueue';
import { buildCacheId, isRelocatedPath } from './services/imageRelocation';
import { renameFolderInLibrary } from './services/folderRenameService';
import { collectDirectoryPaths } from './services/stackWindowService';

export default function App() {
  // Runtime gate: AI features (Stacks view, smart stacking, auto-tag)
  // are visible only when the module exists AND premium is active.
  const aiFeaturesEnabled = useAiFeaturesEnabled();
  // --- Hooks ---
  const { 
    handleSelectFolder, 
    handleUpdateFolder, 
    handleLoadFromStorage, 
    handleRemoveDirectory, 
    loadDirectory, 
    processNewWatchedFiles, 
    processDeletedWatchedFiles 
  } = useImageLoader();
  const { handleImageSelection, handleDeleteSelectedImages, clearSelection } = useImageSelection();

  // Loads the offline checkpoint → base model table and, when the lookup is
  // enabled, resolves whatever is still missing (once per distinct checkpoint,
  // never per image).
  useBaseModelResolution();

  // Pushes re-resolved stack snapshots to popped-out stack windows as the
  // library changes (new images, deletions, favourites).
  useStackWindowSync();
  // Same live-refresh contract for popped-out Album / Lens windows.
  useCollectionWindowSync();

  // Undo (Ctrl+Z / File → Undo): the store restores the last stack snapshot
  // or undeletes files from the OS trash. File undo also needs the affected
  // folders rescanned so the restored images rejoin the library; the store
  // deliberately doesn't own the loader hook, so the refresh happens here.
  const handleUndo = useCallback(async () => {
    const result = await useImageStore.getState().tryUndo();
    if (result.kind !== 'delete' || !result.restoredDirectoryIds?.length) return;
    for (const directoryId of result.restoredDirectoryIds) {
      try {
        await handleUpdateFolder(directoryId);
      } catch (error) {
        console.error(`[Undo] Failed to refresh directory ${directoryId}:`, error);
      }
    }
    if ((result.restoredCount ?? 0) > 0 && (result.failedCount ?? 0) === 0) {
      if (!useImageStore.getState().error) {
        const count = result.restoredCount ?? 0;
        useImageStore.getState().setSuccess(
          count === 1 ? 'Restored the deleted image.' : `Restored ${count} deleted images.`,
        );
      }
    }
  }, [handleUpdateFolder]);

  // --- Zustand Store State (Granular Selectors for Performance) ---
  // Data selectors
  const filteredImages = useImageStore((state) => state.filteredImages);
  const selectionTotalImages = useImageStore((state) => state.selectionTotalImages);
  const selectionDirectoryCount = useImageStore((state) => state.selectionDirectoryCount);
  const directories = useImageStore((state) => state.directories);
  const selectedImages = useImageStore((state) => state.selectedImages);
  const selectedImage = useImageStore((state) => state.selectedImage);
  const clustersCount = useImageStore((state) => state.clusters.length);

  // Right-click context menu — same hook + menu as the grid/table/stacks view.
  // Covers the library tab's stack drill-down (SimilarityStackExpandedView).
  const {
    contextMenu,
    showContextMenu,
    hideContextMenu,
    copyPrompt,
    copyNegativePrompt,
    copySeed,
    copyImage,
    copyModel,
    copyPath,
    showInFolder,
    openWithNativeViewer,
    copyRawMetadata,
    openStackInNewWindow,
    selectAllInStack
  } = useContextMenu();

  const handleContextMenu = useCallback((image: IndexedImage, e: React.MouseEvent) => {
    const directoryPath = directories.find(d => d.id === image.directoryId)?.path;
    // Snapshot what is selected now: the menu is opened once and acts later.
    // Only a right-click *inside* the selection may act on all of it — see
    // useContextMenu's pathTargets. This handler serves the stack drill-down,
    // which shares the library's selection. The guards mirror the `safe*`
    // values below, which are declared too late to be referenced here.
    const candidates = Array.isArray(filteredImages) ? filteredImages : [];
    const selected = selectedImages instanceof Set ? selectedImages : new Set<string>();
    const menuSelection =
      selected.has(image.id) && selected.size > 1
        ? candidates
            .filter((candidate) => selected.has(candidate.id))
            .map((candidate) => ({
              image: candidate,
              directoryPath: directories.find(d => d.id === candidate.directoryId)?.path,
            }))
        : undefined;
    showContextMenu(e, image, directoryPath, menuSelection);
  }, [directories, filteredImages, selectedImages, showContextMenu]);

  // Loading & progress selectors
  const indexingState = useImageStore((state) => state.indexingState);
  const enrichmentProgress = useImageStore((state) => state.enrichmentProgress);

  // Status selectors
  const error = useImageStore((state) => state.error);
  const success = useImageStore((state) => state.success);

  // Filter state selectors
  const searchQuery = useImageStore((state) => state.searchQuery);
  const scanSubfolders = useImageStore((state) => state.scanSubfolders);
  const excludedFolders = useImageStore((state) => state.excludedFolders);
  const availableModels = useImageStore((state) => state.availableModels);
  const availableBaseModels = useImageStore((state) => state.availableBaseModels);
  const availableLoras = useImageStore((state) => state.availableLoras);
  const availableSchedulers = useImageStore((state) => state.availableSchedulers);
  const availableDimensions = useImageStore((state) => state.availableDimensions);
  const availableAspectRatios = useImageStore((state) => state.availableAspectRatios);
  const selectedModels = useImageStore((state) => state.selectedModels);
  const selectedBaseModels = useImageStore((state) => state.selectedBaseModels);
  const selectedLoras = useImageStore((state) => state.selectedLoras);
  const selectedSchedulers = useImageStore((state) => state.selectedSchedulers);
  const advancedFilters = useImageStore((state) => state.advancedFilters);

  // Folder selection selectors
  const selectedFolders = useImageStore((state) => state.selectedFolders);
  const isFolderSelectionLoaded = useImageStore((state) => state.isFolderSelectionLoaded);
  const includeSubfolders = useImageStore((state) => state.includeSubfolders);

  // Modal state selectors

  const setStackingEnabled = useImageStore((state) => state.setStackingEnabled);
  const undoAvailable = useImageStore((state) => state.undoAvailable);
  const libraryStackContext = useImageStore((state) => state.libraryStackContext);
  const setLibraryStackContext = useImageStore((state) => state.setLibraryStackContext);
  // Annotation map — read only to re-resolve drill-down membership (see the
  // group-key close effect below). The images' own grouping fields are
  // refreshed from it by applyAnnotationsToImages.
  const annotations = useImageStore((state) => state.annotations);
  const isAnnotationsLoaded = useImageStore((state) => state.isAnnotationsLoaded);
  const refreshingDirectories = useImageStore((state) => state.refreshingDirectories);

  // Action selectors
  const addDirectory = useImageStore((state) => state.addDirectory);
  const setSearchQuery = useImageStore((state) => state.setSearchQuery);
  const setSelectedFilters = useImageStore((state) => state.setSelectedFilters);
  const setAdvancedFilters = useImageStore((state) => state.setAdvancedFilters);
  const setSelectedImage = useImageStore((state) => state.setSelectedImage);
  const removeImage = useImageStore((state) => state.removeImage);
  const updateImage = useImageStore((state) => state.updateImage);
  const toggleAutoWatch = useImageStore((state) => state.toggleAutoWatch);
  const toggleFolderSelection = useImageStore((state) => state.toggleFolderSelection);
  const clearFolderSelection = useImageStore((state) => state.clearFolderSelection);
  const isFolderSelected = useImageStore((state) => state.isFolderSelected);
  const toggleIncludeSubfolders = useImageStore((state) => state.toggleIncludeSubfolders);
  const resetState = useImageStore((state) => state.resetState);
  const setSuccess = useImageStore((state) => state.setSuccess);
  const setError = useImageStore((state) => state.setError);
  const handleNavigateNext = useImageStore((state) => state.handleNavigateNext);
  const handleNavigatePrevious = useImageStore((state) => state.handleNavigatePrevious);
  const clusterNavigationContext = useImageStore((state) => state.clusterNavigationContext);
  const setClusterNavigationContext = useImageStore((state) => state.setClusterNavigationContext);
  const cleanupInvalidImages = useImageStore((state) => state.cleanupInvalidImages);
  const activeView = useImageStore((state) => state.activeView);
  const setActiveView = useImageStore((state) => state.setActiveView);
  const openLensId = useImageStore((state) => state.openLensId);
  const isAutoTagging = useImageStore((state) => state.isAutoTagging);
  const startAutoTagging = useImageStore((state) => state.startAutoTagging);
  const cancelAutoTagging = useImageStore((state) => state.cancelAutoTagging);
  const autoTaggingProgress = useImageStore((state) => state.autoTaggingProgress);
  const cancelClustering = useImageStore((state) => state.cancelClustering);
  const cancelSemanticIndexing = useImageStore((state) => state.cancelSemanticIndexing);
  const clusteringProgress = useImageStore((state) => state.clusteringProgress);
  const similarityGroupProgress = useImageStore((state) => state.similarityGroupProgress);
  const toggleFavorite = useImageStore((state) => state.toggleFavorite);
  const addTagToImage = useImageStore((state) => state.addTagToImage);
  const removeTagFromImage = useImageStore((state) => state.removeTagFromImage);
  const isElectron = typeof window !== 'undefined' && !!window.electronAPI;


  const initializeFolderSelection = useImageStore((state) => state.initializeFolderSelection);
  const loadAnnotations = useImageStore((state) => state.loadAnnotations);
  const imageStoreSetSortOrder = useImageStore((state) => state.setSortOrder);
  const sortOrder = useImageStore((state) => state.sortOrder);
  const reshuffle = useImageStore((state) => state.reshuffle);
  const semanticMode = useImageStore((state) => state.semanticMode);
  const semanticHits = useImageStore((state) => state.semanticHits);
  // The "Relevance" sort option is only meaningful while semantic hits are
  // on screen (hits are score-ordered by default); hide it otherwise.
  const semanticActive = semanticMode === 'semantic' && (semanticHits?.length ?? 0) > 0;
  // Sparkle badges: ids of live semantic hits, so ImageGrid/ImageTable can
  // mark them while semantic mode is on (undefined when no hits — no badges).
  const semanticHitIds = useMemo(
    () =>
      semanticMode === 'semantic' && semanticHits && semanticHits.length > 0
        ? new Set(semanticHits.map((h) => h.imageId))
        : undefined,
    [semanticMode, semanticHits],
  );
  // AI-tag badges: ids whose keyword match came only from the hidden
  // synonyms/categories the auto-tag pass wrote. The store rebuilds the set on
  // every filter pass, so it is always in step with the visible results and is
  // empty when no query is active.
  const aiTagHitIds = useImageStore((state) => state.aiTagHitIds);
  const updateDirectoryStatus = useImageStore((state) => state.updateDirectoryStatus);
  const restoreSmartLibraryCache = useImageStore((state) => state.restoreSmartLibraryCache);
  const processPostIndexingPipeline = useImageStore((state) => state.processPostIndexingPipeline);
  const handleStackImageDeletion = useImageStore((state) => state.handleStackImageDeletion);
  const mergeSelectedToStack = useImageStore((state) => state.mergeSelectedToStack);
  const unmergeSelectedFromStack = useImageStore((state) => state.unmergeSelectedFromStack);

  const safeFilteredImages = Array.isArray(filteredImages) ? filteredImages : [];
  const navigationImages = clusterNavigationContext && clusterNavigationContext.length > 0
    ? clusterNavigationContext
    : safeFilteredImages;
  const safeDirectories = Array.isArray(directories) ? directories : [];
  const safeSelectedImages = selectedImages instanceof Set ? selectedImages : new Set<string>();

  // --- Settings Store State ---
  const {
    viewMode,
    toggleViewMode,
    globalAutoWatch,
    isSidebarCollapsed,
    setSidebarCollapsed,
  } = useSettingsStore();

  // --- Local UI State ---
  const previousSearchQueryRef = useRef(searchQuery);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isHotkeyHelpOpen, setIsHotkeyHelpOpen] = useState(false);
  const [isAddToAlbumOpen, setIsAddToAlbumOpen] = useState(false);
  const [newImagesToast, setNewImagesToast] = useState<{ count: number; directoryName: string } | null>(null);

  // --- Hotkeys Hook ---
  const { commands } = useHotkeys({
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    isHotkeyHelpOpen,
    setIsHotkeyHelpOpen,
    isSettingsModalOpen,
    setIsSettingsModalOpen,
  });



  const handleOpenSettings = (tab: SettingsTab = 'general') => {
    setSettingsTab(tab);
    setIsSettingsModalOpen(true);
  };

  const handleManageFolders = () => {
    handleOpenSettings('folders');
  };

  const handleOpenHotkeySettings = () => {
    setIsHotkeyHelpOpen(false);
    handleOpenSettings('hotkeys');
  };

  useEffect(() => {
    if (!isFolderSelectionLoaded) {
      initializeFolderSelection();
    }
  }, [initializeFolderSelection, isFolderSelectionLoaded]);

  // Load annotations on app start
  useEffect(() => {
    if (!isAnnotationsLoaded) {
      loadAnnotations();
    }
  }, [loadAnnotations, isAnnotationsLoaded]);

  // Register console debug helpers
  useEffect(() => {
    if (!import.meta.env.VITE_AI_FEATURES_AVAILABLE) return;

    (window as any).resetStacking = async () => {
      // No version argument on purpose: this helper never upgrades — it only
      // maintains imageAnnotations. A version BELOW the current one throws
      // VersionError (the DB is v9 as of the prompt-vector stores), and a
      // version above would trigger an upgrade this helper must not own.
      const openReq = indexedDB.open('image-metahub-preferences');
      const db: IDBDatabase = await new Promise((resolve, reject) => {
        openReq.onsuccess = () => resolve(openReq.result);
        openReq.onerror = () => reject(openReq.error);
      });
      const tx = db.transaction('imageAnnotations', 'readwrite');
      const store = tx.objectStore('imageAnnotations');
      const all: any[] = await new Promise((resolve, reject) => {
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      let count = 0;
      for (const ann of all) {
        // Clears all FOUR stacking/similarity fields — including
        // isSimilarityAnalyzed, which this helper used to leave behind. See
        // src/utils/stackingReset.ts for why the stale flag matters.
        if (clearStackingState(ann)) {
          store.put(ann);
          count++;
        }
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      localStorage.removeItem('similarityGroupVersion');
      console.log(`%cCleared stacking tags from ${count} images.%c Re-processing...`,
        'color: #4ade80; font-weight: bold', 'color: inherit');
      // Reload annotations from IndexedDB (now cleared)
      await useImageStore.getState().loadAnnotations();
      // Trigger full re-processing via unified pipeline:
      // stacking → similarity, running sequentially.
      await useImageStore.getState().processPostIndexingPipeline();
    };
  }, []);

  const primaryPath = safeDirectories.length > 0 ? safeDirectories[0].path : null;
  const hasImages = safeFilteredImages.length > 0;
  const images = useImageStore((state) => state.images);
  const totalImagesCount = images.length;

  useEffect(() => {
    // If total images exist but filtered is 0, and no filters are apparent, it's a folder selection issue
    if (totalImagesCount > 0 && safeFilteredImages.length === 0 && indexingState === 'idle') {
      console.warn('[App] Potential filtering issue detected: total images exist but none are filtered.');
    }
  }, [safeFilteredImages.length, totalImagesCount, safeDirectories.length, hasImages, indexingState]);

  // Restore auto-tags from cache after images are loaded.
  // Stack data is stored per-image in IndexedDB (via ImageAnnotations) and restored
  // automatically by loadAnnotations — no separate cache file needed.
  useEffect(() => {
    if (primaryPath && hasImages && indexingState !== 'indexing') {
      restoreSmartLibraryCache(primaryPath, scanSubfolders);
    }
  }, [primaryPath, hasImages, indexingState, scanSubfolders, restoreSmartLibraryCache]);

  // Unified post-indexing pipeline: when BOTH annotations are loaded AND
  // indexing is idle (either completed or never started), run the sequential
  // processing pipeline (stacking → similarity) for any images that need it.
  // Unlike the old one-shot indexingState transition, this check is
  // persistent — if annotations load after indexing, the pipeline fires
  // when both conditions are met.
  const pipelineStartedRef = useRef(false);
  // Directories whose watcher died because the drive vanished (USB pull,
  // network drop). Transient (not persisted): the 5 s connection poll picks
  // up the reconnect and runs the reconnect flow for them.
  const watcherErrorPendingRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (isAnnotationsLoaded && indexingState === 'idle' && !pipelineStartedRef.current) {
      pipelineStartedRef.current = true;
      processPostIndexingPipeline();
    }
  }, [isAnnotationsLoaded, indexingState, processPostIndexingPipeline]);

  // --- Effects ---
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

      const unsubscribe = window.electronAPI.onThemeUpdated(({ shouldUseDarkColors }) => {
        applyTheme(shouldUseDarkColors);
      });

      return () => {
        if (unsubscribe) unsubscribe();
      };
    } else {
      // Browser build: there is no main process to mirror the preference into
      // nativeTheme, so resolve it here — and re-resolve when the OS scheme
      // flips or the preference changes in Settings.
      const media = window.matchMedia('(prefers-color-scheme: dark)');
      const applyPreference = () => {
        applyTheme(
          resolveDarkMode(useSettingsStore.getState().themePreference, media.matches),
        );
      };
      applyPreference();
      media.addEventListener('change', applyPreference);
      const unsubscribe = useSettingsStore.subscribe(applyPreference);
      return () => {
        media.removeEventListener('change', applyPreference);
        unsubscribe();
      };
    }
  }, []);

  // Report the ACTIVE GPU at startup (main-process source — no model load
  // needed). The worker's adapter.info report refreshes it after a load.
  useEffect(() => {
    if (!import.meta.env.VITE_AI_FEATURES_AVAILABLE) return;
    fetchMainProcessGpuInfo();
  }, []);

  // Re-validate a subscription license at most once a day (a documented
  // outbound call — same Gumroad endpoint as activation). Deferred until
  // settings hydration finishes: before that the store still holds
  // defaults and the check would silently no-op. Lifetime / unlicensed
  // states no-op immediately; failures leave state untouched.
  useEffect(() => {
    if (!import.meta.env.VITE_AI_FEATURES_AVAILABLE) return;
    if (useSettingsStore.persist.hasHydrated()) {
      revalidateLicenseIfDue();
      return;
    }
    return useSettingsStore.persist.onFinishHydration(() => {
      revalidateLicenseIfDue();
    });
  }, []);

  // Dev tools: Ctrl+Y opens the dev-tools window (all testers switchable
  // via tabs; semantic search is the default tool). PREMIUM-GATED: the dev
  // tester is a premium feature — without a valid license the shortcut does
  // nothing (the effect re-subscribes on license changes, so a revocation
  // mid-session disables it immediately).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!aiFeaturesEnabled) return;
      // Ctrl+Y is redo inside text fields — never open dev tools over it.
      if (isTextEntryTarget(e.target)) return;
      if (e.ctrlKey && !e.shiftKey && e.key === 'y') {
        e.preventDefault();
        if (window.electronAPI) {
          window.electronAPI.openDevTools('semantic-search');
        } else {
          window.open(`${window.location.origin}/?devtools=semantic-search`, '_blank');
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [aiFeaturesEnabled]);

  // If premium is deactivated while inside a stack view (e.g. license
  // revoked or expired mid-session), exit the stack context and leave the
  // Stacks / Albums views so the user isn't stranded on a locked feature.
  useEffect(() => {
    if (aiFeaturesEnabled) return;
    const { libraryStackContext, activeView, setLibraryStackContext, setActiveView } =
      useImageStore.getState();
    if (libraryStackContext) setLibraryStackContext(null);
    if (activeView === 'smart' || activeView === 'albums' || activeView === 'lenses') {
      setActiveView('library');
    }
    setIsAddToAlbumOpen(false);
  }, [aiFeaturesEnabled]);

  // Close the drill-down when its group stops being a stack — fewer than two
  // members left after a manual unmerge, a deletion or a relocation. Mirrors
  // the Stacks tab, which drops its expandedStackId the moment the group is no
  // longer among the stacks it renders. Membership is resolved with the SAME
  // helper filterAndSort uses, so the two can never disagree about whether the
  // group the user is looking at still exists. (A stack always has >= 2
  // members on open — singletons are never stack items — so this can only fire
  // on shrink, never on a transient frame right after opening.)
  useEffect(() => {
    if (!libraryStackContext) return;
    const members = collectGroupMembers(images, annotations, libraryStackContext.groupKey);
    if (members.size >= 2) return;
    setStackingEnabled(true);
    setLibraryStackContext(null);
  }, [libraryStackContext, images, annotations, setLibraryStackContext, setStackingEnabled]);

  // Escape from stack view back to library
  useEffect(() => {
    if (!import.meta.env.VITE_AI_FEATURES_AVAILABLE) return;

    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Don't intercept if a text field is focused
      if (isTextEntryTarget(e.target)) return;

      const { libraryStackContext, setStackingEnabled, setLibraryStackContext } = useImageStore.getState();
      if (libraryStackContext) {
        e.preventDefault();
        setStackingEnabled(true);
        setLibraryStackContext(null);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // Ctrl+Z: Undo last action (stack merge/unmerge or file delete)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return;

      // Don't intercept when the user is typing in a text field
      if (isTextEntryTarget(e.target)) return;

      // Don't intercept when a modal is open
      if (document.querySelector('[role="dialog"]')) return;

      e.preventDefault();
      void handleUndo();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleUndo]);

  // Initialize the cache manager on startup
  useEffect(() => {
    const initializeCache = async () => {
      // Zustand persistence can be async, wait for it to rehydrate
      await useSettingsStore.persist.rehydrate();
      
      // Sync sort order from settings to store after rehydration
      const savedSortOrder = useSettingsStore.getState().sortOrder;
      if (savedSortOrder) {
        useImageStore.getState().setSortOrder(savedSortOrder);
      }

      await cacheManager.init();

      // Validate cached images have valid file handles (for hot reload scenarios in browser)
      // Note: In Electron, mock handles are created with proper getFile() implementation
      const isElectron = typeof window !== 'undefined' && window.electronAPI;
      const currentImages = useImageStore.getState().images;

      if (!isElectron && currentImages.length > 0) {
        const firstImage = currentImages[0];
        const fileHandle = firstImage.thumbnailHandle || firstImage.handle;
        if (!fileHandle || typeof fileHandle.getFile !== 'function') {
          console.warn('⚠️ Detected invalid file handles (likely after hot reload). Clearing state...');
          resetState();
        }
      } else if (currentImages.length > 0) {
        // Clean up any invalid images that might have been loaded
        cleanupInvalidImages();
      }
    };
    initializeCache().catch(console.error);
  }, []); // ✅ Run only once on mount

  // Handler for loading directory from a path
  const handleLoadFromPath = useCallback(async (path: string) => {
    try {

      // Check if directory already exists in the store
      const existingDir = safeDirectories.find(d => d.path === path);
      if (existingDir) {
        return;
      }

      // Create directory object for Electron environment
      const dirName = path.split(/[\\/]/).pop() || path;
      const mockHandle = {
        name: dirName,
        kind: 'directory' as const
      };

      const newDirectory: Directory = {
        id: path,
        name: dirName,
        path: path,
        handle: mockHandle as unknown as FileSystemDirectoryHandle,
        autoWatch: globalAutoWatch
      };

      // Add to store so it appears in sidebar and is persisted
      addDirectory(newDirectory);

      // Persist the state
      const updatedDirectories = useImageStore.getState().directories;
      if (window.electronAPI) {
        localStorage.setItem(
          "image-metahub-directories",
          JSON.stringify(updatedDirectories.map((d) => d.path)),
        );
      }

      // Load the directory using the hook's loadDirectory function
      await loadDirectory(newDirectory, false);

      // Start watcher if autoWatch is enabled
      if (window.electronAPI && globalAutoWatch) {
        try {
          const result = await window.electronAPI.startWatchingDirectory({
            directoryId: path,
            dirPath: path
          });
          if (!result.success) {
            console.error(`Failed to start auto-watch: ${result.error}`);
          }
        } catch (err) {
          console.error('Error starting auto-watch:', err);
        }
      }

    } catch (error) {
      console.error('Error loading directory from path:', error);
    }
  }, [loadDirectory, safeDirectories, globalAutoWatch, addDirectory]);

  // ── Reprocess Images (Settings → Cache Management) ─────────────────────
  // Wipes all derived image data (caches, thumbnails, semantic vectors,
  // auto-tags, stack/similarity groups) keeping user data + folders + license,
  // re-scans every folder from scratch, and lets the post-indexing pipeline
  // rebuild stacks/similarity/semantic index — then runs auto-tag BEFORE the
  // final semantic index so search embeds the fresh tags and synonyms.
  const [reprocessing, setReprocessing] = useState(false);

  const handleReprocessImages = useCallback(async () => {
    const dirs = useImageStore.getState().directories;
    if (dirs.length === 0) {
      alert('No library folders loaded — add a folder first.');
      return;
    }

    // 1. Silence watchers BEFORE the wipe — an onNewImagesDetected event
    //    mid-reload would appendToCache (resurrecting cache chunks) and fire
    //    the pipeline against half-cleared state.
    const restartWatchers = async () => {
      if (window.electronAPI) {
        for (const dir of useImageStore.getState().directories) {
          if (dir.autoWatch) {
            await window.electronAPI.startWatchingDirectory({ directoryId: dir.id, dirPath: dir.path }).catch(() => {});
          }
        }
      }
    };
    if (window.electronAPI) {
      for (const dir of dirs) {
        if (dir.autoWatch) {
          await window.electronAPI.stopWatchingDirectory({ directoryId: dir.id }).catch(() => {});
        }
      }
    }

    // 2. Nothing else may be mid-flight — the wipe refuses while a round
    //    runs, and this check gives a clearer message than the throw.
    if (!processingQueue.isIdle()) {
      const settled = await processingQueue.waitForIdle(60 * 1000);
      if (!settled) {
        alert('Another processing run is still active — wait for it to finish, then try again.');
        await restartWatchers();
        return;
      }
    }

    setReprocessing(true);
    try {
      // 3. ONE queued job = the entire sequential reprocess. Every step
      //    inside runs strictly one after another, with the Footer showing
      //    the phase progress (1/4…4/4) as the final round advances.
      await processingQueue.enqueue(async () => {
        // 3a. Wipe all derived data (caches, thumbnails, semantic vectors,
        //     auto-tags, stack/similarity groups) — user data, folders and
        //     the license survive.
        await useImageStore.getState().clearDerivedImageData();

        // 3b. Suppress the startup pipeline effect — the round below is the
        //     authoritative run.
        pipelineStartedRef.current = true;

        // 3c. Probe every directory: ONLINE dirs reload now (caches are
        //     gone, so everything re-catalogs + re-enriches); OFFLINE dirs
        //     keep their in-memory images, get flagged reprocess-pending,
        //     and are processed automatically once reconnected.
        const onlineDirs: Directory[] = [];
        const offlineDirs: Directory[] = [];
        if (window.electronAPI) {
          for (const dir of dirs) {
            try {
              const probe = await window.electronAPI.checkDirectoryConnection(dir.path);
              if (probe?.isConnected) onlineDirs.push(dir);
              else offlineDirs.push(dir);
            } catch {
              offlineDirs.push(dir);
            }
          }
        } else {
          onlineDirs.push(...dirs); // browser fallback: no connection concept
        }
        for (const dir of offlineDirs) {
          useImageStore.getState().markReprocessPending(dir.id, true);
        }

        // 3d. Reload each online folder sequentially, AWAITING full
        //     enrichment (awaitEnrichment) and suppressing the per-dir
        //     pipeline fire (one round for the whole library comes after).
        for (const dir of onlineDirs) {
          await loadDirectory(dir, true, undefined, true, {
            awaitEnrichment: true,
            suppressPipelineTrigger: true,
          });
        }

        // 3e. ONE round for the whole library, in canonical order:
        //     stacking → similarity → auto-tag → semantic. Raw call — we
        //     are already inside a queued job (deadlock rule).
        await runPipelineRound();
      }, { label: 'reprocess images' });

      // 4. Coarse completion wait — the round's phases may have enqueued
      //    their own jobs; queue idleness is the true "everything done".
      const settled = await processingQueue.waitForIdle(30 * 60 * 1000);
      const pendingCount = useImageStore.getState().directories.filter(d => d.reprocessPending).length;
      setSuccess(
        (settled
          ? 'Library reprocessed: caches rebuilt, stacking/similarity/auto-tag/semantic index refreshed.'
          : 'Library reprocessed — post-indexing steps are still finishing in the background.')
        + (pendingCount > 0 ? ` ${pendingCount} offline folder(s) will be processed automatically when reconnected.` : '')
      );
    } catch (error) {
      console.error('Reprocess failed:', error);
      alert(`❌ Reprocess failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      // 5. Restore watchers regardless of outcome.
      await restartWatchers();
      setReprocessing(false);
    }
  }, [loadDirectory, setSuccess]);

  // On mount, load directories stored in localStorage
  useEffect(() => {
    // Only run once on mount
    handleLoadFromStorage();
  }, []);

  // Listen for directory load events from the main process (e.g., from CLI argument)
  useEffect(() => {
    if (window.electronAPI && typeof window.electronAPI.onLoadDirectoryFromCLI === 'function') {
      const unsubscribe = window.electronAPI.onLoadDirectoryFromCLI((path: string) => {
        if (path) {
          handleLoadFromPath(path);
        }
      });

      // Cleanup the listener when the component unmounts
      return unsubscribe;
    }
  }, [handleLoadFromPath]);

  // Listen for new images from file watcher
  useEffect(() => {
    if (!window.electronAPI) return;

    const unsubscribe = window.electronAPI.onNewImagesDetected((data) => {
      const { directoryId, files } = data;
      const normalizedId = normalizePath(directoryId);
      const directory = directories.find(d => normalizePath(d.id) === normalizedId);

      if (!directory || !files || files.length === 0) return;

      // The same channel carries already-indexed images whose bytes changed on
      // disk, so "N new images" is only true for the ones the store does not
      // hold yet. Those are re-indexed silently — and while an index is still
      // running the store has not caught up, so nothing is announced at all.
      const storeState = useImageStore.getState();
      const { newFiles } = partitionWatchedFiles(directory, files, storeState.images);
      if (newFiles.length > 0 && storeState.indexingState !== 'indexing') {
        setNewImagesToast({ count: newFiles.length, directoryName: directory.name });
      }

      // One queued job per event: catalog + enrichment first, then the
      // pipeline round. processNewWatchedFiles fires its own pipeline call
      // internally (queue-coalesced) — the old duplicate fire here caused
      // double rounds. The global queue serializes events, so a burst of
      // concurrent drops processes one at a time instead of racing (and
      // freezing) the UI.
      processingQueue.enqueue(
        () => processNewWatchedFiles(directory, files),
        { label: `watcher: ${files.length} new images in ${directory.name}` },
      );
    });

    return () => unsubscribe();
  }, [directories, processNewWatchedFiles, sortOrder]);

  // Watcher errors: a watched folder whose drive vanished stops watching.
  // Mark it offline + transient-pending; the 5 s poll detects the reconnect
  // and runs the reconnect flow (re-catalog + one full round + watcher
  // restart). Do NOT restart the watcher here — the drive is gone.
  useEffect(() => {
    if (!window.electronAPI?.onWatcherError) return;
    const unsubscribe = window.electronAPI.onWatcherError(({ directoryId, error }) => {
      console.warn(`[App] Watcher error for ${directoryId}: ${error}`);
      const normalizedId = normalizePath(directoryId);
      const dir = useImageStore.getState().directories.find(d => normalizePath(d.id) === normalizedId);
      if (!dir) return;
      watcherErrorPendingRef.current.add(dir.id);
      useImageStore.getState().updateDirectoryStatus(dir.id, false);
    });
    return () => unsubscribe();
  }, []);

  // Listen for deleted images from file watcher
  useEffect(() => {
    if (!window.electronAPI) return;

    const unsubscribe = window.electronAPI.onImagesDeleted(async (data) => {
      const { directoryId, paths } = data;
      const normalizedId = normalizePath(directoryId);
      const directory = directories.find(d => normalizePath(d.id) === normalizedId);

      if (!directory || !paths || !directory) return;

      // A relocated file's 'unlink' is the source half of an in-app move —
      // never treat it as a deletion (its derived data lives under the new id).
      const deletedPaths = paths.filter((filePath) => !isRelocatedPath(filePath));
      if (deletedPaths.length === 0) return;

      // Process deleted files using the function from useImageLoader
      await processDeletedWatchedFiles(directory, deletedPaths);

      // Clean up deleted images from persistent library stacks
      const deletedImageIds = deletedPaths.map(filePath => {
        const normalizedFilePath = normalizePath(filePath);
        const normalizedRootPath = normalizePath(directory.path);
        let relativePath = normalizedFilePath;
        if (normalizedRootPath && normalizedFilePath !== normalizedRootPath) {
          const prefix = `${normalizedRootPath}/`;
          if (normalizedFilePath.startsWith(prefix)) {
            relativePath = normalizedFilePath.slice(prefix.length);
          }
        }
        const fileName = filePath.split(/[\\/]/).pop() || filePath;
        return `${directory.id}::${relativePath || fileName}`;
      });
      useImageStore.getState().handleStackImageDeletion(deletedImageIds);
    });

    return () => unsubscribe();
  }, [directories, processDeletedWatchedFiles]);

  // Watcher debug listener — disabled by default.
  // Uncomment for troubleshooting file-watch issues.
  // useEffect(() => {
  //   if (!window.electronAPI?.onWatcherDebug) return;
  //   const unsubscribe = window.electronAPI.onWatcherDebug(({ message }) => {
  //     console.log('[WATCHER-DEBUG]', message);
  //   });
  //   return () => { unsubscribe(); };
  // }, []);

  // Restore auto-watchers on app start
  useEffect(() => {
    if (!window.electronAPI || directories.length === 0) return;

    const restoreWatchers = async () => {
      console.log('[App] Restoring watchers for directories:', directories.map(d => ({ id: d.id, name: d.name, autoWatch: d.autoWatch })));
      for (const dir of directories) {
        if (dir.autoWatch) {
          try {
            console.log(`[App] Starting watcher for ${dir.name} (${dir.path})`);
            const result = await window.electronAPI.startWatchingDirectory({
              directoryId: dir.id,
              dirPath: dir.path
            });
            console.log(`[App] Watcher start result for ${dir.name}:`, result);
          } catch (err) {
            console.error(`Failed to restore watcher for ${dir.path}:`, err);
          }
        } else {
          console.log(`[App] Skipping watcher for ${dir.name} (autoWatch: ${dir.autoWatch})`);
        }
      }
    };

    // Delay para garantir que todas as pastas foram carregadas
    const timeoutId = setTimeout(restoreWatchers, 1000);

    return () => clearTimeout(timeoutId);
  }, [directories]);

  // Sync all directories with globalAutoWatch setting when it changes
  useEffect(() => {
    if (!window.electronAPI || directories.length === 0) return;

    const syncAutoWatch = async () => {
      console.log(`[App] Syncing all directories to globalAutoWatch: ${globalAutoWatch}`);
      for (const dir of directories) {
        // Update directory autoWatch state if it differs from global
        if (dir.autoWatch !== globalAutoWatch) {
          console.log(`[App] Updating ${dir.name} autoWatch from ${dir.autoWatch} to ${globalAutoWatch}`);
          toggleAutoWatch(dir.id);

          // Start or stop watcher based on new state
          try {
            if (globalAutoWatch) {
              const result = await window.electronAPI.startWatchingDirectory({
                directoryId: dir.id,
                dirPath: dir.path
              });
              console.log(`[App] Started watcher for ${dir.name}:`, result);
            } else {
              await window.electronAPI.stopWatchingDirectory({
                directoryId: dir.id
              });
              console.log(`[App] Stopped watcher for ${dir.name}`);
            }
          } catch (err) {
            console.error(`Failed to sync watcher for ${dir.path}:`, err);
          }
        }
      }
    };

    syncAutoWatch();
  }, [globalAutoWatch]);

  // Auto-dismiss new images toast after 5 seconds
  useEffect(() => {
    if (newImagesToast) {
      const timer = setTimeout(() => {
        setNewImagesToast(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [newImagesToast]);

  // Listen for menu events
  useEffect(() => {
    if (!window.electronAPI) return;

    const unsubscribeAddFolder = window.electronAPI.onMenuAddFolder(() => {
      handleSelectFolder();
    });

    const unsubscribeOpenSettings = window.electronAPI.onMenuOpenSettings(() => {
      handleOpenSettings('general');
    });

    const unsubscribeOpenAbout = window.electronAPI.onMenuOpenAbout(() => {
      handleOpenSettings('about');
    });

    // Help → Try Premium (native menu). Guarded like the rest of the license
    // surface: without the AI module the license tab renders nothing, so the
    // event must not open an empty Settings panel.
    const unsubscribeOpenLicense = window.electronAPI.onMenuOpenLicense(() => {
      if (!import.meta.env.VITE_AI_FEATURES_AVAILABLE) return;
      handleOpenSettings('license');
    });

    const unsubscribeToggleView = window.electronAPI.onMenuToggleView(() => {
      toggleViewMode();
    });

    return () => {
      unsubscribeAddFolder();
      unsubscribeOpenSettings();
      unsubscribeOpenAbout();
      unsubscribeOpenLicense();
      unsubscribeToggleView();
    };
  }, [handleSelectFolder, toggleViewMode]);

  useEffect(() => {
    if (previousSearchQueryRef.current !== searchQuery) {
      previousSearchQueryRef.current = searchQuery;
    }
  }, [searchQuery]);


  // Clean up selectedImage if its directory no longer exists
  useEffect(() => {
    if (selectedImage && !safeDirectories.find(d => d.id === selectedImage.directoryId)) {
      console.warn('Selected image directory no longer exists, clearing selection');
      setSelectedImage(null);
    }
  }, [selectedImage, safeDirectories, setSelectedImage]);

  // Reinstate a directory's file monitor from scratch. Monitoring is a
  // per-directory flag (dir.autoWatch) that mirrors the global "Monitor
  // folders" toggle once the sync effect has run. A watcher that was
  // started while its folder was offline can be SILENTLY dead — chokidar
  // never fires an error for the vanished/unreachable path, so the main
  // process still counts it as active. stopWatching is idempotent (no-op
  // when nothing is registered), so always stop before start: a plain
  // start would early-return {success:true} on the stale instance and
  // monitoring would stay dead.
  const restartDirectoryWatcher = useCallback(async (dir: Directory) => {
    if (!window.electronAPI || !dir.autoWatch) return;
    try {
      await window.electronAPI.stopWatchingDirectory({ directoryId: dir.id });
    } catch {
      // best effort — stop may race a watcher teardown on the main side
    }
    try {
      await window.electronAPI.startWatchingDirectory({ directoryId: dir.id, dirPath: dir.path });
    } catch (err) {
      console.error(`Failed to reinstate watcher for ${dir.path}:`, err);
    }
  }, []);

  // Reconnect flow: a previously-offline directory (reprocess-pending, or its
  // watcher errored) is back. ONE queued job re-catalogs it from scratch
  // (its caches are stale — the drive's contents may have changed while it
  // was away), awaits full enrichment, then runs one full pipeline round.
  // Pending flags clear only AFTER a successful load — if the drive drops
  // again mid-load, the next reconnect retries.
  const handleDirectoryReconnected = useCallback(async (dir: Directory) => {
    await processingQueue.enqueue(async () => {
      // Re-probe inside the job: a false→true transition may have been a
      // poll glitch — if it's gone again, bail and keep the pending flags.
      if (window.electronAPI) {
        try {
          const probe = await window.electronAPI.checkDirectoryConnection(dir.path);
          if (!probe?.isConnected) return;
        } catch {
          return;
        }
      }

      try {
        await cacheManager.clearDirectoryCache(dir.path, true);
        await cacheManager.clearDirectoryCache(dir.path, false);
      } catch (err) {
        console.warn(`[Reconnect] Failed to clear caches for ${dir.name}:`, err);
      }

      await loadDirectory(dir, true, undefined, true, {
        awaitEnrichment: true,
        suppressPipelineTrigger: true,
      });
      await runPipelineRound();

      // Success — clear the deferred state and reinstate the watcher the
      // vanished drive took down with it.
      useImageStore.getState().markReprocessPending(dir.id, false);
      watcherErrorPendingRef.current.delete(dir.id);
      await restartDirectoryWatcher(dir);
    }, { label: `reconnected directory ${dir.name}` });
  }, [loadDirectory, restartDirectoryWatcher]);

  // Poll for directory connection status (for removable storage)
  useEffect(() => {
    if (!window.electronAPI) return;

    const checkConnections = async () => {
        const { directories, updateDirectoryStatus } = useImageStore.getState();

        for (const dir of directories) {
            try {
                const result = await window.electronAPI.checkDirectoryConnection(dir.path);

                // Only update if status changed (handled by store action to avoid redundant re-renders)
                if (dir.isConnected !== result.isConnected) {
                    updateDirectoryStatus(dir.id, result.isConnected);

                    // false → true: the folder is online and its images are
                    // visible again. Whenever folder monitoring is ON for it,
                    // reinstate the file monitor — a watcher started while the
                    // folder was offline (launch restore) may be silently dead
                    // but still registered, so reinstatement must stop-then-start.
                    if (result.isConnected && dir.autoWatch) {
                        void restartDirectoryWatcher(dir);
                    }

                    // false → true AND something was deferred while offline:
                    // run the reconnect flow (queued, sequential).
                    if (result.isConnected && (dir.reprocessPending || watcherErrorPendingRef.current.has(dir.id))) {
                        void handleDirectoryReconnected(dir);
                    }
                }
            } catch (e) {
                console.warn(`Failed to poll connection for ${dir.path}`, e);
            }
        }
    };

    // Check every 5 seconds
    const intervalId = setInterval(checkConnections, 5000);

    // Also run immediately on mount/change
    checkConnections();

    return () => clearInterval(intervalId);
  }, [directories.length, handleDirectoryReconnected, restartDirectoryWatcher]); // Re-setup when directory count changes (added/removed)

  // Pending-reprocess restore on startup: folders that were offline during a
  // reprocess persist their pending ids; re-mark them and immediately process
  // the ones already reachable — no false→true transition will ever fire for
  // a directory that has been connected all along.
  useEffect(() => {
    if (directories.length === 0) return;
    let pendingIds: string[] = [];
    try {
      const raw = localStorage.getItem('image-metahub-reprocess-pending');
      pendingIds = raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      pendingIds = [];
    }
    if (!Array.isArray(pendingIds) || pendingIds.length === 0) return;

    const store = useImageStore.getState();
    for (const dir of store.directories) {
      if (!pendingIds.includes(dir.id)) continue;
      store.markReprocessPending(dir.id, true);
      if (window.electronAPI) {
        window.electronAPI.checkDirectoryConnection(dir.path)
          .then((probe) => {
            if (probe?.isConnected) void handleDirectoryReconnected(dir);
          })
          .catch(() => {});
      }
    }
  }, [directories.length, handleDirectoryReconnected]);


  // --- Memoized Callbacks for UI ---
  const handleImageDeleted = useCallback((imageId: string) => {
    const store = useImageStore.getState();
    const image = store.images.find(img => img.id === imageId);
    if (image) {
      // Record before removeImage drops the image and its annotation snapshot.
      store.recordDeletedImagesForUndo([image]);
    }
    removeImage(imageId);
    // Only close modal if the deleted image is still the one currently selected
    // (This allows ImageModal to navigate to next image BEFORE deletion without App closing it)
    if (useImageStore.getState().selectedImage?.id === imageId) {
      setSelectedImage(null);
    }
  }, [removeImage, setSelectedImage]);

  const handleFolderRenamed = useCallback(
    (oldFolderPath: string, newName: string) =>
      renameFolderInLibrary(oldFolderPath, newName),
    [],
  );

  const handleImageRenamed = useCallback((
    imageId: string,
    newName: string,
    renameInfo?: { newRelativePath?: string; oldAbsolutePath?: string; newAbsolutePath?: string },
  ) => {
    // Re-key the image's derived data (annotation, vectors, thumbnail, cache
    // record) instead of a bare name swap: the bytes did not change, so
    // nothing should be reprocessed. The rename IPC reported the exact paths;
    // without them (e.g. the viewer-window path) fall back to the plain
    // in-memory update.
    const store = useImageStore.getState();
    const image = store.images.find(img => img.id === imageId);
    const targetRootId = image?.directoryId;
    const newRelativePath = renameInfo?.newRelativePath;
    const newAbsolutePath = renameInfo?.newAbsolutePath;
    const oldAbsolutePath = renameInfo?.oldAbsolutePath;

    if (image && targetRootId && newRelativePath && newAbsolutePath && oldAbsolutePath) {
      const directory = store.directories.find(d => d.id === targetRootId);
      const rootPath = directory?.path ?? targetRootId;
      const scanSubfolders =
        store.folderPreferences.get(normalizePath(rootPath))?.scanSubfolders ??
        store.scanSubfolders;
      const cacheId = buildCacheId(rootPath, scanSubfolders);
      const move: ImageRelocationMove = {
        oldImageId: image.id,
        newImageId: `${targetRootId}::${newRelativePath}`,
        oldName: image.name,
        newName: newRelativePath,
        oldAbsolutePath: oldAbsolutePath,
        newAbsolutePath,
        oldLastModified: image.lastModified,
        newLastModified: image.lastModified,
        targetRootId,
        targetRootName: directory?.name,
        // A rename stays inside one root, so both ends share the cache id —
        // the cache relocation then rewrites the record in place.
        sourceCacheId: cacheId,
        targetCacheId: cacheId,
      };
      void store.relocateImages([move]);
    } else {
      updateImage(imageId, newName);
    }
    setSelectedImage(null);
  }, [updateImage, setSelectedImage]);

  const getCurrentImageIndex = useCallback(() => {
    if (!selectedImage) return 0;
    return navigationImages.findIndex(img => img.id === selectedImage.id);
  }, [selectedImage, navigationImages]);

  // Memoize ImageModal callbacks to prevent unnecessary re-renders during Phase B
  const handleCloseImageModal = useCallback(() => {
    setClusterNavigationContext(null);
    setSelectedImage(null);
  }, [setSelectedImage, setClusterNavigationContext]);

  const handleImageModalNavigateNext = useCallback(() => {
    handleNavigateNext();
  }, [handleNavigateNext]);

  const handleImageModalNavigatePrevious = useCallback(() => {
    handleNavigatePrevious();
  }, [handleNavigatePrevious]);

  // --- Image Viewer Window IPC ---
  // Helper to serialize an IndexedImage for IPC (strip non-serializable fields)
  const serializeImage = useCallback((img: any) => {
    if (!img) return null;
    const { handle, thumbnailHandle, ...serializable } = img;
    return serializable;
  }, []);

  // Track how many viewer windows are currently open
  const openViewerWindowIds = React.useRef<Set<number>>(new Set());

  // Send image data to a specific viewer window (used for fallback / action-triggered updates)
  const sendImageToViewer = useCallback((direction: 'current' | 'next' | 'previous', windowId?: number) => {
    const state = useImageStore.getState();
    const currentSelected = state.selectedImage;
    if (!currentSelected) return;

    const imagesToNavigate = state.clusterNavigationContext || state.filteredImages;
    let currentIdx = imagesToNavigate.findIndex(img => img.id === currentSelected.id);

    if (direction === 'next' && currentIdx < imagesToNavigate.length - 1) {
      handleNavigateNext();
      currentIdx += 1;
    } else if (direction === 'previous' && currentIdx > 0) {
      handleNavigatePrevious();
      currentIdx -= 1;
    }

    // Re-read after navigation
    const updatedState = useImageStore.getState();
    const updatedImageList = updatedState.clusterNavigationContext || updatedState.filteredImages;
    const updatedSelected = updatedState.selectedImage;
    if (!updatedSelected) return;

    const updatedIdx = updatedImageList.findIndex(img => img.id === updatedSelected.id);
    const dirPath = safeDirectories.find(d => d.id === updatedSelected.directoryId)?.path || '';

    const nextImg = updatedIdx < updatedImageList.length - 1 ? updatedImageList[updatedIdx + 1] : null;
    const prevImg = updatedIdx > 0 ? updatedImageList[updatedIdx - 1] : null;

    window.electronAPI?.sendImageViewerUpdate({
      windowId,
      image: serializeImage(updatedSelected),
      currentIndex: updatedIdx,
      totalImages: updatedImageList.length,
      directoryPath: dirPath,
      nextImage: serializeImage(nextImg),
      previousImage: serializeImage(prevImg),
    });
  }, [safeDirectories, handleNavigateNext, handleNavigatePrevious, serializeImage]);

  // Listen for navigation requests from viewer window
  // (Viewers navigate locally, so this is mainly for keeping the grid selection in sync)
  useEffect(() => {
    if (!window.electronAPI?.onImageViewerNavigate) return;

    const unsubscribe = window.electronAPI.onImageViewerNavigate((payload) => {
      const direction = typeof payload === 'string' ? payload : payload.direction;
      sendImageToViewer(direction as 'current' | 'next' | 'previous', typeof payload === 'object' ? payload.windowId : undefined);
    });

    return () => unsubscribe();
  }, [sendImageToViewer]);

  // Listen for actions from viewer window
  useEffect(() => {
    if (!window.electronAPI?.onImageViewerAction) return;

    const unsubscribe = window.electronAPI.onImageViewerAction(async (action: any) => {
      let updatedImageId = action.imageId;

      switch (action.type) {
        case 'delete':
          handleImageDeleted(action.imageId);
          updatedImageId = null;
          break;
        case 'rename':
          if (action.newName) {
            updateImage(action.imageId, action.newName);
          }
          break;
        case 'toggleFavorite':
          await toggleFavorite(action.imageId);
          break;
        case 'addTag':
          if (action.tag) {
            await addTagToImage(action.imageId, action.tag);
          }
          break;
        case 'removeTag':
          if (action.tag) {
            await removeTagFromImage(action.imageId, action.tag);
          }
          break;
      }

      // If the image was updated (not deleted), broadcast the new state back to viewers
      if (updatedImageId && window.electronAPI?.sendImageViewerUpdate) {
        const updatedImage = useImageStore.getState().images.find(img => img.id === updatedImageId);
        if (updatedImage) {
          window.electronAPI.sendImageViewerUpdate({
            windowId: action.windowId,
            image: serializeImage(updatedImage)
          });
        }
      }
    });

    return () => unsubscribe();
  }, [handleImageDeleted, handleImageRenamed, toggleFavorite, addTagToImage, removeTagFromImage, updateImage, sendImageToViewer]);

  // Listen for actions from popped-out stack windows.
  //
  // A stack window holds a snapshot and an empty store, so a favourite toggled
  // there is a request, not a write: it lands here, on the one store that owns
  // the library. Nothing is broadcast back — the stack window already flipped
  // its own copy optimistically, and the two only diverge if the store refuses
  // (an image deleted while the window was open), where the next open repairs it.
  //
  // A bulk favourite from the selection bar travels as one action and is
  // applied image by image — the same toggle-each semantics the footer gives a
  // mixed selection.
  //
  // An unmerge is likewise a request: the child has no annotations map, so it
  // hands over the ids and this side clears their group ids. The live refresh
  // then carries the smaller stack back to every open window.
  //
  // A delete is the same shape with the file operation already done: the stack
  // window moved the files to the trash (it has the payload's directory paths
  // and must report failures beside the click), so this side only forgets the
  // images in the store, drops them from the selection and purges their caches.
  // The live refresh then carries the smaller stack back to every open window.
  // Shared handler for edits made in a popped-out window (stack, album, or
  // Lens). Favourites and unmerges are writes the owner store must perform;
  // deletes arrive after the child already moved the files to the trash, so
  // this side only forgets them and purges derived caches. The live refresh
  // then carries the result back to every open window.
  const applyChildWindowAction = useCallback(
    async (
      action:
        | { type?: string; imageId?: string; imageIds?: string[] }
        | undefined,
    ) => {
      if (action?.type === 'toggleFavorite' && action.imageId) {
        await toggleFavorite(action.imageId);
        return;
      }
      if (action?.type === 'toggleFavorites' && Array.isArray(action.imageIds)) {
        for (const imageId of action.imageIds) {
          await toggleFavorite(imageId);
        }
        return;
      }
      if (action?.type === 'albumsChanged' || action?.type === 'lensesChanged') {
        // A popped-out collection window wrote shared storage directly. The
        // storage listeners live in this renderer, so re-announce the change
        // locally: the matching view reloads and useCollectionWindowSync pushes
        // a fresh snapshot back to open windows.
        try {
          const module = await import('@ai-images-browser/ai-intelligence');
          const exportName =
            action.type === 'albumsChanged' ? 'notifyAlbumsChanged' : 'notifyLensesChanged';
          const notify = (module as unknown as Record<string, unknown>)[exportName];
          if (typeof notify === 'function') (notify as () => void)();
        } catch {
          // Module unavailable — nothing to refresh in this build.
        }
        return;
      }
      if (action?.type === 'unmerge' && Array.isArray(action.imageIds)) {
        await useImageStore.getState().unmergeImagesFromStack(action.imageIds);
        return;
      }
      if (action?.type === 'delete' && Array.isArray(action.imageIds)) {
        const store = useImageStore.getState();
        const deletedIds = new Set(action.imageIds);
        const deletedImages = store.images.filter((image) => deletedIds.has(image.id));
        // Already gone from the store (a repeated event, or the watcher beat
        // us to it) — nothing left to do.
        if (deletedImages.length === 0) return;

        // One store write for the batch: `removeImages` clears the annotations
        // and pipeline stamps of every removed id and recomputes the derived
        // filters once, rather than once per image. Record the batch for Ctrl+Z
        // first, while its annotations are still in the store.
        store.recordDeletedImagesForUndo(deletedImages);
        store.removeImages(deletedImages.map((image) => image.id));
        store.deselectImages(action.imageIds);
        if (store.selectedImage && deletedIds.has(store.selectedImage.id)) {
          setSelectedImage(null);
        }
        // Not awaited: the files are already gone, and the library should not
        // wait on a cache prune it can rebuild from the next scan anyway.
        void cacheManager.deleteImageCachesFor(deletedImages);
      }
    },
    [toggleFavorite, setSelectedImage],
  );

  useEffect(() => {
    if (!window.electronAPI?.onStackWindowAction) return;
    return window.electronAPI.onStackWindowAction((action) => {
      void applyChildWindowAction(action);
    });
  }, [applyChildWindowAction]);

  useEffect(() => {
    if (!window.electronAPI?.onCollectionWindowAction) return;
    return window.electronAPI.onCollectionWindowAction((action) => {
      void applyChildWindowAction(action);
    });
  }, [applyChildWindowAction]);

  // A popped-out Album window's "Add photos" picker asks for the loaded
  // library list. Answer with a slim snapshot (only fields the picker needs)
  // so a large library doesn't ship its full metadata over IPC.
  useEffect(() => {
    if (!window.electronAPI?.onLibrarySnapshotRequest) return;
    const api = window.electronAPI;
    return api.onLibrarySnapshotRequest((requestId) => {
      if (typeof requestId !== 'string' || !requestId) return;
      const store = useImageStore.getState();
      const unavailable = new Set(
        store.directories
          .filter((directory) => directory.isConnected === false)
          .map((directory) => directory.id),
      );
      const availableImages = store.images.filter(
        (image) => !image.directoryId || !unavailable.has(image.directoryId),
      );
      const imageList = availableImages.map((image) => ({
        id: image.id,
        name: image.name,
        directoryId: image.directoryId,
        fileType: image.fileType,
        prompt: typeof image.prompt === 'string' ? image.prompt : undefined,
        lastModified: image.lastModified,
        dimensions: image.dimensions,
        handlePath: (image.handle as { _filePath?: string } | undefined)?._filePath,
      }));
      api.respondLibrarySnapshot?.(requestId, {
        imageList,
        directoryPaths: collectDirectoryPaths(availableImages, store.directories),
      });
    });
  }, []);

  // Lens actions requested by a popped-out Lens window that need this
  // window's semantic coordinator and full library (Recompute matches,
  // Restore removed photos).
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.onLensActionRequest) return;
    return api.onLensActionRequest((requestId, action) => {
      if (typeof requestId !== 'string' || !requestId) return;
      void (async () => {
        try {
          if (action?.type === 'recompute' && action.lensId) {
            await refreshLensMatches(action.lensId);
          } else if (
            action?.type === 'restore' &&
            action.lensId &&
            Array.isArray(action.imageIds)
          ) {
            await restoreRemovedLensImages(action.lensId, action.imageIds);
          } else {
            throw new Error('Unsupported Lens action.');
          }
          api.respondLensAction?.(requestId, { success: true });
        } catch (error) {
          api.respondLensAction?.(requestId, {
            success: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      })();
    });
  }, []);

  // A child window's Ctrl+Z is forwarded by the main process: the undo stack
  // is owned by this window's store, so the gesture runs here.
  useEffect(() => {
    if (!window.electronAPI?.onUndoRequested) return;
    return window.electronAPI.onUndoRequested(() => {
      void handleUndo();
    });
  }, [handleUndo]);

  // Listen for viewer window closed — only reset selectedImage when all viewer windows are gone
  useEffect(() => {
    if (!window.electronAPI?.onImageViewerClosed) return;

    const unsubscribe = window.electronAPI.onImageViewerClosed((payload) => {
      const windowId = payload?.windowId;
      if (windowId !== undefined) {
        openViewerWindowIds.current.delete(windowId);
      }
      // Clear selection only when no viewer windows remain
      if (openViewerWindowIds.current.size === 0) {
        setClusterNavigationContext(null);
        setSelectedImage(null);
      }
    });

    return () => unsubscribe();
  }, [setSelectedImage, setClusterNavigationContext]);

  // Track newly opened viewer windows via a custom DOM event dispatched by useImageSelection
  useEffect(() => {
    const handler = (e: Event) => {
      const windowId = (e as CustomEvent<{ windowId: number }>).detail?.windowId;
      if (windowId !== undefined) {
        openViewerWindowIds.current.add(windowId);
      }
    };
    window.addEventListener('viewer-window-opened', handler);
    return () => window.removeEventListener('viewer-window-opened', handler);
  }, []);

  // --- Render Logic ---
  const hasDirectories = safeDirectories.length > 0;
  const directoryPath = selectedImage ? safeDirectories.find(d => d.id === selectedImage.directoryId)?.path : undefined;

  const handleAutoTag = useCallback(() => {
    if (!primaryPath) return;
    startAutoTagging(primaryPath, scanSubfolders);
  }, [primaryPath, scanSubfolders, startAutoTagging]);

  const layoutOffset = hasDirectories 
    ? (isSidebarCollapsed ? 'var(--sidebar-collapsed-width)' : 'var(--sidebar-width)') 
    : '0px';

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-gray-900 text-gray-100 font-sans selection:bg-blue-500/30">
      <BrowserCompatibilityWarning />
      
      {/* Spacer for fixed TopMenuBar */}
      <div className="shrink-0 w-full" style={{ height: 'var(--header-height, 44px)' }} />

      <div className="flex flex-1 overflow-hidden relative">
        {hasDirectories && (
          <Sidebar
            isCollapsed={isSidebarCollapsed}
            onToggleCollapse={() => setSidebarCollapsed(!isSidebarCollapsed)}
            filtersDisabled={activeView === 'albums' || activeView === 'lenses'}
            availableModels={availableModels}
            availableBaseModels={availableBaseModels}
            availableLoras={availableLoras}
            availableSchedulers={availableSchedulers}
            selectedModels={selectedModels}
            selectedBaseModels={selectedBaseModels}
            selectedLoras={selectedLoras}
            selectedSchedulers={selectedSchedulers}
            onModelChange={(models) => setSelectedFilters({ models })}
            onBaseModelChange={(baseModels) => setSelectedFilters({ baseModels })}
            onLoraChange={(loras) => setSelectedFilters({ loras })}
            onSchedulerChange={(schedulers) => setSelectedFilters({ schedulers })}
            onClearAllFilters={() => {
              setSelectedFilters({ models: [], baseModels: [], loras: [], schedulers: [] });
              setAdvancedFilters({});
            }}
            advancedFilters={advancedFilters}
            onAdvancedFiltersChange={setAdvancedFilters}
            onClearAdvancedFilters={() => {
              // Megapixels is its own control under Folders now; clearing the
              // Advanced panel must not silently reset it.
              const { megapixels } = useImageStore.getState().advancedFilters || {};
              setAdvancedFilters(megapixels ? { megapixels } : {});
            }}
            availableDimensions={availableDimensions}
            availableAspectRatios={availableAspectRatios}
            isIndexing={indexingState === 'indexing' || indexingState === 'completed'}
            scanSubfolders={scanSubfolders}
            excludedFolders={excludedFolders}
            onManageFolders={handleManageFolders}
          >
            <DirectoryList
              directories={safeDirectories}
              onRemoveDirectory={handleRemoveDirectory}
              onUpdateDirectory={handleUpdateFolder}
              refreshingDirectories={refreshingDirectories}
              onToggleFolderSelection={toggleFolderSelection}
              onClearFolderSelection={clearFolderSelection}
              isFolderSelected={isFolderSelected}
              selectedFolders={selectedFolders}
              includeSubfolders={includeSubfolders}
              onToggleIncludeSubfolders={toggleIncludeSubfolders}
              isIndexing={indexingState === 'indexing' || indexingState === 'paused' || indexingState === 'completed'}
              scanSubfolders={scanSubfolders}
              onRenameFolder={handleFolderRenamed}
            />
          </Sidebar>
        )}
        
        <div className="flex-1 flex flex-col overflow-hidden"
             style={{ marginLeft: layoutOffset }}>
          <main className="flex-1 overflow-hidden relative flex flex-col">
            {/* Back from Stack Button — now handled inside SimilarityStackExpandedView */}
            {/* (libraryStackContext drill-down renders its own back bar) */}

            <div className="flex-1 overflow-y-auto min-h-0 bg-gray-900/40 scrollbar-adaptive">
              {error && (
                <div className="mx-6 bg-red-900/50 text-red-300 p-3 rounded-lg my-4 flex items-center justify-between font-medium">
                  <span>{error}</span>
                  <button
                    onClick={() => setError(null)}
                    className="ml-4 p-1 hover:bg-red-800/50 rounded transition-colors"
                    title="Dismiss message"
                  >
                    <X size={16} />
                  </button>
                </div>
              )}
              
              {success && (
                <Toast
                  message={success}
                  onDismiss={() => setSuccess(null)}
                />
              )}

              {newImagesToast && (
                <div className="fixed bottom-4 right-4 z-50 animate-slide-in-right">
                  <div className="bg-blue-900/90 backdrop-blur-sm text-blue-100 px-4 py-3 rounded-lg shadow-lg flex items-center gap-3 min-w-[300px] max-w-[500px] border border-blue-700/50">
                    <div className="flex items-center gap-2 flex-1">
                      <div className="w-2 h-2 bg-blue-400 rounded-full animate-pulse"></div>
                      <span className="text-sm">
                        <span className="font-semibold">{newImagesToast.count}</span> new image{newImagesToast.count !== 1 ? 's' : ''} detected in <span className="font-semibold">{newImagesToast.directoryName}</span>
                      </span>
                    </div>
                    <button
                      onClick={() => setNewImagesToast(null)}
                      className="p-1 hover:bg-blue-800/50 rounded transition-colors flex-shrink-0"
                      title="Dismiss"
                      aria-label="Dismiss notification"
                    >
                      <X size={16} />
                    </button>
                  </div>
                </div>
              )}

              {!hasDirectories ? (
                <div className="h-full px-6 flex items-center justify-center">
                  <FolderSelector onSelectFolder={handleSelectFolder} />
                </div>
              ) : (
                <div className="h-full">
                  {activeView === 'smart' ? (
                    aiFeaturesEnabled ? <Stacks /> : null
                  ) : activeView === 'albums' ? (
                    aiFeaturesEnabled ? (
                      <AlbumsViewWrapper onToast={setSuccess} />
                    ) : null
                  ) : activeView === 'lenses' ? (
                    aiFeaturesEnabled ? (
                      <LensesViewWrapper onToast={setSuccess} />
                    ) : null
                  ) : activeView === 'model' ? (
                    <ModelView
                      onModelSelect={(modelName) => {
                        setSelectedFilters({ models: [modelName] });
                        setActiveView('library');
                      }}
                      onBaseModelSelect={(baseModel) => {
                        setSelectedFilters({ baseModels: [baseModel] });
                        setActiveView('library');
                      }}
                    />
                  ) : (
                    <div className="h-full">
                      {aiFeaturesEnabled && libraryStackContext ? (
                        <SimilarityStackExpandedView
                          images={safeFilteredImages}
                          onImageClick={handleImageSelection}
                          selectedImages={safeSelectedImages}
                          onBack={() => {
                            setStackingEnabled(true);
                            setLibraryStackContext(null);
                          }}
                          backLabel={libraryStackBackLabel(searchQuery)}
                          onContextMenu={handleContextMenu}
                        />
                      ) : viewMode === 'grid' ? (
                        <ImageGrid
                          images={safeFilteredImages}
                          onImageClick={handleImageSelection}
                          selectedImages={safeSelectedImages}
                          semanticHitIds={semanticHitIds}
                          aiTagHitIds={aiTagHitIds}
                        />
                      ) : (
                        <ImageTable
                          images={safeFilteredImages}
                          onImageClick={handleImageSelection}
                          selectedImages={safeSelectedImages}
                          semanticHitIds={semanticHitIds}
                          aiTagHitIds={aiTagHitIds}
                        />
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </main>
          
          {activeView === 'library' && (
            /* Stacking is suspended while a stack drill-down is open (opening
               one calls setStackingEnabled(false)); showing the toggle there
               would let it turn stacking back on underneath the open stack. */
            <Footer
              viewMode={viewMode}
              onViewModeChange={toggleViewMode}
              filteredCount={safeFilteredImages.length}
              totalCount={selectionTotalImages}
              enrichmentProgress={enrichmentProgress}
              autoTaggingProgress={autoTaggingProgress}
              clusteringProgress={clusteringProgress}
              similarityGroupProgress={similarityGroupProgress}
              onCancelAutoTag={cancelAutoTagging}
              onCancelClustering={cancelClustering}
              onCancelSemanticIndex={cancelSemanticIndexing}
              showStackingToggle={!libraryStackContext}
              showAutoTag={true}
              onAutoTag={handleAutoTag}
              isAutoTagging={isAutoTagging}
              hasDirectories={hasDirectories}
            >
              {hasDirectories && (
                <GridToolbar
                  selectedImages={safeSelectedImages}
                  images={safeFilteredImages}
                  directories={safeDirectories}
                  onDeleteSelected={handleDeleteSelectedImages}
                  onClearSelection={clearSelection}
                  onMergeSelected={mergeSelectedToStack}
                  isInStackView={!!libraryStackContext}
                  onUnmergeSelected={unmergeSelectedFromStack}
                  onAddToAlbum={
                    aiFeaturesEnabled ? () => setIsAddToAlbumOpen(true) : undefined
                  }
                />
              )}
            </Footer>
          )}
        </div>
      </div>

      {/* In Electron mode, ImageModal opens in a separate window via IPC.
          In browser mode, fall back to the in-app overlay modal. */}
      {!isElectron && selectedImage && (
        <ImageModal
          image={selectedImage}
          onClose={handleCloseImageModal}
          onImageDeleted={handleImageDeleted}
          onImageRenamed={handleImageRenamed}
          currentIndex={getCurrentImageIndex()}
          totalImages={navigationImages.length}
          onNavigateNext={handleImageModalNavigateNext}
          onNavigatePrevious={handleImageModalNavigatePrevious}
          directoryPath={directoryPath || ''}
          isIndexing={indexingState === 'indexing'}
          nextImage={navigationImages[(getCurrentImageIndex() + 1) % navigationImages.length]}
          previousImage={navigationImages[(getCurrentImageIndex() - 1 + navigationImages.length) % navigationImages.length]}
        />
      )}

      {/* "Add to Album" from the library selection — premium-only. The album
          storage and dialog live in the ai-intelligence module; App supplies
          only the selected images. */}
      {isAddToAlbumOpen && aiFeaturesEnabled && (
        <AddToAlbumDialogWrapper
          images={images.filter((image) => safeSelectedImages.has(image.id))}
          onClose={() => setIsAddToAlbumOpen(false)}
          onAdded={(albumName, addedCount) => {
            setIsAddToAlbumOpen(false);
            setSuccess(
              `${addedCount} ${addedCount === 1 ? 'photo' : 'photos'} added to “${albumName}”.`,
            );
          }}
        />
      )}

      <SettingsModal
        isOpen={isSettingsModalOpen}
        onClose={() => {
          setIsSettingsModalOpen(false);
        }}
        initialTab={settingsTab}
        directories={safeDirectories}
        onAddFolder={handleSelectFolder}
        onRemoveFolder={handleRemoveDirectory}
        onRenameFolder={handleFolderRenamed}
        onReprocessImages={handleReprocessImages}
        reprocessing={reprocessing}
      />


      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        commands={commands}
      />

      <HotkeyHelp
        isOpen={isHotkeyHelpOpen}
        onClose={() => setIsHotkeyHelpOpen(false)}
        onOpenSettings={handleOpenHotkeySettings}
      />

      <TopMenuBar
        onOpenSettings={(tab) => handleOpenSettings(tab || 'general')}
        onAddFolder={handleSelectFolder}
        onToggleView={toggleViewMode}
        onUndo={() => void handleUndo()}
        hasUndo={undoAvailable}
        isSidebarCollapsed={isSidebarCollapsed}
        hasDirectories={hasDirectories}
        activeView={activeView}
        onLibraryViewChange={setActiveView}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        sortOrder={sortOrder}
        onSortOrderChange={imageStoreSetSortOrder}
        onReshuffle={reshuffle}
        semanticActive={semanticActive}
        lensDetailOpen={activeView === 'lenses' && !!openLensId}
      />

      {/* Right-click context menu (same as the library grid/table/stacks view) */}
      {contextMenu.visible && (
        <div
          className="fixed z-[60] bg-gray-800 border border-gray-600 rounded-lg shadow-xl py-1 min-w-[160px] context-menu-class"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          <button
            onClick={copyImage}
            className="w-full text-left px-4 py-2 text-sm text-gray-200 hover:bg-gray-700 hover:text-white transition-colors flex items-center gap-2"
          >
            <Copy className="w-4 h-4" />
            Copy to Clipboard
          </button>

          <div className="border-t border-gray-600 my-1"></div>

          <button
            onClick={copyPrompt}
            className="w-full text-left px-4 py-2 text-sm text-gray-200 hover:bg-gray-700 hover:text-white transition-colors flex items-center gap-2"
            disabled={!contextMenu.image?.prompt && !(contextMenu.image?.metadata as any)?.prompt}
          >
            <Copy className="w-4 h-4" />
            Copy Prompt
          </button>
          <button
            onClick={copyNegativePrompt}
            className="w-full text-left px-4 py-2 text-sm text-gray-200 hover:bg-gray-700 hover:text-white transition-colors flex items-center gap-2"
            disabled={!contextMenu.image?.negativePrompt && !(contextMenu.image?.metadata as any)?.negativePrompt}
          >
            <Copy className="w-4 h-4" />
            Copy Negative Prompt
          </button>
          <button
            onClick={copySeed}
            className="w-full text-left px-4 py-2 text-sm text-gray-200 hover:bg-gray-700 hover:text-white transition-colors flex items-center gap-2"
            disabled={!contextMenu.image?.seed && !(contextMenu.image?.metadata as any)?.seed}
          >
            <Copy className="w-4 h-4" />
            Copy Seed
          </button>
          <button
            onClick={copyModel}
            className="w-full text-left px-4 py-2 text-sm text-gray-200 hover:bg-gray-700 hover:text-white transition-colors flex items-center gap-2"
            disabled={!contextMenu.image?.models?.[0] && !(contextMenu.image?.metadata as any)?.model}
          >
            <Copy className="w-4 h-4" />
            Copy Model
          </button>

          <div className="border-t border-gray-600 my-1"></div>

          <button
            onClick={copyRawMetadata}
            className="w-full text-left px-4 py-2 text-sm text-gray-200 hover:bg-gray-700 hover:text-white transition-colors flex items-center gap-2"
            disabled={!contextMenu.image?.metadata}
          >
            <Copy className="w-4 h-4" />
            Copy Raw Metadata
          </button>

          <div className="border-t border-gray-600 my-1"></div>

          {/* Both stack items are decided when the menu opens (see
              useContextMenu): one needs Electron child windows, the other only
              needs a stack of 2+ members. */}
          {contextMenu.stackImageIds && contextMenu.stackImageIds.length > 1 && (
            <button
              onClick={selectAllInStack}
              className="w-full text-left px-4 py-2 text-sm text-gray-200 hover:bg-gray-700 hover:text-white transition-colors flex items-center gap-2"
            >
              <CheckSquare className="w-4 h-4" />
              Select All {contextMenu.stackImageIds.length} Images in Stack
            </button>
          )}
          {contextMenu.canOpenStackInNewWindow && (
            <button
              onClick={openStackInNewWindow}
              className="w-full text-left px-4 py-2 text-sm text-gray-200 hover:bg-gray-700 hover:text-white transition-colors flex items-center gap-2"
            >
              <Layers className="w-4 h-4" />
              Open Stack in New Window
            </button>
          )}

          <button
            onClick={copyPath}
            className="w-full text-left px-4 py-2 text-sm text-gray-200 hover:bg-gray-700 hover:text-white transition-colors flex items-center gap-2"
          >
            <Copy className="w-4 h-4" />
            Copy Image Path
          </button>

          <button
            onClick={openWithNativeViewer}
            className="w-full text-left px-4 py-2 text-sm text-gray-200 hover:bg-gray-700 hover:text-white transition-colors flex items-center gap-2"
          >
            <ExternalLink className="w-4 h-4" />
            Open in Native Viewer
          </button>

          <button
            onClick={showInFolder}
            className="w-full text-left px-4 py-2 text-sm text-gray-200 hover:bg-gray-700 hover:text-white transition-colors flex items-center gap-2"
          >
            <Folder className="w-4 h-4" />
            Show in Folder
          </button>
        </div>
      )}
    </div>
  );
}
