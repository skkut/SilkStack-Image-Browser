import { useMemo } from 'react';
import { IndexedImage, ImageStack, StackSubGroup, StackGroupByDimension, LoRAInfo, SortOrder } from '../types';
import { useImageStore } from '../store/useImageStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { useAiFeaturesEnabled } from '../services/aiFeatureAccess';
import { resolveStackGroupKey } from '../utils/stackGroupKey';

// ── Simple hash for sub-group display keys ──────────────────────────────
// Used only as React key identifiers for StackSubGroup objects in the UI.
// Does not need to match the FNV-1a hash from the stacking engine —
// these hashes are display-only, not computational.
function simpleHash(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(16).padStart(8, '0');
}

interface UseImageStackingResult {
  stackedItems: (IndexedImage | ImageStack)[];
  isStackingEnabled: boolean;
}

// ── Sorting helpers ────────────────────────────────────────────────────

type StackItem = IndexedImage | ImageStack;

const getRepImage = (item: StackItem): IndexedImage =>
  'coverImage' in item ? item.coverImage : item;

/** Check if an item (stack or single image) has any favorited images. */
const isItemStarred = (item: StackItem): boolean => {
  if ('coverImage' in item) {
    // ImageStack: check all images in the stack, not just the cover
    return item.images.some(img => img.isFavorite);
  }
  // IndexedImage
  return item.isFavorite || false;
};

/**
 * Number of images an item represents — a stack's count, or 1 for a
 * singleton. ImageGrid passes a MIXED array of both (when stacking is on),
 * so this must never return undefined: NaN comparisons would leave the
 * order undefined.
 */
const getItemCount = (item: StackItem): number =>
  'coverImage' in item ? item.count : 1;

const compareById = (x: IndexedImage, y: IndexedImage) => x.id.localeCompare(y.id);

const compareByNameAsc = (x: IndexedImage, y: IndexedImage) => {
  const c = (x.name || '').localeCompare(y.name || '');
  return c !== 0 ? c : compareById(x, y);
};

// Simple string hash function (mirrors filterAndSort in useImageStore)
const stringHash = (str: string) => {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return hash;
};

// Hash with seed mixed in non-linearly at each step.
// DJB2 is purely linear — appending/prepending the seed doesn't change relative
// ordering for same-length IDs. XOR-ing the seed into each iteration makes the
// hash non-separable so different seeds actually reorder the images.
const hashWithSeed = (str: string, seed: number): number => {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash = (hash ^ seed) | 0;
  }
  return hash;
};

/**
 * Compare two images under the view's sort order.
 *
 * This is the single ordering rule for image-level sorting, shared by the
 * stack list (`sortItems`, via each item's representative image) and by the
 * images *inside* an opened stack (`buildSubGroups`). Keeping one comparator
 * is what stops the drill-down from showing an order the sort box does not
 * claim.
 */
const compareImagesForSortOrder = (
  imgA: IndexedImage,
  imgB: IndexedImage,
  sortOrder: SortOrder,
  randomSeed?: number
): number => {
  // 'relevance' (semantic-only): the caller's array is already in the merge's
  // score order — keep it. A 0 comparator + the ES2019 stable sort leaves the
  // incoming order untouched.
  if (sortOrder === 'relevance') return 0;
  if (sortOrder === 'asc') return compareByNameAsc(imgA, imgB);
  if (sortOrder === 'desc') {
    const c = (imgB.name || '').localeCompare(imgA.name || '');
    return c !== 0 ? c : compareById(imgA, imgB);
  }
  if (sortOrder === 'date-asc') {
    const c = (imgA.lastModified || 0) - (imgB.lastModified || 0);
    return c !== 0 ? c : compareByNameAsc(imgA, imgB);
  }
  if (sortOrder === 'date-desc') {
    const c = (imgB.lastModified || 0) - (imgA.lastModified || 0);
    return c !== 0 ? c : compareByNameAsc(imgA, imgB);
  }
  if (sortOrder === 'random') {
    const seed = randomSeed || 0;
    const hashA = hashWithSeed(imgA.id, seed);
    const hashB = hashWithSeed(imgB.id, seed);
    if (hashA !== hashB) return hashA - hashB;
    return compareById(imgA, imgB);
  }
  // Stack-size sorts (Stacks view only) compare cards, not images. Inside a
  // stack every item is a single image, so there is no size to compare and the
  // internal default — newest first — is the honest order. This mirrors the
  // store's own fallback for these sorts outside the Stacks view.
  const c = (imgB.lastModified || 0) - (imgA.lastModified || 0);
  return c !== 0 ? c : compareByNameAsc(imgA, imgB);
};

/**
 * Sort a stack's member images by the view's sort order, with the
 * starred-first preference applied first (skipped for 'relevance', exactly as
 * the library grid skips it in semantic mode).
 */
