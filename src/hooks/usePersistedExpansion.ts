import { useCallback, useState } from 'react';

/**
 * Where each collapsible panel of the filters sidebar remembers whether it is
 * open.
 *
 * The side bar is a different tree collapsed and expanded, so every panel
 * below its header is unmounted by a collapse and its plain `useState` starts
 * over when it comes back — the Folders panel, Favorites & Tags and Advanced
 * Filters all reopened at their defaults after one collapse/expand. The
 * Sidebar's own Models / Base Models / LoRAs / Schedulers flags survive that
 * (the Sidebar itself stays mounted) but not an app restart. All of them are
 * the same problem — state that lives only in the component — so all of them
 * keep the flag in localStorage instead.
 *
 * The `silkstack-` prefix follows the rule for new stores; the older
 * `image-metahub-*` keys are kept only for data that already exists.
 */
export const FILTERS_PANEL_STORAGE_KEYS = {
  folders: 'silkstack-sidebar-folders-expanded',
  favoritesTags: 'silkstack-sidebar-favorites-tags-expanded',
  advancedFilters: 'silkstack-sidebar-advanced-filters-expanded',
  sections: 'silkstack-sidebar-sections-expanded',
} as const;

/**
 * Anything but the two exact strings keeps the default. That is deliberate:
 * a bare `getItem` mock returns `null`, a private window can throw, and a
 * half-written value must not be read as "collapsed" (or worse, as open when
 * the section's default is closed).
 */
const readStoredBoolean = (key: string, fallback: boolean): boolean => {
  try {
    const raw = localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    /* storage unavailable — the panel still toggles, it just forgets */
  }
  return fallback;
};

const writeStoredBoolean = (key: string, value: boolean): void => {
  try {
    localStorage.setItem(key, value ? 'true' : 'false');
  } catch {
    /* storage full or unavailable — the panel still toggles, it just forgets */
  }
};

/**
 * A one-panel open/closed flag that survives an unmount.
 *
 * Reads once, lazily, so the first render already has the saved value; writes
 * on the toggle rather than in an effect, so the default is never persisted
 * before the user has chosen one.
 */
export function usePersistedExpansion(
  key: string,
  defaultExpanded = true,
): [boolean, (next: boolean) => void] {
  const [expanded, setExpanded] = useState<boolean>(() =>
    readStoredBoolean(key, defaultExpanded),
  );

  const setPersisted = useCallback(
    (next: boolean) => {
      setExpanded(next);
      writeStoredBoolean(key, next);
    },
    [key],
  );

  return [expanded, setPersisted];
}

/**
 * The same flag for a component that owns several panels (the Sidebar's
 * Models / Base Models / LoRAs / Schedulers), stored as one JSON object.
 *
 * Every key is merged over `defaults` on read, so a record written by an
 * older build — or truncated — can neither hide a section nor leave one
 * `undefined`, which React would render as closed. Only the defaults' keys are
 * read, so a section that no longer exists is dropped instead of resurrected.
 */
export function usePersistedExpansionMap<K extends string>(
  key: string,
  defaults: Record<K, boolean>,
): [Record<K, boolean>, (next: Record<K, boolean>) => void] {
  const [expanded, setExpanded] = useState<Record<K, boolean>>(() => {
    const fallback: Record<K, boolean> = { ...defaults };
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return fallback;
      for (const section of Object.keys(fallback) as K[]) {
        const stored = (parsed as Record<string, unknown>)[section];
        if (typeof stored === 'boolean') fallback[section] = stored;
      }
    } catch {
      /* unparseable JSON or unavailable storage — every section keeps its default */
    }
    return fallback;
  });

  const setPersisted = useCallback(
    (next: Record<K, boolean>) => {
      setExpanded(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* storage full or unavailable — the panels still toggle, they just forget */
      }
    },
    [key],
  );

  return [expanded, setPersisted];
}
