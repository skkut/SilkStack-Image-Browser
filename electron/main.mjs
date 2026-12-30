import electron from "electron";
const {
  app,
  BrowserWindow,
  shell,
  dialog,
  ipcMain,
  nativeTheme,
  Menu,
  nativeImage,
  protocol,
} = electron;
// console.log('📦 Loaded electron module');

import path from "path";
import { fileURLToPath } from "url";
import fs from "fs/promises";
import fsSync from "fs";
import { Readable } from "stream";
import crypto from "crypto";
import { execFile, spawn } from "child_process";
import { promisify } from "util";
import * as fileWatcher from "./fileWatcher.mjs";
import { maybeSendUsagePing } from "./usagePing.mjs";
import { getSystemDateFormat } from "./systemDateFormat.mjs";
import { relocateCacheRecord, relocateFolderCache } from "./cacheRelocation.mjs";
import { pruneCacheEntries } from "./cachePruner.mjs";
import {
  normalizeFolderName,
  validateFolderName,
} from "./folderRenameRules.mjs";
import { destinationName } from "./moveDestination.mjs";
import { dragFilePaths } from "./dragFiles.mjs";
import { restoreTrashedFiles } from "./trashRestore.mjs";
import { exportLoraDatasetToDirectory } from "./loraDatasetExport.mjs";
import {
  classifyThumbnailSource,
  parseThumbnailKey,
} from "./thumbnailSource.mjs";
import {
  MEDIA_SCHEME,
  getMediaContentType,
  isWithinRoots,
  parseMediaUrl,
  parseRangeHeader,
} from "./mediaProtocol.mjs";
import { MAX_MOOV_BYTES, readMoovBox } from "./mp4Moov.mjs";
import { listDirectoryFiles, scanDirectory } from "./directoryScanner.mjs";
import {
  resolveCheckpoints,
  clearTable,
  readTable,
  setManualMappings,
  tablePathFor,
} from "./checkpointLookup.mjs";
import archiver from "archiver";
import ffprobeStatic from "ffprobe-static";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const pkg = require("../package.json");
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// =============================================================================
// Electron runtime guard
// If this file is executed under plain Node — e.g. ELECTRON_RUN_AS_NODE=1 is
// present in the environment — the `electron` module does not expose the
// Electron API: it resolves to a path string (plain Node) or to a stub object
// with only `process` (RUN_AS_NODE mode), so `app` is undefined and the code
// below would crash with a cryptic TypeError before any window opens.
// Detect that state and self-heal by relaunching under the real Electron
// runtime, or fail with a clear message if that is not possible.
// =============================================================================
if (!app) {
  if (process.env.ELECTRON_RUN_AS_NODE) {
    // Remove the variable entirely (an empty value still counts as set) and
    // re-execute this same entry point under the real Electron binary.
    delete process.env.ELECTRON_RUN_AS_NODE;
    const relaunched = spawn(process.execPath, process.argv.slice(1), {
      stdio: "inherit",
      env: process.env,
    });
    relaunched.on("error", (err) => {
      console.error(
        "Failed to relaunch SilkStack under the Electron runtime:",
        err,
      );
      process.exit(1);
    });
    // Stay alive as a wrapper until the real app exits so stdio stays
    // connected and the parent shell doesn't see a premature exit.
    // (Top-level await blocks the rest of the module from running here.)
    const [exitCode] = await new Promise((resolve) =>
      relaunched.on("close", (...args) => resolve(args)),
    );
    process.exit(exitCode ?? 0);
  }
  console.error(
    "SilkStack must be launched with the Electron runtime, not plain Node.\n" +
      "If you see this from a terminal, unset ELECTRON_RUN_AS_NODE and try again.",
  );
  process.exit(1);
}

// Simple development check
const isDev =
  process.env.NODE_ENV === "development" ||
  !app.isPackaged ||
  process.argv.includes("--dev");

// Separate user data for development to prevent conflicts
if (isDev) {
  const userDataPath = app.getPath("userData");
  app.setPath("userData", `${userDataPath} (Dev)`);
}

// =============================================================================
// Privileged media scheme — `silkstack-media://`
//
// Library files are served to the renderer over a custom scheme instead of
// being pushed through IPC as whole-file buffers. `<img>` and `<video>` then
// read ranges straight off disk through Chromium's own media stack, so a
// 400 MB video costs a few MB of reads instead of a 400 MB structured clone.
//
// This call must happen before the `ready` event — the privilege list is read
// once when the network service is configured, and a later registration throws.
// The request handler itself is installed in `setupMediaProtocol()`, which runs
// inside `whenReady`.
// =============================================================================
protocol.registerSchemesAsPrivileged([
  {
    scheme: MEDIA_SCHEME,
    privileges: {
      standard: true, // gives the scheme a real origin (host + path parsing)
      secure: true, // treated as a secure context by the renderer
      stream: true, // required for <video>/<audio> range streaming
      supportFetchAPI: true, // lets renderer code fetch() a media URL
      corsEnabled: true, // CORS applies, so responses carry ACAO for canvas use
    },
  },
]);

// Parser version - increment when parser logic changes
// This ensures cache is invalidated when parsing rules change
const PARSER_VERSION = 5; // v5: A blank negative prompt no longer duplicates the positive (polarity-aware prompt walk, BasicGuider fix)

// Get platform-specific icon
function getIconPath() {
  const root = app.getAppPath();
  if (process.platform === "win32") {
    // For Windows, use the .ico file
    return path.join(root, "public", "icon.ico");
  } else if (process.platform === "darwin") {
    // macOS prefers high-resolution PNG or ICNS
    return path.join(root, "public", "SilkStack 1024.png");
  } else {
    // Linux and others
    return path.join(root, "public", "SilkStack 512.png");
  }
}

const execFileAsync = promisify(execFile);

// The extension sets and MIME mapping live in directoryScanner.mjs, which is
// where they are used; importing them keeps one source of truth for "what
// counts as a media file".

const parseFrameRate = (value) => {
  if (typeof value !== "string" || !value.includes("/")) {
    return null;
  }
  const [num, den] = value.split("/").map((part) => Number(part));
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) {
    return null;
  }
  return num / den;
};

const buildVideoInfoFromProbe = (stream, format) => {
  const frameRate =
    parseFrameRate(stream?.r_frame_rate) ??
    parseFrameRate(stream?.avg_frame_rate);
  const frameCount =
    typeof stream?.nb_frames === "string"
      ? Number(stream.nb_frames)
      : stream?.nb_frames;
  const durationValue =
    typeof format?.duration === "string"
      ? Number(format.duration)
      : format?.duration;

  // ffprobe reports the *coded* width/height — the pixel grid as stored.
  // Rotated videos (portrait phone/ComfyUI recordings are often 90/270°)
  // keep the pre-rotation grid, so swap width/height for display purposes.
  const rotationTag = Number(stream?.tags?.rotate ?? stream?.tags?.rotation);
  const sideRotation = stream?.side_data_list?.find(
    (entry) => typeof entry?.rotation === "number",
  )?.rotation;
  const rotation = Number.isFinite(rotationTag)
    ? rotationTag
    : Number.isFinite(sideRotation)
      ? sideRotation
      : 0;
  const portrait = rotation % 180 === 90;
  const codedWidth = typeof stream?.width === "number" ? stream.width : null;
  const codedHeight = typeof stream?.height === "number" ? stream.height : null;

  return {
    frame_rate: Number.isFinite(frameRate) ? frameRate : null,
    frame_count: Number.isFinite(frameCount) ? frameCount : null,
    duration_seconds: Number.isFinite(durationValue) ? durationValue : null,
    width:
      portrait && codedWidth !== null && codedHeight !== null
        ? codedHeight
        : codedWidth,
    height:
      portrait && codedWidth !== null && codedHeight !== null
        ? codedWidth
        : codedHeight,
    rotation,
    codec: stream?.codec_name || null,
    format: format?.format_name || null,
  };
};

// ffprobe is a child process per video, so it is the one step here that can
// outlive its input: a truncated, locked or network-stalled file leaves
// execFile pending forever, and the renderer's enrichment slot waits with it.
// The timeout turns that into an ordinary probe failure the caller already
// knows how to fall back from (local MP4 box parsing). maxBuffer is raised
// well above execFile's 1 MB default because a metadata-rich MP4 dumps its
// whole tag set as JSON on stdout.
const FFPROBE_TIMEOUT_MS = 15_000;
const FFPROBE_MAX_BUFFER = 16 * 1024 * 1024;

async function readVideoMetadataWithFfprobe(filePath) {
  // Binary resolution order: explicit env override → the ffprobe bundled in
  // node_modules (ffprobe-static) → PATH lookup for system installs. The
  // bundled binary makes video probing work on machines without ffmpeg.
  const ffprobePath = process.env.FFPROBE_PATH || ffprobeStatic.path || "ffprobe";
  const { stdout } = await execFileAsync(
    ffprobePath,
    [
      "-v",
      "quiet",
      "-print_format",
      "json",
      "-show_streams",
      "-show_format",
      filePath,
    ],
    {
      encoding: "utf8",
      timeout: FFPROBE_TIMEOUT_MS,
      maxBuffer: FFPROBE_MAX_BUFFER,
      killSignal: "SIGKILL",
    },
  );

  const output = typeof stdout === "string" ? stdout : stdout.toString("utf8");
  const payload = JSON.parse(output);
  const format = payload?.format ?? {};
  const tags = format.tags ?? {};
  const streams = Array.isArray(payload?.streams) ? payload.streams : [];
  const videoStream =
    streams.find((stream) => stream?.codec_type === "video") ?? {};

  return {
    comment: tags.comment,
    description: tags.description,
    title: tags.title,
    // ComfyUI save nodes embed the workflow/prompt as mdta-style tags;
    // pass them through so the renderer can resolve generation metadata.
    workflow: tags.workflow,
    prompt: tags.prompt,
    encoder: tags.encoder,
    video: buildVideoInfoFromProbe(videoStream, format),
  };
}

let mainWindow;
// Map of windowId -> BrowserWindow for all open image viewer windows
const imageViewerWindows = new Map();
// Popped-out similarity stacks: windowId -> BrowserWindow. Unlike the viewer,
// several stack windows are expected at once (one per stack the user pulls
// out), so this is a Map and never reused or focused-instead-of-opened.
const stackWindows = new Map();
// Single dev-tools window (reopened/focused instead of duplicating)
let devToolsWindow = null;
// Pending image data for windows that haven't signalled ready yet (windowId -> data)
const pendingViewerData = new Map();
// The latest payload for each open stack window (windowId -> data). It starts
// as the snapshot the window was opened with and is replaced by every live
// refresh, so a window that has not finished loading yet — or reloads — is
// handed the newest copy when it signals ready, not a stale one.
const lastStackData = new Map();
// The group each stack window was opened for (windowId -> groupKey), so a live
// refresh can only ever name the stack its window is showing.
const stackWindowGroupKeys = new Map();
// Popped-out Albums and Lenses: windowId -> BrowserWindow. Same lifetime model
// as stack windows — several may be open at once, one per collection. The
// latest payload and the collection identity are parked per window so a
// loading/reloading window gets the current snapshot and a live refresh can
// only ever update the collection its window was opened for.
const collectionWindows = new Map();
const lastCollectionData = new Map();
const collectionWindowIdentities = new Map(); // windowId -> { kind, collectionId }
// Child-window "Add photos" picker asks the main window for a slim library
// snapshot through this request/response map (requestId -> { resolve, timer }).
const pendingLibrarySnapshotRequests = new Map();
let librarySnapshotRequestCounter = 0;
// Child-window Lens actions that need the main window's semantic coordinator
// and full library: requestId -> { resolve, timer }.
const pendingLensActionRequests = new Map();
let lensActionRequestCounter = 0;
// Popped-out image comparisons: windowId -> BrowserWindow. Several may be
// open at once (different pairs), so this is a Map rather than a single
// window. The payload is parked per window so one that reloads — or signals
// ready after a slow load — is handed its pair instead of an empty surface.
const compareWindows = new Map();
const lastCompareData = new Map();

// ── Compare-window compact geometry ──────────────────────────────────
// The compare surface and the main process MUST agree on this rule: the
// renderer computes the frame for the picture at the current zoom and sends
// it over `set-compare-window-content-size`; the initial size below is the
// same computation so the window never flashes at a wrong size.
const COMPARE_PADDING_TOTAL = 32; // p-4 on both sides
const COMPARE_CHROME_TOTAL = 64; // 32px drag bar + 32px footer
const COMPARE_MIN_CONTENT_WIDTH = 272; // mirrors the viewer's compact floor
const COMPARE_MIN_CONTENT_HEIGHT = 192;
const COMPARE_MIN_IMAGE_WIDTH = COMPARE_MIN_CONTENT_WIDTH - COMPARE_PADDING_TOTAL;
const COMPARE_MIN_IMAGE_HEIGHT =
  COMPARE_MIN_CONTENT_HEIGHT - COMPARE_PADDING_TOTAL - COMPARE_CHROME_TOTAL;
/** Gap between the two side-by-side panes (`gap-2` in the module surface). */
const COMPARE_PANE_GAP = 8;

/**
 * The per-pane picture caps for a layout. Mirrors the compare surface: the
 * overlay gets the whole viewport, side-by-side gives each pane half the width
 * minus the gap.
 */
function comparePaneCaps(mode, availWidth, availHeight) {
  return {
    width:
      mode === "side-by-side"
        ? Math.max(
            1,
            Math.floor(
              (availWidth - COMPARE_PADDING_TOTAL - COMPARE_PANE_GAP) / 2,
            ),
          )
        : Math.max(1, availWidth - COMPARE_PADDING_TOTAL),
    height: Math.max(
      1,
      availHeight - COMPARE_PADDING_TOTAL - COMPARE_CHROME_TOTAL,
    ),
  };
}

/**
 * Content size for a compare window showing `imageWidth` x `imageHeight` at
 * `zoom`, on a work area of `availWidth` x `availHeight`.
 *
 * The image is pinned to a base size that is downscaled to fit its pane
 * (never upscaled above 1:1, except to satisfy the window minimum) and then
 * magnified by the zoom, capped per axis. Side-by-side lays two such panes
 * beside each other with a fixed gap. This is the same model as the viewer's
 * compact mode: the window grows with the zoom until the display runs out,
 * after which that axis crops and the user pans.
 */
function computeCompareContentSize(
  imageWidth,
  imageHeight,
  availWidth,
  availHeight,
  zoom = 1,
  mode = "overlay",
) {
  if (
    !Number.isFinite(imageWidth) ||
    imageWidth <= 0 ||
    !Number.isFinite(imageHeight) ||
    imageHeight <= 0 ||
    !Number.isFinite(availWidth) ||
    availWidth <= 0 ||
    !Number.isFinite(availHeight) ||
    availHeight <= 0
  ) {
    return null;
  }

  const caps = comparePaneCaps(mode, availWidth, availHeight);
  const fitScale = Math.min(1, caps.width / imageWidth, caps.height / imageHeight);
  const minFillScale = Math.max(
    COMPARE_MIN_IMAGE_WIDTH / imageWidth,
    COMPARE_MIN_IMAGE_HEIGHT / imageHeight,
  );
  const scale = Math.min(
    Math.max(fitScale, minFillScale),
    caps.width / imageWidth,
    caps.height / imageHeight,
  );
  const baseWidth = Math.max(1, Math.floor(imageWidth * scale));
  const baseHeight = Math.max(1, Math.floor(imageHeight * scale));

  const zoomFactor = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const displayWidth = Math.min(
    Math.max(1, Math.floor(baseWidth * zoomFactor)),
    Math.floor(caps.width),
  );
  const displayHeight = Math.min(
    Math.max(1, Math.floor(baseHeight * zoomFactor)),
    Math.floor(caps.height),
  );
  const contentWidth =
    mode === "side-by-side"
      ? displayWidth * 2 + COMPARE_PANE_GAP + COMPARE_PADDING_TOTAL
      : displayWidth + COMPARE_PADDING_TOTAL;

  return {
    width: Math.round(
      Math.min(availWidth, Math.max(COMPARE_MIN_CONTENT_WIDTH, contentWidth)),
    ),
    height: Math.round(
      Math.min(
        availHeight,
        Math.max(
          COMPARE_MIN_CONTENT_HEIGHT,
          displayHeight + COMPARE_PADDING_TOTAL + COMPARE_CHROME_TOTAL,
        ),
      ),
    ),
  };
}

/**
 * Content size for the compact "maximise" gesture: the picture at the largest
 * size that fits the display's work area, with the chrome added back.
 *
 * Unlike the open-time compact rule this MAY upscale a small picture — the
 * gesture means "show this as large as this display allows", and a 512px file
 * that stayed 512px would look exactly like the un-maximised window. Large
 * files are downscaled as usual. The picture keeps its aspect ratio; the
 * window is the picture plus its bars. Side-by-side fits two panes instead of
 * one, so each is about half as wide.
 */
function computeCompareFillContentSize(
  imageWidth,
  imageHeight,
  availWidth,
  availHeight,
  mode = "overlay",
) {
  if (
    !Number.isFinite(imageWidth) ||
    imageWidth <= 0 ||
    !Number.isFinite(imageHeight) ||
    imageHeight <= 0 ||
    !Number.isFinite(availWidth) ||
    availWidth <= 0 ||
    !Number.isFinite(availHeight) ||
    availHeight <= 0
  ) {
    return null;
  }

  const caps = comparePaneCaps(mode, availWidth, availHeight);
  const scale = Math.min(caps.width / imageWidth, caps.height / imageHeight);
  const displayWidth = Math.max(1, Math.floor(imageWidth * scale));
  const displayHeight = Math.max(1, Math.floor(imageHeight * scale));
  const contentWidth =
    mode === "side-by-side"
      ? displayWidth * 2 + COMPARE_PANE_GAP + COMPARE_PADDING_TOTAL
      : displayWidth + COMPARE_PADDING_TOTAL;

  return {
    width: Math.round(Math.min(availWidth, contentWidth)),
    height: Math.round(
      Math.min(
        availHeight,
        displayHeight + COMPARE_PADDING_TOTAL + COMPARE_CHROME_TOTAL,
      ),
    ),
  };
}

/**
 * Resize a compare window to `contentWidth` x `contentHeight`, growing or
 * shrinking around its current centre and keeping it on its display.
 *
 * The size goes through `setContentSize`: `setBounds` makes the caller add the
 * window frame, and on Windows at fractional scaling that frame is rounded
 * again on every request — a 672px picture pane came back 675px, leaving a
 * hairline gap the compare surface cannot hide. `setContentSize` is exact. The
 * recentring is a second, position-only commit; the deltas are a few pixels,
 * so there is no visible lurch (the viewer avoids this pair only because its
 * frames change by hundreds of pixels per zoom step).
 *
 * `centerOnDisplay` centres the result in the display's work area instead of
 * around the window's current centre; the compact maximise gesture uses it.
 */
function applyCompareContentSize(win, contentWidth, contentHeight, options = {}) {
  if (!win || win.isDestroyed()) return;

  // Compact mode owns the frame: if the user maximised the window, zooming
  // brings it back down so it can grow with the picture, exactly as the
  // viewer's compact mode does. (Skipping the resize while maximised was what
  // left a full-screen window with a small picture in one corner.)
  if (win.isMaximized()) {
    win.unmaximize();
  }

  const width = Math.round(Number(contentWidth));
  const height = Math.round(Number(contentHeight));
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    return;
  }

  const bounds = win.getBounds();
  const currentContent = win.getContentBounds();
  const workArea = electron.screen.getDisplayMatching(bounds).workArea;
  const targetWidth = Math.min(width, workArea.width);
  const targetHeight = Math.min(height, workArea.height);
  if (targetWidth === currentContent.width && targetHeight === currentContent.height) {
    return;
  }

  const frameWidth = Math.max(0, bounds.width - currentContent.width);
  const frameHeight = Math.max(0, bounds.height - currentContent.height);

  let x;
  let y;
  if (options.centerOnDisplay) {
    x = Math.round(workArea.x + (workArea.width - (targetWidth + frameWidth)) / 2);
    y = Math.round(workArea.y + (workArea.height - (targetHeight + frameHeight)) / 2);
  } else {
    // Keep the window's centre fixed across the resize.
    const centerX = bounds.x + bounds.width / 2;
    const centerY = bounds.y + bounds.height / 2;
    x = Math.round(centerX - (targetWidth + frameWidth) / 2);
    y = Math.round(centerY - (targetHeight + frameHeight) / 2);
  }
  const maxX = Math.max(
    workArea.x,
    workArea.x + workArea.width - (targetWidth + frameWidth),
  );
  const maxY = Math.max(
    workArea.y,
    workArea.y + workArea.height - (targetHeight + frameHeight),
  );
  x = Math.min(Math.max(x, workArea.x), maxX);
  y = Math.min(Math.max(y, workArea.y), maxY);

  // Move+size in one commit, then restore the CONTENT size exactly. On Windows
  // a move re-applies the invisible frame (a 672px pane came back 675px), but
  // setContentSize is exact and keeps the position this commit just set. The
  // opposite order (size, then move) is what breaks the picture fit.
  win.setBounds({
    x,
    y,
    width: targetWidth + frameWidth,
    height: targetHeight + frameHeight,
  });
  win.setContentSize(targetWidth, targetHeight);
}
let skippedVersions = new Set();

// --- Image viewer "compact" (frame-the-image) mode ---
// Normal-mode floor for viewer windows. Compact mode legitimately produces
// much smaller windows, so it temporarily swaps in the COMPACT_MIN_* pair.
const VIEWER_MIN_WIDTH = 800;
const VIEWER_MIN_HEIGHT = 600;
// The compact floor is set by the viewer's top bar, not by the image: below
// ~272px its four buttons (fullscreen, compact, delete, sidebar) would slide
// under the OS-drawn window controls. The bar keeps all four in both modes, so
// the sidebar toggle costs the compact window ~32px of width it did not need
// while it was hidden. Extreme aspect ratios letterbox slightly rather than
// clipping the chrome.
const COMPACT_MIN_WIDTH = 272;
const COMPACT_MIN_HEIGHT = 160;
// Viewer windowIds currently shaping themselves to the image
const viewerCompactWindows = new Set();
// windowId -> { bounds, wasMaximized } captured on first entry into compact mode,
// so leaving the mode returns the window exactly where it was.
const viewerCompactRestore = new Map();
// windowId -> { anchorX, anchorY, placedX, placedY }: the point a compact window
// grows and shrinks around, and the corner we last put it at. A window still
// sitting on `placed` has not been touched by the user, which is what lets a
// hand-moved window keep its own centre instead of being pulled back to the app
// window on the next image.
const viewerCompactPlacement = new Map();
// windowId -> { width, height }: the largest content size this image is allowed
// to take, in content units — the fit at scale 1. The renderer computes it and
// sends it with every re-fit, and it is kept here because a maximise has to be
// undone from inside the event that reports it, before the viewer could be asked
// what the fit is. Same number the window maximum is built from; the two are
// stored separately because that one carries COMPACT_MAX_MARGIN.
const viewerCompactCeiling = new Map();
// windowId -> { width, height }: the window maximum actually in force, in window
// units. Kept because a fullscreen request has to LIFT the maximum that compact
// mode installed — Windows applies a window maximum to a fullscreen window, so an
// unlifted one clamps the display-sized frame straight back down to the image's
// fit and the fullscreen button looks dead (measured: 589x1143 on a 2048x1152
// display, `isFullScreen` true). The value is remembered rather than recomputed so
// the restore can't drift from what was applied: the ceiling above is only half
// of it, the other half being the size the renderer asked for.
const viewerCompactMaxSize = new Map();
// Positions closer than this to the one we set count as ours — the frame is
// rounded to whole physical pixels, so a window "at" our position can report a
// DIP or two of drift.
const COMPACT_MOVE_TOLERANCE = 4;
// Slack added to a compact window's maximum size. setMaximumSize takes *window*
// units while the viewer's ceiling is a content size, and the frame's invisible
// resize border is worth a few DIPs — clamping exactly would shave the requested
// content area. A little generosity costs nothing: the maximum only has to stop
// short of the work area, and the few DIPs it overshoots the fit by are taken
// back inside the same turn as the maximise, before the frame is painted.
const COMPACT_MAX_MARGIN = 32;

