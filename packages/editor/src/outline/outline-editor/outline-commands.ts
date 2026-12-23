import { DAILY_VIEW_MODES } from "@inkade/core/pure";
import { keymap } from "@tiptap/pm/keymap";
import { type Command, type Plugin, Selection, TextSelection } from "@tiptap/pm/state";
import type React from "react";
import { findScrollParent } from "../../reader/article-reader/reader-dom-helpers.ts";
import { createClientTempNodeId } from "../outline-diff-ops.ts";
import { createOutlineItemNode, getOutlineItemAttrs, outlineSchema } from "../outline-schema.ts";
import { guardBindingProtectedAction, indentOutlineSelection, outdentOutlineSelection } from "./outline-tree-commands.ts";
import {
  findEnclosingOutlineItem,
  findNoteInItem,
  findPreviousOutlineItemPos,
  getChildOutlineItems,
  getParaBoundsInItem,
} from "./pm-helpers.ts";
import type { OutlineDeferTarget, OutlineLatestState, PendingDeleteGuard } from "./types.ts";

export interface CreateOutlineKeymapOptions {
  readonly latestRef: React.RefObject<OutlineLatestState>;
  readonly undoHandler: Command;
  readonly redoHandler: Command;
  readonly executeToggleTodo: (itemPos: number, nodeId?: string | null) => void;
  readonly executeDeferNode: (
    itemPos: number,
    target: OutlineDeferTarget,
    knownNodeId?: string | null,
  ) => Promise<void>;
  readonly executeToggleCollapse: (itemPos: number, nodeId?: string | null) => void;
  readonly executeAddOrFocusNote: (itemPos: number, nodeId?: string | null) => void;
  readonly executeProtectedDelete: (
    itemPos: number,
    nodeId: string | null,
    sourceBindingId: string | null,
    force?: boolean,
  ) => void;
  readonly setDeleteGuard: (guard: PendingDeleteGuard | null) => void;
}

