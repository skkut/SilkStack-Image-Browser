import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Reduce `reg query HKCU\Control Panel\International` output to a value map.
 *
 * Exported for tests; the parser deliberately ignores non-string value types
 * (the key also holds numbers such as `iCountry`) and tolerates values that
 * are missing their data (the data column is then empty).
 *
 * @param {string} stdout
 * @returns {Record<string, string>}
 */
export function parseRegistryValues(stdout) {
  /** @type {Record<string, string>} */
  const values = {};
  for (const line of String(stdout).split(/\r?\n/)) {
    const match = line.match(/^\s+(\S+)\s+(REG_SZ|REG_EXPAND_SZ)\s*(.*)$/);
    if (match) values[match[1]] = match[3].trim();
  }
  return values;
}

/**
 * The exact short-date and time patterns of the user's Windows regional
 * format. `sShortDate`/`sTimeFormat` are what Windows itself uses for dates
 * and clocks; Intl's CLDR data for the same locale can disagree with them
 * (en-IN is `dd-MM-yyyy` on Windows but `d/M/yyyy` in CLDR), which is why
 * these are read directly instead of derived from the locale tag.
 */
async function readWindowsRegionalPatterns() {
  const { stdout } = await execFileAsync(
    "reg",
    ["query", "HKCU\\Control Panel\\International"],
    { windowsHide: true, timeout: 4000, encoding: "utf8" },
  );
  const values = parseRegistryValues(stdout);
  return {
    datePattern: values.sShortDate || undefined,
    // The long time format keeps the seconds the readout has always shown;
    // the short format is the fallback for a machine that has none.
    timePattern: values.sTimeFormat || values.sShortTime || undefined,
  };
}

/** @type {Promise<{ locale?: string, datePattern?: string, timePattern?: string }> | null} */
let cached = null;

/**
 * Resolve the OS date/time format once per app run.
 *
 * The renderer cannot do this itself: Chromium's Intl default follows the
 * *app* locale (`en-US` in this build), not the user's regional format, so
 * `toLocaleString()` renders `12/5/2026` on a machine whose own short date is
 * `dd-MM-yyyy`. Main reads the OS setting and the renderer formats with it.
 *
 * @param {import("electron").App} app
 */
export function getSystemDateFormat(app) {
  if (!cached) {
    cached = (async () => {
      let locale;
      try {
        locale = app.getSystemLocale();
      } catch {
        locale = app.getLocale();
      }

      let patterns = {};
      if (process.platform === "win32") {
        try {
          patterns = await readWindowsRegionalPatterns();
        } catch {
          // Locked-down or unusual Windows: the locale alone still beats
          // Chromium's app locale, so let the renderer fall back to Intl.
          patterns = {};
        }
      }

      return { locale, ...patterns };
    })();
  }
  return cached;
}
