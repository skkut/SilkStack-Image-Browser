import { describe, it, expect, vi, beforeEach } from 'vitest';

// The stores read localStorage at module load, and this jsdom setup ships a
// non-functional localStorage — stub it (and sessionStorage, read by ImageModal)
// before any module import. Same harness as image-modal-minimap.test.tsx.
const storageStore = vi.hoisted(() => {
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
    }) as unknown as Storage;
  global.localStorage = makeStorage();
  global.sessionStorage = makeStorage();
  // jsdom ships no ResizeObserver — ImageModal observes the zoom container.
  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  global.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
  return store;
});

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ImageModal from '../components/ImageModal';
import type { IndexedImage } from '../types';

/**
 * The viewer's floating controls (count, navigation, zoom stack + minimap and
 * the action buttons) hide with the rest of the picture when nothing is being
 * hovered, and come back as one set the moment any cluster is hovered.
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

const CLUSTER_IDS = [
  'viewer-overlay-count',
  'viewer-overlay-prev',
  'viewer-overlay-next',
  'viewer-overlay-zoom',
  'viewer-overlay-actions',
  'viewer-overlay-close',
] as const;

const cluster = (id: (typeof CLUSTER_IDS)[number]) => screen.getByTestId(id);

/** The pieces that accept clicks, whose pointer events follow visibility. */
const interactivePieces = () => [
  screen.getByText('←'),
  screen.getByText('→'),
  screen.getByTitle('Zoom In').closest('.zoom-controls')!,
  screen.getByTitle('Fullscreen (Enter)'),
  screen.getByTitle('Close'),
];

const renderViewer = () =>
  render(
    <ImageModal
      image={makeImage()}
      onClose={() => {}}
      currentIndex={1}
      totalImages={5}
      onNavigatePrevious={() => {}}
      onNavigateNext={() => {}}
    />,
  );

const expectControlsHidden = () => {
  for (const id of CLUSTER_IDS) {
    const el = cluster(id);
    expect(el.className).toContain('opacity-0');
    expect(el.className).not.toContain('opacity-100');
  }
  for (const el of interactivePieces()) {
    expect(el.className).toContain('pointer-events-none');
    expect(el.className).not.toContain('pointer-events-auto');
  }
};

const expectControlsShown = () => {
  for (const id of CLUSTER_IDS) {
    const el = cluster(id);
    expect(el.className).toContain('opacity-100');
    expect(el.className).not.toContain('opacity-0');
  }
  for (const el of interactivePieces()) {
    expect(el.className).toContain('pointer-events-auto');
    expect(el.className).not.toContain('pointer-events-none');
  }
};

beforeEach(() => {
  storageStore.clear();
});

describe('ImageModal overlay controls', () => {
  it('stays hidden at rest, including the image count', () => {
    renderViewer();
    expectControlsHidden();
  });

  it('reveals every control together when any cluster is hovered, and hides them on leave', () => {
    renderViewer();

    for (const id of CLUSTER_IDS) {
      // The count is plain text, so fire at its wrapper — the hover sensor.
      // React derives enter/leave from mouseover/mouseout.
      fireEvent.mouseOver(cluster(id), { relatedTarget: document.body });
      expectControlsShown();

      fireEvent.mouseOut(cluster(id), { relatedTarget: document.body });
      expectControlsHidden();
    }
  });

  it('does not show controls just because the pointer is over the picture', () => {
    renderViewer();
    fireEvent.mouseOver(screen.getByAltText('test.png'), {
      relatedTarget: document.body,
    });
    expectControlsHidden();
  });

  it('keeps the controls up while a drag started in them is still held', () => {
    renderViewer();

    fireEvent.mouseOver(cluster('viewer-overlay-zoom'), {
      relatedTarget: document.body,
    });
    expectControlsShown();

    // Pressing the zoom button starts a gesture, then the pointer carries
    // outside the stack while the button is still down.
    fireEvent.mouseDown(screen.getByTitle('Zoom In'));
    fireEvent.mouseOut(cluster('viewer-overlay-zoom'), {
      relatedTarget: document.body,
    });
    expectControlsShown();

    // Releasing anywhere ends the gesture and lets the controls fade again.
    fireEvent.mouseUp(window);
    expectControlsHidden();
  });
});