export function createOutlineKeymapPlugin({
  latestRef,
  undoHandler,
  redoHandler,
  executeToggleTodo,
  executeDeferNode,
  executeToggleCollapse,
  executeAddOrFocusNote,
  executeProtectedDelete,
  setDeleteGuard,
}: CreateOutlineKeymapOptions): Plugin {
  const isDocumentMode = (): boolean => latestRef.current.viewMode === DAILY_VIEW_MODES.byKey.Document;
  const isTopLevel = (info: ReturnType<typeof findEnclosingOutlineItem>): boolean =>
    info !== null && info.itemDepth === 1;

  const indentCommand: Command = (state, dispatch) => {
    if (latestRef.current.readOnly) return false;
    if (isDocumentMode() && isTopLevel(findEnclosingOutlineItem(state.selection.$from))) return true;
    indentOutlineSelection(state, dispatch);
    return true;
  };
  const outdentCommand: Command = (state, dispatch) => {
    if (latestRef.current.readOnly) return false;
    if (isDocumentMode() && isTopLevel(findEnclosingOutlineItem(state.selection.$from))) return true;
    outdentOutlineSelection(state, dispatch);
    return true;
  };

  const moveSiblingCommand =
    (direction: "up" | "down"): Command =>
    (state, dispatch) => {
      if (latestRef.current.readOnly) return false;
      const info = findEnclosingOutlineItem(state.selection.$from);
      if (!info) return false;

      const itemIndices: number[] = [];
      for (let i = 0; i < info.parent.childCount; i++) {
        if (info.parent.child(i).type.name === "outlineItem") itemIndices.push(i);
      }
      const posInItems = itemIndices.indexOf(info.indexInParent);
      const swapIdx = direction === "up" ? posInItems - 1 : posInItems + 1;
      if (posInItems < 0 || swapIdx < 0 || swapIdx >= itemIndices.length) return true;
      if (!dispatch) return true;

      const targetNode = info.parent.child(itemIndices[swapIdx]!);
      const cursorRel = state.selection.$from.parentOffset;
      let tr = state.tr;
      const newItemPos =
        direction === "up"
          ? info.itemPos - targetNode.nodeSize
          : info.itemPos + targetNode.nodeSize;

      if (direction === "up") {
        tr = tr.delete(info.itemPos, info.itemPos + info.item.nodeSize).insert(newItemPos, info.item);
      } else {
        const afterTargetPos = info.itemPos + info.item.nodeSize + targetNode.nodeSize;
        tr = tr.insert(afterTargetPos, info.item).delete(info.itemPos, info.itemPos + info.item.nodeSize);
      }
      tr = tr.setSelection(
        TextSelection.create(
          tr.doc,
          newItemPos + 2 + Math.min(cursorRel, info.item.child(0).content.size),
        ),
      );
      dispatch(tr);
      return true;
    };

  const enterCommand: Command = (state, dispatch) => {
    if (latestRef.current.readOnly) return false;
    const info = findEnclosingOutlineItem(state.selection.$from);
    if (!info) return false;
    if (!dispatch) return true;

    const attrs = getOutlineItemAttrs(info.item.attrs);
    const newTodoChecked = attrs.checked !== null ? false : null;
    const paraType = outlineSchema.nodes["outlineParagraph"];

    if (info.isNote) {
      const sibling = createOutlineItemNode({ nodeId: createClientTempNodeId(), checked: newTodoChecked });
      const insertPos = info.itemPos + info.item.nodeSize;
      const tr = state.tr.insert(insertPos, sibling);
      dispatch(tr.setSelection(TextSelection.create(tr.doc, insertPos + 2)));
      return true;
    }

    const para = info.item.child(0);
    const offset = state.selection.$from.parentOffset;
    const text = para.textContent;
    const childItems = getChildOutlineItems(info.item);

    const documentTopLevel = isDocumentMode() && isTopLevel(info);
    if (offset === text.length && childItems.length > 0 && !attrs.collapsed && !documentTopLevel) {
      const note = findNoteInItem(info.item, info.itemPos);
      const insertPos = info.itemPos + 1 + para.nodeSize + (note ? note.node.nodeSize : 0);
      const newChild = createOutlineItemNode({ nodeId: createClientTempNodeId(), checked: newTodoChecked });
      const tr = state.tr.insert(insertPos, newChild);
      dispatch(tr.setSelection(TextSelection.create(tr.doc, insertPos + 2)));
      return true;
    }

    if (offset === 0 && text.length > 0) {
      const newAbove = createOutlineItemNode({ nodeId: createClientTempNodeId(), checked: newTodoChecked });
      const tr = state.tr.insert(info.itemPos, newAbove);
      dispatch(tr.setSelection(TextSelection.create(tr.doc, info.itemPos + 2)));
      return true;
    }

    const afterText = text.slice(offset);
    const paraFrom = info.itemPos + 2;
    let tr = state.tr;
    if (offset < text.length) tr = tr.delete(paraFrom + offset, paraFrom + para.content.size);
    const mappedItemPos = tr.mapping.map(info.itemPos);
    const mappedItem = tr.doc.nodeAt(mappedItemPos);
    if (!mappedItem) return false;

    const insertPos = mappedItemPos + mappedItem.nodeSize;
    const trailingItem = createOutlineItemNode(
      { nodeId: createClientTempNodeId(), checked: newTodoChecked },
      [paraType.create(null, afterText.length > 0 ? [outlineSchema.text(afterText)] : [])],
    );
    tr = tr.insert(insertPos, trailingItem);
    dispatch(tr.setSelection(TextSelection.create(tr.doc, insertPos + 2)));
    return true;
  };

  const backspaceCommand: Command = (state, dispatch) => {
    if (latestRef.current.readOnly || !state.selection.empty || state.selection.$from.parentOffset !== 0) {
      return false;
    }
    const info = findEnclosingOutlineItem(state.selection.$from);
    if (!info) return false;

    if (info.isNote) {
      if (info.textNode.content.size !== 0) return true;
      if (!dispatch) return true;
      const noteInfo = findNoteInItem(info.item, info.itemPos);
      if (!noteInfo) return false;
      const tr = state.tr.delete(noteInfo.pos, noteInfo.pos + noteInfo.node.nodeSize);
      const bounds = getParaBoundsInItem(info.item, info.itemPos);
      dispatch(tr.setSelection(TextSelection.create(tr.doc, bounds.to)));
      return true;
    }

    const attrs = getOutlineItemAttrs(info.item.attrs);
    const paraText = info.textNode.textContent;
    const hasBlockedDescendants = getChildOutlineItems(info.item).length > 0 || Boolean(findNoteInItem(info.item, info.itemPos));

    if (paraText.length === 0) {
      if (info.itemDepth > 1) return outdentCommand(state, dispatch);
      if (hasBlockedDescendants) return true;
      if (
        guardBindingProtectedAction({
          nodeId: attrs.nodeId,
          sourceBindingId: attrs.sourceBindingId,
          bindingsCountByNode: latestRef.current.bindingsCountByNode,
          setDeleteGuard,
          shouldPrompt: Boolean(dispatch),
        })
      ) {
        return true;
      }
      if (state.doc.childCount <= 1) return true;
      if (isDocumentMode() && isTopLevel(info)) {
        if (!dispatch) return true;
        const prevPos = findPreviousOutlineItemPos(state.doc, info.itemPos);
        const prevItem = prevPos !== null ? state.doc.nodeAt(prevPos) : null;
        if (prevPos === null || !prevItem) return true;
        const joinPos = Math.min(
          getParaBoundsInItem(prevItem, prevPos).to,
          state.doc.content.size,
        );
        const tr = state.tr.delete(info.itemPos, info.itemPos + info.item.nodeSize);
        dispatch(tr.setSelection(TextSelection.create(tr.doc, joinPos)));
        return true;
      }
      if (dispatch) executeProtectedDelete(info.itemPos, attrs.nodeId, attrs.sourceBindingId);
      return true;
    }

    const prevPos = findPreviousOutlineItemPos(state.doc, info.itemPos);
    const prevItem = prevPos !== null ? state.doc.nodeAt(prevPos) : null;
    if (prevPos === null || !prevItem || prevItem.type.name !== "outlineItem") return true;

    if (
      guardBindingProtectedAction({
        nodeId: attrs.nodeId,
        sourceBindingId: attrs.sourceBindingId,
        bindingsCountByNode: latestRef.current.bindingsCountByNode,
        setDeleteGuard,
        shouldPrompt: Boolean(dispatch),
      }) ||
      hasBlockedDescendants
    ) {
      return true;
    }
    if (!dispatch) return true;

    const joinPos = getParaBoundsInItem(prevItem, prevPos).to;
    let tr = state.tr.insertText(paraText, joinPos);
    const mappedItemPos = tr.mapping.map(info.itemPos);
    const mappedItem = tr.doc.nodeAt(mappedItemPos);
    if (mappedItem) tr = tr.delete(mappedItemPos, mappedItemPos + mappedItem.nodeSize);
    dispatch(tr.setSelection(TextSelection.create(tr.doc, joinPos)));
    return true;
  };

  const moveToBlockEdgeCommand =
    (edge: "start" | "end", extendSelection: boolean): Command =>
    (state, dispatch) => {
      const { $head, anchor } = state.selection;
      if (!$head.parent.isTextblock) return false;
      const targetPos = edge === "start" ? $head.start() : $head.end();
      const nextSelection = extendSelection
        ? TextSelection.create(state.doc, anchor, targetPos)
        : TextSelection.create(state.doc, targetPos);
      if (dispatch) dispatch(state.tr.setSelection(nextSelection).scrollIntoView());
      return true;
    };

  const pageMoveCommand =
    (direction: "up" | "down"): Command =>
    (state, dispatch, view) => {
      const { head } = state.selection;
      let targetPos: number | null = null;
      if (view && typeof view.coordsAtPos === "function" && typeof view.posAtCoords === "function") {
        try {
          const currentCoords = view.coordsAtPos(head);
          const scrollParent = findScrollParent(view.dom);
          const viewportHeight =
            scrollParent && scrollParent.clientHeight > 0
              ? scrollParent.clientHeight
              : typeof window !== "undefined"
                ? window.innerHeight
                : 600;
          const deltaY = Math.max(240, Math.round(viewportHeight * 0.8));
          const targetTop = direction === "down" ? currentCoords.top + deltaY : currentCoords.top - deltaY;
          const hit = view.posAtCoords({ left: currentCoords.left, top: targetTop });
          if (hit && hit.pos !== head) targetPos = hit.pos;
        } catch {
          // Headless / JSDOM environments without layout metrics fall back to doc boundaries.
        }
      }
      const fallback = direction === "down" ? Selection.atEnd(state.doc) : Selection.atStart(state.doc);
      const resolvedTarget =
        targetPos !== null
          ? TextSelection.near(state.doc.resolve(targetPos), direction === "down" ? -1 : 1)
          : fallback;
      if (dispatch) dispatch(state.tr.setSelection(resolvedTarget).scrollIntoView());
      return true;
    };

  return keymap({
    "Mod-z": undoHandler,
    "Mod-Shift-z": redoHandler,
    "Mod-y": redoHandler,
    Home: moveToBlockEdgeCommand("start", false),
    "Shift-Home": moveToBlockEdgeCommand("start", true),
    End: moveToBlockEdgeCommand("end", false),
    "Shift-End": moveToBlockEdgeCommand("end", true),
    PageUp: pageMoveCommand("up"),
    PageDown: pageMoveCommand("down"),
    Tab: indentCommand,
    "Shift-Tab": outdentCommand,
    "Alt-ArrowUp": moveSiblingCommand("up"),
    "Alt-ArrowDown": moveSiblingCommand("down"),
    "Mod-Enter": (st, dispatch) => {
      const info = findEnclosingOutlineItem(st.selection.$from);
      if (!info) return false;
      if (dispatch) executeToggleTodo(info.itemPos, getOutlineItemAttrs(info.item.attrs).nodeId);
      return true;
    },
    "Alt-Enter": (st, dispatch) => {
      if (latestRef.current.readOnly || !latestRef.current.onDeferNode) return false;
      const info = findEnclosingOutlineItem(st.selection.$from);
      if (!info) return false;
      if (dispatch) void executeDeferNode(info.itemPos, "tomorrow", getOutlineItemAttrs(info.item.attrs).nodeId);
      return true;
    },
    "Mod-.": (st, dispatch) => {
      const info = findEnclosingOutlineItem(st.selection.$from);
      if (!info) return false;
      if (getChildOutlineItems(info.item).length === 0) return true;
      if (dispatch) executeToggleCollapse(info.itemPos, getOutlineItemAttrs(info.item.attrs).nodeId);
      return true;
    },
    "Shift-Enter": (st, dispatch) => {
      const info = findEnclosingOutlineItem(st.selection.$from);
      if (!info) return false;
      if (dispatch) {
        if (info.isNote) {
          dispatch(st.tr.setSelection(TextSelection.create(st.doc, getParaBoundsInItem(info.item, info.itemPos).to)));
        } else {
          executeAddOrFocusNote(info.itemPos, getOutlineItemAttrs(info.item.attrs).nodeId);
        }
      }
      return true;
    },
    Enter: enterCommand,
    Backspace: backspaceCommand,
  });
}
