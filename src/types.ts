import type { MainProcessGpuReport } from './services/gpuPreference';

/**
 * Settings modal tabs. Single source of truth: SettingsModal renders them,
 * App/TopMenuBar/CustomMenuBar route to them (the Help → "Try Premium" item
 * opens 'license').
 */
export type SettingsTab =
  | 'general'
  | 'folders'
  | 'hotkeys'
  | 'baseModels'
  | 'license'
  | 'about'
  | 'ai';

/**
 * Appearance preference (Settings → General → Theme). `'system'` (the default)
 * follows the OS dark-mode setting; `'light'` and `'dark'` pin the app-wide
 * theme regardless of the OS. Electron's main process mirrors this into
 * `nativeTheme.themeSource` so every window's content and native chrome agree.
 */
export type ThemePreference = 'system' | 'light' | 'dark';

export interface ElectronAPI {
  trashFile: (
    filename: string,
  ) => Promise<{ success: boolean; error?: string }>;
  /**
   * Move files back from the OS trash (undo of a delete). Each request names
   * the original absolute path; results are returned in request order.
   */
  restoreTrashedFiles: (
    requests: Array<{ originalPath: string; trashedAt?: number }>,
  ) => Promise<{
    success: boolean;
    results?: Array<{
      originalPath: string;
      success: boolean;
      error?: string;
      code?: 'not-found' | 'exists' | 'denied' | 'failed' | 'unsupported';
    }>;
    error?: string;
  }>;
  /** Child window Ctrl+Z — asks the main window to run its undo stack. */
  requestUndo: () => void;
  onUndoRequested: (callback: () => void) => () => void;
  renameFile: (
    oldName: string,
    newName: string,
  ) => Promise<{ success: boolean; error?: string }>;
  /**
   * Rename a folder in place (same parent). `oldPath` must be a library root
   * or lie inside one. The main process renames on disk and keeps its own
   * allow-list attached to the new path; the renderer re-keys every derived
   * record (see folderRenameService + relocateImages).
   */
  renameFolder: (
    oldPath: string,
    newName: string,
  ) => Promise<{
    success: boolean;
    error?: string;
    oldPath?: string;
    newPath?: string;
    name?: string;
  }>;
  setCurrentDirectory: (
    dirPath: string,
  ) => Promise<{ success: boolean; error?: string }>;
  updateAllowedPaths: (
    paths: string[],
  ) => Promise<{ success: boolean; error?: string }>;
  showDirectoryDialog: () => Promise<{
    success: boolean;
    path?: string;
    name?: string;
    canceled?: boolean;
    error?: string;
  }>;
  /**
   * Export an Albums LoRA dataset: opens the native directory picker and
   * writes each captioned item's image plus a same-stem `.txt` caption file.
   * Source paths are validated against the allowed library folders in main.
   */
  exportLoraDataset: (payload: {
    items: Array<{ sourcePath: string; fileName: string; caption: string }>;
  }) => Promise<{
    success: boolean;
    canceled?: boolean;
    folder?: string;
    exported?: number;
    errors?: string[];
    error?: string;
  }>;
  showSaveDialog: (options: {
    title?: string;
    defaultPath?: string;
    filters?: { name: string; extensions: string[] }[];
  }) => Promise<{
    success: boolean;
    path?: string;
    canceled?: boolean;
    error?: string;
  }>;
  showItemInFolder: (
    filePath: string,
  ) => Promise<{ success: boolean; error?: string }>;
  openCacheLocation: (
    cachePath: string,
  ) => Promise<{ success: boolean; error?: string }>;
  listSubfolders: (
    folderPath: string,
  ) => Promise<{
    success: boolean;
    subfolders?: { name: string; path: string }[];
    error?: string;
  }>;
  listDirectoryFiles: (args: {
    dirPath: string;
    recursive?: boolean;
  }) => Promise<{
    success: boolean;
    files?: {
      name: string;
      lastModified: number;
      size: number;
      type: string;
      birthtimeMs?: number;
    }[];
    /** True when the scan hit its entry cap and stopped early. */
    truncated?: boolean;
    error?: string;
  }>;
  /**
   * Start a streaming directory scan. The reply carries only the id — batches
   * are pulled one at a time with `nextDirectoryScanBatch`, so a renderer that
   * is busy indexing throttles the walk rather than queueing batches it never
   * asked for. Always pair with `cancelDirectoryScan` in a `finally`.
   */
  startDirectoryScan: (args: {
    dirPath: string;
    recursive?: boolean;
    batchSize?: number;
  }) => Promise<{ success: boolean; scanId?: string; error?: string }>;
  nextDirectoryScanBatch: (scanId: string) => Promise<{
    success: boolean;
    files?: {
      name: string;
      lastModified: number;
      size: number;
      type: string;
      birthtimeMs?: number;
    }[];
    /** Matched files so far, across every batch of this scan. */
    scanned?: number;
    /** Entry cap reached; the walk stopped early. */
    truncated?: boolean;
    /** True on the last batch — after this the scan id is gone. */
    done?: boolean;
    error?: string;
  }>;
  cancelDirectoryScan: (
    scanId: string,
  ) => Promise<{ success: boolean; error?: string }>;
  readFile: (
    filePath: string,
  ) => Promise<{
    success: boolean;
    data?: Buffer;
    error?: string;
    errorType?: string;
    errorCode?: string;
  }>;
  readFilesBatch: (
    filePaths: string[],
  ) => Promise<{
    success: boolean;
    files?: {
      success: boolean;
      data?: Buffer;
      path: string;
      error?: string;
      errorType?: string;
      errorCode?: string;
    }[];
    error?: string;
  }>;
  /**
   * Read only the `moov` atom of each video, located by walking the top-level
   * MP4 boxes. `data` begins at the `moov` box header, so the existing MP4
   * parsers consume it as-is. `reason` is set on failure (`NO_MOOV` for a
   * non-MP4 container, `MOOV_TOO_LARGE`, `TRUNCATED`, `READ_FAILED`) — none of
   * which is actionable at the call site, only informative.
   */
  readVideoMoovBatch: (args: {
    filePaths: string[];
    maxBytes?: number;
  }) => Promise<{
    success: boolean;
    files?: {
      path: string;
      success: boolean;
      data?: Buffer;
      offset?: number;
      reason?: string;
      error?: string;
    }[];
    error?: string;
  }>;
  readVideoMetadata: (args: {
    filePath: string;
  }) => Promise<{
    success: boolean;
    comment?: string;
    description?: string;
    title?: string;
    video?: VideoInfo | null;
    error?: string;
  }>;
  getFileStats: (
    filePath: string,
  ) => Promise<{ success: boolean; stats?: any; error?: string }>;
  writeFile: (
    filePath: string,
    data: any,
  ) => Promise<{ success: boolean; error?: string }>;

