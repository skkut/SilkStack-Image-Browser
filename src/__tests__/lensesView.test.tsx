import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach, beforeAll, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// Resolve the component through Vite's glob rather than a static import: an
// open-source checkout without the private ai-intelligence directory gets an
// empty map and the tests skip instead of failing module resolution.
const LENS_VIEW_KEY = '../../ai-intelligence/src/components/LensesView.tsx';
const lensViewModules = import.meta.glob(
  '../../ai-intelligence/src/components/LensesView.tsx',
);
const LENS_STORAGE_KEY = '../../ai-intelligence/src/lenses/lensesStorage.ts';
const lensStorageModules = import.meta.glob(
  '../../ai-intelligence/src/lenses/lensesStorage.ts',
);

interface LensStorageModule {
  createLens: (input: {
    name: string;
    concept: string;
    matchStrength?: 'precise' | 'balanced' | 'broad';
  }) => Promise<{ id: string; revision: number; name: string }>;
  replaceLensMatches: (
    lensId: string,
    matches: Array<{
      imageId: string;
      score: number;
      imageName?: string;
      directoryId?: string;
    }>,
    expectedRevision: number,
  ) => Promise<{ applied: boolean; count: number }>;
  listLensItems: (lensId: string) => Promise<Array<{ imageId: string }>>;
  restoreLensImages: (lensId: string, imageIds: string[]) => Promise<void>;
}

const LENSES_DB_NAME = 'silkstack-lenses';

let LensesView: React.ComponentType<Record<string, unknown>> | null = null;
let storage: LensStorageModule | null = null;

