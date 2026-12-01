import { describe, it, expect } from 'vitest';
import { matchImageSearch, parseSearchTerms } from '../utils/imageSearch';
import type { IndexedImage } from '../types';

const image = (overrides: Record<string, unknown> = {}): IndexedImage =>
  ({
    id: 'dir::a.png',
    name: 'a.png',
    ...overrides,
  }) as unknown as IndexedImage;

describe('imageSearch', () => {
  it('splits and lowercases query terms', () => {
    expect(parseSearchTerms('  Winter   WOODS ')).toEqual(['winter', 'woods']);
    expect(parseSearchTerms('   ')).toEqual([]);
  });

  it('matches catalog text with AND semantics', () => {
    const entry = image({ tags: ['cat'], models: ['flux'] });

    expect(matchImageSearch(entry, ['cat', 'flux'])).toEqual({
      matched: true,
      viaSynonyms: false,
    });
    expect(matchImageSearch(entry, ['cat', 'dog'])).toEqual({
      matched: false,
      viaSynonyms: false,
    });
  });

  it('matches filenames and relative paths', () => {
    const entry = image({ id: 'dir::cats/whiskers.png', name: 'whiskers.png' });

    expect(matchImageSearch(entry, ['whiskers']).matched).toBe(true);
    expect(matchImageSearch(entry, ['cats']).matched).toBe(true);
  });

  it('matches enriched prompt text only once the image is enriched', () => {
    const prompt = { prompt: 'winter woods at dusk' };

    expect(matchImageSearch(image(prompt), ['winter']).matched).toBe(false);
    expect(
      matchImageSearch(image({ ...prompt, enrichmentState: 'enriched' }), [
        'winter',
      ]).matched,
    ).toBe(true);
  });

  it('flags hits that only the hidden synonym vocabulary explains', () => {
    expect(
      matchImageSearch(image({ synonymTags: ['winter woods'] }), ['winter']),
    ).toEqual({ matched: true, viaSynonyms: true });
  });

  it('does not flag a catalog hit as a synonym hit', () => {
    expect(
      matchImageSearch(
        image({ name: 'winter.png', synonymTags: ['winter woods'] }),
        ['winter'],
      ),
    ).toEqual({ matched: true, viaSynonyms: false });
  });

  it('returns no match for an empty term list', () => {
    expect(matchImageSearch(image(), [])).toEqual({
      matched: false,
      viaSynonyms: false,
    });
  });
});
