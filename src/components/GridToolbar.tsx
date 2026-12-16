import React, { useMemo } from 'react';
import {
  Star,
  Trash2,
  X,
  Merge,
  Unlink,
  Images
} from 'lucide-react';
import { useImageStore } from '../store/useImageStore';
import { type IndexedImage } from '../types';
import { useAiFeaturesEnabled } from '../services/aiFeatureAccess';
import { useHasActiveFilters } from '../hooks/useHasActiveFilters';

import ActiveFilters from './ActiveFilters';
import CompareButton from './CompareButton';

interface GridToolbarProps {

  selectedImages: Set<string>;
  images: IndexedImage[];
  directories: { id: string; path: string }[];
  onDeleteSelected: () => void;
  onClearSelection?: () => void;
  onMergeSelected?: () => void;
  isInStackView?: boolean;
  onUnmergeSelected?: () => void;
  /**
   * Premium "Add to Album" action. Absent when the module is unavailable or
   * no valid license is active — the button renders only when App can honor
   * it.
   */
  onAddToAlbum?: () => void;
  /**
   * When false, the active-filter pills are hidden and active filters alone
   * do not render the toolbar. Albums pass false: the sidebar filters are
   * disabled there, so filter chips would describe a narrowing this view
   * deliberately ignores.
   */
  showActiveFilters?: boolean;
}

const showNotification = (message: string, type: 'success' | 'error' = 'success') => {
  const notification = document.createElement('div');
  notification.className = `fixed top-[calc(var(--header-height,44px)+12px)] right-4 ${type === 'success' ? 'bg-green-600' : 'bg-red-600'} text-white px-4 py-2 rounded-lg shadow-lg z-50`;
  notification.textContent = message;
  document.body.appendChild(notification);
  setTimeout(() => {
    if (document.body.contains(notification)) {
      document.body.removeChild(notification);
    }
  }, 2000);
};

