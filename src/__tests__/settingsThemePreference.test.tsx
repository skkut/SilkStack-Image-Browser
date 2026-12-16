import { describe, expect, it, vi } from 'vitest';

// SettingsModal reads persisted stores on render — the usual stand-in.
vi.hoisted(() => {
  global.localStorage = {
    getItem: vi.fn().mockReturnValue(null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    length: 0,
    key: vi.fn(),
  } as any;
});

vi.mock('@ai-images-browser/ai-intelligence', () => ({
  LicenseTab: () => <div />,
}));

// SettingsModal statically imports these; rendering General must not touch
// the real engines.
vi.mock('../services/semanticSearchEngine', () => ({
  getEmbeddingModelOptions: vi.fn().mockResolvedValue([]),
  getTagModelOptions: vi.fn().mockResolvedValue([]),
}));

vi.mock('../services/imageAnnotationsStorage', () => ({
  bulkSaveAnnotations: vi.fn().mockResolvedValue(true),
  saveAnnotation: vi.fn().mockResolvedValue(true),
  getAllTags: vi.fn().mockResolvedValue([]),
  loadAllAnnotations: vi.fn().mockResolvedValue(new Map()),
}));

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import SettingsModal from '../components/SettingsModal';
import { useSettingsStore } from '../store/useSettingsStore';

describe('Settings → General → Theme', () => {
  it('defaults to System and lets the user pick Light or Dark', () => {
    useSettingsStore.setState({ themePreference: 'system' });
    render(<SettingsModal isOpen onClose={vi.fn()} />);

    const group = screen.getByTestId('theme-preference-group');
    expect(group.getAttribute('aria-label')).toBe('Theme');

    const light = screen.getByTestId('theme-preference-light');
    const dark = screen.getByTestId('theme-preference-dark');
    const system = screen.getByTestId('theme-preference-system');

    expect(screen.getByRole('button', { name: 'Light' })).toBe(light);
    expect(screen.getByRole('button', { name: 'Dark' })).toBe(dark);
    expect(screen.getByRole('button', { name: 'System' })).toBe(system);

    // Default: System follows the OS.
    expect(system.getAttribute('aria-pressed')).toBe('true');
    expect(light.getAttribute('aria-pressed')).toBe('false');
    expect(dark.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(dark);
    expect(useSettingsStore.getState().themePreference).toBe('dark');
    expect(dark.getAttribute('aria-pressed')).toBe('true');
    expect(system.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(light);
    expect(useSettingsStore.getState().themePreference).toBe('light');
    expect(light.getAttribute('aria-pressed')).toBe('true');
    expect(dark.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(system);
    expect(useSettingsStore.getState().themePreference).toBe('system');
    expect(system.getAttribute('aria-pressed')).toBe('true');
    expect(light.getAttribute('aria-pressed')).toBe('false');
  });
});
