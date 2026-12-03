import type { ApiTokenId, DocumentId, UserId } from "./ids.ts";
import type { OutlineBatchOperation } from "./types/outline.ts";

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/**
 * Formats the English UTC weekday name for a Date.
 */
export function formatUtcWeekdayName(date: Date): string {
  return WEEKDAY_NAMES[date.getUTCDay()] ?? "Monday";
}

/**
 * Parses an indented Markdown bullet/checklist into hierarchical `OutlineBatchOperation[]` items.
 */
export function parseMarkdownListToOutlineOps(
  documentId: DocumentId,
  markdown: string,
  actorType: "human" | "agent",
  actorId: UserId | ApiTokenId,
): OutlineBatchOperation[] {
  const lines = markdown.split(/\r?\n/);
  const ops: OutlineBatchOperation[] = [];
  const stack: Array<{ indent: number; tempId: string }> = [];
  let seq = 0;

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    const match = /^(\s*)(?:[-*+]|\d+\.)\s+(.*)$/.exec(rawLine);
    const indent = match ? (match[1]?.length ?? 0) : 0;
    let body = (match ? match[2] : rawLine.trim()) ?? "";
    let checked: boolean | null = null;

    const todoMatch = /^\[([ xX])\]\s+(.*)$/.exec(body);
    if (todoMatch) {
      checked = todoMatch[1]?.toLowerCase() === "x";
      body = todoMatch[2] ?? "";
    }

    while (stack.length > 0 && (stack[stack.length - 1]?.indent ?? 0) >= indent) {
      stack.pop();
    }

    const tempId = `tpl_nod_${++seq}`;
    const parentNodeId = stack.length > 0 ? (stack[stack.length - 1]?.tempId ?? null) : null;
    ops.push({
      op: "create",
      tempId,
      documentId,
      parentNodeId,
      contentMarkdown: body,
      checked,
      collapsed: false,
      authorType: actorType,
      authorId: actorId,
    });
    stack.push({ indent, tempId });
  }

  return ops;
}

function lookupVariablePath(
  variables: Readonly<Record<string, unknown>>,
  path: string,
): unknown {
  if (Object.prototype.hasOwnProperty.call(variables, path)) {
    return variables[path];
  }
  const segments = path.split(".");
  let current: unknown = variables;
  for (const seg of segments) {
    if (current === null || current === undefined || typeof current !== "object") {
      return undefined;
    }
    const record = current as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(record, seg)) {
      return undefined;
    }
    current = record[seg];
  }
  return current;
}

/**
 * Performs zero-dependency `{{ var }}` placeholder interpolation for daily-note and document templates.
 */
export function renderTemplateVariables(
  template: string,
  variables: Readonly<Record<string, string | number | boolean | null | undefined>>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_full, key: string) => {
    const resolved = lookupVariablePath(variables, key);
    if (resolved === undefined || resolved === null) {
      return "";
    }
    if (typeof resolved === "string") return resolved;
    if (typeof resolved === "number" || typeof resolved === "boolean") return String(resolved);
    return "";
  });
}
