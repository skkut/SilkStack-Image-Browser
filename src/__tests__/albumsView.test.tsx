import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach, beforeAll } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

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
    render(React.createElement(AlbumsView!, { images }));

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

    // Select one photo and remove it from the album only. The header's bulk
    // action and the card's hover X share an accessible name, so take the
    // bulk control (first in DOM order).
    fireEvent.click(screen.getAllByRole('button', { name: 'Select photo' })[0]);
    fireEvent.click(screen.getAllByRole('button', { name: /remove from album/i })[0]);

    await waitFor(() => {
      expect(screen.queryByTitle('a.png')).toBeNull();
    });
    expect(screen.getByTitle('b.png')).toBeTruthy();
    expect(await screen.findByText('1 photo removed from the album.')).toBeTruthy();
  });

  it('returns to the overview and shows the album card with its count', async () => {
    render(React.createElement(AlbumsView!, { images }));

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
      React.createElement(AlbumsView!, {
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
      React.createElement(AlbumsView!, {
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
      React.createElement(AlbumsView!, {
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
      React.createElement(AlbumsView!, {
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
      React.createElement(AlbumsView!, { images: allImages }),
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
      React.createElement(AlbumsView!, {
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
      React.createElement(AlbumsView!, {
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
      React.createElement(AlbumsView!, { images: allImages }),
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
      React.createElement(AlbumsView!, {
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
      React.createElement(AlbumsView!, {
        images: allImages,
        unavailableDirectoryIds: new Set<string>(),
      }),
    );
    expect(await screen.findByTitle('offline.png')).toBeTruthy();
    expect(screen.getByText('2 photos')).toBeTruthy();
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
