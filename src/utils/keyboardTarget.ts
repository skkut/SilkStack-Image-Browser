/**
 * Keyboard-target helpers shared by global key handlers.
 *
 * Shortcuts listen on `window`/`document` so they fire wherever focus is —
 * which means they also see every keystroke meant for a text field: Delete
 * erasing a character, Enter submitting a tag, Ctrl+A selecting the field's
 * text, `/` being typed into a prompt. Handlers ask these helpers before
 * acting so the focused field keeps ownership of its keys.
 *
 * Only true text-entry controls count. Checkboxes, buttons and range sliders
 * are form controls too, but they do not take typed text — and the viewer
 * deliberately keeps its single-key shortcuts working while one has focus.
 */

const TEXT_ENTRY_INPUT_TYPES = new Set([
  'text', 'search', 'email', 'url', 'password', 'tel', 'number',
]);

export const isTextEntryTarget = (target: EventTarget | null): boolean => {
  const element = target as HTMLElement | null;
  if (!element || !element.tagName) return false;
  if (element.isContentEditable) return true;
  if (element.tagName === 'TEXTAREA') return true;
  if (element.tagName !== 'INPUT') return false;
  const type = (element as HTMLInputElement).type || 'text';
  return TEXT_ENTRY_INPUT_TYPES.has(type.toLowerCase());
};

/**
 * Text-entry fields plus `<select>`: an open select's list owns Escape and
 * the arrow keys just like a text field owns Delete.
 */
export const isFormInputTarget = (target: EventTarget | null): boolean => {
  const element = target as HTMLElement | null;
  return isTextEntryTarget(target) || element?.tagName === 'SELECT';
};
