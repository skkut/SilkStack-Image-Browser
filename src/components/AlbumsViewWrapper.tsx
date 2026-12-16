import React, { useCallback, useMemo, useState } from 'react';
import type { IndexedImage } from '../types';
import { useImageStore } from '../store/useImageStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { thumbnailManager } from '../services/thumbnailManager';
import { useAiFeaturesEnabled } from '../services/aiFeatureAccess';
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
import { getImageAbsolutePath } from '../utils/pathUtils';
import { useAlbumLoraCaptionsAdapter } from '../hooks/useAlbumLoraCaptionsAdapter';

// Lazy-load the package's AlbumsView when AI features are available. The
// compile-time ternary lets Vite/Rolldown tree-shake the import() entirely
// when VITE_AI_FEATURES_AVAILABLE is false.
const AlbumsViewInner = import.meta.env.VITE_AI_FEATURES_AVAILABLE
  ? safeLazy(
      () => import('@ai-images-browser/ai-intelligence'),
      'AlbumsView',
      (mod) => (mod as any).AlbumsView,
    )
  : null;

/** Strip non-serializable handles before sending an image list to a child window. */
function serializeImage(image: IndexedImage): Record<string, unknown> {
  const serializable: Record<string, unknown> = { ...image };
  delete serializable.handle;
  delete serializable.thumbnailHandle;
  return serializable;
}

/** The grid contract the package passes back for the open album. */
interface AlbumPhotoGridSpec {
  albumId: string;
  images: Array<{ id: string } & Record<string, unknown>>;
  selectedImageIds: ReadonlySet<string>;
  onImageClick: (
    image: { id: string } & Record<string, unknown>,
    event: React.MouseEvent,
  ) => void;
}

interface AlbumsViewWrapperProps {
  /** Show a transient message in the app's success banner (album actions). */
  onToast?: (message: string) => void;
}

/**
 * Bridges the app's Zustand stores to the module's AlbumsView.
 *
 * The module owns albums end-to-end (storage + UI). The open tree supplies
 * only what it uniquely has:
 *  - the full library image list (NOT the filtered list — albums are curated
 *    collections and must not change when a sidebar filter does),
 *  - thumbnail generation (the file handles live here),
 *  - the image viewer, wired with the album's own order as the navigation
 *    list so prev/next never leave the album,
 *  - the Library's own ImageGrid and selection store, so the album view has
 *    the same justified layout, multi-select, Shift ranges and footer actions,
 *  - the shared right-click menu.
 */
const AlbumsViewWrapper: React.FC<AlbumsViewWrapperProps> = ({ onToast }) => {
  const aiFeaturesEnabled = useAiFeaturesEnabled();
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
  const selectedImages = useImageStore((state) => state.selectedImages);
  const mergeSelectedToStack = useImageStore((state) => state.mergeSelectedToStack);
  const { handleDeleteSelectedImages, clearSelection } = useImageSelection();
  const [isAddToAlbumOpen, setIsAddToAlbumOpen] = useState(false);

  const alwaysShowFilenames = useSettingsStore((state) => state.alwaysShowFilenames);
  const displayStarredFirst = useSettingsStore((state) => state.displayStarredFirst);
  const thumbnailsDisabled = useSettingsStore((state) => state.disableThumbnails);
  // Albums have their own zoom bucket: the tab's slider must not move the
  // library grid. `?? 320` is a belt-and-braces fallback for a settings file
  // written before the bucket existed (the store backfills it on rehydrate).
  const albumsImageSize = useSettingsStore(
    (state) => state.viewZoomLevels.albums ?? 320,
  );
  const viewMode = useSettingsStore((state) => state.viewMode);
  const toggleViewMode = useSettingsStore((state) => state.toggleViewMode);

  // The top-bar search/sort now apply to Albums too. Search uses the SAME
  // predicate as the library (utils/imageSearch), so a query returns the same
  // photos in both places. Filters stay off in Albums by design.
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

  // ── Albums LoRA captions adapter (vision model + dataset export) ────
  // Shared with the popped-out Album window (hooks/useAlbumLoraCaptionsAdapter).
  const resolveCaptionImagePath = useCallback(
    (image: { id: string; name?: string }): string => {
      const store = useImageStore.getState();
      const concrete =
        store.images.find((candidate) => candidate.id === image.id) ??
        (image as unknown as IndexedImage);
      const directoryPath =
        store.directories.find((directory) => directory.id === concrete.directoryId)?.path ??
        '';
      return getImageAbsolutePath(concrete, directoryPath);
    },
    [],
  );
  const loraCaptionsAdapter = useAlbumLoraCaptionsAdapter(resolveCaptionImagePath);

  // The Add photos picker follows the library's connected-drive rule: a
  // detached folder contributes nothing. Existing album entries are kept but
  // hidden while their folder is offline (see AlbumsView's prop docs).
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
      // album's display order (the package supplies it), never the library's.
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

      // The modal (browser) and the viewer window's next/previous IPC both read
      // this context, so navigation stays inside the album.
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

  // Hand the package the SAME grid the Library uses: justified rows, the
  // library selection store, drag-select, context menu and hover previews.
  // Stacking follows the global setting — the SAME grid grouping the Library
  // uses. Clicking a stack card opens the Library's drill-down, narrowed to
  // the album's own members (the package supplies the album's ordered rows).
  const renderPhotoGrid = useCallback(
    (grid: AlbumPhotoGridSpec) => {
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
              backLabel="Album"
              onContextMenu={(image, event) => handleContextMenu(image, event)}
              imageSize={albumsImageSize}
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
          imageSizeOverride={albumsImageSize}
          scrollKeyOverride={`album:${grid.albumId}`}
          disableFocus
        />
      );
    },
    [
      albumsImageSize,
      annotations,
      handleContextMenu,
      handleImageClick,
      images,
      libraryStackContext,
      selectedImages,
      setLibraryStackContext,
      setStackingEnabled,
    ],
  );

  // Open the current album in its own window: resolve the album's member ids
  // against the library, drop images from disconnected folders, and hand the
  // snapshot to the main process.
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
        kind: 'album',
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

  if (!aiFeaturesEnabled || !AlbumsViewInner) {
    return null;
  }

  const Inner = AlbumsViewInner;

  return (
    <>
      <Inner
        images={images as any}
        onImageClick={handleImageClick}
        onContextMenu={handleContextMenu}
        onRequestThumbnail={handleRequestThumbnail}
        thumbnailsDisabled={thumbnailsDisabled}
        alwaysShowFilenames={alwaysShowFilenames}
        imageSize={albumsImageSize}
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
        loraCaptions={loraCaptionsAdapter}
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

export default AlbumsViewWrapper;
