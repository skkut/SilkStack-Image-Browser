import { describe, it, expect } from 'vitest';
import {
  formatDateTime,
  formatPattern,
  normalizeLocale,
} from '../utils/systemDateFormat';
import { parseRegistryValues } from '../../electron/systemDateFormat.mjs';

// A local-time date: the formatter works in the local zone, exactly as the
// app's readouts do, so the expectations are timezone-independent.
const sample = new Date(2026, 11, 5, 15, 4, 5);

describe('system date format', () => {
  it('follows a day-first Windows regional pattern', () => {
    // The machine this was reported on: Windows short date dd-MM-yyyy and
    // 24-hour time, while Chromium's app locale was en-US.
    expect(
      formatDateTime(sample, {
        locale: 'en-IN',
        datePattern: 'dd-MM-yyyy',
        timePattern: 'HH:mm:ss',
      }),
    ).toBe('05-12-2026, 15:04:05');
  });

  it('follows the default US regional pattern unchanged', () => {
    expect(
      formatDateTime(sample, {
        locale: 'en-US',
        datePattern: 'M/d/yyyy',
        timePattern: 'h:mm:ss tt',
      }),
    ).toBe('12/5/2026, 3:04:05 PM');
  });

  it('keeps a single t to one letter of the day period', () => {
    expect(
      formatPattern(sample, 'h:mm tt', 'en-US'),
    ).toBe('3:04 PM');
    expect(formatPattern(sample, 'h:mm t', 'en-US')).toBe('3:04 P');
  });

  it('honours single-letter widths', () => {
    expect(formatPattern(sample, 'd-M-yyyy', 'en-US')).toBe('5-12-2026');
    expect(formatPattern(sample, 'yy', 'en-US')).toBe('26');
  });

  it('keeps quoted literal text', () => {
    expect(
      formatPattern(sample, "d 'de' MMMM 'de' yyyy", 'es-ES'),
    ).toBe('5 de diciembre de 2026');
  });

  it('keeps the date and the time a locale would render', () => {
    // Without Windows patterns the readout must stay the same string
    // toLocaleString produced — date *and* time, never date alone.
    expect(formatDateTime(sample, { locale: 'de-DE' })).toBe(
      sample.toLocaleString('de-DE'),
    );
  });

  it('falls back to the locale when a pattern is not understood', () => {
    expect(
      formatDateTime(sample, {
        locale: 'en-US',
        datePattern: 'K/d/yyyy',
        timePattern: 'HH:mm',
      }),
    ).toBe(sample.toLocaleString('en-US'));
  });

  it('normalizes POSIX locale spellings and rejects C/POSIX', () => {
    expect(normalizeLocale('de_DE.UTF-8')).toBe('de-DE');
    expect(normalizeLocale('sr_RS@latin')).toBe('sr-RS');
    expect(normalizeLocale('C')).toBeUndefined();
    expect(normalizeLocale('POSIX')).toBeUndefined();
    expect(normalizeLocale('')).toBeUndefined();
  });
});

describe('readWindowsRegionalPatterns input', () => {
  it('parses reg query output into a value map', () => {
    const stdout = [
      '',
      'HKEY_CURRENT_USER\\Control Panel\\International',
      '    Locale    REG_SZ    00004009',
      '    LocaleName    REG_SZ    en-IN',
      '    sShortDate    REG_SZ    dd-MM-yyyy',
      '    sTimeFormat    REG_SZ    HH:mm:ss',
      '    sShortTime    REG_SZ    HH:mm',
      '    sPositiveSign    REG_SZ    ',
      '',
    ].join('\r\n');

    const values = parseRegistryValues(stdout);
    expect(values.sShortDate).toBe('dd-MM-yyyy');
    expect(values.sTimeFormat).toBe('HH:mm:ss');
    expect(values.sShortTime).toBe('HH:mm');
    expect(values.sPositiveSign).toBe('');
    expect(values.LocaleName).toBe('en-IN');
  });
});
