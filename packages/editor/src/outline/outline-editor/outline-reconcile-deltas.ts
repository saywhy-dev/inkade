import type { OutlineNode, OutlineNodeId } from "@inkade/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { createClientTempNodeId } from "../outline-diff-ops.ts";
import { createOutlineItemNode, getOutlineItemAttrs } from "../outline-schema.ts";
import {
  buildSinglePMItemFromNode,
  findSiblingInsertPosInContainer,
} from "./outline-reconcile-helpers.ts";
import { findItemPosByNodeId, findNoteInItem } from "./pm-helpers.ts";

function isOutlineItem(node: PMNode | null | undefined): node is PMNode {
  return node !== null && node !== undefined && node.type.name === "outlineItem";
}

/** Finds the live position of an `outlineItem` node, or `null` when it is absent. */
function locateItem(tr: Transaction, nodeId: OutlineNodeId): { pos: number; node: PMNode } | null {
  const pos = findItemPosByNodeId(tr.doc, nodeId);
  const node = pos !== null ? tr.doc.nodeAt(pos) : null;
  return pos !== null && isOutlineItem(node) ? { pos, node } : null;
}

/** Phase 1 — deletions. Deletes the last remaining item's content instead of the item itself, returning the synthetic placeholder ID if one was created. */
export function applyDeletedDeltas(
  tr: Transaction,
  schema: Schema,
  deletedIds: readonly OutlineNodeId[],
): string | null {
  let syntheticPlaceholderId: string | null = null;
  for (const delId of deletedIds) {
    const target = locateItem(tr, delId);
    if (!target) continue;
    if (tr.doc.childCount === 1 && target.pos === 0) {
      syntheticPlaceholderId = createClientTempNodeId();
      tr.replaceWith(
        0,
        target.node.nodeSize,
        createOutlineItemNode({ nodeId: syntheticPlaceholderId }, undefined, schema),
      );
    } else {
      tr.delete(target.pos, target.pos + target.node.nodeSize);
    }
  }
  return syntheticPlaceholderId;
}

/** Field-level deltas that live on the `outlineItem` attrs (checked/collapsed/bindings). */
function hasItemAttrsDelta(pmItem: PMNode, srv: OutlineNode): boolean {
  const cur = getOutlineItemAttrs(pmItem.attrs);
  return (
    cur.checked !== srv.checked ||
    cur.collapsed !== srv.collapsed ||
    cur.authorType !== srv.authorType ||
    cur.sourceBindingId !== srv.sourceBindingId ||
    cur.mirrorOfNodeId !== (srv.mirrorOfNodeId ?? null) ||
    cur.rolledOverToDocId !== (srv.rolledOverToDocId ?? null)
  );
}

function nextItemAttrs(srv: OutlineNode): Record<string, unknown> {
  return {
    nodeId: srv.id,
    checked: srv.checked,
    collapsed: srv.collapsed,
    authorType: srv.authorType,
    sourceBindingId: srv.sourceBindingId,
    mirrorOfNodeId: srv.mirrorOfNodeId ?? null,
    rolledOverToDocId: srv.rolledOverToDocId ?? null,
  };
}

function applyItemAttrsDelta(tr: Transaction, pos: number, pmItem: PMNode, srv: OutlineNode): PMNode {
  if (!hasItemAttrsDelta(pmItem, srv)) return pmItem;
  tr.setNodeMarkup(pos, undefined, { ...pmItem.attrs, ...nextItemAttrs(srv) });
  return tr.doc.nodeAt(pos) ?? pmItem;
}

/** Replaces the item's paragraph text only when the server markdown differs. */
function applyItemContentDelta(
  tr: Transaction,
  schema: Schema,
  pos: number,
  pmItem: PMNode,
  srv: OutlineNode,
): PMNode {
  const para = pmItem.child(0);
  if (para.textContent === srv.contentMarkdown) return pmItem;
  const paraFrom = pos + 2;
  const replacement = srv.contentMarkdown.length > 0 ? [schema.text(srv.contentMarkdown)] : [];
  tr.replaceWith(paraFrom, paraFrom + para.content.size, replacement);
  return tr.doc.nodeAt(pos) ?? pmItem;
}

