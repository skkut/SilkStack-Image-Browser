import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
  const generateWithImage = vi.fn();
  const dispose = vi.fn();
  const initialize = vi.fn();
  const createVisionChatGenerator = vi.fn();
  const readFile = vi.fn();
  const fakeGen = {
    initialize,
    dispose,
    generateWithImage,
    lastRawResponse: '',
  };
  return {
    fakeGen,
    generateWithImage,
    dispose,
    initialize,
    createVisionChatGenerator,
    readFile,
  };
});

vi.mock('../services/aiBridge', () => ({
  createVisionChatGenerator: state.createVisionChatGenerator,
}));

import {
  ALBUM_CAPTION_PROMPT,
  ensureAlbumCaptionModel,
  generateAlbumCaptionFromFile,
  getAlbumCaptionModelState,
  releaseAlbumCaptionModel,
  subscribeAlbumCaptionModel,
} from '../services/albumCaptionService';

describe('albumCaptionService', () => {
  beforeEach(() => {
    releaseAlbumCaptionModel();
    state.createVisionChatGenerator.mockReset().mockResolvedValue(state.fakeGen);
    state.initialize.mockReset().mockResolvedValue(undefined);
    state.dispose.mockReset();
    state.generateWithImage.mockReset().mockResolvedValue('  a red fox in snow  ');
    state.readFile.mockReset().mockResolvedValue({
      success: true,
      data: new Uint8Array([1, 2, 3]),
    });
    (window as any).electronAPI = { readFile: state.readFile };
  });

  afterEach(() => {
    releaseAlbumCaptionModel();
    (window as any).electronAPI = undefined;
  });

  it('loads the vision model lazily, reports progress, and reuses it for the same model', async () => {
    let progressCb: ((report: { progress: number; text: string }) => void) | undefined;
    state.createVisionChatGenerator.mockImplementation(
      async (_modelId: string, onProgress: typeof progressCb) => {
        progressCb = onProgress;
        return state.fakeGen;
      },
    );
    state.initialize.mockImplementation(async () => {
      progressCb?.({ progress: 0.4, text: 'Fetching params' });
    });

    const seen: Array<[number, string]> = [];
    const generator = await ensureAlbumCaptionModel('vision-model', (p, t) => seen.push([p, t]));

    expect(generator).toBe(state.fakeGen);
    expect(state.createVisionChatGenerator).toHaveBeenCalledWith(
      'vision-model',
      expect.any(Function),
      {},
    );
    expect(seen).toEqual([[0.4, 'Fetching params']]);
    expect(getAlbumCaptionModelState()).toEqual({
      modelId: 'vision-model',
      status: 'ready',
      progress: 1,
      text: 'Model ready',
      error: null,
    });

    // Ready engine for the same model — no second load or initialize.
    const again = await ensureAlbumCaptionModel('vision-model');
    expect(again).toBe(state.fakeGen);
    expect(state.createVisionChatGenerator).toHaveBeenCalledTimes(1);
    expect(state.initialize).toHaveBeenCalledTimes(1);
  });

  it('disposes the old engine when switching models and notifies subscribers', async () => {
    const nextGen = { ...state.fakeGen, dispose: vi.fn() };
    state.createVisionChatGenerator
      .mockResolvedValueOnce(state.fakeGen)
      .mockResolvedValueOnce(nextGen);
    const listener = vi.fn();
    const unsubscribe = subscribeAlbumCaptionModel(listener);

    await ensureAlbumCaptionModel('model-a');
    await ensureAlbumCaptionModel('model-b');

    expect(state.dispose).toHaveBeenCalledTimes(1);
    expect(nextGen.dispose).not.toHaveBeenCalled();
    expect(state.createVisionChatGenerator).toHaveBeenLastCalledWith(
      'model-b',
      expect.any(Function),
      {},
    );
    expect(getAlbumCaptionModelState().modelId).toBe('model-b');
    expect(listener).toHaveBeenCalled();
    unsubscribe();

    releaseAlbumCaptionModel();
    expect(nextGen.dispose).toHaveBeenCalledTimes(1);
    expect(getAlbumCaptionModelState()).toMatchObject({
      modelId: null,
      status: 'idle',
    });
  });

  it('reports a failure when the generator cannot be created', async () => {
    state.createVisionChatGenerator.mockResolvedValue(null);
    await expect(ensureAlbumCaptionModel('vision-model')).rejects.toThrow(
      'AI captioning is unavailable',
    );
    expect(getAlbumCaptionModelState()).toMatchObject({
      modelId: 'vision-model',
      status: 'error',
    });
  });

  it('disposes the generator and records an error when initialize fails', async () => {
    state.initialize.mockRejectedValue(new Error('Failed to fetch'));
    await expect(ensureAlbumCaptionModel('vision-model')).rejects.toThrow('Failed to fetch');
    expect(state.dispose).toHaveBeenCalledTimes(1);
    expect(getAlbumCaptionModelState()).toMatchObject({
      status: 'error',
      error: 'Failed to fetch',
    });
  });

  it('reads the image file as a data URL and generates a trimmed caption', async () => {
    const caption = await generateAlbumCaptionFromFile(
      'C:\\images\\cat.png',
      'vision-model',
      'image/png',
    );

    expect(caption).toBe('a red fox in snow');
    expect(state.readFile).toHaveBeenCalledWith('C:\\images\\cat.png');
    expect(state.generateWithImage).toHaveBeenCalledWith(
      'data:image/png;base64,AQID',
      ALBUM_CAPTION_PROMPT,
      { maxTokens: 96, temperature: 0.2 },
    );
  });

  it('derives the MIME type from the extension and rejects unsupported files', async () => {
    await generateAlbumCaptionFromFile('C:\\images\\pic.webp', 'vision-model');
    expect(state.generateWithImage.mock.calls[0][0]).toMatch(/^data:image\/webp;base64,/);

    await expect(
      generateAlbumCaptionFromFile('C:\\images\\notes.txt', 'vision-model'),
    ).rejects.toThrow('Unsupported image type');
    expect(state.readFile).toHaveBeenCalledTimes(1);
  });

  it('surfaces read failures', async () => {
    state.readFile.mockResolvedValue({
      success: false,
      error: 'Access denied',
      errorType: 'PERMISSION_DENIED',
    });
    await expect(
      generateAlbumCaptionFromFile('C:\\images\\hidden.png', 'vision-model'),
    ).rejects.toThrow('Access denied');
  });

  it('serializes concurrent caption calls on the single chat engine', async () => {
    let releaseFirst: (value: string) => void = () => {};
    state.generateWithImage
      .mockReset()
      .mockImplementationOnce(
        () => new Promise<string>((resolve) => { releaseFirst = resolve; }),
      )
      .mockResolvedValueOnce('second');

    const first = generateAlbumCaptionFromFile('C:\\images\\a.png', 'vision-model');
    const second = generateAlbumCaptionFromFile('C:\\images\\b.png', 'vision-model');
    await Promise.resolve();
    // The second call must not start while the first is still running.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(state.generateWithImage).toHaveBeenCalledTimes(1);

    releaseFirst('first');
    await expect(first).resolves.toBe('first');
    await expect(second).resolves.toBe('second');
    expect(state.generateWithImage).toHaveBeenCalledTimes(2);
  });
});
