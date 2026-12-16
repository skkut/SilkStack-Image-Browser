import { describe, it, expect } from 'vitest';
import {
  THEME_PREFERENCES,
  THEME_PREFERENCE_LABELS,
  isThemePreference,
  resolveDarkMode,
} from '../utils/themePreference';

describe('themePreference utilities', () => {
  it('offers Light, Dark and System, with a label for each', () => {
    expect(THEME_PREFERENCES).toEqual(['light', 'dark', 'system']);
    for (const preference of THEME_PREFERENCES) {
      expect(THEME_PREFERENCE_LABELS[preference]).toBeTruthy();
    }
  });

  it('recognises only the three theme preferences', () => {
    expect(isThemePreference('light')).toBe(true);
    expect(isThemePreference('dark')).toBe(true);
    expect(isThemePreference('system')).toBe(true);
    expect(isThemePreference('dracula')).toBe(false);
    expect(isThemePreference(undefined)).toBe(false);
    expect(isThemePreference(null)).toBe(false);
  });

  it('System defers to the OS; Light and Dark override it', () => {
    expect(resolveDarkMode('system', true)).toBe(true);
    expect(resolveDarkMode('system', false)).toBe(false);
    expect(resolveDarkMode('dark', false)).toBe(true);
    expect(resolveDarkMode('light', true)).toBe(false);
  });

  it('treats a missing/unknown preference as System', () => {
    expect(resolveDarkMode(undefined, true)).toBe(true);
    expect(resolveDarkMode(undefined, false)).toBe(false);
    expect(
      resolveDarkMode('bogus' as unknown as 'system', true),
    ).toBe(true);
  });
});
