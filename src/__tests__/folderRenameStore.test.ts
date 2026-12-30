// @vitest-environment jsdom
//
// Store-level folder-rename mapping (applyFolderRenameState): root path/id,
// folder preferences, selections/exclusions and the localStorage records that
// key roots by path must all follow the same old→new folder mapping.
import 'fake-indexeddb/auto';
import { describe, expect, it, vi, beforeEach } from 'vitest';

const storage = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    localStorage: {
      getItem: vi.fn((key: string) => store.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        store.set(key, value);
      }),
      removeItem: vi.fn((key: string) => {
        store.delete(key);
      }),
      clear: vi.fn(() => store.clear()),
      length: 0,
      key: vi.fn(),
    } as any,
  };
});
vi.hoisted(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: storage.localStorage,
  });
});

import { useImageStore } from '../store/useImageStore';
import type { Directory } from '../types';
import type { FolderPreference } from '../services/folderPreferencesStorage';

const ROOT = 'C:\\Library';
const SUB = 'C:\\Library\\cats';
const OTHER = 'C:\\Other';

const directory = (path: string, name: string): Directory => ({
  id: path,
  path,
  name,
  handle: { name, kind: 'directory' } as unknown as FileSystemDirectoryHandle,
  visible: true,
  isConnected: true,
  autoWatch: true,
});

describe('applyFolderRenameState', () => {
  beforeEach(() => {
    storage.store.clear();
    vi.clearAllMocks();
    useImageStore.setState({
      images: [],
      filteredImages: [],
      directories: [directory(ROOT, 'Library'), directory(OTHER, 'Other')],
      folderPreferences: new Map<string, FolderPreference>([
        ['c:/library', { path: 'c:/library', emoji: '📚' }],
        ['c:/library/cats', { path: 'c:/library/cats', emoji: '🐱', scanSubfolders: true }],
        ['c:/other', { path: 'c:/other', emoji: '📦' }],
      ]),
      selectedFolders: new Set(['c:/library/cats', 'c:/other']),
      excludedFolders: new Set(['c:/library/cats/deep']),
      selectedModels: [],
      selectedBaseModels: [],
      selectedLoras: [],
      selectedSchedulers: [],
      selectedTags: [],
      searchQuery: '',
      showFavoritesOnly: false,
      sortOrder: 'date-desc',
      annotations: new Map(),
      success: null,
    });
  });

  it('maps a renamed root path/id and every path-keyed folder setting', async () => {
    storage.store.set(
      'image-metahub-directory-watchers',
      JSON.stringify({
        [ROOT]: { enabled: true, path: ROOT },
        [OTHER]: { enabled: false, path: OTHER },
      }),
    );
    storage.store.set(
      'image-metahub-reprocess-pending',
      JSON.stringify([ROOT, OTHER]),
    );

    await useImageStore
      .getState()
      .applyFolderRenameState(ROOT, 'C:\\Renamed');

    const state = useImageStore.getState();
    expect(state.directories[0]).toMatchObject({
      id: 'C:\\Renamed',
      path: 'C:\\Renamed',
      name: 'Renamed',
    });
    expect(state.directories[1].id).toBe(OTHER);

    // Preferences under the old root (root + subfolder) moved with it.
    expect(state.folderPreferences.get('c:/renamed')?.emoji).toBe('📚');
    expect(state.folderPreferences.get('c:/renamed/cats')).toMatchObject({
      path: 'c:/renamed/cats',
      emoji: '🐱',
      scanSubfolders: true,
    });
    expect(state.folderPreferences.has('c:/library/cats')).toBe(false);
    expect(state.folderPreferences.get('c:/other')?.emoji).toBe('📦');

    expect(Array.from(state.selectedFolders).sort()).toEqual([
      'c:/other',
      'c:/renamed/cats',
    ]);
    expect(Array.from(state.excludedFolders)).toEqual([
      'c:/renamed/cats/deep',
    ]);

    const dirsCall = storage.localStorage.setItem.mock.calls.find(
      ([key]: [string]) => key === 'image-metahub-directories',
    );
    expect(JSON.parse(dirsCall[1])).toEqual(['C:\\Renamed', OTHER]);

    const watchersCall = storage.localStorage.setItem.mock.calls.find(
      ([key]: [string]) => key === 'image-metahub-directory-watchers',
    );
    const watchers = JSON.parse(watchersCall[1]);
    expect(watchers['C:\\Renamed']).toEqual({
      enabled: true,
      path: 'C:\\Renamed',
    });
    expect(watchers[OTHER]).toEqual({ enabled: false, path: OTHER });
    expect(watchers[ROOT]).toBeUndefined();

    const pendingCall = storage.localStorage.setItem.mock.calls.find(
      ([key]: [string]) => key === 'image-metahub-reprocess-pending',
    );
    expect(JSON.parse(pendingCall[1])).toEqual(['C:\\Renamed', OTHER]);
  });

  it('maps a subfolder rename without changing root directories', async () => {
    const before = useImageStore.getState().directories;

    await useImageStore
      .getState()
      .applyFolderRenameState(SUB, 'C:\\Library\\kittens');

    const state = useImageStore.getState();
    expect(state.directories).toBe(before);
    expect(state.folderPreferences.get('c:/library/kittens')).toMatchObject({
      path: 'c:/library/kittens',
      emoji: '🐱',
      scanSubfolders: true,
    });
    expect(state.folderPreferences.has('c:/library/cats')).toBe(false);
    expect(Array.from(state.excludedFolders)).toEqual([
      'c:/library/kittens/deep',
    ]);
    expect(
      storage.localStorage.setItem.mock.calls.some(
        ([key]: [string]) => key === 'image-metahub-directories',
      ),
    ).toBe(false);
  });
});
