import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Aperture, Images, Minus, Star, Trash2, X } from 'lucide-react';
import {
  type CollectionWindowPayload,
  type Directory,
  type ImageAnnotations,
  type IndexedImage,
} from '../types';
import ImageGrid from './ImageGrid';
import ImageContextMenu from './ImageContextMenu';
import SimilarityStackExpandedViewWrapper from './SimilarityStackExpandedViewWrapper';
import { useContextMenu } from '../hooks/useContextMenu';
import { buildSubGroups } from '../hooks/useImageStacking';
import { getImageMediaUrl } from '../utils/mediaUrl';
import { compactOpenHint } from '../hooks/useImageSelection';
import { serializeStackImages } from '../services/stackWindowService';
import { FileOperations } from '../services/fileOperations';
import { collectGroupMembers } from '../utils/stackGroupKey';
import { useSettingsStore } from '../store/useSettingsStore';
import { useImageStore } from '../store/useImageStore';

/**
 * CollectionWindow — an Album or a Lens popped out into its own Electron
 * window (`?collectionWindow=true`).
 *
 * Same contract as StackWindow: this is a separate renderer whose image store
 * starts empty. The collection's members arrive as a snapshot payload and are
 * placed into this window's own store so the Library's ImageGrid works
 * unchanged — justified layout, stacking, drag-select, keyboard navigation,
 * drag-out, and the shared right-click menu. The window holds only the
 * collection's images; the window that owns the library receives favourite
 * and delete actions over IPC and pushes live refreshes back.
 *
 * File operations (delete to trash, copy image/prompt/path, show in folder,
 * open in the native viewer, drag files out, open the image viewer) run in
 * this window using the payload's directory paths, exactly as in StackWindow.
 * Favourites and deletes that succeed here are forwarded to the owner store.
 */

const DRAG_BAR_HEIGHT = 32;

const TEXT_ENTRY_INPUT_TYPES = new Set([
  'text', 'search', 'email', 'url', 'password', 'tel', 'number',
]);

const isTextEntryTarget = (target: EventTarget | null): boolean => {
  const element = target as HTMLElement | null;
  if (!element || !element.tagName) return false;
  if (element.isContentEditable) return true;
  if (element.tagName === 'TEXTAREA') return true;
  if (element.tagName !== 'INPUT') return false;
  const type = (element as HTMLInputElement).type || 'text';
  return TEXT_ENTRY_INPUT_TYPES.has(type.toLowerCase());
};

const toArrayBuffer = (data: ArrayBuffer | ArrayBufferView): ArrayBuffer => {
  if (data instanceof ArrayBuffer) return data;
  const view = data as ArrayBufferView;
  const copy = new Uint8Array(view.byteLength);
  copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return copy.buffer;
};

/**
 * Rebuild an `IndexedImage` from its wire form.
 *
 * Unlike the stack window's stub (which deliberately omits `getFile` and
 * relies on the media-protocol fallback), this window hands the image to
 * `ImageGrid`; its thumbnail manager calls `handle.getFile()` for a cache
 * miss, so the stub fetches the media URL and produces a real File. The
 * `_filePath` field also keeps every path-based action working.
 */
