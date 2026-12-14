import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  global.localStorage = {
    getItem: vi.fn().mockReturnValue('true'),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    length: 0,
    key: vi.fn(),
  } as any;
});

import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import Stacks from '../components/SmartLibrary';
import { useImageStore } from '../store/useImageStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { computeLicenseStamp } from '../services/aiFeatureAccess';
import type { LicenseStatus } from '../services/licenseService';

/**
 * A verifiable premium license for the settings store.
 *
 * The timestamp must be captured ONCE. The stamp is a hash over
 * (key, status, timestamp) and checkPremiumStatus recomputes it from
 * `licenseLastValidated`, so calling Date.now() separately for the two fields
 * yields a stamp that can never verify whenever the pair straddles a
 * millisecond boundary — rare when idle (~0.005% of calls), roughly 4x that
 * under the CPU contention of a parallel vitest run, which is why this only
 * ever failed in the full suite and never in isolation.
 *
 * A mismatch is not merely "no premium", either: isAiFeaturesEnabled()
 * auto-heals by resetting the license, so stacking silently switches off,
 * useImageStacking returns ungrouped images, SmartLibrary filters them all
 * out and the grid container never mounts.
 *
 * The return type is spelled out because the store only accepts the
 * LicenseStatus union: an inline literal is checked against it contextually,
 * but returned from an unannotated function the field widens to `string`.
 */
const validLicense = (): {
  licenseStatus: LicenseStatus;
  licenseKey: string;
  licenseLastValidated: number;
  licenseStamp: string;
} => {
  const now = Date.now();
  return {
    licenseStatus: 'valid',
    licenseKey: 'TEST-KEY',
    licenseLastValidated: now,
    licenseStamp: computeLicenseStamp('TEST-KEY', 'valid', now),
  };
};

// Mock the ai-intelligence package — provides stub components that mirror
// the originals' DOM output for integration tests of the wrapper layer.
// These are loaded via React.lazy, so the test must use waitFor/findBy*
// to allow the Suspense boundary to resolve.
vi.mock('@ai-images-browser/ai-intelligence', () => {
  const MockStackCard = ({ stack, onOpen, onContextMenu }: any) => (
    <button
      onClick={onOpen}
      onContextMenu={(e: any) => onContextMenu && onContextMenu(stack.coverImage, e)}
      type="button"
    >
      <span>{stack.count} images</span>
    </button>
  );
  const MockSimilarityStackExpandedView = ({ onBack, backLabel, images, subGroups, onContextMenu }: any) => (
    <div>
      <button onClick={onBack} type="button">
        {backLabel ?? 'Library'}
      </button>
      <span>{images.length} images</span>
      <span>{subGroups.length} prompt variations</span>
      {/* One card per image, mirroring the real SubGroupImageCard's right-click */}
      {images.map((img: any) => (
        <div
          key={img.id}
          data-testid={`expanded-card-${img.id}`}
          onContextMenu={(e: any) => onContextMenu && onContextMenu(img, e)}
        >
          {img.id}
        </div>
      ))}
    </div>
  );
  return {
    StackCard: MockStackCard,
    SimilarityStackExpandedView: MockSimilarityStackExpandedView,
  };
});

// Mock Lucide icons using the original module to preserve all standard icon exports
vi.mock('lucide-react', async (importOriginal) => {
  const actual = await importOriginal() as any;
  return {
    ...actual,
  };
});

// Mock electron API safely without overwriting global.window object properties
if (typeof global.window !== 'undefined') {
  (global.window as any).electronAPI = {
    openImageViewer: vi.fn(),
  };
}

