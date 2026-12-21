import { asOutlineNodeId } from "@inkade/core/pure";
import { type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { createClientTempNodeId, isNodeBindingProtected } from "../outline-diff-ops.ts";
import { createOutlineItemNode } from "../outline-schema.ts";
import { findEnclosingOutlineItem, findItemPosByNodeId, getParaBoundsInItem, type EnclosingItemInfo } from "./pm-helpers.ts";
import type { PendingDeleteGuard } from "./types.ts";

/**
 * Checks whether a delete/merge action on `nodeId` would violate active ADE bindings.
 * When protected, opens the confirmation dialog (unless suppressed) and returns true.
 */
export function guardBindingProtectedAction(params: {
  readonly nodeId: string | null;
  readonly sourceBindingId: string | null;
  readonly bindingsCountByNode: ReadonlyMap<string, number>;
  readonly setDeleteGuard: (guard: PendingDeleteGuard | null) => void;
  readonly shouldPrompt?: boolean | undefined;
}): boolean {
  const { nodeId, sourceBindingId, bindingsCountByNode, setDeleteGuard, shouldPrompt = true } = params;
  if (!isNodeBindingProtected({ nodeId, sourceBindingId }, bindingsCountByNode)) {
    return false;
  }
  if (shouldPrompt && nodeId) {
    setDeleteGuard({
      nodeId,
      bindingCount: (bindingsCountByNode.get(asOutlineNodeId(nodeId)) ?? 0) || 1,
    });
  }
  return true;
}

/** Moves a dragged outlineItem subtree relative to `targetId` in a single transaction. */
export function moveOutlineItemOnDrop(
  view: EditorView | null,
  readOnly: boolean,
  draggedId: string,
  targetId: string,
  position: "above" | "below" | "child",
): boolean {
  if (!view || readOnly) return false;
  const draggedPos = findItemPosByNodeId(view.state.doc, draggedId);
  const targetPos = findItemPosByNodeId(view.state.doc, targetId);
  if (draggedPos === null || targetPos === null || draggedPos === targetPos) return false;
  const draggedNode = view.state.doc.nodeAt(draggedPos);
  const targetNode = view.state.doc.nodeAt(targetPos);
  if (!draggedNode || !targetNode) return false;
  if (targetPos > draggedPos && targetPos < draggedPos + draggedNode.nodeSize) return false;

  let tr = view.state.tr.delete(draggedPos, draggedPos + draggedNode.nodeSize);
  const mappedTargetPos = tr.mapping.map(targetPos);
  const mappedTarget = tr.doc.nodeAt(mappedTargetPos);
  if (!mappedTarget) return false;

  let insertPos = mappedTargetPos;
  if (position === "below") {
    insertPos = mappedTargetPos + mappedTarget.nodeSize;
  } else if (position === "child") {
    if (mappedTarget.attrs["collapsed"]) {
      tr = tr.setNodeMarkup(mappedTargetPos, undefined, { ...mappedTarget.attrs, collapsed: false });
    }
    insertPos = mappedTargetPos + mappedTarget.nodeSize - 1;
  }
  tr = tr.insert(insertPos, draggedNode);
  view.dispatch(tr);
  return true;
}

function indentOutlineItem(
  state: EditorState,
  info: EnclosingItemInfo,
  cursorRelOffset: number,
  dispatch?: (tr: Transaction) => void,
): boolean {
  if (info.indexInParent <= 0) return false;
  const prevSibling = info.parent.child(info.indexInParent - 1);
  if (prevSibling.type.name !== "outlineItem") return false;
  if (!dispatch) return true;

  let siblingOffset = 0;
  for (let i = 0; i < info.indexInParent - 1; i++) {
    siblingOffset += info.parent.child(i).nodeSize;
  }
  const prevSiblingPos = info.parentPos + (info.itemDepth - 1 === 0 ? 0 : 1) + siblingOffset;

  let tr = state.tr.delete(info.itemPos, info.itemPos + info.item.nodeSize);
  const mappedPrevPos = tr.mapping.map(prevSiblingPos);
  const mappedPrev = tr.doc.nodeAt(mappedPrevPos);
  if (!mappedPrev) return false;

  if (mappedPrev.attrs["collapsed"]) {
    tr = tr.setNodeMarkup(mappedPrevPos, undefined, { ...mappedPrev.attrs, collapsed: false });
  }
  const insertPos = mappedPrevPos + mappedPrev.nodeSize - 1;
  tr = tr.insert(insertPos, info.item);
  const maxOff = info.item.child(0).content.size;
  tr = tr.setSelection(
    TextSelection.create(tr.doc, insertPos + 2 + Math.min(cursorRelOffset, maxOff)),
  );
  dispatch(tr);
  return true;
}

function outdentOutlineItem(
  state: EditorState,
  info: EnclosingItemInfo,
  cursorRelOffset: number,
  dispatch?: (tr: Transaction) => void,
): boolean {
  if (info.itemDepth <= 1) return false;
  const parentItem = info.parent;
  if (parentItem.type.name !== "outlineItem") return false;
  if (!dispatch) return true;

  let tr = state.tr.delete(info.itemPos, info.itemPos + info.item.nodeSize);
  const mappedParentPos = tr.mapping.map(info.parentPos);
  const mappedParent = tr.doc.nodeAt(mappedParentPos);
  if (!mappedParent) return false;

  const insertAfterParentPos = mappedParentPos + mappedParent.nodeSize;
  tr = tr.insert(insertAfterParentPos, info.item);
  const maxOff = info.item.child(0).content.size;
  tr = tr.setSelection(
    TextSelection.create(tr.doc, insertAfterParentPos + 2 + Math.min(cursorRelOffset, maxOff)),
  );
  dispatch(tr);
  return true;
}

/** Indents the enclosing outlineItem under its immediately preceding sibling. */
export function indentOutlineSelection(
  state: EditorState,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const info = findEnclosingOutlineItem(state.selection.$from);
  if (!info) return false;
  return indentOutlineItem(state, info, state.selection.$from.parentOffset, dispatch);
}

/** Outdents the enclosing outlineItem so it becomes the next sibling after its parent. */
export function outdentOutlineSelection(
  state: EditorState,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const info = findEnclosingOutlineItem(state.selection.$from);
  if (!info) return false;
  return outdentOutlineItem(state, info, state.selection.$from.parentOffset, dispatch);
}

function resolveItemInfoAtPos(state: EditorState, itemPos: number): {
  readonly info: EnclosingItemInfo;
  readonly cursorOffset: number;
} | null {
  if (itemPos < 0 || itemPos + 2 > state.doc.content.size) return null;
  const info = findEnclosingOutlineItem(state.doc.resolve(itemPos + 2));
  if (!info || info.itemPos !== itemPos) return null;
  const selInfo = findEnclosingOutlineItem(state.selection.$from);
  const cursorOffset =
    selInfo?.itemPos === itemPos ? state.selection.$from.parentOffset : 0;
  return { info, cursorOffset };
}

/** Indents the outlineItem located at `itemPos` under its immediately preceding sibling. */
export function indentOutlineItemAtPos(
  state: EditorState,
  itemPos: number,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const resolved = resolveItemInfoAtPos(state, itemPos);
  return resolved ? indentOutlineItem(state, resolved.info, resolved.cursorOffset, dispatch) : false;
}

/** Outdents the outlineItem located at `itemPos` after its parent. */
export function outdentOutlineItemAtPos(
  state: EditorState,
  itemPos: number,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const resolved = resolveItemInfoAtPos(state, itemPos);
  return resolved ? outdentOutlineItem(state, resolved.info, resolved.cursorOffset, dispatch) : false;
}

/** Moves focus and caret selection to the start of the first outline item. */
export function focusOutlineStart(view: EditorView | null, readOnly: boolean): void {
  if (!view || readOnly) return;
  const firstItem = view.state.doc.firstChild;
  if (firstItem && firstItem.type.name === "outlineItem") {
    const bounds = getParaBoundsInItem(firstItem, 0);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, bounds.from)).scrollIntoView());
  }
  view.focus();
}

/** Appends a new blank root outline item at the end of the editor document and focuses it. */
export function insertNewRootOutlineItem(view: EditorView | null, readOnly: boolean): void {
  if (!view || readOnly) return;
  const newItem = createOutlineItemNode({ nodeId: createClientTempNodeId() });
  const insertPos = view.state.doc.content.size;
  let tr = view.state.tr.insert(insertPos, newItem);
  tr = tr.setSelection(TextSelection.create(tr.doc, insertPos + 2));
  view.dispatch(tr);
  view.focus();
}
