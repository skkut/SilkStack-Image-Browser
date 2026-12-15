import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

// The tester is a pure harness: aiBridge, the catalog accessor and the
// settings store are mocked; a model load only happens on an explicit click.
const state = vi.hoisted(() => {
  const HERMES_ID = 'Hermes-3-Llama-3.2-3B-q4f16_1-MLC';
  const GEMMA_ID = 'gemma-4-E2B-it-vision-q4f16_1-MLC';
  const hermes = {
    modelId: HERMES_ID,
    label: 'Hermes 3 3B',
    vram: '~2.0 GB',
    tier: 'mid' as const,
    description: 'text-only chat model',
    capabilities: [] as string[],
  };
  const gemma = {
    modelId: GEMMA_ID,
    label: 'Gemma 4 E2B',
    vram: '~3.7 GB',
    tier: 'high' as const,
    description: 'vision chat model',
    capabilities: ['vision'],
  };
  return {
    HERMES_ID,
    GEMMA_ID,
    hermes,
    gemma,
    aiTagModelValue: '',
    isAiAvailable: vi.fn(),
    getAiLoadError: vi.fn(),
    createVisionChatGenerator: vi.fn(),
    getTagModelOptions: vi.fn(),
    fakeGen: {
      initialize: vi.fn(),
      dispose: vi.fn(),
      generateWithImage: vi.fn(),
      generateText: vi.fn(),
      lastRawResponse: '',
    },
  };
});

vi.mock('../services/aiBridge', () => ({
  TAG_GENERATION_MODEL_ID: state.HERMES_ID,
  isAiAvailable: state.isAiAvailable,
  getAiLoadError: state.getAiLoadError,
  createVisionChatGenerator: state.createVisionChatGenerator,
}));

vi.mock('../services/semanticSearchEngine', () => ({
  getTagModelOptions: state.getTagModelOptions,
}));

vi.mock('../store/useSettingsStore', () => ({
  useSettingsStore: { getState: () => ({ aiTagModel: state.aiTagModelValue }) },
}));

import DevVisionTester from '../components/DevVisionTester';

const DATA_URL = 'data:image/png;base64,AAAA';

function modelSelect(): HTMLSelectElement {
  return screen.getByLabelText('Auto-tag model') as HTMLSelectElement;
}

async function loadModels() {
  fireEvent.click(screen.getByRole('button', { name: 'Load models' }));
  await waitFor(() => expect(screen.getByText('Model ready')).toBeTruthy());
}

