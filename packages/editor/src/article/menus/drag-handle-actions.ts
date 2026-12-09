import { sanitizeSerializedMarkdown } from "@inkade/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { Editor, JSONContent } from "@tiptap/react";
import { deriveExtractedDocTitle } from "../../core/editor-formatters.ts";
import type { BlockTurnIntoTarget } from "../types.ts";
import { convertArticleBlockAtPos } from "./block-turn-into.ts";

export interface DragBlockTarget {
  readonly node: PMNode;
  readonly pos: number;
}

export function resolveTopLevelBlockPos(editor: Editor, pos: number): number {
  try {
    const resolved = editor.state.doc.resolve(Math.min(pos, editor.state.doc.content.size));
    return resolved.depth >= 1 ? resolved.before(1) : pos;
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return pos;
  }
}

/**
 * Resolves a safe sibling insertion position after `target`, walking up out of
 * strict containers (e.g. list items) so block inserts stay schema-valid.
 */
export function resolveBlockInsertPos(
  editor: Editor,
  pos: number,
  node: PMNode,
): { readonly insertPos: number; readonly nodePos: number; readonly targetNode: PMNode } {
  const paragraphType = editor.state.schema.nodes.paragraph;
  if (!paragraphType) {
    return { insertPos: pos + node.nodeSize, nodePos: pos, targetNode: node };
  }
  try {
    let currentPos = pos;
    let currentNode = node;
    let $after = editor.state.doc.resolve(
      Math.min(currentPos + currentNode.nodeSize, editor.state.doc.content.size),
    );
    while (
      $after.depth >= 1 &&
      !$after.parent.canReplaceWith($after.index(), $after.index(), paragraphType)
    ) {
      const parentPos = $after.before($after.depth);
      const parentNode = editor.state.doc.nodeAt(parentPos);
      if (!parentNode) break;
      currentPos = parentPos;
      currentNode = parentNode;
      $after = editor.state.doc.resolve(
        Math.min(currentPos + currentNode.nodeSize, editor.state.doc.content.size),
      );
    }
    return {
      insertPos: Math.min(currentPos + currentNode.nodeSize, editor.state.doc.content.size),
      nodePos: currentPos,
      targetNode: currentNode,
    };
  } catch {
    // intentional-fallback: best-effort operation failed; return structured fallback result
    return { insertPos: pos + node.nodeSize, nodePos: pos, targetNode: node };
  }
}

export function insertSlashLineAdjacent(
  editor: Editor,
  target: DragBlockTarget,
  placement: "below" | "above",
): void {
  const node = editor.state.doc.nodeAt(target.pos);
  if (!node) return;
  const { insertPos, nodePos } = resolveBlockInsertPos(editor, target.pos, node);
  const targetPos = placement === "above" ? nodePos : insertPos;
  editor
    .chain()
    .focus()
    .insertContentAt(targetPos, { type: "paragraph", content: [{ type: "text", text: "/" }] })
    .setTextSelection(Math.min(targetPos + 2, editor.state.doc.content.size + 5))
    .run();
}

export function insertBlockBelowTarget(
  editor: Editor,
  target: DragBlockTarget,
  content: Record<string, unknown>,
): void {
  const node = editor.state.doc.nodeAt(target.pos);
  if (!node) return;
  const { insertPos } = resolveBlockInsertPos(editor, target.pos, node);
  editor.chain().focus().insertContentAt(insertPos, content).run();
}

export function buildExtractedBlockPayload(
  editor: Editor,
  target: DragBlockTarget,
): {
  readonly markdown: string;
  readonly titleHint: string;
  readonly replaceRange: { readonly from: number; readonly to: number };
} | null {
  const topPos = resolveTopLevelBlockPos(editor, target.pos);
  const topNode = editor.state.doc.nodeAt(topPos);
  if (!topNode) return null;
  const blockJson = topNode.toJSON() as JSONContent;
  const rawMd = editor.markdown?.serialize({
    type: "doc",
    content: [blockJson],
  });
  const markdown = (rawMd ? sanitizeSerializedMarkdown(rawMd) : topNode.textContent).trim();
  const titleHint = deriveExtractedDocTitle(topNode.textContent);
  return {
    markdown: markdown || titleHint,
    titleHint,
    replaceRange: { from: topPos, to: topPos + topNode.nodeSize },
  };
}

export function moveBlockDirection(
  editor: Editor,
  target: DragBlockTarget,
  direction: "up" | "down",
): void {
  const pos = resolveTopLevelBlockPos(editor, target.pos);
  const { state, view } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node) return;

  const topNodes: Array<{ pos: number; size: number }> = [];
  state.doc.forEach((child, offset) => {
    topNodes.push({ pos: offset, size: child.nodeSize });
  });

  const idx = topNodes.findIndex((item) => item.pos === pos);
  if (idx < 0) return;
  const swapTarget = topNodes[direction === "up" ? idx - 1 : idx + 1];
  if (!swapTarget) return;

  const tr = state.tr;
  if (direction === "up") {
    tr.delete(pos, pos + node.nodeSize);
    tr.insert(swapTarget.pos, node);
  } else {
    tr.insert(swapTarget.pos + swapTarget.size, node);
    tr.delete(pos, pos + node.nodeSize);
  }
  view.dispatch(tr);
}

export function duplicateBlockAtTarget(editor: Editor, target: DragBlockTarget): void {
  const { state, view } = editor;
  const node = state.doc.nodeAt(target.pos);
  if (!node) return;
  try {
    view.dispatch(state.tr.insert(target.pos + node.nodeSize, node.copy(node.content)));
  } catch {
    const topPos = resolveTopLevelBlockPos(editor, target.pos);
    const topNode = state.doc.nodeAt(topPos);
    if (topNode) {
      view.dispatch(state.tr.insert(topPos + topNode.nodeSize, topNode.copy(topNode.content)));
    }
  }
}

export function copyBlockTextAtTarget(editor: Editor, target: DragBlockTarget): void {
  const node = editor.state.doc.nodeAt(target.pos);
  if (!node) return;
  const text = node.textContent.trim();
  if (text && typeof navigator !== "undefined" && navigator.clipboard) {
    void navigator.clipboard.writeText(text);
  }
}

export function deleteBlockAtTarget(editor: Editor, target: DragBlockTarget): void {
  const { state, view } = editor;
  const node = state.doc.nodeAt(target.pos);
  if (!node) return;
  if (state.doc.childCount === 1 && target.pos === 0) {
    editor
      .chain()
      .focus()
      .deleteRange({ from: 0, to: node.nodeSize })
      .insertContentAt(0, { type: "paragraph" })
      .run();
    return;
  }
  try {
    view.dispatch(state.tr.delete(target.pos, target.pos + node.nodeSize));
  } catch {
    const topPos = resolveTopLevelBlockPos(editor, target.pos);
    const topNode = state.doc.nodeAt(topPos);
    if (topNode) {
      view.dispatch(state.tr.delete(topPos, topPos + topNode.nodeSize));
    }
  }
}

export function turnBlockIntoAtTarget(
  editor: Editor,
  target: DragBlockTarget,
  into: BlockTurnIntoTarget,
): void {
  convertArticleBlockAtPos(editor, target.pos, into);
}
