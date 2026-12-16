import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Aperture,
  FileText,
  FolderPlus,
  ImagePlus,
  Images,
  Loader2,
  Minus,
  Pencil,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  type CollectionWindowPayload,
  type Directory,
  type ImageAnnotations,
  type IndexedImage,
} from '../types';
import ImageGrid from './ImageGrid';
import ImageContextMenu from './ImageContextMenu';
import SimilarityStackExpandedViewWrapper from './SimilarityStackExpandedViewWrapper';
import Footer from './Footer';
import CompareButton from './CompareButton';
import { useContextMenu } from '../hooks/useContextMenu';
import { buildSubGroups } from '../hooks/useImageStacking';
import { getImageMediaUrl } from '../utils/mediaUrl';
import { compactOpenHint } from '../hooks/useImageSelection';
import { serializeStackImages } from '../services/stackWindowService';
import { FileOperations } from '../services/fileOperations';
import { collectGroupMembers } from '../utils/stackGroupKey';
import { getImageAbsolutePath } from '../utils/pathUtils';
import { thumbnailManager } from '../services/thumbnailManager';
import { useAlbumLoraCaptionsAdapter } from '../hooks/useAlbumLoraCaptionsAdapter';
import { useAiModelFeaturesEnabled } from '../services/aiFeatureAccess';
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

const ALBUM_HEADER_SECONDARY =
  'inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md text-gray-300 hover:text-gray-100 hover:bg-gray-700/60 border border-gray-700/60 transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const ALBUM_HEADER_PRIMARY =
  'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-blue-600 text-white hover:bg-blue-500 transition-colors disabled:opacity-40 disabled:cursor-not-allowed';

const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mkv', '.mov', '.avi', '.m4v'];

const LENS_STRENGTH_LABEL: Record<'precise' | 'balanced' | 'broad', string> = {
  precise: 'Precise',
  balanced: 'Balanced',
  broad: 'Broad',
};

const isVideoSnapshot = (raw: any): boolean => {
  if (typeof raw?.fileType === 'string' && raw.fileType.startsWith('video/')) return true;
  const name = typeof raw?.name === 'string' ? raw.name.toLowerCase() : '';
  return VIDEO_EXTENSIONS.some((extension) => name.endsWith(extension));
};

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

interface CollectionAlbumRecord {
  id: string;
  name: string;
  description?: string;
  coverImageId?: string;
  imageCount: number;
  createdAt: number;
  updatedAt: number;
}

interface CollectionLensRecord {
  id: string;
  name: string;
  concept: string;
  description?: string;
  matchStrength: 'precise' | 'balanced' | 'broad';
  revision: number;
  matchState: 'pending' | 'ready' | 'error';
  imageCount: number;
  coverImageId?: string;
  createdAt: number;
  updatedAt: number;
  lastMatchedAt?: number;
}

interface CollectionLensExclusion {
  id: string;
  lensId: string;
  imageId: string;
  imageName: string;
  directoryId?: string;
  excludedAt: number;
}

/**
 * The subset of the premium module's exports a popped-out Album window uses
 * for its album controls. Loaded lazily like the existing remove handler so
 * the open-source build (or a Lens window) pays nothing until needed.
 */
interface CollectionModuleNamespace {
  AlbumLoraCaptionsModal?: React.ComponentType<any>;
  AlbumImagePickerModal?: React.ComponentType<any>;
  AlbumFormModal?: React.ComponentType<any>;
  AlbumModal?: React.ComponentType<any>;
  AddToAlbumDialog?: React.ComponentType<any>;
  LensFormModal?: React.ComponentType<any>;
  LensRemovedPhotosModal?: React.ComponentType<any>;
  getAlbum?: (albumId: string) => Promise<CollectionAlbumRecord | null>;
  listAlbumItems?: (albumId: string) => Promise<Array<{ imageId: string }>>;
  getLens?: (lensId: string) => Promise<CollectionLensRecord | null>;
  listLensExclusions?: (lensId: string) => Promise<CollectionLensExclusion[]>;
  updateLens?: (
    lensId: string,
    patch: {
      name?: string;
      concept?: string;
      description?: string | null;
      matchStrength?: 'precise' | 'balanced' | 'broad';
    },
  ) => Promise<CollectionLensRecord>;
  deleteLens?: (lensId: string) => Promise<void>;
  addImagesToAlbum?: (
    albumId: string,
    refs: Array<{ id: string; name?: string; directoryId?: string }>,
  ) => Promise<number>;
  updateAlbum?: (
    albumId: string,
    patch: { name?: string; description?: string | null },
  ) => Promise<CollectionAlbumRecord>;
  deleteAlbum?: (albumId: string) => Promise<void>;
  removeImagesFromAlbum?: (albumId: string, imageIds: string[]) => Promise<void>;
  removeImagesFromLens?: (
    lensId: string,
    refs: Array<{ id: string; name?: string; directoryId?: string }>,
  ) => Promise<unknown>;
}

