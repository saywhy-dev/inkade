import type { Nodes } from "mdast";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  ARTIFACT_DEFAULT_HEIGHT_PX,
  ARTIFACT_MAX_HEIGHT_PX,
  ARTIFACT_MIN_HEIGHT_PX,
} from "../types/artifact.ts";
import { clamp } from "../utils/index.ts";
import { chooseFenceMarker, parseAst, parseKeyValueLinesFallback, readFenceField } from "./ast.ts";

export const INKADE_ARTIFACT_FENCE_LANG = "inkade-artifact";

export interface InkadeArtifactFencePayload {
  readonly id: string;
  readonly title?: string | undefined;
  readonly height?: number | undefined;
}

export interface InkadeArtifactBlock extends InkadeArtifactFencePayload {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly rawFence: string;
  readonly rawBody: string;
}

function parseArtifactHeightPx(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const num =
    typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : Number.NaN;
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return clamp(Math.round(num), ARTIFACT_MIN_HEIGHT_PX, ARTIFACT_MAX_HEIGHT_PX);
}

/**
 * Parses the YAML/key-value body inside an ```inkade-artifact fenced block.
 */
export function parseInkadeArtifactPayload(rawBody: string): InkadeArtifactFencePayload {
  const safeBody = typeof rawBody === "string" ? rawBody : "";
  let parsedRecord: Record<string, unknown> | null = null;
  if (safeBody.trim()) {
    try {
      const yamlValue: unknown = parseYaml(safeBody);
      if (yamlValue && typeof yamlValue === "object" && !Array.isArray(yamlValue)) {
        parsedRecord = yamlValue as Record<string, unknown>;
      }
    } catch {
      parsedRecord = null;
    }
    if (!parsedRecord) {
      parsedRecord = parseKeyValueLinesFallback(safeBody);
    }
  }
  const record = parsedRecord ?? {};
  const id = readFenceField(record, "id");
  const title = readFenceField(record, "title") || undefined;
  const height = parseArtifactHeightPx(record.height ?? record.heightPx);
  return {
    id,
    ...(title ? { title } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

/**
 * Serializes an `InkadeArtifactFencePayload` into canonical YAML for ```inkade-artifact blocks.
 */
export function serializeInkadeArtifactPayload(payload: {
  readonly id: string;
  readonly title?: string | undefined;
  readonly height?: number | undefined;
}): string {
  const obj: Record<string, string | number> = {
    id: payload.id.trim(),
  };
  const title = payload.title?.trim();
  if (title) {
    obj.title = title;
  }
  const height = parseArtifactHeightPx(payload.height);
  if (height !== undefined) {
    obj.height = height;
  }
  return stringifyYaml(obj, { lineWidth: 0 }).trimEnd();
}

/**
 * Formats a complete ```inkade-artifact fenced Markdown block.
 */
export function formatInkadeArtifactFence(payload: {
  readonly id: string;
  readonly title?: string | undefined;
  readonly height?: number | undefined;
}): string {
  const body = serializeInkadeArtifactPayload({
    id: payload.id,
    title: payload.title,
    height: payload.height ?? ARTIFACT_DEFAULT_HEIGHT_PX,
  });
  const fence = chooseFenceMarker(body);
  return `${fence}${INKADE_ARTIFACT_FENCE_LANG}\n${body}\n${fence}`;
}

/**
 * Extracts all valid ```inkade-artifact fenced code blocks via remark AST,
 * ignoring fake fences nested inside outer code blocks.
 */
export function extractArtifactBlocks(markdown: string): readonly InkadeArtifactBlock[] {
  if (typeof markdown !== "string" || !markdown.includes(INKADE_ARTIFACT_FENCE_LANG)) {
    return [];
  }
  const tree = parseAst(markdown);
  const blocks: InkadeArtifactBlock[] = [];

  function walk(node: Nodes): void {
    if (node.type === "code") {
      if ((node.lang ?? "").trim().toLowerCase() === INKADE_ARTIFACT_FENCE_LANG) {
        const startOffset = node.position?.start.offset;
        const endOffset = node.position?.end.offset;
        if (startOffset !== undefined && endOffset !== undefined) {
          const rawBody = node.value ?? "";
          const payload = parseInkadeArtifactPayload(rawBody);
          if (payload.id) {
            blocks.push({
              ...payload,
              startOffset,
              endOffset,
              rawFence: markdown.slice(startOffset, endOffset),
              rawBody,
            });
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
  return blocks;
}

/**
 * Replaces ```inkade-artifact fenced blocks with safe static `fallbackMarkdown`
 * (or a clean title fallback when an artifact record is unavailable), leaving
 * nested code examples untouched via remark AST offsets.
 */
export function replaceInkadeArtifactFencesWithFallback(
  markdown: string,
  artifactsById: ReadonlyMap<
    string,
    { readonly title?: string | undefined; readonly fallbackMarkdown: string }
  >,
): string {
  const blocks = extractArtifactBlocks(markdown);
  if (blocks.length === 0) {
    return markdown;
  }

  const sorted = [...blocks].sort((a, b) => b.startOffset - a.startOffset);
  let output = markdown;
  for (const block of sorted) {
    const matched = artifactsById.get(block.id);
    const fallback = matched?.fallbackMarkdown?.trim();
    const title = (matched?.title ?? block.title ?? "").trim();
    const replacement = fallback
      ? fallback
      : title
        ? `> **${title}**`
        : "";
    output = `${output.slice(0, block.startOffset)}${replacement}${output.slice(block.endOffset)}`;
  }
  return output;
}
