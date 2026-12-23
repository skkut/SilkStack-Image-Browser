/**
 * @file genericResolver.ts
 * @description Node-agnostic metadata resolution for ComfyUI graphs.
 *
 * The rule-based traversal engine only understands nodes that are declared in
 * NodeRegistry. Custom node packs add new loaders, upscalers and samplers
 * constantly; a workflow built entirely from unregistered nodes (for example
 * an upscale-only workflow with a KandinskySR loader) used to resolve nothing
 * but the VAE.
 *
 * This module walks backwards from the graph's output nodes and reads *named*
 * values by convention — an input called `model_name`/`ckpt_name`/`unet_name`
 * holds the checkpoint, `vae_name` holds the VAE, `seed`/`steps`/`cfg`/
 * `sampler_name`/`scheduler`/`denoise` hold sampling settings — so any node
 * that follows ComfyUI naming conventions resolves without a registry entry.
 *
 * It is only a fallback: fields already resolved by the registry-based engine
 * are never overwritten.
 */

import { NodeRegistry, ParserNode } from './nodeRegistry';

type Graph = Record<string, ParserNode>;

export interface GenericMetadata {
  model?: string;
  vae?: string;
  seed?: number;
  steps?: number;
  cfg?: number;
  sampler_name?: string;
  scheduler?: string;
  denoise?: number;
}

type Field = keyof GenericMetadata;

type Link = [string | number, number];

interface Candidate {
  value: string | number;
  score: number;
}

function isLinkValue(value: unknown): value is Link {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    (typeof value[0] === 'string' || typeof value[0] === 'number') &&
    typeof value[1] === 'number'
  );
}

// ── Value shape helpers ──────────────────────────────────────────────────────

const MEDIA_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|tiff?|svg|ico|mp4|mov|mkv|webm|avi|wav|mp3|flac|ogg)$/i;
const MODEL_EXT_RE = /\.(safetensors|ckpt|pt|pth|bin|gguf|sft|onnx|pb)$/i;
const NON_MODEL_VALUE_RE = /^(default|auto|none|null|true|false|random|fixed|enable|disable|baked vae|pixel_space|taesd|taesdxl|taesd3|taef1)$/i;

/** Keys that mention a different resource and must never be read as the model. */
const MODEL_KEY_EXCLUDE_RE =
  /(vae|clip|lora|control|embed|ipadapter|ip_adapter|instantid|pulid|text_encoder|style_model|style_name|esrgan|realesrgan|codeformer|gfpgan)/i;

const MODEL_KEY_STRONG_RE =
  /^(ckpt_name|checkpoint_name|checkpoint|model_name|unet_name|diffusion_model|transformer_name|base_model|model)$/i;

const MODEL_KEY_WEAK_RE =
  /(^|_)(model|ckpt|checkpoint|unet|diffusion|transformer)(_name|_file|_path)?$/i;

const VAE_KEY_RE = /(^|_)vae(_name|_file|_path|_model)?$/i;
const SEED_KEY_RE = /^(seed|seed_value|noise_seed|rand_seed|random_seed|derived_seed)$/i;
const STEPS_KEY_RE = /^(steps|num_steps|num_inference_steps|sampling_steps|iterations)$/i;
const CFG_KEY_RE = /^(cfg|cfg_scale|guidance_scale|guidance|distilled_cfg_scale)$/i;
const SAMPLER_KEY_RE = /^(sampler_name|sampler)$/i;
const SCHEDULER_KEY_RE = /^(scheduler|scheduler_name)$/i;
const DENOISE_KEY_RE = /^denoise$/i;

function nonEmptyString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || /^(none|null|undefined)$/i.test(s)) return null;
  return s;
}

function modelKeyStrength(key: string): number {
  if (MODEL_KEY_EXCLUDE_RE.test(key)) return 0;
  if (MODEL_KEY_STRONG_RE.test(key)) return 3;
  if (MODEL_KEY_WEAK_RE.test(key)) return 2;
  if (/model/i.test(key)) return 1;
  return 0;
}

function parseModelValue(raw: unknown, strength: number): string | null {
  const s = nonEmptyString(raw);
  if (!s) return null;
  if (NON_MODEL_VALUE_RE.test(s)) return null;
  if (/^(https?:)?\/\//i.test(s)) return null;
  if (MEDIA_EXT_RE.test(s)) return null;
  if (MODEL_EXT_RE.test(s)) return s;
  // Strongly-named keys (ckpt_name/model_name/…) may be extension-less in
  // custom nodes; weaker `*model*` keys require a recognisable model file.
  if (strength >= 3) return s;
  return null;
}

function parseVaeValue(raw: unknown): string | null {
  const s = nonEmptyString(raw);
  if (!s) return null;
  if (/^(true|false)$/i.test(s)) return null;
  if (/^(https?:)?\/\//i.test(s)) return null;
  if (MEDIA_EXT_RE.test(s)) return null;
  return s;
}

function parseSeedValue(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : null;
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (/^0x[0-9a-f]+$/i.test(s)) {
      const n = parseInt(s, 16);
      return Number.isFinite(n) ? n : null;
    }
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      return Number.isFinite(n) && n >= 0 ? n : null;
    }
  }
  return null;
}

function parseStepsValue(raw: unknown): number | null {
  const n =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^\d+$/.test(raw.trim())
        ? Number(raw.trim())
        : NaN;
  if (!Number.isFinite(n)) return null;
  const i = Math.trunc(n);
  return i > 0 && i === n ? i : null;
}

function parseFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseCfgValue(raw: unknown): number | null {
  const n = parseFiniteNumber(raw);
  return n !== null && n >= 0 ? n : null;
}

