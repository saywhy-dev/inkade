import type { OutlineNode, OutlineNodeId } from "@inkade/core";
import type { Schema } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { createClientTempNodeId } from "../outline-diff-ops.ts";
import { createOutlineItemNode, getOutlineItemAttrs } from "../outline-schema.ts";
import {
  buildSinglePMItemFromNode,
  type CapturedSelectionAnchor,
  findSiblingInsertPosInContainer,
  restoreHumanCaretSelection,
} from "./outline-reconcile-helpers.ts";
import { findItemPosByNodeId, findNoteInItem, markExternalSyncTr } from "./pm-helpers.ts";

export interface ReconcileDeltaPlan {
  readonly state: EditorState;
  readonly schema: Schema;
  readonly scopedRootId: OutlineNodeId | null;
  readonly serverById: ReadonlyMap<OutlineNodeId, OutlineNode>;
  readonly serverChildrenMap: ReadonlyMap<OutlineNodeId | null, readonly OutlineNode[]>;
  readonly deletedIds: readonly OutlineNodeId[];
  readonly updatedIds: readonly OutlineNodeId[];
  readonly insertedNodes: readonly OutlineNode[];
  readonly movedNodes: readonly OutlineNode[];
  readonly isEmptySinglePlaceholder: boolean;
  readonly emptyPlaceholderId: string | null;
  readonly capturedSel: CapturedSelectionAnchor | null;
  readonly isComposing: boolean;
}

