import { useSyncExternalStore } from 'react';

/**
 * The OS regional date/time format.
 *
 * The renderer must not rely on its own default locale for dates: Chromium's
 * Intl default follows the *app* locale (`en-US` in this build), while the
 * user's regional format can be something else entirely — a machine whose
 * Windows short date is `dd-MM-yyyy` was rendering `12/5/2026` through
 * `toLocaleString()`. Main reads the OS setting (`getSystemDateFormat`) and
 * this module formats with it.
 *
 * Windows supplies the exact regional patterns. Other platforms expose only
 * the locale, where Intl's CLDR data is the regional format.
 */
export interface SystemDateFormat {
  /** BCP-47 tag of the OS regional format. Undefined = the runtime default. */
  locale?: string;
  /** Windows regional short date, e.g. `dd-MM-yyyy`. */
  datePattern?: string;
  /** Windows regional (long) time, e.g. `HH:mm:ss`. */
  timePattern?: string;
}

type DateField = 'd' | 'M' | 'y' | 'H' | 'h' | 'm' | 's' | 't' | 'g';

interface FieldToken {
  kind: 'field';
  field: DateField;
  length: number;
}

interface LiteralToken {
  kind: 'literal';
  text: string;
}

type PatternToken = FieldToken | LiteralToken;

const FIELD_LETTERS = new Set<string>([
  'd',
  'M',
  'y',
  'H',
  'h',
  'm',
  's',
  't',
  'g',
]);

/**
 * The options `Date.prototype.toLocaleString()` uses when given none. Plain
 * `new Intl.DateTimeFormat()` defaults to a date without a time, so the
 * fallback has to spell these out to keep the readout's date *and* time.
 */
const LOCALE_FALLBACK_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
};

const EMPTY_FORMAT: SystemDateFormat = Object.freeze({});

let currentFormat: SystemDateFormat = EMPTY_FORMAT;
let initStarted = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): SystemDateFormat {
  return currentFormat;
}

function setFormat(format: SystemDateFormat): void {
  currentFormat = format;
  for (const listener of listeners) listener();
}

/**
 * Canonicalize an OS locale tag for Intl. POSIX-style values (`de_DE.UTF-8`,
 * `sr_RS@latin`) are converted, and `C`/`POSIX` mean "no locale".
 */
