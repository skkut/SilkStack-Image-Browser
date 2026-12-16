import hotkeys, { KeyHandler } from 'hotkeys-js';
import { useSettingsStore } from '../store/useSettingsStore';
import { hotkeyConfig, HotkeyDefinition } from './hotkeyConfig';
import { isFormInputTarget } from '../utils/keyboardTarget';

interface RegisteredAction {
  id: string;
  scope: string;
  callback: KeyHandler;
}

// Let hotkeys-js skip every binding while a text field (or select) owns the
// keyboard. Returning true unconditionally used to dispatch global actions
// from inside inputs — Delete ran deleteSelected and called preventDefault, so
// a character could not be erased in any text field in the app. hotkeys-js
// checks this before dispatch, meaning the callback never runs and the
// field's default editing behaviour is left intact. Numpad keys are unaffected
// (the filter never looks at which physical key was pressed — see Issue #48).
hotkeys.filter = function(event) {
  return !isFormInputTarget(event.target || (event.srcElement as EventTarget | null));
};

/**
 * The scope every action in `hotkeyConfig` is bound to, and the scope that
 * must be ACTIVE for the library to dispatch them.
 *
 * hotkeys-js matches a handler only when `handler.scope === activeScope ||
 * handler.scope === 'all'`. Its default active scope is `'all'`, which matches
 * nothing bound to `'global'` — so without activating this scope, every
 * registered hotkey is silently inert: the DOM listener runs on each keydown,
 * but the callback is never invoked.
 *
 * Typed against `HotkeyDefinition['scope']` so a change to the config's scope
 * is a compile error here rather than a silently dead keyboard.
 */
const ACTIVE_SCOPE: HotkeyDefinition['scope'] = 'global';

// A map to store the actions that the application supports.
const registeredActions = new Map<string, RegisteredAction>();

// Track whether hotkeys are currently paused
let hotkeysPaused = false;

/**
 * Unbinds all currently bound hotkeys from the hotkeys-js instance.
 * This is crucial before re-binding to prevent duplicate listeners.
 */
const unbindAll = () => {
  hotkeys.unbind();
};

/**
 * Binds all registered actions to their corresponding keybindings from the settings store.
 * It first unbinds all existing hotkeys to ensure a clean slate.
 */
const bindAllActions = () => {
  unbindAll();
  const { keymap } = useSettingsStore.getState();

  // Activate the scope the actions below are bound to. Kept next to the
  // binding so the two can never drift apart again (see ACTIVE_SCOPE).
  hotkeys.setScope(ACTIVE_SCOPE);

  registeredActions.forEach((action) => {
    const scopeKeymap = keymap[action.scope] as Record<string, string> | undefined;
    if (!scopeKeymap) return;

    const key = scopeKeymap[action.id];
    if (!key) return; // No keybinding for this action

    // Handle platform differences (Ctrl/Cmd).
    //
    // A ctrl-only binding gets its cmd twin (`ctrl+k` → `ctrl+k, cmd+k`).
    // Anything else is registered verbatim: a default like `ctrl+k, cmd+k`
    // already carries both, and a plain key (`delete`, `enter`, `esc`, `f1`,
    // …) has no twin at all. Concatenating unconditionally used to produce
    // `"delete, delete"`, and hotkeys-js splits on the comma with no dedupe —
    // the callback was pushed onto the same key TWICE, firing the action twice
    // per keypress. For Delete that started two concurrent delete runs over the
    // same selection: the second trash call for a file the first was already
    // removing failed with "Operation was aborted" and surfaced an error even
    // though the file was gone.
    const keysToRegister =
      key.includes('ctrl') && !key.includes('cmd')
        ? `${key}, ${key.replace('ctrl', 'cmd')}`
        : key;

    hotkeys(keysToRegister, { scope: action.scope, keyup: false, keydown: true }, (event, handler) => {
      // If hotkeys are paused, don't execute any actions
      if (hotkeysPaused) {
        return;
      }

      // A focused text field owns its keystrokes. The filter above already
      // keeps these events from reaching us; this guard is the second line so
      // a future filter change cannot silently steal typing keys again.
      if (isFormInputTarget(event.target || (event.srcElement as EventTarget | null))) {
        return;
      }

      event.preventDefault();
      action.callback(event, handler);
    });
  });
};

/**
 * Registers a hotkey action with the manager. This does not bind the key immediately.
 * The action is stored and will be bound when `bindAllActions` is called.
 * @param id - The unique identifier for the action (from hotkeyConfig).
 * @param callback - The function to execute when the hotkey is pressed.
 */
const registerAction = (id: string, callback: KeyHandler) => {
  const config = hotkeyConfig.find(h => h.id === id);
  if (!config) {
    console.warn(`[HotkeyManager] Attempted to register an unknown hotkey action: ${id}`);
    return;
  }

  registeredActions.set(id, { id, scope: config.scope, callback });
};

/**
 * Clears all registered actions. Should be called on cleanup.
 */
const clearActions = () => {
  registeredActions.clear();
  unbindAll();
};

/**
 * Sets the active scope for hotkeys.
 * @param scope - The name of the scope (e.g., 'preview', 'global').
 */
const setScope = (scope: string) => {
  hotkeys.setScope(scope);
};

/**
 * Retrieves a list of all defined hotkeys and their current keybindings.
 * @returns An array of objects, each containing the definition and current key.
 */
const getRegisteredHotkeys = (): (HotkeyDefinition & { currentKey: string })[] => {
  const { keymap } = useSettingsStore.getState();
  return hotkeyConfig.map(config => {
    const scopeKeymap = keymap[config.scope] as Record<string, string> | undefined;
    const currentKey = scopeKeymap ? scopeKeymap[config.id] : config.defaultKey;
    return { ...config, currentKey };
  });
};

/**
 * Temporarily pauses all hotkey execution.
 * Useful when modals or input-heavy components are open.
 */
const pauseHotkeys = () => {
  hotkeysPaused = true;
};

/**
 * Resumes hotkey execution after being paused.
 */
const resumeHotkeys = () => {
  hotkeysPaused = false;
};

/**
 * Checks if hotkeys are currently paused.
 * @returns True if hotkeys are paused, false otherwise.
 */
const areHotkeysPaused = () => {
  return hotkeysPaused;
};

const hotkeyManager = {
  registerAction,
  bindAllActions,
  clearActions,
  setScope,
  getRegisteredHotkeys,
  pauseHotkeys,
  resumeHotkeys,
  areHotkeysPaused,
};

export default hotkeyManager;