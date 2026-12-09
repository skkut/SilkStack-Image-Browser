import React from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Resolve the component through Vite's glob: an open-source checkout without
// the private module gets an empty map and the suite skips instead of failing
// module resolution. Mirrors the AlbumsView test.
const COMPARE_WINDOW_KEY = '../../ai-intelligence/src/components/CompareWindow.tsx';
const compareWindowModules = import.meta.glob(
  '../../ai-intelligence/src/components/CompareWindow.tsx',
);

interface CompareWindowProps {
  left: { name: string; src: string; dimensions?: string };
  right: { name: string; src: string; dimensions?: string };
  onClose?: () => void;
  onRequestWindowSize?: (width: number, height: number) => void;
  initialMode?: 'overlay' | 'side-by-side';
  onModeChange?: (mode: 'overlay' | 'side-by-side') => void;
}

let CompareWindow: React.ComponentType<CompareWindowProps> | null = null;

const originalClientWidth = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'clientWidth',
);
const originalClientHeight = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'clientHeight',
);
const originalAvailWidth = Object.getOwnPropertyDescriptor(
  window.screen,
  'availWidth',
);
const originalAvailHeight = Object.getOwnPropertyDescriptor(
  window.screen,
  'availHeight',
);

function rectFor(width: number, height = 100): DOMRect {
  return {
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect;
}

describe.skipIf(!compareWindowModules[COMPARE_WINDOW_KEY])('CompareWindow', () => {
  beforeAll(async () => {
    const module = (await compareWindowModules[COMPARE_WINDOW_KEY]()) as {
      default: React.ComponentType<CompareWindowProps>;
    };
    CompareWindow = module.default;

    // jsdom has no layout: give the viewport a size so the fit box is drawn,
    // and provide a ResizeObserver stub so the component's observer branch is
    // the one exercised.
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 836,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => 836,
    });
    // The compact frame is computed against the display's work area; jsdom
    // reports 0, which would disable the base-size rule.
    Object.defineProperty(window.screen, 'availWidth', {
      configurable: true,
      value: 1600,
    });
    Object.defineProperty(window.screen, 'availHeight', {
      configurable: true,
      value: 900,
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterAll(() => {
    if (originalClientWidth) {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth);
    } else {
      delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    }
    if (originalClientHeight) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
    } else {
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    }
    if (originalAvailWidth) {
      Object.defineProperty(window.screen, 'availWidth', originalAvailWidth);
    }
    if (originalAvailHeight) {
      Object.defineProperty(window.screen, 'availHeight', originalAvailHeight);
    }
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    cleanup();
  });

  function renderComponent(props: {
    onClose?: () => void;
    onRequestWindowSize?: (width: number, height: number) => void;
    initialMode?: 'overlay' | 'side-by-side';
    onModeChange?: (mode: 'overlay' | 'side-by-side') => void;
  }) {
    const Component = CompareWindow;
    if (!Component) {
      throw new Error('CompareWindow module is not available');
    }
    return render(
      <Component
        left={{ name: 'left.png', src: 'media://left', dimensions: '1024x1024' }}
        right={{ name: 'right.png', src: 'media://right', dimensions: '1024x1024' }}
        onClose={props.onClose ?? (() => {})}
        onRequestWindowSize={props.onRequestWindowSize}
        initialMode={props.initialMode}
        onModeChange={props.onModeChange}
      />,
    );
  }

  function renderWindow(
    onClose: () => void = () => {},
    onRequestWindowSize?: (width: number, height: number) => void,
    initialMode?: 'overlay' | 'side-by-side',
    onModeChange?: (mode: 'overlay' | 'side-by-side') => void,
  ) {
    const result = renderComponent({
      onClose,
      onRequestWindowSize,
      initialMode,
      onModeChange,
    });
    const slider = screen.getByRole('slider', {
      name: 'Comparison split position',
    });
    // The overlay's picture pane (stage's parent), not the padded container
    // the slider now wraps it in.
    const box = screen.getByAltText('left.png').parentElement
      ?.parentElement as HTMLElement;
    // The 1024x1024 picture on a 1600x900 work area has an 804px base; the
    // pane measures the same after the 16px padding, which is what a compact
    // frame produces.
    box.getBoundingClientRect = () => rectFor(804, 804);
    return { ...result, slider, box };
  }

  /** The side-by-side surface has no split role; its panes carry the images. */
  function renderSideBySide(
    onRequestWindowSize?: (width: number, height: number) => void,
    onModeChange?: (mode: 'overlay' | 'side-by-side') => void,
  ) {
    const result = renderComponent({
      onRequestWindowSize,
      initialMode: 'side-by-side',
      onModeChange,
    });
    const view = screen.getByRole('group', { name: 'Side-by-side comparison' });
    const leftPane = screen.getByAltText('left.png').parentElement
      ?.parentElement as HTMLElement;
    const rightPane = screen.getByAltText('right.png').parentElement
      ?.parentElement as HTMLElement;
    // The pane's measured rect drives zoom/pan, like the left pane does in
    // the real window.
    leftPane.getBoundingClientRect = () => rectFor(780, 780);
    return { ...result, view, leftPane, rightPane };
  }

  function clipX(element: HTMLElement): number {
    return Number((element.style.clipPath.match(/([\d.]+)px/) || [])[1]);
  }

  it('moves the split with the pointer and clips the right image to it', () => {
    const { slider } = renderWindow();
    const rightImage = screen.getByAltText('right.png');
    const rightLayer = rightImage.parentElement?.parentElement as HTMLElement;

    // Before any pointer input the split is centred in the 804px picture.
    expect(clipX(rightLayer)).toBeCloseTo(402, 0);

    // The split is a fraction of the 804px picture, not of the frame.
    fireEvent.pointerMove(slider, { clientX: 241 });
    expect(clipX(rightLayer)).toBeCloseTo(241, 0);

    fireEvent.pointerMove(slider, { clientX: 603 });
    expect(clipX(rightLayer)).toBeCloseTo(603, 0);
  });

  it('moves the split from its handle, which is how touch adjusts it', () => {
    const { slider } = renderWindow();
    // The handle exists only once both images are on screen (it is drawn with
    // the labels and the divider).
    fireEvent.load(screen.getByAltText('left.png'));
    fireEvent.load(screen.getByAltText('right.png'));

    const handle = screen.getByTitle('Drag to move the split');
    const rightLayer = screen.getByAltText('right.png').parentElement?.parentElement as HTMLElement;

    fireEvent.pointerDown(handle, { pointerId: 3, button: 0, clientX: 402, clientY: 50 });
    fireEvent.pointerMove(handle, { pointerId: 3, clientX: 724, clientY: 50 });
    fireEvent.pointerUp(handle, { pointerId: 3 });

    expect(clipX(rightLayer)).toBeCloseTo(724, 0);
    // The gesture must not also start a pan / split update on the viewport.
    expect(slider.getAttribute('aria-valuenow')).toBe('90');
  });

  it('zooms both layers with one shared transform and resets to fit', () => {
    const { slider } = renderWindow();
    const leftStage = screen.getByAltText('left.png').parentElement as HTMLElement;
    const rightStage = screen.getByAltText('right.png').parentElement as HTMLElement;

    expect(leftStage.style.transform).toContain('scale(1)');

    fireEvent.wheel(slider, { deltaY: -120 });

    expect(leftStage.style.transform).toContain('scale(1.25)');
    expect(rightStage.style.transform).toBe(leftStage.style.transform);
    expect(screen.getByText('125%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));

    expect(leftStage.style.transform).toBe('translate(0px, 0px) scale(1)');
    expect(screen.getByText('Fit')).toBeTruthy();
  });

  it('zooms toward the wheel pointer with both layers registered', () => {
    const { slider } = renderWindow();
    const leftStage = screen.getByAltText('left.png').parentElement as HTMLElement;
    const rightStage = screen.getByAltText('right.png').parentElement as HTMLElement;

    // 1024x1024 on a 1600x900 work area: this step's frame is 1005px wide by
    // 804px tall, so the width will hold the whole zoomed picture — anchoring
    // it there is meaningless, the clamp centres it — while the height is
    // already at the display cap and stays cropped. Only the height axis
    // anchors: the point under the pointer keeps its place vertically,
    // 603 x (1 - 1.25) = -150.75, on the one transform both layers share.
    fireEvent.wheel(slider, { deltaY: -120, clientX: 603, clientY: 603 });

    expect(leftStage.style.transform).toBe('translate(0px, -150.75px) scale(1.25)');
    expect(rightStage.style.transform).toBe(leftStage.style.transform);
  });

  it('opens at the picture size and grows the requested frame with the zoom', () => {
    const request = vi.fn();
    const { slider } = renderWindow(() => {}, request);

    // 1024x1024 on a 1600x900 work area: the picture's base is the height fit
    // (804px), so the frame is 804 + padding on the width and + padding and
    // chrome on the height.
    expect(request).toHaveBeenCalledWith(836, 900);

    fireEvent.wheel(slider, { deltaY: -120 });

    // At 1.25x the width can grow (1005px) while the height is already at the
    // display cap (804px), which is where panning takes over.
    expect(request).toHaveBeenLastCalledWith(1037, 900);
    expect(request.mock.calls.at(-1)).toEqual([1037, 900]);
  });

  it('pans both layers together while zoomed', () => {
    const { slider } = renderWindow();
    const leftStage = screen.getByAltText('left.png').parentElement as HTMLElement;
    const rightStage = screen.getByAltText('right.png').parentElement as HTMLElement;

    fireEvent.wheel(slider, { deltaY: -120 });
    fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 30, clientY: 20 });
    fireEvent.pointerUp(slider, { pointerId: 1 });

    // The 100px test viewport is smaller than the 1.25x stage, so the drag
    // moves the shared transform; both layers must move identically.
    expect(leftStage.style.transform).toBe('translate(-20px, -30px) scale(1.25)');
    expect(rightStage.style.transform).toBe(leftStage.style.transform);

    // At Fit the whole picture fills the frame, so a drag leaves it untouched.
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
    fireEvent.pointerDown(slider, { pointerId: 2, button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(slider, { pointerId: 2, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(slider, { pointerId: 2 });
    expect(leftStage.style.transform).toBe('translate(0px, 0px) scale(1)');
  });

  it('opens in the persisted side-by-side mode with two equal panes', () => {
    const onModeChange = vi.fn();
    const { view, leftPane, rightPane } = renderSideBySide(undefined, onModeChange);

    expect(screen.getByAltText('left.png')).toBeTruthy();
    expect(screen.getByAltText('right.png')).toBeTruthy();
    expect(view.getAttribute('role')).toBe('group');
    expect(screen.queryByTitle('Drag to move the split')).toBeNull();
    expect(
      screen
        .getByRole('button', { name: 'Side-by-side compare' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      screen
        .getByRole('button', { name: 'Overlay compare' })
        .getAttribute('aria-pressed'),
    ).toBe('false');

    expect(leftPane.style.width).toBe(rightPane.style.width);
    expect(leftPane.style.height).toBe(rightPane.style.height);
    // No mode change happens on mount; the initial mode is the host's choice.
    expect(onModeChange).not.toHaveBeenCalled();
  });

  it('switches layouts from the footer and reports the choice', () => {
    const onModeChange = vi.fn();
    renderWindow(() => {}, undefined, 'overlay', onModeChange);

    fireEvent.click(screen.getByRole('button', { name: 'Side-by-side compare' }));
    expect(onModeChange).toHaveBeenLastCalledWith('side-by-side');
    expect(
      screen.getByRole('group', { name: 'Side-by-side comparison' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('slider', { name: 'Comparison split position' }),
    ).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Overlay compare' }));
    expect(onModeChange).toHaveBeenLastCalledWith('overlay');
    expect(
      screen.getByRole('slider', { name: 'Comparison split position' }),
    ).toBeTruthy();
  });

  it('zooms and pans both side-by-side panes with one transform', () => {
    const { view } = renderSideBySide();
    const leftStage = screen.getByAltText('left.png').parentElement as HTMLElement;
    const rightStage = screen.getByAltText('right.png').parentElement as HTMLElement;

    fireEvent.wheel(view, { deltaY: -120 });
    expect(leftStage.style.transform).toContain('scale(1.25)');
    expect(rightStage.style.transform).toBe(leftStage.style.transform);

    fireEvent.pointerDown(view, { pointerId: 1, button: 0, clientX: 200, clientY: 200 });
    fireEvent.pointerMove(view, { pointerId: 1, clientX: 180, clientY: 170 });
    fireEvent.pointerUp(view, { pointerId: 1 });

    expect(leftStage.style.transform).toContain('translate(-20px, -30px)');
    expect(rightStage.style.transform).toBe(leftStage.style.transform);
  });

  it('anchors a side-by-side wheel on the pane under the pointer', () => {
    const { view, rightPane } = renderSideBySide();
    // Lay the right pane out beside the left one as the real flex row does:
    // 780px wide, starting at 788 (after the 8px gap). The anchor is measured
    // in the pane the pointer is over, not always in the left pane.
    rightPane.getBoundingClientRect = () =>
      ({ ...rectFor(780, 780), left: 788, x: 788, right: 1568 }) as DOMRect;
    const leftStage = screen.getByAltText('left.png').parentElement as HTMLElement;
    const rightStage = screen.getByAltText('right.png').parentElement as HTMLElement;

    // 290px into the right pane, 390px down. Both axes stay cropped at 1.25x
    // (a 975px picture in a 780x804 pane), so the whole step anchors on the
    // pointer: 290 x (1 - 1.25) and 390 x (1 - 1.25). One shared transform
    // carries it to both panes.
    fireEvent.wheel(view, { deltaY: -120, clientX: 1078, clientY: 390 });

    expect(leftStage.style.transform).toBe('translate(-72.5px, -97.5px) scale(1.25)');
    expect(rightStage.style.transform).toBe(leftStage.style.transform);
  });

  it('requests the two-pane frame size in side-by-side mode', () => {
    const request = vi.fn();
    renderSideBySide(request);

    // 1024x1024 on 1600x900: each pane is capped at 780px, so the content is
    // 780*2 + gap 8 + padding 32 by 780 + padding 32 + chrome 64.
    expect(request).toHaveBeenCalledWith(1600, 876);
  });

  it('nudges the split from the keyboard, with Shift for a larger step', () => {
    const { slider } = renderWindow();
    const clipLayer = screen.getByAltText('right.png').parentElement?.parentElement as HTMLElement;

    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(clipX(clipLayer)).toBeCloseTo(804 * 0.52, 0);

    fireEvent.keyDown(slider, { key: 'ArrowLeft', shiftKey: true });
    expect(clipX(clipLayer)).toBeCloseTo(804 * 0.42, 0);

    fireEvent.keyDown(slider, { key: 'Home' });
    expect(clipX(clipLayer)).toBeCloseTo(0, 0);

    fireEvent.keyDown(slider, { key: 'End' });
    expect(clipX(clipLayer)).toBeCloseTo(804, 0);
  });

  it('reveals the labels only once both images have loaded', () => {
    renderWindow();

    // The drag bar already carries one title per name; the corner chips are a
    // second occurrence and appear only when both images are loaded.
    expect(screen.getAllByTitle('left.png')).toHaveLength(1);

    fireEvent.load(screen.getByAltText('left.png'));
    expect(screen.getAllByTitle('left.png')).toHaveLength(1);

    fireEvent.load(screen.getByAltText('right.png'));
    expect(screen.getAllByTitle('left.png')).toHaveLength(2);
    expect(screen.getAllByTitle('right.png')).toHaveLength(2);
  });

  it('reports a failed image instead of showing a split over nothing', () => {
    renderWindow();

    fireEvent.error(screen.getByAltText('left.png'));

    expect(screen.getByText('Could not load the image')).toBeTruthy();
    expect(screen.getByText(/left\.png could not be read/)).toBeTruthy();
  });

  it('closes on Escape and has no duplicate close button', () => {
    const onClose = vi.fn();
    renderWindow(onClose);

    // The OS title-bar overlay already draws the window's close control.
    expect(
      screen.queryByRole('button', { name: 'Close compare window' }),
    ).toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