/** Replaces / inserts / removes the item's companion `outlineNote` node. */
function applyItemNoteDelta(
  tr: Transaction,
  schema: Schema,
  pos: number,
  pmItem: PMNode,
  srv: OutlineNode,
): PMNode {
  const noteType = schema.nodes["outlineNote"]!;
  const nextNoteText = srv.noteMarkdown ?? "";
  const noteInfo = findNoteInItem(pmItem, pos);
  if (nextNoteText.length > 0) {
    if (noteInfo && noteInfo.node.textContent !== nextNoteText) {
      tr.replaceWith(noteInfo.pos + 1, noteInfo.pos + 1 + noteInfo.node.content.size, [
        schema.text(nextNoteText),
      ]);
    } else if (!noteInfo) {
      tr.insert(pos + 1 + pmItem.child(0).nodeSize, noteType.create(null, [schema.text(nextNoteText)]));
    }
    return tr.doc.nodeAt(pos) ?? pmItem;
  }
  if (noteInfo) tr.delete(noteInfo.pos, noteInfo.pos + noteInfo.node.nodeSize);
  return tr.doc.nodeAt(pos) ?? pmItem;
}

function applyUpdatedItemDelta(
  tr: Transaction,
  schema: Schema,
  id: OutlineNodeId,
  srv: OutlineNode,
): void {
  const target = locateItem(tr, id);
  if (!target) return;
  const { pos } = target;
  let pmItem = applyItemAttrsDelta(tr, pos, target.node, srv);
  pmItem = applyItemContentDelta(tr, schema, pos, pmItem, srv);
  applyItemNoteDelta(tr, schema, pos, pmItem, srv);
}

/** Phase 2 — in-place field/content/note updates for nodes that still exist locally. */
export function applyUpdatedDeltas(
  tr: Transaction,
  schema: Schema,
  serverById: ReadonlyMap<OutlineNodeId, OutlineNode>,
  updatedIds: readonly OutlineNodeId[],
): void {
  for (const id of updatedIds) {
    const srv = serverById.get(id);
    if (srv) applyUpdatedItemDelta(tr, schema, id, srv);
  }
}

function resolveInsertPos(
  tr: Transaction,
  scopedRootId: OutlineNodeId | null,
  srv: OutlineNode,
  serverChildrenMap: ReadonlyMap<OutlineNodeId | null, readonly OutlineNode[]>,
): number | null {
  if (srv.parentNodeId === scopedRootId) {
    return findSiblingInsertPosInContainer(
      tr.doc,
      0,
      true,
      srv.id,
      serverChildrenMap.get(scopedRootId) ?? [],
    );
  }
  if (!srv.parentNodeId) return null;
  const parentPos = findItemPosByNodeId(tr.doc, srv.parentNodeId);
  const parentNode = parentPos !== null ? tr.doc.nodeAt(parentPos) : null;
  if (parentPos === null || !isOutlineItem(parentNode)) return null;
  return findSiblingInsertPosInContainer(
    parentNode,
    parentPos,
    false,
    srv.id,
    serverChildrenMap.get(srv.parentNodeId) ?? [],
  );
}

/** Phase 3 — insert newly created server nodes, returning whether anything was inserted. */
export function applyInsertedDeltas(
  tr: Transaction,
  schema: Schema,
  scopedRootId: OutlineNodeId | null,
  insertedNodes: readonly OutlineNode[],
  serverChildrenMap: ReadonlyMap<OutlineNodeId | null, readonly OutlineNode[]>,
): boolean {
  let insertedAny = false;
  for (const srv of insertedNodes) {
    if (findItemPosByNodeId(tr.doc, srv.id) !== null) continue;
    const insertPos = resolveInsertPos(tr, scopedRootId, srv, serverChildrenMap);
    if (insertPos === null) continue;
    tr.insert(insertPos, buildSinglePMItemFromNode(srv, schema));
    insertedAny = true;
  }
  return insertedAny;
}