  moveFiles: (args: {
    files: { sourcePath: string; name: string }[];
    targetDir: string;
  }) => Promise<{
    success: boolean;
    results?: { sourcePath: string; targetPath?: string; success: boolean; error?: string }[];
    sourceDirectories?: string[];
    error?: string;
  }>;
  /**
   * Relocate the main-process-owned derived files for a set of in-app
   * moves/renames: the thumbnail `.webp` (old key → new key) and the JSON
   * metadata-cache record (source cacheId → target cacheId). Renderer-side
   * stores (annotations, vectors) are re-keyed separately.
   */
  relocateDerivedFiles: (args: {
    moves: ImageRelocationMove[];
    /**
     * Folder-level cache rewrites, run once per cache by the main process.
     * Present for folder renames, where thousands of records move together.
     */
    folderCaches?: FolderCacheRelocation[];
  }) => Promise<{
    success: boolean;
    results?: RelocateDerivedFilesResult[];
    error?: string;
  }>;
  deleteFile: (
    filePath: string,
  ) => Promise<{ success: boolean; error?: string }>;
  selectDirectory: () => Promise<{ success: boolean; path?: string }>;
  selectPath: (
    isDirectory?: boolean,
  ) => Promise<{ success: boolean; path?: string }>;
  openDirectory: (
    path: string,
  ) => Promise<{ success: boolean; error?: string }>;
  openFile: (
    filePath: string,
  ) => Promise<{ success: boolean; error?: string }>;
  ensureDirectory: (
    dirPath: string,
  ) => Promise<{ success: boolean; error?: string }>;
  checkDirectoryConnection: (
    dirPath: string,
  ) => Promise<{ success: boolean; isConnected: boolean }>;
  getUserDataPath: () => Promise<string>;
  getSettings: () => Promise<any>;
  saveSettings: (
    settings: any,
  ) => Promise<{ success: boolean; error?: string }>;
  /**
   * Another window persisted a settings change. Carries no payload: the
   * listener re-reads the settings file, so every window converges on the
   * file's values. Optional because older preloads and test stubs lack it.
   */
  onSettingsChanged?: (callback: () => void) => () => void;
  getDefaultCachePath: () => Promise<{
    success: boolean;
    path?: string;
    error?: string;
  }>;
  getAppVersion: () => Promise<string>;
  joinPaths: (
    ...paths: string[]
  ) => Promise<{ success: boolean; path?: string; error?: string }>;
  joinPathsBatch: (args: {
    basePath: string;
    fileNames: string[];
  }) => Promise<{ success: boolean; paths?: string[]; error?: string }>;
  startFileDrag: (args: {
    files?: string[];
    directoryPath: string;
    relativePath: string;
    id?: string;
    lastModified?: number;
  }) => void;

  // --- Caching ---
  getCachedData: (
    cacheId: string,
  ) => Promise<{ success: boolean; data?: any; error?: string }>;
  getCacheChunk: (args: {
    cacheId: string;
    chunkIndex: number;
  }) => Promise<{ success: boolean; data?: any; error?: string }>;
  getCacheSummary: (
    cacheId: string,
  ) => Promise<{ success: boolean; data?: any; error?: string }>;
  cacheData: (args: {
    cacheId: string;
    data: any;
  }) => Promise<{ success: boolean; error?: string }>;
  prepareCacheWrite: (args: {
    cacheId: string;
  }) => Promise<{ success: boolean; error?: string }>;
  writeCacheChunk: (args: {
    cacheId: string;
    chunkIndex: number;
    data: any;
  }) => Promise<{ success: boolean; error?: string }>;
  finalizeCacheWrite: (args: {
    cacheId: string;
    record: any;
  }) => Promise<{ success: boolean; error?: string }>;
  clearCacheData: (
    cacheId: string,
  ) => Promise<{ success: boolean; error?: string }>;
  deleteCacheEntries: (args: {
    cacheIds: string[];
    imageIds: string[];
  }) => Promise<{ success: boolean; deletedCount?: number; error?: string }>;
  getThumbnail: (thumbnailId: string) => Promise<{
    success: boolean;
    data?: Buffer;
    error?: string;
    /** Cached bytes were withheld because the source image file is gone. */
    sourceMissing?: boolean;
  }>;
  cacheThumbnail: (args: {
    thumbnailId: string;
    data: Uint8Array;
  }) => Promise<{ success: boolean; error?: string; errorCode?: string }>;
  deleteThumbnailsBatch: (
    thumbnailIds: string[],
  ) => Promise<{ success: boolean; deletedCount?: number; error?: string }>;
  clearMetadataCache: () => Promise<{ success: boolean; error?: string }>;
  clearThumbnailCache: () => Promise<{ success: boolean; error?: string }>;
  deleteCacheFolder: () => Promise<{
    success: boolean;
    needsRestart?: boolean;
    error?: string;
  }>;
  restartApp: () => Promise<{ success: boolean; error?: string }>;

  // --- Checkpoint → base model lookup (electron/checkpointLookup.mjs) ---
  //
  // `results` is positionally aligned with the `refs` that were sent, so the
  // caller zips them back onto its own list rather than matching on keys.
  resolveBaseModels: (args: {
    refs: CheckpointRef[];
    allowNetwork?: boolean;
  }) => Promise<{
    success: boolean;
    results?: (BaseModelEntry | null)[];
    stats?: { total: number; fromTable: number; fetched: number } | null;
    error?: string;
  }>;
  getBaseModelTable: () => Promise<{
    success: boolean;
    entries?: Record<string, BaseModelEntry>;
    error?: string;
  }>;
  clearBaseModelTable: () => Promise<{ success: boolean; error?: string }>;
  /**
   * Writes user-authored mappings and returns the whole table back.
   *
   * A mapping with an empty `baseModel` clears that checkpoint's manual row.
   * The returned table is what the renderer adopts, so it never has to guess
   * at what the write did.
   */
  setBaseModelMappings: (args: {
    mappings: Array<{ key: string; baseModel: string | null; checkpointName?: string | null }>;
  }) => Promise<{
    success: boolean;
    entries?: Record<string, BaseModelEntry>;
    error?: string;
  }>;
  /**
   * Fires when *another* window wrote the table (a resolve run, a mapping
   * saved in Settings, or a clear) — the sender already has the new table from
   * its own call, so it is not told. The event carries nothing: the receiver
   * re-reads the table, which keeps one shape of it rather than a second copy
   * crossing IPC.
   *
   * Needed because the table is per renderer process and the image viewer is a
   * window of its own — without this, a viewer opened before the resolve landed
   * would show no base model for the rest of its life.
   */
  onBaseModelTableChanged?: (callback: () => void) => () => void;

  onLoadDirectoryFromCLI: (callback: (dirPath: string) => void) => () => void;
  onMenuAddFolder: (callback: () => void) => () => void;
  onMenuOpenSettings: (callback: () => void) => () => void;
  onMenuOpenAbout: (callback: () => void) => () => void;
  onMenuOpenLicense: (callback: () => void) => () => void;
  onMenuToggleView: (callback: () => void) => () => void;
  onMenuShowChangelog: (callback: () => void) => () => void;
  /**
   * Show/hide the NATIVE Help → "Try Premium" item. The renderer owns the
   * premium decision and pushes the visibility, so the main process never has
   * to interpret license state itself.
   */
  setTryPremiumMenuVisible: (visible: boolean) => void;
  testUpdateDialog: () => Promise<{
    success: boolean;
    response?: number;
    error?: string;
  }>;
  getTheme: () => Promise<{ shouldUseDarkColors: boolean }>;
  /**
   * The OS regional date/time format. Windows returns the exact short-date
   * and time patterns from the user's regional settings (`dd-MM-yyyy`,
   * `HH:mm:ss`); elsewhere only the locale is known and formatting falls
   * back to Intl. Optional because test doubles need not provide it.
   */
  getSystemDateFormat?: () => Promise<{
    locale?: string;
    datePattern?: string;
    timePattern?: string;
  }>;
  onThemeUpdated: (
    callback: (theme: { shouldUseDarkColors: boolean }) => void,
  ) => () => void;
  toggleFullscreen: () => Promise<{
    success: boolean;
    isFullscreen?: boolean;
    error?: string;
  }>;
  onFullscreenChanged: (
    callback: (state: { isFullscreen: boolean }) => void,
  ) => () => void;
  onFullscreenStateCheck: (
    callback: (state: { isFullscreen: boolean }) => void,
  ) => () => void;


  // File watching
  startWatchingDirectory: (args: {
    directoryId: string;
    dirPath: string;
  }) => Promise<{ success: boolean; error?: string }>;
  stopWatchingDirectory: (args: {
    directoryId: string;
  }) => Promise<{ success: boolean }>;
  getWatcherStatus: (args: {
    directoryId: string;
  }) => Promise<{ success: boolean; active: boolean }>;
  onNewImagesDetected: (
    callback: (data: {
      directoryId: string;
      files: Array<{
        name: string;
        path: string;
        lastModified: number;
        size: number;
        type: string;
      }>;
    }) => void,
  ) => () => void;
  onImagesDeleted: (
    callback: (data: {
      directoryId: string;
      paths: string[];
    }) => void,
  ) => () => void;
  onWatcherDebug: (callback: (data: { message: string }) => void) => () => void;
  onWatcherError: (
    callback: (data: { directoryId: string; error: string }) => void,
  ) => () => void;

