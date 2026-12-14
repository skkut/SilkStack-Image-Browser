/**
 * Label for the stack drill-down's back button when it was opened from the
 * main Library view. A search query means the stack was opened from search
 * results, so "Search" is more honest than "Library"; filter-only views keep
 * "Library".
 */
export function libraryStackBackLabel(searchQuery: string): 'Library' | 'Search' {
  return searchQuery.trim() ? 'Search' : 'Library';
}
