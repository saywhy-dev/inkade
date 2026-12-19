import {
  matchClipperTrigger,
  type ClipperTemplate,
  type ClipperTemplateTrigger,
} from "@inkade/core/clipper-lite";

const TRIGGER_SPECIFICITY_WEIGHT: Readonly<Record<ClipperTemplateTrigger["type"], number>> = {
  regex: 40,
  "schema-type": 30,
  glob: 20,
  "url-prefix": 10,
};

/**
 * Selects the highest-scoring enabled clipping template for the current URL and schema.org types,
 * falling back to the first trigger-less template (or highest priority) when no trigger matches.
 */
export function matchTemplateForPage(
  templates: readonly ClipperTemplate[],
  context: { readonly url: string; readonly schemaTypes?: readonly string[] | undefined },
): { readonly template: ClipperTemplate | null; readonly autoMatched: boolean } {
  const enabled = templates.filter((t) => t.enabled);
  if (enabled.length === 0) return { template: null, autoMatched: false };

  let bestMatch: { template: ClipperTemplate; score: number } | null = null;
  for (const tpl of enabled) {
    if (tpl.triggers.length === 0) continue;
    let maxTriggerWeight = -1;
    for (const trigger of tpl.triggers) {
      if (matchClipperTrigger(trigger, context)) {
        maxTriggerWeight = Math.max(maxTriggerWeight, TRIGGER_SPECIFICITY_WEIGHT[trigger.type] ?? 10);
      }
    }
    if (maxTriggerWeight >= 0) {
      const score = tpl.priority * 100 + maxTriggerWeight;
      if (!bestMatch || score > bestMatch.score) {
        bestMatch = { template: tpl, score };
      }
    }
  }

  if (bestMatch) {
    return { template: bestMatch.template, autoMatched: true };
  }

  const fallback =
    enabled.find((t) => t.triggers.length === 0) ??
    [...enabled].sort((a, b) => b.priority - a.priority)[0] ??
    null;

  return { template: fallback, autoMatched: false };
}
