import type { TagModelCapability } from '../services/semanticSearchEngine';

/**
 * Display helpers for TagModelOption.capabilities (mirrored from
 * ai-intelligence's TagModelCapability). Capabilities are advisory badges in
 * the pickers and the gate for vision-only functions: only a model declaring
 * 'vision' may run image → text generation.
 */

export const TAG_MODEL_CAPABILITY_LABELS: Record<string, string> = {
  vision: 'Vision',
};

/** Human labels for a model's capabilities (unknown values pass through). */
export function tagModelCapabilityLabels(capabilities?: readonly string[]): string[] {
  return (capabilities ?? []).map((cap) => TAG_MODEL_CAPABILITY_LABELS[cap] ?? cap);
}

/** True when a capability list includes vision. */
export function hasVisionCapability(capabilities?: readonly string[]): boolean {
  return Boolean(capabilities?.includes('vision' as TagModelCapability));
}

/** "Vision, Audio" for capable models; "Text only" otherwise. */
export function formatTagModelCapabilities(capabilities?: readonly string[]): string {
  const labels = tagModelCapabilityLabels(capabilities);
  return labels.length > 0 ? labels.join(', ') : 'Text only';
}

/** Option label used in every model picker: `Label · ~X GB [· Capability]`. */
export function formatTagModelOptionLabel(option: {
  label: string;
  vram: string;
  capabilities?: readonly string[];
}): string {
  const caps = tagModelCapabilityLabels(option.capabilities);
  return `${option.label} · ${option.vram}${caps.length > 0 ? ` · ${caps.join(', ')}` : ''}`;
}
