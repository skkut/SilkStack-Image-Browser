const { contextBridge, ipcRenderer } = require('electron');

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('electronAPI', {
  // --- Listeners for main-to-renderer events ---
  onLoadDirectoryFromCLI: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('load-directory-from-cli', handler);
    // Return a cleanup function to remove the listener
    return () => {
      ipcRenderer.removeListener('load-directory-from-cli', handler);
    };
  },

  onThemeUpdated: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('theme-updated', handler);
    return () => {
      ipcRenderer.removeListener('theme-updated', handler);
    };
  },

  // Another window persisted a settings change. Carries no settings with it:
  // the store re-reads the file (see useSettingsStore), so the file stays the
  // one source of truth.
  onSettingsChanged: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('settings-changed', handler);
    return () => {
      ipcRenderer.removeListener('settings-changed', handler);
    };
  },

  onIndexingProgress: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('indexing-progress', handler);
    return () => {
      ipcRenderer.removeListener('indexing-progress', handler);
    };
  },

  onIndexingBatchResult: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('indexing-batch-result', handler);
    return () => {
      ipcRenderer.removeListener('indexing-batch-result', handler);
    };
  },

  onIndexingError: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('indexing-error', handler);
    return () => {
      ipcRenderer.removeListener('indexing-error', handler);
    };
  },

  onIndexingComplete: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('indexing-complete', handler);
    return () => {
      ipcRenderer.removeListener('indexing-complete', handler);
    };
  },



  // Menu event listeners
  onMenuAddFolder: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('menu-add-folder', handler);
    return () => {
      ipcRenderer.removeListener('menu-add-folder', handler);
    };
  },

  onMenuOpenSettings: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('menu-open-settings', handler);
    return () => {
      ipcRenderer.removeListener('menu-open-settings', handler);
    };
  },

  onMenuOpenAbout: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('menu-open-about', handler);
    return () => {
      ipcRenderer.removeListener('menu-open-about', handler);
    };
  },

  onMenuOpenLicense: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('menu-open-license', handler);
    return () => {
      ipcRenderer.removeListener('menu-open-license', handler);
    };
  },

  onMenuToggleView: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('menu-toggle-view', handler);
    return () => {
      ipcRenderer.removeListener('menu-toggle-view', handler);
    };
  },

  // Renderer → main: show/hide the native Help → "Try Premium" item. The
  // renderer owns the decision; main never interprets license state itself.
  setTryPremiumMenuVisible: (visible) =>
    ipcRenderer.send('set-try-premium-menu-visible', visible),

  onFullscreenChanged: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('fullscreen-changed', handler);
    return () => {
      ipcRenderer.removeListener('fullscreen-changed', handler);
    };
  },

  onFullscreenStateCheck: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('fullscreen-state-check', handler);
    return () => {
      ipcRenderer.removeListener('fullscreen-state-check', handler);
    };
  },

  // --- Invokable renderer-to-main functions ---
  getTheme: () => ipcRenderer.invoke('get-theme'),
  getSystemDateFormat: () => ipcRenderer.invoke('get-system-date-format'),
  trashFile: (filePath) => ipcRenderer.invoke('trash-file', filePath),
  restoreTrashedFiles: (requests) => ipcRenderer.invoke('restore-trashed-files', requests),
  requestUndo: () => ipcRenderer.send('request-undo'),
  onUndoRequested: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('undo-requested', handler);
    return () => {
      ipcRenderer.removeListener('undo-requested', handler);
    };
  },
  renameFile: (oldPath, newPath) => ipcRenderer.invoke('rename-file', oldPath, newPath),
  renameFolder: (oldPath, newName) => ipcRenderer.invoke('rename-folder', oldPath, newName),
  setCurrentDirectory: (dirPath) => ipcRenderer.invoke('set-current-directory', dirPath),
  updateAllowedPaths: (paths) => ipcRenderer.invoke('update-allowed-paths', paths),
  showDirectoryDialog: () => ipcRenderer.invoke('show-directory-dialog'),
  exportLoraDataset: (payload) => ipcRenderer.invoke('export-lora-dataset', payload),
  showSaveDialog: (options) => ipcRenderer.invoke('show-save-dialog', options),
  showItemInFolder: (filePath) => ipcRenderer.invoke('show-item-in-folder', filePath),
  openDirectory: (dirPath) => ipcRenderer.invoke('open-directory', dirPath),
  openFile: (filePath) => ipcRenderer.invoke('open-file', filePath),
  openCacheLocation: (cachePath) => ipcRenderer.invoke('open-cache-location', cachePath),
  listSubfolders: (folderPath) => ipcRenderer.invoke('list-subfolders', folderPath),
  listDirectoryFiles: (args) => ipcRenderer.invoke('list-directory-files', args),
  startDirectoryScan: (args) => ipcRenderer.invoke('directory-scan-start', args),
  nextDirectoryScanBatch: (scanId) => ipcRenderer.invoke('directory-scan-next', { scanId }),
  cancelDirectoryScan: (scanId) => ipcRenderer.invoke('directory-scan-cancel', { scanId }),
  readFile: (filePath) => ipcRenderer.invoke('read-file', filePath),
  readFilesBatch: (filePaths) => ipcRenderer.invoke('read-files-batch', filePaths),
  readVideoMoovBatch: (args) => ipcRenderer.invoke('read-video-moov-batch', args),
  readFilesHeadBatch: (args) => ipcRenderer.invoke('read-files-head-batch', args),
  readFilesTailBatch: (args) => ipcRenderer.invoke('read-files-tail-batch', args),
  readVideoMetadata: (args) => ipcRenderer.invoke('read-video-metadata', args),
  getFileStats: (filePath) => ipcRenderer.invoke('get-file-stats', filePath),
  writeFile: (filePath, data) => ipcRenderer.invoke('write-file', filePath, data),

  moveFiles: (args) => ipcRenderer.invoke('move-files', args),
  relocateDerivedFiles: (args) => ipcRenderer.invoke('relocate-derived-files', args),
  deleteFile: (filePath) => ipcRenderer.invoke('delete-file', filePath),
  ensureDirectory: (dirPath) => ipcRenderer.invoke('ensure-directory', dirPath),
  checkDirectoryConnection: (dirPath) => ipcRenderer.invoke('checkDirectoryConnection', dirPath),
  getUserDataPath: () => ipcRenderer.invoke('get-user-data-path'),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),
  getDefaultCachePath: () => ipcRenderer.invoke('get-default-cache-path'),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  joinPaths: (...paths) => ipcRenderer.invoke('join-paths', ...paths),
  joinPathsBatch: (args) => ipcRenderer.invoke('join-paths-batch', args),
  toggleFullscreen: () => ipcRenderer.invoke('toggle-fullscreen'),
  startFileDrag: (args) => ipcRenderer.send('start-file-drag', args),

  // --- Caching ---
  getCachedData: (cacheId) => ipcRenderer.invoke('get-cached-data', cacheId),
  getCacheSummary: (cacheId) => ipcRenderer.invoke('get-cache-summary', cacheId),
  cacheData: (args) => ipcRenderer.invoke('cache-data', args),
  prepareCacheWrite: (args) => ipcRenderer.invoke('prepare-cache-write', args),
  writeCacheChunk: (args) => ipcRenderer.invoke('write-cache-chunk', args),
  finalizeCacheWrite: (args) => ipcRenderer.invoke('finalize-cache-write', args),
  clearCacheData: (cacheId) => ipcRenderer.invoke('clear-cache-data', cacheId),
  deleteCacheEntries: (args) => ipcRenderer.invoke('delete-cache-entries', args),
  getCacheChunk: (args) => ipcRenderer.invoke('get-cache-chunk', args),
  getThumbnail: (thumbnailId) => ipcRenderer.invoke('get-thumbnail', thumbnailId),
  cacheThumbnail: (args) => ipcRenderer.invoke('cache-thumbnail', args),
  deleteThumbnailsBatch: (thumbnailIds) => ipcRenderer.invoke('delete-thumbnails-batch', thumbnailIds),
  clearMetadataCache: () => ipcRenderer.invoke('clear-metadata-cache'),
  clearThumbnailCache: () => ipcRenderer.invoke('clear-thumbnail-cache'),
  deleteCacheFolder: () => ipcRenderer.invoke('delete-cache-folder'),
  restartApp: () => ipcRenderer.invoke('restart-app'),

  // --- Checkpoint → base model lookup (Civitai / HuggingFace, cached offline) ---
  resolveBaseModels: (args) => ipcRenderer.invoke('resolve-base-models', args),
  getBaseModelTable: () => ipcRenderer.invoke('get-base-model-table'),
  clearBaseModelTable: () => ipcRenderer.invoke('clear-base-model-table'),
  setBaseModelMappings: (args) => ipcRenderer.invoke('set-base-model-mappings', args),
  // Another window wrote the table. Carries no table with it: the reader
  // re-reads, so there is one shape of the table and it is the file's.
  onBaseModelTableChanged: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('base-model-table-changed', handler);
    return () => {
      ipcRenderer.removeListener('base-model-table-changed', handler);
    };
  },

  // File watching
  startWatchingDirectory: (args) => ipcRenderer.invoke('start-watching-directory', args),
  stopWatchingDirectory: (args) => ipcRenderer.invoke('stop-watching-directory', args),
  getWatcherStatus: (args) => ipcRenderer.invoke('get-watcher-status', args),
  onNewImagesDetected: (callback) => {
    const subscription = (event, data) => callback(data);
    ipcRenderer.on('new-images-detected', subscription);
    return () => ipcRenderer.removeListener('new-images-detected', subscription);
  },
  onImagesDeleted: (callback) => {
    const subscription = (event, data) => callback(data);
    ipcRenderer.on('images-deleted', subscription);
    return () => ipcRenderer.removeListener('images-deleted', subscription);
  },
  onWatcherError: (callback) => {
    const subscription = (event, data) => callback(data);
    ipcRenderer.on('watcher-error', subscription);
    return () => ipcRenderer.removeListener('watcher-error', subscription);
  },
  onWatcherDebug: (callback) => {
    const subscription = (event, data) => callback(data);
    ipcRenderer.on('watcher-debug', subscription);
    return () => ipcRenderer.removeListener('watcher-debug', subscription);
  },

  // External Apps

  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  verifyGumroadLicense: (productPermalink, licenseKey, productId) =>
    ipcRenderer.invoke('verify-gumroad-license', productPermalink, licenseKey, productId),

  // TEST ONLY: Simulate update dialog
  testUpdateDialog: () => ipcRenderer.invoke('test-update-dialog'),

  // Custom Menu Actions
  exitApp: () => ipcRenderer.invoke('exit-app'),
  minimizeWindow: () => ipcRenderer.invoke('minimize-window'),
  closeWindow: () => ipcRenderer.invoke('close-window'),
  setWindowControlsVisibility: (visible) => ipcRenderer.invoke('set-window-controls-visibility', visible),
  executeEditAction: (action) => ipcRenderer.invoke('execute-edit-action', action),
  isDev: () => ipcRenderer.invoke('is-dev'),
  getGpuInfo: () => ipcRenderer.invoke('get-gpu-info'),

  // Dev Tools (tool: which tester to open, e.g. 'auto-tag' | 'semantic-search')
  openDevTools: (tool) => ipcRenderer.invoke('open-dev-tools', tool),

  // Image Viewer Window
  openImageViewer: (data) => ipcRenderer.invoke('open-image-viewer', data),
  imageViewerNavigate: (direction) => ipcRenderer.send('image-viewer-navigate', direction),
  imageViewerAction: (action) => ipcRenderer.send('image-viewer-action', action),
  imageViewerClose: () => ipcRenderer.send('image-viewer-close'),
  imageViewerReady: () => ipcRenderer.send('image-viewer-ready'),
  setViewerCompactMode: (payload) => ipcRenderer.invoke('set-viewer-compact-mode', payload),
  onImageViewerUpdate: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('image-viewer-update', handler);
    return () => {
      ipcRenderer.removeListener('image-viewer-update', handler);
    };
  },
  onImageViewerAction: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('image-viewer-action', handler);
    return () => {
      ipcRenderer.removeListener('image-viewer-action', handler);
    };
  },
  onImageViewerNavigate: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('image-viewer-navigate', handler);
    return () => {
      ipcRenderer.removeListener('image-viewer-navigate', handler);
    };
  },
  onImageViewerClosed: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('image-viewer-closed', handler);
    return () => {
      ipcRenderer.removeListener('image-viewer-closed', handler);
    };
  },
  onViewerCompactFillScreen: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('viewer-compact-fill-screen', handler);
    return () => {
      ipcRenderer.removeListener('viewer-compact-fill-screen', handler);
    };
  },
  sendImageViewerUpdate: (data) => ipcRenderer.send('image-viewer-update-from-main', data),

  // Stack Window — a similarity stack popped out into its own window
  openStackWindow: (data) => ipcRenderer.invoke('open-stack-window', data),
  stackWindowReady: () => ipcRenderer.send('stack-window-ready'),
  stackWindowClose: () => ipcRenderer.send('stack-window-close'),
  stackWindowAction: (action) => ipcRenderer.send('stack-window-action', action),
  onStackWindowUpdate: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('stack-window-update', handler);
    return () => {
      ipcRenderer.removeListener('stack-window-update', handler);
    };
  },
  onStackWindowAction: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('stack-window-action', handler);
    return () => {
      ipcRenderer.removeListener('stack-window-action', handler);
    };
  },
  // Live refresh, main-window side: re-resolved stack snapshots pushed to open
  // stack windows as the library changes.
  updateStackWindow: (windowId, payload) =>
    ipcRenderer.send('update-stack-window', { windowId, payload }),
  getOpenStackWindows: () => ipcRenderer.invoke('get-open-stack-windows'),
  onStackWindowOpened: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('stack-window-opened', handler);
    return () => {
      ipcRenderer.removeListener('stack-window-opened', handler);
    };
  },
  onStackWindowClosed: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('stack-window-closed', handler);
    return () => {
      ipcRenderer.removeListener('stack-window-closed', handler);
    };
  },

  // Collection Window — an Album or Lens popped out into its own window
  openCollectionWindow: (data) => ipcRenderer.invoke('open-collection-window', data),
  collectionWindowReady: () => ipcRenderer.send('collection-window-ready'),
  collectionWindowClose: () => ipcRenderer.send('collection-window-close'),
  collectionWindowAction: (action) => ipcRenderer.send('collection-window-action', action),
  onCollectionWindowUpdate: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('collection-window-update', handler);
    return () => {
      ipcRenderer.removeListener('collection-window-update', handler);
    };
  },
  onCollectionWindowAction: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('collection-window-action', handler);
    return () => {
      ipcRenderer.removeListener('collection-window-action', handler);
    };
  },
  updateCollectionWindow: (windowId, payload) =>
    ipcRenderer.send('update-collection-window', { windowId, payload }),
  getOpenCollectionWindows: () => ipcRenderer.invoke('get-open-collection-windows'),
  onCollectionWindowOpened: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('collection-window-opened', handler);
    return () => {
      ipcRenderer.removeListener('collection-window-opened', handler);
    };
  },
  onCollectionWindowClosed: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('collection-window-closed', handler);
    return () => {
      ipcRenderer.removeListener('collection-window-closed', handler);
    };
  },
  // Child → main window: slim library snapshot for the "Add photos" picker.
  requestLibrarySnapshot: () => ipcRenderer.invoke('collection-window-library-snapshot'),
  onLibrarySnapshotRequest: (callback) => {
    const handler = (event, requestId) => callback(requestId);
    ipcRenderer.on('library-snapshot-request', handler);
    return () => {
      ipcRenderer.removeListener('library-snapshot-request', handler);
    };
  },
  respondLibrarySnapshot: (requestId, payload) =>
    ipcRenderer.send('library-snapshot-response', { requestId, payload }),
  // Child → main window: Lens actions needing the owner's coordinator/library.
  runCollectionLensAction: (action) =>
    ipcRenderer.invoke('collection-window-lens-action', action),
  onLensActionRequest: (callback) => {
    const handler = (event, requestId, action) => callback(requestId, action);
    ipcRenderer.on('lens-action-request', handler);
    return () => {
      ipcRenderer.removeListener('lens-action-request', handler);
    };
  },
  respondLensAction: (requestId, result) =>
    ipcRenderer.send('lens-action-response', { requestId, result }),

  // Compare Window — two images overlaid with a hover-driven split
  openCompareWindow: (data) => ipcRenderer.invoke('open-compare-window', data),
  compareWindowReady: () => ipcRenderer.send('compare-window-ready'),
  compareWindowClose: () => ipcRenderer.send('compare-window-close'),
  setCompareWindowContentSize: (size) =>
    ipcRenderer.send('set-compare-window-content-size', size),
  onCompareWindowUpdate: (callback) => {
    const handler = (event, ...args) => callback(...args);
    ipcRenderer.on('compare-window-update', handler);
    return () => {
      ipcRenderer.removeListener('compare-window-update', handler);
    };
  },
});

// DEBUG: Log that preload script has loaded
console.log('🔌 Preload script loaded successfully');
console.log('🔍 electronAPI exposed:', typeof window !== 'undefined' ? 'window object available' : 'no window object');
console.log('🔍 Available electronAPI methods:', Object.keys(window.electronAPI || {}));
