import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// useSettingsStore is persisted — it needs a localStorage stub before import.
vi.hoisted(() => {
  global.localStorage = {
    getItem: vi.fn().mockReturnValue(null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    length: 0,
    key: vi.fn(),
  } as any;
});

import hotkeyManager from '../services/hotkeyManager';
import { getDefaultKeymap } from '../services/hotkeyConfig';
import { useSettingsStore } from '../store/useSettingsStore';

/**
 * Regression guard for the hotkey scope mismatch.
 *
 * hotkeys-js only dispatches a handler whose BOUND scope matches the ACTIVE
 * scope (or when bound to 'all'). Every action in hotkeyConfig declares
 * `scope: 'global'`, but the library's default active scope is 'all' — so
 * unless something activates 'global', every registered hotkey is silently
 * inert: the DOM listener runs, the callback never does.
 *
 * That is exactly what happened to Ctrl+F (focusSearch) — and to every other
 * action routed through hotkeyManager.
 */
describe('global hotkey scope', () => {
  const pressCtrlF = () => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        keyCode: 70,
        which: 70,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  beforeEach(() => {
    document.body.innerHTML = '';
    useSettingsStore.setState({ keymap: getDefaultKeymap() });
  });

  afterEach(() => {
    hotkeyManager.clearActions();
  });

  it('fires focusSearch on Ctrl+F and moves the cursor into the search input', () => {
    const searchInput = document.createElement('input');
    searchInput.setAttribute('data-testid', 'search-input');
    document.body.appendChild(searchInput);

    // Mirrors the focusSearch action registered by useHotkeys.
    const focusSearch = vi.fn(() => {
      const el = document.querySelector<HTMLInputElement>('[data-testid="search-input"]');
      el?.focus();
      el?.select();
    });

    hotkeyManager.registerAction('focusSearch', focusSearch);
    hotkeyManager.bindAllActions();

    pressCtrlF();

    expect(focusSearch).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(searchInput);
  });

  it('keeps hotkeys working after a re-bind (keymap change)', () => {
    const focusSearch = vi.fn();
    hotkeyManager.registerAction('focusSearch', focusSearch);

    hotkeyManager.bindAllActions();
    // Re-binding happens on every keymap change via the settings subscription.
    hotkeyManager.bindAllActions();

    pressCtrlF();

    expect(focusSearch).toHaveBeenCalledTimes(1);
  });
});

/**
 * Regression guard for doubled plain-key bindings.
 *
 * bindAllActions used to always concatenate the key with its platform variant
 * (`${key}, ${platformKey}`). For a key without ctrl, platformKey is the same
 * string, so a plain key was registered as `"delete, delete"` and hotkeys-js
 * pushed the callback onto the same key twice — the action ran twice per
 * keypress. Delete is where it hurt: two concurrent delete runs raced over the
 * same files, and the losing trash call failed with "Operation was aborted"
 * after the winner had already removed the file.
 */
describe('plain (non-modifier) hotkeys bind once', () => {
  const pressDelete = () => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Delete',
        code: 'Delete',
        keyCode: 46,
        which: 46,
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  beforeEach(() => {
    document.body.innerHTML = '';
    useSettingsStore.setState({ keymap: getDefaultKeymap() });
  });

  afterEach(() => {
    hotkeyManager.clearActions();
  });

  it('fires deleteSelected exactly once per Delete keydown', () => {
    const deleteSelected = vi.fn();
    hotkeyManager.registerAction('deleteSelected', deleteSelected);
    hotkeyManager.bindAllActions();

    pressDelete();

    expect(deleteSelected).toHaveBeenCalledTimes(1);
  });

  it('keeps a default that already carries both platforms single on Cmd', () => {
    // focusSearch defaults to "ctrl+f, cmd+f": it must be registered verbatim,
    // not expanded into a second cmd twin on top of the one it already has.
    const focusSearch = vi.fn();
    hotkeyManager.registerAction('focusSearch', focusSearch);
    hotkeyManager.bindAllActions();

    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        keyCode: 70,
        which: 70,
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(focusSearch).toHaveBeenCalledTimes(1);
  });
});

/**
 * Regression guard for global shortcuts stealing text-editing keys.
 *
 * The old filter returned true for every event, so a focused text field did
 * not shield its keys: Delete reached deleteSelected (which called
 * preventDefault), Ctrl+A selected the whole library instead of the field's
 * text, and typing `/` jumped focus to the search bar.
 */
describe('text fields own their keystrokes', () => {
  const pressOn = (target: EventTarget, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
    return event;
  };

  const makeTextTargets = (): HTMLElement[] => {
    const input = document.createElement('input');
    input.type = 'text';
    const textarea = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    // jsdom does not derive isContentEditable from the attribute.
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    document.body.append(input, textarea, editable);
    return [input, textarea, editable];
  };

  beforeEach(() => {
    document.body.innerHTML = '';
    useSettingsStore.setState({ keymap: getDefaultKeymap() });
  });

  afterEach(() => {
    hotkeyManager.clearActions();
  });

  it('leaves Delete to the text field (no action, no preventDefault)', () => {
    const deleteSelected = vi.fn();
    hotkeyManager.registerAction('deleteSelected', deleteSelected);
    hotkeyManager.bindAllActions();

    for (const target of makeTextTargets()) {
      const event = pressOn(target, {
        key: 'Delete',
        code: 'Delete',
        keyCode: 46,
        which: 46,
      });
      expect(deleteSelected).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    }
  });

  it('leaves a bare "/" to the text field instead of focusing search', () => {
    const quickSearch = vi.fn();
    hotkeyManager.registerAction('quickSearch', quickSearch);
    hotkeyManager.bindAllActions();

    const [input] = makeTextTargets();
    const event = pressOn(input, {
      key: '/',
      code: 'Slash',
      keyCode: 191,
      which: 191,
    });

    expect(quickSearch).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('leaves Ctrl+A to select the text field contents', () => {
    const selectAll = vi.fn();
    hotkeyManager.registerAction('selectAll', selectAll);
    hotkeyManager.bindAllActions();

    const [input] = makeTextTargets();
    const event = pressOn(input, {
      key: 'a',
      code: 'KeyA',
      keyCode: 65,
      which: 65,
      ctrlKey: true,
    });

    expect(selectAll).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('still fires shortcuts when focus is on a non-text control', () => {
    // Range sliders and checkboxes accept focus but not typed text; the
    // viewer and gallery shortcuts must keep working while one is focused.
    const slider = document.createElement('input');
    slider.type = 'range';
    document.body.appendChild(slider);

    const deleteSelected = vi.fn();
    hotkeyManager.registerAction('deleteSelected', deleteSelected);
    hotkeyManager.bindAllActions();

    pressOn(slider, { key: 'Delete', code: 'Delete', keyCode: 46, which: 46 });

    expect(deleteSelected).toHaveBeenCalledTimes(1);
  });
});
