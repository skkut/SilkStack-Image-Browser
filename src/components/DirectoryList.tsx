import React, { useCallback, useEffect, useRef, useState } from "react";
import { Directory } from "../types";
import { useImageStore } from "../store/useImageStore";
import {
  FolderOpen,
  FolderX,
  RotateCcw,
  Trash2,
  ChevronDown,
  Folder,
  FolderTree,
  X,
  Smile,
  Settings,
  Pencil,
} from "lucide-react";
import RenameFolderDialog from "./RenameFolderDialog";
import { normalizePath } from "../utils/pathUtils";
import { ALBUMS_FILTERS_DISABLED_HINT } from "../utils/albumsFilterHint";
import { EMOJI_CATEGORIES } from "../utils/emojiData";
import {
  buildRelocationMoves,
  collectRelocationSources,
  type DraggedItemRef,
} from "../services/imageRelocation";
import {
  FILTERS_PANEL_STORAGE_KEYS,
  usePersistedExpansion,
} from "../hooks/usePersistedExpansion";

interface DirectoryListProps {
  directories: Directory[];
  onRemoveDirectory: (directoryId: string) => void;
  onUpdateDirectory: (directoryId: string, subPath?: string) => void;
  refreshingDirectories?: Set<string>;
  onToggleFolderSelection?: (path: string, ctrlKey: boolean) => void;
  onClearFolderSelection?: () => void;
  isFolderSelected?: (path: string) => boolean;
  selectedFolders?: Set<string>;
  includeSubfolders?: boolean;
  onToggleIncludeSubfolders?: () => void;
  isIndexing?: boolean;
  scanSubfolders?: boolean;
  excludedFolders?: Set<string>;
  onManageFolders?: () => void;
  /**
   * Rename a folder in place. Resolves after the disk rename + derived-data
   * relocation finish; omitted in browser builds (and in tests that do not
   * exercise rename), which hides the Rename Folder menu item.
   */
  onRenameFolder?: (
    oldFolderPath: string,
    newName: string,
  ) => Promise<{ success: boolean; error?: string }>;
  isCollapsed?: boolean;
  /**
   * True while the Albums tab is active: folder rows stay visible but cannot
   * change the library's folder filter. Management actions (refresh, emoji,
   * exclude, remove) stay available.
   */
  selectionDisabled?: boolean;
}

interface SubfolderNode {
  name: string;
  path: string;
  relativePath: string;
}

const toForwardSlashes = (path: string) => normalizePath(path);
const makeNodeKey = (rootId: string, relativePath: string) =>
  `${rootId}::${relativePath === "" ? "." : relativePath}`;

const getRelativePath = (rootPath: string, targetPath: string) => {
  const normalizedRoot = toForwardSlashes(rootPath);
  const normalizedTarget = toForwardSlashes(targetPath);
  if (!normalizedRoot) {
    return normalizedTarget;
  }
  if (normalizedRoot === normalizedTarget) {
    return "";
  }
  if (normalizedTarget.startsWith(`${normalizedRoot}/`)) {
    return normalizedTarget.slice(normalizedRoot.length + 1);
  }
  return normalizedTarget;
};

