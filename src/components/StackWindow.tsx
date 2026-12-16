import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Layers, Star, Trash2, Unlink, X } from 'lucide-react';
import { type IndexedImage, type StackWindowPayload } from '../types';
import SimilarityStackExpandedViewWrapper from './SimilarityStackExpandedViewWrapper';
import ImageContextMenu from './ImageContextMenu';
import { useContextMenu } from '../hooks/useContextMenu';
import { buildSubGroups } from '../hooks/useImageStacking';
import { getImageMediaUrl } from '../utils/mediaUrl';
import { computeRangeSelection } from '../utils/selectionRange';
import { compactOpenHint } from '../hooks/useImageSelection';
import { serializeStackImages } from '../services/stackWindowService';
import { useAiFeaturesEnabled } from '../services/aiFeatureAccess';
import { FileOperations } from '../services/fileOperations';
import { useSettingsStore } from '../store/useSettingsStore';
import { useImageStore } from '../store/useImageStore';

/**
 * StackWindow — a similarity stack popped out into its own Electron window
 * (`?stackWindow=true`).
 *
 * The window is a separate renderer with an EMPTY image store, so nothing
 * store-driven works here: the stack arrives as a payload snapshot over the
 * `stack-window-ready` handshake, thumbnails are fetched from the on-disk
 * cache (the same `get-thumbnail` IPC the dev testers use) instead of the
 * store-bound `thumbnailManager`, and edits are forwarded back to the main
 * window, which owns the real store.
 *
 * Everything the user can DO here is read-mostly: browse the stack, favourite
 * an image, open one in the image viewer, change the grouping dimensions (a
 * persisted setting, shared through the settings file), and — for a selection
 * — favourite, remove from the stack, or delete. Favourites and unmerges are
 * flipped in this window's own snapshot for an instant response and forwarded
 * to the store that owns the library. Deletions are the one write this window
 * performs itself — it holds the payload's directory paths (the file operation
 * needs nothing else) and the user must see a failure where they clicked. The
 * window that owns the store is then told which ids are gone, so it can drop
 * them and their caches.
 *
 * The window has no footer, so a selection's bulk actions live on a floating
 * bar that exists only while something is selected.
 */

/** Height of the drag bar — matches the OS title-bar overlay the window uses. */
const DRAG_BAR_HEIGHT = 32;

const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mkv', '.mov', '.avi'];

const isVideoAsset = (image: IndexedImage): boolean => {
  if (image.fileType?.startsWith('video/')) return true;
  const name = (image.name || '').toLowerCase();
  return VIDEO_EXTENSIONS.some((ext) => name.endsWith(ext));
};

/**
 * Rebuild an `IndexedImage` from its wire form.
 *
 * The handle is a stub without `getFile` on purpose: every path that would
 * read the file — the hover preview, the media URL builder — checks for a
 * usable handle and falls back to the absolute path. Giving it a *fake*
 * `getFile` would be worse than giving it none, because the fallback is the
 * working path. The stub does carry `_filePath`, though: that is the field
 * `getImageAbsolutePath` reads first, and it is the only location source that
 * does not depend on the payload's directory map having an entry for this
 * image, so keeping it makes path resolution work even for an image whose
 * directory is not in the map.
 *
 * `thumbnailUrl` and the handle are cleared back to "unknown" rather than
 * inherited. Both are renderer-bound: the URL is a `blob:` minted by the main
 * window (meaningless here) and the handle cannot cross IPC at all — and the
 * card the stack view renders will only draw an image once its status says the
 * bytes are actually in hand, so anything inherited would be a lie this window
 * then has no reason to correct.
 */
const reconstructImage = (raw: any): IndexedImage => {
  const { handlePath, handle: _handle, ...rest } = raw;
  return {
    ...rest,
    thumbnailUrl: undefined,
    thumbnailStatus: 'loading',
    thumbnailHandle: undefined,
    handle: {
      name: raw.name,
      kind: 'file' as const,
      ...(handlePath ? { _filePath: handlePath } : {}),
    } as unknown as FileSystemFileHandle,
  } as IndexedImage;
};

