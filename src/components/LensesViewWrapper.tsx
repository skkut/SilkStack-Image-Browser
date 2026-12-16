import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { IndexedImage } from '../types';
import { useImageStore, refreshLensMatches, restoreRemovedLensImages } from '../store/useImageStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { thumbnailManager } from '../services/thumbnailManager';
import { useAiFeaturesEnabled, useAiModelFeaturesEnabled } from '../services/aiFeatureAccess';
import { useContextMenu } from '../hooks/useContextMenu';
import { compactOpenHint, useImageSelection } from '../hooks/useImageSelection';
import { safeLazy } from '../utils/safeLazy';
import { matchImageSearch, parseSearchTerms } from '../utils/imageSearch';
import ImageContextMenu from './ImageContextMenu';
import ImageGrid from './ImageGrid';
import GridToolbar from './GridToolbar';
import AddToAlbumDialogWrapper from './AddToAlbumDialogWrapper';
import Footer from './Footer';
import SimilarityStackExpandedView from './SimilarityStackExpandedViewWrapper';
import { collectGroupMembers } from '../utils/stackGroupKey';
import {
  canOpenCollectionWindow,
  openCollectionInNewWindow,
} from '../services/collectionWindowService';

// Lazy-load the package's LensesView when AI features are available. The
// compile-time ternary lets Vite/Rollup tree-shake the import() entirely
// when VITE_AI_FEATURES_AVAILABLE is false.
const LensesViewInner = import.meta.env.VITE_AI_FEATURES_AVAILABLE
  ? safeLazy(
      () => import('@ai-images-browser/ai-intelligence'),
      'LensesView',
      (mod) => (mod as any).LensesView,
    )
  : null;

/** Strip non-serializable handles before sending an image list to a child window. */
function serializeImage(image: IndexedImage): Record<string, unknown> {
  const serializable: Record<string, unknown> = { ...image };
  delete serializable.handle;
  delete serializable.thumbnailHandle;
  return serializable;
}

/** The grid contract the package passes back for the open Lens. */
interface LensPhotoGridSpec {
  lensId: string;
  images: Array<{ id: string } & Record<string, unknown>>;
  selectedImageIds: ReadonlySet<string>;
  onImageClick: (
    image: { id: string } & Record<string, unknown>,
    event: React.MouseEvent,
  ) => void;
}

interface LensesViewWrapperProps {
  /** Show a transient message in the app's success banner (manual album add). */
  onToast?: (message: string) => void;
}

/**
 * Bridges the app's Zustand stores to the module's LensesView.
 *
 * The module owns Lenses end-to-end (storage, matching and UI). The open tree
 * supplies what it uniquely has:
 *  - the full library image list (NOT the filtered list — Lens membership is
 *    derived and must not change when a sidebar filter does),
 *  - thumbnail generation (the file handles live here),
 *  - the image viewer, wired with the Lens's own order as the navigation
 *    list so prev/next never leave the Lens,
 *  - the Library's own ImageGrid and selection store, so the Lens view has
 *    the same justified layout, multi-select, Shift ranges and footer actions,
 *  - the shared right-click menu,
 *  - the ONE semantic coordinator, lent to the module as `onMatchLens`.
 */
