/**
 * Albums zoom bucket — default, round-trip, factory reset, and the
 * rehydration backfill for settings persisted before the bucket existed.
 *
 * Same shape as the alwaysShowFilenames suite: the store is imported
 * DYNAMICALLY after vi.resetModules() for the rehydration cases (the persist
 * middleware hydrates once at module load), with a seeded localStorage mock.
 */
import { describe, it, expect, vi } from 'vitest';

const localStorageMock = vi.hoisted(() => {
  let seed: string | null = null;
  const mock = {
    setSeed: (value: string | null) => {
      seed = value;
    },
    getItem: vi.fn(() => seed),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    length: 0,
    key: vi.fn(),
  };
  global.localStorage = mock as unknown as Storage;
  return mock;
});

/** Drain microtasks so persist hydration settles after the dynamic import. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe('useSettingsStore albums zoom', () => {
  it('defaults the Albums bucket to 320', async () => {
    const { useSettingsStore } = await import('../store/useSettingsStore');
    expect(useSettingsStore.getState().viewZoomLevels.albums).toBe(320);
  });

  it('saves an albums size without moving the library size', async () => {
    const { useSettingsStore } = await import('../store/useSettingsStore');
    useSettingsStore.getState().setViewZoomLevel('library', 220);

    useSettingsStore.getState().setViewZoomLevel('albums', 410);

    const levels = useSettingsStore.getState().viewZoomLevels;
    expect(levels.albums).toBe(410);
    // The whole point of the separate bucket.
    expect(levels.library).toBe(220);
    expect(localStorageMock.setItem).toHaveBeenCalledWith(
      'image-metahub-settings',
      expect.stringContaining('"albums":410'),
    );
  });

  it('restores the default on resetState', async () => {
    const { useSettingsStore } = await import('../store/useSettingsStore');
    useSettingsStore.getState().setViewZoomLevel('albums', 410);
    useSettingsStore.getState().resetState();
    expect(useSettingsStore.getState().viewZoomLevels.albums).toBe(320);
  });

  it('saves a lenses size without moving the library or albums sizes', async () => {
    const { useSettingsStore } = await import('../store/useSettingsStore');
    useSettingsStore.getState().setViewZoomLevel('library', 220);
    useSettingsStore.getState().setViewZoomLevel('albums', 410);

    useSettingsStore.getState().setViewZoomLevel('lenses', 280);

    const levels = useSettingsStore.getState().viewZoomLevels;
    expect(levels.lenses).toBe(280);
    expect(levels.albums).toBe(410);
    expect(levels.library).toBe(220);
  });

  it('rehydration backfills albums for settings saved before the bucket existed', async () => {
    vi.resetModules();
    // Persist merges shallowly, so this stored object replaces the whole
    // default viewZoomLevels — the missing albums key would be undefined.
    localStorageMock.setSeed(
      JSON.stringify({
        state: {
          viewZoomLevels: { library: 400, smart: 300, model: 200 },
        },
      }),
    );
    const { useSettingsStore } = await import('../store/useSettingsStore');
    await flush();

    expect(useSettingsStore.getState().viewZoomLevels).toEqual({
      library: 400,
      smart: 300,
      model: 200,
      albums: 320,
      lenses: 320,
    });
  });

  it('rehydration preserves an explicit albums size', async () => {
    vi.resetModules();
    localStorageMock.setSeed(
      JSON.stringify({
        state: {
          viewZoomLevels: {
            library: 400,
            smart: 300,
            model: 200,
            albums: 360,
          },
        },
      }),
    );
    const { useSettingsStore } = await import('../store/useSettingsStore');
    await flush();

    expect(useSettingsStore.getState().viewZoomLevels.albums).toBe(360);
  });
});
