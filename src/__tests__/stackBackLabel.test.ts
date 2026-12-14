import { describe, expect, it } from 'vitest';
import { libraryStackBackLabel } from '../utils/stackBackLabel';

describe('libraryStackBackLabel', () => {
  it('says Search while a query is active', () => {
    expect(libraryStackBackLabel('red fox')).toBe('Search');
    expect(libraryStackBackLabel('  neon city  ')).toBe('Search');
  });

  it('says Library with no query', () => {
    expect(libraryStackBackLabel('')).toBe('Library');
    expect(libraryStackBackLabel('   ')).toBe('Library');
  });
});