function parseDenoiseValue(raw: unknown): number | null {
  const n = parseFiniteNumber(raw);
  return n !== null && n >= 0 ? n : null;
}

interface FieldRule {
  field: Field;
  keyStrength: (key: string) => number;
  parse: (raw: unknown, strength: number) => string | number | null;
}

const FIELD_RULES: FieldRule[] = [
  { field: 'model', keyStrength: modelKeyStrength, parse: parseModelValue },
  { field: 'vae', keyStrength: (k) => (VAE_KEY_RE.test(k) ? 3 : 0), parse: parseVaeValue },
  { field: 'seed', keyStrength: (k) => (SEED_KEY_RE.test(k) ? 3 : 0), parse: parseSeedValue },
  { field: 'steps', keyStrength: (k) => (STEPS_KEY_RE.test(k) ? 3 : 0), parse: parseStepsValue },
  { field: 'cfg', keyStrength: (k) => (CFG_KEY_RE.test(k) ? 3 : 0), parse: parseCfgValue },
  {
    field: 'sampler_name',
    keyStrength: (k) => (SAMPLER_KEY_RE.test(k) ? 3 : 0),
    parse: (raw) => nonEmptyString(raw),
  },
  {
    field: 'scheduler',
    keyStrength: (k) => (SCHEDULER_KEY_RE.test(k) ? 3 : 0),
    parse: (raw) => nonEmptyString(raw),
  },
  { field: 'denoise', keyStrength: (k) => (DENOISE_KEY_RE.test(k) ? 3 : 0), parse: parseDenoiseValue },
];

// ── Output-root detection ────────────────────────────────────────────────────

/**
 * Nodes whose output is what the image was saved from. Registered SINKs are
 * authoritative; unknown save/export/preview nodes are recognised by name.
 * When the graph has none (e.g. workflow-only export without a save node),
 * fall back to graph leaves — nodes nothing consumes.
 */
function findOutputRoots(graph: Graph): string[] {
  const consumed = new Set<string>();
  for (const node of Object.values(graph)) {
    for (const value of Object.values(node.inputs || {})) {
      if (isLinkValue(value)) consumed.add(String(value[0]));
    }
  }

  const roots: string[] = [];
  for (const [id, node] of Object.entries(graph)) {
    if (!node.class_type || node.mode === 2 || node.mode === 4) continue;
    const def = NodeRegistry[node.class_type];
    const isRegisteredSink = !!def?.roles.includes('SINK');
    const isSaveLike = /save|export|preview|output|write/i.test(node.class_type);
    if (isRegisteredSink || isSaveLike) {
      roots.push(id);
    }
  }
  if (roots.length > 0) return roots;

  for (const [id, node] of Object.entries(graph)) {
    if (!node.class_type || node.mode === 2 || node.mode === 4) continue;
    if (/note|comment/i.test(node.class_type)) continue;
    if (!consumed.has(id)) roots.push(id);
  }
  return roots;
}

/**
 * Walks upstream from the output roots and reads named values from every
 * node reached. Closer nodes score higher; stronger key names score higher
 * than generic `*model*` ones.
 */
export function extractGenericMetadata(graph: Graph): GenericMetadata {
  const roots = findOutputRoots(graph);
  if (roots.length === 0) return {};

  const best = new Map<Field, Candidate>();
  const visited = new Set<string>();
  const queue: Array<{ id: string; depth: number }> = roots.map((id) => ({ id, depth: 0 }));

  while (queue.length > 0) {
    const { id, depth } = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);

    const node = graph[id];
    if (!node || !node.class_type) continue;
    if (/note|comment/i.test(node.class_type)) continue;

    const silenced = node.mode === 2 || node.mode === 4;
    if (!silenced) {
      const namedValues: Array<[string, unknown]> = [];

      // Execution prompt inputs are flat and named. Skip links — their
      // values live on the source node, which the walk visits next.
      for (const [key, value] of Object.entries(node.inputs || {})) {
        if (!isLinkValue(value)) namedValues.push([key, value]);
      }

      // Newer ComfyUI frontends also mirror widget values by name in the UI
      // workflow (widgets_values_named), which names unknown nodes' widgets.
      if (node.widgets_values_named && typeof node.widgets_values_named === 'object') {
        for (const [key, value] of Object.entries(node.widgets_values_named)) {
          namedValues.push([key, value]);
        }
      }

      // Registered nodes in UI-only workflows: recover widget names through
      // the registry's widget_order.
      const def = NodeRegistry[node.class_type];
      if (def?.widget_order && Array.isArray(node.widgets_values)) {
        node.widgets_values.forEach((value, index) => {
          const key = def.widget_order![index];
          if (key && key !== '__unknown__') namedValues.push([key, value]);
        });
      }

      for (const [key, raw] of namedValues) {
        for (const rule of FIELD_RULES) {
          const strength = rule.keyStrength(key);
          if (strength <= 0) continue;
          const parsed = rule.parse(raw, strength);
          if (parsed === null || parsed === undefined) continue;
          const score = strength * 100 - depth;
          const previous = best.get(rule.field);
          if (!previous || score > previous.score) {
            best.set(rule.field, { value: parsed, score });
          }
        }
      }
    }

    // Follow links upstream even through bypassed/silenced nodes: a bypassed
    // node still connects its inputs to its outputs.
    for (const value of Object.values(node.inputs || {})) {
      if (!isLinkValue(value)) continue;
      const nextId = String(value[0]);
      if (!visited.has(nextId) && graph[nextId]) {
        queue.push({ id: nextId, depth: depth + 1 });
      }
    }
  }

  const result: GenericMetadata = {};
  for (const [field, candidate] of best) {
    (result as Record<string, unknown>)[field] = candidate.value;
  }
  return result;
}
