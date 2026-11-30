/**
 * The footer zoom slider chooses its settings bucket from the active tab.
 * Albums got a bucket of its own (it used to follow the library), so this
 * guards the mapping that keeps album zooming from moving the library grid.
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

describe('ImageSizeSlider on the Albums tab', () => {
  it('reads and writes the albums bucket, leaving the library size alone', async () => {
    const { useSettingsStore } = await import('../store/useSettingsStore');
    const { useImageStore } = await import('../store/useImageStore');
    const ImageSizeSlider = (await import('../components/ImageSizeSlider'))
      .default;

    useSettingsStore.getState().setViewZoomLevel('library', 220);
    useSettingsStore.getState().setViewZoomLevel('albums', 340);
    useImageStore.setState({ activeView: 'albums' });

    render(React.createElement(ImageSizeSlider));

    const slider = screen.getByTitle('Scroll to adjust zoom') as HTMLInputElement;
    expect(slider.value).toBe('340');

    fireEvent.change(slider, { target: { value: '430' } });

    expect(useSettingsStore.getState().viewZoomLevels.albums).toBe(430);
    expect(useSettingsStore.getState().viewZoomLevels.library).toBe(220);
  });
});
