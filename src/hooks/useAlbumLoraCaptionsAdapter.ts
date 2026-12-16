import { useEffect, useMemo, useState } from 'react';
import { useSettingsStore } from '../store/useSettingsStore';
import { useAiModelFeaturesEnabled } from '../services/aiFeatureAccess';
import {
  ensureAlbumCaptionModel,
  generateAlbumCaptionFromFile,
  getAlbumCaptionModelState,
  releaseAlbumCaptionModel,
  useAlbumCaptionModelState,
} from '../services/albumCaptionService';
import { getTagModelOptions, type TagModelOption } from '../services/semanticSearchEngine';
import { hasVisionCapability } from '../utils/tagModelCapabilities';

/**
 * Structural mirror of the module's AlbumsLoraCaptionAdapter. Kept local so
 * the open app shell doesn't depend on the premium package's TypeScript
 * declarations (it is imported lazily everywhere else).
 */
export interface AlbumLoraCaptionAdapterImage {
  id: string;
  name?: string;
  fileType?: string;
  [key: string]: unknown;
}

export interface AlbumLoraCaptionAdapter {
  model: {
    available: boolean;
    modelId: string | null;
    label: string;
    reason?: string;
  };
  modelStatus: ReturnType<typeof useAlbumCaptionModelState>;
  loadModel: () => Promise<void>;
  generateCaption: (image: AlbumLoraCaptionAdapterImage) => Promise<string>;
  unloadModel: () => void;
  exportDataset: (
    albumName: string,
    entries: Array<{ image: AlbumLoraCaptionAdapterImage; caption: string }>,
    options?: { triggerWord?: string },
  ) => Promise<{
    canceled?: boolean;
    success?: boolean;
    folder?: string;
    exported?: number;
    errors?: string[];
    error?: string;
  }>;
  openFolder: (folder: string) => void;
}

/**
 * Build the host-side LoRA caption adapter shared by the Albums tab and a
 * popped-out Album window.
 *
 * The module owns caption storage and UI; only the host can read the selected
 * Auto-Tag model, run the vision engine, resolve image file paths and invoke
 * the Electron folder chooser/export IPC. `resolveImagePath` is the one
 * surface-specific piece: the main window resolves from the library store,
 * while a child window resolves from its snapshot's directory map.
 */
export function useAlbumLoraCaptionsAdapter(
  resolveImagePath: (image: AlbumLoraCaptionAdapterImage) => string,
): AlbumLoraCaptionAdapter {
  const aiTagModel = useSettingsStore((state) => state.aiTagModel);
  const aiModelFeaturesEnabled = useAiModelFeaturesEnabled();
  const captionModelStatus = useAlbumCaptionModelState();
  const [tagModelOptions, setTagModelOptions] = useState<TagModelOption[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    getTagModelOptions()
      .then((options) => {
        if (!cancelled) setTagModelOptions(options);
      })
      .catch(() => {
        if (!cancelled) setTagModelOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const captionModelOption = useMemo(() => {
    if (!tagModelOptions || tagModelOptions.length === 0) return null;
    return (
      tagModelOptions.find((option) => option.modelId === aiTagModel) ?? tagModelOptions[0]
    );
  }, [tagModelOptions, aiTagModel]);

  const captionModelInfo = useMemo(() => {
    if (!aiModelFeaturesEnabled) {
      return {
        available: false,
        modelId: null as string | null,
        label: '',
        reason:
          'AI model features are disabled — turn on AI features with a valid license in Settings → AI Intelligence.',
      };
    }
    if (tagModelOptions === null) {
      return {
        available: false,
        modelId: null as string | null,
        label: '',
        reason: 'Loading Auto-Tag models…',
      };
    }
    if (!captionModelOption) {
      return {
        available: false,
        modelId: null as string | null,
        label: '',
        reason: 'No Auto-Tag model catalog is available.',
      };
    }
    if (!hasVisionCapability(captionModelOption.capabilities)) {
      return {
        available: false,
        modelId: captionModelOption.modelId,
        label: captionModelOption.label,
        reason: `The selected Auto-Tag model (${captionModelOption.label}) has no vision capability. Select a vision-capable model in Settings → AI Intelligence (e.g. Gemma 4 E2B).`,
      };
    }
    return {
      available: true,
      modelId: captionModelOption.modelId,
      label: captionModelOption.label,
      reason: undefined,
    };
  }, [aiModelFeaturesEnabled, tagModelOptions, captionModelOption]);

  // Release a resident caption engine when the selected model / gate changes
  // so GPU memory isn't held by a model the user can no longer use.
  const captionModelId = captionModelInfo.available ? captionModelInfo.modelId : null;
  useEffect(() => {
    const loadedId = getAlbumCaptionModelState().modelId;
    if (loadedId && loadedId !== captionModelId) {
      releaseAlbumCaptionModel();
    }
  }, [captionModelId]);

  return useMemo(
    () => ({
      model: captionModelInfo,
      modelStatus: captionModelStatus,
      loadModel: async (): Promise<void> => {
        if (!captionModelInfo.available || !captionModelInfo.modelId) {
          throw new Error(captionModelInfo.reason || 'Caption generation is unavailable.');
        }
        await ensureAlbumCaptionModel(captionModelInfo.modelId);
      },
      generateCaption: async (image: AlbumLoraCaptionAdapterImage): Promise<string> => {
        if (!captionModelInfo.available || !captionModelInfo.modelId) {
          throw new Error(captionModelInfo.reason || 'Caption generation is unavailable.');
        }
        const sourcePath = resolveImagePath(image);
        if (!sourcePath) {
          throw new Error('Could not resolve the image file path.');
        }
        return generateAlbumCaptionFromFile(sourcePath, captionModelInfo.modelId, image.fileType);
      },
      unloadModel: () => releaseAlbumCaptionModel(),
      exportDataset: async (
        _albumName: string,
        entries: Array<{ image: AlbumLoraCaptionAdapterImage; caption: string }>,
        options?: { triggerWord?: string },
      ) => {
        if (!window.electronAPI?.exportLoraDataset) {
          return {
            success: false,
            canceled: false,
            error: 'Dataset export requires the desktop app.',
          };
        }
        const prefix = options?.triggerWord?.trim();
        const items: Array<{ sourcePath: string; fileName: string; caption: string }> = [];
        for (const entry of entries) {
          const caption = entry.caption.trim();
          if (!caption) continue;
          const sourcePath = resolveImagePath(entry.image);
          if (!sourcePath) continue;
          items.push({
            sourcePath,
            fileName:
              entry.image.name || sourcePath.split(/[/\\]/).pop() || 'image',
            caption: prefix ? `${prefix}, ${caption}` : caption,
          });
        }
        if (items.length === 0) {
          return { success: false, canceled: false, error: 'No exportable photos found.' };
        }
        return window.electronAPI.exportLoraDataset({ items });
      },
      openFolder: (folder: string) => {
        void window.electronAPI?.openDirectory?.(folder);
      },
    }),
    [captionModelInfo, captionModelStatus, resolveImagePath],
  );
}
