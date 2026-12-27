import { describe, it, expect } from 'vitest';
import { resolvePromptFromGraph } from '../services/parsers/comfyUIParser';

/**
 * Regression tests for system-prompt exclusion (2026-12-24).
 *
 * Workflows with an LLM prompt enhancer (TextGenerate / TextGenerateV2) carry
 * both the user's image prompt and a long `system_prompt` instruction block.
 * That block must never be extracted as the positive prompt, whether the
 * resolver walks through the enhancer node or falls back to the whole-graph
 * scanners.
 */

const SYSTEM_PROMPT =
  'You are an expert prompt engineer for text-to-image models. Expand the user prompt into a detailed paragraph. ' +
  'Follow these rules strictly: preserve subjects, preserve medium, output only the prompt.';
const USER_PROMPT = 'a lone rider on a brown horse at a flooded river';

describe('ComfyUI system-prompt guard', () => {
  it('follows the enhancer prompt input, not its system_prompt input', () => {
    const workflow = {
      nodes: [
        {
          id: 1,
          type: 'KSampler',
          mode: 0,
          inputs: [
            { name: 'model', type: 'MODEL', link: null },
            { name: 'positive', type: 'CONDITIONING', link: 1 },
            { name: 'negative', type: 'CONDITIONING', link: null },
            { name: 'latent_image', type: 'LATENT', link: null },
          ],
          outputs: [],
          widgets_values: [1, 'fixed', 20, 8, 'euler', 'normal', 1],
        },
        {
          id: 2,
          type: 'CLIPTextEncode',
          mode: 0,
          inputs: [
            { name: 'text', type: 'STRING', link: 2 },
            { name: 'clip', type: 'CLIP', link: null },
          ],
          outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [1] }],
          widgets_values: ['stale template prompt'],
        },
        {
          id: 3,
          type: 'TextGenerateV2',
          mode: 0,
          inputs: [
            { name: 'prompt', type: 'STRING', link: 3 },
            { name: 'system_prompt', type: 'STRING', link: 4 },
          ],
          outputs: [{ name: 'STRING', type: 'STRING', links: [2] }],
          widgets_values: [],
        },
        {
          id: 4,
          type: 'PrimitiveStringMultiline',
          mode: 0,
          title: 'Text String (System Prompt)',
          inputs: [],
          outputs: [{ name: 'STRING', type: 'STRING', links: [4] }],
          widgets_values: [SYSTEM_PROMPT],
        },
        {
          id: 5,
          type: 'PrimitiveStringMultiline',
          mode: 0,
          title: 'Positive Prompt',
          inputs: [],
          outputs: [{ name: 'STRING', type: 'STRING', links: [3] }],
          widgets_values: [USER_PROMPT],
        },
      ],
      links: [
        // Deliberately wire system_prompt before prompt to prove order does
        // not matter — the system input must be skipped either way.
        [4, 4, 0, 3, 1, 'STRING'],
        [3, 5, 0, 3, 0, 'STRING'],
        [2, 3, 0, 2, 0, 'STRING'],
        [1, 2, 0, 1, 1, 'CONDITIONING'],
      ],
    };

    const result = resolvePromptFromGraph(workflow, undefined);

    expect(result.prompt).toBe(USER_PROMPT);
    expect(result.prompt).not.toContain('expert prompt engineer');
  });

  it('never returns a system_prompt link when the enhancer has no prompt link', () => {
    const workflow = {
      nodes: [
        {
          id: 1,
          type: 'KSampler',
          mode: 0,
          inputs: [
            { name: 'model', type: 'MODEL', link: null },
            { name: 'positive', type: 'CONDITIONING', link: 1 },
            { name: 'negative', type: 'CONDITIONING', link: null },
            { name: 'latent_image', type: 'LATENT', link: null },
          ],
          outputs: [],
          widgets_values: [1, 'fixed', 20, 8, 'euler', 'normal', 1],
        },
        {
          id: 2,
          type: 'CLIPTextEncode',
          mode: 0,
          inputs: [
            { name: 'text', type: 'STRING', link: 2 },
            { name: 'clip', type: 'CLIP', link: null },
          ],
          outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [1] }],
          widgets_values: ['fallback widget text'],
        },
        {
          id: 3,
          type: 'TextGenerateV2',
          mode: 0,
          inputs: [{ name: 'system_prompt', type: 'STRING', link: 4 }],
          outputs: [{ name: 'STRING', type: 'STRING', links: [2] }],
          widgets_values: [],
        },
        {
          id: 4,
          type: 'PrimitiveStringMultiline',
          mode: 0,
          title: 'Text String (System Prompt)',
          inputs: [],
          outputs: [{ name: 'STRING', type: 'STRING', links: [4] }],
          widgets_values: [SYSTEM_PROMPT],
        },
      ],
      links: [
        [4, 4, 0, 3, 0, 'STRING'],
        [2, 3, 0, 2, 0, 'STRING'],
        [1, 2, 0, 1, 1, 'CONDITIONING'],
      ],
    };

    const result = resolvePromptFromGraph(workflow, undefined);

    expect(result.prompt).not.toBe(SYSTEM_PROMPT);
    expect(result.prompt).not.toContain('expert prompt engineer');
  });

  it('excludes the system prompt node from the global fallback scanner by link source', () => {
    // No terminal SINK, so standard traversal returns nothing and the global
    // fallback scans text sources. The system prompt node has no title — it
    // is identified because an input named system_prompt links to it.
    const workflow = {
      nodes: [
        {
          id: 210,
          type: 'PrimitiveStringMultiline',
          mode: 0,
          inputs: [],
          outputs: [{ name: 'STRING', type: 'STRING', links: [1] }],
          widgets_values: [SYSTEM_PROMPT],
        },
        {
          id: 227,
          type: 'PrimitiveStringMultiline',
          mode: 0,
          title: 'Positive Prompt',
          inputs: [],
          outputs: [],
          widgets_values: [USER_PROMPT],
        },
        {
          id: 267,
          type: 'TextGenerateV2',
          mode: 0,
          inputs: [{ name: 'system_prompt', type: 'STRING', link: 1 }],
          outputs: [],
          widgets_values: [],
        },
      ],
      links: [[1, 210, 0, 267, 0, 'STRING']],
    };

    const result = resolvePromptFromGraph(workflow, undefined);

    expect(result.prompt).toBe(USER_PROMPT);
    expect(result._telemetry.warnings.join(' ')).toContain('global graph fallback');
  });

  it('excludes the system prompt node from the global fallback scanner by title', () => {
    const workflow = {
      nodes: [
        {
          id: 210,
          type: 'PrimitiveStringMultiline',
          mode: 0,
          title: 'Text String (System Prompt)',
          inputs: [],
          outputs: [],
          widgets_values: [SYSTEM_PROMPT],
        },
        {
          id: 227,
          type: 'PrimitiveStringMultiline',
          mode: 0,
          title: 'Positive Prompt',
          inputs: [],
          outputs: [],
          widgets_values: [USER_PROMPT],
        },
      ],
      links: [],
    };

    const result = resolvePromptFromGraph(workflow, undefined);

    expect(result.prompt).toBe(USER_PROMPT);
    expect(result._telemetry.warnings.join(' ')).toContain('global graph fallback');
  });

  it('skips system_prompt inputs in the deep topological reconstructor', () => {
    const workflow = {
      nodes: [
        {
          id: 1,
          type: 'KSampler',
          mode: 0,
          inputs: [
            { name: 'model', type: 'MODEL', link: null },
            { name: 'positive', type: 'CONDITIONING', link: 1 },
            { name: 'negative', type: 'CONDITIONING', link: null },
            { name: 'latent_image', type: 'LATENT', link: null },
          ],
          outputs: [],
          widgets_values: [1, 'fixed', 20, 8, 'euler', 'normal', 1],
        },
        {
          id: 2,
          type: 'UnknownConditioner',
          mode: 0,
          inputs: [
            { name: 'prompt', type: 'STRING', link: null },
            { name: 'system_prompt', type: 'STRING', link: null },
          ],
          outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [1] }],
          widgets_values: [],
        },
      ],
      links: [[1, 2, 0, 1, 1, 'CONDITIONING']],
    };
    // Direct values (not links) on an unknown node: standard traversal and
    // the global widget scanner see nothing, so the last-resort topological
    // walker harvests the node's input strings.
    (workflow.nodes[1].inputs[0] as any).value = USER_PROMPT;
    (workflow.nodes[1].inputs[1] as any).value = SYSTEM_PROMPT;
    // Seed the direct values into the graph the way an API prompt would.
    // Workflow-only links resolution ignores non-link entries, so pass a
    // prompt half for the direct inputs while keeping the workflow links.
    const prompt = {
      '1': {
        class_type: 'KSampler',
        inputs: {
          seed: 1, steps: 20, cfg: 8, sampler_name: 'euler', scheduler: 'normal', denoise: 1,
          positive: ['2', 0],
        },
      },
      '2': {
        class_type: 'UnknownConditioner',
        inputs: {
          prompt: USER_PROMPT,
          system_prompt: SYSTEM_PROMPT,
        },
      },
    };

    const result = resolvePromptFromGraph(workflow, prompt);

    expect(result.prompt).toBe(USER_PROMPT);
    expect(result.prompt).not.toContain('expert prompt engineer');
    expect(result._telemetry.warnings.join(' ')).toContain('deep topological reconstructor');
  });
});
