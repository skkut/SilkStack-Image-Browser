/**
 * Wiring test for the top bar's Sort control inside an open stack.
 *
 * The package component is mocked, so this covers the wrapper layer only:
 * that the store's `sortOrder` is passed into the sub-group builder and that
 * a later change re-renders the drill-down in the new order. The builder's
 * own ordering rules are unit-tested in useImageStacking.test.ts.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.hoisted(() => {
  global.localStorage = {
    getItem: vi.fn().mockReturnValue('true'),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    length: 0,
    key: vi.fn(),
  } as any;
});

import React from 'react';
import { render, act, waitFor } from '@testing-library/react';
import Wrapper from '../components/SimilarityStackExpandedViewWrapper';
import { useImageStore } from '../store/useImageStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { computeLicenseStamp } from '../services/aiFeatureAccess';

/** Records the sub-groups the wrapper hands to the package. */
const captured = vi.hoisted(() => ({ subGroups: [] as any[] }));

vi.mock('@ai-images-browser/ai-intelligence', () => ({
  SimilarityStackExpandedView: ({ subGroups }: any) => {
    captured.subGroups = subGroups;
    return <div data-testid="mock-expanded-view" />;
  },
}));

const mkImage = (id: string, name: string, lastModified: number) =>
  ({
    id,
    name,
    prompt: 'a cat',
    directoryId: 'dir1',
    lastModified,
    metadata: {},
  }) as any;

const renderWrapper = (images: any[]) =>
  render(
    <Wrapper
      images={images}
      onImageClick={vi.fn()}
      selectedImages={new Set<string>()}
      onBack={vi.fn()}
      imageSize={150}
    />,
  );

describe.skipIf(!import.meta.env.VITE_AI_FEATURES_AVAILABLE)(
  'SimilarityStackExpandedViewWrapper — sort order',
  () => {
    beforeEach(() => {
      captured.subGroups = [];
      // One timestamp for both license fields — see the note in
      // SmartLibrary.test.tsx about a stamp straddling a millisecond boundary.
      const now = Date.now();
      useSettingsStore.setState({
        licenseStatus: 'valid',
        licenseKey: 'TEST-KEY',
        licenseLastValidated: now,
        licenseStamp: computeLicenseStamp('TEST-KEY', 'valid', now),
        displayStarredFirst: false,
        disableThumbnails: true,
        stackGroupByDimensions: ['prompt'],
        stackHighlightPromptVariations: false,
      });
      useImageStore.setState({ sortOrder: 'asc', randomSeed: 1 });
    });

    it('sorts the cards inside the stack with the store sort order', async () => {
      renderWrapper([
        mkImage('1', 'b.png', 1000),
        mkImage('2', 'c.png', 900),
        mkImage('3', 'a.png', 800),
      ]);

      await waitFor(() => expect(captured.subGroups).toHaveLength(1));
      expect(captured.subGroups[0].imageIds).toEqual(['3', '1', '2']);
    });

    it('re-sorts an open stack when the sort order changes', async () => {
      renderWrapper([
        mkImage('1', 'b.png', 1000),
        mkImage('2', 'c.png', 900),
        mkImage('3', 'a.png', 800),
      ]);

      await waitFor(() => expect(captured.subGroups).toHaveLength(1));
      expect(captured.subGroups[0].imageIds).toEqual(['3', '1', '2']);

      act(() => {
        useImageStore.setState({ sortOrder: 'desc' });
      });

      await waitFor(() => expect(captured.subGroups[0].imageIds).toEqual(['2', '1', '3']));
    });

    it('honors a random order and reshuffles with a new seed', async () => {
      useImageStore.setState({ sortOrder: 'random', randomSeed: 1 });

      renderWrapper([
        mkImage('1', 'b.png', 1000),
        mkImage('2', 'c.png', 900),
        mkImage('3', 'a.png', 800),
        mkImage('4', 'd.png', 700),
      ]);

      await waitFor(() => expect(captured.subGroups).toHaveLength(1));
      const first = [...captured.subGroups[0].imageIds];

      // Switching away and back with the same seed restores the same order —
      // random is a seeded permutation, not a fresh shuffle per render.
      act(() => {
        useImageStore.setState({ sortOrder: 'asc' });
      });
      await waitFor(() => expect(captured.subGroups[0].imageIds).toEqual(['3', '1', '2', '4']));

      act(() => {
        useImageStore.setState({ sortOrder: 'random' });
      });
      await waitFor(() => expect(captured.subGroups[0].imageIds).toEqual(first));

      // A reshuffle (new seed) produces a different order for these four ids.
      act(() => {
        useImageStore.setState({ randomSeed: 2 });
      });

      await waitFor(() => expect(captured.subGroups[0].imageIds).not.toEqual(first));
    });
  },
);
