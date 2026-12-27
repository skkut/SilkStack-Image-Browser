import { describe, it, expect, vi, beforeEach } from "vitest";

// The stores read localStorage at module load, and this jsdom setup ships a
// non-functional localStorage — stub it before any module import. Same harness
// as image-modal-minimap.test.tsx.
vi.hoisted(() => {
  const store = new Map<string, string>();
  const makeStorage = () =>
    ({
      getItem: vi.fn((key: string) => store.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        store.set(key, String(value));
      }),
      removeItem: vi.fn((key: string) => {
        store.delete(key);
      }),
      clear: vi.fn(() => store.clear()),
      length: 0,
      key: vi.fn(() => null),
      __store: store,
    }) as unknown as Storage;
  global.localStorage = makeStorage();
  global.sessionStorage = makeStorage();
  // jsdom ships no ResizeObserver — ImageModal observes the zoom container.
  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  global.ResizeObserver = ResizeObserverMock as any;
});

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ImageModal from '../components/ImageModal';
import type { IndexedImage } from '../types';

/**
 * The viewer's zoom ceiling is relative to the fitted image (MAX_ZOOM = 10x),
 * which for a large upscale sits *below* the image's actual size. These tests
 * cover the fix: the ceiling grows to at least the 1:1 scale, the existing 10x
 * behaviour is unchanged for everything that already reached 100% inside it,
 * and the new 100% button jumps straight to actual size.
 */

function makeImage(overrides: Partial<IndexedImage> = {}): IndexedImage {
  return {
    id: 'dir::test.png',
    name: 'test.png',
    handle: {} as FileSystemFileHandle,
    metadata: {},
    metadataString: '',
    lastModified: Date.now(),
    models: [],
    loras: [],
    scheduler: '',
    thumbnailUrl: 'blob:thumb',
    ...overrides,
  } as IndexedImage;
}

const picture = () => screen.getByAltText('test.png') as HTMLImageElement;
const slider = () => screen.getByTitle('Adjust zoom') as HTMLInputElement;
const zoomInButton = () => screen.getByTitle('Zoom In') as HTMLButtonElement;
const zoomOutButton = () => screen.getByTitle('Zoom Out') as HTMLButtonElement;
const actualSizeButton = () =>
  screen.getByTitle('Actual Size (100%)') as HTMLButtonElement;

const percentReadout = () =>
  document.querySelector('.zoom-controls .font-mono')?.textContent?.replace(/\s/g, '');

const zoomScale = () => {
  const match = picture().style.transform.match(/scale\(([\d.]+)\)/);
  return match ? parseFloat(match[1]) : NaN;
};

/**
 * Hand the modal the sizes jsdom cannot lay out: the `naturalWidth` the image
 * was decoded at and the `clientWidth` the browser fitted it to at zoom 1. A
 * load event is what makes the modal re-measure, matching the real image swap.
 */
const stubImageSizes = (
  naturalWidth: number,
  naturalHeight: number,
  fittedWidth: number,
  fittedHeight: number,
) => {
  const container = document.getElementById('image-zoom-container')!;
  const img = picture();
  for (const [element, width, height] of [
    [container, 800, 600],
    [img, fittedWidth, fittedHeight],
  ] as const) {
    Object.defineProperty(element, 'clientWidth', { value: width, configurable: true });
    Object.defineProperty(element, 'clientHeight', { value: height, configurable: true });
  }
  Object.defineProperty(img, 'naturalWidth', { value: naturalWidth, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: naturalHeight, configurable: true });
  fireEvent.load(img);
};

beforeEach(() => {
  (global.localStorage as any).__store.clear();
  (window as any).electronAPI = {};
});

describe('ImageModal — 100% zoom for large images', () => {
  it('raises the ceiling to the 1:1 scale for a file whose fit is under a tenth', () => {
    // 12000x9000 (108 MP) fitted to 800x600: 800/12000 = 0.0667, so 1:1
    // needs 15x — beyond the old 10x ceiling.
    render(<ImageModal image={makeImage()} onClose={() => {}} />);
    stubImageSizes(12000, 9000, 800, 600);

    expect(slider().max).toBe('15');
    expect(percentReadout()).toBe('7%');

    expect(actualSizeButton().disabled).toBe(false);
    fireEvent.click(actualSizeButton());

    expect(zoomScale()).toBe(15);
    expect(percentReadout()).toBe('100%');
    expect(actualSizeButton().disabled).toBe(true);
    expect(zoomInButton().disabled).toBe(true);
    expect(screen.getByTitle('Reset Zoom')).toBeTruthy();
    expect((screen.getByTitle('Reset Zoom') as HTMLButtonElement).disabled).toBe(false);
  });

  it('lets the wheel and buttons zoom past the old 10x ceiling', () => {
    render(<ImageModal image={makeImage()} onClose={() => {}} />);
    stubImageSizes(12000, 9000, 800, 600);

    // Slider reaches values the old MAX_ZOOM refused.
    fireEvent.change(slider(), { target: { value: '11' } });
    expect(zoomScale()).toBe(11);

    // And the buttons step on to the ceiling, then stop there.
    fireEvent.click(zoomInButton());
    expect(zoomScale()).toBe(11.5);
    expect(zoomInButton().disabled).toBe(false);

    for (let i = 0; i < 10; i += 1) {
      if (!zoomInButton().disabled) fireEvent.click(zoomInButton());
    }
    expect(zoomScale()).toBe(15);
    expect(zoomInButton().disabled).toBe(true);

    // Zooming out comes back down in the old absolute steps.
    fireEvent.click(zoomOutButton());
    expect(zoomScale()).toBe(14.5);
  });

  it('keeps the 10x ceiling for a file that reaches 100% inside it', () => {
    // 8000x4000 (32 MP) fitted to 800x400: 1:1 is exactly 10x.
    render(<ImageModal image={makeImage()} onClose={() => {}} />);
    stubImageSizes(8000, 4000, 800, 400);

    expect(slider().max).toBe('10');
    expect(percentReadout()).toBe('10%');
    expect(actualSizeButton().disabled).toBe(false);

    fireEvent.click(actualSizeButton());
    expect(zoomScale()).toBe(10);
    expect(percentReadout()).toBe('100%');
    expect(zoomInButton().disabled).toBe(true);
  });

  it('keeps the 10x ceiling and the fit percentage for a small image', () => {
    // 800x400 fitted 1:1: zoom 1 already is 100%, so the button starts dead
    // and the range still runs to 10x as it always has.
    render(<ImageModal image={makeImage()} onClose={() => {}} />);
    stubImageSizes(800, 400, 800, 400);

    expect(slider().max).toBe('10');
    expect(percentReadout()).toBe('100%');
    expect(actualSizeButton().disabled).toBe(true);

    fireEvent.click(zoomInButton());
    expect(zoomScale()).toBe(1.5);
    expect(percentReadout()).toBe('150%');
    expect(actualSizeButton().disabled).toBe(false);

    fireEvent.click(actualSizeButton());
    expect(zoomScale()).toBe(1);
    expect(percentReadout()).toBe('100%');
    expect(actualSizeButton().disabled).toBe(true);
  });

  it('places the 100% button immediately before Reset', () => {
    render(<ImageModal image={makeImage()} onClose={() => {}} />);
    const actual = actualSizeButton();
    const reset = screen.getByTitle('Reset Zoom');
    expect(actual.nextElementSibling).toBe(reset);
  });
});
