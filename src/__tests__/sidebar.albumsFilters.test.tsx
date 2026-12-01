// @vitest-environment jsdom
//
// Albums disables the library filters. Every filter region must be inert (no
// pointer, keyboard or accessibility interaction), the folder selection must
// be switched off, and the Clear All Filters action must be disabled — while
// the same sidebar stays fully interactive everywhere else.
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  global.localStorage = {
    getItem: vi.fn().mockReturnValue(null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    length: 0,
    key: vi.fn(),
  } as unknown as Storage;
});

import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import Sidebar from '../components/Sidebar';
import { ALBUMS_FILTERS_DISABLED_HINT } from '../utils/albumsFilterHint';

let childProps: Record<string, unknown> | null = null;

const ChildProbe: React.FC<Record<string, unknown>> = (props) => {
  childProps = props;
  return <div data-testid="sidebar-child" />;
};

const baseProps = {
  availableModels: ['flux'],
  availableBaseModels: ['SDXL 1.0'],
  availableLoras: ['detail-lora'],
  availableSchedulers: ['euler'],
  availableDimensions: ['512x512'],
  availableAspectRatios: ['1:1'],
  selectedModels: ['flux'],
  selectedBaseModels: [],
  selectedLoras: [],
  selectedSchedulers: [],
  onModelChange: vi.fn(),
  onBaseModelChange: vi.fn(),
  onLoraChange: vi.fn(),
  onSchedulerChange: vi.fn(),
  onClearAllFilters: vi.fn(),
  advancedFilters: {},
  onAdvancedFiltersChange: vi.fn(),
  onClearAdvancedFilters: vi.fn(),
  isCollapsed: false,
  onToggleCollapse: vi.fn(),
  isIndexing: false,
  scanSubfolders: true,
  excludedFolders: new Set<string>(),
  onManageFolders: vi.fn(),
};

describe('Sidebar filter disabling in Albums', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    childProps = null;
  });

  afterEach(() => {
    cleanup();
  });

  it('makes every filter section inert and dims it', () => {
    render(
      <Sidebar {...baseProps} filtersDisabled>
        <ChildProbe />
      </Sidebar>,
    );

    const modelsRegion = screen
      .getByText('Models')
      .closest('[data-filters-inert="true"]') as HTMLElement | null;
    expect(modelsRegion).toBeTruthy();
    // The outer region stays hoverable so the shared tooltip can explain why
    // the controls are inert; the inner wrapper carries `inert` itself.
    expect(modelsRegion?.getAttribute('title')).toBe(
      ALBUMS_FILTERS_DISABLED_HINT,
    );
    expect(modelsRegion?.querySelector('[inert]')).toBeTruthy();
    expect(modelsRegion?.className).toContain('opacity-50');

    // The Filters heading explains the same rule.
    expect(screen.getByText('Filters').getAttribute('title')).toBe(
      ALBUMS_FILTERS_DISABLED_HINT,
    );

    // The folder list is disabled through the same flag.
    expect(childProps?.selectionDisabled).toBe(true);

    const clearAll = screen.getByRole('button', {
      name: /clear all filters/i,
    }) as HTMLButtonElement;
    expect(clearAll.disabled).toBe(true);
  });

  it('leaves the filters interactive outside Albums', () => {
    render(
      <Sidebar {...baseProps} filtersDisabled={false}>
        <ChildProbe />
      </Sidebar>,
    );

    expect(document.querySelector('[data-filters-inert="true"]')).toBeNull();
    expect(childProps?.selectionDisabled).toBe(false);

    const clearAll = screen.getByRole('button', {
      name: /clear all filters/i,
    }) as HTMLButtonElement;
    expect(clearAll.disabled).toBe(false);
  });
});