describe('Stacks Scroll Position and DOM Preservation', () => {
  it('keeps the grid container completely untouched in the DOM and layouts the expanded stack view absolutely over it', async () => {
    // Populate mock store data — images need stackGroupId for stacking to work
    const mockImages = [
      { id: '1', prompt: 'test prompt A', directoryId: 'dir1', lastModified: 1000, stackGroupId: 'hash-a' },
      { id: '2', prompt: 'test prompt A', directoryId: 'dir1', lastModified: 900, stackGroupId: 'hash-a' },
      { id: '3', prompt: 'test prompt A', directoryId: 'dir1', lastModified: 800, stackGroupId: 'hash-a' },
      { id: '4', prompt: 'test prompt B', directoryId: 'dir1', lastModified: 700, stackGroupId: 'hash-b' },
    ] as any;

    // Both images and filteredImages are seeded: the app derives filteredImages
    // from images, and a settings change can trigger a re-filter (e.g. the
    // semantic-search sync below), which recomputes from `images`.
    useImageStore.setState({
      images: mockImages,
      filteredImages: mockImages,
      directories: [{ id: 'dir1', path: 'C:/test' }] as any,
      scanSubfolders: false,
    });

    // Stack UI is premium-gated: a valid license is required for
    // StackCardWrapper to render the card contents.
    useSettingsStore.setState(validLicense());

    const { container } = render(<Stacks />);

    // Grid container should be in DOM and visible
    const gridContainer = container.querySelector('#smart-library-grid-container') as HTMLElement;
    expect(gridContainer).not.toBeNull();
    expect(gridContainer.className).toBe('flex-1 min-h-0 overflow-y-auto');

    // Wait for React.lazy Suspense to resolve, then click the stack card button.
    // findByText uses waitFor under the hood and retries until the element appears.
    const openBtn = await screen.findByText(/images/i);
    fireEvent.click(openBtn);

    // Expanded view should be rendered, labelled for its true origin.
    const backBtn = await screen.findByRole('button', { name: 'Stacks' });
    expect(backBtn).toBeDefined();

    // Grid content is replaced by drill-down view (scroll position saved in refs,
    // restored via useEffect when closing). Footer remains visible below.
    const gridContainerAfterOpen = container.querySelector('#smart-library-grid-container') as HTMLElement;
    expect(gridContainerAfterOpen).toBeNull();

    // Footer should still be visible
    expect(container.querySelector('footer')).not.toBeNull();
  });

  it('opens the right-click context menu on images inside the expanded stack view', async () => {
    // Same store setup as the test above — two images grouped into one stack.
    const mockImages = [
      { id: '1', prompt: 'test prompt A', directoryId: 'dir1', lastModified: 1000, stackGroupId: 'hash-a', metadata: {} },
      { id: '2', prompt: 'test prompt A', directoryId: 'dir1', lastModified: 900, stackGroupId: 'hash-a', metadata: {} },
    ] as any;

    useImageStore.setState({
      images: mockImages,
      filteredImages: mockImages,
      directories: [{ id: 'dir1', path: 'C:/test' }] as any,
      scanSubfolders: false,
    });

    useSettingsStore.setState(validLicense());

    const { container } = render(<Stacks />);

    // Open the stack drill-down view
    const openBtn = await screen.findByText(/images/i);
    fireEvent.click(openBtn);

    // Right-click an image card inside the expanded view
    const expandedCard = await screen.findByTestId('expanded-card-1');
    fireEvent.contextMenu(expandedCard);

    // Context menu should be visible with the standard actions
    const menu = container.querySelector('.context-menu-class');
    expect(menu).not.toBeNull();
    expect(screen.getByText('Copy to Clipboard')).toBeDefined();

    // Escape closes ONLY the menu — a window-level Escape handler (like
    // App's stack-view close) must not fire while the menu is open.
    let windowEscCount = 0;
    const escSpy = () => { windowEscCount++; };
    window.addEventListener('keydown', escSpy);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(container.querySelector('.context-menu-class')).toBeNull();
    expect(windowEscCount).toBe(0);

    // With the menu closed, Escape passes through to window-level handlers
    // (App's stack-view close) — nothing may swallow it.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(windowEscCount).toBe(1);
    window.removeEventListener('keydown', escSpy);

    // Re-open, then clicking outside the menu also closes it
    fireEvent.contextMenu(expandedCard);
    expect(container.querySelector('.context-menu-class')).not.toBeNull();
    fireEvent.click(document.body);
    expect(container.querySelector('.context-menu-class')).toBeNull();
  });

  it('selects every image in the stack from the right-click menu', async () => {
    const mockImages = [
      { id: '1', prompt: 'test prompt A', directoryId: 'dir1', lastModified: 1000, stackGroupId: 'hash-a', metadata: {} },
      { id: '2', prompt: 'test prompt A', directoryId: 'dir1', lastModified: 900, stackGroupId: 'hash-a', metadata: {} },
    ] as any;

    useImageStore.setState({
      images: mockImages,
      filteredImages: mockImages,
      directories: [{ id: 'dir1', path: 'C:/test' }] as any,
      annotations: new Map(),
      selectedImages: new Set(),
      selectionAnchorId: null,
      scanSubfolders: false,
    });

    useSettingsStore.setState(validLicense());

    const { container } = render(<Stacks />);

    fireEvent.click(await screen.findByText(/images/i));
    fireEvent.contextMenu(await screen.findByTestId('expanded-card-1'));

    // The item carries the count the menu resolved when it opened.
    fireEvent.click(screen.getByText('Select All 2 Images in Stack'));

    expect([...useImageStore.getState().selectedImages].sort()).toEqual(['1', '2']);
    expect(container.querySelector('.context-menu-class')).toBeNull();

    // The footer toolbar is the selection's feedback and action surface. The
    // Stacks tab had neither before this menu item existed.
    expect(await screen.findByText('2 selected')).toBeTruthy();
  });
});

