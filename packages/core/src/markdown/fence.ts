import type { Nodes } from "mdast";
import { parse as parseYaml } from "yaml";
import { isPlainRecord } from "../utils/index.ts";
import { parseAst, parseKeyValueLinesFallback } from "./ast.ts";

export const INKADE_VIEW_FENCE_LANG = "inkade-view";
export const INKADE_PENDING_FENCE_LANG = "inkade-pending";
export const INKADE_ARTIFACT_FENCE_LANG = "inkade-artifact";
export const INKADE_TASK_FENCE_LANG = "inkade-task";

export const INKADE_FENCE_LANGS = {
  view: INKADE_VIEW_FENCE_LANG,
  pending: INKADE_PENDING_FENCE_LANG,
  artifact: INKADE_ARTIFACT_FENCE_LANG,
  task: INKADE_TASK_FENCE_LANG,
} as const;

export type InkadeFenceKind = keyof typeof INKADE_FENCE_LANGS;

const FENCE_LANG_ALIAS_MAP: Readonly<Record<string, InkadeFenceKind>> = {
  "inkade-view": "view",
  inkade_view: "view",
  "inkade-pending": "pending",
  inkade_pending: "pending",
  "inkade-artifact": "artifact",
  inkade_artifact: "artifact",
  "inkade-task": "task",
  inkade_task: "task",
};

/**
 * Classifies a Markdown fenced code block language into its canonical Inkade block kind.
 */
export function classifyInkadeFenceLang(lang: string | null | undefined): InkadeFenceKind | null {
  if (!lang) return null;
  const normalized = lang.trim().toLowerCase();
  return FENCE_LANG_ALIAS_MAP[normalized] ?? null;
}

/**
 * Parses a YAML fenced block body, falling back to forgiving `key: value` line parsing
 * if the YAML parser fails or returns a scalar.
 */
export function parseFenceYamlOrKv(rawBody: string): Record<string, unknown> {
  const safeBody = typeof rawBody === "string" ? rawBody : "";
  if (!safeBody.trim()) return {};
  try {
    const yamlValue: unknown = parseYaml(safeBody);
    if (isPlainRecord(yamlValue)) {
      return yamlValue;
    }
    return parseKeyValueLinesFallback(safeBody);
  } catch {
    // intentional-fallback: fall back to line-oriented key/value parsing for partial or human-edited fences.
    return parseKeyValueLinesFallback(safeBody);
  }
}

export interface ExtractedFenceContext {
  readonly kind: InkadeFenceKind;
  readonly rawBody: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly rawFence: string;
}

/**
 * Extracts and maps all AST-level top/nested `inkade-*` fenced code blocks of `kind`,
 * ignoring fake fences embedded inside unrelated outer code blocks.
 */
export function extractTypedFenceBlocks<T>(
  markdown: string,
  kind: InkadeFenceKind,
  parseBlock: (ctx: ExtractedFenceContext) => T | null,
): readonly T[] {
  if (typeof markdown !== "string" || !markdown.includes("inkade")) {
    return [];
  }
  const tree = parseAst(markdown);
  const results: T[] = [];

  function walk(node: Nodes): void {
    if (node.type === "code") {
      if (classifyInkadeFenceLang(node.lang) === kind) {
        const startOffset = node.position?.start.offset;
        const endOffset = node.position?.end.offset;
        if (startOffset !== undefined && endOffset !== undefined) {
          const parsed = parseBlock({
            kind,
            rawBody: node.value ?? "",
            startOffset,
            endOffset,
            rawFence: markdown.slice(startOffset, endOffset),
          });
          if (parsed !== null) {
            results.push(parsed);
          }
        }
      }
      return;
    }

    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children) {
        walk(child);
      }
    }
  }

  walk(tree);
  return results;
}
