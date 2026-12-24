import { describe, it, expect } from 'vitest';
import { resolvePromptFromGraph } from '../services/parsers/comfyUIParser';

/**
 * Regression test for link target-slot resolution (2026-12-24).
 *
 * ComfyUI assigns `target_slot` against the node's OWN `inputs` array. The
 * parser used to resolve the slot name from NodeRegistry first, which
 * describes the node type in a different order for CLIPTextEncode:
 *
 *   workflow node inputs:  [text (slot 0), clip (slot 1)]
 *   NodeRegistry inputs:   { clip (slot 0), text (slot 1) }
 *
 * A clip link targeting slot 1 was therefore written onto `text`, wiping out
 * the real prompt link and leaving the CLIPTextEncode widget default as the
 * extracted prompt. This is especially visible when a subgraph flattens
 * bypassed switch links back onto the text input.
 */
describe('ComfyUI link target-slot resolution', () => {
  const workflow = {
    nodes: [
      {
        id: 1,
        type: 'KSampler',
        mode: 0,
        inputs: [
          { name: 'model', type: 'MODEL', link: null },
          { name: 'positive', type: 'CONDITIONING', link: 2 },
          { name: 'negative', type: 'CONDITIONING', link: null },
          { name: 'latent_image', type: 'LATENT', link: null },
        ],
        outputs: [],
        widgets_values: [1, 'fixed', 20, 8, 'euler', 'normal', 1],
      },
      {
        id: 5,
        type: 'CLIPTextEncode',
        mode: 0,
        inputs: [
          { name: 'text', type: 'STRING', link: 1 },
          { name: 'clip', type: 'CLIP', link: 3 },
        ],
        outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [2] }],
        widgets_values: ['stale template prompt'],
      },
      {
        id: 10,
        type: 'PrimitiveStringMultiline',
        mode: 0,
        inputs: [],
        outputs: [{ name: 'STRING', type: 'STRING', links: [1] }],
        widgets_values: ['the real prompt from the primitive node'],
      },
      {
        id: 11,
        type: 'CheckpointLoaderSimple',
        mode: 0,
        inputs: [],
        outputs: [{ name: 'CLIP', type: 'CLIP', links: [3] }],
        widgets_values: ['model.safetensors'],
      },
    ],
    links: [
      [1, 10, 0, 5, 0, 'STRING'], // text -> CLIPTextEncode slot 0
      [2, 5, 0, 1, 1, 'CONDITIONING'], // positive -> KSampler slot 1
      [3, 11, 1, 5, 1, 'CLIP'], // clip -> CLIPTextEncode slot 1
    ],
  };

  it('uses the node input order, not the registry input order', () => {
    const result = resolvePromptFromGraph(workflow, undefined);

    expect(result.prompt).toBe('the real prompt from the primitive node');
    expect(result.prompt).not.toBe('stale template prompt');
  });
});