const COLLECTION_MODULE_EXPORTS: Array<keyof CollectionModuleNamespace> = [
  'AlbumLoraCaptionsModal',
  'AlbumImagePickerModal',
  'AlbumFormModal',
  'AlbumModal',
  'AddToAlbumDialog',
  'LensFormModal',
  'LensRemovedPhotosModal',
  'getAlbum',
  'listAlbumItems',
  'addImagesToAlbum',
  'updateAlbum',
  'deleteAlbum',
  'getLens',
  'listLensExclusions',
  'updateLens',
  'deleteLens',
  'removeImagesFromAlbum',
  'removeImagesFromLens',
];

function adoptCollectionModule(namespace: unknown): CollectionModuleNamespace {
  const adopted: Record<string, unknown> = {};
  for (const key of COLLECTION_MODULE_EXPORTS) {
    try {
      const value = (namespace as Record<string, unknown> | null | undefined)?.[key];
      if (value !== undefined) adopted[key] = value;
    } catch {
      // Test mocks may be proxies that throw on unknown exports.
    }
  }
  return adopted as CollectionModuleNamespace;
}

let collectionModulePromise: Promise<CollectionModuleNamespace | null> | null = null;

function loadCollectionModule(): Promise<CollectionModuleNamespace | null> {
  if (!collectionModulePromise) {
    collectionModulePromise = import('@ai-images-browser/ai-intelligence')
      .then((namespace) => adoptCollectionModule(namespace))
      .catch(() => null);
  }
  return collectionModulePromise;
}

