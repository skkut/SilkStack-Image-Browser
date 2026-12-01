// @vitest-environment jsdom
//
// The filters-pane panels keep their open/closed flag in localStorage. These
// tests pin the contract the panels rely on: defaults when nothing is stored,
// a lazy read so the first render is already correct, a write only when the
// user toggles (never on mount), and a fallback for every way storage can fail
// — a bare `getItem` mock, unparseable JSON, or a blocked store.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';

// Storage is stubbed before the hook module is imported: jsdom's localStorage
// is inert in this test setup, and these tests check the byte-level values
// written, which a fake map makes observable.
const storage = vi.hoisted(() => {
  const map = new Map<string, string>();
  const mock = {
    getItem: vi.fn((key: string) => map.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      map.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      map.delete(key);
    }),
    clear: vi.fn(() => {
      map.clear();
    }),
    key: vi.fn(() => null),
    length: 0,
  };
  global.localStorage = mock as unknown as Storage;
  return { map, mock };
});

import {
  FILTERS_PANEL_STORAGE_KEYS,
  usePersistedExpansion,
  usePersistedExpansionMap,
} from '../hooks/usePersistedExpansion';

beforeEach(() => {
  storage.map.clear();
  // Restore the map-backed implementations a test may have replaced.
  storage.mock.getItem.mockReset();
  storage.mock.setItem.mockReset();
  storage.mock.getItem.mockImplementation(
    (key: string) => storage.map.get(key) ?? null,
  );
  storage.mock.setItem.mockImplementation((key: string, value: string) => {
    storage.map.set(key, value);
  });
});

afterEach(() => {
  cleanup();
});

describe('usePersistedExpansion', () => {
  it('starts at the default when nothing is stored', () => {
    const open = renderHook(() => usePersistedExpansion('panel', true));
    expect(open.result.current[0]).toBe(true);

    const closed = renderHook(() => usePersistedExpansion('other-panel', false));
    expect(closed.result.current[0]).toBe(false);
  });

  it('reads a saved value on the first render', () => {
    storage.map.set('panel', 'false');
    const { result } = renderHook(() => usePersistedExpansion('panel', true));
    expect(result.current[0]).toBe(false);
  });

  it('does not persist the default before the user toggles', () => {
    renderHook(() => usePersistedExpansion('panel', true));

    expect(storage.mock.setItem).not.toHaveBeenCalled();
    expect(storage.map.has('panel')).toBe(false);
  });

  it('writes on toggle and a remount reads the saved state back', () => {
    const first = renderHook(() => usePersistedExpansion('panel', true));

    act(() => first.result.current[1](false));

    expect(storage.mock.setItem).toHaveBeenCalledWith('panel', 'false');
    first.unmount();

    const second = renderHook(() => usePersistedExpansion('panel', true));
    expect(second.result.current[0]).toBe(false);
  });

  it('ignores stored strings other than true/false', () => {
    storage.map.set('panel', 'yes');
    const { result } = renderHook(() => usePersistedExpansion('panel', true));
    expect(result.current[0]).toBe(true);
  });

  it('keeps working when storage is unavailable', () => {
    storage.mock.getItem.mockImplementation(() => {
      throw new Error('storage blocked');
    });
    storage.mock.setItem.mockImplementation(() => {
      throw new Error('storage blocked');
    });

    const { result } = renderHook(() => usePersistedExpansion('panel', true));
    expect(result.current[0]).toBe(true);

    act(() => result.current[1](false));
    expect(result.current[0]).toBe(false);
  });
});

describe('usePersistedExpansionMap', () => {
  const defaults = { models: false, loras: false };

  it('merges a partial stored record over the defaults', () => {
    storage.map.set('sections', JSON.stringify({ loras: true }));
    const { result } = renderHook(() =>
      usePersistedExpansionMap('sections', defaults),
    );

    expect(result.current[0]).toEqual({ models: false, loras: true });
  });

  it('drops stored keys that are not in the defaults', () => {
    storage.map.set(
      'sections',
      JSON.stringify({ models: true, retiredSection: true }),
    );
    const { result } = renderHook(() =>
      usePersistedExpansionMap('sections', defaults),
    );

    expect(result.current[0]).toEqual({ models: true, loras: false });
  });

  it('writes the whole record on change', () => {
    const { result } = renderHook(() =>
      usePersistedExpansionMap('sections', defaults),
    );

    act(() => result.current[1]({ models: true, loras: true }));

    expect(storage.map.get('sections')).toBe(
      JSON.stringify({ models: true, loras: true }),
    );
  });

  it('falls back to the defaults for unparseable or non-object records', () => {
    storage.map.set('sections', '{not json');
    const broken = renderHook(() =>
      usePersistedExpansionMap('sections', defaults),
    );
    expect(broken.result.current[0]).toEqual(defaults);

    storage.map.set('sections', 'true');
    const nonObject = renderHook(() =>
      usePersistedExpansionMap('sections', defaults),
    );
    expect(nonObject.result.current[0]).toEqual(defaults);
  });
});

describe('FILTERS_PANEL_STORAGE_KEYS', () => {
  it('names every filters-pane panel under the SilkStack prefix', () => {
    for (const key of Object.values(FILTERS_PANEL_STORAGE_KEYS)) {
      expect(key.startsWith('silkstack-sidebar-')).toBe(true);
    }
  });
});
