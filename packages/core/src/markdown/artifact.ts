import { stringify as stringifyYaml } from "yaml";
import {
  ARTIFACT_DEFAULT_HEIGHT_PX,
  ARTIFACT_MAX_HEIGHT_PX,
  ARTIFACT_MIN_HEIGHT_PX,
} from "../domain-constants-pure.ts";
import { clamp } from "../utils/index.ts";
import { chooseFenceMarker, readFenceField } from "./ast.ts";
import {
  extractTypedFenceBlocks,
  INKADE_ARTIFACT_FENCE_LANG,
  parseFenceYamlOrKv,
} from "./fence.ts";

export { INKADE_ARTIFACT_FENCE_LANG };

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
  const record = parseFenceYamlOrKv(rawBody);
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
  return extractTypedFenceBlocks(markdown, "artifact", ({ rawBody, startOffset, endOffset, rawFence }) => {
    const payload = parseInkadeArtifactPayload(rawBody);
    if (!payload.id) return null;
    return {
      ...payload,
      startOffset,
      endOffset,
      rawFence,
      rawBody,
    };
  });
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
