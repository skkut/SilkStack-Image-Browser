/**
 * @file promptGuards.ts
 * @description Shared guards that keep system/instruction prompts out of the
 * positive-prompt extraction path.
 *
 * Workflows with an LLM prompt enhancer (e.g. TextGenerate / TextGenerateV2)
 * carry two strings: the user's image prompt and a long `system_prompt`
 * instruction block ("You are an expert prompt engineer…"). The instruction
 * block is often much longer than the real prompt, so any "longest string
 * wins" fallback would pick it — and unknown-node traversal could follow the
 * `system_prompt` link directly if that key happened to come first.
 */

export const SYSTEM_PROMPT_INPUT_RE =
  /(system.*(prompt|message|instruction)|(prompt|message|instruction).*system|^system$|^sys_prompt$|^instructions?$|^developer(_prompt|_message|_instructions?)?$)/i;

/** True for input names that carry instructions, not the image prompt. */
export function isSystemPromptInputName(name: string): boolean {
  return typeof name === 'string' && SYSTEM_PROMPT_INPUT_RE.test(name);
}

/**
 * True for a node that is itself a system/instruction prompt source. Checks
 * the user-visible title ("Text String (System Prompt)") and the class name;
 * it intentionally does NOT inspect inputs — a generator node that has both
 * `prompt` and `system_prompt` inputs is not a system-prompt node, only its
 * `system_prompt` source is.
 */
export function isSystemPromptNode(
  node: { title?: string; class_type?: string } | null | undefined,
): boolean {
  if (!node) return false;
  if (typeof node.title === 'string' &&
      (/(system|developer)\s*(prompt|message|instruction)/i.test(node.title) ||
       /system\s*prompt/i.test(node.title))) {
    return true;
  }
  return typeof node.class_type === 'string' && /system_?prompt/i.test(node.class_type);
}