  // External Apps

  setWindowControlsVisibility: (
    visible: boolean,
  ) => Promise<{ success: boolean; error?: string }>;
  openExternal: (url: string) => Promise<{ success: boolean; error?: string }>;
  verifyGumroadLicense: (
    productPermalink: string,
    licenseKey: string,
    productId?: string,
  ) => Promise<{ success: boolean; message?: string; purchase?: Record<string, unknown> }>;
  isDev: () => Promise<boolean>;
  /** Every GPU Chromium's GPU process detected, plus the active one —
   *  main-process source (app.getGPUInfo), available at startup without a
   *  model load. */
  getGpuInfo: () => Promise<MainProcessGpuReport | null>;

  // Dev Tools (tool: which tester to open, e.g. 'auto-tag' | 'semantic-search')
  openDevTools: (tool: string) => Promise<{ success: boolean; error?: string }>;

  // Image Viewer Window
  openImageViewer: (data: {
    imageId: string;
    directoryPath: string;
    currentIndex: number;
    totalImages: number;
    imageList?: any[]; // Serialized snapshot of the current filtered image list
    /** Open directly in compact mode (remembered preference). */
    compact?: boolean;
    /** Precomputed compact content size, so the window is sized before it shows. */
    compactContentWidth?: number;
    compactContentHeight?: number;
  }) => Promise<{ success: boolean; windowId?: number; error?: string }>;
  imageViewerNavigate: (direction: 'next' | 'previous') => void;
  imageViewerAction: (action: {
    type: 'delete' | 'rename' | 'toggleFavorite' | 'addTag' | 'removeTag';
    imageId: string;
    newName?: string;
    tag?: string;
  }) => void;
  imageViewerClose: () => void;
  imageViewerReady: () => void;
  /**
   * Toggle the viewer's compact ("frame the image") mode. `contentWidth` /
   * `contentHeight` describe the web-page area (not the outer window) and are
   * only meaningful when `enabled` is true.
   */
  setViewerCompactMode: (payload: {
    enabled: boolean;
    contentWidth?: number;
    contentHeight?: number;
    /**
     * The largest content size this window may take: the image's fit at scale
     * 1. The main process sets it as the window's maximum, so the OS's own
     * maximise gesture is clamped to the compact maximum and never paints a
     * work-area-sized frame on the way.
     */
    maxContentWidth?: number;
    maxContentHeight?: number;
    /**
     * Where the reshaped window should sit: centred in the main app window
     * (the default), or left exactly where it is — which is what the re-fit
     * following the user's own drag of the frame asks for.
     */
    anchor?: "center" | "keep";
  }) => Promise<{
    success: boolean;
    isCompact?: boolean;
    /**
     * The content size the window actually took, when one was applied. The
     * request is a request: the compact floor widens a window narrower than the
     * top bar and the work area caps a larger one, so the viewer reads this
     * back rather than assuming it got what it asked for. Absent from the
     * `enabled: false` reply, which applies no size.
     */
    contentWidth?: number;
    contentHeight?: number;
    error?: string;
  }>;
  onImageViewerUpdate: (
    callback: (data: {
      image?: any;
      currentIndex?: number;
      totalImages?: number;
      directoryPath?: string;
      nextImage?: any;
      previousImage?: any;
      imageList?: any[]; // Full image list snapshot for self-contained navigation
    }) => void,
  ) => () => void;
  onImageViewerAction: (
    callback: (action: {
      type: 'delete' | 'rename' | 'toggleFavorite' | 'addTag' | 'removeTag';
      imageId: string;
      newName?: string;
      tag?: string;
      windowId?: number;
    }) => void,
  ) => () => void;
  onImageViewerNavigate: (
    callback: (payload: { direction: 'next' | 'previous'; windowId?: number }) => void,
  ) => () => void;
  onImageViewerClosed: (
    callback: (payload: { windowId?: number }) => void,
  ) => () => void;
  /**
   * The user asked the OS to maximise a compact viewer window — the title-bar
   * button, or a double-click on the drag bar. A window shaped to its image
   * cannot fill the screen, so the main process converts the gesture into the
   * compact equivalent and tells the viewer to re-apply at its maximum.
   */
  onViewerCompactFillScreen: (callback: () => void) => () => void;
  sendImageViewerUpdate: (data: {
    windowId?: number;
    image?: any;
    currentIndex?: number;
    totalImages?: number;
    directoryPath?: string;
    nextImage?: any;
    previousImage?: any;
    imageList?: any[];
  }) => void;

  // Stack Window (a similarity stack popped out into its own window)
  openStackWindow: (
    data: StackWindowPayload,
  ) => Promise<{ success: boolean; windowId?: number; error?: string }>;
  stackWindowReady: () => void;
  stackWindowClose: () => void;
  stackWindowAction: (action: StackWindowAction) => void;
  onStackWindowUpdate: (callback: (data: StackWindowPayload) => void) => () => void;
  /** Main-window side of `stackWindowAction`. */
  onStackWindowAction: (
    callback: (action: StackWindowAction & { windowId?: number }) => void,
  ) => () => void;
  /**
   * Main-window side of the live refresh: hand an open stack window a
   * re-resolved snapshot. The payload is parked in the main process as well,
   * so a window that is still loading (or reloads) gets the latest copy when
   * it signals ready.
   */
  updateStackWindow: (windowId: number, payload: StackWindowPayload) => void;
  /** The open stack windows, for a renderer that missed the open events. */
  getOpenStackWindows: () => Promise<{ windowId: number; groupKey: string }[]>;
  onStackWindowOpened: (
    callback: (data: { windowId: number; groupKey: string }) => void,
  ) => () => void;
  onStackWindowClosed: (callback: (data: { windowId: number }) => void) => () => void;

  // Collection Window (an Album or Lens popped out into its own window)
  openCollectionWindow: (
    data: CollectionWindowPayload,
  ) => Promise<{ success: boolean; windowId?: number; error?: string }>;
  collectionWindowReady: () => void;
  collectionWindowClose: () => void;
  collectionWindowAction: (action: CollectionWindowAction) => void;
  onCollectionWindowUpdate: (
    callback: (data: CollectionWindowPayload) => void,
  ) => () => void;
  /** Main-window side of `collectionWindowAction`. */
  onCollectionWindowAction: (
    callback: (
      action: CollectionWindowAction & { windowId?: number },
    ) => void,
  ) => () => void;
  /** Main-window side of the live refresh for open collection windows. */
  updateCollectionWindow: (windowId: number, payload: CollectionWindowPayload) => void;
  getOpenCollectionWindows: () => Promise<
    { windowId: number; kind: CollectionKind; collectionId: string }[]
  >;
  onCollectionWindowOpened: (
    callback: (data: {
      windowId: number;
      kind: CollectionKind;
      collectionId: string;
    }) => void,
  ) => () => void;
  onCollectionWindowClosed: (
    callback: (data: { windowId: number }) => void,
  ) => () => void;
  /**
   * Child → main: ask the main window for a slim snapshot of the loaded
   * library (used by the "Add photos" picker in a popped-out Album window).
   * Resolves null when the main window cannot answer.
   */
  requestLibrarySnapshot: () => Promise<LibrarySnapshotPayload | null>;
  /** Main-window side: answer one library snapshot request by id. */
  onLibrarySnapshotRequest: (
    callback: (requestId: string) => void,
  ) => () => void;
  respondLibrarySnapshot: (requestId: string, payload: LibrarySnapshotPayload) => void;
  /**
   * Child → main window: run a Lens action that needs the owner's semantic
   * coordinator and full library (Recompute matches, Restore removed photos).
   * The main window answers with success/error.
   */
  runCollectionLensAction: (
    action: CollectionLensAction,
  ) => Promise<CollectionLensActionResult>;
  /** Main-window side: handle one Lens action request and respond by id. */
  onLensActionRequest: (
    callback: (requestId: string, action: CollectionLensAction) => void,
  ) => () => void;
  respondLensAction: (requestId: string, result: CollectionLensActionResult) => void;