/** Drops the empty-state placeholder once real items were inserted next to it. */
export function removeEmptyPlaceholderIfInserted(
  tr: Transaction,
  isEmptySinglePlaceholder: boolean,
  emptyPlaceholderId: string | null,
  insertedAny: boolean,
): void {
  if (!isEmptySinglePlaceholder || !insertedAny || tr.doc.childCount <= 1) return;
  const placeholderPos = emptyPlaceholderId ? findItemPosByNodeId(tr.doc, emptyPlaceholderId) : 0;
  const placeholderNode = placeholderPos !== null ? tr.doc.nodeAt(placeholderPos) : null;
  if (placeholderPos === null || !isOutlineItem(placeholderNode)) return;
  tr.delete(placeholderPos, placeholderPos + placeholderNode.nodeSize);
}

/** Rejects moves whose destination parent disappeared or now lives inside the moving node. */
function isMoveDestinationValid(
  tr: Transaction,
  scopedRootId: OutlineNodeId | null,
  srv: OutlineNode,
  pos: number,
  movingNode: PMNode,
): boolean {
  if (srv.parentNodeId === scopedRootId) return true;
  const checkParentPos = srv.parentNodeId ? findItemPosByNodeId(tr.doc, srv.parentNodeId) : null;
  const checkParentNode = checkParentPos !== null ? tr.doc.nodeAt(checkParentPos) : null;
  if (checkParentPos === null || !isOutlineItem(checkParentNode)) return false;
  return checkParentPos < pos || checkParentPos >= pos + movingNode.nodeSize;
}

/** Re-inserts a moved node at its new sibling position, falling back to the original slot. */
function reinsertMovedNode(
  tr: Transaction,
  scopedRootId: OutlineNodeId | null,
  srv: OutlineNode,
  fallbackPos: number,
  movingNode: PMNode,
  serverChildrenMap: ReadonlyMap<OutlineNodeId | null, readonly OutlineNode[]>,
): void {
  const isTopLevel = srv.parentNodeId === scopedRootId;
  const parentPos = srv.parentNodeId ? findItemPosByNodeId(tr.doc, srv.parentNodeId) : null;
  const parentNode = parentPos !== null ? tr.doc.nodeAt(parentPos) : null;
  if (isTopLevel) {
    tr.insert(
      findSiblingInsertPosInContainer(
        tr.doc,
        0,
        true,
        srv.id,
        serverChildrenMap.get(scopedRootId) ?? [],
      ),
      movingNode,
    );
    return;
  }
  if (parentPos !== null && isOutlineItem(parentNode)) {
    tr.insert(
      findSiblingInsertPosInContainer(
        parentNode,
        parentPos,
        false,
        srv.id,
        serverChildrenMap.get(srv.parentNodeId) ?? [],
      ),
      movingNode,
    );
    return;
  }
  tr.insert(fallbackPos, movingNode);
}

/** Phase 4 — re-parent / re-order moved nodes. */
export function applyMovedDeltas(
  tr: Transaction,
  scopedRootId: OutlineNodeId | null,
  movedNodes: readonly OutlineNode[],
  serverChildrenMap: ReadonlyMap<OutlineNodeId | null, readonly OutlineNode[]>,
): void {
  for (const srv of movedNodes) {
    const target = locateItem(tr, srv.id);
    if (!target) continue;
    const { pos, node: movingNode } = target;
    if (!isMoveDestinationValid(tr, scopedRootId, srv, pos, movingNode)) continue;
    tr.delete(pos, pos + movingNode.nodeSize);
    reinsertMovedNode(tr, scopedRootId, srv, pos, movingNode, serverChildrenMap);
  }
}
