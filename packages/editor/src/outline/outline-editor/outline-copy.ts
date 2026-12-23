import { DAILY_VIEW_MODES } from "@inkade/core/pure";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type React from "react";
import { getChildOutlineItems } from "./pm-helpers.ts";
import type { OutlineLatestState } from "./types.ts";

function renderNestedOutlineItem(item: PMNode, level: number): string[] {
  const text = item.child(0)?.textContent.trim() ?? "";
  const line = text ? `${"  ".repeat(level)}- ${text}` : "";
  const children = getChildOutlineItems(item).flatMap((child) => renderNestedOutlineItem(child, level + 1));
  return line ? [line, ...children] : children;
}

function selectedParagraphText(item: PMNode, itemPos: number, from: number, to: number): string {
  const para = item.child(0);
  if (!para) return "";
  const text = para.textContent;
  const textStart = itemPos + 2;
  const start = Math.max(0, Math.min(text.length, from - textStart));
  const end = Math.max(start, Math.min(text.length, to - textStart));
  return end > start ? text.slice(start, end) : "";
}

/**
 * Document-mode copy output: top-level nodes become plain paragraphs separated by blank lines;
 * only nested outline children keep indented `- ` list syntax. The underlying document and every
 * `nodeId` stay untouched — this is serialization only.
 */
export function serializeDocumentModeOutlineSelection(doc: PMNode, selection: Selection): string {
  const blocks: string[] = [];
  let itemPos = 0;
  for (let index = 0; index < doc.childCount; index += 1) {
    const item = doc.child(index);
    const itemStart = itemPos;
    itemPos += item.nodeSize;
    if (item.type.name !== "outlineItem") continue;
    if (itemStart + item.nodeSize <= selection.from || itemStart >= selection.to) continue;
    const paragraph = selectedParagraphText(item, itemStart, selection.from, selection.to);
    const nested = getChildOutlineItems(item).flatMap((child) => renderNestedOutlineItem(child, 0));
    const lines = [...(paragraph ? [paragraph] : []), ...nested];
    if (lines.length > 0) blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

export function handleOutlineCopy(
  view: EditorView,
  event: Event,
  latestRef: React.RefObject<OutlineLatestState>,
): boolean {
  if (latestRef.current.viewMode !== DAILY_VIEW_MODES.byKey.Document || view.state.selection.empty) return false;
  const clipboard = (event as ClipboardEvent).clipboardData;
  if (!clipboard) return false;
  const markdown = serializeDocumentModeOutlineSelection(view.state.doc, view.state.selection);
  if (!markdown) return false;
  clipboard.setData("text/plain", markdown);
  event.preventDefault();
  return true;
}