  // Compare Window (exactly two same-shaped images overlaid with a hover split)
  openCompareWindow: (
    data: CompareWindowPayload,
  ) => Promise<{ success: boolean; windowId?: number; error?: string }>;
  compareWindowReady: () => void;
  compareWindowClose: () => void;
  /**
   * Ask the main process to resize the compare window's content area. The
   * renderer owns the picture geometry and the chrome constants, so it
   * computes the compact (or zoomed) frame and the host applies it.
   */
  setCompareWindowContentSize: (size: { width: number; height: number }) => void;
  onCompareWindowUpdate: (
    callback: (data: CompareWindowPayload) => void,
  ) => () => void;
}

/** The two compare-window layouts. Persisted as a user preference. */
export type CompareViewMode = 'overlay' | 'side-by-side';

/**
 * One image in a compare window.
 *
 * The window is a separate renderer with an empty image store, so the image
 * travels as an already-resolved `src` URL (`silkstack-media://`) rather than
 * as an `IndexedImage` whose handle cannot cross IPC. `dimensions` is the
 * indexer's `"WxH"` string: it lets the overlay size its common box before
 * either image has loaded, so the two pictures land on exactly the same
 * pixels from the first paint.
 */
export interface CompareWindowImagePayload {
  /** Display name — the drag bar and the corner chips. */
  name: string;
  /** URL the child window can load the full-size image from. */
  src: string;
  /** `"WxH"`, when known. */
  dimensions?: string;
}

/** The pair handed to a compare window. Left is the base image. */
export interface CompareWindowPayload {
  left: CompareWindowImagePayload;
  right: CompareWindowImagePayload;
}

/**
 * What a popped-out stack window is handed at open time.
 *
 * The child renderer is a separate process with an empty image store, so the
 * stack travels as a snapshot — the same contract the image viewer uses. A
 * stack is identified by its `groupKey` everywhere else in the app; here the
 * resolved members travel with it because the child has no library to resolve
 * them against.
 */
export interface StackWindowPayload {
  /** The stack's grouping key — its stable identity across the app. */
  groupKey: string;
  /** Stack title (the base prompt, or a fallback label). */
  basePrompt: string;
  /** Serialized `IndexedImage[]` — file handles stripped, they cannot cross IPC. */
  imageList: any[];
  /**
   * `directoryId -> absolute folder path`, so the child can resolve a file's
   * real location (media URLs, "open in viewer") without the directory list.
   */
  directoryPaths: Record<string, string>;
}

/**
 * An edit made in a popped-out stack window, forwarded to the window that owns
 * the library (the child's image store is empty, so it can never write one).
 *
 * `toggleFavorite` carries the one image whose star was clicked; the bulk
 * variant carries every id the selection bar flipped. `unmerge` carries the
 * images whose group ids the owner must clear — the child has no store to
 * write annotations into. `delete` carries every image the child already moved
 * to the trash — it has the payload's directory paths and can report a failure
 * in the window the user is looking at; the owner's remaining job is to forget
 * them in the store and purge the caches derived from them.
 */
export type StackWindowAction =
  | { type: 'toggleFavorite'; imageId: string }
  | { type: 'toggleFavorites'; imageIds: string[] }
  | { type: 'unmerge'; imageIds: string[] }
  | { type: 'delete'; imageIds: string[] };

/** An Album or a Lens popped out into its own window. */
export type CollectionKind = 'album' | 'lens';

/**
 * What a popped-out Album / Lens window is handed at open time and on every
 * live refresh. Same contract as `StackWindowPayload`: the child renderer has
 * an empty image store, so the collection's resolved images and directory
 * paths travel as a snapshot.
 */
export interface CollectionWindowPayload {
  kind: CollectionKind;
  collectionId: string;
  /** Display name of the Album or Lens (also drives the OS window title). */
  name: string;
  /** Album description (empty string for albums without one; absent on old payloads). */
  description?: string;
  /** Serialized `IndexedImage[]` — handles stripped, thumbnail state reset. */
  imageList: any[];
  /** `directoryId -> absolute folder path` for the child's file operations. */
  directoryPaths: Record<string, string>;
}

/**
 * Slim library snapshot handed to a popped-out Album window's "Add photos"
 * picker. Carries only the fields the picker renders/searches and the paths
 * needed to read thumbnails/media — not the full metadata of every image.
 */
export interface LibrarySnapshotPayload {
  imageList: Array<Record<string, unknown>>;
  /** `directoryId -> absolute folder path`. */
  directoryPaths: Record<string, string>;
}

/**
 * An edit made in a popped-out Album / Lens window, forwarded to the window
 * that owns the library store. The child performs file deletions itself (it
 * holds the paths and must report failures beside the click); the owner's job
 * is to forget the deleted images and purge derived caches.
 */
export type CollectionWindowAction =
  | { type: 'toggleFavorite'; imageId: string }
  | { type: 'toggleFavorites'; imageIds: string[] }
  | { type: 'delete'; imageIds: string[] }
  /**
   * The child wrote shared album storage (rename, delete, add/remove photos).
   * Storage change listeners are per-renderer, so this asks the owner window to
   * refresh its album views and push fresh snapshots to open windows.
   */
  | { type: 'albumsChanged' }
  /** Same cross-renderer refresh request for the shared Lens storage. */
  | { type: 'lensesChanged' };

/** Lens actions that must run in the main window (full library + coordinator). */
export type CollectionLensAction =
  | { type: 'recompute'; lensId: string }
  | { type: 'restore'; lensId: string; imageIds: string[] };

export interface CollectionLensActionResult {
  success: boolean;
  error?: string;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

export interface InvokeAIMetadata {
  // Core generation fields
  positive_prompt?: string;
  negative_prompt?: string;
  generation_mode?: string;
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  cfg_scale?: number;
  cfg_rescale_multiplier?: number;
  scheduler?: string;
  seamless_x?: boolean;
  seamless_y?: boolean;
  model?: string;
  vae?: string;
  rand_device?: string;

  // UI and organization fields
  board_id?: string;
  board_name?: string;
  ref_images?: any[];

  // App metadata
  app_version?: string;

  // Legacy field (might still be present in some versions)
  prompt?: string | { prompt: string }[];

