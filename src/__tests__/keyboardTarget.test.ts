import { describe, expect, it } from 'vitest';
import { isFormInputTarget, isTextEntryTarget } from '../utils/keyboardTarget';

describe('keyboard target helpers', () => {
  it('recognises text-entry inputs, textareas and contenteditable elements', () => {
    const input = document.createElement('input');
    input.type = 'text';
    const search = document.createElement('input');
    search.type = 'search';
    const textarea = document.createElement('textarea');
    const editable = document.createElement('div');
    Object.defineProperty(editable, 'isContentEditable', { value: true });

    expect(isTextEntryTarget(input)).toBe(true);
    expect(isTextEntryTarget(search)).toBe(true);
    expect(isTextEntryTarget(textarea)).toBe(true);
    expect(isTextEntryTarget(editable)).toBe(true);
    expect(isFormInputTarget(input)).toBe(true);
  });

  it('ignores non-text controls, which do not take typed characters', () => {
    const range = document.createElement('input');
    range.type = 'range';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    const button = document.createElement('button');

    expect(isTextEntryTarget(range)).toBe(false);
    expect(isTextEntryTarget(checkbox)).toBe(false);
    expect(isTextEntryTarget(button)).toBe(false);
    expect(isFormInputTarget(range)).toBe(false);
    expect(isTextEntryTarget(null)).toBe(false);
    expect(isTextEntryTarget(document)).toBe(false);
  });

  it('treats a select as owning its keys for global shortcuts', () => {
    const select = document.createElement('select');

    expect(isTextEntryTarget(select)).toBe(false);
    expect(isFormInputTarget(select)).toBe(true);
  });
});