const LensesViewWrapper: React.FC<LensesViewWrapperProps> = ({ onToast }) => {
  const aiFeaturesEnabled = useAiFeaturesEnabled();
  // Matching needs the master AI toggle AND the license; the TAB itself only
  // needs the license, so an AI-off user can still create/edit Lenses and see
  // their stored memberships.
  const matchingAvailable = useAiModelFeaturesEnabled();
  const images = useImageStore((state) => state.images);
  const directories = useImageStore((state) => state.directories);
  const annotations = useImageStore((state) => state.annotations);
  const libraryStackContext = useImageStore((state) => state.libraryStackContext);
  const setLibraryStackContext = useImageStore((state) => state.setLibraryStackContext);
  const setStackingEnabled = useImageStore((state) => state.setStackingEnabled);
  const isLoading = useImageStore((state) => state.isLoading);
  const indexingState = useImageStore((state) => state.indexingState);
  const setSelectedImage = useImageStore((state) => state.setSelectedImage);
  const selectSingleImage = useImageStore((state) => state.selectSingleImage);
  const setClusterNavigationContext = useImageStore(
    (state) => state.setClusterNavigationContext,
  );
  const setOpenLensId = useImageStore((state) => state.setOpenLensId);
  const selectedImages = useImageStore((state) => state.selectedImages);
  const deselectImages = useImageStore((state) => state.deselectImages);
  const mergeSelectedToStack = useImageStore((state) => state.mergeSelectedToStack);
  const { handleDeleteSelectedImages, clearSelection } = useImageSelection();
  const [isAddToAlbumOpen, setIsAddToAlbumOpen] = useState(false);

  const alwaysShowFilenames = useSettingsStore((state) => state.alwaysShowFilenames);
  const displayStarredFirst = useSettingsStore((state) => state.displayStarredFirst);
  const thumbnailsDisabled = useSettingsStore((state) => state.disableThumbnails);
  // Lenses have their own zoom bucket: the tab's slider must not move the
  // library or Albums grids. `?? 320` backfills a settings file written
  // before the bucket existed.
  const lensesImageSize = useSettingsStore(
    (state) => state.viewZoomLevels.lenses ?? 320,
  );
  const viewMode = useSettingsStore((state) => state.viewMode);
  const toggleViewMode = useSettingsStore((state) => state.toggleViewMode);

  // The top-bar search/sort now apply to Lenses too. Search uses the SAME
  // predicate as the library (utils/imageSearch), so a query returns the same
  // photos in both places. Filters stay off in Lenses by design.
  const searchQuery = useImageStore((state) => state.searchQuery);
  const sortOrder = useImageStore((state) => state.sortOrder);
  const randomSeed = useImageStore((state) => state.randomSeed);
  const baseModelTableVersion = useImageStore(
    (state) => state.baseModelTableVersion,
  );
  const searchMatcher = useMemo<((image: IndexedImage) => boolean) | null>(() => {
    const terms = parseSearchTerms(searchQuery);
    if (terms.length === 0) return null;
    // Rebuilt when the base-model table changes: the resolved base model is
    // part of the catalog search text.
    return (image) => matchImageSearch(image, terms).matched;
  }, [baseModelTableVersion, searchQuery]);

  const {
    contextMenu,
    showContextMenu,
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
    selectAllInStack,
  } = useContextMenu();

  const handleRequestThumbnail = useCallback((imageId: string) => {
    const current = useImageStore.getState().images.find((image) => image.id === imageId);
    if (current) {
      void thumbnailManager.ensureThumbnail(current);
    }
  }, []);

  // Photos whose folder is disconnected are hidden — the membership row is
  // kept and reappears when the folder reconnects.
  const unavailableDirectoryIds = useMemo(
    () =>
      new Set(
        directories
          .filter((directory) => directory.isConnected === false)
          .map((directory) => directory.id),
      ),
    [directories],
  );

  const handleImageClick = useCallback(
    (
      image: { id: string },
      event: React.MouseEvent,
      sequence: Array<{ id: string }>,
    ) => {
      const store = useImageStore.getState();
      const byId = new Map(store.images.map((candidate) => [candidate.id, candidate]));
      const clicked = byId.get(image.id);
      if (!clicked) return;

      const ordered = sequence
        .map((candidate) => byId.get(candidate.id))
        .filter((candidate): candidate is IndexedImage => Boolean(candidate));
      const navigationList = ordered.length > 0 ? ordered : [clicked];
      const index = Math.max(
        0,
        navigationList.findIndex((candidate) => candidate.id === clicked.id),
      );

      // Same gestures as the Library grid; the range is measured in the
      // Lens's display order (the package supplies it), never the library's.
      if (event.shiftKey && store.selectedImages.size > 0) {
        store.selectImageRange(
          clicked.id,
          navigationList.map((candidate) => candidate.id),
        );
        return;
      }
      if (event.ctrlKey || event.metaKey) {
        store.toggleImageSelection(clicked.id);
        return;
      }

      // The modal (browser) and the viewer window's next/previous IPC both
      // read this context, so navigation stays inside the Lens.
      setClusterNavigationContext(navigationList);
      setSelectedImage(clicked);
      selectSingleImage(clicked.id);

      if (window.electronAPI?.openImageViewer) {
        const directoryPath =
          store.directories.find((directory) => directory.id === clicked.directoryId)?.path ??
          '';
        window.electronAPI
          .openImageViewer({
            imageId: clicked.id,
            directoryPath,
            currentIndex: index,
            totalImages: navigationList.length,
            imageList: navigationList.map(serializeImage),
            ...compactOpenHint(clicked),
          })
          .then((result) => {
            if (result?.success && result.windowId !== undefined) {
              window.dispatchEvent(
                new CustomEvent('viewer-window-opened', {
                  detail: { windowId: result.windowId },
                }),
              );
            }
          })
          .catch(() => {
            // Ignore errors from window opening.
          });
      }
    },
    [selectSingleImage, setClusterNavigationContext, setSelectedImage],
  );

  const handleContextMenu = useCallback(
    (image: { id: string }, event: React.MouseEvent) => {
      const store = useImageStore.getState();
      const concrete = store.images.find((candidate) => candidate.id === image.id);
      if (!concrete) return;
      const directoryPath = store.directories.find(
        (directory) => directory.id === concrete.directoryId,
      )?.path;
      showContextMenu(event, concrete, directoryPath);
    },
    [showContextMenu],
  );

  const handleToggleImageSelection = useCallback((image: { id: string }) => {
    useImageStore.getState().toggleImageSelection(image.id);
  }, []);

  /**
   * Hand the package the SAME grid the Library uses: justified rows, the
   * library selection store, drag-select, context menu and hover previews.
   * Stacking follows the global setting. Clicking a stack card opens the
   * Library's drill-down, narrowed to the Lens's own members (the package
   * supplies the Lens's ordered rows).
   */
  const renderPhotoGrid = useCallback(
    (grid: LensPhotoGridSpec) => {
      if (libraryStackContext) {
        const members = collectGroupMembers(
          images,
          annotations,
          libraryStackContext.groupKey,
        );
        const stackImages = (
          grid.images as unknown as IndexedImage[]
        ).filter((image) => members.has(image.id));
        if (stackImages.length >= 2) {
          return (
            <SimilarityStackExpandedView
              images={stackImages}
              onImageClick={(image, event) =>
                handleImageClick(image, event, stackImages)
              }
              selectedImages={selectedImages}
              onBack={() => {
                setStackingEnabled(true);
                setLibraryStackContext(null);
              }}
              backLabel="Lens"
              onContextMenu={(image, event) => handleContextMenu(image, event)}
              imageSize={lensesImageSize}
            />
          );
        }
      }

      return (
        <ImageGrid
          images={grid.images as unknown as IndexedImage[]}
          onImageClick={
            grid.onImageClick as unknown as React.ComponentProps<
              typeof ImageGrid
            >['onImageClick']
          }
          selectedImages={selectedImages}
          imageSizeOverride={lensesImageSize}
          scrollKeyOverride={`lens:${grid.lensId}`}
          disableFocus
        />
      );
    },
    [
      annotations,
      handleContextMenu,
      handleImageClick,
      images,
      lensesImageSize,
      libraryStackContext,
      selectedImages,
      setLibraryStackContext,
      setStackingEnabled,
    ],
  );

  // The module embeds the concept through the app's ONE semantic coordinator
  // and recomputes membership from the persisted index. With AI features off,
  // the view defers matching; this guard is the belt-and-braces case.
  const handleMatchLens = useCallback(
    async (lensId: string): Promise<void> => {
      if (!matchingAvailable) {
        throw new Error(
          'AI features are off. Turn on AI features to compute matches.',
        );
      }
      await refreshLensMatches(lensId);
    },
    [matchingAvailable],
  );

  // Removing photos from a Lens drops them from the library selection too.
  const handleDeselectImages = useCallback(
    (imageIds: readonly string[]) => {
      deselectImages(imageIds);
    },
    [deselectImages],
  );

  // Restoring a removed photo deletes its exclusion and re-evaluates it
  // against the stored concept vector (model-free, works with AI off).
  const handleRestoreLensImages = useCallback(
    async (lensId: string, imageIds: string[]): Promise<void> => {
      await restoreRemovedLensImages(lensId, imageIds);
    },
    [],
  );

  // The view owns when it is on the overview vs a Lens detail. Clearing on
  // unmount prevents a stale Relevance option after a tab switch.
  const handleDetailChange = useCallback(
    (lensId: string | null) => {
      setOpenLensId(lensId);
    },
    [setOpenLensId],
  );

  useEffect(
    () => () => {
      setOpenLensId(null);
    },
    [setOpenLensId],
  );

  // Open the current Lens in its own window: resolve its member ids against
  // the library and drop images from disconnected folders.
  const handleOpenInNewWindow = useCallback(
    (info: { id: string; name: string; description?: string; imageIds: string[] }) => {
      const store = useImageStore.getState();
      const byId = new Map(store.images.map((image) => [image.id, image]));
      const unavailable = new Set(
        store.directories
          .filter((directory) => directory.isConnected === false)
          .map((directory) => directory.id),
      );
      const memberImages = info.imageIds
        .map((id) => byId.get(id))
        .filter((image): image is IndexedImage => Boolean(image))
        .filter(
          (image) => !image.directoryId || !unavailable.has(image.directoryId),
        );
      void openCollectionInNewWindow({
        kind: 'lens',
        collectionId: info.id,
        name: info.name,
        description: info.description,
        images: memberImages,
        directories: store.directories,
      }).then((opened) => {
        if (!opened) onToast?.('Could not open a new window.');
      });
    },
    [onToast],
  );

  if (!aiFeaturesEnabled || !LensesViewInner) {
    return null;
  }

  const Inner = LensesViewInner;

  return (
    <>
      <Inner
        images={images as any}
        onImageClick={handleImageClick}
        onContextMenu={handleContextMenu}
        onRequestThumbnail={handleRequestThumbnail}
        thumbnailsDisabled={thumbnailsDisabled}
        alwaysShowFilenames={alwaysShowFilenames}
        imageSize={lensesImageSize}
        footer={
          <Footer
            viewMode={viewMode}
            onViewModeChange={toggleViewMode}
            showStackingToggle={!libraryStackContext}
          >
            {selectedImages.size > 0 && (
              <GridToolbar
                selectedImages={selectedImages}
                images={images}
                directories={directories}
                onDeleteSelected={handleDeleteSelectedImages}
                onClearSelection={clearSelection}
                onMergeSelected={mergeSelectedToStack}
                onAddToAlbum={
                  aiFeaturesEnabled ? () => setIsAddToAlbumOpen(true) : undefined
                }
                showActiveFilters={false}
              />
            )}
          </Footer>
        }
        selectedImageIds={selectedImages}
        onToggleImageSelection={handleToggleImageSelection}
        renderPhotoGrid={renderPhotoGrid}
        searchQuery={searchQuery}
        searchMatcher={searchMatcher}
        sortOrder={sortOrder}
        displayStarredFirst={displayStarredFirst}
        randomSeed={randomSeed}
        libraryLoading={isLoading || indexingState === 'indexing'}
        unavailableDirectoryIds={unavailableDirectoryIds}
        onOpenInNewWindow={
          canOpenCollectionWindow() ? handleOpenInNewWindow : undefined
        }
        onMatchLens={handleMatchLens}
        matchingAvailable={matchingAvailable}
        onDeselectImages={handleDeselectImages}
        onRestoreLensImages={handleRestoreLensImages}
        onDetailChange={handleDetailChange}
      />

      <ImageContextMenu
        contextMenu={contextMenu}
        onCopyImage={copyImage}
        onCopyPrompt={copyPrompt}
        onCopyNegativePrompt={copyNegativePrompt}
        onCopySeed={copySeed}
        onCopyModel={copyModel}
        onCopyRawMetadata={copyRawMetadata}
        onCopyPath={copyPath}
        onOpenWithNativeViewer={openWithNativeViewer}
        onShowInFolder={showInFolder}
        onOpenStackInNewWindow={openStackInNewWindow}
        onSelectAllInStack={selectAllInStack}
      />

      {isAddToAlbumOpen && aiFeaturesEnabled && (
        <AddToAlbumDialogWrapper
          images={images.filter((image) => selectedImages.has(image.id))}
          onClose={() => setIsAddToAlbumOpen(false)}
          onAdded={(albumName, addedCount) => {
            setIsAddToAlbumOpen(false);
            onToast?.(
              `${addedCount} ${addedCount === 1 ? 'photo' : 'photos'} added to “${albumName}”.`,
            );
          }}
        />
      )}
    </>
  );
};

export default LensesViewWrapper;