async function loadImageFromSource(source = DATA_URL) {
  fireEvent.change(screen.getByLabelText('or an image URL'), {
    target: { value: source },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Load image' }));
  await waitFor(() => expect(screen.getByAltText('Selected image')).toBeTruthy());
}

describe('DevVisionTester', () => {
  beforeEach(() => {
    state.aiTagModelValue = state.GEMMA_ID;
    state.isAiAvailable.mockReset().mockResolvedValue(true);
    state.getAiLoadError.mockReset().mockResolvedValue(null);
    state.createVisionChatGenerator.mockReset().mockResolvedValue(state.fakeGen);
    state.getTagModelOptions.mockReset().mockResolvedValue([state.hermes, state.gemma]);
    state.fakeGen.initialize.mockReset().mockResolvedValue(undefined);
    state.fakeGen.dispose.mockReset();
    state.fakeGen.generateWithImage.mockReset().mockResolvedValue('A red circle on blue.');
    state.fakeGen.generateText.mockReset().mockResolvedValue('4');
    // jsdom lacks matchMedia; the tester's theme effect needs it.
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never;
    (window as any).electronAPI = undefined;
  });

  afterEach(() => {
    (window as any).electronAPI = undefined;
  });

  it('shows the model picker with capability labels and loads nothing on mount', async () => {
    render(<DevVisionTester />);
    expect(screen.getByText('model not loaded')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load models' })).toBeTruthy();
    await waitFor(() => expect(state.getTagModelOptions).toHaveBeenCalled());
    await waitFor(() => expect(modelSelect().value).toBe(state.GEMMA_ID));
    expect(modelSelect().options.length).toBe(2);
    expect(screen.getByRole('option', { name: 'Gemma 4 E2B · ~3.7 GB · Vision' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Hermes 3 3B · ~2.0 GB' })).toBeTruthy();
    expect(screen.getByTestId('vision-model-capabilities').textContent).toBe('Vision');
    // Module availability is checked on mount; engine creation is not.
    await waitFor(() => expect(state.isAiAvailable).toHaveBeenCalled());
    expect(state.createVisionChatGenerator).not.toHaveBeenCalled();
    expect(state.fakeGen.initialize).not.toHaveBeenCalled();
  });

  it('defaults to the Settings auto-tag model when it is in the catalog', async () => {
    state.aiTagModelValue = state.GEMMA_ID;
    render(<DevVisionTester />);
    await waitFor(() => expect(state.getTagModelOptions).toHaveBeenCalled());
    expect(modelSelect().value).toBe(state.GEMMA_ID);
  });

  it('falls back to the first catalog option when the persisted model id is stale', async () => {
    state.aiTagModelValue = 'stale-old-model';
    render(<DevVisionTester />);
    await waitFor(() => expect(state.getTagModelOptions).toHaveBeenCalled());
    await waitFor(() => expect(modelSelect().value).toBe(state.HERMES_ID));
    expect(screen.getByTestId('vision-model-capabilities').textContent).toBe('Text only');
  });

  it('disables image description for a non-vision model but keeps text generation', async () => {
    state.aiTagModelValue = ''; // stock default = options[0] (Hermes, text-only)
    render(<DevVisionTester />);
    await waitFor(() => expect(state.getTagModelOptions).toHaveBeenCalled());
    await waitFor(() => expect(modelSelect().value).toBe(state.HERMES_ID));
    expect(screen.getByTestId('vision-model-capabilities').textContent).toBe('Text only');
    expect(screen.getByTestId('vision-capability-notice')).toBeTruthy();

    await loadModels();
    expect(state.createVisionChatGenerator).toHaveBeenCalledWith(
      state.HERMES_ID,
      expect.any(Function),
      { skipMasterCheck: true },
    );
    await loadImageFromSource(DATA_URL);

    const describeBtn = screen.getByRole('button', { name: 'Generate description' }) as HTMLButtonElement;
    expect(describeBtn.disabled).toBe(true);
    expect(describeBtn.title).toMatch(/no vision capability/);
    // Ctrl+Enter cannot bypass the capability gate either.
    fireEvent.keyDown(screen.getByLabelText('Image → text description'), {
      key: 'Enter',
      ctrlKey: true,
    });
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(/does not support vision/),
    );
    expect(state.fakeGen.generateWithImage).not.toHaveBeenCalled();
    expect(screen.getByTestId('vision-description-output').textContent).toContain(
      'Vision is not available',
    );

    // Text generation works with any Auto-Tag chat model.
    fireEvent.change(screen.getByLabelText('Text generation'), {
      target: { value: 'What is 2 + 2? Reply with just the number.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Generate text' }));
    await waitFor(() => expect(state.fakeGen.generateText).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('vision-text-output').textContent).toBe('4'));
  });

  it('enables image description once a vision-capable model is selected and loaded', async () => {
    state.aiTagModelValue = '';
    render(<DevVisionTester />);
    await waitFor(() => expect(modelSelect().value).toBe(state.HERMES_ID));

    fireEvent.change(modelSelect(), { target: { value: state.GEMMA_ID } });
    expect(modelSelect().value).toBe(state.GEMMA_ID);
    expect(screen.queryByTestId('vision-capability-notice')).toBeNull();
    expect(screen.getByTestId('vision-model-capabilities').textContent).toBe('Vision');

    await loadModels();
    expect(state.createVisionChatGenerator).toHaveBeenCalledWith(
      state.GEMMA_ID,
      expect.any(Function),
      { skipMasterCheck: true },
    );
    await loadImageFromSource(DATA_URL);
    const describeBtn = screen.getByRole('button', { name: 'Generate description' }) as HTMLButtonElement;
    expect(describeBtn.disabled).toBe(false);
  });

  it('switching models while loaded disposes and returns to idle; the next load uses the new id', async () => {
    render(<DevVisionTester />);
    await waitFor(() => expect(state.getTagModelOptions).toHaveBeenCalled());
    await loadModels();
    expect(screen.getByText('Model ready')).toBeTruthy();

    fireEvent.change(modelSelect(), { target: { value: state.HERMES_ID } });
    expect(state.fakeGen.dispose).toHaveBeenCalledTimes(1);
    expect(screen.getByText('model not loaded')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load models' })).toBeTruthy();
    expect(screen.queryByTestId('vision-capability-notice')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Load models' }));
    await waitFor(() =>
      expect(state.createVisionChatGenerator).toHaveBeenLastCalledWith(
        state.HERMES_ID,
        expect.any(Function),
        { skipMasterCheck: true },
      ),
    );
  });

  it('reports a missing AI module', async () => {
    state.isAiAvailable.mockResolvedValue(false);
    state.getAiLoadError.mockResolvedValue('module missing');
    render(<DevVisionTester />);
    await waitFor(() =>
      expect(screen.getByText(/AI intelligence module is not available/)).toBeTruthy(),
    );
    expect(screen.getByText(/module missing/)).toBeTruthy();
  });

  it('loads the model explicitly with skipMasterCheck and shows progress', async () => {
    let resolveInit: () => void = () => {};
    state.fakeGen.initialize.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveInit = resolve;
      }),
    );
    render(<DevVisionTester />);

    fireEvent.click(screen.getByRole('button', { name: 'Load models' }));
    await waitFor(() => expect(state.createVisionChatGenerator).toHaveBeenCalledTimes(1));
    const [modelId, onProgress, opts] = state.createVisionChatGenerator.mock.calls[0];
    expect(modelId).toBe(state.GEMMA_ID);
    expect(typeof onProgress).toBe('function');
    expect(opts).toEqual({ skipMasterCheck: true });

    onProgress({ progress: 0.42, text: 'Fetching weights' });
    await waitFor(() => expect(screen.getByText(/42% — Fetching weights/)).toBeTruthy());

    resolveInit();
    await waitFor(() => expect(screen.getByText('Model ready')).toBeTruthy());
    expect(state.fakeGen.initialize).toHaveBeenCalledTimes(1);
  });

  it('surfaces generator creation failures', async () => {
    state.createVisionChatGenerator.mockResolvedValue(null);
    render(<DevVisionTester />);
    fireEvent.click(screen.getByRole('button', { name: 'Load models' }));
    await waitFor(() =>
      expect(screen.getByText(/Failed to create the model generator/)).toBeTruthy(),
    );
    expect(screen.getByRole('button', { name: 'Retry: load models' })).toBeTruthy();
  });

  it('describes an image through generateWithImage and shows the result', async () => {
    render(<DevVisionTester />);
    await waitFor(() => expect(state.getTagModelOptions).toHaveBeenCalled());
    await loadModels();
    await loadImageFromSource(DATA_URL);

    const prompt = screen.getByLabelText('Image → text description');
    fireEvent.change(prompt, { target: { value: 'What shape is red?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate description' }));

    await waitFor(() => expect(state.fakeGen.generateWithImage).toHaveBeenCalledTimes(1));
    expect(state.fakeGen.generateWithImage).toHaveBeenCalledWith(
      DATA_URL,
      'What shape is red?',
      { maxTokens: 160, temperature: 0.2 },
    );
    await waitFor(() =>
      expect(screen.getByTestId('vision-description-output').textContent).toBe(
        'A red circle on blue.',
      ),
    );
  });

  it('keeps generation disabled until the model is ready and an image is loaded', async () => {
    render(<DevVisionTester />);
    await waitFor(() => expect(state.getTagModelOptions).toHaveBeenCalled());
    const describeBtn = () =>
      screen.getByRole('button', { name: 'Generate description' }) as HTMLButtonElement;

    expect(describeBtn().disabled).toBe(true);
    await loadModels();
    // No image yet → still disabled.
    expect(describeBtn().disabled).toBe(true);
    await loadImageFromSource();
    expect(describeBtn().disabled).toBe(false);
  });

  it('reads a picked image file into a data URL', async () => {
    render(<DevVisionTester />);
    await waitFor(() => expect(state.getTagModelOptions).toHaveBeenCalled());
    await loadModels();
    const file = new File([new Uint8Array([1, 2, 3])], 'pic.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Choose image file'), {
      target: { files: [file] },
    });
    await waitFor(() => expect(screen.getByAltText('Selected image')).toBeTruthy());
    expect(screen.getByText(/pic\.png/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Generate description' }));
    await waitFor(() => expect(state.fakeGen.generateWithImage).toHaveBeenCalledTimes(1));
    const [imageArg] = state.fakeGen.generateWithImage.mock.calls[0];
    // 'AQID' is base64 for bytes [1, 2, 3].
    expect(imageArg).toBe('data:image/png;base64,AQID');
  });

  it('loads an http(s) image URL directly and passes it to generateWithImage', async () => {
    render(<DevVisionTester />);
    await waitFor(() => expect(state.getTagModelOptions).toHaveBeenCalled());
    await loadModels();
    await loadImageFromSource('https://example.com/cat.png');

    fireEvent.click(screen.getByRole('button', { name: 'Generate description' }));
    await waitFor(() => expect(state.fakeGen.generateWithImage).toHaveBeenCalledTimes(1));
    expect(state.fakeGen.generateWithImage.mock.calls[0][0]).toBe('https://example.com/cat.png');
  });

  it('rejects a non-URL image source', async () => {
    render(<DevVisionTester />);
    fireEvent.change(screen.getByLabelText('or an image URL'), {
      target: { value: 'C:\\images\\notes.txt' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load image' }));
    await waitFor(() =>
      expect(screen.getByText(/Enter an http\(s\) or data:image URL/)).toBeTruthy(),
    );
    expect(screen.queryByAltText('Selected image')).toBeNull();
  });

  it('generates text-only completions through the same engine', async () => {
    render(<DevVisionTester />);
    await waitFor(() => expect(state.getTagModelOptions).toHaveBeenCalled());
    await loadModels();

    const prompt = screen.getByLabelText('Text generation');
    fireEvent.change(prompt, { target: { value: 'What is 2 + 2? Reply with just the number.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate text' }));

    await waitFor(() => expect(state.fakeGen.generateText).toHaveBeenCalledTimes(1));
    expect(state.fakeGen.generateText).toHaveBeenCalledWith(
      'What is 2 + 2? Reply with just the number.',
      { maxTokens: 240, temperature: 0.7 },
    );
    await waitFor(() =>
      expect(screen.getByTestId('vision-text-output').textContent).toBe('4'),
    );
  });

  it('surfaces generation errors and keeps the previous result cleared', async () => {
    state.fakeGen.generateWithImage.mockRejectedValue(new Error('device lost'));
    render(<DevVisionTester />);
    await waitFor(() => expect(state.getTagModelOptions).toHaveBeenCalled());
    await loadModels();
    await loadImageFromSource();
    fireEvent.click(screen.getByRole('button', { name: 'Generate description' }));
    await waitFor(() =>
      expect(screen.getByText(/Description failed: device lost/)).toBeTruthy(),
    );
    expect(screen.getByTestId('vision-description-output').textContent).not.toContain('red circle');
  });

  it('disposes the generator on unmount', async () => {
    const { unmount } = render(<DevVisionTester />);
    await waitFor(() => expect(state.getTagModelOptions).toHaveBeenCalled());
    await loadModels();
    unmount();
    expect(state.fakeGen.dispose).toHaveBeenCalledTimes(1);
  });
});
