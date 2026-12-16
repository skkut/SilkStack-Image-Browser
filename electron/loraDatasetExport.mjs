// Standard LoRA training dataset export for Albums captions.
//
// Layout written into the chosen folder: one image file per captioned entry,
// copied as-is under its original (sanitised) name, plus a same-stem `.txt`
// caption file next to it — the layout kohya_ss / OneTrainer / ComfyUI LoRA
// trainers read directly. Stems are de-duplicated across the export and
// checked against existing files so nothing is overwritten and no two images
// share a caption filename (e.g. a.png + a.jpg would otherwise both claim
// a.txt).

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

// eslint-disable-next-line no-control-regex
const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Make one path segment safe on Windows/macOS/Linux without changing its identity. */
export function sanitizeFileName(name, fallback = "image") {
  const raw = typeof name === "string" ? name : "";
  let base = raw.split(/[\\/]/).pop() ?? "";
  base = base.replace(INVALID_FILENAME_CHARS, "_").trim();
  // Windows strips trailing dots/spaces from filenames.
  base = base.replace(/[. ]+$/g, "");
  if (!base || base === "." || base === "..") base = fallback;
  if (WINDOWS_RESERVED.test(base)) base = `_${base}`;
  return base;
}

/**
 * Copy each item's image + write its caption sidecar into `directory`.
 * Returns `{ exported, errors }`; per-item failures are reported but do not
 * abort the rest of the export, and the destination is never overwritten.
 */
export async function exportLoraDatasetToDirectory(directory, items) {
  const errors = [];
  let exported = 0;
  await fsp.mkdir(directory, { recursive: true });
  const usedStems = new Set();

  for (const item of Array.isArray(items) ? items : []) {
    const sourcePath = typeof item?.sourcePath === "string" ? item.sourcePath : "";
    const caption = typeof item?.caption === "string" ? item.caption.trim() : "";
    const requestedName =
      typeof item?.fileName === "string" && item.fileName.trim()
        ? item.fileName
        : path.basename(sourcePath || "image");
    const label = sanitizeFileName(requestedName);
    if (!sourcePath) {
      errors.push(`${label}: missing source path — skipped`);
      continue;
    }
    if (!caption) {
      errors.push(`${label}: empty caption — skipped`);
      continue;
    }
    try {
      const stat = await fsp.stat(sourcePath);
      if (!stat.isFile()) {
        errors.push(`${label}: not a file — skipped`);
        continue;
      }
      const safeName = sanitizeFileName(requestedName || path.basename(sourcePath));
      const parsed = path.parse(safeName);
      const stemBase = parsed.name || "image";
      const ext = parsed.ext || path.extname(sourcePath) || "";
      let attempt = 1;
      let stem = stemBase;
      while (
        usedStems.has(stem.toLowerCase()) ||
        fs.existsSync(path.join(directory, `${stem}${ext}`)) ||
        fs.existsSync(path.join(directory, `${stem}.txt`))
      ) {
        attempt += 1;
        stem = `${stemBase}-${attempt}`;
      }
      usedStems.add(stem.toLowerCase());
      const targetImage = path.join(directory, `${stem}${ext}`);
      const targetCaption = path.join(directory, `${stem}.txt`);
      await fsp.copyFile(sourcePath, targetImage);
      await fsp.writeFile(targetCaption, caption, "utf8");
      exported += 1;
    } catch (error) {
      errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return { exported, errors };
}
