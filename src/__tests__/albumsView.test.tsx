import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach, beforeAll, vi } from 'vitest';
import React, { useCallback, useState } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { matchImageSearch } from '../utils/imageSearch';
import type { IndexedImage } from '../types';

// Resolve the component through Vite's glob rather than a static import: an
// open-source checkout without the private ai-intelligence directory gets an
// empty map and the tests skip, instead of failing module resolution.
const ALBUM_VIEW_KEY = '../../ai-intelligence/src/components/AlbumsView.tsx';
const albumViewModules = import.meta.glob(
  '../../ai-intelligence/src/components/AlbumsView.tsx',
);

// The viewer-side section and the storage API it uses are discovered the same
// way, so the open-source build (no module) skips the whole block.
const IMAGE_ALBUMS_SECTION_KEY =
  '../../ai-intelligence/src/components/ImageAlbumsSection.tsx';
const imageAlbumsSectionModules = import.meta.glob(
  '../../ai-intelligence/src/components/ImageAlbumsSection.tsx',
);
const ALBUM_STORAGE_KEY = '../../ai-intelligence/src/albums/albumsStorage.ts';
const albumStorageModules = import.meta.glob(
  '../../ai-intelligence/src/albums/albumsStorage.ts',
);

interface AlbumStorageModule {
  createAlbum: (name: string) => Promise<{ id: string; name: string }>;
  addImagesToAlbum: (
    albumId: string,
    images: Array<{ id: string; name?: string; directoryId?: string }>,
  ) => Promise<number>;
  listAlbumsForImage: (
    imageId: string,
  ) => Promise<Array<{ id: string; name: string; imageCount: number }>>;
}

// The module owns this database name. Duplicated only so the reset helper
// compiles and runs when the module is absent (the suite is skipped then).
const ALBUMS_DB_NAME = 'silkstack-albums';

let AlbumsView: React.ComponentType<Record<string, unknown>> | null = null;
let storage: AlbumStorageModule | null = null;

async function resetDatabase(): Promise<void> {
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(ALBUMS_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    // Do NOT resolve on `blocked`: the storage module closes any open
    // connection via its `versionchange` handler, and then the delete
    // completes. Resolving early leaves the previous test's albums behind,
    // so the next test never sees the empty state.
    request.onblocked = () => {
      /* Wait for onsuccess. */
    };
  });
}

const images = [
  { id: 'img-a', name: 'a.png', directoryId: 'C:/images' },
  { id: 'img-b', name: 'b.png', directoryId: 'C:/images' },
];

/**
 * The real shared matcher, so these tests exercise the same search rules the
 * host wires into AlbumsView (catalog text, enriched text, synonyms).
 */
const searchMatcherFor = (query: string) => {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return (image: Record<string, unknown>) =>
    matchImageSearch(image as unknown as IndexedImage, terms).matched;
};

/** Album-detail tile titles in document order (the overview is not mounted). */
const tileTitles = (): Array<string | null> =>
  screen
    .getAllByTitle(/^[a-z]+\.png$/)
    .map((node) => node.getAttribute('title'));

/** Album card names in document order (the overview is mounted). */
const albumCardNames = (): string[] =>
  screen
    .getAllByRole('button', { name: /^Open album / })
    .map((node) =>
      (node.getAttribute('aria-label') ?? '').replace('Open album ', ''),
    );

/** The header button is disabled until membership loads; the empty-state CTA
 *  is always live. Click whichever "Add photos" control is enabled. */
async function clickAddPhotos(): Promise<void> {
  await screen.findByText('This album is empty');
  const candidates = screen.getAllByRole('button', { name: /add photos/i });
  const enabled = candidates.find(
    (button) => !(button as HTMLButtonElement).disabled,
  );
  expect(enabled).toBeTruthy();
  fireEvent.click(enabled!);
}

/**
 * Mirrors the host: selection lives OUTSIDE the view (the Library's selection
 * store). The package's tests need a controlled set so the header bulk action
 * and the grid checkboxes behave exactly as they do in the app.
 */
const AlbumsStateful: React.FC<Record<string, unknown>> = (props) => {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const toggle = useCallback((image: { id: string }) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(image.id)) next.delete(image.id);
      else next.add(image.id);
      return next;
    });
  }, []);

  return React.createElement(
    AlbumsView as React.ComponentType<Record<string, unknown>>,
    {
      ...props,
      selectedImageIds: selected,
      onToggleImageSelection: toggle,
    },
  );
};

