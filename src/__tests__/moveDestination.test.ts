// @vitest-environment node
//
// Covers electron/moveDestination.mjs — the destination-name rule for the
// `move-files` IPC. A drag payload's `name` is root-relative for images from a
// recursively scanned library ("thumbs/pic.webp"), so `path.join(targetDir,
// name)` used to nest the file under `targetDir/thumbs/` (ENOENT, and the
// sidebar drop silently did nothing) or move it into the wrong folder. These
// cases pin the only-segment rule, including the traversal guard.
import { describe, expect, it } from 'vitest';

import { destinationName } from '../../electron/moveDestination.mjs';

describe('destinationName', () => {
  it('reduces a recursive-scan name to its file name', () => {
    expect(destinationName('thumbs/pic.webp', 'C:\\lib\\thumbs\\pic.webp')).toBe('pic.webp');
  });

  it('handles Windows-style separators in the payload name', () => {
    expect(destinationName('thumbs\\pic.webp', 'C:\\lib\\thumbs\\pic.webp')).toBe('pic.webp');
  });

  it('leaves a plain basename untouched', () => {
    expect(destinationName('pic.webp', 'C:\\lib\\pic.webp')).toBe('pic.webp');
    expect(destinationName('.hidden.png', 'C:\\lib\\.hidden.png')).toBe('.hidden.png');
  });

  it('keeps only the last segment of a traversal attempt', () => {
    expect(destinationName('../evil.png', 'C:\\lib\\pic.webp')).toBe('evil.png');
    expect(destinationName('..', 'C:\\lib\\pic.webp')).toBe('pic.webp');
  });

  it('falls back to the source basename when the name carries none', () => {
    expect(destinationName('', '/home/me/lib/pic.png')).toBe('pic.png');
    expect(destinationName(undefined, '/home/me/lib/pic.png')).toBe('pic.png');
  });

  it('returns an empty string when neither input yields a file name', () => {
    expect(destinationName('', '')).toBe('');
    expect(destinationName(null, null)).toBe('');
  });
});
