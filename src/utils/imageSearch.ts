import type { IndexedImage } from '../types';
import { baseModelForImage } from '../services/baseModelTable';

/**
 * The keyword search shared by the library's filter pass and the Albums tab.
 *
 * Extracted from `useImageStore` so both surfaces apply EXACTLY the same
 * rules: catalog text (file name, path, folder, tags, model, resolved base
 * model), enriched metadata (prompt, negative prompt, LoRAs, scheduler,
 * board), and the hidden synonym/category blob the auto-tag pass writes.
 * A divergence here would make the same query return different photos
 * depending on which tab it was typed in.
 */

/** Split a query into the lowercased terms the predicates AND together. */
export function parseSearchTerms(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/** Root-relative path for path-derived image ids (`uuid::relative/path`). */
export function getRelativeImagePath(image: IndexedImage): string {
  if (!image?.id) return image?.name ?? '';
  const [, relative = ''] = image.id.split('::');
  return relative || image.name;
}

export function buildCatalogSearchText(image: IndexedImage): string {
  const relativePath = getRelativeImagePath(image)
    .replace(/\\/g, '/')
    .toLowerCase();
  const name = (image.name || '').toLowerCase();
  const directory = (image.directoryName || '')
    .replace(/\\/g, '/')
    .toLowerCase();

  const tags = (image.tags || []).join(' ').toLowerCase();
  const autoTags = (image.autoTags || []).join(' ').toLowerCase();
  const metadataTags = (image.metadataTags || []).join(' ').toLowerCase();
  const models = (image.models || []).join(' ').toLowerCase();

  // The resolved base model belongs in the catalog text: it is available the
  // moment the offline table loads, whether or not the image was enriched.
  // Lowercased because search terms are lowercased and Civitai returns display
  // casing ("Flux.1 D").
  const baseModel = baseModelForImage(image).toLowerCase();

  return [name, relativePath, directory, tags, autoTags, metadataTags, models, baseModel]
    .filter(Boolean)
    .join(' ');
}

export function buildEnrichedSearchText(image: IndexedImage): string {
  if (image.enrichmentState !== 'enriched') {
    return '';
  }

  const segments: string[] = [];
  if (image.prompt) {
    segments.push(image.prompt.toLowerCase());
  }
  if (image.negativePrompt) {
    segments.push(image.negativePrompt.toLowerCase());
  }
  if (image.models?.length) {
    segments.push(
      image.models
        .filter((model) => typeof model === 'string')
        .map((model) => model.toLowerCase())
        .join(' '),
    );
  }
  if (image.loras?.length) {
    const loraNames = image.loras
      .map((lora) => {
        if (typeof lora === 'string') {
          return lora.toLowerCase();
        } else if (lora && typeof lora === 'object' && lora.name) {
          return lora.name.toLowerCase();
        }
        return '';
      })
      .filter(Boolean);
    if (loraNames.length > 0) {
      segments.push(loraNames.join(' '));
    }
  }
  if (image.scheduler) {
    segments.push(image.scheduler.toLowerCase());
  }
  if (image.board) {
    segments.push(image.board.toLowerCase());
  }

  return segments.join(' ');
}

/**
 * Hidden search-only vocabulary written by the auto-tag pass: synonyms and
 * main-subject categories. Kept as its own blob so a hit that depends on these
 * terms is distinguishable — that is what the "AI tag" badge reports.
 */
export function buildSynonymSearchText(image: IndexedImage): string {
  if (!image.synonymTags?.length) {
    return '';
  }
  return image.synonymTags.join(' ').toLowerCase();
}

export interface ImageSearchMatch {
  matched: boolean;
  /**
   * True when the hit came ONLY from the hidden synonym/category blob, not
   * from catalog or enriched metadata — the store badges those results.
   */
  viaSynonyms: boolean;
}

export function matchImageSearch(
  image: IndexedImage,
  terms: string[],
): ImageSearchMatch {
  if (terms.length === 0) {
    return { matched: false, viaSynonyms: false };
  }

  const catalogText = buildCatalogSearchText(image);
  if (terms.every((term) => catalogText.includes(term))) {
    return { matched: true, viaSynonyms: false };
  }

  const enrichedText = buildEnrichedSearchText(image);
  if (enrichedText && terms.every((term) => enrichedText.includes(term))) {
    return { matched: true, viaSynonyms: false };
  }

  const synonymText = buildSynonymSearchText(image);
  if (!synonymText || !terms.every((term) => synonymText.includes(term))) {
    return { matched: false, viaSynonyms: false };
  }

  return { matched: true, viaSynonyms: true };
}
