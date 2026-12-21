import { stringify as stringifyYaml } from "yaml";
import { chooseFenceMarker, readFenceField } from "./ast.ts";
import {
  extractTypedFenceBlocks,
  INKADE_TASK_FENCE_LANG,
  parseFenceYamlOrKv,
} from "./fence.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export { INKADE_TASK_FENCE_LANG };

export const TASK_EMBED_DISPLAY_MODES = /*#__PURE__*/ defineLiteralSet(["card", "compact", "inline"]);
export type TaskEmbedDisplayMode = (typeof TASK_EMBED_DISPLAY_MODES.values)[number];

export interface InkadeTaskFencePayload {
  readonly id: string;
  readonly title?: string | undefined;
  readonly display?: TaskEmbedDisplayMode | undefined;
}

export interface InkadeTaskBlock extends InkadeTaskFencePayload {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly rawFence: string;
  readonly rawBody: string;
}

export function normalizeTaskEmbedDisplay(raw: unknown): TaskEmbedDisplayMode | undefined {
  if (typeof raw !== "string") return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "card" || normalized === "compact" || normalized === "inline") {
    return normalized;
  }
  return undefined;
}

/**
 * Parses the YAML/key-value body inside an ```inkade-task fenced embed block.
 */
export function parseInkadeTaskPayload(rawBody: string): InkadeTaskFencePayload {
  const record = parseFenceYamlOrKv(rawBody);
  const id = readFenceField(record, "id") || readFenceField(record, "taskId");
  const title = readFenceField(record, "title") || undefined;
  const display = normalizeTaskEmbedDisplay(record.display ?? record.mode);
  return {
    id,
    ...(title ? { title } : {}),
    ...(display ? { display } : {}),
  };
}

/**
 * Serializes an `InkadeTaskFencePayload` into canonical YAML for ```inkade-task blocks.
 */
export function serializeInkadeTaskPayload(payload: {
  readonly id: string;
  readonly title?: string | undefined;
  readonly display?: TaskEmbedDisplayMode | undefined;
}): string {
  const obj: Record<string, string> = {
    id: payload.id.trim(),
  };
  const title = payload.title?.trim();
  if (title) {
    obj.title = title;
  }
  const display = normalizeTaskEmbedDisplay(payload.display);
  if (display) {
    obj.display = display;
  }
  return stringifyYaml(obj, { lineWidth: 0 }).trimEnd();
}

/**
 * Formats a complete ```inkade-task fenced Markdown embed block using backtick-safe fencing.
 */
export function formatInkadeTaskFence(payload: {
  readonly id: string;
  readonly title?: string | undefined;
  readonly display?: TaskEmbedDisplayMode | undefined;
}): string {
  const body = serializeInkadeTaskPayload(payload);
  const fence = chooseFenceMarker(body);
  return `${fence}${INKADE_TASK_FENCE_LANG}\n${body}\n${fence}`;
}

/**
 * Extracts all valid ```inkade-task fenced code blocks via remark AST,
 * ignoring fake fences nested inside outer code blocks.
 */
export function extractTaskEmbedBlocks(markdown: string): readonly InkadeTaskBlock[] {
  return extractTypedFenceBlocks(markdown, "task", ({ rawBody, startOffset, endOffset, rawFence }) => {
    const payload = parseInkadeTaskPayload(rawBody);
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
 * Replaces ```inkade-task fenced blocks with readable static task checklist fallbacks
 * for plain-Markdown exports, leaving nested code examples untouched via remark AST offsets.
 */
export function replaceInkadeTaskFencesWithFallback(
  markdown: string,
  tasksById: ReadonlyMap<
    string,
    {
      readonly title: string;
      readonly completed?: boolean | undefined;
      readonly fallbackMarkdown?: string | undefined;
    }
  >,
): string {
  const blocks = extractTaskEmbedBlocks(markdown);
  if (blocks.length === 0) {
    return markdown;
  }

  const sorted = [...blocks].sort((a, b) => b.startOffset - a.startOffset);
  let output = markdown;
  for (const block of sorted) {
    const matched = tasksById.get(block.id);
    const customFallback = matched?.fallbackMarkdown?.trim();
    const title = (matched?.title ?? block.title ?? block.id).trim();
    const checkbox = matched?.completed ? "[x]" : "[ ]";
    const replacement = customFallback || `- ${checkbox} ${title}`;
    output = `${output.slice(0, block.startOffset)}${replacement}${output.slice(block.endOffset)}`;
  }
  return output;
}
