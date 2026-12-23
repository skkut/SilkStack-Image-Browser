// @vitest-environment jsdom
//
// Regression: react-window's VariableSizeList caches every row's offset and
// size in its instance and never re-reads `itemSize` for an index it has
// already measured. When the justified layout changes — a window resize, a
// deleted image, a zoom change — that cache has to be invalidated BEFORE the
// List commits the new rows. Invalidating it afterwards leaves the rows with
// the previous layout's `style.top` while their content uses the new row
// heights, so cards overlap until a scroll makes react-window re-render.
//
// The real ImageGrid and the real react-window List run here; only AutoSizer
// is mocked so the width can be driven from a test.
import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.hoisted(() => {
  global.localStorage = {
    getItem: vi.fn().mockReturnValue(null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    length: 0,
    key: vi.fn(),
  } as unknown as Storage;
});

const autoSizer = vi.hoisted(() => ({ width: 1000, height: 800 }));

vi.mock('react-virtualized-auto-sizer', () => ({
  default: ({
    children,
  }: {
    children: (size: { width: number; height: number }) => unknown;
  }) => children({ width: autoSizer.width, height: autoSizer.height }),
}));

import React from 'react';
import { render } from '@testing-library/react';
import ImageGridWrapper from '../components/ImageGrid';
import { computeJustifiedLayout, firstChangedRowIndex } from '../utils/layoutAlgo';
import { useSettingsStore } from '../store/useSettingsStore';
import type { IndexedImage } from '../types';

const IMAGE_SIZE = 320;

const DIMENSIONS = [
  '1000x1000',
  '1600x900',
  '900x1600',
  '1200x800',
  '800x1200',
  '1000x1000',
  '1600x900',
  '900x1600',
];

const makeImage = (index: number): IndexedImage =>
  ({
    id: `dir::image-${index}.png`,
    name: `image-${index}.png`,
    directoryId: 'dir',
    directoryName: 'lib',
    handle: { name: `image-${index}.png` },
    metadata: {} as IndexedImage['metadata'],
    metadataString: '',
    lastModified: 1000 - index,
    fileSize: 64,
    fileType: 'image/png',
    dimensions: DIMENSIONS[index % DIMENSIONS.length],
    thumbnailStatus: 'ready',
    thumbnailUrl: `blob:image-${index}`,
    models: [],
    loras: [],
    scheduler: '',
  }) as unknown as IndexedImage;

const makeImages = (count: number) =>
  Array.from({ length: count }, (_, index) => makeImage(index));

/** The rows ImageGrid should produce for a given container width. */
const expectedRows = (images: IndexedImage[], width: number) =>
  computeJustifiedLayout(images, Math.max(1, width - 36), IMAGE_SIZE);

interface RenderedRow {
  /** Outer row style.top (includes the List's row offset and the 8px pad). */
  top: number;
  /** Outer row style.height — the List item size (content + 8px gap). */
  height: number;
  /** Inner flex row's height — the justified row height. */
  contentHeight: number;
}

/**
 * The List's rendered rows in DOM order. react-window positions each row
 * absolutely inside the scroller's inner div; the row's own child is the
 * `flex flex-row gap-2` element whose height is the justified row height.
 */
const readRenderedRows = (container: HTMLElement): RenderedRow[] => {
  const scroller = container.querySelector('.overflow-y-auto') as HTMLElement;
  expect(scroller).not.toBeNull();
  const rowsContainer = scroller.firstElementChild as HTMLElement;
  expect(rowsContainer).not.toBeNull();
  return Array.from(rowsContainer.children).map((rowEl) => {
    const inner = rowEl.firstElementChild as HTMLElement;
    return {
      top: parseFloat((rowEl as HTMLElement).style.top),
      height: parseFloat((rowEl as HTMLElement).style.height),
      contentHeight: parseFloat(inner.style.height),
    };
  });
};

/**
 * Every rendered row must sit exactly where the new justified layout says it
 * should, and consecutive rows must not overlap: each row's top starts one
 * 8px gap below the previous row's content bottom.
 */
const expectRowsMatchLayout = (
  container: HTMLElement,
  images: IndexedImage[],
  width: number,
) => {
  const expected = expectedRows(images, width);
  const rendered = readRenderedRows(container);

  expect(rendered.length).toBe(expected.length);

  let offset = 0;
  rendered.forEach((row, index) => {
    expect(row.top).toBeCloseTo(offset + 8, 3);
    expect(row.contentHeight).toBeCloseTo(expected[index].height, 3);
    expect(row.height).toBeCloseTo(expected[index].height + 8, 3);
    offset += expected[index].height + 8;
  });

  for (let index = 1; index < rendered.length; index++) {
    const previous = rendered[index - 1];
    const current = rendered[index];
    const contentBottom = previous.top + previous.contentHeight;
    expect(current.top).toBeGreaterThanOrEqual(contentBottom + 8 - 0.001);
  }
};

const renderGrid = (images: IndexedImage[], width = 1000) => {
  autoSizer.width = width;
  const baseProps = {
    images,
    onImageClick: vi.fn(),
    selectedImages: new Set<string>(),
    disableStacking: true,
    imageSizeOverride: IMAGE_SIZE,
  };
  const utils = render(<ImageGridWrapper {...baseProps} />);
  return {
    ...utils,
    setLayout: (nextWidth: number, nextImages: IndexedImage[] = images) => {
      autoSizer.width = nextWidth;
      utils.rerender(<ImageGridWrapper {...baseProps} images={nextImages} />);
    },
  };
};

beforeEach(() => {
  useSettingsStore.setState({
    disableThumbnails: true,
    // No hover-reveal transitions / always-on filename strips to render.
    alwaysShowFilenames: false,
  });
});

describe('ImageGrid layout resync', () => {
  it('repositions rows in the same commit as a window resize', () => {
    const images = makeImages(12);
    const { container, setLayout } = renderGrid(images, 1000);
    expectRowsMatchLayout(container, images, 1000);

    setLayout(420);

    // The rows re-wrap at the narrow width (different heights), and the DOM
    // must already carry the new offsets — no scroll event in between.
    expectRowsMatchLayout(container, images, 420);
    expect(expectedRows(images, 420).length).toBeGreaterThan(
      expectedRows(images, 1000).length,
    );
  });

  it('repositions rows in the same commit as an image deletion', () => {
    const images = makeImages(12);
    const { container, setLayout } = renderGrid(images, 1000);
    expectRowsMatchLayout(container, images, 1000);

    const remaining = images.filter((_, index) => index !== 1);
    setLayout(1000, remaining);

    expectRowsMatchLayout(container, remaining, 1000);
    // Sanity: deleting a mid-row image really did change the layout.
    expect(expectedRows(remaining, 1000)[0].height).not.toBeCloseTo(
      expectedRows(images, 1000)[0].height,
      3,
    );
  });

  it('keeps rows contiguous across repeated resizes', () => {
    const images = makeImages(12);
    const { container, setLayout } = renderGrid(images, 1000);

    for (const width of [700, 520, 900, 480, 1100]) {
      setLayout(width);
      expectRowsMatchLayout(container, images, width);
    }
  });
});

describe('firstChangedRowIndex', () => {
  const row = (height: number) => ({
    items: [],
    height,
    width: 100,
  });

  it('returns null when every shared row height is unchanged', () => {
    const rows = [row(100), row(120), row(80)];
    expect(firstChangedRowIndex(rows, rows.map((r) => ({ ...r })))).toBeNull();
  });

  it('returns the first index whose height changed', () => {
    expect(
      firstChangedRowIndex([row(100), row(120), row(80)], [row(100), row(90), row(80)]),
    ).toBe(1);
  });

  it('returns null when rows are only appended', () => {
    expect(
      firstChangedRowIndex([row(100), row(120)], [row(100), row(120), row(80)]),
    ).toBeNull();
  });

  it('returns the new length when trailing rows are removed', () => {
    expect(firstChangedRowIndex([row(100), row(120), row(80)], [row(100), row(120)])).toBe(2);
  });

  it('returns null for the initial layout', () => {
    expect(firstChangedRowIndex([], [row(100), row(120)])).toBeNull();
  });
});
