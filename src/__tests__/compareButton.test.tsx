import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { IndexedImage } from '../types';
import CompareButton from '../components/CompareButton';

// The closed-source module's rule is unit-tested in its own package. Here we
// pin the host wiring: the button appears only when the module, the licence,
// the desktop bridge and the predicate all agree, and clicking it opens the
// window with the selected pair.
const access = vi.hoisted(() => ({ enabled: true }));

vi.mock('../services/aiFeatureAccess', () => ({
  useAiFeaturesEnabled: () => access.enabled,
}));

vi.mock('@ai-images-browser/ai-intelligence', () => ({
  canCompareImages: (images: Array<{ dimensions?: string }>) =>
    images.length === 2 &&
    typeof images[0]?.dimensions === 'string' &&
    images[0].dimensions === images[1].dimensions,
}));

const MODULE_AVAILABLE = import.meta.env.VITE_AI_FEATURES_AVAILABLE;
const originalElectronAPI = (window as unknown as { electronAPI?: unknown }).electronAPI;

function makeImage(overrides: Record<string, unknown> = {}): IndexedImage {
  return {
    id: 'dir1::a.png',
    name: 'a.png',
    directoryId: 'dir1',
    dimensions: '1024x1024',
    fileType: 'image/png',
    metadata: {},
    handle: { _filePath: 'C:\\Images\\a.png' },
    ...overrides,
  } as unknown as IndexedImage;
}

const directories = [{ id: 'dir1', path: 'C:\\Images' }];

/** Let the lazy module import and the effect that consumes it settle. */
async function flushModuleLoad(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  access.enabled = true;
  (window as any).electronAPI = {
    openCompareWindow: vi.fn(async () => ({ success: true, windowId: 5 })),
  };
});

afterEach(() => {
  if (originalElectronAPI === undefined) {
    delete (window as any).electronAPI;
  } else {
    (window as any).electronAPI = originalElectronAPI;
  }
  vi.clearAllMocks();
});

describe.skipIf(!MODULE_AVAILABLE)('CompareButton', () => {
  it('appears for two same-shaped images and opens the compare window', async () => {
    const open = (window as any).electronAPI.openCompareWindow as ReturnType<typeof vi.fn>;

    render(
      <CompareButton
        selectedImages={[
          makeImage({ id: 'dir1::left.png', name: 'left.png' }),
          makeImage({ id: 'dir1::right.png', name: 'right.png' }),
        ]}
        directories={directories}
      />,
    );

    const button = await screen.findByRole('button', {
      name: 'Compare selected images',
    });
    fireEvent.click(button);

    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    const payload = open.mock.calls[0][0];
    expect(payload.left.name).toBe('left.png');
    expect(payload.right.name).toBe('right.png');
  });

  it('stays hidden when the aspect ratios differ', async () => {
    render(
      <CompareButton
        selectedImages={[
          makeImage({ dimensions: '1024x1024' }),
          makeImage({ id: 'dir1::b.png', name: 'b.png', dimensions: '1024x1536' }),
        ]}
        directories={directories}
      />,
    );

    await flushModuleLoad();
    expect(
      screen.queryByRole('button', { name: 'Compare selected images' }),
    ).toBeNull();
  });

  it('stays hidden unless exactly two images are selected', async () => {
    render(
      <CompareButton selectedImages={[makeImage()]} directories={directories} />,
    );

    await flushModuleLoad();
    expect(
      screen.queryByRole('button', { name: 'Compare selected images' }),
    ).toBeNull();
  });

  it('stays hidden when either selected file is a video', async () => {
    render(
      <CompareButton
        selectedImages={[
          makeImage({ name: 'clip.mp4', fileType: 'video/mp4' }),
          makeImage({ id: 'dir1::b.png', name: 'b.png' }),
        ]}
        directories={directories}
      />,
    );

    await flushModuleLoad();
    expect(
      screen.queryByRole('button', { name: 'Compare selected images' }),
    ).toBeNull();
  });

  it('stays hidden without a licence', async () => {
    access.enabled = false;

    render(
      <CompareButton
        selectedImages={[
          makeImage(),
          makeImage({ id: 'dir1::b.png', name: 'b.png' }),
        ]}
        directories={directories}
      />,
    );

    await flushModuleLoad();
    expect(
      screen.queryByRole('button', { name: 'Compare selected images' }),
    ).toBeNull();
  });

  it('stays hidden in a browser build (no desktop bridge)', async () => {
    delete (window as any).electronAPI;

    render(
      <CompareButton
        selectedImages={[
          makeImage(),
          makeImage({ id: 'dir1::b.png', name: 'b.png' }),
        ]}
        directories={directories}
      />,
    );

    await flushModuleLoad();
    expect(
      screen.queryByRole('button', { name: 'Compare selected images' }),
    ).toBeNull();
  });
});
