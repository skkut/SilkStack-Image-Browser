import React, { useMemo, useState } from 'react';
import { Box, Boxes } from 'lucide-react';
import { useImageStore } from '../store/useImageStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { IndexedImage } from '../types';
import { baseModelForImage } from '../services/baseModelTable';
import ModelCard, { type ModelCardKind } from './ModelCard';
import Footer from './Footer';

interface ModelEntry {
  name: string;
  /** Which dimension this entry groups by — see `ModelCardKind`. */
  kind: ModelCardKind;
  images: IndexedImage[];
  count: number;
}

/** One base-model section of the grouped Models grid. */
interface ModelGroup {
  /** The resolved base model every card under it belongs to; `null` for the
   *  trailing group of cards the lookup could not answer. */
  baseModel: string | null;
  /** What the section heading shows. */
  label: string;
  /** Images in the group — the base-model card's count, kept for ordering
   *  even when that card is hidden for a single-checkpoint group. */
  imageCount: number;
  /** The base-model card first (when the group earns one), then checkpoints. */
  cards: ModelEntry[];
}

const UNKNOWN_BASE_MODEL_LABEL = 'Unknown base model';

const sortCardsByCountThenName = (cards: ModelEntry[]): ModelEntry[] =>
  cards.sort((a, b) => {
    const countDiff = b.count - a.count;
    if (countDiff !== 0) return countDiff;
    return a.name.localeCompare(b.name);
  });

/**
 * Re-buckets the flat entries under the base model their *images* resolve to.
 *
 * A card is placed by the images it shows, not by its own name: a checkpoint
 * used on images of two architectures (a renamed file, a mixed folder) appears
 * in both groups, each card carrying only its group's images. The base-model
 * card yields to its group's heading when there is only one checkpoint under
 * it — the heading already names the base model, so the card would just repeat
 * it — and when it is shown, it leads. Sort order alone cannot put it first
 * (in a one-image group its count ties with the checkpoint's), so it is placed
 * explicitly. Everything the lookup cannot answer, the '(no model)' entry
 * included, lands in one trailing group rather than disappearing when
 * grouping is switched on.
 */
const groupEntriesByBaseModel = (entries: ModelEntry[]): ModelGroup[] => {
  const groups = new Map<string | null, ModelGroup>();

  for (const entry of entries) {
    // Cheap despite the repeated calls: `baseModelForImage` is memoized per
    // distinct checkpoint (hash + name), not per image, so every image of the
    // same checkpoint is a flat lookup.
    const buckets = new Map<string | null, IndexedImage[]>();
    for (const image of entry.images) {
      const baseModel = baseModelForImage(image) || null;
      const bucket = buckets.get(baseModel);
      if (bucket) bucket.push(image);
      else buckets.set(baseModel, [image]);
    }

    for (const [baseModel, images] of buckets) {
      let group = groups.get(baseModel);
      if (!group) {
        group = { baseModel, label: baseModel ?? UNKNOWN_BASE_MODEL_LABEL, imageCount: 0, cards: [] };
        groups.set(baseModel, group);
      }
      // `entry.images` is already newest-first, so each bucket keeps that
      // order; the count is the group's own slice, not the card's library-wide
      // total.
      group.cards.push({ ...entry, images, count: images.length });
    }
  }

  const withBaseCardFirst = Array.from(groups.values())
    .map((group) => {
      const baseCard = group.cards.find((card) => card.kind === 'baseModel');
      const rest = sortCardsByCountThenName(group.cards.filter((card) => card !== baseCard));
      // The base-model card earns its place only when the group holds more
      // than one checkpoint: with one, the section heading already says the
      // base model and the card would be a second copy of the same fact.
      const showBaseCard = !!baseCard && rest.length > 1;
      return {
        ...group,
        imageCount: baseCard?.count ?? 0,
        cards: showBaseCard && baseCard ? [baseCard, ...rest] : rest,
      };
    })
    .filter((group) => group.cards.length > 0);

  // Groups follow the same count-then-name rule as the flat grid. The
  // base-model card aggregates every image of its group, so its count is the
  // group's total — even when the card itself is hidden above. The unknown
  // group is pinned last by contract.
  const known = withBaseCardFirst
    .filter((group) => group.baseModel !== null)
    .sort((a, b) => {
      const countDiff = b.imageCount - a.imageCount;
      if (countDiff !== 0) return countDiff;
      return a.label.localeCompare(b.label);
    });
  const unknown = withBaseCardFirst.filter((group) => group.baseModel === null);

  return [...known, ...unknown];
};