/**
 * The rect a compact viewer is centred in.
 *
 * The main app window, when it is on screen, so the viewer reads as belonging
 * to the app rather than floating loose over the desktop. A maximised main
 * window already covers its display's work area, which makes this identical to
 * centring on the screen — the two differ only while the app is restored to a
 * smaller size, and then "over the app" is the useful answer.
 *
 * @param {BrowserWindow} win
 * @returns {{x:number,y:number,width:number,height:number}}
 */
function viewerPlacementTarget(win) {
  if (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    mainWindow.isVisible() &&
    !mainWindow.isMinimized()
  ) {
    return mainWindow.getBounds();
  }
  return electron.screen.getDisplayMatching(win.getBounds()).workArea;
}

/**
 * The point a compact window's next shape should grow and shrink around.
 *
 * A window the user has moved by hand anchors on where it is *now*, so a new
 * image opens around the spot they chose rather than jumping back to the middle
 * of the app window — the placement they made is a decision, and re-centring on
 * every image reads as the app refusing to remember it. A window still sitting
 * exactly where we last put it keeps the anchor it already has, which is what
 * makes an image of the same shape open without moving the window at all.
 *
 * @param {BrowserWindow} win
 * @param {{x:number,y:number,width:number,height:number}} bounds the window's bounds after resizing
 * @param {{x:number,y:number,width:number,height:number}} target rect to centre in when nothing else applies
 * @param {boolean} [movedBySystem] true when `bounds` are the window manager's doing, not the user's
 */
function compactAnchorFor(win, bounds, target, movedBySystem = false) {
  const previous = viewerCompactPlacement.get(win.id);
  if (previous) {
    const movedByUser =
      !movedBySystem &&
      (Math.abs(bounds.x - previous.placedX) > COMPACT_MOVE_TOLERANCE ||
        Math.abs(bounds.y - previous.placedY) > COMPACT_MOVE_TOLERANCE);
    if (movedByUser) {
      return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    }
    return { x: previous.anchorX, y: previous.anchorY };
  }
  // First placement — entering the mode, or the window opening compact — starts
  // over the app window (or the display's work area when that is off screen).
  return { x: target.x + target.width / 2, y: target.y + target.height / 2 };
}

/**
 * Sizes a viewer window to an exact content area and centres it in `target`.
 *
 * The position is derived from the size we *asked* for, never from the size the
 * OS reports back. The frame is rounded to whole physical pixels, so an
 * identical request can come back a couple of DIPs larger; a centring that read
 * that number would put the window somewhere slightly different on every load,
 * which is what made an image of the same aspect ratio appear to nudge the
 * window. From the request, the position is a pure function of the image's
 * shape — same shape, same spot, whatever the display scaling does.
 *
 * @param {BrowserWindow} win
 * @param {number} contentWidth
 * @param {number} contentHeight
 * @param {{x:number,y:number,width:number,height:number}} target rect to centre in
 * @param {boolean} [recenter] false to leave the window where the user put it
 */
function applyViewerContentSize(
  win,
  contentWidth,
  contentHeight,
  target,
  recenter = true,
) {
  // The drag bar is a `-webkit-app-region: drag` strip, so double-clicking it
  // maximises the window on Windows. setContentSize is a no-op while maximised,
  // which would silently wedge every later resize — so leave that state first.
  //
  // Noted before leaving it, because a maximised frame sits wherever the window
  // manager parked it (the work area's top-left), and that corner is not evidence
  // of anything the user did. Read as a hand-move it would become the anchor, and
  // the window would settle into the corner instead of coming back.
  const wasMaximized = win.isMaximized();
  if (wasMaximized) {
    win.unmaximize();
  }

  // A compact window is never larger than the display it is about to sit on,
  // which is the target's display: the viewer may well be moving to it.
  const workArea = electron.screen.getDisplayMatching(target).workArea;
  const width = Math.min(contentWidth, workArea.width);
  const height = Math.min(contentHeight, workArea.height);

  // The frame around the web-page area, as a size. setBounds — the one call that
  // resizes and moves in the *same* commit — takes the window's outer size, while
  // everything above this line is a content size. Measured rather than assumed,
  // because the title-bar overlay and the display scaling both move it, and
  // clamped, because a reading taken in the same turn the window was unmaximised
  // is not worth trusting.
  const before = win.getBounds();
  const beforeContent = win.getContentBounds();
  const frameWidth = Math.min(64, Math.max(0, before.width - beforeContent.width));
  const frameHeight = Math.min(64, Math.max(0, before.height - beforeContent.height));

  let x = before.x;
  let y = before.y;
  if (recenter) {
    // Measured in content sizes, so the window's own border is ignored — a
    // pixel or two of asymmetry, in exchange for a position that cannot drift.
    const anchor = compactAnchorFor(win, before, target, wasMaximized);
    x = Math.round(anchor.x - width / 2);
    y = Math.round(anchor.y - height / 2);
  }

  // Centring a window taller or wider than its target would hang it off the
  // display, so pull it back on — this only ever moves a window that is
  // actually overflowing, never one the user has parked at an edge.
  const maxX = Math.max(workArea.x, workArea.x + workArea.width - width);
  const maxY = Math.max(workArea.y, workArea.y + workArea.height - height);
  x = Math.min(Math.max(x, workArea.x), maxX);
  y = Math.min(Math.max(y, workArea.y), maxY);

  // Size and position in *one* commit, never a resize followed by a move.
  // setContentSize keeps the top-left corner, so a separate setBounds to
  // re-centre means the window-manager applies the new size in the old place
  // first, and paints there before the move lands. Measured on a 2048x1104 work
  // area, one wheel step of the compact zoom (739 -> 1104 wide) drew the frame
  // with its centre 182 DIP to the right of where it belonged for that commit,
  // and the matching zoom-out step put it 293 DIP the other way — a lurch the
  // user sees on every step, in both directions, because compact windows grow
  // per axis and so move a long way per step. Windows applies an unchanged
  // SetWindowPos as nothing at all, so a re-apply that computes the geometry it
  // already has costs no paint.
  win.setBounds({
    x,
    y,
    width: width + frameWidth,
    height: height + frameHeight,
  });

  // Record where the window *ended up*, not where it was aimed: a clamp that
  // pulled a too-large window back onto the display moves the centre with it,
  // and anchoring on the aim would make the next same-shaped image try to push
  // it back out again. From the realised bounds the placement is a fixed point —
  // same shape, same spot, to the pixel.
  //
  // The centre is taken with the size we *asked* for, for the same reason the
  // position is: the OS reports the content area a couple of DIPs wide, and an
  // anchor built from that number sits half the difference off — enough to give
  // the next image of the same shape a visible nudge.
  const placed = win.getBounds();
  viewerCompactPlacement.set(win.id, {
    anchorX: placed.x + width / 2,
    anchorY: placed.y + height / 2,
    placedX: placed.x,
    placedY: placed.y,
  });
}

/**
 * setupFullscreenHandlers - Tracks fullscreen state changes and notifies renderer.
 * These events work on macOS, Windows, and Linux.
 * @param {BrowserWindow} win 
 */
function setupFullscreenHandlers(win) {
  if (!win) return;

  win.on("enter-full-screen", () => {
    if (win && !win.isDestroyed()) {
      win.webContents.send("fullscreen-changed", { isFullscreen: true });
    }
  });

  win.on("leave-full-screen", () => {
    if (win && !win.isDestroyed()) {
      win.webContents.send("fullscreen-changed", {
        isFullscreen: false,
      });
    }
  });

  // Additional event for Windows/Linux compatibility
  // Some window managers may not fire enter/leave-full-screen consistently
  let lastKnownFullscreenState = false;
  win.on("resize", () => {
    if (win && !win.isDestroyed()) {
      const currentFullscreenState = win.isFullScreen();
      // Only send if the state actually changed to avoid excessive updates
      if (currentFullscreenState !== lastKnownFullscreenState) {
        lastKnownFullscreenState = currentFullscreenState;
        win.webContents.send("fullscreen-state-check", {
          isFullscreen: currentFullscreenState,
        });
      }
    }
  });
}

// --- Zoom Management ---
const ZOOM_STEP = 0.1;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;

function getSafeWebContents() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow.webContents;
  }
  return null;
}

function setZoomFactor(factor) {
  const contents = getSafeWebContents();
  if (!contents) return;

  const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, factor));
  contents.setZoomFactor(clamped);
}

function resetZoom() {
  setZoomFactor(1);
}

function adjustZoom(delta) {
  const contents = getSafeWebContents();
  if (!contents) return;

  const currentZoom = contents.getZoomFactor();
  setZoomFactor(currentZoom + delta);
}

const zoomMenuItems = [
  {
    label: "Reset Zoom",
    accelerator: "CmdOrCtrl+0",
    click: resetZoom,
  },
  {
    label: "Zoom In",
    accelerator: "CmdOrCtrl+=",
    click: () => adjustZoom(ZOOM_STEP),
  },
  {
    label: "Zoom In (+)",
    accelerator: "CmdOrCtrl+Plus",
    visible: false,
    click: () => adjustZoom(ZOOM_STEP),
  },
  {
    label: "Zoom In (Numpad)",
    accelerator: "CmdOrCtrl+numadd",
    visible: false,
    click: () => adjustZoom(ZOOM_STEP),
  },
  {
    label: "Zoom Out",
    accelerator: "CmdOrCtrl+-",
    click: () => adjustZoom(-ZOOM_STEP),
  },
  {
    label: "Zoom Out (Numpad)",
    accelerator: "CmdOrCtrl+numsub",
    visible: false,
    click: () => adjustZoom(-ZOOM_STEP),
  },
];

// --- Settings Management ---
const settingsPath = path.join(app.getPath("userData"), "settings.json");

async function readSettings() {
  try {
    const data = await fs.readFile(settingsPath, "utf-8");
    return JSON.parse(data);
  } catch (error) {
    // If file doesn't exist or is invalid, return empty object
    return {};
  }
}

async function saveSettings(settings) {
  try {
    await fs.writeFile(settingsPath, JSON.stringify(settings, null, 2));
  } catch (error) {
    console.error("Error saving settings:", error);
  }
}

// Synchronous variants for the window `close` path. A window close handler
// cannot await: Electron destroys the window and may quit the app before an
// async write lands, so the remembered bounds would silently be lost.
function readSettingsSync() {
  try {
    return JSON.parse(fsSync.readFileSync(settingsPath, "utf-8"));
  } catch (error) {
    return {};
  }
}

function saveSettingsSync(settings) {
  try {
    fsSync.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  } catch (error) {
    console.error("Error saving settings:", error);
  }
}

// --- Appearance preference (Settings → General → Theme) ---
// Electron's nativeTheme.themeSource is the app-wide source of truth: when
// forced to 'light' or 'dark', shouldUseDarkColors follows it, the 'updated'
// handler repaints every window's background and title-bar overlay, and every
// renderer receives the effective answer through get-theme / theme-updated.
// 'system' hands control back to the OS. An unknown value (hand-edited
// settings file) falls back to 'system'.
const THEME_PREFERENCES = new Set(["system", "light", "dark"]);

function applyThemePreference(preference) {
  const source = THEME_PREFERENCES.has(preference) ? preference : "system";
  if (nativeTheme.themeSource !== source) {
    nativeTheme.themeSource = source;
  }
}

async function getCacheRootPath() {
  const settings = await readSettings();
  if (
    settings &&
    typeof settings.cachePath === "string" &&
    settings.cachePath.trim().length > 0
  ) {
    return settings.cachePath;
  }
  return app.getPath("userData");
}
// --- End Settings Management ---

// --- AI GPU preference (Settings → AI Intelligence) ---
// WebGPU cannot select a GPU by name: `powerPreference` in requestAdapter
// is only a hint, and on dual-GPU Windows machines Chromium's GPU process
// typically keeps the display-connected adapter (usually the integrated
// GPU) active — so WebLLM gets the iGPU even when 'high-performance' is
// requested. These Chromium switches make the GPU process itself prefer
// the chosen adapter class before the first window (and thus the GPU
// process) starts; the WebGPU adapter selection then honors it.
// Best-effort: some drivers and Windows power plans can still override.
// 'auto' and 'software' need no switch here — gpuPreference.ts handles
// software via forceFallbackAdapter at request time. A restart is required
// for a change to take effect (the switch is only read at startup).
const AI_GPU_PREFERENCE_SWITCHES = {
  "high-performance": "force_high_performance_gpu",
  "low-power": "force_low_power_gpu",
};

try {
  const settings = await readSettings();
  const gpuSwitch = AI_GPU_PREFERENCE_SWITCHES[settings?.aiDevicePreference];
  if (gpuSwitch) {
    app.commandLine.appendSwitch(gpuSwitch);
  }
} catch {
  // Default: Chromium's own adapter selection (see gpuPreference.ts).
}
// --- End AI GPU preference ---

// --- Application Menu ---
// Whether the Help → "Try Premium" upsell should be in the native menu.
// The renderer decides it — premium status is computed there — and pushes the
// visibility whenever it changes; main only reflects it. Until that first
// push (a few hundred ms after launch) the item is absent, well before anyone
// could open the Help menu.
let tryPremiumMenuVisible = false;

function setTryPremiumMenuVisible(visible) {
  const next = visible === true;
  if (next === tryPremiumMenuVisible) return;
  tryPremiumMenuVisible = next;
  createApplicationMenu();
}

function createApplicationMenu() {
  const template = [
    {
      label: "File",
      submenu: [
        {
          label: "Add Folder...",
          accelerator: "CmdOrCtrl+O",
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send("menu-add-folder");
            }
          },
        },
        { role: "reload" },
        { role: "forceReload" },
        { type: "separator" },
        {
          label: "Settings",
          accelerator: "CmdOrCtrl+,",
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send("menu-open-settings");
            }
          },
        },
        { type: "separator" },
        {
          label: "Exit",
          accelerator: process.platform === "darwin" ? "Cmd+Q" : "Alt+F4",
          click: () => {
            app.quit();
          },
        },
      ],
    },

    {
      label: "View",
      submenu: [
        {
          label: "Toggle Grid/List View",
          accelerator: "CmdOrCtrl+L",
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send("menu-toggle-view");
            }
          },
        },
        { type: "separator" },
        { role: "toggleDevTools" },
        { type: "separator" },
        ...zoomMenuItems,
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },

    {
      label: "Help",
      submenu: [
        ...(tryPremiumMenuVisible
          ? [
              {
                label: "Try Premium",
                click: () => {
                  if (mainWindow) {
                    mainWindow.webContents.send("menu-open-license");
                  }
                },
              },
              { type: "separator" },
            ]
          : []),
        {
          label: "Documentation",
          click: async () => {
            await shell.openExternal(
              "https://github.com/skkut/silkstack#readme",
            );
          },
        },
        {
          label: "Report Bug",
          click: async () => {
            await shell.openExternal(
              "https://github.com/skkut/silkstack/issues/new",
            );
          },
        },
        {
          label: "View on GitHub",
          click: async () => {
            await shell.openExternal("https://github.com/skkut/silkstack");
          },
        },
        { type: "separator" },
        {
          label: `About SilkStack Image Browser`,
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send("menu-open-about");
            }
          },
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}
// --- End Application Menu ---

// Auto-updater removed

function createWindow(startupDirectory = null) {
  // Create the browser window
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
    icon: getIconPath(),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      enableRemoteModule: false,
      webSecurity: true,
      preload: path.join(__dirname, "preload.js"),
    },
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: nativeTheme.shouldUseDarkColors ? '#1a1a1a' : '#f3f4f6',
      symbolColor: nativeTheme.shouldUseDarkColors ? '#ffffff' : '#000000',
      height: 44,
    },
    show: false, // Don't show until ready
  });

  // Create application menu
  createApplicationMenu();

  // Ensure zoom starts at the default level
  resetZoom();

  // Set window title to include version (keeps it accurate across builds)
  try {
    const appVersion = app.getVersion();
    mainWindow.setTitle(`SilkStack Image Browser`);
  } catch (e) {
    // Fallback if app.getVersion is not available
    mainWindow.setTitle("SilkStack Image Browser");
  }

  // Add Dev indicator to title
  if (isDev) {
    console.log("🔧 Setting initial dev title");
    mainWindow.setTitle("SilkStack Image Browser - Dev");
  }

  // Prevent index.html title from overriding the Dev suffix
  mainWindow.on("page-title-updated", (e, title) => {
    if (isDev) {
      e.preventDefault();
      mainWindow.setTitle(`${title} - Dev`);
    }
  });

  // Load the app
  if (isDev && !process.argv.includes("--dist")) {
    mainWindow.loadURL("http://localhost:5173");
  } else {
    // In production or --dist mode, load from the build output
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }

  // Show window when ready
  mainWindow.once("ready-to-show", () => {
    mainWindow.maximize();
    mainWindow.show();

    // If a startup directory was provided via CLI, send it to the renderer
    if (startupDirectory) {
      console.log("Sending startup directory to renderer:", startupDirectory);
      mainWindow.webContents.send("load-directory-from-cli", startupDirectory);
    }

    // Check for updates in production (REMOVED checkForUpdatesAndNotify to prevent auto-download)
    // Update check is handled in the setTimeout above with checkForUpdates()
  });

  // Open DevTools in development
  // if (isDev) {
  //   mainWindow.webContents.openDevTools();
  // }

  // Open external links in browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.webContents.on("before-input-event", (event, input) => {
    const isZoomModifier = input.control || input.meta;
    if (!isZoomModifier) return;

    const key = input.key?.toLowerCase();
    if (key === "0" || input.code === "Digit0" || input.code === "Numpad0") {
      event.preventDefault();
      resetZoom();
      return;
    }

    if (key === "+" || key === "=" || input.code === "NumpadAdd") {
      event.preventDefault();
      adjustZoom(ZOOM_STEP);
      return;
    }

    if (key === "-" || input.code === "NumpadSubtract") {
      event.preventDefault();
      adjustZoom(-ZOOM_STEP);
    }
  });

  // Handle window closed
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // Setup fullscreen handlers
  setupFullscreenHandlers(mainWindow);
}

// App event handlers
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (event, commandLine, workingDirectory) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      
      const args = commandLine.slice(app.isPackaged ? 1 : 2);
      let potentialPath = null;
      const dirFlagIndex = args.indexOf("--dir");
      
      if (dirFlagIndex !== -1 && args[dirFlagIndex + 1]) {
        potentialPath = args[dirFlagIndex + 1];
      } else {
        potentialPath = args.find((arg) => !arg.startsWith("--"));
      }
      
      if (potentialPath) {
        const fullPath = path.resolve(potentialPath);
        fs.stat(fullPath)
          .then(stats => {
            if (stats.isDirectory()) {
              mainWindow.webContents.send("load-directory-from-cli", fullPath);
            }
          })
          .catch(err => {
            console.warn(`Error checking startup path from second instance: ${err.message}`);
          });
      }
    }
  });
}

app.whenReady().then(async () => {
  // Apply the saved appearance override before any window is created so the
  // first window's backgroundColor / title-bar overlay starts in the right
  // theme (and never flashes the OS theme on the way to a pinned one).
  applyThemePreference(readSettingsSync()?.themePreference);

  // Listen for theme changes and notify renderer
  nativeTheme.on("updated", () => {
    const isDark = nativeTheme.shouldUseDarkColors;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor(isDark ? '#0a0a0a' : '#ffffff');
      
      // Update title bar overlay to match new theme
      mainWindow.setTitleBarOverlay({
        color: isDark ? '#1a1a1a' : '#f3f4f6',
        symbolColor: isDark ? '#ffffff' : '#000000',
        height: 44
      });

      mainWindow.webContents.send("theme-updated", {
        shouldUseDarkColors: isDark,
      });
    }

    // Update all open image viewer windows
    for (const viewerWindow of imageViewerWindows.values()) {
      if (viewerWindow && !viewerWindow.isDestroyed()) {
        viewerWindow.setBackgroundColor(isDark ? '#0a0a0a' : '#ffffff');
        viewerWindow.setTitleBarOverlay({
          color: isDark ? '#1a1a1a' : '#f3f4f6',
          symbolColor: isDark ? '#ffffff' : '#000000',
          height: 32
        });
        viewerWindow.webContents.send("theme-updated", {
          shouldUseDarkColors: isDark,
        });
      }
    }

    // ... and every popped-out stack window
    for (const stackWindow of stackWindows.values()) {
      if (stackWindow && !stackWindow.isDestroyed()) {
        stackWindow.setBackgroundColor(isDark ? '#0a0a0a' : '#ffffff');
        stackWindow.setTitleBarOverlay({
          color: isDark ? '#1a1a1a' : '#f3f4f6',
          symbolColor: isDark ? '#ffffff' : '#000000',
          height: 32
        });
        stackWindow.webContents.send("theme-updated", {
          shouldUseDarkColors: isDark,
        });
      }
    }

    // ... and every popped-out Album / Lens window
    for (const collectionWindow of collectionWindows.values()) {
      if (collectionWindow && !collectionWindow.isDestroyed()) {
        collectionWindow.setBackgroundColor(isDark ? '#0a0a0a' : '#ffffff');
        collectionWindow.setTitleBarOverlay({
          color: isDark ? '#1a1a1a' : '#f3f4f6',
          symbolColor: isDark ? '#ffffff' : '#000000',
          height: 32
        });
        collectionWindow.webContents.send("theme-updated", {
          shouldUseDarkColors: isDark,
        });
      }
    }
  });

  let startupDirectory = null;

  // Check for a directory path provided as a command-line argument
  // In dev, args start at index 2 (`electron . /path`); in packaged app, at index 1 (`app.exe /path`)
  const args = process.argv.slice(app.isPackaged ? 1 : 2);

  // Support both --dir flag and direct path
  let potentialPath = null;
  const dirFlagIndex = args.indexOf("--dir");

  if (dirFlagIndex !== -1 && args[dirFlagIndex + 1]) {
    // Use --dir flag value
    potentialPath = args[dirFlagIndex + 1];
  } else {
    // Fall back to first non-flag argument
    potentialPath = args.find((arg) => !arg.startsWith("--"));
  }

  if (potentialPath) {
    const fullPath = path.resolve(potentialPath);
    try {
      const stats = await fs.stat(fullPath);
      if (stats.isDirectory()) {
        startupDirectory = fullPath;
        console.log("Startup directory specified:", startupDirectory);
      } else {
        console.warn(`Provided startup path is not a directory: ${fullPath}`);
      }
    } catch (error) {
      console.warn(
        `Error checking startup path "${fullPath}": ${error.message}`,
      );
    }
  }

  // Setup IPC handlers for file operations BEFORE creating window
  setupFileOperationHandlers();

  // Serve library media over silkstack-media:// (registered as privileged at
  // module load). Before createWindow so no renderer can race ahead of it.
  setupMediaProtocol();

  createWindow(startupDirectory);

  // Anonymous usage ping — one fire-and-forget POST per 24h, from packaged
  // builds only (dev runs would pollute the data; dev also uses a separate
  // userData folder). Delayed past startup so it never competes with the
  // first paint, never awaited, and silent on every failure. What is (and is
  // not) sent is documented in electron/usagePing.mjs and the README.
  if (app.isPackaged) {
    setTimeout(() => {
      readSettings()
        .then((settings) =>
          maybeSendUsagePing({
            userDataPath: app.getPath("userData"),
            appVersion: app.getVersion(),
            platform: process.platform,
            licenseStatus: settings?.licenseStatus,
            // Both are read purely to separate a running free trial from a
            // paying subscription (see mapPlan); neither leaves the machine.
            licenseProduct: settings?.licenseProduct,
            trialEndsAt: settings?.trialEndsAt,
          }),
        )
        .catch(() => {});
    }, 5000);
  }
});

// Setup IPC handlers for file operations
// Store allowed directory paths for security
const allowedDirectoryPaths = new Set();

