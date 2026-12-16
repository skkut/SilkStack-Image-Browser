import type { ThemePreference } from '../types';

/** Order shown in Settings → General → Theme. */
export const THEME_PREFERENCES: readonly ThemePreference[] = ['light', 'dark', 'system'];

export const THEME_PREFERENCE_LABELS: Record<ThemePreference, string> = {
  light: 'Light',
  dark: 'Dark',
  system: 'System',
};

/** True for a value the app recognises (a hand-edited settings file can carry anything). */
export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system';
}

/**
 * The theme actually applied to the document. `'system'` defers to the OS
 * (Electron's `nativeTheme` / the browser's `prefers-color-scheme`); the two
 * explicit values ignore it.
 */
export function resolveDarkMode(
  preference: ThemePreference | undefined,
  systemShouldUseDark: boolean,
): boolean {
  if (preference === 'light') return false;
  if (preference === 'dark') return true;
  return systemShouldUseDark;
}
