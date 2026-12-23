import { describe, it, expect } from 'vitest';
import { parseWebPMetadata } from '../services/parsers/binaryParsers';
import { parseComfyUIMetadataEnhanced, resolvePromptFromGraph } from '../services/parsers/comfyUIParser';

/**
 * Regression tests for:
 *
 * 1. WebP EXIF layouts where the save node does not use the
 *    Make=workflow / Model=prompt mapping (e.g. SaveCompressedWeppy writes
 *    ImageDescription=workflow and Make=prompt). Payloads must be routed by
 *    their own `workflow:` / `prompt:` prefix, not by tag number.
 *
 * 2. Node-agnostic metadata resolution: an upscale-only workflow made of
 *    unregistered custom nodes (KandinskySRModelLoader, KandinskySRUpscale,
 *    SaveCompressedWeppy, VHS_LoadImagePath) must still resolve the model and
 *    VAE by reading named inputs from the graph.
 */

// ── Builders ────────────────────────────────────────────────────────────────

function buildTiff(tags: Array<{ tag: number; value: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const encoded = tags.map(({ tag, value }) => ({ tag, raw: encoder.encode(value + '\0') }));
  const ifdSize = 2 + encoded.length * 12 + 4;
  const dataOffset = 8 + ifdSize;
  const total = dataOffset + encoded.reduce((sum, entry) => sum + entry.raw.length, 0);
  const tiff = new Uint8Array(total);
  const dv = new DataView(tiff.buffer);
  tiff[0] = 0x4d;
  tiff[1] = 0x4d; // MM — big-endian
  dv.setUint16(2, 0x002a, false);
  dv.setUint32(4, 8, false); // IFD0 offset
  dv.setUint16(8, encoded.length, false);

  let entryOffset = 10;
  let dataOffsetCursor = dataOffset;
  for (const { tag, raw } of encoded) {
    dv.setUint16(entryOffset, tag, false);
    dv.setUint16(entryOffset + 2, 2, false); // ASCII
    dv.setUint32(entryOffset + 4, raw.length, false);
    dv.setUint32(entryOffset + 8, dataOffsetCursor, false);
    tiff.set(raw, dataOffsetCursor);
    dataOffsetCursor += raw.length;
    entryOffset += 12;
  }
  dv.setUint32(entryOffset, 0, false); // next IFD
  return tiff;
}

function buildWebP(tiff: Uint8Array): ArrayBuffer {
  const exif = new Uint8Array(6 + tiff.length);
  exif.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 0); // "Exif\0\0"
  exif.set(tiff, 6);
  const total = 12 + 8 + exif.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  dv.setUint32(4, total - 8, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  out.set([0x45, 0x58, 0x49, 0x46], 12); // EXIF
  dv.setUint32(16, exif.length, true);
  out.set(exif, 20);
  return out.buffer as ArrayBuffer;
}

// ── Fixtures ────────────────────────────────────────────────────────────────

const UPSCALE_API_PROMPT = {
  '2': {
    class_type: 'KandinskySRModelLoader',
    inputs: { model_name: 'kandinsky_imagesr_2.0.safetensors', weight_dtype: 'default' },
  },
  '3': { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
  '4': {
    class_type: 'KandinskySRUpscale',
    inputs: {
      upscale_factor: '4',
      creativity: 4,
      overlap: 0.25,
      tile_batch_size: 1,
      sr_model: ['2', 0],
      vae: ['3', 0],
      image: ['8', 0],
    },
  },
  '5': { class_type: 'SaveImage', inputs: { filename_prefix: 'KandinskySR', images: ['4', 0] } },
  '7': {
    class_type: 'SaveCompressedWeppy',
    inputs: {
      filename_prefix: 'ComfyUI_Weppy',
      quality: 80,
      lossless: false,
      filename_template: '%p_%r',
      images: ['5', 0],
    },
  },
  '8': {
    class_type: 'VHS_LoadImagePath',
    inputs: { image: 'C:\\Pictures\\source.webp', custom_width: 0, custom_height: 0 },
  },
};

const UPSCALE_UI_WORKFLOW = {
  nodes: [
    {
      id: 2,
      type: 'KandinskySRModelLoader',
      mode: 0,
      inputs: [],
      outputs: [{ name: 'sr_model', type: 'KANDINSKY_SR_MODEL', links: [1] }],
      widgets_values: ['kandinsky_imagesr_2.0.safetensors', 'default'],
      widgets_values_named: { model_name: 'kandinsky_imagesr_2.0.safetensors', weight_dtype: 'default' },
    },
    {
      id: 3,
      type: 'VAELoader',
      mode: 0,
      inputs: [],
      outputs: [{ name: 'VAE', type: 'VAE', links: [2] }],
      widgets_values: ['ae.safetensors'],
      widgets_values_named: { vae_name: 'ae.safetensors' },
    },
    {
      id: 4,
      type: 'KandinskySRUpscale',
      mode: 0,
      inputs: [
        { name: 'sr_model', type: 'KANDINSKY_SR_MODEL', link: 1 },
        { name: 'vae', type: 'VAE', link: 2 },
        { name: 'image', type: 'IMAGE', link: null },
      ],
      outputs: [{ name: 'IMAGE', type: 'IMAGE', links: [4] }],
      widgets_values: ['4', 4, 0.25, 1],
      widgets_values_named: { upscale_factor: '4', creativity: 4, overlap: 0.25, tile_batch_size: 1 },
    },
    {
      id: 7,
      type: 'SaveCompressedWeppy',
      mode: 0,
      inputs: [{ name: 'images', type: 'IMAGE', link: 4 }],
      outputs: [],
      widgets_values: ['ComfyUI_Weppy', 80, false, '%p_%r'],
      widgets_values_named: {
        filename_prefix: 'ComfyUI_Weppy',
        quality: 80,
        lossless: false,
        filename_template: '%p_%r',
      },
    },
  ],
  links: [
    [1, 2, 0, 4, 0, 'KANDINSKY_SR_MODEL'],
    [2, 3, 0, 4, 1, 'VAE'],
    [4, 4, 0, 7, 0, 'IMAGE'],
  ],
};

// ── Tests ───────────────────────────────────────────────────────────────────

describe('WebP EXIF layouts (ComfyUI save nodes)', () => {
  it('routes ImageDescription=workflow / Make=prompt by payload prefix', async () => {
    const tiff = buildTiff([
      { tag: 0x010e, value: 'workflow:' + JSON.stringify(UPSCALE_UI_WORKFLOW) },
      { tag: 0x010f, value: 'prompt:' + JSON.stringify(UPSCALE_API_PROMPT) },
    ]);
    const meta = await parseWebPMetadata(buildWebP(tiff));

    expect(meta).not.toBeNull();
    expect((meta as any).workflow?.nodes).toHaveLength(4);
    expect((meta as any).prompt?.['2']?.class_type).toBe('KandinskySRModelLoader');
  });

  it('still supports the SaveWebP Make=workflow / Model=prompt layout', async () => {
    const tiff = buildTiff([
      { tag: 0x010f, value: 'workflow:' + JSON.stringify(UPSCALE_UI_WORKFLOW) },
      { tag: 0x0110, value: 'prompt:' + JSON.stringify(UPSCALE_API_PROMPT) },
    ]);
    const meta = await parseWebPMetadata(buildWebP(tiff));

    expect(meta).not.toBeNull();
    expect((meta as any).workflow?.nodes).toHaveLength(4);
    expect((meta as any).prompt?.['2']?.class_type).toBe('KandinskySRModelLoader');
  });
});

describe('Generic node-agnostic metadata resolution', () => {
  it('resolves model and VAE through unregistered upscale nodes', () => {
    const result = resolvePromptFromGraph(UPSCALE_UI_WORKFLOW, UPSCALE_API_PROMPT);

    expect(result.model).toBe('kandinsky_imagesr_2.0.safetensors');
    expect(result.vae).toBe('ae.safetensors');
    // No generation prompt and no sampler exist in an upscale-only workflow.
    expect(result.prompt || '').toBe('');
    expect(result.negativePrompt || '').toBe('');
    // The image path and SaveCompressedWeppy's `quality: 80` must not be
    // mistaken for the model or the seed.
    expect(result.seed).toBeNull();
    expect(result.steps == null).toBe(true);
  });

  it('flows through the full WebP → ComfyUI pipeline', async () => {
    const tiff = buildTiff([
      { tag: 0x010e, value: 'workflow:' + JSON.stringify(UPSCALE_UI_WORKFLOW) },
      { tag: 0x010f, value: 'prompt:' + JSON.stringify(UPSCALE_API_PROMPT) },
    ]);
    const meta = await parseWebPMetadata(buildWebP(tiff));
    const result = await parseComfyUIMetadataEnhanced(meta!);

    expect(result.model).toBe('kandinsky_imagesr_2.0.safetensors');
    expect(result.vae).toBe('ae.safetensors');
  });

  it('resolves sampling settings from an unregistered sampler by input name', () => {
    const prompt = {
      '1': {
        class_type: 'MysterySampler',
        inputs: {
          seed: 1234,
          steps: 28,
          cfg: 4.5,
          sampler_name: 'euler',
          scheduler: 'normal',
          denoise: 0.7,
          model: ['2', 0],
          vae: ['3', 0],
        },
      },
      '2': { class_type: 'MysteryModelLoader', inputs: { model_name: 'mystery_v2.safetensors' } },
      '3': { class_type: 'MysteryVaeLoader', inputs: { vae_name: 'mystery_vae.safetensors' } },
      '4': { class_type: 'MysterySave', inputs: { images: ['1', 0] } },
    };

    const result = resolvePromptFromGraph(undefined, prompt as any);

    expect(result.model).toBe('mystery_v2.safetensors');
    expect(result.vae).toBe('mystery_vae.safetensors');
    expect(result.seed).toBe(1234);
    expect(result.steps).toBe(28);
    expect(result.cfg).toBe(4.5);
    expect(result.sampler_name).toBe('euler');
    expect(result.scheduler).toBe('normal');
    expect(result.denoise).toBe(0.7);
  });

  it('resolves from a UI-only workflow using widgets_values_named', () => {
    const result = resolvePromptFromGraph(UPSCALE_UI_WORKFLOW, undefined);

    expect(result.model).toBe('kandinsky_imagesr_2.0.safetensors');
    expect(result.vae).toBe('ae.safetensors');
  });
});
