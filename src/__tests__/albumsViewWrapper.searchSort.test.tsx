// @vitest-environment jsdom
//
// The host↔package contract for Albums search/sort. The package test suite
// cannot import the host's search helpers, so this pins the wiring: the
// wrapper must pass the global query, sort and random seed through, and the
// matcher it builds must use the library's real search semantics.
import { describe, it, expect, vi, beforeEach } from 'vitest';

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

const captured = vi.hoisted(() => ({
  props: null as Record<string, unknown> | null,
}));

vi.mock('@ai-images-browser/ai-intelligence', () => ({
  AlbumsView: (props: Record<string, unknown>) => {
    captured.props = props;
    return null;
  },
}));

import React from 'react';
import { render, waitFor } from '@testing-library/react';
import AlbumsViewWrapper from '../components/AlbumsViewWrapper';
import { useImageStore } from '../store/useImageStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { computeLicenseStamp } from '../services/aiFeatureAccess';
import type { IndexedImage } from '../types';

const grantLicense = () => {
  const now = Date.now();
  useSettingsStore.setState({
    aiFeaturesEnabled: true,
    licenseStatus: 'valid',
    licenseKey: 'TEST-KEY',
    licenseLastValidated: now,
    licenseStamp: computeLicenseStamp('TEST-KEY', 'valid', now),
    licenseProduct: 'lifetime',
  });
};

const catImage = {
  id: 'img-cat',
  name: 'cat.png',
  tags: ['cat'],
} as unknown as IndexedImage;

describe('AlbumsViewWrapper search/sort wiring', () => {
  beforeEach(() => {
    captured.props = null;
    grantLicense();
    useImageStore.setState({
      images: [catImage],
      directories: [],
      searchQuery: 'cat',
      sortOrder: 'asc',
      randomSeed: 42,
      baseModelTableVersion: 0,
      isLoading: false,
      indexingState: 'idle',
    });
  });

  it('passes the global query, sort and random seed to AlbumsView', async () => {
    render(<AlbumsViewWrapper />);

    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    const props = captured.props!;
    expect(props.searchQuery).toBe('cat');
    expect(props.sortOrder).toBe('asc');
    expect(props.randomSeed).toBe(42);
  });

  it('builds the matcher from the library search rules', async () => {
    render(<AlbumsViewWrapper />);

    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    const matcher = captured.props!.searchMatcher as (entry: unknown) => boolean;
    expect(typeof matcher).toBe('function');
    expect(matcher(catImage)).toBe(true);
    expect(
      matcher({ id: 'img-dog', name: 'dog.png', tags: ['dog'] }),
    ).toBe(false);
  });

  it('passes a null matcher while the query is empty', async () => {
    useImageStore.setState({ searchQuery: '' });
    render(<AlbumsViewWrapper />);

    await waitFor(() => {
      expect(captured.props).not.toBeNull();
    });

    expect(captured.props!.searchMatcher).toBeNull();
  });
});