interface ModelViewProps {
  onModelSelect: (modelName: string) => void;
  onBaseModelSelect: (baseModel: string) => void;
}


export const ModelView: React.FC<ModelViewProps> = ({ onModelSelect, onBaseModelSelect }) => {
  const images = useImageStore((state) => state.images); // Use all images, not filtered ones
  const filteredImages = useImageStore((state) => state.filteredImages); // For footer stats
  const selectionTotalImages = useImageStore((state) => state.selectionTotalImages);
  const selectionDirectoryCount = useImageStore((state) => state.selectionDirectoryCount);
  const enrichmentProgress = useImageStore((state) => state.enrichmentProgress);

  // Read, not just subscribed to: the offline checkpoint table is resolved
  // asynchronously and lives outside the store (services/baseModelTable, keyed
  // by checkpoint rather than by image), so the entries memo has to recompute
  // when a resolution lands — its inputs are all unchanged at that point.
  const baseModelTableVersion = useImageStore((state) => state.baseModelTableVersion);

  const imageSize = useSettingsStore((state) => state.viewZoomLevels.model);
  const { viewMode, toggleViewMode } = useSettingsStore();

  // Persisted view preference: grouping is a layout choice for this tab, so it
  // survives tab switches and restarts like the zoom level beside it.
  const groupByBaseModel = useSettingsStore((state) => state.modelViewGroupByBaseModel);
  const setGroupByBaseModel = useSettingsStore((state) => state.setModelViewGroupByBaseModel);

  const [sortBy] = useState<'count' | 'name'>('count');

  const directories = useImageStore((state) => state.directories);

  // Extract models and group images
  const modelEntries = useMemo(() => {
    const models = new Map<string, IndexedImage[]>();
    const baseModels = new Map<string, IndexedImage[]>();

    // Identify disconnected directories
    const disconnectedDirIds = new Set(
      directories.filter(d => d.isConnected === false).map(d => d.id)
    );

    const noModelImages: IndexedImage[] = [];

    filteredImages.forEach(image => {
      // Skip images from disconnected directories
      if (disconnectedDirIds.has(image.directoryId)) {
        return;
      }

      const validModels = (image.models ?? []).filter(Boolean);
      if (validModels.length > 0) {
        validModels.forEach(modelName => {
          if (!models.has(modelName)) {
            models.set(modelName, []);
          }
          models.get(modelName)?.push(image);
        });
      } else {
        // Images with no model metadata are grouped under the blank entry
        noModelImages.push(image);
      }

      // Resolved per checkpoint, so this reads through the table rather than
      // off the image. A falsy result is the '' sentinel — images whose
      // checkpoint the lookup cannot answer — and those get no card.
      const baseModel = baseModelForImage(image);
      if (baseModel) {
        if (!baseModels.has(baseModel)) {
          baseModels.set(baseModel, []);
        }
        baseModels.get(baseModel)?.push(image);
      }
    });

    // Built from the two maps separately, never by looking the name up again:
    // a checkpoint and a base model may share a name, and inferring the kind
    // from the name would then label both as checkpoints and hand React the
    // same key twice.
    const toEntry = (kind: ModelCardKind) => ([name, groupedImages]: [string, IndexedImage[]]): ModelEntry => ({
      name,
      kind,
      images: groupedImages.sort((a, b) => b.lastModified - a.lastModified), // Sort images by newest first
      count: groupedImages.length
    });

    const entries: ModelEntry[] = [
      ...Array.from(models.entries()).map(toEntry('model')),
      ...Array.from(baseModels.entries()).map(toEntry('baseModel')),
    ];

    // Sort models
    const sorted = entries.sort((a, b) => {
      if (sortBy === 'count') {
        const countDiff = b.count - a.count;
        if (countDiff !== 0) return countDiff;
      }
      return a.name.localeCompare(b.name);
    });

    // Blank-model entry at the end; blank name acts as the 'no model' sentinel
    if (noModelImages.length > 0) {
      sorted.push({
        name: '',
        kind: 'model',
        images: noModelImages.sort((a, b) => b.lastModified - a.lastModified),
        count: noModelImages.length
      });
    }

    // `baseModelTableVersion` is belt-and-braces today: the store's own table
    // subscription re-filters and so hands over a fresh `filteredImages` in the
    // same update. It is listed because the version is the contract the store
    // documents for memoized derivations ("a version bump for anything
    // memoized on it"), so this survives `filterAndSort` ever being optimized
    // to preserve array identity — which would otherwise strand these cards.
    return sorted;
  }, [filteredImages, directories, sortBy, baseModelTableVersion]);

  // Built only while the toggle is on: grouping walks every card's images, and
  // the flat grid must keep its current cost for users who never opt in.
  const modelGroups = useMemo(
    () => (groupByBaseModel ? groupEntriesByBaseModel(modelEntries) : []),
    [modelEntries, groupByBaseModel],
  );

  // The blank entry counts as a checkpoint card, as it always has; base model
  // cards are reported separately so the two dimensions stay legible.
  const checkpointCount = modelEntries.filter((entry) => entry.kind === 'model').length;
  const baseModelCount = modelEntries.length - checkpointCount;

  const gridTemplateColumns = `repeat(auto-fill, minmax(${Math.min(350, Math.max(250, imageSize))}px, 1fr))`;

  const renderCard = (entry: ModelEntry) => (
    <ModelCard
      key={`${entry.kind}-${entry.name}`}
      modelName={entry.name}
      images={entry.images}
      imageCount={entry.count}
      kind={entry.kind}
      onClick={() => (
        entry.kind === 'baseModel'
          ? onBaseModelSelect(entry.name)
          : onModelSelect(entry.name)
      )}
    />
  );

  return (
    <section className="flex flex-col h-full min-h-0 pt-3">
      <div className="flex-1 min-h-0 overflow-auto pl-3 pr-2">
        {modelEntries.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center text-gray-400">
            <div className="w-14 h-14 rounded-full bg-gray-800/60 flex items-center justify-center mb-3">
              <Box className="w-6 h-6" />
            </div>
            <h3 className="text-sm font-semibold text-gray-200">No models found</h3>
            <p className="text-xs max-w-md mt-2">
              Index images containing metadata to see models here.
            </p>
          </div>
        ) : groupByBaseModel ? (
          <div className="flex flex-col gap-7 pb-1">
            {modelGroups.map((group) => (
              <section key={group.baseModel ?? '__unknown__'} aria-label={group.label}>
                <div className="flex items-center gap-2 mb-3 pr-1">
                  {group.baseModel ? (
                    <Boxes className="w-4 h-4 shrink-0 text-indigo-700 dark:text-indigo-400" />
                  ) : (
                    <Box className="w-4 h-4 shrink-0 text-gray-500" />
                  )}
                  <h3
                    className="text-sm font-semibold text-gray-200 truncate"
                    title={group.label}
                  >
                    {group.label}
                  </h3>
                  <div className="h-px flex-1 bg-gray-800/80" />
                </div>
                <div className="grid gap-4" style={{ gridTemplateColumns }}>
                  {group.cards.map(renderCard)}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="grid gap-4" style={{ gridTemplateColumns }}>
            {modelEntries.map(renderCard)}
          </div>
        )}
      </div>

      <Footer
        viewMode={viewMode}
        onViewModeChange={toggleViewMode}
        filteredCount={filteredImages.length}
        totalCount={selectionTotalImages}
        enrichmentProgress={enrichmentProgress}
        groupByBaseModel={
          modelEntries.length > 0
            ? { checked: groupByBaseModel, onChange: setGroupByBaseModel }
            : undefined
        }
        customText={
          baseModelCount > 0
            ? `Showing ${checkpointCount} models · ${baseModelCount} base models`
            : `Showing ${checkpointCount} models`
        }
      />
    </section>
  );
};