const CollectionWindow: React.FC = () => {
  const images = useImageStore((state) => state.images);
  const selectedImages = useImageStore((state) => state.selectedImages);
  const libraryStackContext = useImageStore((state) => state.libraryStackContext);
  const annotations = useImageStore((state) => state.annotations);
  const sortOrder = useImageStore((state) => state.sortOrder);
  const randomSeed = useImageStore((state) => state.randomSeed);
  const displayStarredFirst = useSettingsStore((state) => state.displayStarredFirst);
  const stackGroupByDimensions = useSettingsStore((state) => state.stackGroupByDimensions);
  const alwaysShowFilenames = useSettingsStore((state) => state.alwaysShowFilenames);
  const disableThumbnails = useSettingsStore((state) => state.disableThumbnails);
  const viewZoomLevels = useSettingsStore((state) => state.viewZoomLevels);
  const [payload, setPayload] = useState<CollectionWindowPayload | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [collectionModule, setCollectionModule] = useState<CollectionModuleNamespace | null>(null);
  const [albumRecord, setAlbumRecord] = useState<CollectionAlbumRecord | null>(null);
  const [lensRecord, setLensRecord] = useState<CollectionLensRecord | null>(null);
  const [lensExclusions, setLensExclusions] = useState<CollectionLensExclusion[]>([]);
  const [lensActionBusy, setLensActionBusy] = useState<
    'recompute' | 'restore' | 'delete' | null
  >(null);
  const [removedModalImages, setRemovedModalImages] = useState<Map<string, IndexedImage>>(
    new Map(),
  );
  const aiModelFeaturesEnabled = useAiModelFeaturesEnabled();
  const [dialog, setDialog] = useState<
    | 'lora-captions'
    | 'add-photos'
    | 'rename'
    | 'delete'
    | 'edit-lens'
    | 'delete-lens'
    | 'removed'
    | null
  >(null);
  const [deletingAlbum, setDeletingAlbum] = useState(false);
  const [addPhotosBusy, setAddPhotosBusy] = useState(false);
  const [pickerImages, setPickerImages] = useState<IndexedImage[]>([]);
  const [pickerAlbumItems, setPickerAlbumItems] = useState<Array<{ imageId: string }>>([]);
  const [isAddToAlbumOpen, setIsAddToAlbumOpen] = useState(false);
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

  // ── Premium module exports (album controls use them lazily) ──────────
  useEffect(() => {
    let cancelled = false;
    void loadCollectionModule().then((module) => {
      if (!cancelled && module) setCollectionModule(module);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const albumId = payload?.kind === 'album' ? payload.collectionId : null;
  useEffect(() => {
    if (!albumId || !collectionModule?.getAlbum) {
      setAlbumRecord(null);
      return;
    }
    let cancelled = false;
    void Promise.resolve(collectionModule.getAlbum(albumId))
      .then((record) => {
        if (!cancelled) setAlbumRecord(record ?? null);
      })
      .catch(() => {
        if (!cancelled) setAlbumRecord(null);
      });
    return () => {
      cancelled = true;
    };
  }, [albumId, collectionModule]);

  const lensId = payload?.kind === 'lens' ? payload.collectionId : null;
  const fetchLensDetails = useCallback(async (): Promise<{
    record: CollectionLensRecord | null;
    exclusions: CollectionLensExclusion[];
  }> => {
    if (!lensId || !collectionModule) return { record: null, exclusions: [] };
    const [record, exclusions] = await Promise.all([
      typeof collectionModule.getLens === 'function'
        ? collectionModule.getLens(lensId)
        : Promise.resolve(null),
      typeof collectionModule.listLensExclusions === 'function'
        ? collectionModule.listLensExclusions(lensId)
        : Promise.resolve([]),
    ]);
    return {
      record: record ?? null,
      exclusions: Array.isArray(exclusions) ? exclusions : [],
    };
  }, [collectionModule, lensId]);

  useEffect(() => {
    if (!lensId || !collectionModule) {
      setLensRecord(null);
      setLensExclusions([]);
      return;
    }
    let cancelled = false;
    void fetchLensDetails()
      .then(({ record, exclusions }) => {
        if (cancelled) return;
        setLensRecord(record);
        setLensExclusions(exclusions);
      })
      .catch(() => {
        if (cancelled) return;
        setLensRecord(null);
        setLensExclusions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [collectionModule, fetchLensDetails, lensId, payload]);

  const refreshLensDetails = useCallback(async (): Promise<void> => {
    try {
      const { record, exclusions } = await fetchLensDetails();
      setLensRecord(record);
      setLensExclusions(exclusions);
    } catch {
      // Keep the last known details if a refresh fails.
    }
  }, [fetchLensDetails]);

  // Host-side LoRA caption adapter shared with the Albums tab. A child window
  // resolves file paths from its snapshot's directory map (the reconstructed
  // handles carry `_filePath` too).
  const resolveCaptionImagePath = useCallback(
    (image: { id: string; name?: string }): string => {
      const state = useImageStore.getState();
      const concrete =
        state.images.find((candidate) => candidate.id === image.id) ??
        (image as unknown as IndexedImage);
      const directoryPath =
        (concrete.directoryId &&
          payload?.directoryPaths[concrete.directoryId]) ||
        '';
      return getImageAbsolutePath(concrete, directoryPath);
    },
    [payload],
  );
  const loraCaptionsAdapter = useAlbumLoraCaptionsAdapter(resolveCaptionImagePath);

  const handleRequestThumbnail = useCallback((imageId: string) => {
    const current = useImageStore.getState().images.find((image) => image.id === imageId);
    if (current) {
      void thumbnailManager.ensureThumbnail(current);
    }
  }, []);

  const collectionDirectories = useMemo(
    () => buildDirectories(payload?.directoryPaths ?? {}),
    [payload?.directoryPaths],
  );
  const collectionImageSize =
    viewZoomLevels?.[payload?.kind === 'album' ? 'albums' : 'lenses'] ?? 320;

  const activeAlbum = useMemo<CollectionAlbumRecord | null>(() => {
    if (!payload || payload.kind !== 'album') return null;
    const description =
      payload.description !== undefined
        ? payload.description || undefined
        : albumRecord?.description;
    return {
      id: payload.collectionId,
      name: payload.name || albumRecord?.name || 'Album',
      ...(description ? { description } : {}),
      imageCount: images.length,
      createdAt: albumRecord?.createdAt ?? 0,
      updatedAt: albumRecord?.updatedAt ?? 0,
      ...(albumRecord?.coverImageId ? { coverImageId: albumRecord.coverImageId } : {}),
    };
  }, [payload, albumRecord, images.length]);

  const activeLens = useMemo<CollectionLensRecord | null>(() => {
    if (!payload || payload.kind !== 'lens') return null;
    const base = lensRecord;
    if (!base) {
      return {
        id: payload.collectionId,
        name: payload.name || 'Lens',
        concept: '',
        matchStrength: 'balanced',
        revision: 1,
        matchState: 'pending',
        imageCount: images.length,
        createdAt: 0,
        updatedAt: 0,
        ...(payload.description ? { description: payload.description } : {}),
      };
    }
    const resolvedDescription =
      payload.description !== undefined
        ? payload.description || undefined
        : base.description;
    const { description: _ignoredDescription, ...rest } = base;
    return {
      ...rest,
      name: payload.name || base.name,
      imageCount: images.length,
      ...(resolvedDescription ? { description: resolvedDescription } : {}),
    };
  }, [payload, lensRecord, images.length]);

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
          activeView: data.kind === 'album' ? 'albums' : 'lenses',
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
      // An open album dialog owns Escape (its own shell closes it); only an
      // otherwise idle window closes on Escape.
      if (dialog !== null || isAddToAlbumOpen) return;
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
  }, [dialog, handleClose, isAddToAlbumOpen]);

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
      const module = await loadCollectionModule();
      if (!module) throw new Error('AI module is unavailable.');
      if (payload.kind === 'album') {
        const remove = module.removeImagesFromAlbum;
        if (typeof remove !== 'function') throw new Error('Album storage is unavailable.');
        await remove(payload.collectionId, ids);
        // Shared storage is not broadcast across renderers — ask the owner
        // window to refresh its albums and push fresh snapshots.
        window.electronAPI?.collectionWindowAction?.({ type: 'albumsChanged' });
      } else {
        const remove = module.removeImagesFromLens;
        if (typeof remove !== 'function') throw new Error('Lens storage is unavailable.');
        const refs = ids.map((id) => {
          const image = state.images.find((candidate) => candidate.id === id);
          return { id, name: image?.name, directoryId: image?.directoryId };
        });
        await remove(payload.collectionId, refs);
        window.electronAPI?.collectionWindowAction?.({ type: 'lensesChanged' });
        void refreshLensDetails();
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
  }, [payload, isRemoving, isDeleting, removeImagesFromLocal, refreshLensDetails]);

  // ── Album controls (popped-out Album window) ──────────────────────────
  const handleOpenAddPhotos = useCallback(async () => {
    if (!payload || payload.kind !== 'album' || addPhotosBusy) return;
    if (!collectionModule?.AlbumImagePickerModal) return;
    const requestSnapshot = window.electronAPI?.requestLibrarySnapshot;
    if (!requestSnapshot) {
      window.alert('Adding photos requires the desktop app.');
      return;
    }
    setAddPhotosBusy(true);
    try {
      const snapshot = await requestSnapshot();
      if (!snapshot || !Array.isArray(snapshot.imageList)) {
        throw new Error('The library could not be loaded.');
      }
      const directoryPaths = snapshot.directoryPaths || {};
      const rebuilt = snapshot.imageList.map((raw: any) => {
        const image = reconstructImage(raw);
        const directoryPath =
          (typeof raw?.directoryId === 'string' && directoryPaths[raw.directoryId]) || '';
        if (isVideoSnapshot(raw)) return image;
        const mediaUrl = getImageMediaUrl(image, directoryPath);
        return mediaUrl
          ? { ...image, thumbnailUrl: mediaUrl, thumbnailStatus: 'ready' as const }
          : image;
      });

      let albumItems: Array<{ imageId: string }> = [];
      try {
        if (typeof collectionModule.listAlbumItems === 'function') {
          albumItems = await collectionModule.listAlbumItems(payload.collectionId);
        }
      } catch {
        albumItems = [];
      }
      if (!Array.isArray(albumItems)) albumItems = [];

      setPickerImages(rebuilt);
      setPickerAlbumItems(albumItems);
      setDialog('add-photos');
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : 'Could not open the photo picker.',
      );
    } finally {
      setAddPhotosBusy(false);
    }
  }, [addPhotosBusy, collectionModule, payload]);

  const handleAddPhotos = useCallback(
    async (imageIds: string[]) => {
      if (!payload || payload.kind !== 'album') return;
      const add = collectionModule?.addImagesToAlbum;
      if (typeof add !== 'function') throw new Error('Album storage is unavailable.');
      const byId = new Map(pickerImages.map((image) => [image.id, image]));
      const refs = imageIds.map((id) => {
        const image = byId.get(id);
        return { id, name: image?.name, directoryId: image?.directoryId };
      });
      const added = await add(payload.collectionId, refs);
      if (added === 0) throw new Error('Those photos are already in this album.');
      setDialog(null);
      window.electronAPI?.collectionWindowAction?.({ type: 'albumsChanged' });
    },
    [collectionModule, payload, pickerImages],
  );

  const handleRenameAlbum = useCallback(
    async (name: string, description: string) => {
      if (!payload || payload.kind !== 'album') return;
      const update = collectionModule?.updateAlbum;
      if (typeof update !== 'function') throw new Error('Album storage is unavailable.');
      const updated = await update(payload.collectionId, {
        name,
        description: description.trim() ? description : null,
      });
      setAlbumRecord(updated ?? null);
      setPayload((previous) =>
        previous
          ? {
              ...previous,
              name: updated?.name ?? name.trim(),
              description: updated?.description ?? '',
            }
          : previous,
      );
      setDialog(null);
      window.electronAPI?.collectionWindowAction?.({ type: 'albumsChanged' });
    },
    [collectionModule, payload],
  );

  const handleDeleteAlbum = useCallback(async () => {
    if (!payload || payload.kind !== 'album' || deletingAlbum) return;
    const remove = collectionModule?.deleteAlbum;
    if (typeof remove !== 'function') {
      window.alert('Album storage is unavailable.');
      return;
    }
    setDeletingAlbum(true);
    try {
      await remove(payload.collectionId);
      window.electronAPI?.collectionWindowAction?.({ type: 'albumsChanged' });
      setDialog(null);
      handleClose();
    } catch (error) {
      setDeletingAlbum(false);
      window.alert(error instanceof Error ? error.message : 'Album could not be deleted.');
    }
  }, [collectionModule, deletingAlbum, handleClose, payload]);

  // ── Lens controls (popped-out Lens window) ────────────────────────────
  const runLensAction = useCallback(
    async (
      action:
        | { type: 'recompute'; lensId: string }
        | { type: 'restore'; lensId: string; imageIds: string[] },
    ): Promise<void> => {
      const run = window.electronAPI?.runCollectionLensAction;
      if (!run) throw new Error('This action requires the desktop app.');
      const result = await run(action);
      if (!result?.success) {
        throw new Error(result?.error || 'The Lens action failed.');
      }
    },
    [],
  );

  const handleRecomputeLens = useCallback(async () => {
    if (!payload || payload.kind !== 'lens' || lensActionBusy) return;
    setLensActionBusy('recompute');
    try {
      await runLensAction({ type: 'recompute', lensId: payload.collectionId });
      await refreshLensDetails();
    } catch (error) {
      window.alert(
        error instanceof Error
          ? `Matches could not be computed: ${error.message}`
          : 'Matches could not be computed.',
      );
    } finally {
      setLensActionBusy(null);
    }
  }, [lensActionBusy, payload, refreshLensDetails, runLensAction]);

  const handleOpenRemoved = useCallback(async () => {
    if (!payload || payload.kind !== 'lens') return;
    const imagesById = new Map<string, IndexedImage>();
    try {
      const requestSnapshot = window.electronAPI?.requestLibrarySnapshot;
      if (requestSnapshot) {
        const snapshot = await requestSnapshot();
        if (snapshot && Array.isArray(snapshot.imageList)) {
          const directoryPaths = snapshot.directoryPaths || {};
          for (const raw of snapshot.imageList) {
            const image = reconstructImage(raw);
            const directoryPath =
              (typeof raw?.directoryId === 'string' && directoryPaths[raw.directoryId]) || '';
            if (isVideoSnapshot(raw)) {
              imagesById.set(image.id, image);
              continue;
            }
            const mediaUrl = getImageMediaUrl(image, directoryPath);
            imagesById.set(
              image.id,
              mediaUrl
                ? { ...image, thumbnailUrl: mediaUrl, thumbnailStatus: 'ready' as const }
                : image,
            );
          }
        }
      }
    } catch {
      // Thumbnails are optional; the list still shows names and Restore.
    }
    for (const image of images) {
      if (!imagesById.has(image.id)) imagesById.set(image.id, image);
    }
    setRemovedModalImages(imagesById);
    setDialog('removed');
  }, [payload, images]);

  const handleRestoreLensPhotos = useCallback(
    async (imageIds: string[]) => {
      if (!payload || payload.kind !== 'lens' || lensActionBusy || imageIds.length === 0) {
        return;
      }
      setLensActionBusy('restore');
      try {
        await runLensAction({
          type: 'restore',
          lensId: payload.collectionId,
          imageIds,
        });
        await refreshLensDetails();
      } catch (error) {
        window.alert(
          error instanceof Error
            ? `Photos could not be restored: ${error.message}`
            : 'Photos could not be restored.',
        );
      } finally {
        setLensActionBusy(null);
      }
    },
    [lensActionBusy, payload, refreshLensDetails, runLensAction],
  );

  const handleUpdateLens = useCallback(
    async (values: {
      name: string;
      concept: string;
      description: string;
      matchStrength: 'precise' | 'balanced' | 'broad';
    }) => {
      if (!payload || payload.kind !== 'lens') return;
      const update = collectionModule?.updateLens;
      if (typeof update !== 'function') throw new Error('Lens storage is unavailable.');
      const rematch =
        !lensRecord ||
        values.concept.trim() !== lensRecord.concept ||
        values.matchStrength !== lensRecord.matchStrength;
      const updated = await update(payload.collectionId, {
        name: values.name,
        concept: values.concept,
        description: values.description.trim() ? values.description : null,
        matchStrength: values.matchStrength,
      });
      setLensRecord(updated ?? null);
      setPayload((previous) =>
        previous
          ? {
              ...previous,
              name: updated?.name ?? values.name.trim(),
              description: updated?.description ?? '',
            }
          : previous,
      );
      setDialog(null);
      window.electronAPI?.collectionWindowAction?.({ type: 'lensesChanged' });
      if (rematch) {
        setLensActionBusy('recompute');
        try {
          await runLensAction({ type: 'recompute', lensId: payload.collectionId });
          await refreshLensDetails();
        } catch (error) {
          window.alert(
            error instanceof Error
              ? `Lens updated, but recomputing matches failed: ${error.message}`
              : 'Lens updated, but recomputing matches failed.',
          );
        } finally {
          setLensActionBusy(null);
        }
      }
    },
    [collectionModule, lensRecord, payload, refreshLensDetails, runLensAction],
  );

  const handleDeleteLens = useCallback(async () => {
    if (!payload || payload.kind !== 'lens' || lensActionBusy) return;
    const remove = collectionModule?.deleteLens;
    if (typeof remove !== 'function') {
      window.alert('Lens storage is unavailable.');
      return;
    }
    setLensActionBusy('delete');
    try {
      await remove(payload.collectionId);
      window.electronAPI?.collectionWindowAction?.({ type: 'lensesChanged' });
      setDialog(null);
      handleClose();
    } catch (error) {
      setLensActionBusy(null);
      window.alert(error instanceof Error ? error.message : 'Lens could not be deleted.');
    }
  }, [collectionModule, handleClose, lensActionBusy, payload]);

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
  const displayImages = displayStarredFirst
    ? [...images].sort(
        (a, b) => Number(Boolean(b.isFavorite)) - Number(Boolean(a.isFavorite)),
      )
    : images;

  const AlbumLoraCaptionsModalComponent =
    collectionModule?.AlbumLoraCaptionsModal ?? null;
  const AlbumImagePickerModalComponent =
    collectionModule?.AlbumImagePickerModal ?? null;
  const AlbumFormModalComponent = collectionModule?.AlbumFormModal ?? null;
  const AlbumModalComponent = collectionModule?.AlbumModal ?? null;
  const AddToAlbumDialogComponent = collectionModule?.AddToAlbumDialog ?? null;
  const LensFormModalComponent = collectionModule?.LensFormModal ?? null;
  const LensRemovedPhotosModalComponent =
    collectionModule?.LensRemovedPhotosModal ?? null;

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-gray-950 flex flex-col">
      {/* Drag bar — same 32px spacer as the stack and viewer windows. */}
      <div
        className="flex items-center gap-2 px-3 shrink-0 bg-gray-900/60 border-b border-gray-800/60 select-none"
        style={{ height: DRAG_BAR_HEIGHT, WebkitAppRegion: 'drag' } as any}
      >
        {payload.kind === 'album' ? (
          <Images size={14} className="text-blue-700 dark:text-blue-400 shrink-0" />
        ) : (
          <Aperture size={14} className="text-blue-700 dark:text-blue-400 shrink-0" />
        )}
        <span className="text-xs font-semibold text-gray-300 truncate">{title}</span>
        <span className="text-[11px] text-gray-500 shrink-0">
          {images.length} {images.length === 1 ? 'image' : 'images'}
        </span>
      </div>

      {/* Album controls — every action the Albums tab's detail header has. */}
      {payload.kind === 'album' && (
        <div
          data-testid="album-window-controls"
          className="flex items-center gap-2 px-3 py-2 shrink-0 bg-gray-900/40 border-b border-gray-800/60"
        >
          <div className="min-w-0 flex-1 flex items-baseline gap-2">
            <h1
              className="text-sm font-semibold text-gray-100 truncate shrink-0 max-w-[60%]"
              title={activeAlbum?.name ?? payload.name}
            >
              {activeAlbum?.name ?? payload.name}
            </h1>
            {activeAlbum?.description && (
              <span
                className="text-xs text-gray-400 truncate min-w-0"
                title={activeAlbum.description}
              >
                {activeAlbum.description}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setDialog('lora-captions')}
              disabled={!AlbumLoraCaptionsModalComponent}
              className={ALBUM_HEADER_SECONDARY}
              title="Generate LoRA training captions and export a dataset"
            >
              <FileText size={14} />
              LoRA captions
            </button>
            <button
              type="button"
              onClick={() => void handleOpenAddPhotos()}
              disabled={!AlbumImagePickerModalComponent || addPhotosBusy}
              className={ALBUM_HEADER_PRIMARY}
              title="Add photos to this album"
            >
              {addPhotosBusy ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <ImagePlus size={14} />
              )}
              Add photos
            </button>
            <button
              type="button"
              onClick={() => setDialog('rename')}
              disabled={!AlbumFormModalComponent}
              className="p-1.5 rounded-md text-gray-400 hover:text-gray-100 hover:bg-gray-700/60 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              title="Edit album"
              aria-label="Edit album"
            >
              <Pencil size={15} />
            </button>
          </div>
        </div>
      )}

      {payload.kind === 'lens' && (
        <div
          data-testid="lens-window-controls"
          className="flex items-center gap-2 px-3 py-2 shrink-0 bg-gray-900/40 border-b border-gray-800/60"
        >
          <div className="min-w-0 flex-1 flex items-center gap-2 overflow-hidden">
            <h1
              className="text-sm font-semibold text-gray-100 truncate shrink-0 max-w-[50%]"
              title={
                activeLens?.description
                  ? `${activeLens.name} — ${activeLens.description}`
                  : activeLens?.name ?? payload.name
              }
            >
              {activeLens?.name ?? payload.name}
            </h1>
            {activeLens?.concept && (
              <span
                className="inline-flex items-center gap-1 min-w-0 max-w-full px-2 py-0.5 rounded-full bg-blue-500/10 border border-blue-500/20 text-[11px] text-blue-700 dark:text-blue-300"
                title={activeLens.concept}
              >
                <Sparkles size={11} className="shrink-0" />
                <span className="truncate">{activeLens.concept}</span>
              </span>
            )}
            {activeLens && (
              <span className="text-[11px] text-gray-500 shrink-0">
                {LENS_STRENGTH_LABEL[activeLens.matchStrength]}
              </span>
            )}
            {lensExclusions.length > 0 && (
              <button
                type="button"
                onClick={() => void handleOpenRemoved()}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-gray-700/60 text-[11px] text-gray-400 hover:text-gray-100 hover:bg-gray-700/50 transition-colors shrink-0"
                title="See and restore photos removed from this Lens"
              >
                {lensExclusions.length} removed
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleRecomputeLens()}
              disabled={
                !aiModelFeaturesEnabled ||
                lensActionBusy !== null ||
                !window.electronAPI?.runCollectionLensAction
              }
              className={ALBUM_HEADER_SECONDARY}
              title={
                aiModelFeaturesEnabled
                  ? "Recompute this Lens's matches from the semantic index"
                  : 'AI features are off — turn them on to recompute matches'
              }
            >
              {lensActionBusy === 'recompute' ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <RefreshCw size={14} />
              )}
              Recompute
            </button>
            <button
              type="button"
              onClick={() => setDialog('edit-lens')}
              disabled={!LensFormModalComponent || !lensRecord || lensActionBusy !== null}
              className="p-1.5 rounded-md text-gray-400 hover:text-gray-100 hover:bg-gray-700/60 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              title="Edit Lens"
              aria-label="Edit Lens"
            >
              <Pencil size={15} />
            </button>
          </div>
        </div>
      )}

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
                ? 'Use Add photos to add images to this album.'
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
              images={displayImages}
              onImageClick={handleGridImageClick}
              selectedImages={selectedImages}
              onToggleFavorite={handleToggleFavorite}
              imageSizeOverride={collectionImageSize}
              scrollKeyOverride={`collection:${payload.kind}:${payload.collectionId}`}
              disableFocus
            />
          </div>
        )}
      </div>

      {/* Footer mirrors the Albums/Lenses tab controls: zoom, file-name and
          starred-first toggles, stacking, safe mode and resident model pill. */}
      <Footer
        viewMode="grid"
        onViewModeChange={() => {}}
        showStackingToggle={!libraryStackContext}
        showViewModeToggle={false}
      />

      {/* Floating selection bar (sits above the footer). */}
      {selectedImages.size > 0 && (
        <div
          role="toolbar"
          aria-label="Selection actions"
          className="absolute bottom-16 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1 pl-3 pr-1.5 py-1.5 rounded-full bg-gray-900/95 backdrop-blur-md border border-gray-700/60 shadow-xl shadow-black/40 select-none animate-in fade-in slide-in-from-bottom-2"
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
                ? 'text-yellow-600 dark:text-yellow-400 hover:text-yellow-500 dark:hover:text-yellow-300 hover:bg-yellow-500/15'
                : 'text-gray-400 hover:text-yellow-600 dark:hover:text-yellow-400 hover:bg-white/10'
            }`}
          >
            <Star size={14} className={allSelectedFavorites ? 'fill-current' : ''} />
            {allSelectedFavorites ? 'Unfavorite' : 'Favorite'}
          </button>
          {AddToAlbumDialogComponent && (
            <button
              type="button"
              onClick={() => setIsAddToAlbumOpen(true)}
              title="Add selected images to an album"
              aria-label="Add to Album"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-white/10 transition-colors"
            >
              <FolderPlus size={14} />
              Add to Album
            </button>
          )}
          {selectedList.length === 2 && (
            <CompareButton
              selectedImages={selectedList}
              directories={collectionDirectories}
            />
          )}
          <button
            type="button"
            onClick={() => void handleRemoveSelectedFromCollection()}
            disabled={isRemoving || isDeleting}
            title={`Remove selected images from this ${kindLabel.toLowerCase()}`}
            aria-label={`Remove from ${kindLabel}`}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium text-amber-700 dark:text-amber-400 hover:text-amber-600 dark:hover:text-amber-300 hover:bg-amber-500/15 transition-colors disabled:opacity-50 disabled:cursor-wait"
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
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium text-red-700 dark:text-red-400 hover:text-red-600 dark:hover:text-red-300 hover:bg-red-500/15 transition-colors disabled:opacity-50 disabled:cursor-wait"
          >
            <Trash2 size={14} />
            {isDeleting ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      )}

      {/* Lens dialogs — shared with the Lenses tab; no LoRA captioning here. */}
      {dialog === 'edit-lens' && activeLens && LensFormModalComponent && (
        <LensFormModalComponent
          mode="edit"
          initial={{
            name: activeLens.name,
            concept: activeLens.concept,
            description: activeLens.description ?? '',
            matchStrength: activeLens.matchStrength,
          }}
          onClose={() => setDialog(null)}
          onSubmit={handleUpdateLens}
          onDelete={() => setDialog('delete-lens')}
        />
      )}

      {dialog === 'delete-lens' && activeLens && AlbumModalComponent && (
        <AlbumModalComponent
          title={`Delete “${activeLens.name}”?`}
          onClose={() => {
            if (lensActionBusy !== 'delete') setDialog(null);
          }}
          busy={lensActionBusy === 'delete'}
          footer={
            <>
              <button
                type="button"
                onClick={() => setDialog(null)}
                disabled={lensActionBusy === 'delete'}
                className={ALBUM_HEADER_SECONDARY}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteLens()}
                disabled={lensActionBusy === 'delete'}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-red-600 text-white hover:bg-red-500 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {lensActionBusy === 'delete' && (
                  <span className="w-3 h-3 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                )}
                Delete Lens
              </button>
            </>
          }
        >
          <div className="px-5 py-4 text-xs text-gray-300 leading-relaxed space-y-2">
            <p>
              The Lens and its derived photo list are removed. The image files stay exactly
              where they are on disk.
            </p>
            <p className="text-gray-500">
              {images.length} {images.length === 1 ? 'photo is' : 'photos are'} currently matched.
            </p>
          </div>
        </AlbumModalComponent>
      )}

      {dialog === 'removed' && activeLens && LensRemovedPhotosModalComponent && (
        <LensRemovedPhotosModalComponent
          exclusions={lensExclusions}
          imagesById={removedModalImages}
          onClose={() => setDialog(null)}
          onRestore={handleRestoreLensPhotos}
          onRequestThumbnail={handleRequestThumbnail}
          thumbnailsDisabled={disableThumbnails}
          busy={lensActionBusy === 'restore'}
        />
      )}

      {/* Album dialogs — the same module surfaces the Albums tab opens. */}
      {dialog === 'lora-captions' &&
        activeAlbum &&
        AlbumLoraCaptionsModalComponent && (
          <AlbumLoraCaptionsModalComponent
            album={activeAlbum}
            images={images}
            adapter={loraCaptionsAdapter}
            onClose={() => setDialog(null)}
            onRequestThumbnail={handleRequestThumbnail}
            thumbnailsDisabled={disableThumbnails}
          />
        )}

      {dialog === 'add-photos' &&
        activeAlbum &&
        AlbumImagePickerModalComponent && (
          <AlbumImagePickerModalComponent
            album={activeAlbum}
            albumItems={pickerAlbumItems}
            images={pickerImages}
            onClose={() => setDialog(null)}
            onAdd={handleAddPhotos}
            onRequestThumbnail={handleRequestThumbnail}
            thumbnailsDisabled={disableThumbnails}
            alwaysShowFilenames={alwaysShowFilenames}
            libraryLoading={false}
          />
        )}

      {dialog === 'rename' && activeAlbum && AlbumFormModalComponent && (
        <AlbumFormModalComponent
          mode="rename"
          initialName={activeAlbum.name}
          initialDescription={activeAlbum.description ?? ''}
          onClose={() => setDialog(null)}
          onSubmit={handleRenameAlbum}
          onDelete={() => setDialog('delete')}
        />
      )}

      {dialog === 'delete' && activeAlbum && AlbumModalComponent && (
        <AlbumModalComponent
          title={`Delete “${activeAlbum.name}”?`}
          onClose={() => {
            if (!deletingAlbum) setDialog(null);
          }}
          busy={deletingAlbum}
          footer={
            <>
              <button
                type="button"
                onClick={() => setDialog(null)}
                disabled={deletingAlbum}
                className={ALBUM_HEADER_SECONDARY}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteAlbum()}
                disabled={deletingAlbum}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-red-600 text-white hover:bg-red-500 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {deletingAlbum && (
                  <span className="w-3 h-3 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                )}
                Delete album
              </button>
            </>
          }
        >
          <div className="px-5 py-4 text-xs text-gray-300 leading-relaxed space-y-2">
            <p>
              The album and its photo list are removed. The image files stay exactly where they
              are on disk.
            </p>
            <p className="text-gray-500">
              {images.length} {images.length === 1 ? 'photo is' : 'photos are'} in this album.
            </p>
          </div>
        </AlbumModalComponent>
      )}

      {isAddToAlbumOpen && AddToAlbumDialogComponent && (
        <AddToAlbumDialogComponent
          images={selectedList.map((image) => ({
            id: image.id,
            name: image.name,
            directoryId: image.directoryId,
          }))}
          onClose={() => setIsAddToAlbumOpen(false)}
          onAdded={() => {
            window.electronAPI?.collectionWindowAction?.({ type: 'albumsChanged' });
          }}
        />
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
