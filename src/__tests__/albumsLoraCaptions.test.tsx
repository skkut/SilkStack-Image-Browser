import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach, beforeAll, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

// Resolve the real package components/storage through Vite's glob (same
// pattern as albumsView.test.tsx) so an open-source checkout without
// ai-intelligence skips the whole suite.
const ALBUM_VIEW_KEY = '../../ai-intelligence/src/components/AlbumsView.tsx';
const albumViewModules = import.meta.glob(
  '../../ai-intelligence/src/components/AlbumsView.tsx',
);
const ALBUM_STORAGE_KEY = '../../ai-intelligence/src/albums/albumsStorage.ts';
const albumStorageModules = import.meta.glob(
  '../../ai-intelligence/src/albums/albumsStorage.ts',
);

const ALBUMS_DB_NAME = 'silkstack-albums';

interface AlbumStorageModule {
  createAlbum: (name: string) => Promise<{ id: string; name: string }>;
  addImagesToAlbum: (
    albumId: string,
    images: Array<{ id: string; name?: string; directoryId?: string }>,
  ) => Promise<number>;
  saveAlbumCaption: (
    albumId: string,
    imageId: string,
    caption: string,
    options?: { source?: 'model' | 'manual'; modelId?: string },
  ) => Promise<unknown>;
  listAlbumCaptions: (
    albumId: string,
  ) => Promise<Array<{ albumId: string; imageId: string; caption: string; source: string }>>;
}

let AlbumsView: React.ComponentType<Record<string, unknown>> | null = null;
let storage: AlbumStorageModule | null = null;

async function resetDatabase(): Promise<void> {
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(ALBUMS_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => {
      /* wait for versionchange cleanup */
    };
  });
}

const images = [
  { id: 'img-a', name: 'a.png', directoryId: 'C:/images' },
  { id: 'img-b', name: 'b.png', directoryId: 'C:/images' },
];

interface MockAdapter {
  model: { available: boolean; modelId: string | null; label: string; reason?: string };
  modelStatus: {
    modelId: string | null;
    status: 'idle' | 'loading' | 'ready' | 'error';
    progress: number;
    text: string;
    error: string | null;
  };
  loadModel: ReturnType<typeof vi.fn>;
  generateCaption: ReturnType<typeof vi.fn>;
  unloadModel: ReturnType<typeof vi.fn>;
  exportDataset: ReturnType<typeof vi.fn>;
  openFolder: ReturnType<typeof vi.fn>;
}

function makeAdapter(overrides: Partial<MockAdapter> = {}): MockAdapter {
  return {
    model: { available: true, modelId: 'vision-model', label: 'Gemma 4 E2B' },
    modelStatus: {
      modelId: 'vision-model',
      status: 'idle',
      progress: 0,
      text: '',
      error: null,
    },
    loadModel: vi.fn().mockResolvedValue(undefined),
    generateCaption: vi
      .fn()
      .mockImplementation(async (image: { name?: string }) => `caption for ${image.name}`),
    unloadModel: vi.fn(),
    exportDataset: vi.fn().mockResolvedValue({
      success: true,
      canceled: false,
      folder: 'C:\\export\\set',
      exported: 2,
      errors: [],
    }),
    openFolder: vi.fn(),
    ...overrides,
  };
}

