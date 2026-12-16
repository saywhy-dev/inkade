import type { OutlineNodeId } from "../ids.ts";
import { normalizeLineEndings } from "../text.ts";
import type { OutlineBatchOperation } from "../types/outline.ts";

export interface ParsedMarkdownOutlineEntry {
  readonly contentMarkdown: string;
  readonly checked: boolean | null;
  readonly children: readonly ParsedMarkdownOutlineEntry[];
}

function measureIndentWidth(leadingWhitespace: string): number {
  let width = 0;
  for (const ch of leadingWhitespace) {
    if (ch === "\t") width += 2;
    else width += 1;
  }
  return width;
}

function stripListAndTodoPrefix(rawLine: string): {
  readonly contentMarkdown: string;
  readonly checked: boolean | null;
} {
  let text = rawLine.trim();
  // Strip bullet or ordered list prefix: "- ", "* ", "+ ", "1. ", "1) "
  const listMatch = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(text);
  if (listMatch) {
    text = (listMatch[1] ?? "").trim();
  }

  // Strip todo prefix: "[ ] ", "[x] ", "[X] "
  const todoMatch = /^\[([ xX])\]\s*(.*)$/.exec(text);
  if (todoMatch) {
    const marker = todoMatch[1];
    return {
      checked: marker === "x" || marker === "X",
      contentMarkdown: (todoMatch[2] ?? "").trim(),
    };
  }

  return {
    checked: null,
    contentMarkdown: text,
  };
}

/**
 * Parses pasted multi-line indented Markdown (`- item`, `- [ ] todo`, nested tabs/2-space/4-space indent)
 * into a hierarchical tree of outline entries.
 */
export function parseIndentedMarkdownToOutlineEntries(
  markdown: string,
): ParsedMarkdownOutlineEntry[] {
  const rawLines = normalizeLineEndings(markdown).split("\n");
  const roots: Array<{
    contentMarkdown: string;
    checked: boolean | null;
    children: ParsedMarkdownOutlineEntry[];
  }> = [];

  interface StackFrame {
    readonly indent: number;
    readonly children: Array<{
      contentMarkdown: string;
      checked: boolean | null;
      children: ParsedMarkdownOutlineEntry[];
    }>;
  }

  const stack: StackFrame[] = [{ indent: -1, children: roots }];

  for (const rawLine of rawLines) {
    if (!rawLine.trim()) continue;
    const indentMatch = /^([ \t]*)/.exec(rawLine);
    const indent = measureIndentWidth(indentMatch?.[1] ?? "");
    const { contentMarkdown, checked } = stripListAndTodoPrefix(rawLine);
    if (!contentMarkdown && checked === null) continue;

    while (stack.length > 1 && indent <= (stack.at(-1)?.indent ?? -1)) {
      stack.pop();
    }

    const entry = {
      contentMarkdown,
      checked,
      children: [] as Array<{
        contentMarkdown: string;
        checked: boolean | null;
        children: ParsedMarkdownOutlineEntry[];
      }>,
    };

    const parentFrame = stack.at(-1);
    if (!parentFrame) break;
    parentFrame.children.push(entry);
    stack.push({ indent, children: entry.children });
  }

  return roots;
}

export interface BuildOutlineBatchOpsOptions {
  readonly parentNodeId?: OutlineNodeId | null | undefined;
  readonly afterNodeId?: OutlineNodeId | null | undefined;
  readonly tempIdPrefix?: string | undefined;
}

/**
 * Converts indented Markdown lines (e.g. Quick Capture notes or pasted bullet lists)
 * into a flat sequence of atomic `create` outline batch operations using `tempId`s
 * so parent-child nesting and sibling ordering are preserved in a single `/outline/batch` transaction.
 */
export function buildOutlineBatchOpsFromMarkdown(
  markdown: string,
  options: BuildOutlineBatchOpsOptions = {},
): OutlineBatchOperation[] {
  const entries = parseIndentedMarkdownToOutlineEntries(markdown);
  if (entries.length === 0) return [];

  const ops: OutlineBatchOperation[] = [];
  const tempPrefix = options.tempIdPrefix?.trim() || "__outline_md_";
  let nextIndex = 0;

  function visitSiblings(
    nodes: readonly ParsedMarkdownOutlineEntry[],
    parentRef: string | null,
    initialAfterRef: string | null,
  ): void {
    let prevSiblingRef = initialAfterRef;
    for (const entry of nodes) {
      const tempId = `${tempPrefix}${nextIndex++}`;
      ops.push({
        op: "create",
        tempId,
        parentNodeId: parentRef,
        ...(prevSiblingRef !== null ? { afterNodeId: prevSiblingRef } : {}),
        contentMarkdown: entry.contentMarkdown,
        ...(entry.checked !== null ? { checked: entry.checked } : {}),
      });
      prevSiblingRef = tempId;
      if (entry.children.length > 0) {
        visitSiblings(entry.children, tempId, null);
      }
    }
  }

  visitSiblings(entries, options.parentNodeId ?? null, options.afterNodeId ?? null);
  return ops;
}