const sortImagesForView = (
  images: IndexedImage[],
  displayStarredFirst: boolean,
  sortOrder: SortOrder,
  randomSeed?: number
): IndexedImage[] => {
  if (sortOrder === 'relevance') return [...images];
  return [...images].sort((a, b) => {
    if (displayStarredFirst) {
      if (a.isFavorite && !b.isFavorite) return -1;
      if (!a.isFavorite && b.isFavorite) return 1;
    }
    return compareImagesForSortOrder(a, b, sortOrder, randomSeed);
  });
};

const sortItems = (
  items: StackItem[],
  sortOrder: SortOrder,
  displayStarredFirst: boolean,
  randomSeed?: number
): StackItem[] => {
  return [...items].sort((a, b) => {
    const imgA = getRepImage(a);
    const imgB = getRepImage(b);

    // 'relevance' (semantic-only): the store already delivered the merge's
    // score order — keep it. A 0 comparator + the ES2019 stable sort leaves
    // the incoming order untouched. Starred-first is likewise skipped to
    // match the library grid, which shows pure score order in semantic mode.
    if (sortOrder === 'relevance') return 0;

    if (displayStarredFirst) {
      const favA = isItemStarred(a);
      const favB = isItemStarred(b);
      if (favA && !favB) return -1;
      if (!favA && favB) return 1;
    }

    // Stack-size sorts (Stacks view only). Stacks always hold >= 2 images
    // (size-1 groups are emitted as singletons), so "fewest" starts at 2.
    // Equal sizes tie-break by cover name — the input array's order comes
    // from Map iteration, so returning 0 here would leave it arbitrary.
    if (sortOrder === 'stack-desc') {
      const c = getItemCount(b) - getItemCount(a);
      return c !== 0 ? c : compareByNameAsc(imgA, imgB);
    }
    if (sortOrder === 'stack-asc') {
      const c = getItemCount(a) - getItemCount(b);
      return c !== 0 ? c : compareByNameAsc(imgA, imgB);
    }
    return compareImagesForSortOrder(imgA, imgB, sortOrder, randomSeed);
  });
};

// ── Dimension resolvers ────────────────────────────────────────────────

function resolvePrompt(image: IndexedImage): string {
  return image.prompt
    || image.metadata?.normalizedMetadata?.prompt
    || image.metadata?.positive_prompt
    || '';
}

function resolveModel(image: IndexedImage): string {
  return image.models?.[0]
    || image.metadata?.normalizedMetadata?.model
    || (image.metadata as any)?.model
    || '';
}

function resolveLoras(image: IndexedImage): string {
  const loras: (string | LoRAInfo)[] = image.loras
    || image.metadata?.normalizedMetadata?.loras
    || (image.metadata as any)?.loras
    || [];
  if (!loras.length) return '';
  return loras
    .map(l => typeof l === 'string' ? l : (l.name || l.model_name || ''))
    .filter(Boolean)
    .sort()
    .join(', ');
}

// ── Sub-group construction ─────────────────────────────────────────────

/**
 * Delimiter used in compound grouping keys. Must not appear in model names,
 * prompt text, or LoRA identifiers.
 */
const KEY_DELIMITER = '|||';

/**
 * Build a compound grouping key from the selected dimensions.
 * Each dimension contributes its normalized value; empty values fall back
 * to a sentinel so images with missing metadata still group together.
 */
function buildGroupKey(image: IndexedImage, dimensions: StackGroupByDimension[]): string {
  return dimensions.map(dim => {
    switch (dim) {
      case 'model': {
        const val = resolveModel(image);
        return val.toLowerCase().trim() || '(no model)';
      }
      case 'prompt': {
        const val = resolvePrompt(image);
        return val.toLowerCase().replace(/[\s\r\n]+/g, ' ').trim() || '(no prompt)';
      }
      case 'loras': {
        const val = resolveLoras(image);
        return val.toLowerCase().replace(/[\s\r\n]+/g, ' ').trim() || '(no loras)';
      }
      default:
        return '';
    }
  }).join(KEY_DELIMITER);
}

/**
 * Build a human-readable label from the selected dimensions for a
 * representative image in a sub-group.
 *
 * For a single dimension the value is returned directly (the heading already
 * identifies the dimension). For multiple dimensions each value is prefixed
 * with its dimension name on its own line, so it's clear which value belongs
 * to which dimension.
 */
