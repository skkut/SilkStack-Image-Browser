import React from 'react';
import type { IndexedImage } from '../types';
import { safeLazy } from '../utils/safeLazy';
import { useAiFeaturesEnabled } from '../services/aiFeatureAccess';

const ImageAlbumsSectionInner = import.meta.env.VITE_AI_FEATURES_AVAILABLE
  ? safeLazy(
      () => import('@ai-images-browser/ai-intelligence'),
      'ImageAlbumsSection',
      (mod) => (mod as any).ImageAlbumsSection,
    )
  : null;

export interface ImageAlbumsSectionWrapperProps {
  image: Pick<IndexedImage, 'id' | 'name' | 'directoryId'>;
}

/**
 * Premium album membership for the viewer's "Tags & Albums" group.
 *
 * The module owns the UI and talks to the album database directly, so this
 * works in the in-app modal and in a popped-out viewer window alike. Without
 * a license (or without the module) it renders nothing, leaving the Tags group
 * exactly as it was.
 */
const ImageAlbumsSectionWrapper: React.FC<ImageAlbumsSectionWrapperProps> = ({ image }) => {
  const aiFeaturesEnabled = useAiFeaturesEnabled();

  if (!aiFeaturesEnabled || !ImageAlbumsSectionInner) {
    return null;
  }

  const Inner = ImageAlbumsSectionInner;

  return (
    <Inner
      imageId={image.id}
      imageName={image.name}
      directoryId={image.directoryId}
    />
  );
};

export default ImageAlbumsSectionWrapper;
