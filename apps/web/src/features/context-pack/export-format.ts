import type { ContextPackAdhocPromptPreset } from "@inkade/core";
import type { InkadeTranslationSchema, useInkadeTranslation } from "@inkade/i18n";
import { CONTEXT_PACK_ADHOC_PROMPT_PRESETS } from "@inkade/core";

export type ContextPackTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

/** Leaf (string-valued) keys only: `connect.tabs` / `connect.trustTiers` are nested objects. */
type LeafKeys<T> = { [K in keyof T]-?: T[K] extends string ? K : never }[keyof T];

/** Any `connect.*` leaf translate key: the ContextPack export copy lives in the Connect AI catalog. */
export type ConnectTranslateKey = `connect.${LeafKeys<InkadeTranslationSchema["connect"]>}`;

type PromptPresetWithPrompt = Exclude<ContextPackAdhocPromptPreset, "none">;

export interface ContextPackPromptTemplate {
  readonly id: ContextPackAdhocPromptPreset;
  readonly labelKey: ConnectTranslateKey;
  readonly promptKey: ConnectTranslateKey | null;
}

/**
 * Closed-book prompt templates shipped with every export. They are prepended to the rendered
 * markdown so an external AI (Claude / ChatGPT / Cursor) answers without asking follow-ups.
 */
export const CONTEXT_PACK_PROMPT_TEMPLATES: readonly ContextPackPromptTemplate[] = [
  { id: CONTEXT_PACK_ADHOC_PROMPT_PRESETS.byKey.None, labelKey: "connect.packExportTemplateNone", promptKey: null },
  { id: CONTEXT_PACK_ADHOC_PROMPT_PRESETS.byKey.CompareMatrix, labelKey: "connect.packExportTemplateCompareMatrix", promptKey: "connect.packExportPromptCompareMatrix" },
  { id: CONTEXT_PACK_ADHOC_PROMPT_PRESETS.byKey.ConsensusGaps, labelKey: "connect.packExportTemplateConsensusGaps", promptKey: "connect.packExportPromptConsensusGaps" },
  { id: CONTEXT_PACK_ADHOC_PROMPT_PRESETS.byKey.DeepSynthesis, labelKey: "connect.packExportTemplateDeepSynthesis", promptKey: "connect.packExportPromptDeepSynthesis" },
  { id: CONTEXT_PACK_ADHOC_PROMPT_PRESETS.byKey.ActionPlan, labelKey: "connect.packExportTemplateActionPlan", promptKey: "connect.packExportPromptActionPlan" },
];

const PROMPT_KEY_BY_PRESET: Readonly<Record<PromptPresetWithPrompt, ConnectTranslateKey>> = {
  action_plan: "connect.packExportPromptActionPlan",
  compare_matrix: "connect.packExportPromptCompareMatrix",
  consensus_gaps: "connect.packExportPromptConsensusGaps",
  deep_synthesis: "connect.packExportPromptDeepSynthesis",
};

/** Returns the closed-book prompt for a preset, or `""` for the pure-context (`none`) option. */
export function resolveContextPackPrompt(
  preset: ContextPackAdhocPromptPreset,
  t: ContextPackTranslateFn,
): string {
  if (preset === CONTEXT_PACK_ADHOC_PROMPT_PRESETS.byKey.None) return "";
  return t(PROMPT_KEY_BY_PRESET[preset]).trim();
}

/**
 * Prepends the selected prompt template and optional custom instruction to the rendered context
 * markdown. A `none` preset with no custom instruction leaves the body untouched.
 */
export function composeContextPackExportMarkdown({
  markdown,
  preset,
  customInstruction,
  t,
}: {
  readonly markdown: string;
  readonly preset: ContextPackAdhocPromptPreset;
  readonly customInstruction?: string | undefined;
  readonly t: ContextPackTranslateFn;
}): string {
  const body = markdown.trim();
  if (!body) return "";
  const parts: string[] = [];
  const prompt = resolveContextPackPrompt(preset, t);
  if (prompt) parts.push(prompt);
  const custom = customInstruction ? customInstruction.trim() : "";
  if (custom) parts.push(custom);
  if (parts.length === 0) return `${body}\n`;
  return `${parts.join("\n\n")}\n\n---\n\n${body}\n`;
}

/** Filesystem-safe `.md` name derived from the scope title (keeps CJK, collapses punctuation). */
export function buildContextPackExportFilename(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug ? `context-pack-${slug}` : "context-pack"}.md`;
}