const reconstructImage = (raw: any): IndexedImage => {
  const { handlePath, handle: _handle, ...rest } = raw;
  const rebuilt = {
    ...rest,
    thumbnailUrl: undefined,
    thumbnailStatus: 'pending',
    thumbnailHandle: undefined,
  } as IndexedImage;

  rebuilt.handle = {
    name: raw.name,
    kind: 'file' as const,
    ...(handlePath ? { _filePath: handlePath } : {}),
    async getFile() {
      const url = getImageMediaUrl(rebuilt);
      if (!url) throw new Error('File location is unavailable.');
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to read file (HTTP ${response.status})`);
      }
      const blob = await response.blob();
      return new File([blob], raw.name || 'image', {
        type: blob.type || raw.fileType || '',
      });
    },
  } as unknown as FileSystemFileHandle;

  return rebuilt;
};

const buildDirectories = (paths: Record<string, string>): Directory[] =>
  Object.entries(paths).map(([id, dirPath]) => {
    const parts = dirPath.split(/[/\\]/).filter(Boolean);
    return {
      id,
      path: dirPath,
      name: parts[parts.length - 1] || dirPath,
      visible: true,
      isConnected: true,
    } as unknown as Directory;
  });

const CollectionWindow: React.FC = () => {
  const images = useImageStore((state) => state.images);
  const selectedImages = useImageStore((state) => state.selectedImages);
  const libraryStackContext = useImageStore((state) => state.libraryStackContext);
  const annotations = useImageStore((state) => state.annotations);
  const sortOrder = useImageStore((state) => state.sortOrder);
  const randomSeed = useImageStore((state) => state.randomSeed);
  const displayStarredFirst = useSettingsStore((state) => state.displayStarredFirst);
  const stackGroupByDimensions = useSettingsStore((state) => state.stackGroupByDimensions);
  const [payload, setPayload] = useState<CollectionWindowPayload | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const objectUrlsRef = useRef<string[]>([]);

  // The stack drill-down inside a collection window renders its own context
  // menu (ImageGrid renders its own when the grid is showing).
  const {
    contextMenu: drillContextMenu,
    showContextMenu: showDrillContextMenu,
    copyImage: drillCopyImage,
    copyPrompt: drillCopyPrompt,
    copyNegativePrompt: drillCopyNegativePrompt,
    copySeed: drillCopySeed,
    copyModel: drillCopyModel,
    copyRawMetadata: drillCopyRawMetadata,
    copyPath: drillCopyPath,
    showInFolder: drillShowInFolder,
    openWithNativeViewer: drillOpenWithNativeViewer,
    selectAllInStack: drillSelectAllInStack,
  } = useContextMenu();

  // ── Theme ────────────────────────────────────────────────────────────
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
    }
    applyTheme(window.matchMedia('(prefers-color-scheme: dark)').matches);
  }, []);

  // ── Payload handshake ────────────────────────────────────────────────
  useEffect(() => {
    if (!window.electronAPI?.onCollectionWindowUpdate) return;
    const unsubscribe = window.electronAPI.onCollectionWindowUpdate((data) => {
      if (!data || !Array.isArray(data.imageList)) return;

      setPayload(data);

      const previous = useImageStore.getState().images;
      const readyUrls = new Map<string, string>(
        previous
          .filter((image) => image.thumbnailStatus === 'ready' && image.thumbnailUrl)
          .map((image) => [
            `${image.id}-${image.lastModified}`,
            image.thumbnailUrl as string,
          ]),
      );
      const rebuilt = data.imageList.map((raw: any) => reconstructImage(raw));
      const next = rebuilt.map((image) => {
        const url = readyUrls.get(`${image.id}-${image.lastModified}`);
        return url
          ? { ...image, thumbnailUrl: url, thumbnailStatus: 'ready' as const }
          : image;
      });
      const directories = buildDirectories(data.directoryPaths);

      useImageStore.setState((state) => {
        const ids = new Set(next.map((image) => image.id));
        return {
          images: next,
          filteredImages: next,
          directories,
          annotations: new Map<string, ImageAnnotations>(),
          selectedFolders: new Set<string>(),
          excludedFolders: new Set<string>(),
          includeSubfolders: true,
          searchQuery: '',
          selectedModels: [],
          selectedBaseModels: [],
          selectedLoras: [],
          selectedSchedulers: [],
          advancedFilters: {},
          showFavoritesOnly: false,
          selectedTags: [],
          semanticMode: 'off',
          semanticHits: null,
          selectedImage: null,
          selectedImages: new Set(
            Array.from(state.selectedImages).filter((id) => ids.has(id)),
          ),
          selectionAnchorId:
            state.selectionAnchorId && ids.has(state.selectionAnchorId)
              ? state.selectionAnchorId
              : null,
        };
      });
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    window.electronAPI?.collectionWindowReady?.();
  }, []);

  // Revoke every blob URL this window made when it goes away.
  useEffect(() => () => {
    objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    objectUrlsRef.current = [];
  }, []);

  // Prefer the on-disk thumbnail cache (same lookup the stack window uses).
  // A miss stays `pending` so ImageGrid's thumbnail manager decodes it through
  // the reconstructed image's fetch-capable handle.
  useEffect(() => {
    if (!payload) return;
    if (!window.electronAPI?.getThumbnail) return;

    const current = useImageStore.getState().images;
    const pending = current.filter(
      (image) => !(image.thumbnailStatus === 'ready' && image.thumbnailUrl),
    );
    if (pending.length === 0) return;

    let cancelled = false;
    void (async () => {
      const resolved = await Promise.all(
        pending.map(async (image) => {
          try {
            const key = `${image.id}-${image.lastModified}`;
            const cached = await window.electronAPI!.getThumbnail!(key);
            if (cached?.success && cached.data) {
              const bytes = cached.data as ArrayBuffer | ArrayBufferView;
              return URL.createObjectURL(
                new Blob([toArrayBuffer(bytes)], { type: 'image/webp' }),
              );
            }
          } catch {
            // Fall through to the grid's decoder.
          }
          return null;
        }),
      );

      if (cancelled) {
        resolved.forEach((url) => url && URL.revokeObjectURL(url));
        return;
      }

      const created = resolved.filter((url): url is string => !!url);
      objectUrlsRef.current.push(...created);
      const byId = new Map(pending.map((image, index) => [image.id, resolved[index]]));

      useImageStore.setState((state) => {
        const mapImage = (image: IndexedImage): IndexedImage => {
          if (!byId.has(image.id)) return image;
          const url = byId.get(image.id);
          return url
            ? { ...image, thumbnailUrl: url, thumbnailStatus: 'ready' as const }
            : image;
        };
        return {
          images: state.images.map(mapImage),
          filteredImages: state.filteredImages.map(mapImage),
        };
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [payload]);

  // A live refresh can dissolve the stack this window is drilled into.
  useEffect(() => {
    if (!libraryStackContext) return;
    const members = collectGroupMembers(
      images,
      annotations,
      libraryStackContext.groupKey,
    );
    if (members.size >= 2) return;
    useImageStore.getState().setStackingEnabled(true);
    useImageStore.getState().setLibraryStackContext(null);
  }, [libraryStackContext, images, annotations]);

  // ── Closing ──────────────────────────────────────────────────────────
  const handleClose = useCallback(() => {
    if (window.electronAPI?.collectionWindowClose) {
      window.electronAPI.collectionWindowClose();
    } else {
      window.close();
    }
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
        if (isTextEntryTarget(event.target)) return;
        event.preventDefault();
        window.electronAPI?.requestUndo?.();
        return;
      }
      if (event.key !== 'Escape') return;
      if (isTextEntryTarget(event.target)) return;
      // Escape leaves an open stack drill-down back to the collection first;
      // a second Escape closes the window.
      if (useImageStore.getState().libraryStackContext) {
        useImageStore.getState().setStackingEnabled(true);
        useImageStore.getState().setLibraryStackContext(null);
        return;
      }
      handleClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleClose]);

  // ── Local snapshot edits ─────────────────────────────────────────────
  const removeImagesFromLocal = useCallback((imageIds: string[]) => {
    if (imageIds.length === 0) return;
    const remove = new Set(imageIds);
    useImageStore.setState((state) => ({
      images: state.images.filter((image) => !remove.has(image.id)),
      filteredImages: state.filteredImages.filter((image) => !remove.has(image.id)),
      selectedImages: new Set(
        Array.from(state.selectedImages).filter((id) => !remove.has(id)),
      ),
      selectionAnchorId:
        state.selectionAnchorId && remove.has(state.selectionAnchorId)
          ? null
          : state.selectionAnchorId,
    }));
  }, []);

  const flipFavorites = useCallback((imageIds: string[]) => {
    const targets = new Set(imageIds);
    if (targets.size === 0) return;
    const flip = (image: IndexedImage): IndexedImage =>
      targets.has(image.id) ? { ...image, isFavorite: !image.isFavorite } : image;
    useImageStore.setState((state) => ({
      images: state.images.map(flip),
      filteredImages: state.filteredImages.map(flip),
    }));
  }, []);

  const handleToggleFavorite = useCallback(
    (imageId: string) => {
      flipFavorites([imageId]);
      window.electronAPI?.collectionWindowAction?.({
        type: 'toggleFavorite',
        imageId,
      });
    },
    [flipFavorites],
  );

  const handleToggleSelectedFavorites = useCallback(() => {
    const state = useImageStore.getState();
    const ids = state.images
      .filter((image) => state.selectedImages.has(image.id))
      .map((image) => image.id);
    if (ids.length === 0) return;
    flipFavorites(ids);
    window.electronAPI?.collectionWindowAction?.({
      type: 'toggleFavorites',
      imageIds: ids,
    });
  }, [flipFavorites]);

  const handleClearSelection = useCallback(() => {
    useImageStore.getState().clearImageSelection();
  }, []);

  const handleDeleteSelected = useCallback(async () => {
    if (isDeleting) return;
    const state = useImageStore.getState();
    const targets = state.images.filter((image) => state.selectedImages.has(image.id));
    if (targets.length === 0) return;

    if (useSettingsStore.getState().confirmOnDelete) {
      const what = targets.length === 1 ? 'this image' : `${targets.length} images`;
      if (!window.confirm(`Are you sure you want to delete ${what}? You can undo the last delete with Undo (Ctrl+Z) while the files are still in the trash.`)) {
        return;
      }
    }

    setIsDeleting(true);
    const deletedIds: string[] = [];
    const failures: { name: string; error?: string }[] = [];
    try {
      for (const image of targets) {
        const result = await FileOperations.deleteFile(image);
        if (result.success) {
          deletedIds.push(image.id);
        } else {
          failures.push({ name: image.name, error: result.error });
        }
      }
    } finally {
      setIsDeleting(false);
    }

    if (deletedIds.length > 0) {
      removeImagesFromLocal(deletedIds);
      window.electronAPI?.collectionWindowAction?.({
        type: 'delete',
        imageIds: deletedIds,
      });
    }

    if (failures.length > 0) {
      const [first] = failures;
      window.alert(
        failures.length === 1
          ? `Failed to delete ${first.name}: ${first.error ?? 'Unknown error'}`
          : `${failures.length} images could not be deleted. First error — ${first.name}: ${first.error ?? 'Unknown error'}`,
      );
    }
  }, [isDeleting, removeImagesFromLocal]);

  const handleRemoveSelectedFromCollection = useCallback(async () => {
    if (!payload || isRemoving || isDeleting) return;
    const state = useImageStore.getState();
    const ids = state.images
      .filter((image) => state.selectedImages.has(image.id))
      .map((image) => image.id);
    if (ids.length === 0) return;

    setIsRemoving(true);
    try {
      const module = await import('@ai-images-browser/ai-intelligence');
      if (payload.kind === 'album') {
        const remove = (module as unknown as {
          removeImagesFromAlbum?: (albumId: string, imageIds: string[]) => Promise<void>;
        }).removeImagesFromAlbum;
        if (!remove) throw new Error('Album storage is unavailable.');
        await remove(payload.collectionId, ids);
      } else {
        const remove = (module as unknown as {
          removeImagesFromLens?: (
            lensId: string,
            images: Array<{ id: string; name?: string; directoryId?: string }>,
          ) => Promise<unknown>;
        }).removeImagesFromLens;
        if (!remove) throw new Error('Lens storage is unavailable.');
        const refs = ids.map((id) => {
          const image = state.images.find((candidate) => candidate.id === id);
          return { id, name: image?.name, directoryId: image?.directoryId };
        });
        await remove(payload.collectionId, refs);
      }
      removeImagesFromLocal(ids);
    } catch (error) {
      window.alert(
        error instanceof Error
          ? error.message
          : `Failed to remove photos from this ${payload.kind}.`,
      );
    } finally {
      setIsRemoving(false);
    }
  }, [payload, isRemoving, isDeleting, removeImagesFromLocal]);

  // ── Opening an image ─────────────────────────────────────────────────
  const openViewer = useCallback(
    (image: IndexedImage, sequence: IndexedImage[]) => {
      if (!window.electronAPI?.openImageViewer || !payload) return;
      const index = Math.max(
        0,
        sequence.findIndex((candidate) => candidate.id === image.id),
      );
      const directoryPath = payload.directoryPaths[image.directoryId] || '';
      window.electronAPI
        .openImageViewer({
          imageId: image.id,
          directoryPath,
          currentIndex: index,
          totalImages: sequence.length,
          imageList: serializeStackImages(sequence),
          ...compactOpenHint(image),
        })
        .catch(() => {
          // A refused viewer window is not worth interrupting the collection.
        });
    },
    [payload],
  );

  const handleGridImageClick = useCallback(
    (image: IndexedImage, event: React.MouseEvent, displayOrder?: string[]) => {
      if (event.shiftKey && useImageStore.getState().selectedImages.size > 0) {
        useImageStore.getState().selectImageRange(image.id, displayOrder);
        return;
      }
      if (event.ctrlKey || event.metaKey) {
        useImageStore.getState().toggleImageSelection(image.id);
        return;
      }
      openViewer(image, useImageStore.getState().images);
    },
    [openViewer],
  );

  // ── Stack drill-down (the same global context the Library uses) ──────
  const stackImages = useMemo(() => {
    if (!libraryStackContext) return [];
    const ids = collectGroupMembers(
      images,
      annotations,
      libraryStackContext.groupKey,
    );
    return images.filter((image) => ids.has(image.id));
  }, [libraryStackContext, images, annotations]);

  const stackDisplayOrder = useMemo(
    () =>
      buildSubGroups(
        stackImages,
        displayStarredFirst,
        stackGroupByDimensions,
        sortOrder,
        randomSeed,
      ).flatMap((group) => group.imageIds),
    [
      stackImages,
      displayStarredFirst,
      stackGroupByDimensions,
      sortOrder,
      randomSeed,
    ],
  );

  const handleStackImageClick = useCallback(
    (image: IndexedImage, event: React.MouseEvent) => {
      if (event.shiftKey && useImageStore.getState().selectedImages.size > 0) {
        useImageStore.getState().selectImageRange(image.id, stackDisplayOrder);
        return;
      }
      if (event.ctrlKey || event.metaKey) {
        useImageStore.getState().toggleImageSelection(image.id);
        return;
      }
      openViewer(image, stackImages);
    },
    [openViewer, stackDisplayOrder, stackImages],
  );

  const handleStackBack = useCallback(() => {
    useImageStore.getState().setStackingEnabled(true);
    useImageStore.getState().setLibraryStackContext(null);
  }, []);

  const handleDrillContextMenu = useCallback(
    (image: IndexedImage, event: React.MouseEvent) => {
      const directoryPath =
        (image.directoryId && payload?.directoryPaths[image.directoryId]) || '';
      const menuSelection =
        selectedImages.has(image.id) && selectedImages.size > 1
          ? images
              .filter((candidate) => selectedImages.has(candidate.id))
              .map((candidate) => ({
                image: candidate,
                directoryPath:
                  (candidate.directoryId &&
                    payload?.directoryPaths[candidate.directoryId]) ||
                  '',
              }))
          : undefined;
      showDrillContextMenu(
        event,
        image,
        directoryPath,
        menuSelection,
        stackImages.map((member) => member.id),
      );
    },
    [images, payload, selectedImages, showDrillContextMenu, stackImages],
  );

  // ── Render ───────────────────────────────────────────────────────────
  if (!payload) {
    return (
      <div className="flex items-center justify-center h-screen bg-gray-950 text-gray-400">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-gray-600 border-t-blue-500 rounded-full animate-spin" />
          <span className="text-sm">Loading collection…</span>
        </div>
      </div>
    );
  }

  const kindLabel = payload.kind === 'album' ? 'Album' : 'Lens';
  const displayName = payload.name?.trim();
  const title = displayName ? `${kindLabel}: ${displayName}` : kindLabel;
  const selectedList = images.filter((image) => selectedImages.has(image.id));
  const allSelectedFavorites =
    selectedList.length > 0 && selectedList.every((image) => image.isFavorite);
  const showStackDrilldown = Boolean(libraryStackContext) && stackImages.length >= 2;

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-gray-950 flex flex-col">
      {/* Drag bar — same 32px spacer as the stack and viewer windows. */}
      <div
        className="flex items-center gap-2 px-3 shrink-0 bg-gray-900/60 border-b border-gray-800/60 select-none"
        style={{ height: DRAG_BAR_HEIGHT, WebkitAppRegion: 'drag' } as any}
      >
        {payload.kind === 'album' ? (
          <Images size={14} className="text-blue-400 shrink-0" />
        ) : (
          <Aperture size={14} className="text-blue-400 shrink-0" />
        )}
        <span className="text-xs font-semibold text-gray-300 truncate">{title}</span>
        <span className="text-[11px] text-gray-500 shrink-0">
          {images.length} {images.length === 1 ? 'image' : 'images'}
        </span>
      </div>

      <div className="flex-1 min-h-0 flex flex-col">
        {images.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center px-6">
            {payload.kind === 'album' ? (
              <Images size={22} className="text-gray-600" />
            ) : (
              <Aperture size={22} className="text-gray-600" />
            )}
            <p className="text-sm text-gray-400">This {kindLabel.toLowerCase()} is empty</p>
            <p className="text-xs text-gray-500 max-w-sm">
              {payload.kind === 'album'
                ? 'Add photos to this album in the main window and they will appear here.'
                : 'Photos matched to this Lens will appear here.'}
            </p>
          </div>
        ) : showStackDrilldown ? (
          <SimilarityStackExpandedViewWrapper
            images={stackImages}
            onImageClick={handleStackImageClick}
            selectedImages={selectedImages}
            onBack={handleStackBack}
            backLabel={kindLabel}
            onToggleFavorite={handleToggleFavorite}
            onContextMenu={handleDrillContextMenu}
          />
        ) : (
          <div className="h-full min-h-0">
            <ImageGrid
              images={images}
              onImageClick={handleGridImageClick}
              selectedImages={selectedImages}
              onToggleFavorite={handleToggleFavorite}
              scrollKeyOverride={`collection:${payload.kind}:${payload.collectionId}`}
            />
          </div>
        )}
      </div>

      {/* Floating selection bar — this window has no footer. */}
      {selectedImages.size > 0 && (
        <div
          role="toolbar"
          aria-label="Selection actions"
          className="absolute bottom-5 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1 pl-3 pr-1.5 py-1.5 rounded-full bg-gray-900/95 backdrop-blur-md border border-gray-700/60 shadow-xl shadow-black/40 select-none animate-in fade-in slide-in-from-bottom-2"
        >
          <span className="text-xs font-medium text-gray-300 whitespace-nowrap">
            {selectedImages.size} selected
          </span>
          <div className="w-px h-4 bg-gray-700/60 mx-1.5" />
          <button
            type="button"
            onClick={handleClearSelection}
            title="Deselect All"
            aria-label="Deselect All"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium text-gray-400 hover:text-gray-100 hover:bg-white/10 transition-colors"
          >
            <X size={14} />
            Deselect
          </button>
          <button
            type="button"
            onClick={handleToggleSelectedFavorites}
            title={allSelectedFavorites ? 'Remove from Favorites' : 'Add to Favorites'}
            aria-label={allSelectedFavorites ? 'Remove from Favorites' : 'Add to Favorites'}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
              allSelectedFavorites
                ? 'text-yellow-400 hover:text-yellow-300 hover:bg-yellow-500/15'
                : 'text-gray-400 hover:text-yellow-400 hover:bg-white/10'
            }`}
          >
            <Star size={14} className={allSelectedFavorites ? 'fill-current' : ''} />
            {allSelectedFavorites ? 'Unfavorite' : 'Favorite'}
          </button>
          <button
            type="button"
            onClick={() => void handleRemoveSelectedFromCollection()}
            disabled={isRemoving || isDeleting}
            title={`Remove selected images from this ${kindLabel.toLowerCase()}`}
            aria-label={`Remove from ${kindLabel}`}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium text-amber-400 hover:text-amber-300 hover:bg-amber-500/15 transition-colors disabled:opacity-50 disabled:cursor-wait"
          >
            <Minus size={14} />
            {isRemoving ? 'Removing…' : `Remove from ${kindLabel}`}
          </button>
          <div className="w-px h-4 bg-gray-700/60 mx-1.5" />
          <button
            type="button"
            onClick={() => void handleDeleteSelected()}
            disabled={isDeleting || isRemoving}
            title="Delete Selected"
            aria-label="Delete Selected"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium text-red-400 hover:text-red-300 hover:bg-red-500/15 transition-colors disabled:opacity-50 disabled:cursor-wait"
          >
            <Trash2 size={14} />
            {isDeleting ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      )}

      {/* Context menu for the stack drill-down (ImageGrid renders its own). */}
      <ImageContextMenu
        contextMenu={drillContextMenu}
        onCopyImage={drillCopyImage}
        onCopyPrompt={drillCopyPrompt}
        onCopyNegativePrompt={drillCopyNegativePrompt}
        onCopySeed={drillCopySeed}
        onCopyModel={drillCopyModel}
        onCopyRawMetadata={drillCopyRawMetadata}
        onCopyPath={drillCopyPath}
        onOpenWithNativeViewer={drillOpenWithNativeViewer}
        onShowInFolder={drillShowInFolder}
        onSelectAllInStack={drillSelectAllInStack}
      />
    </div>
  );
};

export default CollectionWindow;