function buildGroupLabel(image: IndexedImage, dimensions: StackGroupByDimension[]): string {
  if (dimensions.length === 0) return 'All images';

  if (dimensions.length === 1) {
    // Single dimension — heading already identifies it, just return the value.
    const dim = dimensions[0];
    switch (dim) {
      case 'model':   return resolveModel(image).trim() || '(no model)';
      case 'prompt':  return resolvePrompt(image).trim() || '(no prompt)';
      case 'loras':   return resolveLoras(image).trim() || '(no loras)';
      default:        return '';
    }
  }

  // Multiple dimensions — label each value with its dimension on a separate line.
  const pairs = dimensions.map(dim => {
    switch (dim) {
      case 'model':
        return `Model: ${resolveModel(image).trim() || '(no model)'}`;
      case 'prompt':
        return `Prompt: ${resolvePrompt(image).trim() || '(no prompt)'}`;
      case 'loras':
        return `Loras: ${resolveLoras(image).trim() || '(no loras)'}`;
      default:
        return '';
    }
  }).filter(Boolean);

  return pairs.join('\n');
}

/**
 * Build sub-groups within a set of images, grouped by the given dimensions.
 *
 * When `dimensions` is `['prompt']` (the default), behaviour is identical to
 * the original prompt-only grouping. Pass `['model']`, `['loras']`, or any
 * combination like `['model', 'prompt']` for compound grouping.
 *
 * `sortOrder` is the top bar's active sort. It is honored *inside* each
 * sub-group and across the sub-group panels (each panel is ordered by its
 * first card), so an open stack reorders exactly like the library grid when
 * the user changes the sort. The `date-desc` default keeps the historical
 * stack-internal order for any caller that does not supply a view sort.
 */
function buildSubGroups(
  images: IndexedImage[],
  displayStarredFirst: boolean,
  dimensions: StackGroupByDimension[] = ['prompt'],
  sortOrder: SortOrder = 'date-desc',
  randomSeed?: number,
): StackSubGroup[] {
  // When no dimensions are selected, collapse everything into a single group.
  if (dimensions.length === 0) {
    const sorted = sortImagesForView(images, displayStarredFirst, sortOrder, randomSeed);
    return [{
      promptHash: simpleHash('__all__'),
      prompt: '',
      label: '',
      groupKey: '__all__',
      dimensions: [],  // Empty array = no grouping; signals flat grid display
      imageIds: sorted.map(img => img.id),
      coverImageId: sorted[0]?.id || '',
      size: sorted.length,
    }];
  }

  const byKey = new Map<string, IndexedImage[]>();

  for (const img of images) {
    const key = buildGroupKey(img, dimensions);
    const group = byKey.get(key);
    if (group) {
      group.push(img);
    } else {
      byKey.set(key, [img]);
    }
  }

  interface SubGroupWithLead {
    sg: StackSubGroup;
    leadImage: IndexedImage;
  }

  const subGroupItems: SubGroupWithLead[] = [];

  for (const [groupKey, sgImages] of byKey) {
    const sorted = sortImagesForView(sgImages, displayStarredFirst, sortOrder, randomSeed);
    const repImage = sorted[0];
    const label = buildGroupLabel(repImage, dimensions);
    // Set prompt to the label so the external SimilarityStackExpandedView
    // component displays the correct header regardless of grouping dimensions.
    const prompt = label;

    // Build structured dimension data for separate heading display.
    const dimensionData = dimensions.length > 0 ? dimensions.map(dim => {
      switch (dim) {
        case 'model':
          return { label: 'Model', value: resolveModel(repImage).trim() || '(no model)' };
        case 'prompt':
          return { label: 'Prompt', value: resolvePrompt(repImage).trim() || '(no prompt)' };
        case 'loras':
          return { label: 'Loras', value: resolveLoras(repImage).trim() || '(no loras)' };
        default:
          return { label: dim, value: '' };
      }
    }) : undefined;

    subGroupItems.push({
      sg: {
        promptHash: simpleHash(groupKey),
        prompt,
        label,
        groupKey,
        dimensions: dimensionData,
        imageIds: sorted.map(img => img.id),
        coverImageId: repImage.id,
        size: sorted.length,
      },
      leadImage: repImage,
    });
  }

  // Order the panels by their first card, so the drill-down reads in the
  // chosen order from top to bottom. Starred panels still lead (matching the
  // old behaviour and the grid's starred-first preference); 'relevance' is
  // the exception — it keeps the first-seen (score) order like everywhere
  // else. Ties fall back to size then label, the pre-existing rule.
  subGroupItems.sort((a, b) => {
    if (sortOrder === 'relevance') return 0;
    if (displayStarredFirst) {
      if (a.leadImage.isFavorite && !b.leadImage.isFavorite) return -1;
      if (!a.leadImage.isFavorite && b.leadImage.isFavorite) return 1;
    }
    const c = compareImagesForSortOrder(a.leadImage, b.leadImage, sortOrder, randomSeed);
    return c !== 0
      ? c
      : b.sg.size - a.sg.size || a.sg.label.localeCompare(b.sg.label);
  });

  return subGroupItems.map(item => item.sg);
}

