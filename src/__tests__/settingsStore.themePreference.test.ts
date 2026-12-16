/**
 * themePreference persistence tests — default, round-trip, factory reset, and
 * the rehydration backfill for settings persisted before the preference
 * existed (and for hand-edited unknown values).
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

describe('useSettingsStore themePreference', () => {
  it("defaults to 'system' (follow the OS, the established behavior)", async () => {
    const { useSettingsStore } = await import('../store/useSettingsStore');
    expect(useSettingsStore.getState().themePreference).toBe('system');
  });

  it('round-trips through the setter and persists to storage', async () => {
    const { useSettingsStore } = await import('../store/useSettingsStore');
    useSettingsStore.getState().setThemePreference('dark');
    expect(useSettingsStore.getState().themePreference).toBe('dark');
    expect(localStorageMock.setItem).toHaveBeenCalledWith(
      'image-metahub-settings',
      expect.stringContaining('"themePreference":"dark"'),
    );

    useSettingsStore.getState().setThemePreference('light');
    expect(useSettingsStore.getState().themePreference).toBe('light');
  });

  it("coerces an unknown value to 'system'", async () => {
    const { useSettingsStore } = await import('../store/useSettingsStore');
    useSettingsStore.getState().setThemePreference('dark');
    useSettingsStore
      .getState()
      .setThemePreference('sepia' as unknown as 'system');
    expect(useSettingsStore.getState().themePreference).toBe('system');
  });

  it("restores 'system' on resetState", async () => {
    const { useSettingsStore } = await import('../store/useSettingsStore');
    useSettingsStore.getState().setThemePreference('dark');
    useSettingsStore.getState().resetState();
    expect(useSettingsStore.getState().themePreference).toBe('system');
  });

  it("rehydration backfills 'system' for settings persisted before the preference existed", async () => {
    vi.resetModules();
    localStorageMock.setSeed(JSON.stringify({ state: { displayStarredFirst: true } }));
    const { useSettingsStore } = await import('../store/useSettingsStore');
    await flush();
    expect(useSettingsStore.getState().themePreference).toBe('system');
  });

  it('rehydration preserves an explicit choice', async () => {
    vi.resetModules();
    localStorageMock.setSeed(JSON.stringify({ state: { themePreference: 'dark' } }));
    const { useSettingsStore } = await import('../store/useSettingsStore');
    await flush();
    expect(useSettingsStore.getState().themePreference).toBe('dark');
  });

  it("rehydration falls back to 'system' for an unknown stored value", async () => {
    vi.resetModules();
    localStorageMock.setSeed(JSON.stringify({ state: { themePreference: 'dracula' } }));
    const { useSettingsStore } = await import('../store/useSettingsStore');
    await flush();
    expect(useSettingsStore.getState().themePreference).toBe('system');
  });
});