/** Applies Phases 1-4 reconcile deltas onto a single external-sync ProseMirror transaction. */
export function applyReconcileDeltasToDoc(plan: ReconcileDeltaPlan): Transaction | null {
  const {
    state,
    schema,
    scopedRootId,
    serverById,
    serverChildrenMap,
    deletedIds,
    updatedIds,
    insertedNodes,
    movedNodes,
    isEmptySinglePlaceholder,
    emptyPlaceholderId,
    capturedSel,
    isComposing,
  } = plan;

  const tr = state.tr;
  const noteType = schema.nodes["outlineNote"]!;

  for (const delId of deletedIds) {
    const pos = findItemPosByNodeId(tr.doc, delId);
    const node = pos !== null ? tr.doc.nodeAt(pos) : null;
    if (pos === null || !node || node.type.name !== "outlineItem") continue;
    if (tr.doc.childCount === 1 && pos === 0) {
      tr.replaceWith(0, node.nodeSize, createOutlineItemNode({ nodeId: createClientTempNodeId() }, undefined, schema));
    } else {
      tr.delete(pos, pos + node.nodeSize);
    }
  }

  for (const id of updatedIds) {
    const srv = serverById.get(id);
    const pos = srv ? findItemPosByNodeId(tr.doc, id) : null;
    let pmItem = pos !== null ? tr.doc.nodeAt(pos) : null;
    if (!srv || pos === null || !pmItem || pmItem.type.name !== "outlineItem") continue;

    const cur = getOutlineItemAttrs(pmItem.attrs);
    const nextAttrs = {
      nodeId: srv.id,
      checked: srv.checked,
      collapsed: srv.collapsed,
      authorType: srv.authorType,
      sourceBindingId: srv.sourceBindingId,
      mirrorOfNodeId: srv.mirrorOfNodeId ?? null,
      rolledOverToDocId: srv.rolledOverToDocId ?? null,
    };
    if (
      cur.checked !== nextAttrs.checked ||
      cur.collapsed !== nextAttrs.collapsed ||
      cur.authorType !== nextAttrs.authorType ||
      cur.sourceBindingId !== nextAttrs.sourceBindingId ||
      cur.mirrorOfNodeId !== nextAttrs.mirrorOfNodeId ||
      cur.rolledOverToDocId !== nextAttrs.rolledOverToDocId
    ) {
      tr.setNodeMarkup(pos, undefined, { ...pmItem.attrs, ...nextAttrs });
      pmItem = tr.doc.nodeAt(pos)!;
    }

    const para = pmItem.child(0);
    if (para.textContent !== srv.contentMarkdown) {
      const paraFrom = pos + 2;
      tr.replaceWith(paraFrom, paraFrom + para.content.size, srv.contentMarkdown.length > 0 ? [schema.text(srv.contentMarkdown)] : []);
      pmItem = tr.doc.nodeAt(pos)!;
    }

    const nextNoteText = srv.noteMarkdown ?? "";
    const noteInfo = findNoteInItem(pmItem, pos);
    if (nextNoteText.length > 0) {
      if (noteInfo && noteInfo.node.textContent !== nextNoteText) {
        tr.replaceWith(noteInfo.pos + 1, noteInfo.pos + 1 + noteInfo.node.content.size, [schema.text(nextNoteText)]);
      } else if (!noteInfo) {
        tr.insert(pos + 1 + pmItem.child(0).nodeSize, noteType.create(null, [schema.text(nextNoteText)]));
      }
    } else if (noteInfo) {
      tr.delete(noteInfo.pos, noteInfo.pos + noteInfo.node.nodeSize);
    }
  }

  let insertedAny = false;
  for (const srv of insertedNodes) {
    if (findItemPosByNodeId(tr.doc, srv.id) !== null) continue;
    const isTopLevel = srv.parentNodeId === scopedRootId;
    let insertPos: number | null = null;
    if (isTopLevel) {
      insertPos = findSiblingInsertPosInContainer(tr.doc, 0, true, srv.id, serverChildrenMap.get(scopedRootId) ?? []);
    } else if (srv.parentNodeId) {
      const parentPos = findItemPosByNodeId(tr.doc, srv.parentNodeId);
      const parentNode = parentPos !== null ? tr.doc.nodeAt(parentPos) : null;
      if (parentPos !== null && parentNode?.type.name === "outlineItem") {
        insertPos = findSiblingInsertPosInContainer(parentNode, parentPos, false, srv.id, serverChildrenMap.get(srv.parentNodeId) ?? []);
      }
    }
    if (insertPos !== null) {
      tr.insert(insertPos, buildSinglePMItemFromNode(srv, schema));
      insertedAny = true;
    }
  }

  if (isEmptySinglePlaceholder && insertedAny && tr.doc.childCount > 1) {
    const placeholderPos = emptyPlaceholderId ? findItemPosByNodeId(tr.doc, emptyPlaceholderId) : 0;
    const placeholderNode = placeholderPos !== null ? tr.doc.nodeAt(placeholderPos) : null;
    if (placeholderPos !== null && placeholderNode?.type.name === "outlineItem") {
      tr.delete(placeholderPos, placeholderPos + placeholderNode.nodeSize);
    }
  }

  for (const srv of movedNodes) {
    const pos = findItemPosByNodeId(tr.doc, srv.id);
    const movingNode = pos !== null ? tr.doc.nodeAt(pos) : null;
    if (pos === null || !movingNode || movingNode.type.name !== "outlineItem") continue;
    const isTopLevel = srv.parentNodeId === scopedRootId;
    if (!isTopLevel) {
      const checkParentPos = srv.parentNodeId ? findItemPosByNodeId(tr.doc, srv.parentNodeId) : null;
      const checkParentNode = checkParentPos !== null ? tr.doc.nodeAt(checkParentPos) : null;
      if (checkParentPos === null || !checkParentNode || checkParentNode.type.name !== "outlineItem") continue;
      if (checkParentPos >= pos && checkParentPos < pos + movingNode.nodeSize) continue;
    }
    tr.delete(pos, pos + movingNode.nodeSize);
    if (isTopLevel) {
      tr.insert(findSiblingInsertPosInContainer(tr.doc, 0, true, srv.id, serverChildrenMap.get(scopedRootId) ?? []), movingNode);
    } else if (srv.parentNodeId) {
      const parentPos = findItemPosByNodeId(tr.doc, srv.parentNodeId);
      const parentNode = parentPos !== null ? tr.doc.nodeAt(parentPos) : null;
      if (parentPos !== null && parentNode?.type.name === "outlineItem") {
        tr.insert(findSiblingInsertPosInContainer(parentNode, parentPos, false, srv.id, serverChildrenMap.get(srv.parentNodeId) ?? []), movingNode);
      } else {
        tr.insert(pos, movingNode);
      }
    } else {
      tr.insert(pos, movingNode);
    }
  }

  if (!tr.docChanged) return null;
  if (capturedSel) restoreHumanCaretSelection(tr, capturedSel, isComposing);
  markExternalSyncTr(tr);
  return tr;
}