// =============================================================================
// Library path allow-list
//
// These live at module scope — not inside `setupFileOperationHandlers()` — so
// that the `silkstack-media://` protocol handler and the file-operation IPC
// handlers enforce the *same* rule. Two copies of an allow-list is one copy too
// many: whichever one is stricter is the one that matters, and a divergence
// would either let a media URL read something IPC refuses, or make a legitimate
// file openable in one direction only.
// =============================================================================

/** Windows paths are case-insensitive; every comparison folds there. */
const foldPathCase = (value) =>
  process.platform === "win32" ? value.toLowerCase() : value;

/** The app's own profile directory — where the metadata/thumbnail caches live. */
const userDataPath = path.normalize(app.getPath("userData"));

/**
 * True when `filePath` sits inside one of the library folders the user has
 * opened in the app.
 */
const isPathAllowed = (filePath) => {
  if (!filePath || typeof filePath !== "string") return false;
  if (allowedDirectoryPaths.size === 0) return false;
  const needle = foldPathCase(path.normalize(filePath));
  const roots = Array.from(allowedDirectoryPaths, (allowedPath) =>
    foldPathCase(path.normalize(allowedPath)),
  );
  // The separator boundary is load-bearing: a plain `startsWith` would let a
  // library at C:\Images also "allow" C:\ImagesBackup\private.png, since the
  // normalized path genuinely does start with those characters.
  return isWithinRoots(needle, roots, path.sep);
};

/** True when `filePath` is inside the app's own profile directory. */
const isInternalPath = (filePath) => {
  if (!filePath || typeof filePath !== "string") return false;
  return isWithinRoots(path.normalize(filePath), [userDataPath], path.sep);
};

const isAllowedOrInternal = (filePath) =>
  isPathAllowed(filePath) || isInternalPath(filePath);

/**
 * Keep the library allow-list attached to a folder rename.
 *
 * An allowed root is either the renamed folder itself or sits inside it
 * (nested library roots). Both must follow the new path; everything else is
 * left untouched. Called by the `rename-folder` handler immediately after the
 * filesystem rename so the very next IPC (the derived-file relocation) already
 * sees the new paths as allowed.
 */
const remapAllowedDirectoryPaths = (oldPath, newPath) => {
  const oldNormalized = path.normalize(oldPath);
  const newNormalized = path.normalize(newPath);
  const oldFolded = foldPathCase(oldNormalized);
  const next = new Set();

  for (const allowed of allowedDirectoryPaths) {
    const allowedNormalized = path.normalize(allowed);
    const allowedFolded = foldPathCase(allowedNormalized);
    if (allowedFolded === oldFolded) {
      next.add(newNormalized);
    } else if (allowedFolded.startsWith(oldFolded + path.sep)) {
      const suffix = allowedNormalized.slice(oldNormalized.length);
      next.add(path.normalize(newNormalized + suffix));
    } else {
      next.add(allowed);
    }
  }

  allowedDirectoryPaths.clear();
  for (const entry of next) allowedDirectoryPaths.add(entry);
};