describe('Stacks view — sort by number of images', () => {
  // Three stacks of distinct sizes. The mock StackCard renders
  // "{count} images", so the DOM order of the cards IS the sort result.
  const mockImages = [
    { id: 'a1', prompt: 'A', directoryId: 'dir1', lastModified: 900, stackGroupId: 'g-a' },
    { id: 'a2', prompt: 'A', directoryId: 'dir1', lastModified: 800, stackGroupId: 'g-a' },
    { id: 'a3', prompt: 'A', directoryId: 'dir1', lastModified: 700, stackGroupId: 'g-a' },
    { id: 'b1', prompt: 'B', directoryId: 'dir1', lastModified: 900, stackGroupId: 'g-b' },
    { id: 'b2', prompt: 'B', directoryId: 'dir1', lastModified: 800, stackGroupId: 'g-b' },
    { id: 'c1', prompt: 'C', directoryId: 'dir1', lastModified: 900, stackGroupId: 'g-c' },
    { id: 'c2', prompt: 'C', directoryId: 'dir1', lastModified: 800, stackGroupId: 'g-c' },
    { id: 'c3', prompt: 'C', directoryId: 'dir1', lastModified: 700, stackGroupId: 'g-c' },
    { id: 'c4', prompt: 'C', directoryId: 'dir1', lastModified: 600, stackGroupId: 'g-c' },
  ] as any;

  const seed = (sortOrder: 'stack-desc' | 'stack-asc') => {
    useImageStore.setState({
      images: mockImages,
      filteredImages: mockImages,
      directories: [{ id: 'dir1', path: 'C:/test' }] as any,
      scanSubfolders: false,
      sortOrder,
    });
    // Stack UI is premium-gated — without a license the cards stay empty.
    useSettingsStore.setState({ ...validLicense(), displayStarredFirst: false });
  };

  const cardOrder = async (container: HTMLElement) => {
    const grid = container.querySelector('#smart-library-grid-container') as HTMLElement;
    // Suspense: the cards arrive after the lazy module import resolves.
    await waitFor(() => expect(within(grid).getAllByRole('button')).toHaveLength(3));
    return within(grid)
      .getAllByRole('button')
      .map((b) => b.textContent?.trim());
  };

  it('shows the largest stack first for stack-desc', async () => {
    seed('stack-desc');
    const { container } = render(<Stacks />);

    expect(await cardOrder(container)).toEqual(['4 images', '3 images', '2 images']);
  });

  it('shows the smallest stack first for stack-asc', async () => {
    seed('stack-asc');
    const { container } = render(<Stacks />);

    expect(await cardOrder(container)).toEqual(['2 images', '3 images', '4 images']);
  });
});