export function normalizeLocale(locale?: string): string | undefined {
  if (!locale) return undefined;
  const tag = locale.replace(/[.@].*$/, '').replace(/_/g, '-');
  if (!tag || /^(c|posix)$/i.test(tag)) return undefined;
  try {
    return Intl.DateTimeFormat(tag).resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

/**
 * Load the OS format once per renderer. Every window calls this (the bundle
 * is shared), which is what lets the popped-out viewer format dates too.
 * A browser build has no bridge and keeps its own locale.
 */
export function initSystemDateFormat(): void {
  if (initStarted) return;
  initStarted = true;

  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!api?.getSystemDateFormat) return;

  api
    .getSystemDateFormat()
    .then((format) => {
      if (!format) return;
      setFormat({
        locale: normalizeLocale(format.locale),
        datePattern: format.datePattern || undefined,
        timePattern: format.timePattern || undefined,
      });
    })
    .catch(() => {
      // Keep the runtime locale rather than showing no date at all.
    });
}

/** Subscribe a component to format changes (the IPC reply arrives async). */
export function useSystemDateFormat(): SystemDateFormat {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const patternCache = new Map<string, PatternToken[]>();
const formatterCache = new Map<string, Intl.DateTimeFormat>();

function tokenizePattern(pattern: string): PatternToken[] {
  const cached = patternCache.get(pattern);
  if (cached) return cached;

  const tokens: PatternToken[] = [];
  let literal = '';

  const flushLiteral = () => {
    if (literal) {
      tokens.push({ kind: 'literal', text: literal });
      literal = '';
    }
  };

  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];

    // Windows/.NET patterns quote literal text: `d 'de' MMMM`.
    if (ch === "'") {
      i += 1;
      while (i < pattern.length) {
        if (pattern[i] === "'") {
          if (pattern[i + 1] === "'") {
            literal += "'";
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        literal += pattern[i];
        i += 1;
      }
      continue;
    }

    if (ch === '\\' && i + 1 < pattern.length) {
      literal += pattern[i + 1];
      i += 2;
      continue;
    }

    // A single-specifier pattern may be prefixed with `%`; it is not output.
    if (ch === '%') {
      i += 1;
      continue;
    }

    if (FIELD_LETTERS.has(ch)) {
      flushLiteral();
      let end = i + 1;
      while (end < pattern.length && pattern[end] === ch) end += 1;
      tokens.push({ kind: 'field', field: ch as DateField, length: end - i });
      i = end;
      continue;
    }

    // Any other ASCII letter is a .NET token this formatter does not know.
    // Refuse the whole pattern so the caller falls back to Intl instead of
    // printing the uninterpreted field name.
    if (/[A-Za-z]/.test(ch)) {
      throw new Error(`Unsupported date/time pattern field: ${ch}`);
    }

    literal += ch;
    i += 1;
  }

  flushLiteral();
  patternCache.set(pattern, tokens);
  return tokens;
}

function optionsForTokens(tokens: PatternToken[]): Intl.DateTimeFormatOptions {
  const options: Intl.DateTimeFormatOptions = {};
  let hour12: boolean | undefined;

  for (const token of tokens) {
    if (token.kind !== 'field') continue;
    const { field, length } = token;

    switch (field) {
      case 'd':
        if (length >= 4) options.weekday = 'long';
        else if (length === 3) options.weekday = 'short';
        else options.day = length === 2 ? '2-digit' : 'numeric';
        break;
      case 'M':
        if (length >= 4) options.month = 'long';
        else if (length === 3) options.month = 'short';
        else options.month = length === 2 ? '2-digit' : 'numeric';
        break;
      case 'y':
        options.year = length === 2 ? '2-digit' : 'numeric';
        break;
      case 'H':
        options.hour = length === 2 ? '2-digit' : 'numeric';
        hour12 = false;
        break;
      case 'h':
        options.hour = length === 2 ? '2-digit' : 'numeric';
        hour12 = true;
        break;
      case 'm':
        options.minute = length === 2 ? '2-digit' : 'numeric';
        break;
      case 's':
        options.second = length === 2 ? '2-digit' : 'numeric';
        break;
      case 'g':
        options.era = 'short';
        break;
      case 't':
        // The day period arrives with the hour in formatToParts.
        break;
    }
  }

  if (hour12 !== undefined) options.hour12 = hour12;
  return options;
}

function formatterFor(
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${locale ?? ''}|${JSON.stringify(options)}`;
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    formatterCache.set(key, formatter);
  }
  return formatter;
}

function partValues(
  date: Date,
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const part of formatterFor(locale, options).formatToParts(date)) {
    if (part.type !== 'literal') values[part.type] = part.value;
  }
  return values;
}

function dayPeriodOf(date: Date, locale: string | undefined): string {
  const values = partValues(date, locale, { hour: 'numeric', hour12: true });
  // A locale without a day period still produced a 12-hour pattern here, so
  // the English names are the last resort rather than a visible blank.
  return values.dayPeriod ?? (date.getHours() < 12 ? 'AM' : 'PM');
}

/**
 * Format one Windows/.NET regional pattern (short date or time) at `date`.
 * Intl supplies the values — digits, month names, the day period — while the
 * pattern supplies their order, width and separators.
 */
export function formatPattern(
  date: Date,
  pattern: string,
  locale?: string,
): string {
  const tokens = tokenizePattern(pattern);
  const values = partValues(date, locale, optionsForTokens(tokens));

  let output = '';
  for (const token of tokens) {
    if (token.kind === 'literal') {
      output += token.text;
      continue;
    }

    switch (token.field) {
      case 'd':
        output += (token.length >= 3 ? values.weekday : values.day) ?? '';
        break;
      case 'M':
        output += values.month ?? '';
        break;
      case 'y':
        output += values.year ?? '';
        break;
      case 'H':
      case 'h':
        output += values.hour ?? '';
        break;
      case 'm':
        output += values.minute ?? '';
        break;
      case 's':
        output += values.second ?? '';
        break;
      case 'g':
        output += values.era ?? '';
        break;
      case 't': {
        const period = values.dayPeriod ?? dayPeriodOf(date, locale);
        output += token.length === 1 ? period.slice(0, 1) : period;
        break;
      }
    }
  }

  return output;
}

/**
 * The app's one date+time readout. Follows the OS regional format: the exact
 * Windows patterns when available, otherwise Intl with the system locale.
 *
 * The default argument is the format loaded at startup; components should
 * pass the value from `useSystemDateFormat()` so they re-render when the IPC
 * reply lands.
 */
export function formatDateTime(
  value: number | Date,
  format: SystemDateFormat = currentFormat,
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '';

  if (format.datePattern && format.timePattern) {
    try {
      const dateText = formatPattern(date, format.datePattern, format.locale);
      const timeText = formatPattern(date, format.timePattern, format.locale);
      return `${dateText}, ${timeText}`;
    } catch {
      // An unfamiliar pattern must not break the readout.
    }
  }

  return formatterFor(format.locale, LOCALE_FALLBACK_OPTIONS).format(date);
}