// =============================================================================
// `silkstack-media://` request handler
//
// URL shape: silkstack-media://local/<base64url(absolute path)>. The path is
// base64url rather than percent-encoded because Windows paths mix `:` and `\`
// (and UNC paths add `\\server\share`) — encoding them keeps Chromium's URL
// normalisation from touching the path at all, which matters on case-sensitive
// filesystems and is merely tidy on Windows.
//
// Three guards, in cheap-to-expensive order: the host and allow-list check
// happen before any filesystem access, and the extension allow-list stops the
// scheme from becoming a general-purpose reader for everything that shares a
// folder with the images (sidecar JSON, config files, the .git directory of a
// folder someone added by mistake).
// =============================================================================
function setupMediaProtocol() {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    // Range requests carry a single safelisted `Range` header, so Chromium
    // normally skips the preflight — but a non-safelisted header (or a fetch
    // with credentials) would trigger one, and an unanswered OPTIONS reads as a
    // broken media source rather than as a CORS problem.
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          "Access-Control-Allow-Headers": "Range",
          "Access-Control-Max-Age": "86400",
        },
      });
    }

    const filePath = parseMediaUrl(request.url);
    if (!filePath) {
      return new Response("Bad request", { status: 400 });
    }

    if (!isPathAllowed(filePath)) {
      return new Response("Forbidden", { status: 403 });
    }

    const contentType = getMediaContentType(filePath);
    if (!contentType) {
      return new Response("Unsupported media type", { status: 403 });
    }

    let stats;
    try {
      stats = await fs.stat(filePath);
    } catch {
      return new Response("Not found", { status: 404 });
    }
    if (!stats.isFile()) {
      return new Response("Not found", { status: 404 });
    }

    const totalSize = stats.size;
    const range = parseRangeHeader(request.headers.get("range"), totalSize);

    if (range && range.unsatisfiable) {
      return new Response(null, {
        status: 416,
        headers: {
          "Content-Range": `bytes */${totalSize}`,
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    const headers = {
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
      // The file watcher replaces files in place (same path, new contents), so
      // a cached body would happily keep serving the pre-edit bytes.
      "Cache-Control": "no-store",
      // Required for `crossOrigin="anonymous"` media: the thumbnail pipeline
      // draws a decoded frame to a canvas, and a non-CORS-approved response
      // would taint it, making `canvas.toBlob()` throw.
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers":
        "Content-Range, Content-Length, Accept-Ranges",
    };

    if (!range) {
      headers["Content-Length"] = String(totalSize);
      return new Response(Readable.toWeb(fsSync.createReadStream(filePath)), {
        status: 200,
        headers,
      });
    }

    // `fs.createReadStream`'s `end` is inclusive, which is exactly HTTP's
    // convention for `bytes=start-end` — no off-by-one adjustment needed.
    const { start, end } = range;
    headers["Content-Length"] = String(end - start + 1);
    headers["Content-Range"] = `bytes ${start}-${end}/${totalSize}`;
    return new Response(
      Readable.toWeb(fsSync.createReadStream(filePath, { start, end })),
      { status: 206, headers },
    );
  });
}

// Helper function for recursive file search — replaced by the streaming
// scanner in directoryScanner.mjs, which the IPC handlers below drive.
// `listDirectoryFiles` collects a whole scan for callers that want the old
// "everything at once" shape; everything user-facing streams instead.

/**
 * Active directory scans, keyed by scan id.
 *
 * A scan is a paused generator plus the sender it belongs to: the renderer
 * pulls one batch at a time through `directory-scan-next`, so a slow renderer
 * throttles the walk instead of queueing batches it has not asked for.
 */
const activeScans = new Map();
let nextScanId = 1;

/**
 * Senders already wired for cleanup. Scans hold an open directory handle, so a
 * window that goes away mid-scan must take its scans with it — otherwise the
 * generator stays parked forever, one leak per closed window.
 */
const watchedSenders = new WeakSet();

function watchSenderDestroyed(sender) {
  if (watchedSenders.has(sender)) {
    return;
  }
  watchedSenders.add(sender);
  sender.once("destroyed", () => {
    for (const [scanId, state] of [...activeScans]) {
      if (state.sender === sender) {
        state.cancelled = true;
        void disposeScan(scanId);
      }
    }
  });
}

/** Close a scan's iterator (releasing its directory handle) and forget it. */
async function disposeScan(scanId) {
  const state = activeScans.get(scanId);
  if (!state) {
    return;
  }
  activeScans.delete(scanId);
  state.cancelled = true;
  try {
    // Returning into a suspended generator runs its `finally` blocks, which is
    // what actually closes the directory handle.
    await state.iterator.return?.(undefined);
  } catch {
    // Nothing useful to do — the walk is being abandoned either way.
  }
}

/**
 * Read one file's `moov` box, opening and closing the file around the walk.
 * Returns the same `{ path, success, ... }` shape the batch read handlers use,
 * so the renderer can treat every batch read alike. A failure is reported as a
 * `reason` rather than an error string because none of them are actionable at
 * the call site: NO_MOOV just means "not an MP4" and the caller keeps whatever
 * ffprobe found. It is logged here instead, where it can be useful.
 */
async function readOneMoov(filePath, maxBytes) {
  let handle = null;
  try {
    const stats = await fs.stat(filePath);
    if (!stats.isFile()) {
      return { path: filePath, success: false, reason: "READ_FAILED" };
    }

    handle = await fs.open(filePath, "r");
    const reader = {
      size: stats.size,
      read: async (offset, length) => {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return bytesRead === length ? buffer : buffer.subarray(0, bytesRead);
      },
    };

    const result = await readMoovBox(reader, maxBytes);
    if (!result.ok) {
      return { path: filePath, success: false, reason: result.reason };
    }
    return {
      path: filePath,
      success: true,
      data: result.bytes,
      offset: result.offset,
    };
  } catch (error) {
    return {
      path: filePath,
      success: false,
      reason: "READ_FAILED",
      error: error?.message || String(error),
    };
  } finally {
    if (handle) {
      await handle.close().catch(() => {});
    }
  }
}

function setupFileOperationHandlers() {
  // `isPathAllowed` / `isInternalPath` / `isAllowedOrInternal` are defined at
  // module scope so the media protocol handler shares them.
  //
  // One shell trash operation per path at a time. Two callers can ask for the
  // same file (a repeated keypress, the library and a stack window); Windows
  // runs the second IFileOperation while the first is still deleting and
  // rejects it with "Operation was aborted" even though the first removed the
  // file. Sharing the first operation's promise removes the race instead of
  // interpreting its error.
  const trashInFlight = new Map();
  /**
   * True while the directory entry still exists. Only ENOENT/ENOTDIR mean
   * "gone": any other stat failure (EPERM, a locked path) leaves the question
   * unanswered, which counts as "still there" so a real failure is never
   * reported as success.
   */
  const pathStillExists = (filePath) => {
    try {
      fsSync.lstatSync(filePath);
      return true;
    } catch (error) {
      return !(error?.code === "ENOENT" || error?.code === "ENOTDIR");
    }
  };
  const normalizeNameKey = (name) => name.toLowerCase();
  const getUniqueName = (name, usedNames) => {
    const parsed = path.parse(name);
    let candidate = name;
    let counter = 2;
    while (usedNames.has(normalizeNameKey(candidate))) {
      candidate = `${parsed.name} (${counter})${parsed.ext}`;
      counter += 1;
    }
    usedNames.add(normalizeNameKey(candidate));
    return candidate;
  };

  // --- Dev Tools Window IPC ---
  ipcMain.handle("open-dev-tools", async (_event, tool) => {
    try {
      // Reuse the existing dev-tools window — Ctrl+Y brings it back to
      // focus instead of stacking duplicate windows.
      if (devToolsWindow && !devToolsWindow.isDestroyed()) {
        devToolsWindow.focus();
        return { success: true };
      }

      const isDark = nativeTheme.shouldUseDarkColors;

      const devWindow = new BrowserWindow({
        width: 1600,
        height: 1000,
        minWidth: 800,
        minHeight: 600,
        backgroundColor: isDark ? '#0f1117' : '#ffffff',
        icon: getIconPath(),
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          enableRemoteModule: false,
          webSecurity: true,
          preload: path.join(__dirname, "preload.js"),
        },
        titleBarStyle: "hidden",
        titleBarOverlay: {
          color: isDark ? '#1a1a1a' : '#f3f4f6',
          symbolColor: isDark ? '#ffffff' : '#000000',
          height: 32,
        },
        show: false,
        autoHideMenuBar: true,
        parent: null,
      });

      // Only known tool ids ([a-z0-9-]) are accepted — anything else falls
      // back to the default so the query param can never route elsewhere.
      const toolName = typeof tool === "string" && /^[a-z0-9-]+$/.test(tool) ? tool : "auto-tag";
      const queryString = `?devtools=${toolName}`;
      if (isDev && !process.argv.includes("--dist")) {
        devWindow.loadURL(`http://localhost:5173${queryString}`);
      } else {
        devWindow.loadFile(
          path.join(__dirname, "..", "dist", "index.html"),
          { search: queryString.substring(1) }
        );
      }

      devWindow.once("ready-to-show", () => {
        devWindow.maximize();
        devWindow.show();
      });

      // Listen for theme changes and update this dev window
      const themeHandler = () => {
        if (!devWindow.isDestroyed()) {
          const dark = nativeTheme.shouldUseDarkColors;
          devWindow.setBackgroundColor(dark ? "#0f1117" : "#ffffff");
          devWindow.setTitleBarOverlay({
            color: dark ? '#1a1a1a' : '#f3f4f6',
            symbolColor: dark ? '#ffffff' : '#000000',
            height: 32,
          });
          devWindow.webContents.send("theme-updated", {
            shouldUseDarkColors: dark,
          });
        }
      };
      nativeTheme.on("updated", themeHandler);
      devToolsWindow = devWindow;
      devWindow.on("closed", () => {
        devToolsWindow = null;
        nativeTheme.removeListener("updated", themeHandler);
      });

      return { success: true };
    } catch (err) {
      console.error("Failed to open dev tools window:", err);
      return { success: false, error: err.message };
    }
  });

  // --- Image Viewer Window IPC ---
  ipcMain.handle("open-image-viewer", async (event, data) => {
    try {
      const isDark = nativeTheme.shouldUseDarkColors;
      const settings = await readSettings();
      const windowState = settings.viewerWindowState || {};

      // Get the main window's display for sizing
      const { screen } = electron;
      const primaryDisplay = screen.getPrimaryDisplay();
      const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize;

      const defaultWidth = Math.round(screenWidth * 0.85);
      const defaultHeight = Math.round(screenHeight * 0.85);

      // Cascade offset so multiple windows don't perfectly overlap
      const cascadeOffset = imageViewerWindows.size * 30;
      const baseX = windowState.x !== undefined ? windowState.x + cascadeOffset : undefined;
      const baseY = windowState.y !== undefined ? windowState.y + cascadeOffset : undefined;

      const viewerWindow = new BrowserWindow({
        x: baseX,
        y: baseY,
        width: windowState.width || defaultWidth,
        height: windowState.height || defaultHeight,
        minWidth: VIEWER_MIN_WIDTH,
        minHeight: VIEWER_MIN_HEIGHT,
        backgroundColor: isDark ? '#0a0a0a' : '#ffffff',
        icon: getIconPath(),
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          enableRemoteModule: false,
          webSecurity: true,
          preload: path.join(__dirname, "preload.js"),
        },
        titleBarStyle: "hidden",
        titleBarOverlay: {
          color: isDark ? '#1a1a1a' : '#f3f4f6',
          symbolColor: isDark ? '#ffffff' : '#000000',
          height: 32,
        },
        show: false,
        autoHideMenuBar: true,
        parent: null, // Independent window, not modal
      });

      // The title bar is hidden, so the OS taskbar / Alt+Tab entry is the only
      // place this window's title is visible. Name the image it opens right
      // away, before its first paint, so the window is identifiable while the
      // renderer is still loading.
      const initialImages = Array.isArray(data?.imageList) ? data.imageList : [];
      const indexedImage = initialImages[data?.currentIndex];
      const initialImage =
        indexedImage?.id === data?.imageId
          ? indexedImage
          : initialImages.find((candidate) => candidate?.id === data?.imageId);
      const initialImageName =
        typeof initialImage?.name === "string" ? initialImage.name.trim() : "";
      viewerWindow.setTitle(
        initialImageName ? `Image: ${initialImageName}` : "Image",
      );

      // index.html's own <title> fires page-title-updated once the page loads
      // and would replace the name above with the app's generic title. Only
      // that generic title is refused: navigation is local to this window, so
      // it alone knows which image is current, and it publishes the name
      // through document.title — which Electron mirrors to the OS title.
      viewerWindow.on("page-title-updated", (e, title) => {
        if (title === "SilkStack Image Browser") e.preventDefault();
      });

      const windowId = viewerWindow.id;
      imageViewerWindows.set(windowId, viewerWindow);

      // Store the initial data to send once the window is ready
      pendingViewerData.set(windowId, data);

      // Ensure window is visible (not off-screen if monitors changed)
      if (baseX !== undefined && baseY !== undefined) {
        const isVisible = screen.getAllDisplays().some((display) => {
          const b = display.bounds;
          return (
            baseX >= b.x &&
            baseX < b.x + b.width &&
            baseY >= b.y &&
            baseY < b.y + b.height
          );
        });
        if (!isVisible) {
          viewerWindow.center();
        }
      }

      if (windowState.isMaximized && imageViewerWindows.size === 1 && !data?.compact) {
        viewerWindow.maximize();
      }

      // A remembered compact mode sizes the window before it is ever shown, so
      // there is no flash of a large empty frame. The renderer computes the
      // size (it owns the layout constants) and re-applies it authoritatively
      // once the real image dimensions are known.
      const initialCompactWidth = Math.round(data?.compactContentWidth ?? 0);
      const initialCompactHeight = Math.round(data?.compactContentHeight ?? 0);
      if (
        data?.compact &&
        initialCompactWidth > 0 &&
        initialCompactHeight > 0
      ) {
        viewerCompactWindows.add(windowId);
        // wasMaximized is false on purpose: we deliberately skipped the
        // maximise above, and re-saving `true` would make every later window
        // open maximised only to be immediately reshaped — a visible flash.
        viewerCompactRestore.set(windowId, {
          bounds: viewerWindow.getBounds(),
          wasMaximized: false,
        });
        viewerWindow.setMinimumSize(COMPACT_MIN_WIDTH, COMPACT_MIN_HEIGHT);
        applyViewerContentSize(
          viewerWindow,
          initialCompactWidth,
          initialCompactHeight,
          viewerPlacementTarget(viewerWindow),
        );
      }

      // A compact window is shaped to its image, so "fill the screen" cannot be
      // honoured literally — but it is a real request, and both ways of making it
      // (the title-bar button, a double-click on the 32px drag bar) land here.
      // It becomes the compact equivalent: as large as this display allows for
      // this image, which is the fit at 1.
      //
      // Done here, in the same turn Windows reported the maximise, and not by
      // asking the viewer. Two things are wrong with the frame Windows just
      // committed: it is a few DIPs over the fit (the ceiling carries
      // COMPACT_MAX_MARGIN), and it is *positioned* at the work area's top-left
      // corner — a maximised window goes to ptMaxPosition, which Windows chooses
      // and Electron cannot set. Correcting the size alone would still leave the
      // window animating across to the corner and back, because the round trip
      // to the renderer and back through React takes tens of milliseconds, and
      // the message loop paints in the middle of it. Corrected here, both are
      // settled before the loop ever reaches a paint, and the window simply
      // appears at the fit, where it already was.
      viewerWindow.on("maximize", () => {
        if (!viewerCompactWindows.has(windowId)) return;

        const ceiling = viewerCompactCeiling.get(windowId);
        if (ceiling) {
          applyViewerContentSize(
            viewerWindow,
            ceiling.width,
            ceiling.height,
            viewerPlacementTarget(viewerWindow),
            true,
          );
        } else if (viewerWindow.isMaximized()) {
          viewerWindow.unmaximize();
        }

        // The viewer still has to hear about the gesture: it owns the remembered
        // size, and "fill the screen" means the largest fit — scale 1 — so that
        // the next image opens the same way. Its re-apply computes this same
        // ceiling and finds the window already there, so it changes nothing.
        viewerWindow.webContents.send("viewer-compact-fill-screen");

        // Backstop for a viewer that cannot answer — it should never be left
        // maximised, since a maximised frame cannot be resized at all.
        setTimeout(() => {
          if (
            !viewerWindow.isDestroyed() &&
            viewerCompactWindows.has(windowId) &&
            viewerWindow.isMaximized()
          ) {
            viewerWindow.unmaximize();
          }
        }, 250);
      });

      // Load the same app with a query parameter
      const queryString = `?imageViewer=true`;
      if (isDev && !process.argv.includes("--dist")) {
        viewerWindow.loadURL(`http://localhost:5173${queryString}`);
      } else {
        viewerWindow.loadFile(
          path.join(__dirname, "..", "dist", "index.html"),
          { search: queryString.substring(1) }
        );
      }

      viewerWindow.once("ready-to-show", () => {
        viewerWindow.show();
      });

      // When the viewer window is closing, save its state (use last closed window's bounds)
      viewerWindow.on("close", async () => {
        if (!viewerWindow || viewerWindow.isDestroyed()) return;

        // A window closed while compact would otherwise persist its tiny
        // image-shaped bounds as the remembered normal-mode size. Save where
        // the window would have been instead.
        const compactRestore = viewerCompactRestore.get(windowId);
        const isMaximized = compactRestore
          ? Boolean(compactRestore.wasMaximized)
          : viewerWindow.isMaximized();
        const bounds =
          compactRestore?.bounds ??
          (isMaximized
            ? viewerWindow.getNormalBounds()
            : viewerWindow.getBounds());

        const currentSettings = await readSettings();
        currentSettings.viewerWindowState = {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          isMaximized,
        };
        await saveSettings(currentSettings);
      });

      // When the viewer window is fully closed, clean up
      viewerWindow.on("closed", () => {
        imageViewerWindows.delete(windowId);
        pendingViewerData.delete(windowId);
        viewerCompactWindows.delete(windowId);
        viewerCompactRestore.delete(windowId);
        viewerCompactPlacement.delete(windowId);
        viewerCompactCeiling.delete(windowId);
        viewerCompactMaxSize.delete(windowId);
        // Notify the main window which child closed
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("image-viewer-closed", { windowId });
        }
      });

      // Listen for theme changes and update this viewer window
      const themeHandler = () => {
        if (!viewerWindow.isDestroyed()) {
          const dark = nativeTheme.shouldUseDarkColors;
          viewerWindow.setBackgroundColor(dark ? "#0a0a0a" : "#ffffff");
          viewerWindow.webContents.send("theme-updated", {
            shouldUseDarkColors: dark,
          });
        }
      };
      nativeTheme.on("updated", themeHandler);
      viewerWindow.on("closed", () => {
        nativeTheme.removeListener("updated", themeHandler);
      });

      // Setup fullscreen handlers
      setupFullscreenHandlers(viewerWindow);

      return { success: true, windowId };
    } catch (error) {
      console.error("Error creating image viewer window:", error);
      return { success: false, error: error.message };
    }
  });

  // Viewer window signals it is ready to receive data
  ipcMain.on("image-viewer-ready", (event) => {
    const senderWindowId = event.sender.id;
    // Find the BrowserWindow whose webContents matches this sender
    const viewerWindow = imageViewerWindows.get(
      [...imageViewerWindows.entries()].find(
        ([, w]) => !w.isDestroyed() && w.webContents.id === senderWindowId
      )?.[0]
    );
    const pending = pendingViewerData.get(
      [...imageViewerWindows.entries()].find(
        ([, w]) => !w.isDestroyed() && w.webContents.id === senderWindowId
      )?.[0]
    );

    if (viewerWindow && pending) {
      viewerWindow.webContents.send("image-viewer-update", pending);
      // Clear pending after sending
      const mapKey = [...imageViewerWindows.entries()].find(
        ([, w]) => !w.isDestroyed() && w.webContents.id === senderWindowId
      )?.[0];
      if (mapKey !== undefined) {
        pendingViewerData.delete(mapKey);
      }
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      // Fallback: ask main window to send current image (legacy path)
      mainWindow.webContents.send("image-viewer-navigate", "current");
    }
  });

  // Viewer window requests navigation — forward to main window with the sender's windowId
  ipcMain.on("image-viewer-navigate", (event, direction) => {
    const senderWebContentsId = event.sender.id;
    const windowId = [...imageViewerWindows.entries()].find(
      ([, w]) => !w.isDestroyed() && w.webContents.id === senderWebContentsId
    )?.[0];

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("image-viewer-navigate", { direction, windowId });
    }
  });

  // Viewer window sends an action (delete, rename, etc.) — forward with sender's windowId
  ipcMain.on("image-viewer-action", (event, action) => {
    const senderWebContentsId = event.sender.id;
    const windowId = [...imageViewerWindows.entries()].find(
      ([, w]) => !w.isDestroyed() && w.webContents.id === senderWebContentsId
    )?.[0];

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("image-viewer-action", { ...action, windowId });
    }
  });

  // Viewer window is requesting to close itself
  ipcMain.on("image-viewer-close", (event) => {
    const senderWebContentsId = event.sender.id;
    const entry = [...imageViewerWindows.entries()].find(
      ([, w]) => !w.isDestroyed() && w.webContents.id === senderWebContentsId
    );
    if (entry) {
      entry[1].close();
    }
  });

  // Main window sends an image update to a specific viewer window
  ipcMain.on("image-viewer-update-from-main", (event, data) => {
    const { windowId, ...imageData } = data;
    if (windowId !== undefined) {
      const targetWindow = imageViewerWindows.get(windowId);
      if (targetWindow && !targetWindow.isDestroyed()) {
        targetWindow.webContents.send("image-viewer-update", imageData);
      }
    } else {
      // Fallback: send to all open viewer windows
      for (const [, w] of imageViewerWindows) {
        if (!w.isDestroyed()) {
          w.webContents.send("image-viewer-update", imageData);
        }
      }
    }
  });

  // --- Stack Window IPC ---
  // A similarity stack popped out into its own window. Modelled on the image
  // viewer above, with two differences that follow from what it shows: several
  // stack windows coexist (a Map, no single-instance reuse), and it remembers
  // its own size/position separately — a stack window is a browsing surface,
  // and sharing `viewerWindowState` would make the two fight over one set of
  // bounds and have a popped-out stack open at the viewer's compact size.
  ipcMain.handle("open-stack-window", async (event, data) => {
    const opener = event.sender;
    try {
      if (!data || typeof data !== "object" || !Array.isArray(data.imageList)) {
        return { success: false, error: "Invalid stack payload" };
      }

      const isDark = nativeTheme.shouldUseDarkColors;
      const settings = await readSettings();
      const windowState = settings.stackWindowState || {};

      const { screen } = electron;
      const primaryDisplay = screen.getPrimaryDisplay();
      const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize;

      const defaultWidth = Math.round(screenWidth * 0.8);
      const defaultHeight = Math.round(screenHeight * 0.8);

      // Cascade so a second stack window does not land exactly on the first.
      const cascadeOffset = stackWindows.size * 30;
      const baseX = windowState.x !== undefined ? windowState.x + cascadeOffset : undefined;
      const baseY = windowState.y !== undefined ? windowState.y + cascadeOffset : undefined;

      // Restore the maximised state alongside the bounds. A maximised window
      // saves its NORMAL bounds (see the close handler), so recreating at
      // those bounds and maximising reproduces what the user left. Only the
      // first window restores it: a second stack should cascade as a normal
      // window rather than cover the screen too.
      const shouldMaximize =
        Boolean(windowState.isMaximized) && stackWindows.size === 0;

      const stackWindow = new BrowserWindow({
        x: baseX,
        y: baseY,
        width: windowState.width || defaultWidth,
        height: windowState.height || defaultHeight,
        minWidth: 560,
        minHeight: 400,
        backgroundColor: isDark ? '#0a0a0a' : '#ffffff',
        icon: getIconPath(),
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          enableRemoteModule: false,
          webSecurity: true,
          preload: path.join(__dirname, "preload.js"),
        },
        titleBarStyle: "hidden",
        titleBarOverlay: {
          color: isDark ? '#1a1a1a' : '#f3f4f6',
          symbolColor: isDark ? '#ffffff' : '#000000',
          height: 32,
        },
        show: false,
        autoHideMenuBar: true,
        parent: null, // Independent window, not modal
      });

      // The title is what the OS shows in the taskbar and alt-tab; the window
      // itself is frameless, so nothing else surfaces it.
      const label = typeof data.basePrompt === "string" ? data.basePrompt.trim() : "";
      stackWindow.setTitle(
        label ? `Stack: ${label.slice(0, 80)}` : "Stack",
      );

      // index.html's own <title> fires page-title-updated once the page loads,
      // and Electron applies it over the title set above — the same trap the
      // main window works around. The stack's label is the useful thing to show
      // here, so refuse the document's title outright rather than re-applying
      // ours after it.
      stackWindow.on("page-title-updated", (e) => {
        e.preventDefault();
      });

      const windowId = stackWindow.id;
      const groupKey = typeof data.groupKey === "string" ? data.groupKey : "";
      stackWindows.set(windowId, stackWindow);
      stackWindowGroupKeys.set(windowId, groupKey);
      lastStackData.set(windowId, data);

      // Tell the renderer that owns the library which stack this window holds.
      // It re-resolves that group as images come and go; without this it has
      // no idea there is a window to refresh.
      if (opener && !opener.isDestroyed()) {
        opener.send("stack-window-opened", { windowId, groupKey });
      }

      // Keep a remembered position on screen if displays changed since.
      if (baseX !== undefined && baseY !== undefined) {
        const isVisible = screen.getAllDisplays().some((display) => {
          const b = display.bounds;
          return (
            baseX >= b.x &&
            baseX < b.x + b.width &&
            baseY >= b.y &&
            baseY < b.y + b.height
          );
        });
        // A maximised window ignores its position, so there is nothing to
        // salvage from a remembered coordinate in that case.
        if (!isVisible && !shouldMaximize) stackWindow.center();
      }

      const queryString = `?stackWindow=true`;
      if (isDev && !process.argv.includes("--dist")) {
        stackWindow.loadURL(`http://localhost:5173${queryString}`);
      } else {
        stackWindow.loadFile(
          path.join(__dirname, "..", "dist", "index.html"),
          { search: queryString.substring(1) }
        );
      }

      stackWindow.once("ready-to-show", () => {
        // Maximise before showing, so the window never flashes at its normal
        // size first. Doing it here rather than at construction is the
        // reliable order on every platform.
        if (shouldMaximize) {
          stackWindow.maximize();
        }
        stackWindow.show();
      });

      stackWindow.on("close", () => {
        if (!stackWindow || stackWindow.isDestroyed()) return;

        // Read every native property BEFORE anything else: `close` does not
        // wait for this handler, and querying a destroyed window throws. The
        // write is synchronous for the same reason — an async one could be
        // cut short when closing this window also quits the app.
        const isMaximized = stackWindow.isMaximized();
        const bounds = isMaximized
          ? stackWindow.getNormalBounds()
          : stackWindow.getBounds();

        try {
          const currentSettings = readSettingsSync();
          currentSettings.stackWindowState = {
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
            isMaximized,
          };
          saveSettingsSync(currentSettings);
        } catch (error) {
          console.error("Error saving stack window state:", error);
        }
      });

      stackWindow.on("closed", () => {
        stackWindows.delete(windowId);
        stackWindowGroupKeys.delete(windowId);
        lastStackData.delete(windowId);

        if (opener && !opener.isDestroyed()) {
          opener.send("stack-window-closed", { windowId });
        }
      });

      const themeHandler = () => {
        if (!stackWindow.isDestroyed()) {
          const dark = nativeTheme.shouldUseDarkColors;
          stackWindow.setBackgroundColor(dark ? '#0a0a0a' : '#ffffff');
          stackWindow.webContents.send("theme-updated", {
            shouldUseDarkColors: dark,
          });
        }
      };
      nativeTheme.on("updated", themeHandler);
      stackWindow.on("closed", () => {
        nativeTheme.removeListener("updated", themeHandler);
      });

      setupFullscreenHandlers(stackWindow);

      return { success: true, windowId };
    } catch (error) {
      console.error("Error creating stack window:", error);
      return { success: false, error: error.message };
    }
  });

  // The stack window signals it is ready to receive its payload. The latest
  // copy is kept (not consumed): live refreshes replace it, so a window that
  // reloads is handed the current stack rather than getting stuck loading.
  ipcMain.on("stack-window-ready", (event) => {
    const senderWebContentsId = event.sender.id;
    const entry = [...stackWindows.entries()].find(
      ([, w]) => !w.isDestroyed() && w.webContents.id === senderWebContentsId
    );
    if (!entry) return;

    const [windowId, stackWindow] = entry;
    const latest = lastStackData.get(windowId);
    if (latest && !stackWindow.isDestroyed()) {
      stackWindow.webContents.send("stack-window-update", latest);
    }
  });

  // A live refresh from the renderer that owns the library. Membership is
  // resolved there; this only routes the snapshot to the window that was
  // opened for that group and keeps the latest copy for the ready handshake.
  ipcMain.on("update-stack-window", (event, data) => {
    const windowId = Number(data?.windowId);
    const payload = data?.payload;
    if (!Number.isFinite(windowId)) return;
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.imageList)) {
      return;
    }

    const stackWindow = stackWindows.get(windowId);
    if (!stackWindow || stackWindow.isDestroyed()) return;

    // A window only ever shows the stack it was opened for.
    const groupKey = stackWindowGroupKeys.get(windowId);
    if (groupKey && payload.groupKey !== groupKey) return;

    lastStackData.set(windowId, payload);

    // The drag bar reads the payload, but the OS taskbar/alt-tab title does
    // not — keep both showing the same prompt.
    const label = typeof payload.basePrompt === "string" ? payload.basePrompt.trim() : "";
    stackWindow.setTitle(label ? `Stack: ${label.slice(0, 80)}` : "Stack");

    stackWindow.webContents.send("stack-window-update", payload);
  });

  // Every open stack window and the group it is showing. The renderer calls
  // this after a reload, when it has missed the open events.
  ipcMain.handle("get-open-stack-windows", () => {
    return [...stackWindows.entries()]
      .filter(([, w]) => !w.isDestroyed())
      .map(([windowId]) => ({
        windowId,
        groupKey: stackWindowGroupKeys.get(windowId) || "",
      }));
  });

  // Stack window is requesting to close itself (its Back / close button)
  ipcMain.on("stack-window-close", (event) => {
    const senderWebContentsId = event.sender.id;
    const entry = [...stackWindows.entries()].find(
      ([, w]) => !w.isDestroyed() && w.webContents.id === senderWebContentsId
    );
    if (entry) entry[1].close();
  });

  // An edit made in the stack window (favourite star). The child holds only a
  // snapshot of the images, so the write has to happen in the main window's
  // store — that is also what keeps the library grid in sync with it.
  ipcMain.on("stack-window-action", (event, action) => {
    const senderWebContentsId = event.sender.id;
    const windowId = [...stackWindows.entries()].find(
      ([, w]) => !w.isDestroyed() && w.webContents.id === senderWebContentsId
    )?.[0];

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("stack-window-action", { ...action, windowId });
    }
  });

  // --- Collection Window IPC (an Album or Lens in its own window) ---
  // Modelled on the stack window: several may be open at once, the latest
  // payload is parked for the ready handshake, and live refreshes are limited
  // to the collection the window was opened for.
  ipcMain.handle("open-collection-window", async (event, data) => {
    const opener = event.sender;
    try {
      if (
        !data ||
        typeof data !== "object" ||
        (data.kind !== "album" && data.kind !== "lens") ||
        typeof data.collectionId !== "string" ||
        !data.collectionId ||
        !Array.isArray(data.imageList)
      ) {
        return { success: false, error: "Invalid collection payload" };
      }

      const isDark = nativeTheme.shouldUseDarkColors;
      const settings = await readSettings();
      const windowState = settings.collectionWindowState || {};

      const { screen } = electron;
      const primaryDisplay = screen.getPrimaryDisplay();
      const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize;

      const defaultWidth = Math.round(screenWidth * 0.8);
      const defaultHeight = Math.round(screenHeight * 0.8);

      const cascadeOffset = collectionWindows.size * 30;
      const baseX = windowState.x !== undefined ? windowState.x + cascadeOffset : undefined;
      const baseY = windowState.y !== undefined ? windowState.y + cascadeOffset : undefined;
      const shouldMaximize =
        Boolean(windowState.isMaximized) && collectionWindows.size === 0;

      const collectionWindow = new BrowserWindow({
        x: baseX,
        y: baseY,
        width: windowState.width || defaultWidth,
        height: windowState.height || defaultHeight,
        minWidth: 560,
        minHeight: 400,
        backgroundColor: isDark ? '#0a0a0a' : '#ffffff',
        icon: getIconPath(),
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          enableRemoteModule: false,
          webSecurity: true,
          preload: path.join(__dirname, "preload.js"),
        },
        titleBarStyle: "hidden",
        titleBarOverlay: {
          color: isDark ? '#1a1a1a' : '#f3f4f6',
          symbolColor: isDark ? '#ffffff' : '#000000',
          height: 32,
        },
        show: false,
        autoHideMenuBar: true,
        parent: null,
      });

      const kindLabel = data.kind === "album" ? "Album" : "Lens";
      const rawName = typeof data.name === "string" ? data.name.trim() : "";
      collectionWindow.setTitle(
        rawName ? `${kindLabel}: ${rawName.slice(0, 80)}` : kindLabel,
      );
      collectionWindow.on("page-title-updated", (e) => {
        e.preventDefault();
      });

      const windowId = collectionWindow.id;
      collectionWindows.set(windowId, collectionWindow);
      collectionWindowIdentities.set(windowId, {
        kind: data.kind,
        collectionId: data.collectionId,
      });
      lastCollectionData.set(windowId, data);

      if (opener && !opener.isDestroyed()) {
        opener.send("collection-window-opened", {
          windowId,
          kind: data.kind,
          collectionId: data.collectionId,
        });
      }

      if (baseX !== undefined && baseY !== undefined) {
        const isVisible = screen.getAllDisplays().some((display) => {
          const b = display.bounds;
          return (
            baseX >= b.x &&
            baseX < b.x + b.width &&
            baseY >= b.y &&
            baseY < b.y + b.height
          );
        });
        if (!isVisible && !shouldMaximize) collectionWindow.center();
      }

      const queryString = `?collectionWindow=true`;
      if (isDev && !process.argv.includes("--dist")) {
        collectionWindow.loadURL(`http://localhost:5173${queryString}`);
      } else {
        collectionWindow.loadFile(
          path.join(__dirname, "..", "dist", "index.html"),
          { search: queryString.substring(1) }
        );
      }

      collectionWindow.once("ready-to-show", () => {
        if (shouldMaximize) {
          collectionWindow.maximize();
        }
        collectionWindow.show();
      });

      collectionWindow.on("close", () => {
        if (!collectionWindow || collectionWindow.isDestroyed()) return;
        const isMaximized = collectionWindow.isMaximized();
        const bounds = isMaximized
          ? collectionWindow.getNormalBounds()
          : collectionWindow.getBounds();
        try {
          const currentSettings = readSettingsSync();
          currentSettings.collectionWindowState = {
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
            isMaximized,
          };
          saveSettingsSync(currentSettings);
        } catch (error) {
          console.error("Error saving collection window state:", error);
        }
      });

      collectionWindow.on("closed", () => {
        collectionWindows.delete(windowId);
        collectionWindowIdentities.delete(windowId);
        lastCollectionData.delete(windowId);
        if (opener && !opener.isDestroyed()) {
          opener.send("collection-window-closed", { windowId });
        }
      });

      setupFullscreenHandlers(collectionWindow);

      return { success: true, windowId };
    } catch (error) {
      console.error("Error creating collection window:", error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.on("collection-window-ready", (event) => {
    const senderWebContentsId = event.sender.id;
    const entry = [...collectionWindows.entries()].find(
      ([, w]) => !w.isDestroyed() && w.webContents.id === senderWebContentsId
    );
    if (!entry) return;
    const [windowId, collectionWindow] = entry;
    const latest = lastCollectionData.get(windowId);
    if (latest && !collectionWindow.isDestroyed()) {
      collectionWindow.webContents.send("collection-window-update", latest);
    }
  });

  ipcMain.on("update-collection-window", (event, data) => {
    const windowId = Number(data?.windowId);
    const payload = data?.payload;
    if (!Number.isFinite(windowId)) return;
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.imageList)) {
      return;
    }

    const collectionWindow = collectionWindows.get(windowId);
    if (!collectionWindow || collectionWindow.isDestroyed()) return;

    const identity = collectionWindowIdentities.get(windowId);
    if (
      !identity ||
      payload.kind !== identity.kind ||
      payload.collectionId !== identity.collectionId
    ) {
      return;
    }

    lastCollectionData.set(windowId, payload);
    const kindLabel = payload.kind === "album" ? "Album" : "Lens";
    const rawName = typeof payload.name === "string" ? payload.name.trim() : "";
    collectionWindow.setTitle(
      rawName ? `${kindLabel}: ${rawName.slice(0, 80)}` : kindLabel,
    );
    collectionWindow.webContents.send("collection-window-update", payload);
  });

  ipcMain.handle("get-open-collection-windows", () => {
    return [...collectionWindows.entries()]
      .filter(([, w]) => !w.isDestroyed())
      .map(([windowId]) => ({
        windowId,
        ...(collectionWindowIdentities.get(windowId) || {}),
      }));
  });

  ipcMain.on("collection-window-close", (event) => {
    const senderWebContentsId = event.sender.id;
    const entry = [...collectionWindows.entries()].find(
      ([, w]) => !w.isDestroyed() && w.webContents.id === senderWebContentsId
    );
    if (entry) entry[1].close();
  });

  ipcMain.on("collection-window-action", (event, action) => {
    const senderWebContentsId = event.sender.id;
    const windowId = [...collectionWindows.entries()].find(
      ([, w]) => !w.isDestroyed() && w.webContents.id === senderWebContentsId
    )?.[0];

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("collection-window-action", {
        ...action,
        windowId,
      });
    }
  });

  // A popped-out Album window's "Add photos" picker needs the loaded library
  // list (it only holds the album's own snapshot). Ask the main window, which
  // owns the library store, and await its slim snapshot reply.
  ipcMain.handle("collection-window-library-snapshot", async (event) => {
    const senderIsCollectionWindow = [...collectionWindows.values()].some(
      (w) => !w.isDestroyed() && w.webContents.id === event.sender.id
    );
    if (!senderIsCollectionWindow) return null;
    if (!mainWindow || mainWindow.isDestroyed()) return null;

    const requestId = `library-snapshot-${Date.now()}-${++librarySnapshotRequestCounter}`;
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingLibrarySnapshotRequests.delete(requestId);
        resolve(null);
      }, 15000);
      pendingLibrarySnapshotRequests.set(requestId, { resolve, timer });
      try {
        mainWindow.webContents.send("library-snapshot-request", requestId);
      } catch (error) {
        clearTimeout(timer);
        pendingLibrarySnapshotRequests.delete(requestId);
        console.error("Error sending library snapshot request:", error);
        resolve(null);
      }
    });
  });

  ipcMain.on("library-snapshot-response", (event, data) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (event.sender.id !== mainWindow.webContents.id) return;
    const requestId = typeof data?.requestId === "string" ? data.requestId : "";
    const pending = pendingLibrarySnapshotRequests.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingLibrarySnapshotRequests.delete(requestId);
    const payload = data?.payload;
    if (
      !payload ||
      typeof payload !== "object" ||
      !Array.isArray(payload.imageList) ||
      !payload.directoryPaths ||
      typeof payload.directoryPaths !== "object"
    ) {
      pending.resolve(null);
      return;
    }
    pending.resolve({
      imageList: payload.imageList,
      directoryPaths: payload.directoryPaths,
    });
  });

  // A popped-out Lens window delegates Recompute / Restore to the main window
  // (it needs the owner's semantic coordinator and full library). Same
  // request/response bridge as the snapshot request above.
  ipcMain.handle("collection-window-lens-action", async (event, action) => {
    const senderIsCollectionWindow = [...collectionWindows.values()].some(
      (w) => !w.isDestroyed() && w.webContents.id === event.sender.id
    );
    if (!senderIsCollectionWindow) {
      return { success: false, error: "Only collection windows may request Lens actions." };
    }
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { success: false, error: "The main window is not available." };
    }
    if (
      !action ||
      typeof action !== "object" ||
      (action.type !== "recompute" && action.type !== "restore") ||
      typeof action.lensId !== "string" ||
      !action.lensId ||
      (action.type === "restore" && !Array.isArray(action.imageIds))
    ) {
      return { success: false, error: "Invalid Lens action." };
    }
    const requestId = `lens-action-${Date.now()}-${++lensActionRequestCounter}`;
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingLensActionRequests.delete(requestId);
        resolve({ success: false, error: "Timed out waiting for the main window." });
      }, 600000);
      pendingLensActionRequests.set(requestId, { resolve, timer });
      try {
        mainWindow.webContents.send("lens-action-request", requestId, action);
      } catch (error) {
        clearTimeout(timer);
        pendingLensActionRequests.delete(requestId);
        console.error("Error sending Lens action request:", error);
        resolve({ success: false, error: error.message });
      }
    });
  });

  ipcMain.on("lens-action-response", (event, data) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (event.sender.id !== mainWindow.webContents.id) return;
    const requestId = typeof data?.requestId === "string" ? data.requestId : "";
    const pending = pendingLensActionRequests.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingLensActionRequests.delete(requestId);
    const result = data?.result;
    if (!result || typeof result !== "object" || typeof result.success !== "boolean") {
      pending.resolve({ success: false, error: "Invalid Lens action response." });
      return;
    }
    pending.resolve({
      success: result.success,
      ...(typeof result.error === "string" ? { error: result.error } : {}),
    });
  });

  // --- Compare Window IPC ---
  // A pair of same-shaped images overlaid with a hover-driven split. The child
  // renderer has an empty image store, so the pair arrives as resolved media
  // URLs (and the indexer's `"WxH"` string, used to size the shared box before
  // either image loads). Modelled on the stack window, minus the live refresh:
  // the pair is fixed for the life of the window.
  ipcMain.handle("open-compare-window", async (_event, data) => {
    try {
      const isSide = (side) =>
        side &&
        typeof side === "object" &&
        typeof side.src === "string" &&
        side.src.length > 0 &&
        typeof side.name === "string";
      if (!data || typeof data !== "object" || !isSide(data.left) || !isSide(data.right)) {
        return { success: false, error: "Invalid compare payload" };
      }

      const isDark = nativeTheme.shouldUseDarkColors;
      const settings = await readSettings();
      const windowState = settings.compareWindowState || {};

      const { screen } = electron;
      // Remembered bounds are in DIP on one display; size against the display
      // those coordinates belong to, not always the primary one.
      const primaryDisplay = screen.getPrimaryDisplay();
      const targetDisplay =
        windowState.x !== undefined && windowState.y !== undefined
          ? screen.getDisplayNearestPoint({
              x: windowState.x,
              y: windowState.y,
            })
          : primaryDisplay;
      const { width: screenWidth, height: screenHeight } = targetDisplay.workAreaSize;

      const defaultWidth = Math.round(screenWidth * 0.7);
      const defaultHeight = Math.round(screenHeight * 0.7);

      // The window is kept compact: it is sized to the picture at the current
      // zoom (1x on open), not to the screen. The initial size uses the exact
      // same rule the renderer sends after mount, so there is no resize flash.
      const parseCompareDimensions = (side) => {
        const match = /^\s*(\d+)\s*[x×]\s*(\d+)\s*$/i.exec(
          typeof side?.dimensions === "string" ? side.dimensions : "",
        );
        if (!match) return null;
        const width = Number(match[1]);
        const height = Number(match[2]);
        return width > 0 && height > 0 ? { width, height } : null;
      };
      const imageDimensions =
        parseCompareDimensions(data.left) || parseCompareDimensions(data.right);
      // The last layout the user picked is persisted in the same settings file
      // the renderer writes. It decides the initial frame and the maximise fill.
      const compareMode =
        settings.compareViewMode === "side-by-side"
          ? "side-by-side"
          : "overlay";
      const compactSize = imageDimensions
        ? computeCompareContentSize(
            imageDimensions.width,
            imageDimensions.height,
            screenWidth,
            screenHeight,
            1,
            compareMode,
          )
        : null;

      // A remembered size is only the fallback for a payload without
      // dimensions; when the picture's shape is known, the compact fit wins.
      let contentWidth = compactSize?.width ?? windowState.width ?? defaultWidth;
      let contentHeight = compactSize?.height ?? windowState.height ?? defaultHeight;
      contentWidth = Math.round(
        Math.min(Math.max(contentWidth, COMPARE_MIN_CONTENT_WIDTH), screenWidth),
      );
      contentHeight = Math.round(
        Math.min(Math.max(contentHeight, COMPARE_MIN_CONTENT_HEIGHT), screenHeight),
      );

      // Cascade so a second comparison does not land exactly on the first.
      const cascadeOffset = compareWindows.size * 30;
      const baseX = windowState.x !== undefined ? windowState.x + cascadeOffset : undefined;
      const baseY = windowState.y !== undefined ? windowState.y + cascadeOffset : undefined;

      const compareWindow = new BrowserWindow({
        x: baseX,
        y: baseY,
        width: contentWidth,
        height: contentHeight,
        minWidth: COMPARE_MIN_CONTENT_WIDTH,
        minHeight: COMPARE_MIN_CONTENT_HEIGHT,
        // Width/height (and the remembered state) describe the CONTENT area.
        // With outer bounds, Windows adds its invisible resize border again on
        // every recreate, so a remembered 880px window grew by a few pixels on
        // each reopen. Content size is stable and is also what the user sees.
        useContentSize: true,
        backgroundColor: isDark ? '#0a0a0a' : '#ffffff',
        icon: getIconPath(),
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          enableRemoteModule: false,
          webSecurity: true,
          preload: path.join(__dirname, "preload.js"),
        },
        titleBarStyle: "hidden",
        titleBarOverlay: {
          color: isDark ? '#1a1a1a' : '#f3f4f6',
          symbolColor: isDark ? '#ffffff' : '#000000',
          height: 32,
        },
        show: false,
        autoHideMenuBar: true,
        parent: null, // Independent window, not modal
      });

      // The constructor's content size is a pixel or two larger than requested
      // on Windows at fractional display scaling, so applying the computed
      // size through the explicit setter is what makes the compact fit exact
      // and keeps reopen after reopen from creeping larger.
      compareWindow.setContentSize(contentWidth, contentHeight);

      // The frameless window's only OS-visible identity is the taskbar /
      // alt-tab title. Name the pair right away; the document's own title
      // would replace it once the page loads, so refuse that update.
      const leftName = data.left.name.trim();
      const rightName = data.right.name.trim();
      compareWindow.setTitle(
        leftName || rightName
          ? `Compare: ${leftName || "Image"} vs ${rightName || "Image"}`
          : "Compare",
      );
      compareWindow.on("page-title-updated", (e) => {
        e.preventDefault();
      });

      const windowId = compareWindow.id;
      compareWindows.set(windowId, compareWindow);
      lastCompareData.set(windowId, data);

      // Compact mode always wins over a previous session's maximised state:
      // the window opens as the picture, not as a full screen with a small
      // picture in one corner. A first-time window is centred; later ones
      // come back where the user left them, and are centred instead if that
      // position is no longer on any display.
      if (baseX === undefined || baseY === undefined) {
        compareWindow.center();
      } else {
        const isVisible = screen.getAllDisplays().some((display) => {
          const b = display.bounds;
          return (
            baseX >= b.x &&
            baseX < b.x + b.width &&
            baseY >= b.y &&
            baseY < b.y + b.height
          );
        });
        if (!isVisible) compareWindow.center();
      }

      const queryString = `?compareWindow=true`;
      if (isDev && !process.argv.includes("--dist")) {
        compareWindow.loadURL(`http://localhost:5173${queryString}`);
      } else {
        compareWindow.loadFile(
          path.join(__dirname, "..", "dist", "index.html"),
          { search: queryString.substring(1) }
        );
      }

      compareWindow.once("ready-to-show", () => {
        compareWindow.show();
      });

      // Compact "maximise": the OS maximise gesture becomes the picture's
      // largest fit on this display — the window keeps the picture's aspect
      // ratio and the renderer scales the picture to fill the frame — instead
      // of an OS-shaped full screen with a small picture in the middle.
      //
      // The restore and the fill must be ordered: `unmaximize()` is applied by
      // the window manager asynchronously, and it restores the old normal
      // bounds. Resizing before that restore lands makes the restore win (the
      // window snapped straight back). Apply the fill from the `unmaximize`
      // event, with a timer backstop for a missed event.
      const applyCompactFill = () => {
        if (compareWindow.isDestroyed() || !imageDimensions) return;

        const display = electron.screen.getDisplayMatching(
          compareWindow.getBounds(),
        );
        const mode =
          readSettingsSync().compareViewMode === "side-by-side"
            ? "side-by-side"
            : "overlay";
        const fill = computeCompareFillContentSize(
          imageDimensions.width,
          imageDimensions.height,
          display.workAreaSize.width,
          display.workAreaSize.height,
          mode,
        );
        if (fill) {
          applyCompareContentSize(compareWindow, fill.width, fill.height, {
            centerOnDisplay: true,
          });
        }
      };

      compareWindow.on("maximize", () => {
        if (compareWindow.isDestroyed()) return;
        compareWindow.unmaximize();

        // The restore is applied by the window manager asynchronously and can
        // land after any single resize we issue, snapping the frame back to its
        // old bounds. Apply the fill a beat later and retry briefly; each call
        // is a no-op once the requested size is already in place.
        let attempts = 0;
        const applyWhenSettled = () => {
          if (compareWindow.isDestroyed()) return;
          attempts += 1;
          applyCompactFill();
          if (attempts < 3) setTimeout(applyWhenSettled, 80);
        };
        setTimeout(applyWhenSettled, 80);
      });

      // A user can still maximise by hand; remember the last NORMAL content
      // size so closing while maximised still saves a usable fallback. The
      // position and size are only used for payloads without dimensions and
      // for the next window's location — the compact fit always wins when the
      // picture's shape is known.
      let lastNormalContentBounds = compareWindow.getContentBounds();
      const rememberNormalContent = () => {
        if (compareWindow.isDestroyed()) return;
        if (compareWindow.isMaximized() || compareWindow.isMinimized()) return;
        lastNormalContentBounds = compareWindow.getContentBounds();
      };
      compareWindow.on("resize", rememberNormalContent);
      compareWindow.on("move", rememberNormalContent);

      compareWindow.on("close", () => {
        if (!compareWindow || compareWindow.isDestroyed()) return;

        // Read native properties before anything else: `close` does not wait
        // for this handler, and querying a destroyed window throws. The write
        // is synchronous for the same reason as the stack window's.
        //
        // The window is recreated with `useContentSize`, so the remembered
        // width/height are CONTENT size. A maximised window saves its last
        // normal content bounds instead of the maximised ones.
        const content = compareWindow.isMaximized()
          ? lastNormalContentBounds
          : compareWindow.getContentBounds();

        try {
          const currentSettings = readSettingsSync();
          currentSettings.compareWindowState = {
            x: content.x,
            y: content.y,
            width: Math.max(1, content.width),
            height: Math.max(1, content.height),
          };
          saveSettingsSync(currentSettings);
        } catch (error) {
          console.error("Error saving compare window state:", error);
        }
      });

      compareWindow.on("closed", () => {
        compareWindows.delete(windowId);
        lastCompareData.delete(windowId);
      });

      const themeHandler = () => {
        if (!compareWindow.isDestroyed()) {
          const dark = nativeTheme.shouldUseDarkColors;
          compareWindow.setBackgroundColor(dark ? "#0a0a0a" : "#ffffff");
          compareWindow.webContents.send("theme-updated", {
            shouldUseDarkColors: dark,
          });
        }
      };
      nativeTheme.on("updated", themeHandler);
      compareWindow.on("closed", () => {
        nativeTheme.removeListener("updated", themeHandler);
      });

      setupFullscreenHandlers(compareWindow);

      return { success: true, windowId };
    } catch (error) {
      console.error("Error creating compare window:", error);
      return { success: false, error: error.message };
    }
  });

  // The compare window signals it is ready to receive its pair. The payload is
  // kept rather than consumed so a window that reloads is handed the pair
  // again instead of showing an empty surface.
  ipcMain.on("compare-window-ready", (event) => {
    const senderWebContentsId = event.sender.id;
    const entry = [...compareWindows.entries()].find(
      ([, w]) => !w.isDestroyed() && w.webContents.id === senderWebContentsId
    );
    if (!entry) return;

    const [windowId, compareWindow] = entry;
    const latest = lastCompareData.get(windowId);
    if (latest && !compareWindow.isDestroyed()) {
      compareWindow.webContents.send("compare-window-update", latest);
    }
  });

  // The compare window is requesting to close itself (Escape). The OS title
  // bar's own close control closes the BrowserWindow directly.
  ipcMain.on("compare-window-close", (event) => {
    const senderWebContentsId = event.sender.id;
    const entry = [...compareWindows.entries()].find(
      ([, w]) => !w.isDestroyed() && w.webContents.id === senderWebContentsId
    );
    if (entry) entry[1].close();
  });

  // The compare window asks for the frame its current zoom needs. The
  // renderer owns the picture geometry and chrome constants; this only
  // applies the size (recentring, clamping to the display, one commit).
  ipcMain.on("set-compare-window-content-size", (event, size) => {
    const senderWebContentsId = event.sender.id;
    const entry = [...compareWindows.entries()].find(
      ([, w]) => !w.isDestroyed() && w.webContents.id === senderWebContentsId
    );
    if (!entry) return;
    applyCompareContentSize(entry[1], size?.width, size?.height);
  });

  // --- Gumroad License Verification IPC ---

  ipcMain.handle(
    "verify-gumroad-license",
    async (_event, productPermalink, licenseKey, productId) => {
      try {
        const body = new URLSearchParams({
          product_permalink: productPermalink,
          license_key: licenseKey,
        });
        // Gumroad requires product_id for verification of this product.
        if (productId) body.set("product_id", productId);

        const response = await fetch(
          "https://api.gumroad.com/v2/licenses/verify",
          {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: body.toString(),
          },
        );

        // Gumroad returns useful JSON bodies even on error statuses
        // (e.g. 404 "That license does not exist for the provided product.",
        // 500 when the product permalink is unknown). Parse it so the user
        // sees the real reason instead of a bare status code.
        let payload;
        try {
          payload = await response.json();
        } catch {
          payload = {};
        }

        if (!response.ok) {
          console.error(
            `[Gumroad] API returned ${response.status}:`,
            JSON.stringify(payload),
          );
          return {
            success: false,
            message:
              typeof payload.message === "string" && payload.message
                ? payload.message
                : `API error: ${response.status}`,
          };
        }

        return payload;
      } catch (err) {
        console.error("[Gumroad] Verification error:", err);
        return {
          success: false,
          message: err.message || "Network error during verification",
        };
      }
    },
  );

  // --- Settings IPC ---
  ipcMain.handle("get-settings", async () => {
    const settings = await readSettings();
    return settings;
  });

  ipcMain.handle("save-settings", async (event, newSettings) => {
    const currentSettings = await readSettings();
    const mergedSettings = { ...currentSettings, ...newSettings };
    await saveSettings(mergedSettings);

    // A theme preference change goes through nativeTheme (which repaints the
    // native chrome and broadcasts theme-updated to every window); the
    // settings-changed notice below still runs for the other preferences.
    applyThemePreference(mergedSettings?.themePreference);

    // Every renderer — the main window, the popped-out stack window and the
    // image viewer — keeps its own in-memory settings store, so a preference
    // changed in one of them (the stack's Group by selection is the one users
    // notice) would otherwise be invisible to the others until they reload.
    // The event carries no payload on purpose: each window re-reads the file,
    // so there is one shape of the settings and it is the file's. The sender
    // is skipped because its own `set` already updated its state.
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents === event.sender) continue;
      win.webContents.send("settings-changed");
    }
  });

  // Renderer → main: visibility of the native Help → "Try Premium" item (see
  // setTryPremiumMenuVisible above). Rebuilds the menu only when the value
  // actually flips, so a no-op push costs nothing.
  ipcMain.on("set-try-premium-menu-visible", (event, visible) => {
    setTryPremiumMenuVisible(visible);
  });

  ipcMain.handle("get-default-cache-path", () => {
    try {
      // Define a specific subfolder for the cache
      const cachePath = path.join(app.getPath("userData"), "SilkStackCache");
      return { success: true, path: cachePath };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // --- Checkpoint → base model lookup (see electron/checkpointLookup.mjs) ---
  //
  // The network call lives here rather than in the renderer for the same
  // reason the Gumroad proxy does: the packaged app loads from file://, whose
  // null origin Civitai rejects, so a renderer-side fetch would fail in the
  // shipped build while working in dev. It also keeps the offline table in one
  // process, so concurrent resolves cannot clobber each other's writes.
  //
  /**
   * Tells every window *except* the caller that the checkpoint table changed.
   *
   * Each window is its own renderer process holding its own copy of the table
   * (src/services/baseModelTable.ts), and the image viewer — where the modal
   * actually lives in Electron — is one of them. The caller is skipped because
   * its own invoke already returned the new table.
   *
   * The event carries no payload on purpose: its readers re-read the table from
   * disk, which keeps *all* of the table's shape in one place — not only the
   * entries but every rule the write applied, such as manual rows surviving a
   * clear.
   */
  const broadcastBaseModelTableChanged = (sender) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents === sender) continue;
      win.webContents.send("base-model-table-changed");
    }
  };

  // `refs` and the returned `results` are positionally aligned — the renderer
  // zips them back onto its own list and never has to agree on a key format.
  ipcMain.handle("resolve-base-models", async (event, payload) => {
    try {
      const args = payload || {};
      const refs = Array.isArray(args.refs) ? args.refs : [];
      const tablePath = tablePathFor(await getCacheRootPath());

      const { results, stats } = await resolveCheckpoints({
        tablePath,
        refs,
        // The renderer sends this from the user's setting; main does not
        // second-guess it, so "offline" means no request is even attempted.
        allowNetwork: args.allowNetwork !== false,
        appVersion: app.getVersion(),
      });

      // `fetched` is exactly "the engine wrote the file": it writes only when
      // at least one checkpoint needed looking up, so a run answered entirely
      // from the table has nothing to tell anyone.
      if (stats?.fetched > 0) broadcastBaseModelTableChanged(event.sender);

      return { success: true, results, stats };
    } catch (error) {
      return { success: false, error: error.message, results: [], stats: null };
    }
  });

  // Read-only, never touches the network: answers "what does the table already
  // know?" for the checkpoints currently on screen.
  ipcMain.handle("get-base-model-table", async () => {
    try {
      const tablePath = tablePathFor(await getCacheRootPath());
      const table = await readTable(tablePath);
      return { success: true, entries: table.entries };
    } catch (error) {
      return { success: false, error: error.message, entries: {} };
    }
  });

  ipcMain.handle("clear-base-model-table", async (event) => {
    try {
      const tablePath = tablePathFor(await getCacheRootPath());
      await clearTable(tablePath);
      // A window open on the same library is showing values that no longer
      // exist in the table.
      broadcastBaseModelTableChanged(event.sender);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // User-authored checkpoint → base model mappings, for the checkpoints Civitai
  // and HuggingFace do not know or that the user has since deleted from disk.
  // Unlike `resolve-base-models` this never touches the network, and it returns
  // the whole table back so the renderer never has to reconstruct it — a second
  // read would be a round trip that could disagree with what was just written.
  ipcMain.handle("set-base-model-mappings", async (event, payload) => {
    try {
      const args = payload || {};
      const mappings = Array.isArray(args.mappings) ? args.mappings : [];
      const tablePath = tablePathFor(await getCacheRootPath());
      const table = await setManualMappings(tablePath, mappings);
      broadcastBaseModelTableChanged(event.sender);
      return { success: true, entries: table.entries };
    } catch (error) {
      return { success: false, error: error.message, entries: {} };
    }
  });

  ipcMain.handle("get-user-data-path", () => {
    return app.getPath("userData");
  });

  ipcMain.handle("get-theme", () => {
    return {
      shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
    };
  });

  // The renderer's Intl default follows Chromium's app locale (`en-US` here),
  // not the user's regional format — a `dd-MM-yyyy` machine would render
  // `12/5/2026`. Main reads the OS setting; see src/utils/systemDateFormat.ts.
  ipcMain.handle("get-system-date-format", () => getSystemDateFormat(app));

  ipcMain.handle("get-app-version", () => {
    return app.getVersion();
  });
  // --- End Settings IPC ---

  // --- Cache IPC Handlers ---
  const getCacheFilePath = async (cacheId) => {
    const safeCacheId = cacheId.replace(/[^a-zA-Z0-9-_]/g, "_");
    const rootPath = await getCacheRootPath();
    return path.join(rootPath, `${safeCacheId}.json`);
  };

  ipcMain.handle("get-cached-data", async (event, cacheId) => {
    const filePath = await getCacheFilePath(cacheId);
    try {
      const data = await fs.readFile(filePath, "utf-8");
      const parsed = JSON.parse(data);

      // Check parser version - if mismatch, invalidate cache
      if (parsed.parserVersion !== PARSER_VERSION) {
        console.log(
          `⚠️ Cache version mismatch for ${cacheId}: stored=${parsed.parserVersion}, current=${PARSER_VERSION}. Invalidating cache to force re-parse.`,
        );
        return { success: true, data: null }; // Return null to force re-parse with new parser
      }

      return { success: true, data: parsed };
    } catch (error) {
      if (error.code === "ENOENT") {
        return { success: true, data: null }; // File not found is not an error
      }
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("get-cache-summary", async (event, cacheId) => {
    const filePath = await getCacheFilePath(cacheId);
    try {
      const data = await fs.readFile(filePath, "utf-8");
      return { success: true, data: JSON.parse(data) };
    } catch (error) {
      if (error.code === "ENOENT") {
        return { success: true, data: null };
      }
      return { success: false, error: error.message };
    }
  });

  const CHUNK_SIZE = 5000; // Store 5000 images per chunk file

  // Cache ids with an incremental write in flight (prepare → chunks → finalize).
  // relocate-derived-files skips those caches so a relocation never interleaves
  // with a writer that is rebuilding them from scratch.
  const activeCacheWrites = new Set();

  // Deletes can arrive from several windows at once, and a prune is a
  // read-modify-write of shared chunk files. Interleaving two of them would
  // let the later write rebuild a chunk from its pre-delete snapshot and
  // resurrect the earlier deletion, so prunes run one at a time.
  let cachePruneChain = Promise.resolve();
  const runCachePruneExclusive = (work) => {
    const run = cachePruneChain.then(work, work);
    cachePruneChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  ipcMain.handle("cache-data", async (event, { cacheId, data }) => {
    const safeCacheId = cacheId.replace(/[^a-zA-Z0-9-_]/g, "_");
    const { metadata, ...cacheRecord } = data;
    const rootPath = await getCacheRootPath();
    const cacheDir = path.join(rootPath, "json_cache");
    await fs.mkdir(cacheDir, { recursive: true });

    // Write chunk files
    const chunkCount = Math.ceil(metadata.length / CHUNK_SIZE);
    for (let i = 0; i < chunkCount; i++) {
      const chunk = metadata.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      const chunkPath = path.join(cacheDir, `${safeCacheId}_${i}.json`);
      await fs.writeFile(chunkPath, JSON.stringify(chunk));
    }

    // Write main cache record (without metadata) with parser version
    const mainCachePath = await getCacheFilePath(cacheId);
    cacheRecord.chunkCount = chunkCount;
    cacheRecord.parserVersion = PARSER_VERSION; // Add parser version
    await fs.writeFile(mainCachePath, JSON.stringify(cacheRecord, null, 2));

    return { success: true };
  });

  ipcMain.handle("prepare-cache-write", async (event, { cacheId }) => {
    try {
      const safeCacheId = cacheId.replace(/[^a-zA-Z0-9-_]/g, "_");
      const rootPath = await getCacheRootPath();
      const cacheDir = path.join(rootPath, "json_cache");
      await fs.mkdir(cacheDir, { recursive: true });

      try {
        const files = await fs.readdir(cacheDir);
        await Promise.all(
          files
            .filter((file) => file.startsWith(`${safeCacheId}_`))
            .map((file) =>
              fs.unlink(path.join(cacheDir, file)).catch((err) => {
                if (err.code !== "ENOENT") throw err;
              }),
            ),
        );
      } catch (error) {
        if (error.code !== "ENOENT") {
          throw error;
        }
      }

      activeCacheWrites.add(cacheId); // cleared by finalize-cache-write
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle(
    "write-cache-chunk",
    async (event, { cacheId, chunkIndex, data }) => {
      try {
        const safeCacheId = cacheId.replace(/[^a-zA-Z0-9-_]/g, "_");
        const rootPath = await getCacheRootPath();
        const cacheDir = path.join(rootPath, "json_cache");
        await fs.mkdir(cacheDir, { recursive: true });
        const chunkPath = path.join(
          cacheDir,
          `${safeCacheId}_${chunkIndex}.json`,
        );
        await fs.writeFile(chunkPath, JSON.stringify(data));
        return { success: true };
      } catch (error) {
        return { success: false, error: error.message };
      }
    },
  );

  ipcMain.handle("finalize-cache-write", async (event, { cacheId, record }) => {
    try {
      const mainCachePath = await getCacheFilePath(cacheId);
      // Add parser version to cache record
      const recordWithVersion = { ...record, parserVersion: PARSER_VERSION };
      await fs.writeFile(
        mainCachePath,
        JSON.stringify(recordWithVersion, null, 2),
      );
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    } finally {
      activeCacheWrites.delete(cacheId);
    }
  });

  ipcMain.handle("get-cache-chunk", async (event, { cacheId, chunkIndex }) => {
    const safeCacheId = cacheId.replace(/[^a-zA-Z0-9-_]/g, "_");
    const rootPath = await getCacheRootPath();
    const cacheDir = path.join(rootPath, "json_cache");
    const chunkPath = path.join(cacheDir, `${safeCacheId}_${chunkIndex}.json`);
    try {
      const data = await fs.readFile(chunkPath, "utf-8");
      return { success: true, data: JSON.parse(data) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("clear-cache-data", async (event, cacheId) => {
    const safeCacheId = cacheId.replace(/[^a-zA-Z0-9-_]/g, "_");
    const rootPath = await getCacheRootPath();
    const cacheDir = path.join(rootPath, "json_cache");
    const mainCachePath = await getCacheFilePath(cacheId);
    activeCacheWrites.delete(cacheId);

    try {
      // Delete main cache file
      await fs.unlink(mainCachePath).catch((err) => {
        if (err.code !== "ENOENT") throw err;
      });

      // Delete chunk files
      const files = await fs.readdir(cacheDir);
      for (const file of files) {
        if (file.startsWith(`${safeCacheId}_`)) {
          await fs.unlink(path.join(cacheDir, file));
        }
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Remove specific images from the metadata cache when their files are
  // deleted. The cache is per DIRECTORY, so this rewrites only the chunks that
  // hold a removed id; the next scan would otherwise carry the ghost entries
  // until it rebuilt every chunk.
  //
  // The renderer sends both cache variants (`-recursive` / `-flat`) because a
  // folder can legitimately have either record and only main can see which
  // exists. Caches with an incremental write in flight are skipped: that writer
  // is rebuilding them without the deleted files anyway, and must not have its
  // chunks rewritten underneath it.
  ipcMain.handle("delete-cache-entries", async (event, args) => {
    try {
      const cacheIds = Array.isArray(args?.cacheIds) ? args.cacheIds : [];
      const imageIds = Array.isArray(args?.imageIds) ? args.imageIds : [];
      if (cacheIds.length === 0 || imageIds.length === 0) {
        return { success: false, error: "Invalid arguments" };
      }

      const rootPath = await getCacheRootPath();
      const cacheDir = path.join(rootPath, "json_cache");

      const cacheIo = {
        readMain: async (cacheId) => {
          try {
            const data = await fs.readFile(
              await getCacheFilePath(cacheId),
              "utf-8",
            );
            return JSON.parse(data);
          } catch {
            return null; // missing/unreadable — nothing to prune
          }
        },
        readChunk: async (cacheId, index) => {
          const safeCacheId = String(cacheId).replace(/[^a-zA-Z0-9-_]/g, "_");
          try {
            const data = await fs.readFile(
              path.join(cacheDir, `${safeCacheId}_${index}.json`),
              "utf-8",
            );
            return JSON.parse(data);
          } catch {
            return null;
          }
        },
        writeMain: async (cacheId, record) => {
          await fs.writeFile(
            await getCacheFilePath(cacheId),
            JSON.stringify(record, null, 2),
          );
        },
        writeChunk: async (cacheId, index, records) => {
          const safeCacheId = String(cacheId).replace(/[^a-zA-Z0-9-_]/g, "_");
          await fs.writeFile(
            path.join(cacheDir, `${safeCacheId}_${index}.json`),
            JSON.stringify(records),
          );
        },
      };

      let deletedCount = 0;
      for (const cacheId of cacheIds) {
        if (typeof cacheId !== "string" || cacheId.length === 0) continue;
        const outcome = await runCachePruneExclusive(async () => {
          if (activeCacheWrites.has(cacheId)) return { removed: 0 };
          return pruneCacheEntries(cacheIo, { cacheId, imageIds });
        });
        deletedCount += outcome.removed;
      }

      return { success: true, deletedCount };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // --- Thumbnail Cache IPC Handlers ---
  const getThumbnailCachePath = async (thumbnailId) => {
    const rootPath = await getCacheRootPath();
    const cacheDir = path.join(rootPath, "thumbnails");
    await fs.mkdir(cacheDir, { recursive: true });

    // Use MD5 hash for long IDs to avoid Windows MAX_PATH (260 char) limit
    // Windows path limit includes the full path, not just the filename
    // Reserve ~100 chars for the base path, leaving ~160 for the filename
    const MAX_FILENAME_LENGTH = 160;

    let safeId;
    if (thumbnailId.length > MAX_FILENAME_LENGTH) {
      // Use MD5 hash for very long IDs (32 hex chars)
      const hash = crypto.createHash("md5").update(thumbnailId).digest("hex");
      safeId = hash;
    } else {
      // For shorter IDs, just sanitize special characters
      safeId = thumbnailId.replace(/[^a-zA-Z0-9-_]/g, "_");
    }

    return path.join(cacheDir, `${safeId}.webp`);
  };

  /**
   * The filesystem view `classifyThumbnailSource` needs: one existence probe
   * and one directory listing (see electron/thumbnailSource.mjs).
   *
   * Only a clean ENOENT/ENOTDIR is a "no". EACCES, EBUSY, an I/O error or an
   * offline drive all mean the path could not be checked — answering "no"
   * there would let a temporary failure delete a library's worth of rows.
   */
  const thumbnailSourceIo = {
    stat: async (filePath) => {
      try {
        await fs.stat(filePath);
        return "yes";
      } catch (error) {
        if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return "no";
        return "unknown";
      }
    },
    list: async (directoryPath) => {
      try {
        return await fs.readdir(directoryPath);
      } catch {
        // Unreadable directory = cannot verify = never "missing".
        return null;
      }
    },
  };

  ipcMain.handle("get-thumbnail", async (event, thumbnailId) => {
    const filePath = await getThumbnailCachePath(thumbnailId);
    let data = null;
    try {
      data = await fs.readFile(filePath);
    } catch (error) {
      if (error.code !== "ENOENT") {
        return { success: false, error: error.message };
      }
    }

    // A cached thumbnail can outlive its image: a file deleted outside the app
    // leaves the .webp behind, and the metadata record survives until a
    // background scan notices — which never happens for a folder whose scan is
    // skipped. Painting those bytes is what puts deleted images back in the
    // grid, so withhold them when the source is provably gone and let the
    // renderer drop the image and purge its caches. This also covers a record
    // whose thumbnail was already deleted (no bytes to withhold, but no reason
    // to spend a decode failing on a missing file either). The allow-list
    // check is the second half of "provably": an id can only be probed if it
    // names a path inside a library the user actually has open, so a
    // mis-parsed or stale key can never cause a row to be dropped.
    const source = parseThumbnailKey(thumbnailId);
    if (source && isPathAllowed(source.file)) {
      const verdict = await classifyThumbnailSource(
        thumbnailId,
        thumbnailSourceIo,
      );
      if (verdict === "missing") {
        return { success: true, data: null, sourceMissing: true };
      }
    }

    return { success: true, data };
  });

  ipcMain.handle("cache-thumbnail", async (event, { thumbnailId, data }) => {
    const filePath = await getThumbnailCachePath(thumbnailId);
    try {
      await fs.writeFile(filePath, data);
      return { success: true };
    } catch (error) {
      // Log the error with context for debugging
      const isPathTooLong =
        error.code === "ENAMETOOLONG" ||
        error.message?.includes("path too long");
      const isPermissionError =
        error.code === "EACCES" || error.code === "EPERM";

      if (isPathTooLong) {
        console.error(
          `Thumbnail path too long (this should not happen with hashing):`,
          {
            thumbnailIdLength: thumbnailId.length,
            filePathLength: filePath.length,
            error: error.message,
          },
        );
      } else if (!isPermissionError) {
        console.error("Error caching thumbnail:", error);
      }

      return { success: false, error: error.message, errorCode: error.code };
    }
  });

  ipcMain.handle("delete-thumbnails-batch", async (event, thumbnailIds) => {
    try {
      if (!Array.isArray(thumbnailIds)) return { success: false, error: "Invalid argument" };
      let deletedCount = 0;
      for (const id of thumbnailIds) {
        const filePath = await getThumbnailCachePath(id);
        await fs.unlink(filePath).catch(err => {
          if (err.code !== "ENOENT") console.warn(`Failed to delete thumbnail ${id}:`, err);
        });
        deletedCount++;
      }
      return { success: true, deletedCount };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("clear-metadata-cache", async () => {
    try {
      const rootPath = await getCacheRootPath();
      const cacheDir = path.join(rootPath, "json_cache");
      if (fs.existsSync(cacheDir)) {
        await fs.promises.rm(cacheDir, { recursive: true, force: true });
        await fs.promises.mkdir(cacheDir, { recursive: true });
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("clear-thumbnail-cache", async () => {
    try {
      const rootPath = await getCacheRootPath();
      const cacheDir = path.join(rootPath, "thumbnails");
      if (fs.existsSync(cacheDir)) {
        await fs.promises.rm(cacheDir, { recursive: true, force: true });
        await fs.promises.mkdir(cacheDir, { recursive: true });
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Delete all cache files and folders (but not userData itself, as app is using it)
  ipcMain.handle("delete-cache-folder", async () => {
    try {
      const userDataDir = app.getPath("userData");
      try {
        const files = await fs.readdir(userDataDir);

        // Delete each file/folder inside userData
        for (const file of files) {
          const filePath = path.join(userDataDir, file);
          const stat = await fs.stat(filePath);

          if (stat.isDirectory()) {
            // Recursively delete directories
            await fs.rm(filePath, { recursive: true, force: true });
          } else {
            // Delete files
            await fs.unlink(filePath);
          }
        }
      } catch (error) {
        // If userData doesn't exist or can't be read, that's fine (already clean)
        if (error.code !== "ENOENT") {
          throw error;
        }
      }
      return { success: true, needsRestart: true };
    } catch (error) {
      console.error("Error deleting cache folder:", error);
      return { success: false, error: error.message, needsRestart: false };
    }
  });

  // Restart the application (used after cache reset)
  ipcMain.handle("restart-app", async () => {
    try {
      console.log("🔄 Restarting application...");
      app.relaunch();
      app.quit();
      return { success: true };
    } catch (error) {
      console.error("Error restarting app:", error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("exit-app", () => {
    app.quit();
  });

  ipcMain.handle("minimize-window", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.minimize();
  });

  ipcMain.handle("close-window", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.close();
  });

  ipcMain.handle("execute-edit-action", (event, action) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    switch (action) {
      case "undo": win.webContents.undo(); break;
      case "redo": win.webContents.redo(); break;
      case "cut": win.webContents.cut(); break;
      case "copy": win.webContents.copy(); break;
      case "paste": win.webContents.paste(); break;
      case "selectAll": win.webContents.selectAll(); break;
      case "toggleDevTools": win.webContents.toggleDevTools(); break;
      case "zoomIn": adjustZoom(ZOOM_STEP); break;
      case "zoomOut": adjustZoom(-ZOOM_STEP); break;
      case "resetZoom": resetZoom(); break;
    }
  });

  // --- End Thumbnail Cache IPC Handlers ---
  // --- End Cache IPC Handlers ---

  // Handle updating the set of allowed directories for file operations
  ipcMain.handle("update-allowed-paths", (event, paths) => {
    try {
      if (!Array.isArray(paths)) {
        return {
          success: false,
          error: "Invalid paths provided. Must be an array.",
        };
      }

      // Normalize and sort paths to reliably compare them
      const normalizedNewPaths = paths.map((p) => path.normalize(p)).sort();
      const normalizedCurrentPaths = Array.from(allowedDirectoryPaths).sort();

      // Skip if the paths haven't changed to prevent log spam
      if (
        normalizedNewPaths.length === normalizedCurrentPaths.length &&
        normalizedNewPaths.every((p, i) => p === normalizedCurrentPaths[i])
      ) {
        return { success: true };
      }

      allowedDirectoryPaths.clear();
      for (const normalized of normalizedNewPaths) {
        allowedDirectoryPaths.add(normalized);
        console.log("[Main] Added allowed directory:", normalized);
      }
      console.log(
        "[Main] Total allowed directories:",
        allowedDirectoryPaths.size,
      );
      return { success: true };
    } catch (error) {
      console.error("Error updating allowed paths:", error);
      return { success: false, error: error.message };
    }
  });

  // The ONE handler for this channel. Two `ipcMain.on("start-file-drag")`
  // registrations used to coexist (an older one in this function and a newer
  // one further down), so every gesture ran both handlers: two native drags
  // were started per dragstart, and the single-file handler — which only
  // understands the legacy `directoryPath`+`relativePath` pair — could win the
  // OS drag over the multi-file `files` list the grid and table send. Merged
  // here with the union of both behaviours.
  //
  // Payload forms:
  //   - `files: string[]` plus the legacy pair (grid card, table row, stack
  //     expanded view) — the list is the authority, since it is the actual
  //     selection in display order;
  //   - the legacy pair only (the viewer's drag-near-the-border gesture).
  ipcMain.on("start-file-drag", async (event, payload) => {
    try {
      const filePaths = dragFilePaths(payload);
      if (filePaths.length === 0) return;

      // Every path handed to the OS drag must sit inside a library folder.
      // Reject the offenders rather than the whole gesture: a legitimate
      // payload never contains one, and one bad path must not make an
      // otherwise valid selection undraggable.
      const allowedFiles = filePaths.filter((filePath) => {
        if (isPathAllowed(filePath)) return true;
        console.error(
          "SECURITY VIOLATION: Attempted to drag a file outside of allowed directories:",
          filePath,
        );
        return false;
      });
      if (allowedFiles.length === 0) return;

      const primaryFile = allowedFiles[0];
      const id = payload?.id;
      const lastModified = payload?.lastModified;
      let dragIcon;

      // 1. The app's own cached thumbnail for the image the user grabbed.
      //    Best quality, and the only source that follows the grabbed card in
      //    a multi-file drag (the file list is not in gesture order).
      if (id && lastModified) {
        try {
          const thumbnailPath = await getThumbnailCachePath(
            `${id}-${lastModified}`,
          );
          const buffer = await fs.readFile(thumbnailPath);
          // Data URL first — its WebP path is the well-supported one.
          dragIcon = nativeImage.createFromDataURL(
            `data:image/webp;base64,${buffer.toString("base64")}`,
          );
          if (dragIcon.isEmpty()) {
            dragIcon = nativeImage.createFromBuffer(buffer);
          }
        } catch {
          // No cached thumbnail (or unreadable cache) — fall through.
        }
      }

      // 2. The OS's own thumbnail: cheap, and the only icon source that works
      //    for video, which nativeImage.createFromPath cannot decode.
      if (!dragIcon || dragIcon.isEmpty()) {
        try {
          dragIcon = await nativeImage.createThumbnailFromPath(primaryFile, {
            width: 64,
            height: 64,
          });
        } catch {
          // Shell thumbnail unavailable — decode the file itself below.
        }
      }

      // 3. Decode the file and shrink it, so a huge image never travels as
      //    the drag icon.
      if (!dragIcon || dragIcon.isEmpty()) {
        try {
          const fileIcon = nativeImage.createFromPath(primaryFile);
          if (fileIcon && !fileIcon.isEmpty()) {
            dragIcon = fileIcon.resize({
              width: 256,
              height: 256,
              quality: "best",
            });
          }
        } catch {
          // Undecodable type — use the app icon below.
        }
      }

      // 4. The app icon, then a transparent pixel: startDrag needs an icon,
      //    and an empty one aborts the gesture.
      if (!dragIcon || dragIcon.isEmpty()) {
        dragIcon = nativeImage.createFromPath(getIconPath());
      }
      if (!dragIcon || dragIcon.isEmpty()) {
        dragIcon = nativeImage.createFromBuffer(
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
            "base64",
          ),
        );
      }

      // Electron wants `file` (string) for one item and `files` (array) for
      // several; an array in `file` is invalid.
      const dragOptions = { icon: dragIcon };
      if (allowedFiles.length > 1) {
        dragOptions.files = allowedFiles;
      } else {
        dragOptions.file = allowedFiles[0];
      }
      event.sender.startDrag(dragOptions);
    } catch (error) {
      console.error("Error starting file drag:", error);
    }
  });

  // Handle directory selection for Electron
  ipcMain.handle("show-directory-dialog", async () => {
    try {
      const result = await dialog.showOpenDialog(mainWindow, {
        properties: ["openDirectory"],
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, canceled: true };
      }

      const selectedPath = result.filePaths[0];
      // NOTE: Don't update currentDirectoryPath here - this is for export destination selection
      // currentDirectoryPath should remain as the source directory

      return {
        success: true,
        path: selectedPath,
        name: path.basename(selectedPath),
      };
    } catch (error) {
      console.error("Error showing directory dialog:", error);
      return { success: false, error: error.message };
    }
  });

  // Export an Albums LoRA dataset: user picks the destination folder via the
  // native directory dialog (so the renderer cannot choose arbitrary paths),
  // then each captioned image is copied with a same-stem .txt caption file.
  ipcMain.handle("export-lora-dataset", async (event, payload = {}) => {
    try {
      const owner =
        BrowserWindow.fromWebContents(event.sender) ?? mainWindow ?? undefined;
      const dialogOptions = {
        title: "Choose a folder for the LoRA dataset",
        buttonLabel: "Export here",
        properties: ["openDirectory", "createDirectory"],
      };
      const result = owner
        ? await dialog.showOpenDialog(owner, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
        return { success: true, canceled: true };
      }
      const directory = result.filePaths[0];
      const rawItems = Array.isArray(payload?.items) ? payload.items : [];
      const items = [];
      const errors = [];
      for (const item of rawItems.slice(0, 20000)) {
        const sourcePath = typeof item?.sourcePath === "string" ? item.sourcePath : "";
        const fileName =
          typeof item?.fileName === "string" && item.fileName.trim()
            ? item.fileName
            : path.basename(sourcePath || "image");
        if (!sourcePath) {
          errors.push(`${fileName}: missing source path — skipped`);
          continue;
        }
        if (!isAllowedOrInternal(sourcePath)) {
          console.error(
            "SECURITY VIOLATION: Attempted to export a file outside allowed directories.",
          );
          console.error("  [export-lora-dataset] Requested path:", sourcePath);
          errors.push(`${fileName}: outside allowed library folders — skipped`);
          continue;
        }
        items.push({
          sourcePath,
          fileName,
          caption: typeof item?.caption === "string" ? item.caption : "",
        });
      }
      const exportResult = await exportLoraDatasetToDirectory(directory, items);
      return {
        success: true,
        canceled: false,
        folder: directory,
        exported: exportResult.exported,
        errors: [...errors, ...exportResult.errors],
      };
    } catch (error) {
      console.error("Error exporting LoRA dataset:", error);
      return { success: false, canceled: false, error: error.message };
    }
  });

  ipcMain.handle("show-save-dialog", async (event, options = {}) => {
    try {
      const result = await dialog.showSaveDialog(mainWindow, options);
      if (result.canceled) {
        return { success: true, canceled: true };
      }
      return { success: true, canceled: false, path: result.filePath };
    } catch (error) {
      console.error("Error showing save dialog:", error);
      return { success: false, error: error.message };
    }
  });

  // Handle file deletion (move to trash)
  ipcMain.handle("trash-file", async (event, filePath) => {
    const inFlight = trashInFlight.get(filePath);
    if (inFlight) {
      return inFlight;
    }

    const operation = (async () => {
      try {
        if (!isPathAllowed(filePath)) {
          console.error(
            "SECURITY VIOLATION: Attempted to trash file outside of allowed directories.",
          );
          return {
            success: false,
            error:
              "Access denied: Cannot trash files outside of the allowed directories.",
          };
        }

        console.log("Attempting to trash file:", filePath);
        await shell.trashItem(filePath);
        return { success: true };
      } catch (error) {
        // A rejected trashItem does not always mean the file survived: the
        // Windows shell can report E_ABORT after the item was removed. The
        // outcome is what the caller needs, so let the disk decide.
        if (!pathStillExists(filePath)) {
          return { success: true };
        }
        console.error("Error trashing file:", error);
        return { success: false, error: error.message };
      }
    })();

    trashInFlight.set(filePath, operation);
    try {
      return await operation;
    } finally {
      trashInFlight.delete(filePath);
    }
  });

  // Restore files from the OS trash (undo of a delete). Each request names
  // the file's original absolute path; `trashRestore.mjs` locates the matching
  // trash entry for this platform and moves it back without overwriting. Only
  // paths inside the library folders the user has opened may be restored.
  ipcMain.handle("restore-trashed-files", async (event, requests) => {
    try {
      if (!Array.isArray(requests) || requests.length === 0) {
        return { success: true, results: [] };
      }

      const results = new Array(requests.length);
      const validRequests = [];
      const validIndices = [];
      requests.forEach((request, index) => {
        const originalPath =
          typeof request?.originalPath === "string" ? request.originalPath : "";
        if (
          !originalPath ||
          !path.isAbsolute(originalPath) ||
          !isPathAllowed(originalPath)
        ) {
          results[index] = {
            originalPath,
            success: false,
            code: "denied",
            error:
              "Access denied: Cannot restore files outside of the allowed directories.",
          };
          return;
        }
        validRequests.push({
          originalPath,
          ...(typeof request?.trashedAt === "number"
            ? { trashedAt: request.trashedAt }
            : {}),
        });
        validIndices.push(index);
      });

      if (validRequests.length > 0) {
        const restored = await restoreTrashedFiles(validRequests);
        validIndices.forEach((index, position) => {
          results[index] = restored[position];
        });
      }

      return { success: true, results };
    } catch (error) {
      console.error("Error restoring trashed files:", error);
      return { success: false, error: error.message };
    }
  });

  // Any child window's Ctrl+Z: the undo stack lives in the main window's
  // store, so the child asks for the gesture and this forwards it there.
  ipcMain.on("request-undo", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("undo-requested");
    }
  });

  // Handle file renaming
  ipcMain.handle("rename-file", async (event, oldPath, newPath) => {
    try {
      if (!isAllowedOrInternal(oldPath) || !isAllowedOrInternal(newPath)) {
        console.error(
          "SECURITY VIOLATION: Attempted to rename file outside of allowed directories.",
        );
        return {
          success: false,
          error:
            "Access denied: Cannot rename files outside of the allowed directories.",
        };
      }

      console.log("Attempting to rename file:", oldPath, "to", newPath);
      await fs.rename(oldPath, newPath);
      return { success: true };
    } catch (error) {
      console.error("Error renaming file:", error);
      return { success: false, error: error.message };
    }
  });

  // Rename a folder in place (same parent directory). The renderer re-keys
  // every path-derived record itself; main only touches the filesystem and
  // keeps the library allow-list attached to the new path.
  ipcMain.handle("rename-folder", async (event, oldPathArg, newNameArg) => {
    try {
      if (typeof oldPathArg !== "string" || typeof newNameArg !== "string") {
        return { success: false, error: "Invalid arguments" };
      }

      const oldPath = path.normalize(oldPathArg);
      if (!path.isAbsolute(oldPath)) {
        return { success: false, error: "Folder path must be absolute." };
      }
      if (!isPathAllowed(oldPath)) {
        console.error(
          "SECURITY VIOLATION: Attempted to rename folder outside of allowed directories:",
          oldPath,
        );
        return {
          success: false,
          error:
            "Access denied: Cannot rename folders outside of the allowed directories.",
        };
      }

      const validation = validateFolderName(newNameArg);
      if (!validation.valid) {
        return { success: false, error: validation.error };
      }
      const newName = normalizeFolderName(newNameArg);

      const root = path.parse(oldPath).root;
      if (path.normalize(root) === oldPath) {
        return { success: false, error: "Cannot rename a drive or filesystem root." };
      }

      let stats;
      try {
        stats = await fs.stat(oldPath);
      } catch (error) {
        return {
          success: false,
          error:
            error?.code === "ENOENT"
              ? "Folder no longer exists."
              : error?.message || "Failed to inspect folder.",
        };
      }
      if (!stats.isDirectory()) {
        return { success: false, error: "Only folders can be renamed." };
      }

      const newPath = path.normalize(path.join(path.dirname(oldPath), newName));
      if (newPath === oldPath) {
        return { success: true, oldPath, newPath, name: newName };
      }

      // Check for a collision. A case-only rename on a case-insensitive
      // filesystem resolves to the same entry; realpath tells the two apart
      // (fs.access would report "exists" for the folder being renamed).
      let samePhysical = false;
      try {
        const [realOld, realNew] = await Promise.all([
          fs.realpath(oldPath),
          fs.realpath(newPath),
        ]);
        const compareReal = (value) =>
          process.platform === "win32" || process.platform === "darwin"
            ? path.normalize(value).toLowerCase()
            : path.normalize(value);
        samePhysical = compareReal(realOld) === compareReal(realNew);
      } catch {
        samePhysical = false;
      }
      if (!samePhysical) {
        let exists = false;
        try {
          await fs.access(newPath);
          exists = true;
        } catch (error) {
          if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") {
            return {
              success: false,
              error: error?.message || "Failed to check target path.",
            };
          }
        }
        if (exists) {
          return {
            success: false,
            error: "A folder with that name already exists.",
          };
        }
      }

      console.log("Renaming folder:", oldPath, "to", newPath);
      await fs.rename(oldPath, newPath);
      remapAllowedDirectoryPaths(oldPath, newPath);
      return {
        success: true,
        oldPath,
        newPath,
        name: path.basename(newPath),
      };
    } catch (error) {
      console.error("Error renaming folder:", error);
      return { success: false, error: error?.message || "Failed to rename folder." };
    }
  });

  // Handle batch file moving
  ipcMain.handle("move-files", async (event, args) => {
    try {
      const { files, targetDir } = args;
      if (!files || !Array.isArray(files) || !targetDir) {
        return { success: false, error: "Invalid arguments" };
      }

      if (!isPathAllowed(targetDir)) {
        return {
          success: false,
          error: "Access denied: Target directory not allowed",
        };
      }

      const results = [];
      const sourceDirectories = new Set();
      const usedNames = new Set();

      // Pre-populate used names from target directory to avoid collisions with existing files
      try {
        const existing = await fs.readdir(targetDir);
        existing.forEach((name) => usedNames.add(normalizeNameKey(name)));
      } catch (err) {
        // If we can't read target dir, we might have issues, but let's try to proceed or fail individual files
        console.error(
          "Error reading target directory for collision check:",
          err,
        );
      }

      // Helper for robust file moving (handles cross-device moves)
      const moveFile = async (src, dest) => {
        try {
          await fs.rename(src, dest);
        } catch (err) {
          if (err.code === 'EXDEV') {
            // Cross-device move: copy and unlink
            await fs.copyFile(src, dest);
            await fs.unlink(src);
          } else {
            throw err;
          }
        }
      };

      for (const file of files) {
        const { sourcePath, name } = file;

        if (!isPathAllowed(sourcePath)) {
          results.push({ sourcePath, success: false, error: "Access denied" });
          continue;
        }

        try {
          const sourceDir = path.dirname(sourcePath);
          sourceDirectories.add(sourceDir);

          // Determine unique target name. `name` may be root-relative for an
          // image from a subfolder ("thumbs/pic.webp") — joining it onto the
          // target would nest the file instead of moving it to the folder the
          // user dropped on. See electron/moveDestination.mjs.
          const chosenName = destinationName(name, sourcePath);
          if (!chosenName) {
            results.push({ sourcePath, success: false, error: "Invalid file name" });
            continue;
          }
          const uniqueName = getUniqueName(chosenName, usedNames);
          const targetPath = path.join(targetDir, uniqueName);

          await moveFile(sourcePath, targetPath);
          results.push({ sourcePath, targetPath, success: true });
        } catch (err) {
          console.error(`Error moving file ${sourcePath}:`, err);
          results.push({ sourcePath, success: false, error: err.message });
        }
      }

      return {
        success: true,
        results,
        sourceDirectories: Array.from(sourceDirectories),
      };
    } catch (error) {
      console.error("Error moving files:", error);
      return { success: false, error: error.message };
    }
  });

  // Handle relocation of derived data after an in-app move/rename: renames the
  // cached thumbnail and moves the JSON metadata-cache record to the target
  // cache (rewriting its id/name/lastModified), so the file is neither
  // re-parsed nor re-thumbnailed. Every failure is per-file and benign — the
  // worst case is the pre-existing "reprocess from scratch" behavior.
  ipcMain.handle("relocate-derived-files", async (event, args) => {
    try {
      const moveList = Array.isArray(args?.moves) ? args.moves : [];
      const folderCaches = Array.isArray(args?.folderCaches)
        ? args.folderCaches
        : [];
      if (moveList.length === 0 && folderCaches.length === 0) {
        return { success: false, error: "Invalid arguments" };
      }

      const rootPath = await getCacheRootPath();
      const cacheDir = path.join(rootPath, "json_cache");
      await fs.mkdir(cacheDir, { recursive: true });

      const safeCacheIdOf = (cacheId) =>
        String(cacheId).replace(/[^a-zA-Z0-9-_]/g, "_");

      const chunkPathOf = (cacheId, index) =>
        path.join(cacheDir, `${safeCacheIdOf(cacheId)}_${index}.json`);

      // IO port for the pure relocation module (electron/cacheRelocation.mjs).
      const cacheIo = {
        readMain: async (cacheId) => {
          try {
            const data = await fs.readFile(
              await getCacheFilePath(cacheId),
              "utf-8",
            );
            return JSON.parse(data);
          } catch {
            return null; // missing/unreadable — relocation degrades to re-parse
          }
        },
        readChunk: async (cacheId, index) => {
          try {
            const data = await fs.readFile(chunkPathOf(cacheId, index), "utf-8");
            return JSON.parse(data);
          } catch {
            return null;
          }
        },
        writeMain: async (cacheId, record) => {
          await fs.writeFile(
            await getCacheFilePath(cacheId),
            JSON.stringify(record, null, 2),
          );
        },
        writeChunk: async (cacheId, index, records) => {
          await fs.writeFile(
            chunkPathOf(cacheId, index),
            JSON.stringify(records),
          );
        },
        deleteCache: async (cacheId) => {
          const mainPath = await getCacheFilePath(cacheId);
          await fs.unlink(mainPath).catch((err) => {
            if (err?.code !== "ENOENT") throw err;
          });
          const prefix = `${safeCacheIdOf(cacheId)}_`;
          let files = [];
          try {
            files = await fs.readdir(cacheDir);
          } catch (err) {
            if (err?.code !== "ENOENT") throw err;
          }
          await Promise.all(
            files
              .filter((name) => name.startsWith(prefix))
              .map((name) =>
                fs.unlink(path.join(cacheDir, name)).catch((err) => {
                  if (err?.code !== "ENOENT") throw err;
                }),
              ),
          );
        },
      };

      // Folder-level cache rewrite: one pass per affected cache instead of a
      // read-modify-write per image. Comes from a folder rename, where the
      // folder's whole metadata cache shifts ids (and possibly cache id).
      const folderCacheOutcomes = new Map();
      const cacheStorageCaseInsensitive =
        process.platform === "win32" || process.platform === "darwin";
      for (const op of folderCaches) {
        if (!op || typeof op !== "object") continue;
        const sourceCacheId = op.sourceCacheId;
        const targetCacheId = op.targetCacheId;
        if (
          typeof sourceCacheId !== "string" ||
          typeof targetCacheId !== "string" ||
          sourceCacheId.length === 0 ||
          targetCacheId.length === 0
        ) {
          continue;
        }
        const sourceBusy = activeCacheWrites.has(sourceCacheId);
        const targetBusy = activeCacheWrites.has(targetCacheId);
        if (sourceBusy || targetBusy) {
          folderCacheOutcomes.set(sourceCacheId, {
            cacheMoved: false,
            reason: "cache-write-in-progress",
            changedRecords: 0,
          });
          continue;
        }
        const sourceSafe = safeCacheIdOf(sourceCacheId);
        const targetSafe = safeCacheIdOf(targetCacheId);
        const sameStorage = cacheStorageCaseInsensitive
          ? sourceSafe.toLowerCase() === targetSafe.toLowerCase()
          : sourceSafe === targetSafe;
        try {
          const outcome = await relocateFolderCache(cacheIo, {
            sourceCacheId,
            targetCacheId,
            targetDirectoryPath: op.targetDirectoryPath,
            targetDirectoryName: op.targetDirectoryName,
            oldIdPrefix: op.oldIdPrefix,
            newIdPrefix: op.newIdPrefix,
            oldNamePrefix: op.oldNamePrefix,
            newNamePrefix: op.newNamePrefix,
            parserVersion: PARSER_VERSION,
            now: Date.now(),
            sameStorage,
          });
          folderCacheOutcomes.set(sourceCacheId, outcome);
        } catch (err) {
          console.error(
            `Error relocating folder cache ${sourceCacheId}:`,
            err,
          );
          folderCacheOutcomes.set(sourceCacheId, {
            cacheMoved: false,
            reason: err?.message || "folder-cache-relocation-failed",
            changedRecords: 0,
          });
        }
      }

      const results = [];
      for (const move of moveList) {
        const { oldImageId, newImageId } = move;
        let newLastModified =
          typeof move.newLastModified === "number"
            ? move.newLastModified
            : move.oldLastModified;
        let thumbnailMoved = false;
        let cacheMoved = false;
        let error;

        // The moved file's fresh mtime drives both the thumbnail cache key and
        // the cache diff's lastModified comparison. Stat it here rather than
        // trusting the renderer (an EXDEV copy+delete resets birthtime).
        try {
          if (isAllowedOrInternal(move.newAbsolutePath)) {
            const stats = await fs.stat(move.newAbsolutePath);
            newLastModified = stats.mtimeMs;
          }
        } catch {
          // Gone/unreadable — keep the placeholder; thumbnail and cache simply
          // miss and get rebuilt on the next index.
        }

        try {
          const oldKey = `${oldImageId}-${move.oldLastModified}`;
          const newKey = `${newImageId}-${newLastModified}`;
          if (oldKey !== newKey) {
            const oldThumbPath = await getThumbnailCachePath(oldKey);
            const newThumbPath = await getThumbnailCachePath(newKey);
            try {
              await fs.access(oldThumbPath);
              await fs.rename(oldThumbPath, newThumbPath);
              thumbnailMoved = true;
            } catch (err) {
              if (err.code !== "ENOENT") throw err;
            }
          }
        } catch (err) {
          error = err.message;
        }

        const sourceCacheId = move.sourceCacheId;
        const targetCacheId = move.targetCacheId || move.sourceCacheId;
        const folderOutcome = sourceCacheId
          ? folderCacheOutcomes.get(sourceCacheId)
          : undefined;

        if (folderOutcome) {
          // The whole folder's cache was already rewritten/migrated in one
          // pass above; the move only inherits its outcome.
          if (
            folderOutcome.cacheMoved ||
            folderOutcome.reason === "no-source-cache"
          ) {
            cacheMoved = true;
          } else if (folderOutcome.reason) {
            error = error || folderOutcome.reason;
          }
        } else {
          const cacheWriteInFlight =
            (sourceCacheId && activeCacheWrites.has(sourceCacheId)) ||
            (targetCacheId && activeCacheWrites.has(targetCacheId));

          if (sourceCacheId && targetCacheId && !cacheWriteInFlight) {
            try {
              const outcome = await relocateCacheRecord(cacheIo, {
                move: { ...move, newLastModified },
                parserVersion: PARSER_VERSION,
                sourceCacheId,
                targetCacheId,
                targetDirectoryPath: move.targetRootId,
                targetDirectoryName:
                  move.targetRootName || path.basename(move.targetRootId || ""),
              });
              cacheMoved = outcome.cacheMoved;
              if (!cacheMoved && outcome.reason) error = error || outcome.reason;
            } catch (err) {
              console.error(
                `Error relocating cache record for ${oldImageId}:`,
                err,
              );
              error = error || err.message;
            }
          } else if (cacheWriteInFlight) {
            error = error || "cache-write-in-progress";
          }
        }

        results.push({
          oldImageId,
          newImageId,
          newLastModified,
          thumbnailMoved,
          cacheMoved,
          error,
        });
      }

      return { success: true, results };
    } catch (error) {
      console.error("Error relocating derived files:", error);
      return { success: false, error: error.message };
    }
  });

  // Handle show item in folder
  ipcMain.handle("show-item-in-folder", async (event, filePath) => {
    try {
      if (!isPathAllowed(filePath)) {
        console.error(
          "SECURITY VIOLATION: Attempted to show item outside of allowed directories.",
        );
        return {
          success: false,
          error:
            "Access denied: Cannot show items outside of the allowed directories.",
        };
      }

      const normalizedFilePath = path.normalize(filePath);
      console.log("📂 Attempting to show item in folder:", normalizedFilePath);

      // Verify the file exists before trying to show it
      try {
        await fs.access(normalizedFilePath);
        console.log("✅ File exists:", normalizedFilePath);
      } catch (accessError) {
        console.error(
          "❌ File does not exist:",
          normalizedFilePath,
          accessError,
        );
        return {
          success: false,
          error: `File does not exist: ${normalizedFilePath}`,
        };
      }

      shell.showItemInFolder(normalizedFilePath);
      console.log("✅ shell.showItemInFolder called for:", normalizedFilePath);

      return { success: true };
    } catch (error) {
      console.error("❌ Error showing item in folder:", error);
      return { success: false, error: error.message };
    }
  });

  // Handle open directory directly
  ipcMain.handle("open-directory", async (event, dirPath) => {
    try {
      if (!isPathAllowed(dirPath)) {
        console.error(
          "SECURITY VIOLATION: Attempted to open directory outside of allowed directories.",
        );
        return {
          success: false,
          error:
            "Access denied: Cannot open directories outside of the allowed directories.",
        };
      }

      const normalizedPath = path.normalize(dirPath);
      console.log("📂 Attempting to open directory:", normalizedPath);

      // Verify the directory exists before trying to open it
      try {
        const stats = await fs.stat(normalizedPath);
        if (!stats.isDirectory()) {
          return { success: false, error: "Path is not a directory" };
        }
      } catch (accessError) {
        return {
          success: false,
          error: `Directory does not exist: ${normalizedPath}`,
        };
      }

      const errorMessage = await shell.openPath(normalizedPath);
      if (errorMessage) {
        return { success: false, error: errorMessage };
      }
      console.log("✅ shell.openPath called for:", normalizedPath);

      return { success: true };
    } catch (error) {
      console.error("❌ Error opening directory:", error);
      return { success: false, error: error.message };
    }
  });

  // Handle open file with OS default application (native viewer)
  ipcMain.handle("open-file", async (event, filePath) => {
    try {
      if (!isPathAllowed(filePath)) {
        console.error(
          "SECURITY VIOLATION: Attempted to open file outside of allowed directories.",
        );
        return {
          success: false,
          error:
            "Access denied: Cannot open files outside of the allowed directories.",
        };
      }

      const normalizedPath = path.normalize(filePath);
      console.log("📂 Attempting to open file in native viewer:", normalizedPath);

      // Verify the file exists before trying to open it
      try {
        const stats = await fs.stat(normalizedPath);
        if (!stats.isFile()) {
          return { success: false, error: "Path is not a file" };
        }
      } catch (accessError) {
        return {
          success: false,
          error: `File does not exist: ${normalizedPath}`,
        };
      }

      const errorMessage = await shell.openPath(normalizedPath);
      if (errorMessage) {
        return { success: false, error: errorMessage };
      }
      console.log("✅ Opened file in native viewer:", normalizedPath);

      return { success: true };
    } catch (error) {
      console.error("❌ Error opening file in native viewer:", error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("is-dev", () => isDev);

  // Report EVERY GPU Chromium's GPU process detected (app.getGPUInfo('basic'))
  // plus which one is active — the adapter the GPU process actually chose
  // (honoring force_high_performance_gpu / force_low_power_gpu, see the
  // AI_GPU_PREFERENCE_SWITCHES block above). This is the same adapter
  // WebGPU/WebLLM inference runs on, and unlike the renderer-side
  // adapter.info detection it is available at startup without loading a
  // model. Showing all devices matters on hybrid laptops: the display-
  // connected adapter (usually the iGPU) stays active even when a
  // preference switch is set, and the readout must reflect that reality.
  // Best-effort: a null return leaves the store's existing value in place.
  ipcMain.handle("get-gpu-info", async () => {
    try {
      const info = await app.getGPUInfo("basic");
      const devices = info?.gpuDevice ?? [];
      if (!devices.length) return null;
      // Prefer the explicitly-active adapter (activeGPUIndex can be -1 or
      // absent on some platforms); fall back to a per-device active flag.
      const activeIndex = info.auxAttributes?.activeGPUIndex;
      const activeDevice =
        (typeof activeIndex === "number" && activeIndex >= 0 && devices[activeIndex]) ||
        devices.find((d) => d.active) ||
        null;
      const settings = await readSettings();
      return {
        devices: devices.map((d) => ({
          vendor:
            d.vendorString || (d.vendorId ? `0x${d.vendorId.toString(16)}` : "Unknown"),
          device: d.deviceString || "Unknown GPU",
          description: d.driverVersion ? `Driver ${d.driverVersion}` : undefined,
          vendorId: typeof d.vendorId === "number" ? d.vendorId : undefined,
          active: d === activeDevice,
        })),
        preference: settings?.aiDevicePreference || "auto",
      };
    } catch (error) {
      console.error("❌ Failed to query GPU info:", error);
      return null;
    }
  });

  // Handle open cache location (without security restrictions since it's app's internal cache)
  ipcMain.handle("open-cache-location", async (event, cachePath) => {
    try {
      const normalizedCachePath = path.normalize(cachePath);
      const parentPath = path.dirname(normalizedCachePath);
      console.log("📂 Opening cache parent directory:", parentPath);

      shell.showItemInFolder(parentPath);
      console.log("✅ shell.showItemInFolder called for:", parentPath);

      return { success: true };
    } catch (error) {
      console.error("❌ Error opening cache location:", error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("list-subfolders", async (event, folderPath) => {
    try {
      if (!isPathAllowed(folderPath)) {
        console.error(
          "SECURITY VIOLATION: Attempted to list subfolders outside of allowed directories.",
        );
        return {
          success: false,
          error:
            "Access denied: Cannot list subfolders outside of the allowed directories.",
        };
      }

      const normalizedPath = path.normalize(folderPath);


      // Verify the folder exists
      try {
        const stats = await fs.stat(normalizedPath);
        if (!stats.isDirectory()) {
          console.error("❌ Path is not a directory:", normalizedPath);
          return { success: false, error: "Path is not a directory" };
        }
      } catch (accessError) {
        console.error("❌ Folder does not exist:", normalizedPath, accessError);
        return {
          success: false,
          error: `Folder does not exist: ${normalizedPath}`,
        };
      }

      // Read directory and filter to only directories
      const entries = await fs.readdir(normalizedPath, { withFileTypes: true });
      const subfolders = entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => ({
          name: entry.name,
          path: path.join(normalizedPath, entry.name),
        }));


      return { success: true, subfolders };
    } catch (error) {
      console.error("❌ Error listing subfolders:", error);
      return { success: false, error: error.message };
    }
  });

  // TEST ONLY: Simulate update available dialog
  ipcMain.handle("test-update-dialog", async () => {
    if (!mainWindow) {
      return { success: false, error: "Main window not available" };
    }

    // Simulate update info
    const mockUpdateInfo = {
      version: pkg.version,
      releaseNotes: `## [0.13.0] - Release

### Major Performance Improvements
- **3-5x Faster Loading**: Batch IPC operations reduce 1000+ calls to a single batch
- **40-60% Fewer Re-renders**: Granular Zustand selectors optimize component updates
- **Phase B Optimizations**: Metadata enrichment now ~13ms per file (down from ~30ms)
- **Smoother Navigation**: Bounded thumbnail queue with stale request cancellation

### New Features
- **Comparison Modes**: Slider and hover modes for side-by-side image comparison
- **Component Memoization**: Sidebar and preview components prevent unnecessary re-renders
- **Optimized Rendering**: Improved grid and table view performance for large datasets`,
    };

    // Extract and format changelog
    let changelogText = "No release notes available.";

    if (mockUpdateInfo.releaseNotes) {
      changelogText = mockUpdateInfo.releaseNotes
        .replace(/#{1,6}\s/g, "") // Remove markdown headers
        .replace(/\*\*/g, "") // Remove bold markers
        .replace(/\*/g, "•") // Convert asterisks to bullets
        .replace(/<[^>]*>/g, "") // Remove HTML tags
        .trim();
    }

    // Limit changelog length
    if (changelogText.length > 500) {
      changelogText = changelogText.substring(0, 497) + "...";
    }

    const result = await dialog.showMessageBox(mainWindow, {
      type: "info",
      title: "🎉 Update Available (TEST)",
      message: `Version ${mockUpdateInfo.version} is ready to download!`,
      detail: `What's new:\n\n${changelogText}\n\nWould you like to download this update now?`,
      buttons: ["Download Now", "Download Later", "Skip this version"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });

    return { success: true, response: result.response };
  });

  // Handle listing directory files
  //
  // This is the collect-everything form, kept for callers that still want one
  // array (the dev testers). The library itself streams through the scan
  // handlers below — see electron/directoryScanner.mjs for why.
  ipcMain.handle(
    "list-directory-files",
    async (event, { dirPath, recursive = false }) => {
      try {
        if (!dirPath) {
          return { success: false, error: "No directory path provided" };
        }

        const { files, truncated } = await listDirectoryFiles(dirPath, {
          recursive,
          onError: (directory, error) => {
            // Ignore errors from directories we can't read, e.g. permissions
            console.warn(`Could not read directory ${directory}: ${error.message}`);
          },
        });

        return { success: true, files, truncated };
      } catch (error) {
        console.error("Error listing directory files:", error);
        return { success: false, error: error.message };
      }
    },
  );

  // ---------------------------------------------------------------- Scanning
  //
  // A library scan is a long-running operation over a folder the user may have
  // hundreds of thousands of files in, so it is a pull-based stream rather than
  // one big reply: the renderer asks for the next batch, which means a slow
  // renderer (indexing, painting, paused) throttles the walk instead of letting
  // an unbounded queue of batches pile up in the IPC channel.
  //
  // `directory-scan-start` returns an id; `directory-scan-next` pulls one batch
  // at a time and reports `done` on the last; `directory-scan-cancel` stops a
  // scan whose results are no longer wanted (the folder was removed, the user
  // hit cancel, indexing was aborted).
  ipcMain.handle("directory-scan-start", async (event, args) => {
    try {
      const { dirPath, recursive = true, batchSize } = args ?? {};
      if (!dirPath) {
        return { success: false, error: "No directory path provided" };
      }

      const scanId = `scan-${nextScanId++}`;
      const state = {
        sender: event.sender,
        cancelled: false,
        scanned: 0,
        truncated: false,
        iterator: scanDirectory(dirPath, {
          recursive,
          ...(typeof batchSize === "number" ? { batchSize } : {}),
          isCancelled: () => state.cancelled || event.sender.isDestroyed(),
          onError: (directory, error) => {
            console.warn(`Could not read directory ${directory}: ${error.message}`);
          },
        }),
      };

      activeScans.set(scanId, state);
      watchSenderDestroyed(event.sender);

      return { success: true, scanId };
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });

  ipcMain.handle("directory-scan-next", async (event, { scanId } = {}) => {
    const state = activeScans.get(scanId);
    if (!state) {
      return { success: false, error: "Unknown scan" };
    }
    if (state.cancelled || state.sender.isDestroyed()) {
      await disposeScan(scanId);
      return { success: true, files: [], scanned: state.scanned, truncated: false, done: true };
    }

    try {
      const { value, done } = await state.iterator.next();
      if (done) {
        // The walk returned without a final batch — only possible on the
        // cancellation path. Report the end plainly.
        await disposeScan(scanId);
        return {
          success: true,
          files: [],
          scanned: state.scanned,
          truncated: state.truncated,
          done: true,
        };
      }

      state.scanned = value.scanned;
      state.truncated = value.truncated;
      if (value.done) {
        await disposeScan(scanId);
      }

      return {
        success: true,
        files: value.files,
        scanned: value.scanned,
        truncated: value.truncated,
        done: value.done,
      };
    } catch (error) {
      await disposeScan(scanId);
      return { success: false, error: error?.message || String(error) };
    }
  });

  ipcMain.handle("directory-scan-cancel", async (event, { scanId } = {}) => {
    const state = activeScans.get(scanId);
    if (!state) {
      // Already finished or already cancelled — cancelling twice is not an error.
      return { success: true };
    }
    await disposeScan(scanId);
    return { success: true };
  });

  // ============================================================
  // File Watching Handlers
  // ============================================================

  ipcMain.handle("start-watching-directory", async (event, args) => {
    const { directoryId, dirPath } = args;

    if (!directoryId || !dirPath) {
      return { success: false, error: "Missing required parameters" };
    }

    // Validar se o path está permitido
    if (!isPathAllowed(dirPath)) {
      return { success: false, error: "Path not allowed" };
    }

    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) {
      return { success: false, error: "No window available" };
    }

    // The watcher's cross-session "already reported" record. Keyed by path (not
    // by directory id) so removing and re-adding a folder keeps it, and kept
    // beside the metadata cache so a custom cachePath moves it too.
    const rootPath = await getCacheRootPath();
    const safeDirName = dirPath.replace(/[^a-zA-Z0-9-_]/g, "_");
    const baselineName =
      safeDirName.length > 120
        ? crypto.createHash("md5").update(dirPath).digest("hex")
        : safeDirName;
    const baselinePath = path.join(rootPath, "watcher-baseline", `${baselineName}.json`);

    return fileWatcher.startWatching(directoryId, dirPath, mainWindow, baselinePath);
  });

  ipcMain.handle("checkDirectoryConnection", async (event, dirPath) => {
    try {
      await fs.access(dirPath);
      return { success: true, isConnected: true };
    } catch (error) {
      // If access fails, we assume it's disconnected (or at least not accessible)
      return { success: true, isConnected: false };
    }
  });

  ipcMain.handle("stop-watching-directory", async (event, args) => {
    const { directoryId } = args;

    if (!directoryId) {
      return { success: false, error: "Missing directoryId" };
    }

    return fileWatcher.stopWatching(directoryId);
  });

  ipcMain.handle("get-watcher-status", async (event, args) => {
    const { directoryId } = args;

    if (!directoryId) {
      return { success: false, active: false };
    }

    const status = fileWatcher.getWatcherStatus(directoryId);
    return { success: true, ...status };
  });

  // Handle reading file content
  ipcMain.handle("read-file", async (event, filePath) => {
    try {
      if (!filePath) {
        return { success: false, error: "No file path provided" };
      }

      if (!isAllowedOrInternal(filePath)) {
        console.error(
          "SECURITY VIOLATION: Attempted to read file outside of allowed directories.",
        );
        console.error("  [read-file] Requested path:", filePath);
        console.error(
          "  [read-file] Normalized path:",
          path.normalize(filePath),
        );
        console.error(
          "  [read-file] Allowed directories:",
          Array.from(allowedDirectoryPaths),
        );
        return {
          success: false,
          error: "Access denied",
          errorType: "PERMISSION_DENIED",
        };
      }

      const data = await fs.readFile(filePath);
      // console.log('Read file:', filePath, 'Size:', data.length); // Commented out to reduce console noise

      return { success: true, data: data };
    } catch (error) {
      // Classify the error type for better handling in the frontend
      const isFileNotFound =
        error.code === "ENOENT" || error.message?.includes("no such file");
      const isPermissionError =
        error.code === "EACCES" || error.code === "EPERM";

      // Only log non-ENOENT errors to avoid spam when cache is stale
      if (!isFileNotFound) {
        console.error("Error reading file:", filePath, error);
      }

      return {
        success: false,
        error: error.message,
        errorType: isFileNotFound
          ? "FILE_NOT_FOUND"
          : isPermissionError
            ? "PERMISSION_ERROR"
            : "UNKNOWN_ERROR",
        errorCode: error.code,
      };
    }
  });

  ipcMain.handle("read-video-metadata", async (event, args) => {
    try {
      const filePath = args?.filePath;
      if (!filePath) {
        return { success: false, error: "No file path provided" };
      }

      if (!isPathAllowed(filePath)) {
        console.error(
          "SECURITY VIOLATION: Attempted to read file outside of allowed directories.",
        );
        console.error("  [read-video-metadata] Requested path:", filePath);
        console.error(
          "  [read-video-metadata] Normalized path:",
          path.normalize(filePath),
        );
        console.error(
          "  [read-video-metadata] Allowed directories:",
          Array.from(allowedDirectoryPaths),
        );
        return {
          success: false,
          error: "Access denied",
          errorType: "PERMISSION_DENIED",
        };
      }

      const metadata = await readVideoMetadataWithFfprobe(filePath);
      return { success: true, ...metadata };
    } catch (error) {
      // Order matters: a timed-out execFile reports "Command failed: <ffprobe
      // path> …", so testing for the binary name first would file every
      // timeout under FFPROBE_NOT_FOUND and hide the real cause.
      const isTimeout =
        error?.killed === true ||
        error?.signal != null ||
        error?.code === "ETIMEDOUT";
      if (isTimeout) {
        return {
          success: false,
          error: "FFPROBE_TIMEOUT",
          errorType: "FFPROBE_TIMEOUT",
        };
      }
      const isBinaryMissing =
        error?.code === "ENOENT" || error?.message?.includes("ffprobe");
      return {
        success: false,
        error: isBinaryMissing
          ? "FFPROBE_NOT_FOUND"
          : error?.message || String(error),
      };
    }
  });

  // Handle getting skipped versions
  ipcMain.handle("get-skipped-versions", () => {
    return { success: true, skippedVersions: Array.from(skippedVersions) };
  });

  // Handle clearing skipped versions
  ipcMain.handle("clear-skipped-versions", () => {
    const count = skippedVersions.size;
    skippedVersions.clear();
    console.log("Cleared", count, "skipped versions");
    return { success: true, clearedCount: count };
  });

  // Handle skipping a specific version
  ipcMain.handle("skip-version", (event, version) => {
    if (version) {
      skippedVersions.add(version);
      console.log("Manually skipped version:", version);
      return { success: true };
    }
    return { success: false, error: "Version not provided" };
  });

  // Handle toggling fullscreen
  ipcMain.handle("toggle-fullscreen", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
      const isFullscreen = !win.isFullScreen();

      // A compact window carries a maximum of the image's fit, and Windows
      // applies a window maximum to a fullscreen window as well — so asking for
      // fullscreen while it is in force just clamps the display-sized frame back
      // down to the fit and the button appears to do nothing. Lift it for the
      // duration, and put it back on the way out. The renderer re-fits on exit
      // (the compact effect re-runs when the fullscreen state flips), which
      // re-applies the same value; this is the guarantee that it is never left
      // off, since an unclamped compact window is the original maximise bug.
      if (viewerCompactWindows.has(win.id)) {
        const applied = viewerCompactMaxSize.get(win.id);
        if (isFullscreen) {
          win.setMaximumSize(0, 0);
        } else if (applied) {
          win.setMaximumSize(applied.width, applied.height);
        }
      }

      win.setFullScreen(isFullscreen);
      return { success: true, isFullscreen };
    }
    return { success: false, error: "Window not available" };
  });

  // Toggle the viewer's compact ("frame the image") mode.
  // The renderer owns the layout maths and sends the desired CONTENT size; this
  // handler clamps it to the window's display and applies it, and owns the
  // window-state bookkeeping (minimum size, maximise, restore bounds).
  ipcMain.handle("set-viewer-compact-mode", (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) {
      return { success: false, error: "Window not available" };
    }

    const windowId = win.id;
    const enabled = Boolean(payload?.enabled);

    if (!enabled) {
      if (!viewerCompactWindows.has(windowId)) {
        return { success: true, isCompact: false };
      }
      viewerCompactWindows.delete(windowId);

      const restore = viewerCompactRestore.get(windowId);
      viewerCompactRestore.delete(windowId);
      // Forgetting the placement matters as much as forgetting the restore
      // bounds: re-entering the mode should centre over the app window again,
      // not on wherever the window happened to be left last time.
      viewerCompactPlacement.delete(windowId);
      viewerCompactCeiling.delete(windowId);
      viewerCompactMaxSize.delete(windowId);

      // Lift the compact floor before growing the window back, and drop the
      // compact ceiling with it — a maximum left over from the mode would keep
      // capping the window after it is no longer compact.
      win.setMaximumSize(0, 0);
      win.setMinimumSize(VIEWER_MIN_WIDTH, VIEWER_MIN_HEIGHT);
      if (restore?.wasMaximized) {
        win.maximize();
      } else if (restore?.bounds) {
        win.setBounds(restore.bounds);
      }
      return { success: true, isCompact: false };
    }

    const contentWidth = Math.round(payload?.contentWidth ?? 0);
    const contentHeight = Math.round(payload?.contentHeight ?? 0);
    if (contentWidth <= 0 || contentHeight <= 0) {
      return { success: false, error: "Invalid content size" };
    }

    // Capture the way back only on the first entry, so resizing between images
    // doesn't overwrite it with an already-compact size.
    if (!viewerCompactWindows.has(windowId)) {
      const wasMaximized = win.isMaximized();
      const restoreBounds = wasMaximized
        ? win.getNormalBounds()
        : win.getBounds();
      if (wasMaximized) win.unmaximize();
      viewerCompactRestore.set(windowId, {
        bounds: restoreBounds,
        wasMaximized,
      });
      viewerCompactWindows.add(windowId);
      win.setMinimumSize(COMPACT_MIN_WIDTH, COMPACT_MIN_HEIGHT);
    }

    // The compact ceiling: the image's fit at scale 1, handed to the window
    // manager. Windows reads it back through WM_GETMINMAXINFO *before* it
    // commits a maximise, so the OS's own maximise — the title-bar button, a
    // double-click on the 32px drag bar, Aero-snap — lands on the compact
    // maximum directly. The work-area-sized frame a maximise would otherwise
    // paint on the way there is never drawn, which is the whole point: there is
    // no flash to shorten because the wrong size never reaches the screen.
    //
    // Never below the size we are about to ask for, so a stored preference above
    // the fit (reachable from the pre-fix builds, which could saturate it) can
    // still be honoured rather than silently wedging the window.
    const maxWidth = Math.round(payload?.maxContentWidth ?? 0);
    const maxHeight = Math.round(payload?.maxContentHeight ?? 0);
    const windowMaxWidth = Math.max(maxWidth, contentWidth) + COMPACT_MAX_MARGIN;
    const windowMaxHeight = Math.max(maxHeight, contentHeight) + COMPACT_MAX_MARGIN;
    win.setMaximumSize(windowMaxWidth, windowMaxHeight);
    viewerCompactMaxSize.set(windowId, {
      width: windowMaxWidth,
      height: windowMaxHeight,
    });

    // The fit itself, kept for the maximise handler: undoing a maximise has to
    // happen in the event that reports it, too early to ask the viewer. Absent
    // from an older renderer, or a non-positive size — then there is no ceiling
    // to re-apply and the handler falls back to simply unmaximising.
    if (maxWidth > 0 && maxHeight > 0) {
      viewerCompactCeiling.set(windowId, { width: maxWidth, height: maxHeight });
    } else {
      viewerCompactCeiling.delete(windowId);
    }

    applyViewerContentSize(
      win,
      contentWidth,
      contentHeight,
      viewerPlacementTarget(win),
      // The re-fit that follows the user's own drag of the frame keeps the
      // position they chose; only a fresh fit — a new image, or entering the
      // mode — re-centres, so sizing the window by hand never feels like it
      // undoes itself a moment later.
      payload?.anchor !== "keep",
    );

    // Report the size the window actually took, not the one asked for. The
    // window manager is free to overrule the request — the compact floor widens
    // a window narrower than the top bar, the work area caps a larger one — and
    // the renderer tells its own resizes from the user's by comparing against
    // this number, so a size it did not take reads as a hand-drag and is
    // remembered as a window-size preference.
    const [appliedWidth, appliedHeight] = win.getContentSize();
    return {
      success: true,
      isCompact: true,
      contentWidth: appliedWidth,
      contentHeight: appliedHeight,
    };
  });

  // Handle setting window controls visibility
  ipcMain.handle("set-window-controls-visibility", (event, visible) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { success: false, error: "Window not available" };

    if (process.platform === "darwin") {
      win.setWindowButtonVisibility(visible);
    } else if (process.platform === "win32") {
      if (visible) {
        win.setTitleBarOverlay({
          height: 32,
          color: nativeTheme.shouldUseDarkColors ? '#1a1a1a' : '#f3f4f6',
          symbolColor: nativeTheme.shouldUseDarkColors ? '#ffffff' : '#000000',
        });
      } else {
        // Decide to hide it completely by setting height to 0 and colors to transparent
        win.setTitleBarOverlay({
          height: 0,
          color: '#00000000', // Using ARGB/RGBA transparent hex if supported, or 'transparent'
          symbolColor: '#00000000',
        });
      }
    }
    return { success: true };
  });

  // Handle reading the `moov` atom of video files in a batch.
  //
  // Why a dedicated handler: an MP4's metadata lives entirely in `moov`, and
  // most encoders — ComfyUI's included — write it *after* the media data. The
  // indexer's 64 KB head read therefore finds `ftyp` and the start of `mdat`
  // and nothing else, and the previous fallback answered that by reading the
  // whole video through IPC. That was the single largest source of renderer
  // memory in a video-heavy library.
  //
  // Answering it properly needs a seek, which is a main-process concern. See
  // electron/mp4Moov.mjs for the box walk; the returned bytes begin at the
  // `moov` header, which is what lets the renderer's existing parsers consume
  // them unchanged. Non-MP4 containers (webm/mkv/avi) have their own layouts
  // and come back NO_MOOV — their metadata path stays ffprobe.
  ipcMain.handle("read-video-moov-batch", async (event, args) => {
    try {
      const filePaths = args?.filePaths;
      if (!Array.isArray(filePaths) || filePaths.length === 0) {
        return { success: false, error: "No file paths provided" };
      }

      // --- SECURITY CHECK ---
      for (const filePath of filePaths) {
        if (!isPathAllowed(filePath)) {
          console.error(
            "SECURITY VIOLATION: Attempted to read a video outside of allowed directories.",
          );
          console.error("  Requested path:", filePath);
          return {
            success: false,
            error:
              "Access denied: Cannot read files outside of the allowed directories.",
          };
        }
      }
      // --- END SECURITY CHECK ---

      const maxBytes = Number.isFinite(args?.maxBytes)
        ? args.maxBytes
        : MAX_MOOV_BYTES;

      // Bounded concurrency. A batch of videos is a batch of independent seeks,
      // and opening them all at once would only move the contention down into
      // the filesystem — the same reason the whole-file reader is pooled.
      const MOOV_READ_CONCURRENCY = 4;
      const results = new Array(filePaths.length);
      let cursor = 0;

      const worker = async () => {
        while (cursor < filePaths.length) {
          const index = cursor;
          cursor += 1;
          results[index] = await readOneMoov(filePaths[index], maxBytes);
        }
      };

      await Promise.all(
        Array.from(
          { length: Math.min(MOOV_READ_CONCURRENCY, filePaths.length) },
          worker,
        ),
      );

      return { success: true, files: results };
    } catch (error) {
      return { success: false, error: error?.message || String(error) };
    }
  });

  // Handle reading multiple files in a batch
  ipcMain.handle("read-files-batch", async (event, filePaths) => {
    try {
      if (!Array.isArray(filePaths) || filePaths.length === 0) {
        return { success: false, error: "No file paths provided" };
      }

      // --- SECURITY CHECK ---
      for (const filePath of filePaths) {
        if (!isPathAllowed(filePath)) {
          console.error(
            "SECURITY VIOLATION: Attempted to read file outside of allowed directories.",
          );
          console.error("  Requested path:", filePath);
          console.error("  Normalized path:", path.normalize(filePath));
          console.error(
            "  Allowed directories:",
            Array.from(allowedDirectoryPaths),
          );
          return {
            success: false,
            error:
              "Access denied: Cannot read files outside of the allowed directories.",
          };
        }
      }
      // --- END SECURITY CHECK ---

      const promises = filePaths.map((filePath) => fs.readFile(filePath));
      const results = await Promise.allSettled(promises);

      const data = results.map((result, index) => {
        if (result.status === "fulfilled") {
          return { success: true, data: result.value, path: filePaths[index] };
        } else {
          if (!result.reason.message?.includes("ENOENT")) {
            console.error(
              "Error reading file in batch:",
              filePaths[index],
              result.reason,
            );
          }
          return {
            success: false,
            error: result.reason.message,
            path: filePaths[index],
          };
        }
      });

      return { success: true, files: data };
    } catch (error) {
      console.error("Error in read-files-batch handler:", error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle(
    "read-files-head-batch",
    async (event, { filePaths, maxBytes }) => {
      const start = performance.now();
      try {
        if (!Array.isArray(filePaths) || filePaths.length === 0) {
          return { success: false, error: "No file paths provided" };
        }

        // --- SECURITY CHECK ---
        for (const filePath of filePaths) {
          if (!isPathAllowed(filePath)) {
            console.error(
              "SECURITY VIOLATION: Attempted to read file outside of allowed directories.",
            );
            console.error("  Requested path:", filePath);
            console.error("  Normalized path:", path.normalize(filePath));
            console.error(
              "  Allowed directories:",
              Array.from(allowedDirectoryPaths),
            );
            return {
              success: false,
              error:
                "Access denied: Cannot read files outside of the allowed directories.",
            };
          }
        }
        // --- END SECURITY CHECK ---

        const FALLBACK_HEAD_BYTES = 256 * 1024;
        const MAX_HEAD_BYTES = 2 * 1024 * 1024;
        const requestedBytes =
          typeof maxBytes === "number" ? maxBytes : FALLBACK_HEAD_BYTES;
        const safeBytes = Math.max(1, Math.min(requestedBytes, MAX_HEAD_BYTES));

        // Use Synchronous operations to bypass UV Threadpool overhead
        // This emulates the performance characteristics of PowerShell/CMD
        const results = new Array(filePaths.length);

        let totalOpenTime = 0;
        let totalReadTime = 0;

        for (let i = 0; i < filePaths.length; i++) {
          const filePath = filePaths[i];

          // Yield every 5 files to prevent Main Process freeze
          if (i > 0 && i % 5 === 0) {
            await new Promise((resolve) => setImmediate(resolve));
          }

          try {
            const t0 = performance.now();
            const fd = fsSync.openSync(filePath, "r");
            const t1 = performance.now();
            totalOpenTime += t1 - t0;

            try {
              const buffer = Buffer.allocUnsafe(safeBytes);
              // readSync returns bytesRead directly
              const bytesRead = fsSync.readSync(fd, buffer, 0, safeBytes, 0);
              const t2 = performance.now();
              totalReadTime += t2 - t1;

              results[i] = {
                status: "fulfilled",
                value: {
                  success: true,
                  data: buffer.subarray(0, bytesRead),
                  bytesRead,
                  path: filePath,
                },
              };
            } finally {
              fsSync.closeSync(fd);
            }
          } catch (error) {
            results[i] = { status: "rejected", reason: error };
          }
        }

        console.log(
          `[Main] Batch(${filePaths.length}) - Sync Open: ${totalOpenTime.toFixed(1)}ms, Sync Read: ${totalReadTime.toFixed(1)}ms`,
        );

        const data = results.map((result, index) => {
          if (result.status === "fulfilled") {
            return result.value;
          }
          if (!result.reason.message?.includes("ENOENT")) {
            console.error(
              "Error reading file head in batch:",
              filePaths[index],
              result.reason,
            );
          }
          return {
            success: false,
            error: result.reason.message,
            path: filePaths[index],
          };
        });

        const response = {
          success: true,
          files: data,
          debug: {
            totalTime: performance.now() - start,
            openTime: totalOpenTime,
            readTime: totalReadTime,
            avgPerFile: (totalOpenTime + totalReadTime) / filePaths.length,
            concurrency: 1,
          },
        };

        return response;
      } catch (error) {
        console.error("Error in read-files-head-batch handler:", error);
        return { success: false, error: error.message };
      }
    },
  );

  ipcMain.handle(
    "read-files-tail-batch",
    async (event, { filePaths, maxBytes }) => {
      try {
        if (!Array.isArray(filePaths) || filePaths.length === 0) {
          return { success: false, error: "No file paths provided" };
        }

        // --- SECURITY CHECK ---
        for (const filePath of filePaths) {
          if (!isPathAllowed(filePath)) {
            console.error(
              "SECURITY VIOLATION: Attempted to read file outside of allowed directories.",
            );
            console.error("  Requested path:", filePath);
            console.error("  Normalized path:", path.normalize(filePath));
            console.error(
              "  Allowed directories:",
              Array.from(allowedDirectoryPaths),
            );
            return {
              success: false,
              error:
                "Access denied: Cannot read files outside of the allowed directories.",
            };
          }
        }
        // --- END SECURITY CHECK ---

        const FALLBACK_TAIL_BYTES = 256 * 1024;
        const MAX_TAIL_BYTES = 2 * 1024 * 1024;
        const requestedBytes =
          typeof maxBytes === "number" ? maxBytes : FALLBACK_TAIL_BYTES;
        const safeBytes = Math.max(1, Math.min(requestedBytes, MAX_TAIL_BYTES));

        const promises = filePaths.map(async (filePath) => {
          const handle = await fs.open(filePath, "r");
          try {
            const stats = await handle.stat();
            const fileSize = stats.size ?? 0;
            const readSize = Math.min(safeBytes, fileSize);
            const start = Math.max(0, fileSize - readSize);
            const buffer = Buffer.allocUnsafe(readSize);
            const { bytesRead } = await handle.read(buffer, 0, readSize, start);
            return {
              success: true,
              data: buffer.subarray(0, bytesRead),
              bytesRead,
              path: filePath,
            };
          } finally {
            await handle.close();
          }
        });
        const results = await Promise.allSettled(promises);

        const data = results.map((result, index) => {
          if (result.status === "fulfilled") {
            return result.value;
          }
          if (!result.reason.message?.includes("ENOENT")) {
            console.error(
              "Error reading file tail in batch:",
              filePaths[index],
              result.reason,
            );
          }
          return {
            success: false,
            error: result.reason.message,
            path: filePaths[index],
          };
        });

        return { success: true, files: data };
      } catch (error) {
        console.error("Error in read-files-tail-batch handler:", error);
        return { success: false, error: error.message };
      }
    },
  );

  // Handle getting file statistics (creation date, etc.)
  ipcMain.handle("get-file-stats", async (event, filePath) => {
    try {
      if (!filePath) {
        return { success: false, error: "No file path provided" };
      }

      // --- SECURITY CHECK ---
      if (!isPathAllowed(filePath)) {
        console.error(
          "SECURITY VIOLATION: Attempted to get stats for file outside of allowed directories.",
        );
        return {
          success: false,
          error:
            "Access denied: Cannot get stats for files outside of the selected directory.",
        };
      }
      // --- END SECURITY CHECK ---

      const stats = await fs.stat(filePath);
      return {
        success: true,
        stats: {
          size: stats.size,
          birthtime: stats.birthtime,
          birthtimeMs: stats.birthtimeMs,
          mtime: stats.mtime,
          mtimeMs: stats.mtimeMs,
          ctime: stats.ctime,
          ctimeMs: stats.ctimeMs,
        },
      };
    } catch (error) {
      console.error("Error getting file stats:", error);
      return { success: false, error: error.message };
    }
  });

  // Handle path joining
  ipcMain.handle("join-paths", async (event, ...paths) => {
    try {
      if (!paths || paths.length === 0) {
        return { success: false, error: "No paths provided to join" };
      }
      // Use path.resolve to ensure we get an absolute path
      const joinedPath = path.resolve(...paths);
      return { success: true, path: joinedPath };
    } catch (error) {
      console.error("Error joining paths:", error);
      return { success: false, error: error.message };
    }
  });

  // Handle batch path joining - optimized for processing multiple paths at once
  ipcMain.handle("join-paths-batch", async (event, { basePath, fileNames }) => {
    try {
      if (!basePath) {
        return { success: false, error: "No base path provided" };
      }
      if (!Array.isArray(fileNames) || fileNames.length === 0) {
        return { success: false, error: "No file names provided" };
      }

      // Process all paths in a single call
      const paths = fileNames.map((fileName) =>
        path.resolve(basePath, fileName),
      );
      return { success: true, paths };
    } catch (error) {
      console.error("Error joining paths in batch:", error);
      return { success: false, error: error.message };
    }
  });

  // Handle writing file content
  ipcMain.handle("write-file", async (event, filePath, data) => {
    try {
      if (!filePath) {
        return { success: false, error: "No file path provided" };
      }

      if (!data) {
        return { success: false, error: "No data provided" };
      }

      // --- SECURITY CHECK ---
      // For write operations, we need to be more careful about where files can be written
      // We'll allow writing to any directory the user has selected via the directory dialog
      // This is more permissive than read operations but still controlled
      const normalizedFilePath = path.normalize(filePath);

      // Check if the target directory is within the current directory or a user-selected export directory
      // For now, we'll allow writing to any directory (since users explicitly choose export locations)
      // But we should add additional validation in the future if needed

      console.log("Writing file to:", normalizedFilePath, "Size:", data.length);

      await fs.writeFile(normalizedFilePath, data);
      return { success: true };
    } catch (error) {
      console.error("Error writing file:", error);
      return { success: false, error: error.message };
    }
  });



  ipcMain.handle("delete-file", async (event, filePath) => {
    try {
      if (!isInternalPath(filePath)) {
        console.error(
          "SECURITY VIOLATION: Attempted to delete file outside userData.",
        );
        return {
          success: false,
          error: "Access denied: Cannot delete files outside userData.",
        };
      }
      await fs.unlink(filePath);
      return { success: true };
    } catch (error) {
      if (error.code === "ENOENT") {
        return { success: true };
      }
      console.error("Error deleting file:", error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("ensure-directory", async (event, dirPath) => {
    try {
      if (!isInternalPath(dirPath)) {
        console.error(
          "SECURITY VIOLATION: Attempted to create directory outside userData.",
        );
        return {
          success: false,
          error: "Access denied: Cannot create directories outside userData.",
        };
      }
      await fs.mkdir(dirPath, { recursive: true });
      return { success: true };
    } catch (error) {
      console.error("Error ensuring directory:", error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("open-external", async (event, url) => {
    try {
      await shell.openExternal(url);
      return { success: true };
    } catch (error) {
      console.error(`[IPC] Failed to open external URL: ${url}`, error);
      return { success: false, error: error.message };
    }
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  // Stop all file watchers before quitting
  fileWatcher.stopAllWatchers();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// Error handling
process.on("uncaughtException", (error) => {
  console.error("Uncaught Exception:", error);
});

process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
});