  // Additional fields
  normalizedMetadata?: BaseMetadata;
  [key: string]: any;
}

export interface Automatic1111Metadata {
  parameters: string; // Formatted string containing all generation parameters
  // Additional fields that might be present
  normalizedMetadata?: BaseMetadata;
  [key: string]: any;
}

export interface ComfyUINode {
  id: number;
  type: string;
  title?: string;
  pos: [number, number];
  size?: { 0: number; 1: number };
  flags?: any;
  order?: number;
  mode?: number;
  inputs?: Record<string, any>;
  outputs?: any[];
  properties?: Record<string, any>;
  widgets_values?: any[];
  color?: string;
  bgcolor?: string;
}

export interface ComfyUIWorkflow {
  last_node_id: number;
  last_link_id: number;
  nodes: ComfyUINode[];
  links?: any[];
  groups?: any[];
  config?: any;
  extra?: any;
  version?: number;
}

export interface ComfyUIPrompt {
  [nodeId: string]: {
    inputs: Record<string, any>;
    class_type: string;
    _meta?: {
      title?: string;
    };
  };
}

export interface ComfyUIMetadata {
  workflow?: ComfyUIWorkflow | string;
  parameters?: string; // Can be object or JSON string
  prompt?: ComfyUIPrompt | string; // Can be object or JSON string
  // Additional fields that might be present
  normalizedMetadata?: BaseMetadata;
  [key: string]: any;
}

export interface VideoMetadata {
  videometahub_data?: any;
  description?: string;
  comment?: string;
  title?: string;
  normalizedMetadata?: BaseMetadata;
  [key: string]: any;
}

export interface SwarmUIMetadata {
  sui_image_params?: {
    prompt?: string;
    negativeprompt?: string;
    model?: string;
    images?: number;
    seed?: number;
    steps?: number;
    cfgscale?: number;
    aspectratio?: string;
    width?: number;
    height?: number;
    sidelength?: number;
    sampler?: string;
    scheduler?: string;
    automaticvae?: boolean;
    loras?: string[];
    loraweights?: string[];
    swarm_version?: string;
    date?: string;
    generation_time?: string;
    [key: string]: any;
  };
  sui_extra_data?: any;
  // Additional fields that might be present
  normalizedMetadata?: BaseMetadata;
  [key: string]: any;
}

export interface EasyDiffusionMetadata {
  parameters: string; // Easy Diffusion uses same format as A1111: "Prompt: ...\nNegative prompt: ...\nSteps: ..."
  // Additional fields that might be present
  [key: string]: any;
}

export interface EasyDiffusionJson {
  prompt?: string;
  negative_prompt?: string;
  steps?: number;
  cfg_scale?: number;
  sampler?: string;
  seed?: number;
  model?: string;
  width?: number;
  height?: number;
  // Additional fields that might be present in Easy Diffusion JSON
  [key: string]: any;
}

export interface MidjourneyMetadata {
  parameters: string; // Midjourney uses format like: "prompt --v 5 --ar 16:9" or "Prompt: prompt text --v 5"
  // Additional fields that might be present
  [key: string]: any;
}

export interface NijiMetadata {
  parameters: string; // Niji Journey uses format like: "prompt --niji --v 5 --ar 16:9" or "Prompt: prompt text --niji 5"
  niji_version?: number; // Niji version (5, 6, etc.)
  // Additional fields that might be present
  [key: string]: any;
}

export interface ForgeMetadata {
  parameters: string; // Forge uses same format as A1111: "Prompt: ...\nNegative prompt: ...\nSteps: ..."
  // Additional fields that might be present
  [key: string]: any;
}

export interface DalleMetadata {
  // C2PA/EXIF embedded metadata for DALL-E 3 images
  c2pa_manifest?: any; // C2PA manifest data
  exif_data?: any; // EXIF metadata
  prompt?: string; // Original user prompt
  revised_prompt?: string; // DALL-E's revised/enhanced prompt
  model_version?: string; // DALL-E model version (e.g., "dall-e-3")
  generation_date?: string; // ISO date string of generation
  ai_tags?: string[]; // AI-generated content tags
  // Additional fields that might be present
  [key: string]: any;
}

export interface DreamStudioMetadata {
  parameters: string; // DreamStudio uses A1111-like format: "Prompt: ...\nNegative prompt: ...\nSteps: ..."
  // Additional fields that might be present
  [key: string]: any;
}

export interface FireflyMetadata {
  // C2PA/EXIF embedded metadata for Adobe Firefly images
  c2pa_manifest?: any; // C2PA manifest data with actions and content credentials
  exif_data?: any; // EXIF metadata
  prompt?: string; // Original user prompt
  edit_history?: any[]; // Array of edit actions from C2PA
  firefly_version?: string; // Adobe Firefly model version
  generation_params?: any; // Generation parameters (style, size, etc.)
  ai_generated?: boolean; // AI generated content flag
  content_credentials?: any; // Content Credentials data
  // Additional fields that might be present
  [key: string]: any;
}

export interface DrawThingsMetadata {
  parameters: string; // Draw Things uses SD-like format: "Prompt: ...\nNegative prompt: ...\nSteps: ..."
  userComment?: string; // JSON metadata from EXIF UserComment field
  // Additional fields that might be present
  normalizedMetadata?: BaseMetadata;
  [key: string]: any;
}

export interface FooocusMetadata {
  parameters: string; // Fooocus uses SD-like format with Flux backend support
  // Additional fields that might be present
  [key: string]: any;
}

export interface SDNextMetadata {
  parameters: string; // SD.Next uses A1111-like format with additional SD.Next specific fields
  // Additional fields that might be present
  [key: string]: any;
}

// Union type for all supported metadata formats
export type ImageMetadata =
  | InvokeAIMetadata
  | Automatic1111Metadata
  | ComfyUIMetadata
  | SwarmUIMetadata
  | EasyDiffusionMetadata
  | EasyDiffusionJson
  | MidjourneyMetadata
  | NijiMetadata
  | ForgeMetadata
  | DalleMetadata
  | DreamStudioMetadata
  | FireflyMetadata
  | DrawThingsMetadata
  | FooocusMetadata
  | SDNextMetadata
  | VideoMetadata;

// LoRA interface for detailed LoRA information
export interface LoRAInfo {
  name: string;
  model_name?: string; // Alternative name field used in some parsers
  weight?: number;
  model_weight?: number; // Alternative weight field used in some parsers
  clip_weight?: number; // CLIP weight used in some parsers
}

// Base normalized metadata interface for unified access
export interface VideoInfo {
  frame_rate?: number | null;
  frame_count?: number | null;
  duration_seconds?: number | null;
  width?: number | null;
  height?: number | null;
  rotation?: number | null;
  format?: string | null;
  codec?: string | null;
}

export interface MotionModelInfo {
  name?: string | null;
  hash?: string | null;
}

export interface BaseMetadata {
  prompt: string;
  negativePrompt?: string;
  model: string;
  models?: string[];
  width: number;
  height: number;
  seed?: number;
  steps: number;
  cfg_scale?: number;
  scheduler: string;
  sampler?: string;
  clip_skip?: number;
  loras?: (string | LoRAInfo)[]; // Support both string and detailed LoRA info
  generator?: string; // Name of the AI generator/parser used
  version?: string;
  module?: string;
  media_type?: "image" | "video";
  video?: VideoInfo | null;
  motion_model?: MotionModelInfo | null;
  tags?: string[]; // User-defined tags from image metadata
  notes?: string; // User notes from image metadata
  // Performance/benchmark metrics
  analytics?: {
    vram_peak_mb?: number | null;
    gpu_device?: string | null;
    generation_time_ms?: number | null;
    steps_per_second?: number | null;
    comfyui_version?: string | null;
    torch_version?: string | null;
    python_version?: string | null;
    // Legacy
    generation_time?: number | null;
  };
  // Additional normalized fields
  [key: string]: any;
}

// Type guard functions
export function isInvokeAIMetadata(
  metadata: ImageMetadata,
): metadata is InvokeAIMetadata {
  // More permissive detection - check for common InvokeAI fields
  const hasInvokeAIFields =
    "positive_prompt" in metadata ||
    "negative_prompt" in metadata ||
    "generation_mode" in metadata ||
    "app_version" in metadata ||
    "model_name" in metadata ||
    "cfg_scale" in metadata ||
    "scheduler" in metadata;

  // Also check for legacy prompt field with generation parameters
  const hasLegacyFields =
    "prompt" in metadata &&
    ("model" in metadata ||
      "width" in metadata ||
      "height" in metadata ||
      "steps" in metadata);

  // Check if it has InvokeAI-specific structure (not ComfyUI or A1111)
  const notComfyUI =
    !("workflow" in metadata) &&
    !("prompt" in metadata && typeof metadata.prompt === "object");
  const notA1111 = !(
    "parameters" in metadata && typeof metadata.parameters === "string"
  );

  return (hasInvokeAIFields || hasLegacyFields) && notComfyUI && notA1111;
}

export function isSwarmUIMetadata(
  metadata: ImageMetadata,
): metadata is SwarmUIMetadata {
  // Check for direct SwarmUI metadata at root level
  if (
    "sui_image_params" in metadata &&
    typeof metadata.sui_image_params === "object"
  ) {
    return true;
  }

  // Check for SwarmUI metadata wrapped in parameters string (some SwarmUI images are saved this way)
  if ("parameters" in metadata && typeof metadata.parameters === "string") {
    try {
      const parsedParams = JSON.parse(metadata.parameters);
      return (
        "sui_image_params" in parsedParams &&
        typeof parsedParams.sui_image_params === "object"
      );
    } catch {
      // Not valid JSON, not SwarmUI
      return false;
    }
  }

  return false;
}

export function isEasyDiffusionMetadata(
  metadata: ImageMetadata,
): metadata is EasyDiffusionMetadata {
  return (
    "parameters" in metadata &&
    typeof metadata.parameters === "string" &&
    metadata.parameters.includes("Prompt:") &&
    !("sui_image_params" in metadata) &&
    !metadata.parameters.includes("Model hash:")
  ); // Distinguish from A1111
}

export function isEasyDiffusionJson(
  metadata: ImageMetadata,
): metadata is EasyDiffusionJson {
  return (
    "prompt" in metadata &&
    typeof metadata.prompt === "string" &&
    !("parameters" in metadata)
  );
}

export function isMidjourneyMetadata(
  metadata: ImageMetadata,
): metadata is MidjourneyMetadata {
  return (
    "parameters" in metadata &&
    typeof metadata.parameters === "string" &&
    (metadata.parameters.includes("Midjourney") ||
      metadata.parameters.includes("--v") ||
      metadata.parameters.includes("--ar") ||
      metadata.parameters.includes("--q") ||
      metadata.parameters.includes("--s"))
  );
}

export function isNijiMetadata(
  metadata: ImageMetadata,
): metadata is NijiMetadata {
  return (
    "parameters" in metadata &&
    typeof metadata.parameters === "string" &&
    metadata.parameters.includes("--niji")
  );
}

export function isForgeMetadata(
  metadata: ImageMetadata,
): metadata is ForgeMetadata {
  return (
    "parameters" in metadata &&
    typeof metadata.parameters === "string" &&
    (metadata.parameters.includes("Forge") ||
      metadata.parameters.includes("Gradio") ||
      (metadata.parameters.includes("Steps:") &&
        metadata.parameters.includes("Sampler:") &&
        metadata.parameters.includes("Model hash:")))
  ); // Similar to A1111 but with Forge/Gradio indicators
}

export function isDalleMetadata(
  metadata: ImageMetadata,
): metadata is DalleMetadata {
  // Check for C2PA manifest (primary indicator)
  if ("c2pa_manifest" in metadata) {
    return true;
  }

  // Check for OpenAI/DALL-E specific EXIF data
  if ("exif_data" in metadata && typeof metadata.exif_data === "object") {
    const exif = metadata.exif_data as any;
    // Look for OpenAI/DALL-E indicators in EXIF
    if (
      exif["openai:dalle"] ||
      exif["Software"]?.includes("DALL-E") ||
      exif["Software"]?.includes("OpenAI")
    ) {
      return true;
    }
  }

  // Check for DALL-E specific fields
  if (
    "prompt" in metadata &&
    "model_version" in metadata &&
    (metadata.model_version?.includes("dall-e") ||
      metadata.model_version?.includes("DALL-E"))
  ) {
    return true;
  }

  return false;
}

export function isFireflyMetadata(
  metadata: ImageMetadata,
): metadata is FireflyMetadata {
  // Check for C2PA manifest with Firefly indicators
  if ("c2pa_manifest" in metadata) {
    const manifest = metadata.c2pa_manifest as any;
    // Check for Adobe Firefly specific indicators
    if (
      manifest?.["adobe:firefly"] ||
      (typeof manifest === "string" && manifest.includes("adobe:firefly"))
    ) {
      return true;
    }
    // Check c2pa.actions for Firefly signatures
    if (manifest?.["c2pa.actions"]) {
      const actions = JSON.stringify(manifest["c2pa.actions"]);
      if (
        actions.includes("firefly") ||
        actions.includes("adobe.com/firefly")
      ) {
        return true;
      }
    }
  }

  // Check for Adobe Firefly specific EXIF data
  if ("exif_data" in metadata && typeof metadata.exif_data === "object") {
    const exif = metadata.exif_data as any;
    if (
      exif["adobe:firefly"] ||
      exif["Software"]?.includes("Firefly") ||
      exif["Software"]?.includes("Adobe Firefly")
    ) {
      return true;
    }
  }

  // Check for Firefly specific fields
  if ("firefly_version" in metadata || "ai_generated" in metadata) {
    return true;
  }

  return false;
}

export function isDrawThingsMetadata(
  metadata: ImageMetadata,
): metadata is DrawThingsMetadata {
  return (
    "parameters" in metadata &&
    typeof metadata.parameters === "string" &&
    (metadata.parameters.includes("Draw Things") ||
      metadata.parameters.includes("iPhone") ||
      metadata.parameters.includes("iPad") ||
      (metadata.parameters.includes("Prompt:") &&
        metadata.parameters.includes("Steps:") &&
        metadata.parameters.includes("Seed:") &&
        !metadata.parameters.includes("Model hash:") && // Exclude A1111
        !metadata.parameters.includes("Forge") && // Exclude Forge
        !metadata.parameters.includes("Gradio") && // Exclude Forge
        !metadata.parameters.includes("DreamStudio") && // Exclude DreamStudio
        !metadata.parameters.includes("Stability AI") && // Exclude DreamStudio
        !metadata.parameters.includes("--niji") && // Exclude Niji Journey
        !metadata.parameters.includes("Midjourney")))
  ); // Exclude Midjourney
}

export function isDreamStudioMetadata(
  metadata: ImageMetadata,
): metadata is DreamStudioMetadata {
  return (
    "parameters" in metadata &&
    typeof metadata.parameters === "string" &&
    (metadata.parameters.includes("DreamStudio") ||
      metadata.parameters.includes("Stability AI") ||
      (metadata.parameters.includes("Prompt:") &&
        metadata.parameters.includes("Steps:") &&
        !metadata.parameters.includes("Model hash:") && // Exclude A1111
        !metadata.parameters.includes("Forge") && // Exclude Forge
        !metadata.parameters.includes("Gradio")))
  ); // Exclude Forge
}

export function isAutomatic1111Metadata(
  metadata: ImageMetadata,
): metadata is Automatic1111Metadata {
  if (!("parameters" in metadata) || typeof metadata.parameters !== "string") {
    return false;
  }

  // Exclude SwarmUI metadata (even when wrapped in parameters string)
  if (metadata.parameters.includes("sui_image_params")) {
    return false;
  }

  return true;
}

export function isComfyUIMetadata(
  metadata: ImageMetadata,
): metadata is ComfyUIMetadata {
  // The presence of a 'workflow' property is the most reliable and unique indicator for ComfyUI.
  // This check is intentionally lenient, trusting the dedicated parser to handle the details.
  // An overly strict type guard was the cause of previous parsing failures.
  if (
    "workflow" in metadata &&
    (typeof metadata.workflow === "object" ||
      typeof metadata.workflow === "string")
  ) {
    return true;
  }

  // As a fallback, check for the API-style 'prompt' object. This format, where keys are
  // node IDs, is also unique to ComfyUI and distinct from other formats.
  if (
    "prompt" in metadata &&
    typeof metadata.prompt === "object" &&
    metadata.prompt !== null &&
    !Array.isArray(metadata.prompt)
  ) {
    // A minimal structural check to ensure it's not just a random object.
    // It should contain values that look like ComfyUI nodes.
    return Object.values(metadata.prompt).some(
      (node: any) =>
        node &&
        typeof node === "object" &&
        "class_type" in node &&
        "inputs" in node,
    );
  }

  return false;
}

export type ThumbnailStatus = "pending" | "loading" | "ready" | "error";

/**
 * A checkpoint as it appears in an image's metadata, reduced to what is needed
 * to identify it. Built by `buildCheckpointRef` in electron/checkpointLookup.mjs.
 *
 * `name` is normalized for comparison; `query` keeps the human spelling so
 * Civitai's full-text search receives something it recognises. Either field may
 * be null — some formats record only a hash, others only a filename.
 */
export interface CheckpointRef {
  hash: string | null;
  name: string | null;
  query: string | null;
  key: string | null;
  isLora: boolean;
}

/**
 * One row of the offline base-model table (`<cacheRoot>/checkpoint-base-models.json`).
 *
 * A row with `baseModel: null` is a *cached miss*: the checkpoint was looked up
 * and not found. Those expire (`expiresAt`) so coverage improves as Civitai
 * grows, whereas hits are kept forever.
 *
 * `fileNames` / `checkpointName` are the aliases the entry was learned under —
 * they let a later, hash-less ComfyUI image of the same file resolve offline.
 *
 * `source: "manual"` marks a row the *user* wrote in Settings → Base Models.
 * Those never expire and are never overwritten by a lookup: a network answer is
 * not better than the one the user gave for their own checkpoint.
 */
export interface BaseModelEntry {
  baseModel: string | null;
  source: "civitai-hash" | "civitai-name" | "huggingface" | "miss" | "manual";
  confidence?: number;
  checkpointName?: string;
  fileNames?: string[];
  civitaiModelId?: number;
  civitaiVersionId?: number;
  huggingfaceRepo?: string;
  fetchedAt: number;
  expiresAt?: number;
}

export interface IndexedImage {
  id: string; // Unique ID, e.g., file path
  name: string;
  handle: FileSystemFileHandle;
  thumbnailHandle?: FileSystemFileHandle; // Handle to .webp thumbnail
  thumbnailUrl?: string; // Blob URL for thumbnail
  thumbnailStatus?: ThumbnailStatus;
  thumbnailError?: string | null;
  metadata: ImageMetadata;
  metadataString: string; // For faster searching
  lastModified: number; // File's last modified date
  models: string[]; // Extracted models from metadata
  loras: (string | LoRAInfo)[]; // Extracted LoRAs from metadata
  scheduler: string; // Extracted scheduler from metadata
  board?: string; // Extracted board name from metadata
  prompt?: string; // Extracted prompt from metadata
  negativePrompt?: string; // Extracted negative prompt from metadata
  cfgScale?: number; // Extracted CFG scale from metadata
  steps?: number; // Extracted steps from metadata
  seed?: number; // Extracted seed from metadata
  dimensions?: string; // Extracted dimensions (width x height) from metadata
  directoryName?: string; // Name of the selected directory for context
  directoryId?: string; // Unique ID for the parent directory
  enrichmentState?: "catalog" | "enriched";
  fileSize?: number;
  fileType?: string;