async function openAlbumModal(adapter: MockAdapter, albumImages = images) {
  render(
    React.createElement(AlbumsView as React.ComponentType<Record<string, unknown>>, {
      images: albumImages,
      loraCaptions: adapter,
    }),
  );
  const card = await screen.findByRole('button', { name: 'Open album Training set' });
  fireEvent.click(card);
  await screen.findByRole('heading', { name: 'Training set' });
  const button = screen.getByRole('button', { name: /LoRA captions/i }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await screen.findByRole('dialog');
}

describe.skipIf(!albumViewModules[ALBUM_VIEW_KEY])('Albums LoRA captions', () => {
  beforeAll(async () => {
    AlbumsView = ((await albumViewModules[ALBUM_VIEW_KEY]()) as {
      default: React.ComponentType<Record<string, unknown>>;
    }).default;
    storage = (await albumStorageModules[
      ALBUM_STORAGE_KEY
    ]()) as unknown as AlbumStorageModule;
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  it('shows the LoRA captions entry only when the host provides an adapter', async () => {
    const album = await storage!.createAlbum('Training set');
    await storage!.addImagesToAlbum(album.id, images);

    // No adapter → no button (existing standalone/consumer behavior unchanged).
    const view = render(
      React.createElement(AlbumsView as React.ComponentType<Record<string, unknown>>, {
        images,
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Open album Training set' }));
    await screen.findByRole('heading', { name: 'Training set' });
    expect(screen.queryByRole('button', { name: /LoRA captions/i })).toBeNull();
    view.unmount();
  });

  it('generates captions for photos without one and saves them per album-image', async () => {
    const album = await storage!.createAlbum('Training set');
    await storage!.addImagesToAlbum(album.id, images);
    await storage!.saveAlbumCaption(album.id, 'img-a', 'manual caption kept', {
      source: 'manual',
    });
    const adapter = makeAdapter();
    await openAlbumModal(adapter);

    const dialog = screen.getByRole('dialog');
    await within(dialog).findByLabelText('Caption for a.png');
    expect(
      (within(dialog).getByLabelText('Caption for a.png') as HTMLTextAreaElement).value,
    ).toBe('manual caption kept');

    const generateAll = within(dialog).getByRole('button', { name: /Generate captions \(1\)/ });
    fireEvent.click(generateAll);

    await waitFor(() => expect(adapter.generateCaption).toHaveBeenCalledTimes(1));
    expect(adapter.generateCaption.mock.calls[0][0]).toMatchObject({ id: 'img-b' });
    expect(adapter.loadModel).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        (within(dialog).getByLabelText('Caption for b.png') as HTMLTextAreaElement).value,
      ).toBe('caption for b.png'),
    );
    expect(
      (within(dialog).getByLabelText('Caption for a.png') as HTMLTextAreaElement).value,
    ).toBe('manual caption kept');

    const stored = await storage!.listAlbumCaptions(album.id);
    expect(
      Object.fromEntries(stored.map((row) => [row.imageId, row])),
    ).toMatchObject({
      'img-a': { caption: 'manual caption kept', source: 'manual' },
      'img-b': { caption: 'caption for b.png', source: 'model' },
    });
    expect(within(dialog).getByText('Captioned 1 photo.')).toBeTruthy();
  });

  it('saves manual edits on blur and clears a caption', async () => {
    const album = await storage!.createAlbum('Training set');
    await storage!.addImagesToAlbum(album.id, images);
    const adapter = makeAdapter();
    await openAlbumModal(adapter);
    const dialog = screen.getByRole('dialog');
    const textarea = (await within(dialog).findByLabelText(
      'Caption for a.png',
    )) as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: '  a hand-written caption  ' } });
    fireEvent.blur(textarea);
    await waitFor(async () =>
      expect((await storage!.listAlbumCaptions(album.id))[0]).toMatchObject({
        imageId: 'img-a',
        caption: 'a hand-written caption',
        source: 'manual',
      }),
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear caption for a.png' }));
    await waitFor(async () => expect(await storage!.listAlbumCaptions(album.id)).toEqual([]));
    expect((within(dialog).getByLabelText('Caption for a.png') as HTMLTextAreaElement).value).toBe(
      '',
    );
  });

  it('generates and regenerates a single photo from its row', async () => {
    const album = await storage!.createAlbum('Training set');
    await storage!.addImagesToAlbum(album.id, images);
    const adapter = makeAdapter();
    await openAlbumModal(adapter);
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByLabelText('Caption for a.png');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Generate caption for a.png' }));
    await waitFor(() =>
      expect(
        (within(dialog).getByLabelText('Caption for a.png') as HTMLTextAreaElement).value,
      ).toBe('caption for a.png'),
    );
    expect(adapter.generateCaption).toHaveBeenCalledTimes(1);
    expect(adapter.generateCaption.mock.calls[0][0]).toMatchObject({ id: 'img-a' });

    adapter.generateCaption.mockResolvedValue('a better caption');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Regenerate caption for a.png' }));
    await waitFor(() =>
      expect(
        (within(dialog).getByLabelText('Caption for a.png') as HTMLTextAreaElement).value,
      ).toBe('a better caption'),
    );
    const stored = await storage!.listAlbumCaptions(album.id);
    expect(stored[0]).toMatchObject({ caption: 'a better caption', source: 'model' });
  });

  it('disables generation for a non-vision model but still allows edits/export', async () => {
    const album = await storage!.createAlbum('Training set');
    await storage!.addImagesToAlbum(album.id, images);
    await storage!.saveAlbumCaption(album.id, 'img-a', 'existing caption');
    const adapter = makeAdapter({
      model: {
        available: false,
        modelId: 'text-model',
        label: 'Qwen3 1.7B',
        reason: 'The selected Auto-Tag model has no vision capability.',
      },
    });
    await openAlbumModal(adapter);
    const dialog = screen.getByRole('dialog');

    expect(within(dialog).getByText(/AI captioning is unavailable/)).toBeTruthy();
    expect(within(dialog).getByText(/has no vision capability/)).toBeTruthy();
    expect(
      (within(dialog).getByRole('button', { name: /Generate captions/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    await within(dialog).findByLabelText('Caption for a.png');
    expect(
      (within(dialog).getByRole('button', { name: 'Generate caption for b.png' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    // Existing captions can still be exported without the model.
    expect(
      (within(dialog).getByRole('button', { name: /Export LoRA dataset/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it('shows the trigger word up front and exports directly on click', async () => {
    const album = await storage!.createAlbum('Training set');
    await storage!.addImagesToAlbum(album.id, images);
    await storage!.saveAlbumCaption(album.id, 'img-a', 'first caption');
    await storage!.saveAlbumCaption(album.id, 'img-b', 'second caption');
    const adapter = makeAdapter();
    await openAlbumModal(adapter);
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByLabelText('Caption for a.png');

    // The trigger word is at the top of the modal; the export summary sits in
    // the footer at the bottom. Both are visible before Export is clicked.
    const triggerSection = within(dialog).getByTestId('lora-trigger-section');
    const exportInfo = within(dialog).getByTestId('lora-export-info');
    expect(triggerSection).toBeTruthy();
    expect(
      triggerSection.compareDocumentPosition(exportInfo) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(dialog.textContent).toMatch(/2\s*captioned photos will be exported/);
    fireEvent.change(within(dialog).getByLabelText('Trigger word (optional)'), {
      target: { value: '  sks_style  ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /Export LoRA dataset/ }));

    await waitFor(() => expect(adapter.exportDataset).toHaveBeenCalledTimes(1));
    const [albumName, entries, options] = adapter.exportDataset.mock.calls[0];
    expect(albumName).toBe('Training set');
    expect(options).toEqual({ triggerWord: 'sks_style' });
    expect(
      entries.map((entry: { image: { id: string }; caption: string }) => [
        entry.image.id,
        entry.caption,
      ]),
    ).toEqual([
      ['img-a', 'first caption'],
      ['img-b', 'second caption'],
    ]);

    await waitFor(() => expect(dialog.textContent).toMatch(/Exported 2 photos with captions/));
    expect(dialog.textContent).toContain('C:\\export\\set');
    fireEvent.click(within(dialog).getByRole('button', { name: /Open folder/ }));
    expect(adapter.openFolder).toHaveBeenCalledWith('C:\\export\\set');
    const closeButtons = within(dialog).getAllByRole('button', { name: 'Close' });
    fireEvent.click(closeButtons[closeButtons.length - 1]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('skips videos and uncaptioned photos in the export summary', async () => {
    const album = await storage!.createAlbum('Training set');
    const mixed = [
      ...images,
      { id: 'img-video', name: 'clip.mp4', directoryId: 'C:/images', fileType: 'video/mp4' },
    ];
    await storage!.addImagesToAlbum(album.id, mixed);
    await storage!.saveAlbumCaption(album.id, 'img-a', 'first caption');
    const adapter = makeAdapter();
    await openAlbumModal(adapter, mixed);
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByLabelText('Caption for a.png');

    expect(within(dialog).queryByLabelText('Caption for clip.mp4')).toBeNull();
    expect(dialog.textContent).toMatch(/1 video skipped/);
    expect(dialog.textContent).toMatch(/1\s*captioned photo will be exported/);
    expect(dialog.textContent).toMatch(/1 uncaptioned photo is skipped/);
    expect(dialog.textContent).toMatch(/1 video is skipped/);
  });
});
