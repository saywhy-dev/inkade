import type { JSONContent } from "@tiptap/react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type {
  TemplateVariableCategory,
  TemplateVariableSpec,
} from "./template-catalog.ts";

export interface GroupedTemplateVariables {
  readonly category: TemplateVariableCategory;
  readonly items: readonly TemplateVariableSpec[];
}

const TEMPLATE_CATEGORY_ORDER: readonly TemplateVariableCategory[] = [
  "basic",
  "content",
  "dynamic",
  "ai",
];

/** Lossless plain-line conversion: every `\n` maps 1:1 to a ProseMirror paragraph node. */
export function textToLineDoc(raw: string, singleLine: boolean): JSONContent {
  const normalized = singleLine ? raw.replace(/\r?\n/g, " ") : raw;
  const lines = normalized.split(/\r?\n/);
  return {
    type: "doc",
    content: lines.map((line) =>
      line.length > 0
        ? { type: "paragraph", content: [{ type: "text", text: line }] }
        : { type: "paragraph" },
    ),
  };
}

/** Lossless serialization back to raw Liquid + Markdown text. */
export function lineDocToText(doc: ProseMirrorNode, singleLine: boolean): string {
  const lines: string[] = [];
  doc.forEach((node) => {
    lines.push(node.textContent);
  });
  const joined = lines.join("\n");
  return singleLine ? joined.replace(/\r?\n/g, " ") : joined;
}

export function groupTemplateVariables(
  variables: readonly TemplateVariableSpec[],
): readonly GroupedTemplateVariables[] {
  return TEMPLATE_CATEGORY_ORDER.map((category) => ({
    category,
    items: variables.filter((v) => v.category === category),
  })).filter((g) => g.items.length > 0);
}

export type TemplateCategoryLabelKey =
  | "templateEditor.categoryBasic"
  | "templateEditor.categoryContent"
  | "templateEditor.categoryDynamic"
  | "templateEditor.categoryAi";

export function getTemplateCategoryLabelKey(
  category: TemplateVariableCategory,
): TemplateCategoryLabelKey {
  switch (category) {
    case "basic":
      return "templateEditor.categoryBasic";
    case "content":
      return "templateEditor.categoryContent";
    case "dynamic":
      return "templateEditor.categoryDynamic";
    case "ai":
      return "templateEditor.categoryAi";
  }
}