async function resetDatabase(): Promise<void> {
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(LENSES_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
  try {
    localStorage.removeItem('silkstack-lenses-exist');
  } catch {
    /* the test environment's localStorage stub may be partial */
  }
}

const images = [
  { id: 'img-a', name: 'a.png', directoryId: 'C:/images', lastModified: 1 },
  { id: 'img-b', name: 'b.png', directoryId: 'C:/images', lastModified: 2 },
  { id: 'img-c', name: 'c.png', directoryId: 'C:/images', lastModified: 3 },
];

const baseProps = {
  images,
  onImageClick: vi.fn(),
  onContextMenu: vi.fn(),
  onRequestThumbnail: vi.fn(),
  onMatchLens: vi.fn().mockResolvedValue(undefined),
  onDeselectImages: vi.fn(),
  onRestoreLensImages: vi.fn(async (lensId: string, imageIds: string[]) => {
    await storage!.restoreLensImages(lensId, imageIds);
  }),
  onDetailChange: vi.fn(),
};

async function seedLensWithItems(): Promise<{ id: string; revision: number; name: string }> {
  const lens = await storage!.createLens({ name: 'Foxes', concept: 'red fox' });
  await storage!.replaceLensMatches(
    lens.id,
    [
      { imageId: 'img-a', score: 0.9, imageName: 'a.png', directoryId: 'C:/images' },
      { imageId: 'img-b', score: 0.5, imageName: 'b.png', directoryId: 'C:/images' },
      { imageId: 'img-c', score: 0.7, imageName: 'c.png', directoryId: 'C:/images' },
    ],
    lens.revision,
  );
  return lens;
}

/** Reads the lazily-loaded component at render time (beforeAll runs later). */
const LensesViewHost: React.FC<Record<string, unknown>> = (props) => {
  if (!LensesView) return null;
  return React.createElement(LensesView, props);
};

beforeAll(async () => {
  const mod = lensViewModules[LENS_VIEW_KEY]
    ? ((await lensViewModules[LENS_VIEW_KEY]()) as Record<string, unknown>)
    : null;
  LensesView = (mod?.LensesView ?? mod?.default ?? null) as
    | React.ComponentType<Record<string, unknown>>
    | null;

  const storageMod = lensStorageModules[LENS_STORAGE_KEY]
    ? ((await lensStorageModules[LENS_STORAGE_KEY]()) as unknown as LensStorageModule)
    : null;
  storage = storageMod;
});

beforeEach(async () => {
  vi.clearAllMocks();
  await resetDatabase();
});

describe.skipIf(!lensViewModules[LENS_VIEW_KEY])('LensesView', () => {
  it('shows the automatic-collection empty state', async () => {
    render(<LensesViewHost {...baseProps} />);

    expect(await screen.findByText('No Lenses yet')).toBeTruthy();
    expect(
      screen.getByText(/remove a photo to exclude it/i),
    ).toBeTruthy();
  });

  it('requires both a name and a concept before creating', async () => {
    render(<LensesViewHost {...baseProps} />);

    fireEvent.click(await screen.findByRole('button', { name: /New Lens/i }));
    expect(screen.getByRole('dialog', { name: 'New Lens' })).toBeTruthy();

    const create = screen.getByRole('button', { name: /Create Lens/i }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Foxes' } });
    expect(create.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Concept'), {
      target: { value: 'red fox in snow' },
    });
    expect(create.disabled).toBe(false);

    fireEvent.click(create);
    await waitFor(() => expect(baseProps.onMatchLens).toHaveBeenCalledTimes(1));
  });

  it('opens a Lens with removal controls but no manual add', async () => {
    await seedLensWithItems();
    render(<LensesViewHost {...baseProps} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open Lens Foxes' }));

    expect(await screen.findByText('red fox')).toBeTruthy();
    await screen.findByTitle('a.png');
    expect(screen.getByText(/matched automatically/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Add photos/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove from album/i })).toBeNull();
    // Removal is available per tile (and via the header when selected).
    expect(
      screen.getAllByRole('button', { name: 'Remove from Lens' }).length,
    ).toBeGreaterThan(0);
    expect(baseProps.onDetailChange).toHaveBeenCalledWith(expect.any(String));
  });

  it('removes a selected photo, lists it under Removed photos, and restores it', async () => {
    await seedLensWithItems();
    const onDeselectImages = vi.fn();
    render(
      <LensesViewHost
        {...baseProps}
        selectedImageIds={new Set(['img-a'])}
        onDeselectImages={onDeselectImages}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Open Lens Foxes' }));
    await screen.findByTitle('a.png');

    // The header action appears for the selected member.
    const headerRemove = screen.getByText('Remove from Lens').closest('button');
    expect(headerRemove).toBeTruthy();
    fireEvent.click(headerRemove!);

    await waitFor(() => expect(screen.queryByTitle('a.png')).toBeNull());
    expect(onDeselectImages).toHaveBeenCalledWith(['img-a']);
    expect(
      await screen.findByText(/added back automatically/i),
    ).toBeTruthy();

    // The removed photo is listed and can be restored.
    fireEvent.click(screen.getByRole('button', { name: '1 removed' }));
    expect(screen.getByRole('dialog', { name: 'Removed photos' })).toBeTruthy();
    expect(screen.getByText('a.png')).toBeTruthy();

    const restoreButton = screen.getByRole('button', {
      name: 'Restore',
    }) as HTMLButtonElement;
    await waitFor(() => expect(restoreButton.disabled).toBe(false));
    fireEvent.click(restoreButton);
    await waitFor(() =>
      expect(baseProps.onRestoreLensImages).toHaveBeenCalledWith(expect.any(String), [
        'img-a',
      ]),
    );
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Restore all' })).toBeNull(),
    );
  });

  it('orders Lens photos by match score when Relevance is selected', async () => {
    const lens = await seedLensWithItems();
    render(<LensesViewHost {...baseProps} sortOrder="relevance" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open Lens Foxes' }));
    await screen.findByTitle('a.png');

    const ordered = screen
      .getAllByTitle(/^[abc]\.png$/)
      .map((node) => node.getAttribute('title'));
    expect(ordered).toEqual(['a.png', 'c.png', 'b.png']);
    expect(baseProps.onDetailChange).toHaveBeenCalledWith(lens.id);
  });

  it('keeps starred photos first when displayStarredFirst is enabled', async () => {
    await seedLensWithItems();
    const starredImages = images.map((image) =>
      image.id === 'img-b' ? { ...image, isFavorite: true } : image,
    );
    const view = render(
      <LensesViewHost
        {...baseProps}
        images={starredImages}
        sortOrder="asc"
        displayStarredFirst
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Open Lens Foxes' }));
    await screen.findByTitle('a.png');
    const titles = () =>
      screen
        .getAllByTitle(/^[abc]\.png$/)
        .map((node) => node.getAttribute('title'));
    expect(titles()).toEqual(['b.png', 'a.png', 'c.png']);

    view.rerender(
      <LensesViewHost
        {...baseProps}
        images={starredImages}
        sortOrder="asc"
        displayStarredFirst={false}
      />,
    );
    await waitFor(() => expect(titles()).toEqual(['a.png', 'b.png', 'c.png']));
  });

  it('shows pending matches on the overview card', async () => {
    await storage!.createLens({ name: 'Foxes', concept: 'red fox' });
    render(<LensesViewHost {...baseProps} />);

    expect(await screen.findByText('Finding matches…')).toBeTruthy();
  });

  it('defers matching with an explanation when AI features are off', async () => {
    await storage!.createLens({ name: 'Foxes', concept: 'red fox' });
    render(<LensesViewHost {...baseProps} matchingAvailable={false} />);

    // Overview: waiting, not "finding"; the card is not stuck in a spinner.
    expect(await screen.findByText('Waiting for AI features')).toBeTruthy();
    expect(screen.queryByText('Finding matches…')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Open Lens Foxes' }));
    expect((await screen.findAllByText(/AI features are off/i)).length).toBeGreaterThan(0);
    expect(await screen.findByText('Matching is paused')).toBeTruthy();
    expect(screen.queryByText(/Semantic search requires/i)).toBeNull();
  });

  it('saves a Lens without attempting a match when AI features are off', async () => {
    render(<LensesViewHost {...baseProps} matchingAvailable={false} />);

    fireEvent.click(await screen.findByRole('button', { name: /New Lens/i }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Foxes' } });
    fireEvent.change(screen.getByLabelText('Concept'), {
      target: { value: 'red fox' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Create Lens/i }));

    expect(
      await screen.findByText(/Turn on AI features to compute matches/i),
    ).toBeTruthy();
    expect(baseProps.onMatchLens).not.toHaveBeenCalled();
  });

  it('offers Open in new window with the Lens id, name, and member ids', async () => {
    const lens = await seedLensWithItems();
    const open = vi.fn();
    render(<LensesViewHost {...baseProps} onOpenInNewWindow={open} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open Lens Foxes' }));
    const button = (await screen.findByRole('button', {
      name: 'Open in new window',
    })) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);

    expect(open).toHaveBeenCalledWith({
      id: lens.id,
      name: 'Foxes',
      imageIds: ['img-a', 'img-b', 'img-c'],
    });
  });

  it('opens an overview card in a new window on Ctrl/Cmd+click without opening it first', async () => {
    const lens = await seedLensWithItems();
    const open = vi.fn();
    render(<LensesViewHost {...baseProps} onOpenInNewWindow={open} />);

    const card = await screen.findByRole('button', { name: 'Open Lens Foxes' });
    fireEvent.click(card, { ctrlKey: true });
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith({
        id: lens.id,
        name: 'Foxes',
        imageIds: ['img-a', 'img-b', 'img-c'],
      }),
    );
    // Cmd+click behaves like Ctrl+click on macOS.
    fireEvent.click(card, { metaKey: true });
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));

    // The overview stays put; the detail view is never opened.
    expect(screen.queryByRole('heading', { name: 'Foxes' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Open in new window' }),
    ).toBeNull();
  });

  it('falls back to the detail view on Ctrl+click without a host window handler', async () => {
    await seedLensWithItems();
    render(<LensesViewHost {...baseProps} />);

    const card = await screen.findByRole('button', { name: 'Open Lens Foxes' });
    fireEvent.click(card, { ctrlKey: true });

    expect(
      await screen.findByRole('heading', { name: 'Foxes' }),
    ).toBeTruthy();
  });
});
