import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The stores call localStorage at module load, and this jsdom setup ships a
// non-functional localStorage — stub it (and sessionStorage, read by
// ImageModal) before any module import. Same harness as
// image-modal-find-in-prompt.test.tsx.
vi.hoisted(() => {
  const makeStorage = () =>
    ({
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      length: 0,
      key: vi.fn(() => null),
    }) as Storage;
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

import React from "react";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import ImageModal from "../components/ImageModal";
import { FileOperations } from "../services/fileOperations";
import type { IndexedImage } from "../types";

// Delete runs through the real FileOperations otherwise, which in jsdom has no
// Electron bridge and would report failure — and the notice only appears after
// a successful delete.
vi.mock("../services/fileOperations", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../services/fileOperations")>();
  return {
    ...actual,
    FileOperations: {
      ...actual.FileOperations,
      deleteFile: vi.fn(async () => ({ success: true })),
    },
  };
});

/**
 * Viewer keyboard shortcuts.
 *
 * S stars (toggles favourite) the image on screen; Enter toggles fullscreen
 * (Alt+Enter keeps working). Both are window-level shortcuts, so they must
 * yield to text entry — "s" belongs in the tag box — and Enter must not fire
 * alongside a focused button's own activation, or the twice-toggled window
 * would end up exactly as it started.
 */

function makeImage(overrides: Partial<IndexedImage> = {}): IndexedImage {
  return {
    id: "dir::test.png",
    name: "test.png",
    handle: {} as FileSystemFileHandle,
    metadata: {},
    metadataString: "",
    lastModified: Date.now(),
    models: [],
    loras: [],
    scheduler: "",
    ...overrides,
  } as IndexedImage;
}

let toggleFullscreen: ReturnType<typeof vi.fn>;

beforeEach(() => {
  toggleFullscreen = vi.fn().mockResolvedValue({ success: true, isFullscreen: true });
  (window as any).electronAPI = {
    toggleFullscreen,
    // The viewer window asks for a compact reshape on mount and on every
    // toggle; the shortcut tests only read the resulting button state.
    setViewerCompactMode: vi.fn().mockResolvedValue({ success: true }),
    // The modal subscribes on mount; same cleanup shape as the preload.
    onFullscreenChanged: () => () => {},
    onFullscreenStateCheck: () => () => {},
  };
});

afterEach(() => {
  cleanup();
  delete (window as any).electronAPI;
});

/** Press a key at `target` (default: the window) and flush the IPC promise. */
const press = async (
  key: string,
  init: KeyboardEventInit = {},
  target: Element | Window = window,
) => {
  await act(async () => {
    fireEvent.keyDown(target, { key, ...init });
    await Promise.resolve();
  });
};

describe("ImageModal viewer shortcuts", () => {
  it("S stars the image on screen", async () => {
    const onFavoriteToggled = vi.fn();
    render(
      <ImageModal
        image={makeImage()}
        onClose={() => {}}
        onFavoriteToggled={onFavoriteToggled}
      />,
    );

    await press("s");

    expect(onFavoriteToggled).toHaveBeenCalledTimes(1);
    expect(onFavoriteToggled).toHaveBeenCalledWith("dir::test.png");
  });

  it("Shift+S (a capital S) stars too", async () => {
    const onFavoriteToggled = vi.fn();
    render(
      <ImageModal
        image={makeImage()}
        onClose={() => {}}
        onFavoriteToggled={onFavoriteToggled}
      />,
    );

    await press("S", { shiftKey: true });

    expect(onFavoriteToggled).toHaveBeenCalledWith("dir::test.png");
  });

  it("confirms a starring press with a green notice", async () => {
    render(
      <ImageModal
        image={makeImage()}
        onClose={() => {}}
        onFavoriteToggled={vi.fn()}
      />,
    );

    await press("s");

    const notice = screen.getByRole("status");
    expect(notice.getAttribute("data-tone")).toBe("success");
    expect(notice.textContent).toContain("Added to favorites");
  });

  it("confirms an unstarring press with a red notice", async () => {
    render(
      <ImageModal
        image={makeImage({ isFavorite: true })}
        onClose={() => {}}
        onFavoriteToggled={vi.fn()}
      />,
    );

    await press("s");

    const notice = screen.getByRole("status");
    expect(notice.getAttribute("data-tone")).toBe("danger");
    expect(notice.textContent).toContain("Removed from favorites");
  });

  it("names the deleted image in a red notice", async () => {
    const originalConfirm = window.confirm;
    window.confirm = vi.fn(() => true);
    try {
      render(<ImageModal image={makeImage()} onClose={() => {}} />);

      await press("Delete");

      expect(vi.mocked(FileOperations.deleteFile)).toHaveBeenCalledWith(
        expect.objectContaining({ name: "test.png" }),
      );
      const notice = screen.getByRole("status");
      expect(notice.getAttribute("data-tone")).toBe("danger");
      expect(notice.textContent).toContain('Deleted "test.png"');
    } finally {
      window.confirm = originalConfirm;
    }
  });

  it("advertises each shortcut in the matching button's tooltip", () => {
    render(<ImageModal image={makeImage()} onClose={() => {}} />);

    expect(screen.getByTitle("Add to favorites (S)")).toBeTruthy();
    expect(screen.getByTitle("Fullscreen (Enter)")).toBeTruthy();
    expect(screen.getByTitle("Collapse Sidebar (A)")).toBeTruthy();
  });

  it("leaves Ctrl/Cmd chords to the global hotkeys", async () => {
    const onFavoriteToggled = vi.fn();
    render(
      <ImageModal
        image={makeImage()}
        onClose={() => {}}
        onFavoriteToggled={onFavoriteToggled}
      />,
    );

    await press("s", { ctrlKey: true });
    await press("s", { metaKey: true });

    expect(onFavoriteToggled).not.toHaveBeenCalled();
  });

  it("does not star while the tag field is being typed in", async () => {
    const onFavoriteToggled = vi.fn();
    render(
      <ImageModal
        image={makeImage()}
        onClose={() => {}}
        onFavoriteToggled={onFavoriteToggled}
      />,
    );

    const tagInput = screen.getByPlaceholderText("Add tag...");
    fireEvent.change(tagInput, { target: { value: "s" } });
    await press("s", {}, tagInput);

    expect(onFavoriteToggled).not.toHaveBeenCalled();
  });

  it("C toggles compact mode in the viewer window", async () => {
    render(
      <ImageModal
        image={makeImage()}
        onClose={() => {}}
        isStandaloneWindow={true}
      />,
    );

    expect(screen.getByTitle("Compact mode (C)")).toBeTruthy();
    await press("c");
    expect(screen.getByTitle("Exit compact mode (C)")).toBeTruthy();
  });

  it("does not toggle compact mode while typing in the tag field", async () => {
    render(
      <ImageModal
        image={makeImage()}
        onClose={() => {}}
        isStandaloneWindow={true}
      />,
    );

    const tagInput = screen.getByPlaceholderText("Add tag...");
    fireEvent.change(tagInput, { target: { value: "c" } });
    await press("c", {}, tagInput);

    expect(screen.getByTitle("Compact mode (C)")).toBeTruthy();
  });

  it("leaves Ctrl+C to the copy shortcut and ignores auto-repeat", async () => {
    render(
      <ImageModal
        image={makeImage()}
        onClose={() => {}}
        isStandaloneWindow={true}
      />,
    );

    await press("c", { ctrlKey: true });
    await press("c", { repeat: true });

    expect(screen.getByTitle("Compact mode (C)")).toBeTruthy();
  });

  it("A toggles the metadata sidebar", async () => {
    render(<ImageModal image={makeImage()} onClose={() => {}} />);

    expect(screen.getByTitle("Collapse Sidebar (A)")).toBeTruthy();
    await press("a");
    expect(screen.getByTitle("Expand Sidebar (A)")).toBeTruthy();
  });

  it("does not toggle the sidebar while typing in the tag field", async () => {
    render(<ImageModal image={makeImage()} onClose={() => {}} />);

    const tagInput = screen.getByPlaceholderText("Add tag...");
    fireEvent.change(tagInput, { target: { value: "a" } });
    await press("a", {}, tagInput);

    expect(screen.getByTitle("Collapse Sidebar (A)")).toBeTruthy();
  });

  it("leaves Ctrl/Cmd+A to select-all and ignores auto-repeat", async () => {
    render(<ImageModal image={makeImage()} onClose={() => {}} />);

    await press("a", { ctrlKey: true });
    await press("a", { metaKey: true });
    await press("a", { repeat: true });

    expect(screen.getByTitle("Collapse Sidebar (A)")).toBeTruthy();
  });

  it("Enter toggles fullscreen", async () => {
    render(<ImageModal image={makeImage()} onClose={() => {}} />);

    await press("Enter");

    expect(toggleFullscreen).toHaveBeenCalledTimes(1);
  });

  it("Alt+Enter still toggles fullscreen", async () => {
    render(<ImageModal image={makeImage()} onClose={() => {}} />);

    await press("Enter", { altKey: true });

    expect(toggleFullscreen).toHaveBeenCalledTimes(1);
  });

  it("Enter toggles fullscreen even when a viewer button has focus", async () => {
    render(<ImageModal image={makeImage()} onClose={() => {}} />);

    // Enter is the viewer's key. preventDefault in the handler also suppresses
    // the focused button's own Enter activation, so only one action fires.
    const fullscreenButton = screen.getByTitle("Fullscreen (Enter)");
    await press("Enter", {}, fullscreenButton);

    expect(toggleFullscreen).toHaveBeenCalledTimes(1);
  });

  it("does not leave focus on a viewer button after a mouse click", () => {
    render(<ImageModal image={makeImage()} onClose={() => {}} />);

    // fireEvent reports whether the event was cancelled: the mousedown guard
    // calls preventDefault on buttons, which suppresses the focus they would
    // otherwise get (the click itself still fires).
    expect(fireEvent.mouseDown(screen.getByTitle("Fullscreen (Enter)"))).toBe(false);
    expect(fireEvent.mouseDown(screen.getByTitle("Collapse Sidebar (A)"))).toBe(false);

    // Text fields must keep normal click-to-focus behaviour.
    expect(fireEvent.mouseDown(screen.getByPlaceholderText("Add tag..."))).toBe(true);
  });

  it("does not toggle fullscreen while the tag field has focus", async () => {
    render(<ImageModal image={makeImage()} onClose={() => {}} />);

    const tagInput = screen.getByPlaceholderText("Add tag...");
    await press("Enter", {}, tagInput);

    expect(toggleFullscreen).not.toHaveBeenCalled();
  });

  it("does not toggle fullscreen on Alt+Enter while typing in the tag field", async () => {
    render(<ImageModal image={makeImage()} onClose={() => {}} />);

    const tagInput = screen.getByPlaceholderText("Add tag...");
    await press("Enter", { altKey: true }, tagInput);

    expect(toggleFullscreen).not.toHaveBeenCalled();
  });

  it("leaves Delete to the tag field instead of deleting the image", async () => {
    vi.mocked(FileOperations.deleteFile).mockClear();
    render(<ImageModal image={makeImage()} onClose={() => {}} />);

    const tagInput = screen.getByPlaceholderText("Add tag...");
    fireEvent.change(tagInput, { target: { value: "cat" } });

    // fireEvent returns false when a handler called preventDefault; Delete in
    // a text field must remain uncancelled so the caret erases a character.
    const notCancelled = fireEvent.keyDown(tagInput, { key: "Delete" });

    expect(notCancelled).toBe(true);
    expect(vi.mocked(FileOperations.deleteFile)).not.toHaveBeenCalled();
  });

  it("does not navigate the image on arrows while typing in the tag field", async () => {
    const onNavigateNext = vi.fn();
    const onNavigatePrevious = vi.fn();
    render(
      <ImageModal
        image={makeImage()}
        onClose={() => {}}
        onNavigateNext={onNavigateNext}
        onNavigatePrevious={onNavigatePrevious}
      />,
    );

    const tagInput = screen.getByPlaceholderText("Add tag...");
    await press("ArrowLeft", {}, tagInput);
    await press("ArrowRight", {}, tagInput);

    expect(onNavigatePrevious).not.toHaveBeenCalled();
    expect(onNavigateNext).not.toHaveBeenCalled();
  });

  it("does not close the viewer on Escape while typing in the tag field", async () => {
    const onClose = vi.fn();
    render(<ImageModal image={makeImage()} onClose={onClose} />);

    const tagInput = screen.getByPlaceholderText("Add tag...");
    fireEvent.change(tagInput, { target: { value: "cat" } });
    await press("Escape", {}, tagInput);

    expect(onClose).not.toHaveBeenCalled();
    // The tag box's own Escape handler still ran.
    expect((tagInput as HTMLInputElement).value).toBe("");
  });
});