describe.skipIf(!albumViewModules[ALBUM_VIEW_KEY])('AlbumsView', () => {
  beforeAll(async () => {
    const module = (await albumViewModules[ALBUM_VIEW_KEY]()) as {
      default: React.ComponentType<Record<string, unknown>>;
    };
    AlbumsView = module.default;
    storage = (await albumStorageModules[
      ALBUM_STORAGE_KEY
    ]()) as unknown as AlbumStorageModule;
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  it('creates an album, adds photos, and removes a photo from it', async () => {
    render(React.createElement(AlbumsStateful, { images }));

    // Empty state → create the first album.
    await screen.findByText('No albums yet');
    fireEvent.click(screen.getByRole('button', { name: /create your first album/i }));

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Training set' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Create album$/ }));

    // The new album opens straight into its (empty) detail view.
    await screen.findByRole('heading', { name: 'Training set' });
    expect(await screen.findByText('This album is empty')).toBeTruthy();

    // Add two photos through the picker.
    await clickAddPhotos();
    await screen.findByText('Add photos to Training set');
    fireEvent.click(screen.getByTitle('a.png'));
    fireEvent.click(screen.getByTitle('b.png'));
    fireEvent.click(screen.getByRole('button', { name: /add 2 photos/i }));

    await screen.findByTitle('a.png');
    expect(await screen.findByText('2 photos added to the album.')).toBeTruthy();

    // Select one photo and remove it from the album only. The selected COUNT
    // now lives in the footer (not the package header), and the header action
    // sits before Add photos without adding a row of its own.
    fireEvent.click(screen.getAllByRole('button', { name: 'Select photo' })[0]);
    expect(screen.queryByText(/\d+ selected/)).toBeNull();

    const removeSelected = screen.getByTitle(
      'Remove the selected photos from this album (files stay on disk)',
    );
    const addPhotos = screen.getByRole('button', { name: /add photos/i });
    expect(
      removeSelected.compareDocumentPosition(addPhotos) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(removeSelected);

    await waitFor(() => {
      expect(screen.queryByTitle('a.png')).toBeNull();
    });
    expect(screen.getByTitle('b.png')).toBeTruthy();
    expect(await screen.findByText('1 photo removed from the album.')).toBeTruthy();
  });

  it('returns to the overview and shows the album card with its count', async () => {
    render(React.createElement(AlbumsStateful, { images }));

    await screen.findByText('No albums yet');
    fireEvent.click(screen.getByRole('button', { name: /create your first album/i }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Favourites' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Create album$/ }));
    await screen.findByRole('heading', { name: 'Favourites' });

    await clickAddPhotos();
    await screen.findByText('Add photos to Favourites');
    fireEvent.click(screen.getByTitle('a.png'));
    fireEvent.click(screen.getByRole('button', { name: /add 1 photo/i }));
    // Wait for the picker to close; its tile also has title="a.png".
    await screen.findByText('1 photo added to the album.');
    await screen.findByTitle('a.png');

    fireEvent.click(screen.getByRole('button', { name: /^Albums$/ }));

    await screen.findByRole('button', { name: 'Open album Favourites' });
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Open album Favourites' }).textContent,
      ).toContain('1 photo');
    });
  });

  it('draws the overview card from several album photos and honours imageSize', async () => {
    const album = await storage!.createAlbum('Collage');
    const many = Array.from({ length: 5 }, (_, index) => ({
      id: `img-${index}`,
      name: `img-${index}.png`,
      directoryId: 'C:/images',
    }));
    await storage!.addImagesToAlbum(album.id, many);

    const requested = new Set<string>();
    render(
      React.createElement(AlbumsStateful, {
        images: many,
        imageSize: 330,
        onRequestThumbnail: (imageId: string) => requested.add(imageId),
      }),
    );

    const card = await screen.findByRole('button', { name: 'Open album Collage' });
    // Every one of the five member photos becomes a tile — the old card
    // requested only the cover.
    await waitFor(() => {
      expect(requested.size).toBe(5);
    });
    expect([...requested].every((imageId) => imageId.startsWith('img-'))).toBe(
      true,
    );

    // The album zoom bucket reaches the overview grid.
    const grid = card.parentElement as HTMLElement;
    expect(grid.style.gridTemplateColumns).toContain('330px');
  });

  it('renders a host-supplied footer below the content', async () => {
    render(
      React.createElement(AlbumsStateful, {
        images,
        footer: React.createElement(
          'div',
          { 'data-testid': 'host-footer' },
          'Host footer',
        ),
      }),
    );

    await screen.findByText('No albums yet');
    expect(screen.getByTestId('host-footer')).toBeTruthy();
  });

  it('does not offer photos from disconnected folders, and offers them again once connected', async () => {
    const allImages = [
      ...images,
      { id: 'img-offline', name: 'offline.png', directoryId: 'D:/offline' },
    ];
    const offline = new Set(['D:/offline']);

    const view = render(
      React.createElement(AlbumsStateful, {
        images: allImages,
        unavailableDirectoryIds: offline,
      }),
    );

    await screen.findByText('No albums yet');
    fireEvent.click(screen.getByRole('button', { name: /create your first album/i }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Drive check' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Create album$/ }));
    await screen.findByRole('heading', { name: 'Drive check' });

    await clickAddPhotos();
    await screen.findByText('Add photos to Drive check');

    // The detached drive's photo is not offered...
    expect(screen.queryByTitle('offline.png')).toBeNull();
    expect(screen.getByTitle('a.png')).toBeTruthy();

    // ...and appears live when the drive reconnects.
    view.rerender(
      React.createElement(AlbumsStateful, {
        images: allImages,
        unavailableDirectoryIds: new Set<string>(),
      }),
    );
    expect(await screen.findByTitle('offline.png')).toBeTruthy();
  });

  it('hides an album entry while its folder is disconnected', async () => {
    const allImages = [
      ...images,
      { id: 'img-offline', name: 'offline.png', directoryId: 'D:/offline' },
    ];
    const offline = new Set(['D:/offline']);

    const view = render(
      React.createElement(AlbumsStateful, { images: allImages }),
    );

    await screen.findByText('No albums yet');
    fireEvent.click(screen.getByRole('button', { name: /create your first album/i }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Detach check' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Create album$/ }));
    await screen.findByRole('heading', { name: 'Detach check' });

    await clickAddPhotos();
    await screen.findByText('Add photos to Detach check');
    fireEvent.click(screen.getByTitle('offline.png'));
    fireEvent.click(screen.getByRole('button', { name: /add 1 photo/i }));
    // The picker's tiles carry the same titles as the album grid's, so wait
    // for the add to finish (notice + picker closed) before asserting on the
    // grid — otherwise the picker tile satisfies findByTitle.
    await screen.findByText('1 photo added to the album.');
    await screen.findByTitle('offline.png');
    expect(screen.queryByText('Unavailable')).toBeNull();

    // Disconnect → the row is hidden entirely. No tile and no placeholder.
    view.rerender(
      React.createElement(AlbumsStateful, {
        images: allImages,
        unavailableDirectoryIds: offline,
      }),
    );
    await waitFor(() => {
      expect(screen.getByText('No available photos')).toBeTruthy();
    });
    expect(screen.queryByTitle(/offline\.png/)).toBeNull();
    expect(screen.queryByText('Unavailable')).toBeNull();
    // Available/total, with no explanatory "disconnected folder" copy.
    expect(screen.getByText('0/1 photo')).toBeTruthy();
    expect(screen.queryByText(/disconnected folder/i)).toBeNull();

    // Reconnect → the same membership renders again.
    view.rerender(
      React.createElement(AlbumsStateful, {
        images: allImages,
        unavailableDirectoryIds: new Set<string>(),
      }),
    );
    expect(await screen.findByTitle('offline.png')).toBeTruthy();
    expect(screen.queryByText('No available photos')).toBeNull();
    expect(screen.getByText('1 photo')).toBeTruthy();
  });

  it('hides only the disconnected photos from a mixed album', async () => {
    const allImages = [
      ...images,
      { id: 'img-offline', name: 'offline.png', directoryId: 'D:/offline' },
    ];
    const offline = new Set(['D:/offline']);

    const view = render(
      React.createElement(AlbumsStateful, { images: allImages }),
    );

    await screen.findByText('No albums yet');
    fireEvent.click(screen.getByRole('button', { name: /create your first album/i }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Mixed check' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Create album$/ }));
    await screen.findByRole('heading', { name: 'Mixed check' });

    await clickAddPhotos();
    await screen.findByText('Add photos to Mixed check');
    fireEvent.click(screen.getByTitle('a.png'));
    fireEvent.click(screen.getByTitle('offline.png'));
    fireEvent.click(screen.getByRole('button', { name: /add 2 photos/i }));
    // Wait for the picker to close before reading the album grid — its tiles
    // share the same titles.
    await screen.findByText('2 photos added to the album.');
    await screen.findByTitle('a.png');
    expect(screen.getByTitle('offline.png')).toBeTruthy();

    view.rerender(
      React.createElement(AlbumsStateful, {
        images: allImages,
        unavailableDirectoryIds: offline,
      }),
    );
    await waitFor(() => {
      expect(screen.getByText('1/2 photos')).toBeTruthy();
    });
    expect(screen.queryByTitle(/offline\.png/)).toBeNull();
    expect(screen.getByTitle('a.png')).toBeTruthy();
    expect(screen.queryByText(/disconnected folder/i)).toBeNull();
    expect(screen.queryByText('No available photos')).toBeNull();

    view.rerender(
      React.createElement(AlbumsStateful, {
        images: allImages,
        unavailableDirectoryIds: new Set<string>(),
      }),
    );
    expect(await screen.findByTitle('offline.png')).toBeTruthy();
    expect(screen.getByText('2 photos')).toBeTruthy();
  });

  it('filters the album overview by album name and reports the match count', async () => {
    await storage!.createAlbum('Favourites');
    await storage!.createAlbum('Training set');

    render(
      React.createElement(AlbumsStateful, {
        images,
        searchQuery: 'favour',
        searchMatcher: searchMatcherFor('favour'),
      }),
    );

    expect(
      await screen.findByRole('button', { name: 'Open album Favourites' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Open album Training set' }),
    ).toBeNull();
    expect(screen.getByText('1 of 2 albums')).toBeTruthy();
  });

  it('shows a no-match state when no album name matches the query', async () => {
    await storage!.createAlbum('Favourites');

    render(
      React.createElement(AlbumsStateful, {
        images,
        searchQuery: 'zzz',
        searchMatcher: searchMatcherFor('zzz'),
      }),
    );

    expect(await screen.findByText('No albums match')).toBeTruthy();
  });

  it('applies the top-bar sort to the album cards', async () => {
    await storage!.createAlbum('Beta');
    await new Promise((resolve) => setTimeout(resolve, 5));
    await storage!.createAlbum('Alpha');

    const view = render(
      React.createElement(AlbumsStateful, { images, sortOrder: 'asc' }),
    );
    await screen.findByRole('button', { name: 'Open album Alpha' });
    expect(albumCardNames()).toEqual(['Alpha', 'Beta']);

    view.rerender(
      React.createElement(AlbumsStateful, { images, sortOrder: 'desc' }),
    );
    await waitFor(() => expect(albumCardNames()).toEqual(['Beta', 'Alpha']));

    // Beta was created first; Alpha is the most recently updated album.
    view.rerender(
      React.createElement(AlbumsStateful, { images, sortOrder: 'date-asc' }),
    );
    await waitFor(() => expect(albumCardNames()).toEqual(['Beta', 'Alpha']));

    view.rerender(
      React.createElement(AlbumsStateful, { images, sortOrder: 'date-desc' }),
    );
    await waitFor(() => expect(albumCardNames()).toEqual(['Alpha', 'Beta']));
  });

  it('searches album photos with the shared matcher and reports matches/total', async () => {
    const searchImages = [
      { id: 'img-a', name: 'alpha.png', directoryId: 'C:/images', tags: ['match'] },
      { id: 'img-b', name: 'beta.png', directoryId: 'C:/images', tags: ['skip'] },
      { id: 'img-g', name: 'gamma.png', directoryId: 'C:/images', tags: ['match'] },
    ];
    const album = await storage!.createAlbum('Match set');
    await storage!.addImagesToAlbum(album.id, searchImages);

    render(
      React.createElement(AlbumsStateful, {
        images: searchImages,
        searchQuery: 'match',
        searchMatcher: searchMatcherFor('match'),
      }),
    );

    fireEvent.click(
      await screen.findByRole('button', { name: 'Open album Match set' }),
    );

    expect(await screen.findByTitle('alpha.png')).toBeTruthy();
    expect(screen.getByTitle('gamma.png')).toBeTruthy();
    expect(screen.queryByTitle('beta.png')).toBeNull();
    // Two of the album's three photos match.
    expect(screen.getByText('2/3 photos')).toBeTruthy();
  });

  it('shows a no-match state when the query misses every photo', async () => {
    const album = await storage!.createAlbum('Zed set');
    await storage!.addImagesToAlbum(album.id, images);

    render(
      React.createElement(AlbumsStateful, {
        images,
        searchQuery: 'zed',
        searchMatcher: searchMatcherFor('zed'),
      }),
    );

    fireEvent.click(
      await screen.findByRole('button', { name: 'Open album Zed set' }),
    );

    expect(await screen.findByText('No photos match')).toBeTruthy();
    expect(screen.getByText('0/2 photos')).toBeTruthy();
  });

  it('sorts album photos by file date, even when added in one batch', async () => {
    // File dates are deliberately unrelated to the add order: one batch gives
    // every row the same addedAt, which is what made Newest/Oldest look
    // broken before the file date was used.
    const sortedImages = [
      { id: 'img-b', name: 'b.png', directoryId: 'C:/images', lastModified: 100 },
      { id: 'img-c', name: 'c.png', directoryId: 'C:/images', lastModified: 300 },
      { id: 'img-a', name: 'a.png', directoryId: 'C:/images', lastModified: 200 },
    ];
    const album = await storage!.createAlbum('Sorted');
    await storage!.addImagesToAlbum(album.id, sortedImages);

    const view = render(
      React.createElement(AlbumsStateful, { images: sortedImages, sortOrder: 'asc' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Open album Sorted' }));
    await screen.findByTitle('a.png');
    expect(tileTitles()).toEqual(['a.png', 'b.png', 'c.png']);

    view.rerender(
      React.createElement(AlbumsStateful, { images: sortedImages, sortOrder: 'desc' }),
    );
    await waitFor(() => {
      expect(tileTitles()).toEqual(['c.png', 'b.png', 'a.png']);
    });

    view.rerender(
      React.createElement(AlbumsStateful, {
        images: sortedImages,
        sortOrder: 'date-asc',
      }),
    );
    await waitFor(() => {
      expect(tileTitles()).toEqual(['b.png', 'a.png', 'c.png']);
    });

    view.rerender(
      React.createElement(AlbumsStateful, {
        images: sortedImages,
        sortOrder: 'date-desc',
      }),
    );
    await waitFor(() => {
      expect(tileTitles()).toEqual(['c.png', 'a.png', 'b.png']);
    });
  });

  it('keeps starred photos first when displayStarredFirst is enabled', async () => {
    const starredImages = [
      { id: 'img-a', name: 'a.png', directoryId: 'C:/images', lastModified: 100 },
      { id: 'img-b', name: 'b.png', directoryId: 'C:/images', lastModified: 200, isFavorite: true },
      { id: 'img-c', name: 'c.png', directoryId: 'C:/images', lastModified: 300 },
    ];
    const album = await storage!.createAlbum('Starred set');
    await storage!.addImagesToAlbum(album.id, starredImages);

    const view = render(
      React.createElement(AlbumsStateful, {
        images: starredImages,
        sortOrder: 'asc',
        displayStarredFirst: true,
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Open album Starred set' }));
    await screen.findByTitle('a.png');
    expect(tileTitles()).toEqual(['b.png', 'a.png', 'c.png']);

    view.rerender(
      React.createElement(AlbumsStateful, {
        images: starredImages,
        sortOrder: 'asc',
        displayStarredFirst: false,
      }),
    );
    await waitFor(() => expect(tileTitles()).toEqual(['a.png', 'b.png', 'c.png']));

    view.rerender(
      React.createElement(AlbumsStateful, {
        images: starredImages,
        sortOrder: 'random',
        randomSeed: 7,
        displayStarredFirst: true,
      }),
    );
    await waitFor(() => expect(tileTitles()[0]).toBe('b.png'));
  });

  it('keeps a random album order stable for one seed', async () => {
    const randomImages = [
      { id: 'img-a', name: 'a.png', directoryId: 'C:/images' },
      { id: 'img-b', name: 'b.png', directoryId: 'C:/images' },
      { id: 'img-c', name: 'c.png', directoryId: 'C:/images' },
    ];
    const album = await storage!.createAlbum('Random set');
    await storage!.addImagesToAlbum(album.id, randomImages);

    const view = render(
      React.createElement(AlbumsStateful, {
        images: randomImages,
        sortOrder: 'random',
        randomSeed: 7,
      }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open album Random set' }),
    );
    await screen.findByTitle('a.png');

    const firstOrder = tileTitles();
    expect([...firstOrder].sort()).toEqual(['a.png', 'b.png', 'c.png']);

    view.rerender(
      React.createElement(AlbumsStateful, {
        images: randomImages,
        sortOrder: 'random',
        randomSeed: 7,
      }),
    );
    await waitFor(() => {
      expect(tileTitles()).toEqual(firstOrder);
    });
  });

  it('keeps viewer navigation inside the searched results', async () => {
    const searchImages = [
      { id: 'img-a', name: 'alpha.png', directoryId: 'C:/images', tags: ['match'] },
      { id: 'img-b', name: 'beta.png', directoryId: 'C:/images', tags: ['skip'] },
      { id: 'img-g', name: 'gamma.png', directoryId: 'C:/images', tags: ['match'] },
    ];
    const album = await storage!.createAlbum('Match set');
    await storage!.addImagesToAlbum(album.id, searchImages);

    const onImageClick = vi.fn();
    render(
      React.createElement(AlbumsStateful, {
        images: searchImages,
        searchQuery: 'match',
        searchMatcher: searchMatcherFor('match'),
        sortOrder: 'asc',
        onImageClick,
      }),
    );

    fireEvent.click(
      await screen.findByRole('button', { name: 'Open album Match set' }),
    );
    fireEvent.click(await screen.findByTitle('alpha.png'));

    expect(onImageClick).toHaveBeenCalledTimes(1);
    const sequence = onImageClick.mock.calls[0][2] as Array<{ id: string }>;
    // beta is filtered out, so prev/next cannot leave the result set.
    expect(sequence.map((entry) => entry.id)).toEqual(['img-a', 'img-g']);
  });

  it('hands the open album to the host grid in display order', async () => {
    const hostImages = [
      { id: 'img-b', name: 'b.png', directoryId: 'C:/images', lastModified: 100 },
      { id: 'img-a', name: 'a.png', directoryId: 'C:/images', lastModified: 200 },
    ];
    const album = await storage!.createAlbum('Grid set');
    await storage!.addImagesToAlbum(album.id, hostImages);
    const hostClick = vi.fn();
    const renderPhotoGrid = vi.fn((_spec: unknown) => (
      <div data-testid="host-grid" />
    ));

    render(
      React.createElement(AlbumsView!, {
        images: hostImages,
        sortOrder: 'asc',
        onImageClick: hostClick,
        renderPhotoGrid,
      }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open album Grid set' }),
    );
    await screen.findByTestId('host-grid');

    expect(renderPhotoGrid).toHaveBeenCalled();
    const spec = renderPhotoGrid.mock.calls[
      renderPhotoGrid.mock.calls.length - 1
    ][0] as {
      albumId: string;
      images: Array<{ id: string; name?: string }>;
      selectedImageIds: ReadonlySet<string>;
      onImageClick: (
        image: { id: string; name?: string },
        event: React.MouseEvent,
      ) => void;
    };

    expect(spec.albumId).toBe(album.id);
    expect(spec.images.map((image) => image.name)).toEqual(['a.png', 'b.png']);
    expect(spec.selectedImageIds).toBeInstanceOf(Set);

    // The package-bound click resolves the album order for the host.
    spec.onImageClick(spec.images[0], {} as React.MouseEvent);
    expect(hostClick).toHaveBeenCalledTimes(1);
    const [, , hostSequence] = hostClick.mock.calls[0] as [
      unknown,
      unknown,
      Array<{ name?: string }>,
    ];
    expect(hostSequence.map((image) => image.name)).toEqual(['a.png', 'b.png']);
  });

  it('offers Open in new window with the album id, name, and member ids', async () => {
    const album = await storage!.createAlbum('Training set');
    await storage!.addImagesToAlbum(album.id, [
      { id: 'img-a', name: 'a.png', directoryId: 'C:/images' },
    ]);
    const open = vi.fn();

    render(
      React.createElement(AlbumsStateful, { images, onOpenInNewWindow: open }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open album Training set' }),
    );
    await screen.findByRole('heading', { name: 'Training set' });

    const button = (await screen.findByRole('button', {
      name: 'Open in new window',
    })) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);

    expect(open).toHaveBeenCalledWith({
      id: album.id,
      name: 'Training set',
      imageIds: ['img-a'],
    });
  });

  it('opens an overview card in a new window on Ctrl/Cmd+click without opening it first', async () => {
    const album = await storage!.createAlbum('Training set');
    await storage!.addImagesToAlbum(album.id, [
      { id: 'img-a', name: 'a.png', directoryId: 'C:/images' },
      { id: 'img-b', name: 'b.png', directoryId: 'C:/images' },
    ]);
    const open = vi.fn();

    render(
      React.createElement(AlbumsStateful, { images, onOpenInNewWindow: open }),
    );
    const card = await screen.findByRole('button', {
      name: 'Open album Training set',
    });
    fireEvent.click(card, { ctrlKey: true });

    await waitFor(() =>
      expect(open).toHaveBeenCalledWith({
        id: album.id,
        name: 'Training set',
        imageIds: ['img-a', 'img-b'],
      }),
    );
    // Cmd+click behaves like Ctrl+click on macOS.
    fireEvent.click(card, { metaKey: true });
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));

    // The overview stays put; the detail view is never opened.
    expect(screen.queryByRole('heading', { name: 'Training set' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Open in new window' }),
    ).toBeNull();
  });

  it('falls back to the detail view on Ctrl+click without a host window handler', async () => {
    await storage!.createAlbum('Training set');

    render(React.createElement(AlbumsStateful, { images }));
    const card = await screen.findByRole('button', {
      name: 'Open album Training set',
    });
    fireEvent.click(card, { ctrlKey: true });

    expect(
      await screen.findByRole('heading', { name: 'Training set' }),
    ).toBeTruthy();
  });
});

describe.skipIf(
  !imageAlbumsSectionModules[IMAGE_ALBUMS_SECTION_KEY] ||
    !albumStorageModules[ALBUM_STORAGE_KEY],
)('ImageAlbumsSection', () => {
  let Section: React.ComponentType<Record<string, unknown>> | null = null;
  let storage: AlbumStorageModule | null = null;

  beforeAll(async () => {
    const sectionModule = (await imageAlbumsSectionModules[IMAGE_ALBUMS_SECTION_KEY]()) as {
      default: React.ComponentType<Record<string, unknown>>;
    };
    Section = sectionModule.default;
    storage = (await albumStorageModules[ALBUM_STORAGE_KEY]()) as unknown as AlbumStorageModule;
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  it('lists this image’s albums and adds/removes memberships', async () => {
    await storage!.createAlbum('Favourites');
    await storage!.createAlbum('Training');

    render(
      React.createElement(Section!, {
        imageId: 'img-a',
        imageName: 'a.png',
        directoryId: 'C:/images',
      }),
    );

    expect(await screen.findByText('Not in any album yet.')).toBeTruthy();

    // Add to Favourites.
    fireEvent.click(screen.getByRole('button', { name: /add to album/i }));
    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Favourites/ }));

    expect(await screen.findByText(/Added to .Favourites./)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Remove from Favourites' })).toBeTruthy();
    });
    // The storage read agrees with the rendered list.
    expect((await storage!.listAlbumsForImage('img-a')).map((album) => album.name)).toEqual([
      'Favourites',
    ]);

    // The album just added is no longer offered.
    fireEvent.click(screen.getByRole('button', { name: /add to album/i }));
    const menuAfterAdd = await screen.findByRole('menu');
    expect(
      within(menuAfterAdd).queryByRole('menuitem', { name: /Favourites/ }),
    ).toBeNull();
    fireEvent.click(within(menuAfterAdd).getByRole('menuitem', { name: /Training/ }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Remove from Training' })).toBeTruthy();
    });

    // Remove from Favourites only.
    fireEvent.click(screen.getByRole('button', { name: 'Remove from Favourites' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Remove from Favourites' })).toBeNull();
    });
    expect(screen.getByRole('button', { name: 'Remove from Training' })).toBeTruthy();
  });
});
