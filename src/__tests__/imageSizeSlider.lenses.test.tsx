/**
 * The footer zoom slider chooses its settings bucket from the active tab.
 * Lenses has its own bucket so resizing its cards/grid never moves the
 * library or Albums grid.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';

vi.hoisted(() => {
  const mock = {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    length: 0,
    key: vi.fn(),
  };
  global.localStorage = mock as unknown as Storage;
});

describe('ImageSizeSlider on the Lenses tab', () => {
  it('reads and writes the lenses bucket, leaving the other sizes alone', async () => {
    const { useSettingsStore } = await import('../store/useSettingsStore');
    const { useImageStore } = await import('../store/useImageStore');
    const ImageSizeSlider = (await import('../components/ImageSizeSlider'))
      .default;

    useSettingsStore.getState().setViewZoomLevel('library', 220);
    useSettingsStore.getState().setViewZoomLevel('albums', 340);
    useSettingsStore.getState().setViewZoomLevel('lenses', 280);
    useImageStore.setState({ activeView: 'lenses' });

    render(React.createElement(ImageSizeSlider));

    const slider = screen.getByTitle('Scroll to adjust zoom') as HTMLInputElement;
    expect(slider.value).toBe('280');

    fireEvent.change(slider, { target: { value: '420' } });

    expect(useSettingsStore.getState().viewZoomLevels.lenses).toBe(420);
    expect(useSettingsStore.getState().viewZoomLevels.albums).toBe(340);
    expect(useSettingsStore.getState().viewZoomLevels.library).toBe(220);
  });
});