export default function DirectoryList({
  directories,
  onRemoveDirectory,
  onUpdateDirectory,
  refreshingDirectories,
  onToggleFolderSelection,
  onClearFolderSelection,
  isFolderSelected,
  selectedFolders = new Set<string>(),
  includeSubfolders = true,
  onToggleIncludeSubfolders,
  isIndexing = false,
  scanSubfolders = false,
  excludedFolders,
  onManageFolders,
  onRenameFolder,
  isCollapsed = false,
  selectionDisabled = false,
}: DirectoryListProps) {
  const [renameDialog, setRenameDialog] = useState<{
    path: string;
    busy: boolean;
    error: string | null;
  } | null>(null);
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(new Set());
  const [subfolderCache, setSubfolderCache] = useState<
    Map<string, SubfolderNode[]>
  >(new Map());
  const [loadingNodes, setLoadingNodes] = useState<Set<string>>(new Set());
  const [autoMarkedNodes, setAutoMarkedNodes] = useState<Set<string>>(
    new Set(),
  );
  // The whole subtree below the sidebar header is rebuilt when the sidebar is
  // collapsed and expanded, so this panel's open/closed flag cannot live in
  // `useState` — it would reopen every time. See usePersistedExpansion.
  const [isExpanded, setIsExpanded] = usePersistedExpansion(
    FILTERS_PANEL_STORAGE_KEYS.folders,
    true,
  );
  const [autoExpandedDirs, setAutoExpandedDirs] = useState<Set<string>>(
    new Set(),
  );
  const [contextMenu, setContextMenu] = useState<{
    visible: boolean;
    x: number;
    y: number;
    path: string;
    mode?: 'menu' | 'emoji';
  } | null>(null);

  const [activeEmojiPicker, setActiveEmojiPicker] = useState<string | null>(
    null,
  );
  const [emojiCategory, setEmojiCategory] = useState(EMOJI_CATEGORIES[0].name);

  const {
    folderPreferences,
    setFolderEmoji,
    addExcludedFolder,
    setSuccess,
  } = useImageStore();

  const inflightRequests = useRef<Set<string>>(new Set());

  const loadSubfolders = useCallback(
    async (nodeKey: string, nodePath: string, rootDirectory: Directory) => {
      // Prevent duplicate in-flight requests for the same node
      if (inflightRequests.current.has(nodeKey)) return;
      inflightRequests.current.add(nodeKey);

      try {
        setLoadingNodes((prev) => {
          const next = new Set(prev);
          next.add(nodeKey);
          return next;
        });

        const isElectron =
          typeof window !== "undefined" && (window as any).electronAPI;
        if (isElectron && (window as any).electronAPI.listSubfolders) {
          const result = await (window as any).electronAPI.listSubfolders(
            nodePath,
          );

          if (result.success) {
            const subfolders: SubfolderNode[] = (result.subfolders || []).map(
              (subfolder: { name: string; path: string }) => ({
                name: subfolder.name,
                path: subfolder.path,
                relativePath: getRelativePath(
                  rootDirectory.path,
                  subfolder.path,
                ),
              }),
            );

            setSubfolderCache((prev) => {
              const next = new Map(prev);
              next.set(nodeKey, subfolders);
              return next;
            });
          } else {
            console.error("Failed to load subfolders:", result.error);
          }
        }
      } catch (error) {
        console.error("Error loading subfolders:", error);
      } finally {
        inflightRequests.current.delete(nodeKey);
        setLoadingNodes((prev) => {
          const next = new Set(prev);
          next.delete(nodeKey);
          return next;
        });
      }
    },
    [],
  );

  // Auto-expand and load subfolders for newly added directories
  useEffect(() => {
    if (!scanSubfolders || !directories.length) return;

    directories.forEach((dir) => {
      const rootKey = makeNodeKey(dir.id, "");

      // Only auto-expand if not already expanded/loading and not previously auto-expanded
      if (
        !expandedNodes.has(rootKey) &&
        !loadingNodes.has(rootKey) &&
        !autoExpandedDirs.has(dir.id)
      ) {
        setAutoExpandedDirs((prev) => new Set(prev).add(dir.id));
        setExpandedNodes((prev) => new Set(prev).add(rootKey));

        // Load subfolders if not already cached
        if (!subfolderCache.has(rootKey)) {
          void loadSubfolders(rootKey, dir.path, dir);
        }
      }
    });
  }, [
    directories,
    scanSubfolders,
    expandedNodes,
    loadingNodes,
    subfolderCache,
    autoExpandedDirs,
    loadSubfolders,
  ]);

  const handleToggleNode = useCallback(
    (nodeKey: string, nodePath: string, rootDirectory: Directory) => {
      let shouldLoad = false;
      setExpandedNodes((prev) => {
        const next = new Set(prev);
        if (next.has(nodeKey)) {
          next.delete(nodeKey);
        } else {
          next.add(nodeKey);
          if (!subfolderCache.has(nodeKey)) {
            shouldLoad = true;
          }
        }
        return next;
      });

      if (shouldLoad) {
        void loadSubfolders(nodeKey, nodePath, rootDirectory);
      }
    },
    [loadSubfolders, subfolderCache],
  );

  const handleOpenInExplorer = async (path: string) => {
    try {
      const isElectron =
        typeof window !== "undefined" && (window as any).electronAPI;
      if (isElectron && (window as any).electronAPI.openDirectory) {
        await (window as any).electronAPI.openDirectory(path);
      } else if (isElectron && (window as any).electronAPI.showItemInFolder) {
        await (window as any).electronAPI.showItemInFolder(path);
      } else {
        alert(
          "This feature requires the desktop app. Please use the SilkStack Image Browser application.",
        );
      }
    } catch (error) {
      console.error("Error opening folder:", error);
      alert("Failed to open folder. Please check the path.");
    }
  };

  const handleFolderClick = useCallback(
    (path: string, event: React.MouseEvent) => {
      event.stopPropagation();
      if (selectionDisabled) return;
      if (!onToggleFolderSelection) {
        console.log("[DirectoryList] onToggleFolderSelection is missing!");
        return;
      }
      onToggleFolderSelection(path, event.ctrlKey);
    },
    [onToggleFolderSelection, isCollapsed, selectionDisabled],
  );

  const handleContextMenu = useCallback(
    (event: React.MouseEvent, path: string) => {
      event.preventDefault();
      event.stopPropagation();
      setContextMenu({
        visible: true,
        x: event.clientX,
        y: event.clientY,
        path,
        mode: 'menu',
      });
    },
    [],
  );

  /**
   * A library root is not a subfolder: excluding one would hide every image it
   * contains while its row stays in the sidebar — with nothing on screen
   * saying why the library looks empty. Removing a root is
   * Settings → Folders → Remove from library instead.
   */
  const isLibraryRoot = useCallback(
    (path: string) =>
      directories.some(
        (directory) => normalizePath(directory.path) === normalizePath(path),
      ),
    [directories],
  );

  /**
   * Excluding a subfolder is a display filter, not a deletion: the folder
   * disappears from this tree and its images leave the grid, and
   * Settings → Folders lists it for one-click restoration. Say where it went
   * — the row vanishing is the only feedback.
   */
  const handleExcludeFolder = useCallback(
    (path: string) => {
      const name = path.split(/[/\\]/).filter(Boolean).pop() || path;
      addExcludedFolder(path);
      setSuccess(`"${name}" excluded — restore it in Settings → Folders.`);
    },
    [addExcludedFolder, setSuccess],
  );

  const handleConfirmRename = useCallback(
    async (newName: string) => {
      if (!renameDialog || !onRenameFolder) return;
      const targetPath = renameDialog.path;
      setRenameDialog((prev) =>
        prev ? { ...prev, busy: true, error: null } : prev,
      );
      const result = await onRenameFolder(targetPath, newName);
      if (result.success) {
        setRenameDialog(null);
        // Paths in the cached subfolder tree are stale after a rename (and a
        // root rename changes the root key itself). Drop the cache and let
        // the auto-expand effect rebuild the roots from the updated store.
        setSubfolderCache(new Map());
        setExpandedNodes(new Set());
        setAutoExpandedDirs(new Set());
      } else {
        setRenameDialog((prev) =>
          prev
            ? {
                ...prev,
                busy: false,
                error: result.error || "Failed to rename folder.",
              }
            : prev,
        );
      }
    },
    [onRenameFolder, renameDialog],
  );

  // Click outside handler to close context menu
  useEffect(() => {
    const handleClickOutside = () => setContextMenu(null);
    if (contextMenu) {
      window.addEventListener("click", handleClickOutside);
      return () => window.removeEventListener("click", handleClickOutside);
    }
  }, [contextMenu]);

  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const handleDragOver = useCallback(
    (e: React.DragEvent, path: string) => {
      e.preventDefault();
      e.stopPropagation();
      // Enable copy/move for files
      e.dataTransfer.dropEffect = "copy";
      if (dropTarget !== path) {
        console.log("[DirectoryList] DragOver:", path);
        setDropTarget(path);
      }
    },
    [dropTarget],
  );

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTarget(null);
  }, []);

  const handleDrop = useCallback(
    async (e: React.DragEvent, targetPath: string, rootId: string) => {
      console.log("[DirectoryList] Drop on:", targetPath);
      e.preventDefault();
      e.stopPropagation();
      setDropTarget(null);

      const isElectron =
        typeof window !== "undefined" && (window as any).electronAPI;
      if (!isElectron) {
        console.log("[DirectoryList] Not electron");
        return;
      }

      let filesToMove: DraggedItemRef[] = [];

      // Check for internal drag data (Store State - Preferred for robustness)
      const draggedItems = useImageStore.getState().draggedItems;
      if (draggedItems && draggedItems.length > 0) {
        console.log(
          "[DirectoryList] Found internal drag items (via store):",
          draggedItems.length,
        );
        filesToMove = draggedItems;
      } else {
        // Fallback to dataTransfer if store is empty (e.g. valid external drag or store cleared too early)
        const internalData = e.dataTransfer.getData(
          "application/x-image-metahub-items",
        );
        if (internalData) {
          console.log(
            "[DirectoryList] Found internal drag data (via dataTransfer)",
          );
          try {
            filesToMove = JSON.parse(internalData);
          } catch (err) {
            console.error("Failed to parse internal drag data", err);
          }
        } else if (e.dataTransfer.files.length > 0) {
          console.log(
            "[DirectoryList] Found external/native files:",
            e.dataTransfer.files.length,
          );
          // External files
          filesToMove = Array.from(e.dataTransfer.files)
            .map((f) => {
              // Electron's File object has a 'path' property, but sometimes it needs to be accessed differently or might be missing in some contexts?
              // In newer Electron versions, we might need webUtils.getPathForFile(f) in the main process, but here in renderer 'path' usually works.
              // Let's explicitly cast and check given the error.
              const p = (f as any).path;
              console.log("[DirectoryList] File path extraction:", f.name, p);
              return {
                sourcePath: p,
                name: f.name,
              };
            })
            .filter((f) => !!f.sourcePath); // Filter out any where path is missing
        } else {
          console.log("[DirectoryList] No valid data found in drop");
        }
      }

      if (filesToMove.length === 0) return;

      try {
        const result = await (window as any).electronAPI.moveFiles({
          files: filesToMove,
          targetDir: targetPath,
        });

        if (result.success) {
          console.log("[DirectoryList] Move successful, refreshing...");

          // Preserve derived data (metadata cache, auto-tags, semantic and
          // prompt vectors, favorites, manual tags, thumbnails) across the
          // move: the re-key runs BEFORE the folder refreshes below, so their
          // diff/delete paths find nothing to reprocess. External (non-store)
          // drops resolve to no source image and are skipped by the builder.
          const store = useImageStore.getState();
          const sources = collectRelocationSources(
            filesToMove,
            store.images,
            store.directories,
          );
          if (sources.length > 0) {
            // Same rule the loader uses for a root's cache id: the folder's
            // own preference, else the global include-subfolders default.
            const scanSubfoldersByRoot = new Map<string, boolean>();
            for (const directory of store.directories) {
              const key = normalizePath(directory.path);
              scanSubfoldersByRoot.set(
                key,
                store.folderPreferences.get(key)?.scanSubfolders ??
                  store.scanSubfolders,
              );
            }
            const moves = buildRelocationMoves({
              results: result.results ?? [],
              targetRootId: rootId,
              targetRootName: store.directories.find((d) => d.id === rootId)?.name,
              sources,
              scanSubfoldersByRoot,
            });
            if (moves.length > 0) {
              await useImageStore.getState().relocateImages(moves);
            }
          }

          // Refresh the target root (the drop folder may be a subfolder of it)
          // and each SOURCE root so its listing drops the moved files.
          onUpdateDirectory(rootId, targetPath);
          const sourceRoots = new Set(sources.map((source) => source.directoryId));
          for (const sourceRoot of sourceRoots) {
            if (normalizePath(sourceRoot) !== normalizePath(rootId)) {
              onUpdateDirectory(sourceRoot);
            }
          }
        } else {
          console.error("Move failed:", result.error);
          alert(`Failed to move files: ${result.error}`);
        }
      } catch (error) {
        console.error("Move error:", error);
        alert("An error occurred while moving files.");
      }
    },
    [onUpdateDirectory],
  );



  const renderEmojiPicker = (path: string) => {
    const categories = EMOJI_CATEGORIES;
    const currentCategory =
      categories.find((c) => c.name === emojiCategory) || categories[0];

    return (
      <div
        className="absolute right-0 top-full mt-1 bg-gray-900 border border-gray-700 rounded-lg shadow-2xl z-[100] w-64 overflow-hidden flex flex-col"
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

  const renderSubfolderList = useCallback(
    (rootDirectory: Directory, parentKey: string): React.ReactNode => {
      const children = subfolderCache.get(parentKey) || [];

      return children.map((child) => {
        const childKey = makeNodeKey(rootDirectory.id, child.relativePath);
        const isExpandedNode = expandedNodes.has(childKey);
        const isLoadingNode = loadingNodes.has(childKey);
        const grandchildren = subfolderCache.get(childKey) || [];
        const isSelected = isFolderSelected
          ? isFolderSelected(child.path)
          : false;

        // Skip excluded folders
        if (excludedFolders && excludedFolders.has(normalizePath(child.path))) {
          return null;
        }

        const visibleGrandchildren = grandchildren.filter(
          (c) => !(excludedFolders && excludedFolders.has(normalizePath(c.path)))
        );

        const hasSubfolders =
          isLoadingNode ||
          !subfolderCache.has(childKey) ||
          visibleGrandchildren.length > 0;

        return (
          <li key={childKey} className="py-1">
            <div
              className={`flex items-center rounded px-2 py-1 transition-colors group relative ${
                isSelected
                  ? "bg-blue-600/30 hover:bg-blue-600/40"
                  : dropTarget === child.path
                    ? "bg-blue-500/40"
                    : "hover:bg-gray-700/50"
              } ${selectionDisabled ? "cursor-not-allowed" : "cursor-pointer"}`}
              onClick={(e) => handleFolderClick(child.path, e)}
              onContextMenu={(e) => handleContextMenu(e, child.path)}
              aria-disabled={selectionDisabled || undefined}
              title={
                selectionDisabled
                  ? ALBUMS_FILTERS_DISABLED_HINT
                  : rootDirectory.isConnected === false
                    ? "Parent directory disconnected"
                    : ""
              }
              style={{ opacity: rootDirectory.isConnected === false ? 0.5 : 1 }}
              onDragOver={(e) => handleDragOver(e, child.path)}
              onDragLeave={handleDragLeave}
              onDrop={(e) => handleDrop(e, child.path, rootDirectory.id)}
            >
              {hasSubfolders ? (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleToggleNode(childKey, child.path, rootDirectory);
                  }}
                  className="text-gray-500 hover:text-gray-300 transition-colors mr-1 flex-shrink-0"
                  title={isExpandedNode ? "Hide subfolders" : "Show subfolders"}
                >
                  <ChevronDown
                    className={`w-3 h-3 transition-transform ${isExpandedNode ? "rotate-0" : "-rotate-90"}`}
                  />
                </button>
              ) : (
                <div className="w-4 mr-1 flex-shrink-0" /> // Spacer
              )}

              {folderPreferences.get(normalizePath(child.path))?.emoji ? (
                <span className="w-3 h-3 mr-2 flex items-center justify-center text-xs">
                  {folderPreferences.get(normalizePath(child.path))?.emoji}
                </span>
              ) : (
                <Folder className="w-3 h-3 mr-2 text-gray-400" />

              )}
              <span className={`text-sm truncate flex-1 ${selectionDisabled ? "text-gray-500" : "text-gray-300"}`}>
                {child.name}
              </span>

              {/* Action Buttons (Visible on Hover) */}
              <div className="flex items-center space-x-1 opacity-0 group-hover:opacity-100 transition-opacity ml-2">
                <div className="flex items-center">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveEmojiPicker(
                        activeEmojiPicker === child.path ? null : child.path,
                      );
                    }}
                    className={`p-1.5 rounded transition-colors ${
                      activeEmojiPicker === child.path
                        ? "text-blue-700 dark:text-blue-400 bg-gray-600"
                        : "text-gray-400 hover:text-gray-100 hover:bg-gray-600"
                    }`}
                    title="Set folder emoji"
                  >
                    <Smile className="w-3.5 h-3.5" />
                  </button>
                  {activeEmojiPicker === child.path &&
                    renderEmojiPicker(child.path)}
                </div>


                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    // Refresh via parent, passing specific subpath
                    onUpdateDirectory(rootDirectory.id, child.path);

                    // Also refresh subfolders for this specific node
                    setSubfolderCache((prev) => {
                      const next = new Map(prev);
                      next.delete(childKey);
                      return next;
                    });
                    // If it was expanded or has subfolders, reload them
                    // Even if it wasn't, checking again is good practice on refresh
                    void loadSubfolders(childKey, child.path, rootDirectory);
                  }}
                  disabled={isIndexing}
                  className={`p-1.5 rounded transition-colors ${
                    isIndexing
                      ? "text-gray-600 cursor-not-allowed"
                      : "text-gray-400 hover:text-gray-100 hover:bg-gray-600"
                  }`}
                  title="Refresh folder"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            {isExpandedNode && hasSubfolders && (
              <ul className="ml-4 mt-1 space-y-1 border-l border-gray-700 pl-2">
                {isLoadingNode ? (
                  <li className="text-xs text-gray-500 italic py-1">
                    Loading subfolders...
                  </li>
                ) : grandchildren.length > 0 ? (
                  renderSubfolderList(rootDirectory, childKey)
                ) : null}
              </ul>
            )}
          </li>
        );
      });
    },
    [
      expandedNodes,
      handleFolderClick,
      handleContextMenu,
      handleToggleNode,
      isFolderSelected,
      loadingNodes,
      subfolderCache,
      excludedFolders,
      dropTarget,
      handleDragOver,
      handleDragLeave,
      handleDrop,
    ],
  );

  const renderRenameDialog = () =>
    renameDialog && onRenameFolder ? (
      <RenameFolderDialog
        folderPath={renameDialog.path}
        busy={renameDialog.busy}
        error={renameDialog.error}
        onCancel={() => {
          if (!renameDialog.busy) setRenameDialog(null);
        }}
        onConfirm={handleConfirmRename}
      />
    ) : null;

  const renderContextMenuBlock = () => {
    if (!contextMenu) return null;

    if (contextMenu.mode === 'emoji') {
       const categories = EMOJI_CATEGORIES;
       const currentCategory =
         categories.find((c) => c.name === emojiCategory) || categories[0];

       return (
          <div
            className="fixed bg-gray-900 border border-gray-700 rounded-lg shadow-2xl z-[100] w-64 overflow-hidden flex flex-col"
            style={{ left: contextMenu.x, top: contextMenu.y }}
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
                  setFolderEmoji(contextMenu.path, undefined);
                  setContextMenu(null);
                }}
                className="col-span-6 py-1.5 mb-1 text-[10px] text-gray-400 hover:text-red-700 dark:hover:text-red-300 hover:bg-red-500/20 rounded transition-colors border border-dashed border-gray-700"
              >
                Clear Emoji
              </button>
              {currentCategory.emojis.map((emoji) => (
                <button
                  key={emoji}
                  onClick={() => {
                    setFolderEmoji(contextMenu.path, emoji);
                    setContextMenu(null);
                  }}
                  className="w-8 h-8 flex items-center justify-center rounded hover:bg-gray-800 hover:scale-110 transition-all text-lg"
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>
       );
    }

    return (
      <div
        className="fixed bg-gray-800 border border-gray-600 rounded shadow-lg z-50 py-1 min-w-[180px]"
        style={{ left: contextMenu.x, top: contextMenu.y }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          className="w-full px-4 py-2 text-left text-sm text-gray-300 hover:bg-gray-700 flex items-center gap-2"
          onClick={() => {
            setContextMenu({ ...contextMenu, mode: "emoji" });
          }}
        >
          <Smile className="w-4 h-4" />
          Set Folder Emoji
        </button>

        <button
          className="w-full px-4 py-2 text-left text-sm text-gray-300 hover:bg-gray-700 flex items-center gap-2"
          onClick={() => {
            handleOpenInExplorer(contextMenu.path);
            setContextMenu(null);
          }}
        >
          <FolderOpen className="w-4 h-4" />
          Open Folder
        </button>

        {onRenameFolder && (
          <button
            className={`w-full px-4 py-2 text-left text-sm flex items-center gap-2 ${
              isIndexing
                ? "text-gray-600 cursor-not-allowed"
                : "text-gray-300 hover:bg-gray-700"
            }`}
            disabled={isIndexing}
            onClick={() => {
              setRenameDialog({
                path: contextMenu.path,
                busy: false,
                error: null,
              });
              setContextMenu(null);
            }}
            title={isIndexing ? "Cannot rename during indexing" : "Rename folder"}
          >
            <Pencil className="w-4 h-4" />
            Rename Folder
          </button>
        )}

        <button
          className="w-full px-4 py-2 text-left text-sm text-gray-300 hover:bg-gray-700 flex items-center gap-2"
          onClick={() => {
            const rootDir = directories.find((d) =>
              contextMenu.path.startsWith(d.path),
            );
            if (rootDir) {
              onUpdateDirectory(rootDir.id, contextMenu.path);
            } else {
              console.warn("Could not find root directory for", contextMenu.path);
            }
            setContextMenu(null);
          }}
          disabled={isIndexing}
        >
          <RotateCcw className={`w-4 h-4 ${isIndexing ? "text-gray-600" : ""}`} />
          Refresh Folder
        </button>

        {!isLibraryRoot(contextMenu.path) && (
          <button
            className="w-full px-4 py-2 mt-1 pt-2 text-left text-sm text-gray-300 hover:bg-red-500/10 dark:hover:bg-red-900/30 hover:text-red-700 dark:hover:text-red-300 flex items-center gap-2 border-t border-gray-700/60"
            onClick={() => {
              handleExcludeFolder(contextMenu.path);
              setContextMenu(null);
            }}
          >
            <FolderX className="w-4 h-4" />
            Exclude Folder
          </button>
        )}

        {onManageFolders && (
          <button
            className="w-full px-4 py-2 text-left text-sm text-gray-300 hover:bg-gray-700 flex items-center gap-2"
            onClick={() => {
              onManageFolders();
              setContextMenu(null);
            }}
          >
            <Settings className="w-4 h-4" />
            Manage Folders
          </button>
        )}
      </div>
    );
  };

  if (isCollapsed) {
    return (
      <>
        <ul className="flex flex-col items-center space-y-5 w-full px-1 pt-4">
          {directories
          .filter((dir) => dir.isConnected !== false)
          .map((dir) => {
            // Recursive helper to render icons for the root directory and its expanded subfolders
            const renderCollapsedIcons = (path: string, rootDir: Directory) => {
              // Skip if this specific subfolder is excluded
              if (
                path !== rootDir.path &&
                excludedFolders?.has(normalizePath(path))
              ) {
                return [];
              }

              const key = makeNodeKey(
                rootDir.id,
                getRelativePath(rootDir.path, path),
              );
              const children = subfolderCache.get(key) || [];
              const icons: React.ReactNode[] = [];
              const isSelected = isFolderSelected
                ? isFolderSelected(path)
                : false;
              const pref = folderPreferences.get(normalizePath(path));

              icons.push(
                <li
                  key={path}
                  className="w-full flex justify-center relative group"
                >
                  <button
                    onClick={(e) => handleFolderClick(path, e)}
                    onContextMenu={(e) => handleContextMenu(e, path)}
                    onDragOver={(e) => handleDragOver(e, path)}
                    onDragLeave={handleDragLeave}
                    onDrop={(e) => handleDrop(e, path, rootDir.id)}
                    className={`p-2 rounded-xl transition-all duration-300 ${
                      selectionDisabled
                        ? "cursor-not-allowed opacity-60"
                        : isSelected
                          ? "bg-blue-500/20 shadow-[0_0_20px_rgba(59,130,246,0.25)] text-blue-700 dark:text-blue-400 ring-1 ring-blue-500/40"
                          : dropTarget === path
                            ? "bg-blue-500/40"
                            : "bg-gray-800/40 hover:bg-gray-800/60 text-gray-400 ring-1 ring-white/5 hover:ring-white/20 hover:shadow-lg hover:shadow-black/20"
                    }`}
                    aria-disabled={selectionDisabled || undefined}
                    title={
                      selectionDisabled
                        ? ALBUMS_FILTERS_DISABLED_HINT
                        : `${dir.name}${path !== dir.path ? ` > ${path.split(/[/\\]/).pop()}` : ""}`
                    }
                  >
                    {pref?.emoji ? (
                      <span className="w-5 h-5 flex items-center justify-center text-2xl transition-transform duration-300 group-hover:scale-110">
                        {pref.emoji}
                      </span>
                    ) : (
                      <Folder
                        className="w-5 h-5 transition-transform duration-300 group-hover:scale-110 text-gray-400"
                      />
                    )}
                  </button>
                </li>,
              );

              const isScanEnabled = folderPreferences.get(normalizePath(rootDir.path))?.scanSubfolders ?? scanSubfolders;

              // If the folder is expanded in the main sidebar AND scanning is enabled, show its subfolders' icons
              if (isScanEnabled && expandedNodes.has(key)) {
                children.forEach((child) => {
                  icons.push(
                    ...(renderCollapsedIcons(child.path, rootDir) as any),
                  );
                });
              }

              return icons;
            };

            return renderCollapsedIcons(dir.path, dir);
          })}
        </ul>
        {renderContextMenuBlock()}
        {renderRenameDialog()}
      </>
    );
  }

  return (
    <div className="border-b border-gray-700">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setIsExpanded(!isExpanded)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setIsExpanded(!isExpanded);
          }
        }}
        className="w-full flex items-center justify-between p-4 hover:bg-gray-700/50 transition-colors"
        aria-expanded={isExpanded}
      >
        <div className="flex items-center space-x-2">
          <span className="text-gray-300 font-medium">Folders</span>
          <span className="text-xs bg-gray-700 text-gray-400 px-2 py-0.5 rounded border border-gray-600">
            {directories.length}
          </span>
          {onToggleIncludeSubfolders && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onToggleIncludeSubfolders();
              }}
              className={`p-1.5 rounded-md border transition-all ${
                includeSubfolders
                  ? "bg-blue-600/20 border-blue-500/30 text-blue-700 dark:text-blue-400 hover:bg-blue-600/30"
                  : "bg-transparent border-transparent text-gray-500 hover:text-gray-300 hover:bg-gray-700/50"
              }`}
              title={
                includeSubfolders
                  ? "Including subfolders (Recursive)"
                  : "Direct folder only (Flat)"
              }
            >
              {includeSubfolders ? (
                <FolderTree className="w-3.5 h-3.5" />
              ) : (
                <Folder className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          {selectedFolders.size > 0 && onClearFolderSelection && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onClearFolderSelection();
              }}
              disabled={selectionDisabled}
              className={`p-1 rounded-full transition-colors ${
                selectionDisabled
                  ? "text-gray-600 cursor-not-allowed opacity-50"
                  : "text-gray-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-gray-700/50"
              }`}
              title={
                selectionDisabled
                  ? ALBUMS_FILTERS_DISABLED_HINT
                  : "Clear folder selection"
              }
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <ChevronDown
          className={`w-4 h-4 transform transition-transform ${isExpanded ? "rotate-180" : ""}`}
        />
      </div>
      {isExpanded && (
        <div className="px-4 pb-4">
          <ul className="space-y-1">
            {directories
              .filter((dir) => dir.isConnected !== false)
              .map((dir) => {
                const rootKey = makeNodeKey(dir.id, "");
                const isRootExpanded = expandedNodes.has(rootKey);
                const isRootLoading = loadingNodes.has(rootKey);
                const rootChildren = subfolderCache.get(rootKey) || [];
                const visibleRootChildren = rootChildren.filter(
                  (c) => !(excludedFolders && excludedFolders.has(normalizePath(c.path)))
                );
                const isRefreshing =
                  refreshingDirectories?.has(dir.id) ?? false;
                const isRootSelected = isFolderSelected
                  ? isFolderSelected(dir.path)
                  : false;

                const folderPref = folderPreferences.get(normalizePath(dir.path));
                const isScanEnabled = folderPref?.scanSubfolders ?? scanSubfolders;

                // Determine if we should show the expander
                // Show if loading, or if not yet loaded (not in cache), or if loaded and has children
                const hasSubfolders = isScanEnabled && (
                  isRootLoading ||
                  !subfolderCache.has(rootKey) ||
                  visibleRootChildren.length > 0
                );

                return (
                  <li key={dir.id}>
                    <div
                      className={`flex items-center justify-between p-2 rounded-md transition-colors relative ${
                        isRootSelected
                          ? "bg-blue-600/30 hover:bg-blue-600/40"
                          : dropTarget === dir.path
                            ? "bg-blue-500/40"
                            : "bg-gray-800 hover:bg-gray-700/50"
                      }`}
                      onContextMenu={(e) => handleContextMenu(e, dir.path)}
                      onDragOver={(e) => handleDragOver(e, dir.path)}
                      onDragLeave={handleDragLeave}
                      onDrop={(e) => handleDrop(e, dir.path, dir.id)}
                    >
                      <div className="flex items-center overflow-hidden flex-1">
                        {hasSubfolders ? (
                          <button
                            onClick={() =>
                              handleToggleNode(rootKey, dir.path, dir)
                            }
                            className="text-gray-400 hover:text-gray-300 transition-colors flex-shrink-0"
                            title={
                              isRootExpanded
                                ? "Hide subfolders"
                                : "Show subfolders"
                            }
                          >
                            <ChevronDown
                              className={`w-4 h-4 transition-transform ${isRootExpanded ? "rotate-0" : "-rotate-90"}`}
                            />
                          </button>
                        ) : (
                          <div className="w-4 h-4 ml-1 flex-shrink-0" /> // Spacer
                        )}

                        {folderPreferences.get(normalizePath(dir.path))?.emoji ? (
                          <span className="w-4 h-4 flex-shrink-0 ml-1 flex items-center justify-center text-sm">
                            {
                              folderPreferences.get(normalizePath(dir.path))
                                ?.emoji
                            }
                          </span>
                        ) : (
                          <FolderOpen
                            className="w-4 h-4 flex-shrink-0 ml-1 text-gray-400"
                          />
                        )}
                        <button
                          onClick={(e) => handleFolderClick(dir.path, e)}
                          className={`ml-2 text-sm truncate text-left transition-colors flex-1 ${
                            selectionDisabled
                              ? "text-gray-500 cursor-not-allowed"
                              : isRootSelected
                                ? "text-white"
                                : "text-gray-300 hover:text-gray-100"
                          }`}
                          title={
                            selectionDisabled
                              ? ALBUMS_FILTERS_DISABLED_HINT
                              : `Select folder: ${dir.path}`
                          }
                          aria-disabled={selectionDisabled || undefined}
                        >
                          {dir.name}
                        </button>
                      </div>
                      <div className="flex items-center space-x-1 flex-shrink-0">
                        <div className="flex items-center">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveEmojiPicker(
                                activeEmojiPicker === dir.path
                                  ? null
                                  : dir.path,
                              );
                            }}
                            className={`p-1.5 rounded transition-colors ${
                              activeEmojiPicker === dir.path
                                ? "text-blue-700 dark:text-blue-400 bg-gray-700/50"
                                : "text-gray-400 hover:text-gray-100 hover:bg-gray-700/50"
                            }`}
                            title="Set folder emoji"
                          >
                            <Smile className="w-4 h-4" />
                          </button>
                          {activeEmojiPicker === dir.path &&
                            renderEmojiPicker(dir.path)}
                        </div>


                        <button
                          onClick={() => {
                            onUpdateDirectory(dir.id);
                            // Also refresh subfolders
                            setSubfolderCache((prev) => {
                              const next = new Map(prev);
                              next.delete(rootKey);
                              return next;
                            });
                            void loadSubfolders(rootKey, dir.path, dir);
                          }}
                          disabled={isIndexing || isRefreshing}
                          className={`p-1.5 rounded transition-colors ${
                            isRefreshing
                              ? "text-blue-700 dark:text-blue-400"
                              : isIndexing
                                ? "text-gray-600 cursor-not-allowed"
                                : "text-gray-400 hover:text-gray-50 hover:bg-gray-700/50"
                          }`}
                          title={
                            isRefreshing
                              ? "Refreshing folder"
                              : isIndexing
                                ? "Cannot refresh during indexing"
                                : "Refresh folder"
                          }
                        >
                          <RotateCcw
                            className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`}
                          />
                        </button>
                      </div>
                    </div>

                    {isRootExpanded && hasSubfolders && (
                      <div className="ml-4 mt-1 space-y-1 border-l-2 border-gray-700 pl-2">
                        {isScanEnabled ? (
                          <>
                            <ul className="ml-3 space-y-1">
                              {isRootLoading ? (
                                <li className="text-xs text-gray-500 italic py-1">
                                  Loading subfolders...
                                </li>
                              ) : rootChildren.length > 0 ? (
                                renderSubfolderList(dir, rootKey)
                              ) : null}
                            </ul>
                          </>
                        ) : (
                          <div className="text-xs text-gray-500 italic py-1">
                            No subfolders (folder loaded without "Scan
                            Subfolders")
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
          </ul>
        </div>
      )}

      {/* Context Menu */}
      {renderContextMenuBlock()}
      {renderRenameDialog()}
    </div>
  );
}