  // User Annotations (loaded from ImageAnnotations table)
  isFavorite?: boolean; // Quick access to favorite status
  tags?: string[]; // All tags merged (manual + auto + metadata) for unified display
  autoTags?: string[]; // Auto-generated tags from LLM analysis
  isAutoTagged?: boolean; // Whether the image has been processed by the auto-tagging engine
  synonymTags?: string[]; // Hidden search-only vocabulary — synonyms + main-subject categories (written fresh by the auto-tag pass; synonyms since v3, categories appended since v4 — the v2 flat merge wrote them empty; kept for persisted records; dual-read with `synonyms` by the indexer)
  searchTagVersion?: number; // Version this image was enriched with; PRESENCE closes the auto-tag gate (value not compared)
  metadataTags?: string[]; // Tags imported from image file metadata
  stackGroupId?: string; // Prompt hash — groups images with identical prompts into stacks
  isStackAnalyzed?: boolean; // Whether the image has been checked for stack membership

  // Similarity-based stacking (computed post-indexing, persisted in IndexedDB)
  similarityGroupId?: string; // Similarity group ID — groups images with similar prompts
  isSimilarityAnalyzed?: boolean; // Whether similarity grouping has been computed for this image
}

/**
 * User annotations for an image (favorites, tags, notes)
 * Stored separately from image metadata in IndexedDB
 */
export interface ImageAnnotations {
  imageId: string; // Links to IndexedImage.id (unique)
  isFavorite: boolean; // Star/Favorite flag
  tags: string[]; // Manually-added tags (lowercase normalized)
  autoTags: string[]; // Auto-generated tags from LLM analysis
  isAutoTagged?: boolean; // Whether the image has been processed by the auto-tagging engine
  synonymTags?: string[]; // Hidden search-only vocabulary — synonyms + main-subject categories (written fresh by the auto-tag pass; synonyms since v3, categories appended since v4 — the v2 flat merge wrote them empty; kept for persisted records; dual-read with `synonyms` by the indexer)
  searchTagVersion?: number; // Version this image was enriched with; PRESENCE closes the auto-tag gate (value not compared)
  isSemanticIndexed?: boolean; // Whether this image's current index text has been embedded into the semantic vector store; drives semantic-index idempotency (see needsSemanticIndexing)
  metadataTags: string[]; // Tags imported from image file metadata
  stackGroupId?: string; // Prompt hash — groups images with identical prompts into stacks
  isStackAnalyzed?: boolean; // Whether the image has been checked for stack membership
  similarityGroupId?: string; // Similarity group ID — groups images with similar prompts (computed post-indexing)
  isSimilarityAnalyzed?: boolean; // Whether similarity grouping has been computed for this image
  addedAt: number; // Timestamp when first annotated
  updatedAt: number; // Timestamp of last update
}

/**
 * One image relocated by an app-initiated move or rename. Identity in this
 * codebase is the path-derived imageId (`{directoryId}::{relativePath}`), so a
 * relocation is described as an old-id → new-id pair plus the paths/names each
 * derived store needs to be re-keyed (annotations + vectors in IndexedDB,
 * metadata cache + thumbnails owned by the main process).
 *
 * Built by `buildRelocationMoves` (src/services/imageRelocation.ts) from the
 * `move-files` IPC result; consumed by the store action `relocateImages` and
 * the `relocate-derived-files` IPC.
 */
export interface ImageRelocationMove {
  oldImageId: string;
  newImageId: string;
  /** Root-relative path (forward slashes) under the source root — cache `name`. */
  oldName: string;
  /** Root-relative path (forward slashes) under the target root. */
  newName: string;
  oldAbsolutePath: string;
  newAbsolutePath: string;
  /** Thumbnail cache key component (`{imageId}-{lastModified}`) for the old entry. */
  oldLastModified: number;
  /**
   * New lastModified, filled in by the main process from the moved file's
   * stat (an EXDEV copy+delete resets birthtime). Renderer-side builders set
   * it to `oldLastModified` as the pre-IPC placeholder.
   */
  newLastModified: number;
  /** Directory id (== root path) the file now belongs to. */
  targetRootId: string;
  targetRootName?: string;
  /** Metadata-cache ids (`{directoryPath}-{recursive|flat}`), when known. */
  sourceCacheId?: string;
  targetCacheId?: string;
}

/**
 * One cache-level rewrite performed by the `relocate-derived-files` IPC for a
 * folder rename (electron/cacheRelocation.mjs → relocateFolderCache).
 */
export interface FolderCacheRelocation {
  sourceCacheId: string;
  targetCacheId: string;
  targetDirectoryPath: string;
  targetDirectoryName: string;
  /** Record-id prefix before/after the rename (root renamed → different). */
  oldIdPrefix: string;
  newIdPrefix: string;
  /** Root-relative folder path in record `name`; '' = whole cache moves. */
  oldNamePrefix: string;
  newNamePrefix: string;
}

/** Per-file outcome of the `relocate-derived-files` IPC. */
export interface RelocateDerivedFilesResult {
  oldImageId: string;
  newImageId: string;
  /** Authoritative lastModified from the moved file's stat (undefined → stat failed). */
  newLastModified?: number;
  thumbnailMoved: boolean;
  cacheMoved: boolean;
  error?: string;
}

/**
 * Tag with usage statistics
 */
export interface TagInfo {
  name: string; // Tag name (lowercase)
  count: number; // Number of images with this tag
}

export interface Directory {
  id: string; // A unique identifier for the directory (e.g., a UUID or a hash of the path)
  name: string;
  path: string;
  handle: FileSystemDirectoryHandle;
  visible?: boolean; // Whether images from this directory should be shown (default: true)
  isConnected?: boolean; // Whether the directory is currently accessible (e.g. removable storage connected)
  autoWatch?: boolean; // Whether to automatically watch this directory for new images (default: false)
  reprocessPending?: boolean; // Reprocess marked this dir offline — run the canonical round when it reconnects; persisted in localStorage
  emoji?: string; // Optional emoji for the folder icon
}

export interface FilterOptions {
  models: string[];
  loras: string[];
  schedulers: string[];
  selectedModel: string;
  selectedLora: string;
  selectedScheduler: string;
}

export interface Keymap {
  version: string;
  [scope: string]:
    | {
        [action: string]: string;
      }
    | string;
}

// File System Access API - extended Window interface
declare global {
  interface Window {
    showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
  }
}

// Image Comparison Types
export interface ComparisonState {
  images: [IndexedImage | null, IndexedImage | null];
  isModalOpen: boolean;
}

export interface ZoomState {
  zoom: number;
  x: number;
  y: number;
}

export type ComparisonViewMode = "side-by-side" | "slider" | "hover";

export interface ComparisonPaneProps {
  image: IndexedImage;
  directoryPath: string;
  position: "left" | "right";
  syncEnabled: boolean;
  externalZoom?: ZoomState;
  onZoomChange?: (zoom: number, x: number, y: number) => void;
}

export interface ComparisonModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export interface ComparisonMetadataPanelProps {
  image: IndexedImage;
  isExpanded: boolean;
  onToggleExpanded: () => void;
  viewMode?: "standard" | "diff";
  otherImageMetadata?: BaseMetadata | null;
}

// ===== Auto-Tagging Types =====

/**
 * Auto-generated tag from LLM analysis
 */
export interface AutoTag {
  tag: string; // Tag name (e.g., "cyberpunk")
  tfidfScore?: number; // Kept for backwards compatibility
  frequency?: number; // Kept for backwards compatibility
  sourceType: "prompt" | "metadata"; // Origin of tag
}

/**
 * Smart collection - virtual folder based on filters
 */
export interface SmartCollection {
  id: string; // Unique collection ID
  name: string; // Display name
  type: "model" | "style" | "subject" | "custom"; // Collection category
  query: SmartCollectionQuery; // Filter criteria
  imageCount: number; // Cached count
  thumbnailId?: string; // Cover image ID
  createdAt: number;
  updatedAt: number;
}

/**
 * Query criteria for smart collections
 */
export interface SmartCollectionQuery {
  models?: string[];
  userTags?: string[];
  dateRange?: { from: number; to: number };
}

/** Supported dimensions for grouping images within a stack. */
export type StackGroupByDimension = 'model' | 'prompt' | 'loras';

/**
 * One slice of a dimension value, used to mark up the parts of a prompt that
 * vary between the sub-groups of a stack.
 *
 * `text` is a verbatim slice of the source value — whitespace included — so the
 * segments of a value always concatenate back to it exactly. That invariant is
 * what lets the view render segments in place of the raw value without
 * re-interleaving text.
 */
export interface PromptVariationSegment {
  /** Verbatim slice of the source value. */
  text: string;
  /** True when this slice is NOT shared by every prompt in the stack. */
  isVariation: boolean;
}

/** A dimension heading/value pair shown in a sub-group header. */
export interface StackSubGroupDimension {
  label: string;
  value: string;
  /**
   * Word-level markup of `value`, present only when variation highlighting is
   * enabled AND this dimension has comparable text. Absent means "render
   * `value` as plain text" — the view treats the two cases identically when
   * the array is missing or empty.
   */
  segments?: PromptVariationSegment[];
}

/**
 * Sub-group within a stack — images sharing the same grouping key.
 * A similarity-based stack may contain multiple sub-groups, each with
 * its own label displayed above its images in the drill-down view.
 *
 * The grouping key is a compound of one or more dimensions (model, prompt,
 * loras) selected by the user via checkboxes in the expanded view toolbar.
 */
export interface StackSubGroup {
  promptHash: string;       // Hash of the grouping key (for React keys / display)
  prompt: string;           // The prompt text (primary dimension, kept for backward compat)
  label: string;            // Human-readable label shown above the image group (e.g. "SDXL · a cat")
  groupKey: string;         // Raw compound grouping key (dimension values joined by |||)
  dimensions?: StackSubGroupDimension[];  // Dimension heading/value pairs for separate display
  imageIds: string[];       // Image IDs in this sub-group
  coverImageId: string;     // First image chronologically (used as thumbnail)
  size: number;             // Number of images in this sub-group
}

/**
 * Stack of images grouped by similar prompt.
 * When similarity merging is active, subGroups contains one entry per
 * distinct exact prompt within the similarity group. Each sub-group's
 * prompt is displayed above its images in the drill-down view.
 */
export interface ImageStack {
  /**
   * Stable stack id — `"stack-" + groupKey` (see resolveStackGroupKey).
   * Deliberately NOT derived from the cover image: the cover changes the
   * moment a newer image joins the group, and an id that changes with
   * membership tears down anything keyed by it (the Stacks-tab drill-down
   * closes itself when its stack "disappears").
   */
  id: string;
  /** The grouping key every member shares — stable across membership changes. */
  groupKey: string;
  coverImage: IndexedImage; // The representative image (first in group)
  images: IndexedImage[]; // All images in this stack
  count: number; // Total number of images in stack
  subGroups?: StackSubGroup[]; // Sub-groups by exact prompt within this similarity stack
  basePrompt?: string; // Representative prompt for the similarity group (for the back bar)
}

/**
 * Context for drilling into a library stack.
 *
 * Carries the stack's GROUP KEY — never a snapshot of member IDs. Membership
 * is resolved live from the current images on every filter pass (see
 * `collectGroupMembers`), so images that join the group while the drill-down
 * is open — a watcher-added generation, a vector merge, a redo of an unmerge
 * — appear without any reconciliation code. Filtering stays ID-based under
 * the hood, so the search bar is untouched.
 */
export interface LibraryStackContext {
  groupKey: string;
  basePrompt: string;
}

/**
 * Sort orders that are only meaningful while a particular view or overlay is
 * on screen, and that are therefore NEVER persisted to settings:
 *
 * - 'relevance' exists only while a semantic search's hits are on screen.
 * - 'stack-desc' / 'stack-asc' exist only in the Stacks view, where the sort
 *   dropdown lists them; they order stacks by ImageStack.count.
 *
 * Both are restored to the durable sort when their view/overlay goes away —
 * see setActiveView and clearSemanticSearch in useImageStore.
 */
export type EphemeralSortOrder = 'relevance' | 'stack-desc' | 'stack-asc';

/** Every sort order the image store can hold at runtime. */
export type SortOrder =
  | 'asc'
  | 'desc'
  | 'date-asc'
  | 'date-desc'
  | 'random'
  | EphemeralSortOrder;

/**
 * The top-bar views. `lenses` is the automatic concept collections tab; it is
 * deliberately NOT an Album — separate storage, no manual membership.
 */
export type LibraryView = 'library' | 'smart' | 'albums' | 'lenses' | 'model';

/**
 * The subset that survives a restart. This is the type of
 * useSettingsStore.setSortOrder, so an ephemeral value cannot be persisted
 * through typed code.
 */
export type DurableSortOrder = Exclude<SortOrder, EphemeralSortOrder>;