const GridToolbar: React.FC<GridToolbarProps> = ({
  selectedImages,
  images,
  directories,
  onDeleteSelected,
  onClearSelection,
  onMergeSelected,
  isInStackView = false,
  onUnmergeSelected,
  onAddToAlbum,
  showActiveFilters = true,
}) => {
  const toggleFavorite = useImageStore((state) => state.toggleFavorite);
  const allImages = useImageStore((state) => state.images);
  const aiFeaturesEnabled = useAiFeaturesEnabled();



  // ... (rest of the file)

  const selectedCount = selectedImages.size;
  // The selection is library-wide: it survives folder switches and sidebar
  // filters, so some selected images may not be in `images` (the list on
  // screen). Resolve the off-screen ones against the full library — otherwise
  // a pair picked across two folders loses its hidden half here and Compare
  // (which needs both images) is never offered.
  const selectedImagesList = useMemo(() => {
    const visibleSelected = images.filter(img => selectedImages.has(img.id));
    if (visibleSelected.length === selectedImages.size) {
      // All selected images are on screen: keep the current display order,
      // which is what left/right in the compare overlay is based on.
      return visibleSelected;
    }

    const byId = new Map<string, IndexedImage>();
    for (const img of allImages) byId.set(img.id, img);
    for (const img of images) if (!byId.has(img.id)) byId.set(img.id, img);

    // Selection order: an off-screen image has no position in the grid, and
    // this keeps left/right stable whichever folder is currently open.
    const resolved: IndexedImage[] = [];
    for (const id of selectedImages) {
      const img = byId.get(id);
      if (img) resolved.push(img);
    }
    return resolved;
  }, [allImages, images, selectedImages]);
  const firstSelectedImage = selectedImagesList[0];
  // Check if all selected images are favorites
  const allFavorites = selectedImagesList.length > 0 && selectedImagesList.every(img => img.isFavorite);

  // Determine whether the merge button should be shown.
  // It appears when 2+ items are selected unless they all already belong
  // to the exact same similarityGroupId / stackGroupId (i.e. already merged).
  const showMergeButton = useMemo(() => {
    if (!aiFeaturesEnabled) return false;
    if (selectedCount < 2 || !onMergeSelected) return false;

    // Collect group IDs present among selected images.  An undefined /
    // missing group ID means the image is standalone.
    const groupIds = new Set<string | undefined>();
    for (const img of selectedImagesList) {
      const gid = img.similarityGroupId || img.stackGroupId;
      groupIds.add(gid);
    }

    // Hide only when every selected image shares the SAME defined group
    // (already merged into one stack).  All other cases — standalone
    // images, mixed groups, stacks + images — show the button.
    if (groupIds.size === 1 && !groupIds.has(undefined)) return false;

    return true;
  }, [aiFeaturesEnabled, selectedCount, onMergeSelected, selectedImagesList]);

  // Determine whether the unmerge button should be shown.
  // It appears when viewing a stack drill-down and at least one image is selected.
  const showUnmergeButton = useMemo(() => {
    if (!aiFeaturesEnabled) return false;
    if (!isInStackView || !onUnmergeSelected) return false;
    return selectedCount >= 1;
  }, [aiFeaturesEnabled, isInStackView, onUnmergeSelected, selectedCount]);


  const handleToggleFavorites = () => {
    selectedImagesList.forEach(img => toggleFavorite(img.id));
  };



  // "Is anything narrowing the grid?" — shared with ActiveFilters, which
  // renders the pills. This gates the whole toolbar, so it has to know about
  // every filter kind (base models included) or the pills unmount with it.
  const hasActiveFilters = useHasActiveFilters();
  const showFilterPills = showActiveFilters && hasActiveFilters;

  if (selectedCount === 0 && !showFilterPills) {
    return null;
  }

  return (
    <div 
      className="flex items-center gap-2 h-full min-w-0"
      style={{ WebkitAppRegion: 'no-drag' } as any}
    >
      {/* Selection Context Toolbar - Centered or justified as needed */}
      <div className="flex items-center gap-1 flex-1 overflow-hidden">
          {selectedCount > 0 && (
            <>
              <div className="flex items-center gap-1.5 mr-2">
                <span className="text-[11px] text-gray-400 whitespace-nowrap">{selectedCount} selected</span>
                <button
                  onClick={onClearSelection}
                  className="p-0.5 text-gray-400 hover:text-gray-50 hover:bg-gray-700 rounded-full transition-colors flex-shrink-0"
                  title="Deselect All"
                  aria-label="Deselect All"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>







              {/* Favorites */}
              <button
                onClick={handleToggleFavorites}
                className={`p-1.5 rounded transition-colors ${
                  allFavorites
                    ? 'text-yellow-600 dark:text-yellow-400 hover:text-yellow-500 dark:hover:text-yellow-300 hover:bg-gray-700'
                    : 'text-gray-400 hover:text-yellow-600 dark:hover:text-yellow-400 hover:bg-gray-700'
                }`}
                title={allFavorites ? 'Remove from Favorites' : 'Add to Favorites'}
              >
                <Star className={`w-4 h-4 ${allFavorites ? 'fill-current' : ''}`} />
              </button>



              {/* Add to Album — premium, so the handler is only supplied when
                  the module and license are both present. */}
              {onAddToAlbum && (
                <button
                  onClick={onAddToAlbum}
                  className="p-1.5 text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-gray-700 rounded transition-colors"
                  title="Add selected images to an album"
                  aria-label="Add selected images to an album"
                >
                  <Images className="w-4 h-4" />
                </button>
              )}

              {/* Compare — premium. The component self-gates on module,
                  license and the module's two-images-same-shape rule, so it
                  renders nothing until a pair is actually comparable. */}
              {selectedCount === 2 && (
                <CompareButton
                  selectedImages={selectedImagesList}
                  directories={directories}
                />
              )}

              {/* Divider */}
              <div className="w-px h-4 bg-gray-700 mx-1" />

              {/* Delete */}
              <button
                onClick={onDeleteSelected}
                className="p-1.5 text-gray-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-gray-700 rounded transition-colors"
                title="Delete Selected"
              >
                <Trash2 className="w-4 h-4" />
              </button>

              {/* Merge into Stack */}
              {showMergeButton && (
                <button
                  onClick={onMergeSelected}
                  className="p-1.5 text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-gray-700 rounded transition-colors"
                  title="Merge selected images and/or stacks"
                >
                  <Merge className="w-4 h-4" />
                </button>
              )}

              {/* Unmerge from Stack */}
              {showUnmergeButton && (
                <button
                  onClick={onUnmergeSelected}
                  className="p-1.5 text-gray-400 hover:text-amber-600 dark:hover:text-amber-400 hover:bg-gray-700 rounded transition-colors"
                  title="Remove selected images from this stack"
                >
                  <Unlink className="w-4 h-4" />
                </button>
              )}

              {/* Divider between selection tools and filters if both exist */}
              {showFilterPills && <div className="w-px h-6 bg-gray-600 mx-2 flex-shrink-0" />}
            </>
          )}

          {/* Active Filters */}
          {showFilterPills && (
            <div className="flex-1 min-w-0">
               <ActiveFilters />
            </div>
          )}
      </div>
    </div>
  );
};

export default GridToolbar;
