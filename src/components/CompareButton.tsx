import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Columns2 } from 'lucide-react';
import { type IndexedImage } from '../types';
import { useAiFeaturesEnabled } from '../services/aiFeatureAccess';
import {
  canOpenCompareWindow,
  isComparableImage,
  openCompareInNewWindow,
} from '../services/compareWindowService';

/**
 * The selection toolbar's "Compare" action.
 *
 * Visibility is the feature's own rule — exactly two images, both stills, and
 * both the same shape — decided by `canCompareImages` in the closed-source
 * module. The rule lives there rather than here so the button and the window
 * can never disagree about what is comparable. The module is loaded lazily:
 * a Library session that never selects a pair never pays for it, and an
 * open-source build (no module) resolves to null and renders nothing.
 */

type CanCompareImages = (images: readonly unknown[]) => boolean;

const loadCompareModule = import.meta.env.VITE_AI_FEATURES_AVAILABLE
  ? () => import('@ai-images-browser/ai-intelligence')
  : null;

interface CompareButtonProps {
  /** The selected images in display order (left, then right). */
  selectedImages: IndexedImage[];
  directories: { id: string; path: string }[];
}

const CompareButton: React.FC<CompareButtonProps> = ({ selectedImages, directories }) => {
  const aiFeaturesEnabled = useAiFeaturesEnabled();
  const [canCompare, setCanCompare] = useState<CanCompareImages | null>(null);

  useEffect(() => {
    if (!aiFeaturesEnabled || !loadCompareModule) return;

    let cancelled = false;
    void loadCompareModule()
      .then((module) => {
        const candidate = (module as { canCompareImages?: unknown }).canCompareImages;
        if (!cancelled && typeof candidate === 'function') {
          setCanCompare(() => candidate as CanCompareImages);
        }
      })
      .catch(() => {
        // The module failed to load: the action stays hidden.
      });

    return () => {
      cancelled = true;
    };
  }, [aiFeaturesEnabled]);

  const eligible = useMemo(() => {
    if (!aiFeaturesEnabled || !canCompare || !canOpenCompareWindow()) return false;
    if (selectedImages.length !== 2) return false;
    if (!selectedImages.every(isComparableImage)) return false;
    return canCompare(selectedImages);
  }, [aiFeaturesEnabled, canCompare, selectedImages]);

  const handleClick = useCallback(() => {
    void openCompareInNewWindow(selectedImages, directories).then((opened) => {
      if (!opened) {
        console.warn('[Compare] Could not open the compare window.');
      }
    });
  }, [selectedImages, directories]);

  if (!eligible) return null;

  return (
    <button
      type="button"
      onClick={handleClick}
      className="p-1.5 text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-gray-700 rounded transition-colors"
      title="Compare selected images (same aspect ratio)"
      aria-label="Compare selected images"
    >
      <Columns2 className="w-4 h-4" />
    </button>
  );
};

export default CompareButton;