/**
 * Narrow an IPC byte payload to a real `ArrayBuffer`.
 *
 * `BlobPart` accepts only `ArrayBuffer`, never the `SharedArrayBuffer` half of
 * `ArrayBufferLike`, and a view's backing store is the whole (possibly shared,
 * possibly larger) buffer — so the bytes are copied into a fresh one rather
 * than handed over by reference. Same helper the dev testers use for the
 * identical `get-thumbnail` payload.
 */
const toArrayBuffer = (data: ArrayBuffer | ArrayBufferView): ArrayBuffer => {
  if (data instanceof ArrayBuffer) return data;
  const view = data as ArrayBufferView;
  const copy = new Uint8Array(view.byteLength);
  copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return copy.buffer;
};

/**
 * Input types that own Escape while they have focus.
 *
 * `<input type="checkbox">` is an `<input>` too, but Escape means nothing to a
 * checkbox — and clicking one is what a user does in this window's header
 * before ever reaching for the keyboard — so treating every INPUT as "the user
 * is typing" would disable the shortcut for exactly those users.
 */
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

const StackWindow: React.FC = () => {
  const aiFeaturesEnabled = useAiFeaturesEnabled();
  const displayStarredFirst = useSettingsStore(s => s.displayStarredFirst);
  const stackGroupByDimensions = useSettingsStore(s => s.stackGroupByDimensions);
  // Same sort the wrapper reads — a Shift+click run must be measured over the
  // order the cards are actually drawn in.
  const sortOrder = useImageStore(s => s.sortOrder);
  const randomSeed = useImageStore(s => s.randomSeed);
  const [payload, setPayload] = useState<StackWindowPayload | null>(null);
  const [images, setImages] = useState<IndexedImage[]>([]);
  const [selectedImages, setSelectedImages] = useState<Set<string>>(() => new Set());
  // The last image picked, which a Shift+click measures a run from. The
  // library store keeps the same field; this window keeps its own because its
  // selection never touches that store (see `computeRangeSelection`).
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null);
  // True while a delete batch is running, so the bar's button cannot start a
  // second pass over the same files and says what it is doing.
  const [isDeleting, setIsDeleting] = useState(false);
  // Right-click menu. The hook is store-blind for everything this window
  // offers — its one store-dependent item ("Open Stack in New Window") stays
  // hidden here because this window's store holds no images, which is exactly
  // right: the stack is already popped out.
  const {
    contextMenu,
    showContextMenu,
    hideContextMenu,
    copyImage,
    copyPrompt,
    copyNegativePrompt,
    copySeed,
    copyModel,
    copyRawMetadata,
    copyPath,
    showInFolder,
    openWithNativeViewer,
  } = useContextMenu();
  // Every blob URL this window creates, so they are all revoked on unmount and
  // when a new payload replaces the old one (a refreshed stack).
  const objectUrlsRef = useRef<string[]>([]);
  // Modifiers of the click currently being dispatched. The stack view's
  // checkbox calls `onToggleSelection(imageId)` without its event, so there is
  // nothing on that callback to read; the capture-phase handler on the view's
  // container (see the JSX) records them just before the package's handler
  // runs. Every click overwrites it, so it cannot go stale between gestures.
  const clickModifiersRef = useRef({ shiftKey: false, ctrlKey: false, metaKey: false });

  // ── Theme ────────────────────────────────────────────────────────────
  // Same contract as the viewer window: the OS decides, and later changes
  // arrive over `theme-updated`.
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
  // The first payload is the snapshot the window opened with; later ones are
  // live refreshes from the main window (see `useStackWindowSync`), which
  // re-resolves this stack whenever the library changes. An empty list is a
  // valid refresh: the group dissolved or every member was deleted, and the
  // window must drop the images rather than keep showing ghosts.
  useEffect(() => {
    if (!window.electronAPI?.onStackWindowUpdate) return;
    const unsubscribe = window.electronAPI.onStackWindowUpdate((data) => {
      if (!data || !Array.isArray(data.imageList)) return;

      setPayload(data);
      setImages((previous) => {
        // Carry a resolved thumbnail across a refresh. A new image joining
        // the stack re-sends the whole member list, and re-resolving every
        // member would mean a cache read and a fresh blob URL for images that
        // are already on screen. The key includes `lastModified` because a
        // replaced file must be re-read, not shown from the old bytes.
        const reusable = new Map<string, string>(
          previous
            .filter((image) => image.thumbnailStatus === 'ready' && image.thumbnailUrl)
            .map((image) => [`${image.id}-${image.lastModified}`, image.thumbnailUrl as string]),
        );
        return data.imageList.map((raw: any) => {
          const rebuilt = reconstructImage(raw);
          const url = reusable.get(`${rebuilt.id}-${rebuilt.lastModified}`);
          return url
            ? { ...rebuilt, thumbnailUrl: url, thumbnailStatus: 'ready' as const }
            : rebuilt;
        });
      });
      // Selection is this window's own state; keep the part of it that still
      // refers to images in the refreshed stack.
      setSelectedImages((previous) => {
        const ids = new Set(data.imageList.map((raw: any) => raw.id));
        return new Set([...previous].filter((id) => ids.has(id)));
      });
    });
    return () => unsubscribe();
  }, []);

  // Ask the main process for the payload. Sent after the listener above is
  // registered — the reply is a `send` back to this window, so a request made
  // during the same tick as the subscription could otherwise be missed.
  useEffect(() => {
    window.electronAPI?.stackWindowReady?.();
  }, []);

  // ── Thumbnails ───────────────────────────────────────────────────────
  // `thumbnailManager` publishes its results into the image store, which is
  // empty here, so this window reads the same on-disk cache directly through
  // the `get-thumbnail` IPC — the key is `${id}-${lastModified}`, exactly what
  // the main window's manager caches under.
  useEffect(() => {
    if (!payload || images.length === 0) return;
    if (!window.electronAPI?.getThumbnail) return;

    let cancelled = false;

    const resolveUrl = async (image: IndexedImage): Promise<string | null> => {
      try {
        const key = `${image.id}-${image.lastModified}`;
        const cached = await window.electronAPI!.getThumbnail(key);
        if (cached?.success && cached.data) {
          const bytes = cached.data as ArrayBuffer | ArrayBufferView;
          // Tracking of the returned URL is the caller's job (see below) —
          // this function owns creation only.
          return URL.createObjectURL(new Blob([toArrayBuffer(bytes)], { type: 'image/webp' }));
        }
      } catch {
        // Fall through to the full-size fallback below.
      }

      // Cache miss. Stills fall back to the file itself over the app's media
      // protocol — correct, just heavier. Videos do not: a poster has to be a
      // decoded frame, and the card renders its own placeholder rather than
      // pretending a video file is an image.
      if (isVideoAsset(image)) return null;
      return getImageMediaUrl(image, image.directoryId && payload.directoryPaths[image.directoryId]);
    };

    void (async () => {
      // A refresh keeps the ready thumbnails of members that were already on
      // screen (see the payload handler), so only the newcomers need a lookup.
      const pending = images
        .map((image, index) => ({ image, index }))
        .filter(
          ({ image }) => !(image.thumbnailStatus === 'ready' && image.thumbnailUrl),
        );

      const resolved = await Promise.all(
        pending.map(({ image }) => resolveUrl(image)),
      );
      if (cancelled) {
        resolved.forEach((url) => url && URL.revokeObjectURL(url));
        return;
      }

      // Only blob URLs are ours to release; the media-protocol fallback is a
      // URL the main process serves, and revoking it would be meaningless.
      const created = resolved.filter((url): url is string => !!url && url.startsWith('blob:'));
      objectUrlsRef.current.push(...created);

      const byIndex = new Map<number, string | null>(
        pending.map(({ index }, position) => [index, resolved[position]] as const),
      );

      setImages((previous) =>
        previous.map((image, index) => {
          if (!byIndex.has(index)) return image;
          const url = byIndex.get(index);
          // The URL and the status have to land together, because the card
          // draws an <img> for `ready`+URL and its spinner for anything else —
          // there is no third branch. A URL without the status spins forever
          // (the bug this pairing exists to fix); a status without a URL would
          // ask for a picture that is not there. An image nothing could be
          // resolved for is marked `error` rather than left `loading`, so its
          // state is at least final and honest.
          return url
            ? { ...image, thumbnailUrl: url, thumbnailStatus: 'ready' as const }
            : { ...image, thumbnailUrl: undefined, thumbnailStatus: 'error' as const };
        }),
      );
    })();

    return () => {
      cancelled = true;
    };
    // Keyed on the payload identity only: a re-delivered stack re-resolves, and
    // the per-image updates above deliberately do not retrigger it — keying on
    // `images` would re-enter this effect every time it resolved a thumbnail.
  }, [payload]);

  // Revoke every blob URL this window made when it goes away.
  useEffect(() => () => {
    objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    objectUrlsRef.current = [];
  }, []);

  // ── Closing ──────────────────────────────────────────────────────────
  const handleClose = useCallback(() => {
    if (window.electronAPI?.stackWindowClose) {
      window.electronAPI.stackWindowClose();
    } else {
      window.close();
    }
  }, []);

  // Escape leaves this window — the same gesture that closes the viewer window
  // and the in-app drill-down. It is registered here rather than on the stack
  // view on purpose: the payload handshake can stall (the listener only asks
  // for the payload once, on mount), and the loading state must not be a room
  // with no door. A key typed into a text field is that field's to handle; this
  // window has none today, so the guard is here for whoever adds one.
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
      handleClose();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleClose]);

  // ── Selection ────────────────────────────────────────────────────────
  // The order the cards are drawn in. The package renders each sub-group's
  // `imageIds` in the order `buildSubGroups` sorted them (the wrapper builds
  // its sub-groups from the same settings), so this flattening is what a
  // Shift+click run must be measured over — the payload's own order is
  // newest-first, not drawn order, and a run over it would select a different
  // set of cards than the ones between the two clicks.
  const displayOrder = useMemo(
    () => buildSubGroups(images, displayStarredFirst, stackGroupByDimensions, sortOrder, randomSeed)
      .flatMap((group) => group.imageIds),
    [images, displayStarredFirst, stackGroupByDimensions, sortOrder, randomSeed],
  );

  const handleRangeSelection = useCallback((imageId: string) => {
    const next = computeRangeSelection(
      selectedImages,
      selectionAnchorId,
      imageId,
      displayOrder,
    );
    // Not on screen: swallow the gesture rather than letting it fall through
    // to the viewer (which would replace the selection).
    if (!next) return;
    setSelectedImages(next.selectedImages);
    setSelectionAnchorId(next.selectionAnchorId);
  }, [selectedImages, selectionAnchorId, displayOrder]);

  // Runs before the package's own handlers, which is the point: the checkbox
  // stops propagation and calls `onToggleSelection` with the id alone, so a
  // Shift held over the box would otherwise be invisible to this window.
  const captureClickModifiers = useCallback((event: React.MouseEvent) => {
    clickModifiersRef.current = {
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    };
  }, []);

  /**
   * Toggle one image, or extend the run when Shift is held.
   *
   * Shift+click on the checkbox is the same gesture as Shift+click on the
   * card — and the same rule the image grid follows — so it selects the run
   * between the near edge of the selection and the clicked image. The
   * modifier comes from `clickModifiersRef` because the package hands this
   * callback only the image id.
   */
  const handleToggleSelection = useCallback((imageId: string) => {
    if (clickModifiersRef.current.shiftKey && selectedImages.size > 0) {
      handleRangeSelection(imageId);
      return;
    }

    const next = new Set(selectedImages);
    if (next.has(imageId)) {
      // Deselecting never moves the anchor: the rest of the selection keeps
      // its own, and a removed anchor is re-derived on the next Shift+click
      // (the store's `toggleImageSelection` follows the same rule).
      next.delete(imageId);
    } else {
      next.add(imageId);
      // Picking makes this the most recent selection — the Shift anchor.
      setSelectionAnchorId(imageId);
    }
    setSelectedImages(next);
  }, [handleRangeSelection, selectedImages]);

  // ── Opening an image ─────────────────────────────────────────────────
  // Self-contained, like the viewer's own navigation: this window already
  // holds the stack, so it can build the viewer payload without asking the
  // main window for anything.
  //
  // The card click carries the event, so modifiers are handled here exactly
  // as the library handles them (`useImageSelection.handleImageSelection`):
  // Shift extends the selection over the drawn order, Ctrl/Cmd toggles one
  // card, and only an unmodified click opens the viewer.
  const handleImageClick = useCallback((image: IndexedImage, event?: React.MouseEvent) => {
    if (event?.shiftKey && selectedImages.size > 0) {
      handleRangeSelection(image.id);
      return;
    }
    if (event?.ctrlKey || event?.metaKey) {
      handleToggleSelection(image.id);
      return;
    }

    if (!window.electronAPI?.openImageViewer || !payload) return;

    const index = images.findIndex((candidate) => candidate.id === image.id);
    const directoryPath = payload.directoryPaths[image.directoryId] || '';

    window.electronAPI
      .openImageViewer({
        imageId: image.id,
        directoryPath,
        currentIndex: index === -1 ? 0 : index,
        totalImages: images.length,
        imageList: serializeStackImages(images),
        ...compactOpenHint(image),
      })
      .catch(() => {
        // A refused viewer window is not worth interrupting the stack for.
      });
  }, [handleRangeSelection, handleToggleSelection, images, payload, selectedImages]);

  // ── Context menu ─────────────────────────────────────────────────────
  // The package view forwards every card's right-click here (see its
  // `onContextMenu` prop). The directory path comes from the payload because
  // path-based actions — Copy Image Path, Show in Folder, Open in Native
  // Viewer — must resolve real locations, and this window has no directory
  // store to look one up in.
  const handleContextMenu = useCallback((image: IndexedImage, event: React.MouseEvent) => {
    const directoryPath =
      (image.directoryId && payload?.directoryPaths[image.directoryId]) || '';
    // The selection this window shows is its own state — the hook's store has
    // no images here — so snapshot it from the live list. Only a right-click
    // *inside* the selection may act on all of it (see pathTargets).
    const menuSelection =
      selectedImages.has(image.id) && selectedImages.size > 1
        ? images
            .filter((candidate) => selectedImages.has(candidate.id))
            .map((candidate) => ({
              image: candidate,
              directoryPath:
                (candidate.directoryId && payload?.directoryPaths[candidate.directoryId]) || '',
            }))
        : undefined;
    // This window IS the stack, so hand its membership over explicitly: the
    // hook's store has no images to resolve one from. The menu item then acts
    // on the stack exactly as the payload refresh last delivered it.
    showContextMenu(event, image, directoryPath, menuSelection, images.map(member => member.id));
  }, [images, payload, selectedImages, showContextMenu]);

  // ── Favourites ───────────────────────────────────────────────────────
  // Toggled locally for an instant star, and forwarded so the main window's
  // store — the real one — records it.
  const handleToggleFavorite = useCallback((imageId: string) => {
    setImages((previous) =>
      previous.map((image) =>
        image.id === imageId ? { ...image, isFavorite: !image.isFavorite } : image,
      ),
    );
    window.electronAPI?.stackWindowAction?.({ type: 'toggleFavorite', imageId });
  }, []);

  // This window's selection lives here, not in a store — so "select all" is a
  // local set of every member. Used by both the header control and the
  // right-click menu.
  const handleSelectAll = useCallback(() => {
    setSelectedImages(new Set(images.map(image => image.id)));
  }, [images]);

  const handleSelectAllFromMenu = useCallback(() => {
    hideContextMenu();
    handleSelectAll();
  }, [handleSelectAll, hideContextMenu]);

  // ── Selection bar actions ────────────────────────────────────────────
  // This window has no footer, so deselect and delete live on a floating bar
  // attached to the selection itself (see the JSX below).
  const handleClearSelection = useCallback(() => {
    setSelectedImages(new Set());
    setSelectionAnchorId(null);
  }, []);

  /**
   * Flip the star on every selected image.
   *
   * Same semantics as the library footer's star: each image is toggled
   * individually, so a mixed selection has every member flipped rather than
   * all being forced into one state. The local snapshot flips immediately —
   * the same optimistic update a single card's star makes — and one forwarded
   * action carries the whole batch to the store that owns the library.
   */
  const handleToggleSelectedFavorites = useCallback(() => {
    const ids = images
      .filter((image) => selectedImages.has(image.id))
      .map((image) => image.id);
    if (ids.length === 0) return;

    const targets = new Set(ids);
    setImages((previous) =>
      previous.map((image) =>
        targets.has(image.id) ? { ...image, isFavorite: !image.isFavorite } : image,
      ),
    );
    window.electronAPI?.stackWindowAction?.({ type: 'toggleFavorites', imageIds: ids });
  }, [images, selectedImages]);

  /**
   * Remove every selected image from this stack.
   *
   * "Removing" is clearing the group ids the stack is resolved from; only the
   * window that owns the annotations map can write that, so this is a
   * request. The snapshot drops the images right away — in this view they are
   * no longer members — and a successful write makes the owner's debounced
   * refresh confirm it. A failed write is logged there and is repaired by the
   * next refresh this window receives.
   */
  const handleRemoveSelectedFromStack = useCallback(() => {
    const ids = images
      .filter((image) => selectedImages.has(image.id))
      .map((image) => image.id);
    if (ids.length === 0) return;

    const removed = new Set(ids);
    setImages((previous) => previous.filter((image) => !removed.has(image.id)));
    setSelectedImages((previous) => {
      const next = new Set(previous);
      ids.forEach((id) => next.delete(id));
      return next;
    });
    window.electronAPI?.stackWindowAction?.({ type: 'unmerge', imageIds: ids });
  }, [images, selectedImages]);

  /**
   * Move every selected image's file to the trash.
   *
   * The file operation is done here, in the window the user is looking at:
   * `FileOperations.deleteFile` needs only the image's directory id and name,
   * both of which the payload carries, and a failure must be reported where
   * the click happened rather than in a window that may be behind this one.
   * The images that left the disk are then removed from this snapshot and
   * forwarded to the window that owns the store, which drops them from the
   * library and purges the caches derived from them.
   *
   * The confirmation follows the same persisted preference as every other
   * delete path (`Settings → General → Confirm before deleting`); asking here
   * also means the owner never has to prompt on our behalf.
   */
  const handleDeleteSelected = useCallback(async () => {
    if (isDeleting) return;
    const targets = images.filter((image) => selectedImages.has(image.id));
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
      // Sequential on purpose: each delete is a trash operation on disk, and a
      // stack's batch is small enough that the ordering costs nothing while
      // keeping the failure report deterministic.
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
      const deleted = new Set(deletedIds);
      setImages((previous) => previous.filter((image) => !deleted.has(image.id)));
      setSelectedImages((previous) => {
        const next = new Set(previous);
        deletedIds.forEach((id) => next.delete(id));
        return next;
      });
      // The files are already in the trash; this hands the one store that
      // owns the library the ids to forget. A refresh will also arrive from
      // `useStackWindowSync`, which is what repairs the two windows if this
      // one ever diverged.
      window.electronAPI?.stackWindowAction?.({ type: 'delete', imageIds: deletedIds });
    }

    if (failures.length > 0) {
      // One alert for the batch: a per-image alert would stack windows on
      // top of each other. The successful deletions above still stand.
      const [first] = failures;
      window.alert(
        failures.length === 1
          ? `Failed to delete ${first.name}: ${first.error ?? 'Unknown error'}`
          : `${failures.length} images could not be deleted. First error — ${first.name}: ${first.error ?? 'Unknown error'}`,
      );
    }
  }, [images, selectedImages, isDeleting]);

  // Only the ABSENCE of a payload means "still loading" — an empty image list
  // is a real answer (the stack emptied while the window was open) and has its
  // own state below.
  if (!payload) {
    return (
      <div className="flex items-center justify-center h-screen bg-gray-950 text-gray-400">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-gray-600 border-t-blue-500 rounded-full animate-spin" />
          <span className="text-sm">Loading stack…</span>
        </div>
      </div>
    );
  }

  // The same text main puts in the OS window title, so the bar and the taskbar
  // entry cannot disagree. Read from the payload rather than from state: the
  // label follows a live refresh exactly when the image list does.
  const stackPrompt = payload.basePrompt?.trim() || '';
  const stackTitle = stackPrompt ? `Stack: ${stackPrompt}` : 'Stack';

  // The bar's star mirrors the library footer's: filled, and worded as a
  // removal, only when every selected image is already a favourite.
  const selectedList = images.filter((image) => selectedImages.has(image.id));
  const allSelectedFavorites =
    selectedList.length > 0 && selectedList.every((image) => image.isFavorite);

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-gray-950 flex flex-col">
      {/* Drag bar. The window is frameless with a 32px title-bar overlay, so
          this strip is both the only place the window can be dragged from and
          the spacer that keeps the stack's own header out from under the OS
          window controls. */}
      <div
        className="flex items-center gap-2 px-3 shrink-0 bg-gray-900/60 border-b border-gray-800/60 select-none"
        style={{ height: DRAG_BAR_HEIGHT, WebkitAppRegion: 'drag' } as any}
      >
        <Layers size={14} className="text-blue-700 dark:text-blue-400 shrink-0" />
        <span className="text-xs font-semibold text-gray-300 truncate">
          {stackTitle}
        </span>
        <span className="text-[11px] text-gray-500 shrink-0">
          {images.length} {images.length === 1 ? 'image' : 'images'}
        </span>
      </div>

      <div
        className="flex-1 min-h-0 flex flex-col"
        onClickCapture={captureClickModifiers}
      >
        {/* A live refresh can empty the stack entirely: the group dissolved,
            or every member was deleted. Saying so is better than the spinner
            the loading state would otherwise show forever. */}
        {images.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center px-6">
            <Layers size={22} className="text-gray-600" />
            <p className="text-sm text-gray-400">This stack is empty</p>
            <p className="text-xs text-gray-500 max-w-sm">
              Its images were removed from the library or moved to another stack.
            </p>
          </div>
        ) : aiFeaturesEnabled ? (
          /* The stack view itself is an AI feature and renders nothing without
             one (see the gate in SimilarityStackExpandedViewWrapper). Without
             this, a window opened by a user who is not entitled to it would be a
             drag bar over an empty pane, which reads as a broken window rather
             than a feature that is switched off. The drag bar above deliberately
             stays: it carries the label, the count and the close button. */
          <SimilarityStackExpandedViewWrapper
            images={images}
            onImageClick={handleImageClick}
            selectedImages={selectedImages}
            // Nothing in this window draws a "back" affordance — the view drops
            // both of them in standalone mode — so this is inert today and is
            // passed only so the callback can never be undefined. Escape and
            // the drag bar are the ways out.
            onBack={handleClose}
            // No library behind this window: the header's Library button and
            // close X mean nothing here, and the window has its own chrome.
            isStandaloneWindow
            onToggleFavorite={handleToggleFavorite}
            onToggleSelection={handleToggleSelection}
            onSelectAll={handleSelectAll}
            onContextMenu={handleContextMenu}
          />
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center px-6">
            <Layers size={22} className="text-gray-600" />
            <p className="text-sm text-gray-400">Stack view is not available</p>
            <p className="text-xs text-gray-500 max-w-sm">
              Viewing a stack needs AI features, which are currently off.
            </p>
          </div>
        )}
      </div>

      {/* Floating selection bar. There is no footer in this window, so the
          bulk actions that live there in the main library follow the
          selection instead: the bar exists only while something is selected
          and disappears with the last deselected card. */}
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
                ? 'text-yellow-600 dark:text-yellow-400 hover:text-yellow-500 dark:hover:text-yellow-300 hover:bg-yellow-500/15'
                : 'text-gray-400 hover:text-yellow-600 dark:hover:text-yellow-400 hover:bg-white/10'
            }`}
          >
            <Star size={14} className={allSelectedFavorites ? 'fill-current' : ''} />
            {allSelectedFavorites ? 'Unfavorite' : 'Favorite'}
          </button>
          {/* Unmerging writes annotations, which is an AI-feature capability —
              the same gate the library's own toolbar puts on this action. */}
          {aiFeaturesEnabled && (
            <button
              type="button"
              onClick={handleRemoveSelectedFromStack}
              title="Remove selected images from this stack"
              aria-label="Remove from Stack"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium text-amber-700 dark:text-amber-400 hover:text-amber-600 dark:hover:text-amber-300 hover:bg-amber-500/15 transition-colors"
            >
              <Unlink size={14} />
              Remove from Stack
            </button>
          )}
          <div className="w-px h-4 bg-gray-700/60 mx-1.5" />
          <button
            type="button"
            onClick={handleDeleteSelected}
            disabled={isDeleting}
            title="Delete Selected"
            aria-label="Delete Selected"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium text-red-700 dark:text-red-400 hover:text-red-600 dark:hover:text-red-300 hover:bg-red-500/15 transition-colors disabled:opacity-50 disabled:cursor-wait"
          >
            <Trash2 size={14} />
            {isDeleting ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      )}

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
        onSelectAllInStack={handleSelectAllFromMenu}
        // No "Open Stack in New Window": this window *is* that window.
      />
    </div>
  );
};

export default StackWindow;