// Re-export for use in expanded-view wrappers that need to recompute
// sub-groups when the user changes grouping dimensions at drill-down time.
export { buildSubGroups, resolvePrompt, resolveModel, resolveLoras };

// ── Grouping strategies ────────────────────────────────────────────────

/**
 * Group images by similarityGroupId or stackGroupId (fast, O(n)).
 * Used when annotations have been loaded and stackGroupId is available.
 */
function groupByAnnotation(
  images: IndexedImage[],
  displayStarredFirst: boolean,
  sortOrder: SortOrder,
  randomSeed?: number,
): StackItem[] {
  const stackGroups = new Map<string, IndexedImage[]>();
  const ungrouped: IndexedImage[] = [];

  for (const img of images) {
    const key = resolveStackGroupKey(img);
    if (key) {
      const group = stackGroups.get(key);
      if (group) {
        group.push(img);
      } else {
        stackGroups.set(key, [img]);
      }
    } else {
      ungrouped.push(img);
    }
  }

  const result: StackItem[] = [];

  for (const [groupKey, groupImages] of stackGroups) {
    // The cover is the stack's face, not a view ordering: it stays the newest
    // (starred-first) member as it always has, even when the member list below
    // follows a different sort.
    const coverImage = [...groupImages].sort((a, b) => {
      // When starred-first is enabled, favorited images come first within the stack
      if (displayStarredFirst) {
        if (a.isFavorite && !b.isFavorite) return -1;
        if (!a.isFavorite && b.isFavorite) return 1;
      }
      // Then by lastModified descending (newest first)
      return (b.lastModified || 0) - (a.lastModified || 0);
    })[0];

    // Member order follows the view's sort so the drill-down — which receives
    // this list — honors the sort box. 'relevance' keeps the score order the
    // caller was handed; sorting by date here is what used to erase it.
    const sorted = sortImagesForView(groupImages, displayStarredFirst, sortOrder, randomSeed);

    if (sorted.length === 1) {
      result.push(sorted[0]);
    } else {
      const subGroups = buildSubGroups(sorted, displayStarredFirst, undefined, sortOrder, randomSeed);

      // basePrompt labels the stack (window title / "Back to..." bar), so it
      // must not change with the view's sort. Resolve the group holding the
      // cover — under the old default sort that was always subGroups[0].
      const baseGroup = subGroups.find(sg => sg.imageIds.includes(coverImage.id));

      result.push({
        // Stable identity (see ImageStack.id): keyed by the GROUP, not by the
        // cover — the cover changes as newer images join, and an id that
        // changed with membership would reset any view keyed by it.
        id: `stack-${groupKey}`,
        groupKey,
        coverImage,
        images: sorted,
        count: sorted.length,
        subGroups,
        basePrompt: baseGroup?.prompt || subGroups[0]?.prompt || '',
      });
    }
  }

  result.push(...ungrouped);
  return result;
}

// ── Hook ───────────────────────────────────────────────────────────────

export const useImageStacking = (
  images: IndexedImage[],
  isEnabled: boolean
): UseImageStackingResult => {
  const sortOrder = useImageStore((state) => state.sortOrder);
  const randomSeed = useImageStore((state) => state.randomSeed);
  const displayStarredFirst = useSettingsStore((state) => state.displayStarredFirst);

  // Premium gate: stacking (grid grouping into ImageStack items) is a
  // premium feature. Without an active license no stacks are constructed,
  // so no stack UI can appear in the library grid.
  const aiFeaturesEnabled = useAiFeaturesEnabled();

  const stackedItems = useMemo(() => {
    if (!isEnabled || !aiFeaturesEnabled || images.length === 0) {
      return images;
    }

    // When stacking is enabled, group by the annotation-backed group key.
    // These fields are populated by the store actions only when the
    // ai-intelligence stacking engine is available; with nothing grouped yet,
    // return the images as-is — the engine will process them.
    //
    // The test uses resolveStackGroupKey, NOT a bare `stackGroupId !==
    // undefined`: a manually merged pair can carry only a similarityGroupId
    // (a `merged-…` id, when neither image had been analyzed yet), and a gate
    // that ignored it would leave that stack unrendered while the drill-down —
    // which keys off the same resolver — still considered it one group.
    const hasGrouped = images.some(img => resolveStackGroupKey(img) !== undefined);

    const items = hasGrouped
      ? groupByAnnotation(images, displayStarredFirst, sortOrder, randomSeed)
      : images;

    return sortItems(items, sortOrder, displayStarredFirst, randomSeed);
  }, [images, isEnabled, aiFeaturesEnabled, sortOrder, displayStarredFirst, randomSeed]);

  return {
    stackedItems,
    isStackingEnabled: isEnabled,
  };
};
