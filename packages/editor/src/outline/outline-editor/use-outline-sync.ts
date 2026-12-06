import {
  asOutlineNodeId,
  collectSubtreeIds,
  type AdeThreadBinding,
  type BatchOutlineNodesResult,
  type DocumentId,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
  type ThreadBindingId,
} from "@inkade/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { useCallback, useEffect, useRef, useState } from "react";
import { useDebounceCallback } from "usehooks-ts";
import type * as Y from "yjs";
import {
  createClientTempNodeId,
  isNodeBindingProtected,
  outlineToProseMirrorDoc,
  prosemirrorToOutlineBatchOps,
} from "../outline-diff-ops.ts";
import {
  buildOutlineChildrenMap,
  cycleTodoState,
  toggleTodoCheckedState,
} from "../outline-helpers.ts";
import { getOutlineItemAttrs, outlineSchema } from "../outline-schema.ts";
import {
  applyTempIdMapToDoc,
  applyTempIdMapToState,
  findEnclosingOutlineItem,
  findItemPosByNodeId,
  findNoteInItem,
  findPreviousOutlineItemPos,
  getChildOutlineItems,
  getParaBoundsInItem,
  resolveOutlineItemPos,
} from "./pm-helpers.ts";
import type {
  OutlineDeferTarget,
  OutlineLatestState,
  PendingDeleteGuard,
} from "./types.ts";

const OUTLINE_SYNC_DEBOUNCE_OPTIONS = { maxWait: 2000 } as const;

export interface UseOutlineSyncOptions {
  readonly viewRef: React.RefObject<EditorView | null>;
  readonly editorHostRef: React.RefObject<HTMLDivElement | null>;
  readonly metaSlotsMapRef: React.RefObject<Map<string, HTMLElement>>;
  readonly lastSyncedNodesRef: React.RefObject<readonly OutlineNode[]>;
  readonly pendingFlushRef: React.RefObject<boolean>;
  readonly inFlightBatchRef: React.RefObject<boolean>;
  readonly inFlightPromiseRef: React.RefObject<Promise<BatchOutlineNodesResult | null> | null>;
  readonly isApplyingExternalRef: React.RefObject<boolean>;
  readonly latestRef: React.RefObject<OutlineLatestState>;
  readonly nodes: readonly OutlineNode[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly focusRootId: OutlineNodeId | null;
  readonly highlightedNodeId?: OutlineNodeId | null | undefined;
  readonly collaborativeDoc?: Y.Doc | undefined;
  readonly syncFragmentName: string;
  readonly onCommitFocusRootId?:
    | ((nextId: OutlineNodeId | null, notifyParent: boolean) => void)
    | undefined;
  readonly isComposingIme?: boolean | undefined;
  readonly syncDebounceMs?: number | undefined;
}

interface PmItemSnapshot {
  readonly nodeId: string | null;
  readonly parentId: string | null;
  readonly contentMarkdown: string;
  readonly noteMarkdown: string;
  readonly checked: boolean | null;
  readonly collapsed: boolean;
  readonly authorType: "human" | "agent";
  readonly sourceBindingId: ThreadBindingId | null;
  readonly mirrorOfNodeId: OutlineNodeId | null;
  readonly rolledOverToDocId: DocumentId | null;
  readonly childIds: readonly (string | null)[];
}

function longestIncreasingSubsequenceIds(
  orderedIds: readonly OutlineNodeId[],
  rankById: ReadonlyMap<OutlineNodeId, number>,
): Set<OutlineNodeId> {
  if (orderedIds.length === 0) return new Set();
  const tails: number[] = [];
  const tailIndices: number[] = [];
  const prevIndex = new Array<number>(orderedIds.length).fill(-1);

  for (let i = 0; i < orderedIds.length; i++) {
    const id = orderedIds[i]!;
    const rank = rankById.get(id);
    if (rank === undefined) continue;

    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((tails[mid] ?? 0) < rank) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = rank;
    tailIndices[lo] = i;
    prevIndex[i] = lo > 0 ? (tailIndices[lo - 1] ?? -1) : -1;
  }

  const keep = new Set<OutlineNodeId>();
  let cur = tailIndices[tails.length - 1] ?? -1;
  while (cur >= 0) {
    const id = orderedIds[cur];
    if (id) keep.add(id);
    cur = prevIndex[cur] ?? -1;
  }
  return keep;
}

function areNodesFieldEquivalent(a: OutlineNode, b: OutlineNode): boolean {
  return (
    a.contentMarkdown === b.contentMarkdown &&
    (a.noteMarkdown ?? "") === (b.noteMarkdown ?? "") &&
    a.checked === b.checked &&
    a.collapsed === b.collapsed &&
    a.authorType === b.authorType &&
    a.sourceBindingId === b.sourceBindingId &&
    (a.mirrorOfNodeId ?? null) === (b.mirrorOfNodeId ?? null) &&
    (a.rolledOverToDocId ?? null) === (b.rolledOverToDocId ?? null)
  );
}

function areNodesStructurallyEquivalent(a: OutlineNode, b: OutlineNode): boolean {
  return (
    areNodesFieldEquivalent(a, b) &&
    a.parentNodeId === b.parentNodeId &&
    a.orderKey === b.orderKey &&
    a.deletedAt === b.deletedAt
  );
}

function findSiblingInsertPosInContainer(
  container: PMNode,
  containerPos: number,
  isRoot: boolean,
  targetId: OutlineNodeId,
  serverSiblings: readonly OutlineNode[],
): number {
  const serverRank = new Map<string, number>();
  serverSiblings.forEach((n, idx) => serverRank.set(n.id, idx));
  const targetRank = serverRank.get(targetId) ?? Number.MAX_SAFE_INTEGER;

  let offset = isRoot ? 0 : containerPos + 1;
  for (let i = 0; i < container.childCount; i++) {
    const child = container.child(i);
    if (child.type.name === "outlineItem") {
      const childId = getOutlineItemAttrs(child.attrs).nodeId;
      const childRank = childId ? serverRank.get(childId) : undefined;
      if (childRank !== undefined && childRank > targetRank) {
        return offset;
      }
    }
    offset += child.nodeSize;
  }
  return offset;
}

function buildSinglePMItemFromNode(node: OutlineNode, schema: Schema): PMNode {
  const itemType = schema.nodes["outlineItem"]!;
  const paraType = schema.nodes["outlineParagraph"]!;
  const noteType = schema.nodes["outlineNote"]!;

  const children: PMNode[] = [
    paraType.create(
      null,
      node.contentMarkdown.length > 0 ? [schema.text(node.contentMarkdown)] : [],
    ),
  ];
  if (node.noteMarkdown && node.noteMarkdown.length > 0) {
    children.push(noteType.create(null, [schema.text(node.noteMarkdown)]));
  }
  return itemType.create(
    {
      nodeId: node.id,
      checked: node.checked,
      collapsed: node.collapsed,
      authorType: node.authorType,
      sourceBindingId: node.sourceBindingId,
      mirrorOfNodeId: node.mirrorOfNodeId ?? null,
      rolledOverToDocId: node.rolledOverToDocId ?? null,
    },
    children,
  );
}

function resolveCaretPosInDoc(
  doc: PMNode,
  nodeId: string,
  preferNote: boolean,
  offset: number,
): number | null {
  const itemPos = findItemPosByNodeId(doc, nodeId);
  if (itemPos === null) return null;
  const item = doc.nodeAt(itemPos);
  if (!item || item.type.name !== "outlineItem") return null;

  if (preferNote) {
    const noteInfo = findNoteInItem(item, itemPos);
    if (noteInfo) {
      const clamped = Math.min(Math.max(0, offset), noteInfo.node.content.size);
      return noteInfo.pos + 1 + clamped;
    }
  }

  const bounds = getParaBoundsInItem(item, itemPos);
  const maxLen = bounds.to - bounds.from;
  return bounds.from + Math.min(Math.max(0, offset), maxLen);
}

function mergeBatchResultWithExternalNodes(
  currentSynced: readonly OutlineNode[],
  startNodes: readonly OutlineNode[],
  result: BatchOutlineNodesResult,
): OutlineNode[] {
  const startById = new Map<OutlineNodeId, OutlineNode>(startNodes.map((n) => [n.id, n]));
  const currentById = new Map<OutlineNodeId, OutlineNode>(currentSynced.map((n) => [n.id, n]));
  const deletedByBatch = new Set<OutlineNodeId>(result.deletedIds);
  const mutatedByBatch = new Map<OutlineNodeId, OutlineNode>();
  for (const n of result.created) mutatedByBatch.set(n.id, n);
  for (const n of result.updated) mutatedByBatch.set(n.id, n);
  for (const n of result.moved) mutatedByBatch.set(n.id, n);

  const merged = new Map<OutlineNodeId, OutlineNode>();
  for (const n of result.nodes) {
    merged.set(n.id, n);
  }

  for (const n of currentSynced) {
    if (deletedByBatch.has(n.id)) continue;
    const batchNode = mutatedByBatch.get(n.id);
    if (batchNode) {
      merged.set(n.id, batchNode);
      continue;
    }
    const startNode = startById.get(n.id);
    const inResult = merged.get(n.id);
    const changedBySse =
      !startNode || !areNodesStructurallyEquivalent(n, startNode) || n.updatedAt !== startNode.updatedAt;
    if (changedBySse && (!inResult || (startNode && areNodesStructurallyEquivalent(inResult, startNode)))) {
      merged.set(n.id, n);
    }
  }

  for (const [id, startNode] of startById.entries()) {
    if (!currentById.has(id) && !mutatedByBatch.has(id) && !deletedByBatch.has(id)) {
      const inResult = merged.get(id);
      if (inResult && areNodesStructurallyEquivalent(inResult, startNode)) {
        merged.delete(id);
      }
    }
  }

  return [...merged.values()];
}

function reconcileExternalNodesIntoDoc(params: {
  readonly state: EditorState;
  readonly schema: Schema;
  readonly baseNodes: readonly OutlineNode[];
  readonly serverNodes: readonly OutlineNode[];
  readonly focusRootId: OutlineNodeId | null;
  readonly hasEditorFocus: boolean;
  readonly isComposing: boolean;
  readonly inFlightOps: readonly OutlineBatchOperation[];
}): {
  readonly tr: Transaction | null;
  readonly nextLastSyncedNodes: readonly OutlineNode[];
} {
  const {
    state,
    schema,
    baseNodes,
    serverNodes,
    focusRootId,
    hasEditorFocus,
    isComposing,
    inFlightOps,
  } = params;

  const activeBase = baseNodes.filter((n) => n.deletedAt === null);
  const baseById = new Map<OutlineNodeId, OutlineNode>(activeBase.map((n) => [n.id, n]));
  const activeServer = serverNodes.filter((n) => n.deletedAt === null);
  const serverById = new Map<OutlineNodeId, OutlineNode>(activeServer.map((n) => [n.id, n]));

  const scopedRootId =
    focusRootId !== null && serverById.has(focusRootId) ? focusRootId : null;

  const serverChildrenMap = buildOutlineChildrenMap(activeServer);
  const baseChildrenMap = buildOutlineChildrenMap(activeBase);

  const scopedServerIds = scopedRootId
    ? new Set(collectSubtreeIds(activeServer, scopedRootId, { activeOnly: true }))
    : new Set(activeServer.map((n) => n.id));
  const scopedBaseIds =
    scopedRootId && baseById.has(scopedRootId)
      ? new Set(collectSubtreeIds(activeBase, scopedRootId, { activeOnly: true }))
      : scopedRootId
        ? new Set<OutlineNodeId>()
        : new Set(activeBase.map((n) => n.id));

  // 1. Capture live selection anchor before touching doc
  const sel = state.selection;
  const anchorInfo = findEnclosingOutlineItem(sel.$anchor);
  const headInfo = findEnclosingOutlineItem(sel.$head);
  const anchorNodeId = anchorInfo ? getOutlineItemAttrs(anchorInfo.item.attrs).nodeId : null;
  const anchorIsNote = anchorInfo ? anchorInfo.isNote : false;
  const anchorOffset = anchorInfo ? sel.$anchor.parentOffset : 0;
  const anchorItemPos = anchorInfo ? anchorInfo.itemPos : -1;
  const headNodeId = headInfo ? getOutlineItemAttrs(headInfo.item.attrs).nodeId : null;
  const headIsNote = headInfo ? headInfo.isNote : false;
  const headOffset = headInfo ? sel.$head.parentOffset : 0;

  // 2. Snapshot current PM doc
  const pmById = new Map<string, PmItemSnapshot>();
  const pmChildrenByParent = new Map<string | null, (string | null)[]>();

  function snapshotContainer(container: PMNode, parentId: string | null): (string | null)[] {
    const childIds: (string | null)[] = [];
    for (let i = 0; i < container.childCount; i++) {
      const child = container.child(i);
      if (child.type.name !== "outlineItem") continue;
      const attrs = getOutlineItemAttrs(child.attrs);
      let contentMarkdown = "";
      let noteMarkdown = "";
      for (let j = 0; j < child.childCount; j++) {
        const grand = child.child(j);
        if (grand.type.name === "outlineParagraph") contentMarkdown = grand.textContent;
        else if (grand.type.name === "outlineNote") noteMarkdown = grand.textContent;
      }
      const nestedChildIds = snapshotContainer(child, attrs.nodeId);
      childIds.push(attrs.nodeId);
      if (attrs.nodeId) {
        pmById.set(attrs.nodeId, {
          nodeId: attrs.nodeId,
          parentId,
          contentMarkdown,
          noteMarkdown,
          checked: attrs.checked,
          collapsed: attrs.collapsed,
          authorType: attrs.authorType,
          sourceBindingId: attrs.sourceBindingId,
          mirrorOfNodeId: attrs.mirrorOfNodeId,
          rolledOverToDocId: attrs.rolledOverToDocId,
          childIds: nestedChildIds,
        });
      }
    }
    pmChildrenByParent.set(parentId, childIds);
    return childIds;
  }

  snapshotContainer(state.doc, scopedRootId);

  let emptyPlaceholderId: string | null = null;
  let isEmptySinglePlaceholder = false;
  if (activeBase.length === 0 && state.doc.childCount === 1) {
    const onlyItem = state.doc.child(0);
    if (onlyItem.type.name === "outlineItem") {
      const attrs = getOutlineItemAttrs(onlyItem.attrs);
      const isKnownBase = attrs.nodeId ? baseById.has(asOutlineNodeId(attrs.nodeId)) : false;
      const hasNote = Boolean(findNoteInItem(onlyItem, 0));
      const hasChildren = getChildOutlineItems(onlyItem).length > 0;
      if (
        !isKnownBase &&
        onlyItem.child(0).textContent === "" &&
        !hasNote &&
        attrs.checked === null &&
        !hasChildren
      ) {
        isEmptySinglePlaceholder = true;
        emptyPlaceholderId = attrs.nodeId;
      }
    }
  }

  // 3. Classify protection (locally dirty, locally created, or active focus/composition)
  const fieldsDirtySet = new Set<string>();
  const parentDirtySet = new Set<string>();
  const activeFocusSet = new Set<string>();

  for (const [id, pm] of pmById.entries()) {
    const base = baseById.get(asOutlineNodeId(id));
    if (!base) {
      fieldsDirtySet.add(id);
      parentDirtySet.add(id);
    } else {
      const fieldsDirty =
        pm.contentMarkdown !== base.contentMarkdown ||
        pm.noteMarkdown !== (base.noteMarkdown ?? "") ||
        pm.checked !== base.checked ||
        pm.collapsed !== base.collapsed ||
        pm.mirrorOfNodeId !== (base.mirrorOfNodeId ?? null);
      if (fieldsDirty) {
        fieldsDirtySet.add(id);
      }
      if (pm.parentId !== base.parentNodeId) {
        parentDirtySet.add(id);
      }
    }
    if ((hasEditorFocus || isComposing) && (anchorNodeId === id || headNodeId === id)) {
      activeFocusSet.add(id);
    }
  }

  const isDirectlyProtected = (id: string): boolean =>
    fieldsDirtySet.has(id) || activeFocusSet.has(id);

  const protectedDescendantCache = new Map<string, boolean>();
  const hasProtectedDescendant = (id: string): boolean => {
    const cached = protectedDescendantCache.get(id);
    if (cached !== undefined) return cached;
    const pm = pmById.get(id);
    if (!pm) {
      protectedDescendantCache.set(id, false);
      return false;
    }
    for (const childId of pm.childIds) {
      if (
        childId === null ||
        isDirectlyProtected(childId) ||
        !baseById.has(asOutlineNodeId(childId)) ||
        hasProtectedDescendant(childId)
      ) {
        protectedDescendantCache.set(id, true);
        return true;
      }
    }
    protectedDescendantCache.set(id, false);
    return false;
  };

  // Detect local sibling reorder under each base parent so we don't clobber local DnD/Alt-Arrow
  const locallyReorderedIds = new Set<string>();
  for (const [parentId, baseSibs] of baseChildrenMap.entries()) {
    const baseRank = new Map<OutlineNodeId, number>();
    baseSibs.forEach((s, idx) => baseRank.set(s.id, idx));
    const pmSibs = (pmChildrenByParent.get(parentId) ?? [])
      .filter((cid): cid is string => typeof cid === "string" && cid.length > 0)
      .map((cid) => asOutlineNodeId(cid))
      .filter((cid) => baseRank.has(cid));
    const anchors = longestIncreasingSubsequenceIds(pmSibs, baseRank);
    for (const cid of pmSibs) {
      if (!anchors.has(cid)) {
        locallyReorderedIds.add(cid);
      }
    }
  }

  // 4. Compute server deltas inside scopedRootId
  const deletedIds: OutlineNodeId[] = [];
  for (const id of scopedBaseIds) {
    if (!scopedServerIds.has(id) && pmById.has(id)) {
      if (!isDirectlyProtected(id) && !hasProtectedDescendant(id)) {
        deletedIds.push(id);
      }
    }
  }

  const updatedIds: OutlineNodeId[] = [];
  const skippedFocusCleanUpdates = new Map<OutlineNodeId, OutlineNode>();
  for (const id of scopedServerIds) {
    if (!scopedBaseIds.has(id) || !pmById.has(id)) continue;
    const base = baseById.get(id);
    const srv = serverById.get(id);
    if (!base || !srv) continue;
    if (areNodesFieldEquivalent(base, srv)) continue;

    if (isDirectlyProtected(id)) {
      if (!fieldsDirtySet.has(id) && activeFocusSet.has(id)) {
        skippedFocusCleanUpdates.set(id, base);
      }
      continue;
    }
    updatedIds.push(id);
  }

  // Collect new server nodes in pre-order DFS
  const unconsumedInFlightCreates = inFlightOps
    .filter(
      (op): op is Extract<OutlineBatchOperation, { op: "create" }> & { readonly tempId: string } =>
        op.op === "create" && typeof op.tempId === "string" && pmById.has(op.tempId),
    )
    .map((op) => ({
      tempId: op.tempId,
      parentNodeId: op.parentNodeId ?? null,
      contentMarkdown: op.contentMarkdown,
      consumed: false,
    }));

  const insertedNodes: OutlineNode[] = [];
  const visitedInsert = new Set<OutlineNodeId>();
  function collectInserts(parentId: OutlineNodeId | null): void {
    for (const child of serverChildrenMap.get(parentId) ?? []) {
      if (visitedInsert.has(child.id)) continue;
      visitedInsert.add(child.id);
      if (scopedServerIds.has(child.id) && !scopedBaseIds.has(child.id) && !pmById.has(child.id)) {
        const matchingInFlight = unconsumedInFlightCreates.find(
          (c) =>
            !c.consumed &&
            c.parentNodeId === (child.parentNodeId ?? null) &&
            c.contentMarkdown === child.contentMarkdown,
        );
        if (matchingInFlight) {
          matchingInFlight.consumed = true;
        } else {
          insertedNodes.push(child);
        }
      }
      collectInserts(child.id);
    }
  }
  collectInserts(scopedRootId);

  // Detect structural moves by server (parent change or relative sibling reorder)
  const serverMovedSet = new Set<OutlineNodeId>();
  for (const id of scopedServerIds) {
    if (!scopedBaseIds.has(id) || !pmById.has(id)) continue;
    const base = baseById.get(id);
    const srv = serverById.get(id);
    if (!base || !srv) continue;
    if (srv.parentNodeId !== base.parentNodeId) {
      serverMovedSet.add(id);
    }
  }
  for (const [parentId, srvSibs] of serverChildrenMap.entries()) {
    if (parentId !== scopedRootId && (parentId === null || !scopedServerIds.has(parentId))) {
      continue;
    }
    const baseSibs = (baseChildrenMap.get(parentId) ?? []).filter(
      (s) => scopedServerIds.has(s.id) && serverById.get(s.id)?.parentNodeId === parentId,
    );
    const baseRank = new Map<OutlineNodeId, number>();
    baseSibs.forEach((s, idx) => baseRank.set(s.id, idx));
    const comparableSrvIds = srvSibs
      .filter((s) => baseRank.has(s.id))
      .map((s) => s.id);
    const anchors = longestIncreasingSubsequenceIds(comparableSrvIds, baseRank);
    for (const id of comparableSrvIds) {
      if (!anchors.has(id)) {
        serverMovedSet.add(id);
      }
    }
  }

  const movedNodes: OutlineNode[] = [];
  const skippedProtectedMoveIds = new Set<OutlineNodeId>();
  const visitedMove = new Set<OutlineNodeId>();
  function collectMoves(parentId: OutlineNodeId | null): void {
    for (const child of serverChildrenMap.get(parentId) ?? []) {
      if (visitedMove.has(child.id)) continue;
      visitedMove.add(child.id);
      if (serverMovedSet.has(child.id)) {
        if (
          activeFocusSet.has(child.id) ||
          parentDirtySet.has(child.id) ||
          locallyReorderedIds.has(child.id)
        ) {
          if (!parentDirtySet.has(child.id) && !locallyReorderedIds.has(child.id)) {
            skippedProtectedMoveIds.add(child.id);
          }
        } else {
          movedNodes.push(child);
        }
      }
      collectMoves(child.id);
    }
  }
  collectMoves(scopedRootId);

  // Build nextLastSyncedNodes preserving server additions/updates while honoring clean active-focus skips
  const nextLastSyncedNodes: OutlineNode[] = activeServer.map((srv) => {
    const skippedFieldBase = skippedFocusCleanUpdates.get(srv.id);
    if (skippedFieldBase) {
      return skippedFieldBase;
    }
    if (skippedProtectedMoveIds.has(srv.id)) {
      const base = baseById.get(srv.id);
      if (base) {
        return {
          ...srv,
          parentNodeId: base.parentNodeId,
          orderKey: base.orderKey,
        };
      }
    }
    return srv;
  });

  if (
    deletedIds.length === 0 &&
    updatedIds.length === 0 &&
    insertedNodes.length === 0 &&
    movedNodes.length === 0
  ) {
    return { tr: null, nextLastSyncedNodes };
  }

  // 5. Apply incremental edits to ProseMirror transaction
  const tr = state.tr;
  const itemType = schema.nodes["outlineItem"]!;
  const paraType = schema.nodes["outlineParagraph"]!;
  const noteType = schema.nodes["outlineNote"]!;

  // Phase A: Deletions of clean nodes
  for (const delId of deletedIds) {
    const pos = findItemPosByNodeId(tr.doc, delId);
    if (pos === null) continue;
    const node = tr.doc.nodeAt(pos);
    if (!node || node.type.name !== "outlineItem") continue;
    if (tr.doc.childCount === 1 && pos === 0) {
      const placeholder = itemType.create(
        {
          nodeId: createClientTempNodeId(),
          checked: null,
          collapsed: false,
          authorType: "human",
          sourceBindingId: null,
          mirrorOfNodeId: null,
          rolledOverToDocId: null,
        },
        [paraType.create()],
      );
      tr.replaceWith(0, node.nodeSize, placeholder);
    } else {
      tr.delete(pos, pos + node.nodeSize);
    }
  }

  // Phase B: Non-dirty updates
  for (const id of updatedIds) {
    const srv = serverById.get(id);
    if (!srv) continue;
    const pos = findItemPosByNodeId(tr.doc, id);
    if (pos === null) continue;
    let pmItem = tr.doc.nodeAt(pos);
    if (!pmItem || pmItem.type.name !== "outlineItem") continue;

    const currentAttrs = getOutlineItemAttrs(pmItem.attrs);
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
      currentAttrs.checked !== nextAttrs.checked ||
      currentAttrs.collapsed !== nextAttrs.collapsed ||
      currentAttrs.authorType !== nextAttrs.authorType ||
      currentAttrs.sourceBindingId !== nextAttrs.sourceBindingId ||
      currentAttrs.mirrorOfNodeId !== nextAttrs.mirrorOfNodeId ||
      currentAttrs.rolledOverToDocId !== nextAttrs.rolledOverToDocId
    ) {
      tr.setNodeMarkup(pos, undefined, { ...pmItem.attrs, ...nextAttrs });
      pmItem = tr.doc.nodeAt(pos)!;
    }

    const para = pmItem.child(0);
    if (para.textContent !== srv.contentMarkdown) {
      const paraFrom = pos + 2;
      const paraTo = paraFrom + para.content.size;
      tr.replaceWith(
        paraFrom,
        paraTo,
        srv.contentMarkdown.length > 0 ? [schema.text(srv.contentMarkdown)] : [],
      );
      pmItem = tr.doc.nodeAt(pos)!;
    }

    const nextNoteText = srv.noteMarkdown ?? "";
    const noteInfo = findNoteInItem(pmItem, pos);
    if (nextNoteText.length > 0) {
      if (noteInfo) {
        if (noteInfo.node.textContent !== nextNoteText) {
          tr.replaceWith(
            noteInfo.pos + 1,
            noteInfo.pos + 1 + noteInfo.node.content.size,
            [schema.text(nextNoteText)],
          );
        }
      } else {
        const insertNotePos = pos + 1 + pmItem.child(0).nodeSize;
        tr.insert(insertNotePos, noteType.create(null, [schema.text(nextNoteText)]));
      }
    } else if (noteInfo) {
      tr.delete(noteInfo.pos, noteInfo.pos + noteInfo.node.nodeSize);
    }
  }

  // Phase C: Insertions (pre-order so parents precede children)
  let insertedAny = false;
  for (const srv of insertedNodes) {
    if (findItemPosByNodeId(tr.doc, srv.id) !== null) continue;
    const isTopLevel = srv.parentNodeId === scopedRootId;
    let insertPos: number;
    if (isTopLevel) {
      insertPos = findSiblingInsertPosInContainer(
        tr.doc,
        0,
        true,
        srv.id,
        serverChildrenMap.get(scopedRootId) ?? [],
      );
    } else if (srv.parentNodeId) {
      const parentPos = findItemPosByNodeId(tr.doc, srv.parentNodeId);
      if (parentPos === null) continue;
      const parentNode = tr.doc.nodeAt(parentPos);
      if (!parentNode || parentNode.type.name !== "outlineItem") continue;
      insertPos = findSiblingInsertPosInContainer(
        parentNode,
        parentPos,
        false,
        srv.id,
        serverChildrenMap.get(srv.parentNodeId) ?? [],
      );
    } else {
      continue;
    }
    tr.insert(insertPos, buildSinglePMItemFromNode(srv, schema));
    insertedAny = true;
  }

  if (isEmptySinglePlaceholder && insertedAny && tr.doc.childCount > 1) {
    const placeholderPos = emptyPlaceholderId
      ? findItemPosByNodeId(tr.doc, emptyPlaceholderId)
      : 0;
    if (placeholderPos !== null) {
      const placeholderNode = tr.doc.nodeAt(placeholderPos);
      if (placeholderNode && placeholderNode.type.name === "outlineItem") {
        tr.delete(placeholderPos, placeholderPos + placeholderNode.nodeSize);
      }
    }
  }

  // Phase D: Structural moves of clean nodes
  for (const srv of movedNodes) {
    const pos = findItemPosByNodeId(tr.doc, srv.id);
    if (pos === null) continue;
    const movingNode = tr.doc.nodeAt(pos);
    if (!movingNode || movingNode.type.name !== "outlineItem") continue;

    const isTopLevel = srv.parentNodeId === scopedRootId;
    if (!isTopLevel) {
      if (!srv.parentNodeId) continue;
      const checkParentPos = findItemPosByNodeId(tr.doc, srv.parentNodeId);
      if (checkParentPos === null) continue;
      const checkParentNode = tr.doc.nodeAt(checkParentPos);
      if (!checkParentNode || checkParentNode.type.name !== "outlineItem") continue;
      if (checkParentPos >= pos && checkParentPos < pos + movingNode.nodeSize) {
        continue;
      }
    }

    tr.delete(pos, pos + movingNode.nodeSize);

    let insertPos: number;
    if (isTopLevel) {
      insertPos = findSiblingInsertPosInContainer(
        tr.doc,
        0,
        true,
        srv.id,
        serverChildrenMap.get(scopedRootId) ?? [],
      );
    } else if (srv.parentNodeId) {
      const parentPos = findItemPosByNodeId(tr.doc, srv.parentNodeId);
      if (parentPos === null) {
        tr.insert(pos, movingNode);
        continue;
      }
      const parentNode = tr.doc.nodeAt(parentPos);
      if (!parentNode || parentNode.type.name !== "outlineItem") {
        tr.insert(pos, movingNode);
        continue;
      }
      insertPos = findSiblingInsertPosInContainer(
        parentNode,
        parentPos,
        false,
        srv.id,
        serverChildrenMap.get(srv.parentNodeId) ?? [],
      );
    } else {
      tr.insert(pos, movingNode);
      continue;
    }

    tr.insert(insertPos, movingNode);
  }

  if (!tr.docChanged) {
    return { tr: null, nextLastSyncedNodes };
  }

  // Phase E: Restore human caret / selection onto (activeNodeId, isNote, textOffset)
  if (anchorNodeId) {
    const newAnchorItemPos = findItemPosByNodeId(tr.doc, anchorNodeId);
    const shouldSkipImeSelectionReset = isComposing && newAnchorItemPos === anchorItemPos;
    if (!shouldSkipImeSelectionReset) {
      const resolvedAnchor = resolveCaretPosInDoc(tr.doc, anchorNodeId, anchorIsNote, anchorOffset);
      if (resolvedAnchor !== null) {
        const resolvedHead = sel.empty
          ? resolvedAnchor
          : headNodeId
            ? (resolveCaretPosInDoc(tr.doc, headNodeId, headIsNote, headOffset) ?? resolvedAnchor)
            : resolvedAnchor;
        tr.setSelection(TextSelection.create(tr.doc, resolvedAnchor, resolvedHead));
      } else {
        const mapped = Math.max(0, Math.min(tr.doc.content.size, tr.mapping.map(sel.anchor, -1)));
        tr.setSelection(TextSelection.near(tr.doc.resolve(mapped)));
      }
    }
  } else {
    const mappedAnchor = Math.max(0, Math.min(tr.doc.content.size, tr.mapping.map(sel.anchor, -1)));
    tr.setSelection(TextSelection.near(tr.doc.resolve(mappedAnchor)));
  }

  tr.setMeta("addToHistory", false);
  tr.setMeta("inkadeExternalSync", true);

  return { tr, nextLastSyncedNodes };
}

export function useOutlineSync({
  viewRef,
  editorHostRef,
  metaSlotsMapRef,
  lastSyncedNodesRef,
  pendingFlushRef,
  inFlightBatchRef,
  inFlightPromiseRef,
  isApplyingExternalRef,
  latestRef,
  nodes,
  bindings,
  focusRootId,
  highlightedNodeId,
  collaborativeDoc,
  syncFragmentName,
  onCommitFocusRootId,
  isComposingIme = false,
  syncDebounceMs = 280,
}: UseOutlineSyncOptions) {
  const [deleteGuard, setDeleteGuard] = useState<PendingDeleteGuard | null>(null);
  const [metaSlotEntries, setMetaSlotEntries] = useState<
    Array<{ readonly nodeId: string; readonly el: HTMLElement }>
  >([]);
  const lastMetaSnapshotRef = useRef<
    ReadonlyArray<{ readonly nodeId: string; readonly el: HTMLElement; readonly signature: string }>
  >([]);

  const scopeEpochRef = useRef<number>(0);
  const docScopeRootRef = useRef<OutlineNodeId | null>(focusRootId);
  const pendingTargetFocusRootRef = useRef<OutlineNodeId | null>(focusRootId);
  const zoomRequestSeqRef = useRef<number>(0);
  const sseUpdateSeqRef = useRef<number>(0);
  const prevNodesPropRef = useRef<readonly OutlineNode[]>(nodes);
  const inFlightOpsRef = useRef<readonly OutlineBatchOperation[]>([]);
  const tempToServerIdRef = useRef<Map<string, string>>(new Map());

  const resolveLiveNodeId = useCallback((nodeId?: string | null): string | null => {
    if (!nodeId) return null;
    let current = nodeId;
    const seen = new Set<string>();
    while (tempToServerIdRef.current.has(current) && !seen.has(current)) {
      seen.add(current);
      current = tempToServerIdRef.current.get(current)!;
    }
    return current;
  }, []);

  const resolveLiveItemPos = useCallback(
    (fallbackItemPos: number, nodeId?: string | null): number | null => {
      const view = viewRef.current;
      if (!view) return null;
      return resolveOutlineItemPos(view.state.doc, fallbackItemPos, resolveLiveNodeId(nodeId));
    },
    [resolveLiveNodeId, viewRef],
  );

  const syncMetaSlotsState = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    if (lastMetaSnapshotRef.current.length === 0 && metaSlotsMapRef.current.size === 0) {
      return;
    }

    const activeSnapshot: Array<{
      readonly nodeId: string;
      readonly el: HTMLElement;
      readonly signature: string;
    }> = [];
    const seen = new Set<string>();
    const activeById = latestRef.current.activeById;
    const bindingsCountByNode = latestRef.current.bindingsCountByNode;

    view.state.doc.descendants((node) => {
      if (node.type.name === "outlineItem") {
        const attrs = getOutlineItemAttrs(node.attrs);
        const id = attrs.nodeId;
        if (id && !seen.has(id)) {
          const el = metaSlotsMapRef.current.get(id);
          if (el && el.isConnected) {
            seen.add(id);
            const typedId = asOutlineNodeId(id);
            const latestNode = activeById.get(typedId);
            const bindingCount = bindingsCountByNode.get(typedId) ?? 0;
            const effectiveRolledOver =
              attrs.rolledOverToDocId ?? latestNode?.rolledOverToDocId ?? "";
            const effectiveMirror = attrs.mirrorOfNodeId ?? latestNode?.mirrorOfNodeId ?? "";
            const signature = `${attrs.authorType}|${attrs.sourceBindingId ?? ""}|${effectiveMirror}|${effectiveRolledOver}|${bindingCount}`;
            activeSnapshot.push({ nodeId: id, el, signature });
          }
        }
      }
      return true;
    });

    const prevSnapshot = lastMetaSnapshotRef.current;
    if (
      prevSnapshot.length === activeSnapshot.length &&
      prevSnapshot.every((prevItem, idx) => {
        const nextItem = activeSnapshot[idx];
        return (
          nextItem !== undefined &&
          prevItem.nodeId === nextItem.nodeId &&
          prevItem.el === nextItem.el &&
          prevItem.signature === nextItem.signature
        );
      })
    ) {
      return;
    }

    lastMetaSnapshotRef.current = activeSnapshot;
    setMetaSlotEntries(activeSnapshot.map(({ nodeId, el }) => ({ nodeId, el })));
  }, [latestRef, metaSlotsMapRef, viewRef]);

  const flushChanges = useCallback(async (): Promise<BatchOutlineNodesResult | null> => {
    const view = viewRef.current;
    if (!view || latestRef.current.readOnly) return null;
    const entryEpoch = scopeEpochRef.current;
    if (inFlightBatchRef.current && inFlightPromiseRef.current) {
      pendingFlushRef.current = true;
      const settled = await inFlightPromiseRef.current;
      if (
        pendingFlushRef.current &&
        viewRef.current === view &&
        scopeEpochRef.current === entryEpoch
      ) {
        return flushChanges();
      }
      return settled;
    }

    const capturedEpoch = scopeEpochRef.current;
    const flushFocusRootId = docScopeRootRef.current;
    const ops = prosemirrorToOutlineBatchOps(
      lastSyncedNodesRef.current,
      view.state.doc,
      flushFocusRootId,
    );
    if (ops.length === 0) {
      pendingFlushRef.current = false;
      return null;
    }

    pendingFlushRef.current = false;

    if (latestRef.current.onBatchMutate) {
      inFlightBatchRef.current = true;
      inFlightOpsRef.current = ops;
      const startNodes = lastSyncedNodesRef.current;
      const startSseSeq = sseUpdateSeqRef.current;

      const runBatch = async (): Promise<BatchOutlineNodesResult | null> => {
        try {
          const result = await latestRef.current.onBatchMutate!(ops);
          if (!result || viewRef.current !== view) {
            return result ?? null;
          }
          if (scopeEpochRef.current !== capturedEpoch) {
            // Scope switched while this batch was in flight; ignore stale ack.
            return result;
          }

          for (const [tempId, realId] of Object.entries(result.tempIdMap)) {
            tempToServerIdRef.current.set(tempId, realId);
          }

          lastSyncedNodesRef.current =
            sseUpdateSeqRef.current === startSseSeq
              ? result.nodes
              : mergeBatchResultWithExternalNodes(
                  lastSyncedNodesRef.current,
                  startNodes,
                  result,
                );

          const reconcileTr = applyTempIdMapToState(view.state, result.tempIdMap);
          if (reconcileTr) {
            isApplyingExternalRef.current = true;
            try {
              view.dispatch(reconcileTr);
            } finally {
              isApplyingExternalRef.current = false;
            }
            syncMetaSlotsState();
          }
          return result;
        } finally {
          inFlightBatchRef.current = false;
          inFlightPromiseRef.current = null;
          inFlightOpsRef.current = [];
          if (
            pendingFlushRef.current &&
            viewRef.current === view &&
            scopeEpochRef.current === capturedEpoch
          ) {
            void flushChanges();
          }
        }
      };
      const promise = runBatch();
      inFlightPromiseRef.current = promise;
      return promise;
    }

    for (const op of ops) {
      if (op.op === "create") {
        latestRef.current.onCreateNode?.({
          documentId: latestRef.current.documentId,
          parentNodeId: op.parentNodeId ? asOutlineNodeId(op.parentNodeId) : null,
          orderKey: op.orderKey,
          contentMarkdown: op.contentMarkdown,
          noteMarkdown: op.noteMarkdown,
          checked: op.checked ?? null,
          collapsed: op.collapsed ?? false,
          authorType: op.authorType ?? "human",
          sourceBindingId: op.sourceBindingId,
          mirrorOfNodeId:
            op.mirrorOfNodeId == null ? op.mirrorOfNodeId : asOutlineNodeId(op.mirrorOfNodeId),
        });
      } else if (op.op === "update") {
        latestRef.current.onUpdateNode?.(op.nodeId, {
          contentMarkdown: op.contentMarkdown,
          noteMarkdown: op.noteMarkdown,
          checked: op.checked,
          collapsed: op.collapsed,
          mirrorOfNodeId:
            op.mirrorOfNodeId == null ? op.mirrorOfNodeId : asOutlineNodeId(op.mirrorOfNodeId),
        });
      } else if (op.op === "move") {
        latestRef.current.onMoveNode?.(op.nodeId, {
          parentNodeId:
            op.parentNodeId === null ? null : asOutlineNodeId(op.parentNodeId),
          orderKey: op.orderKey,
        });
      } else if (op.op === "delete") {
        latestRef.current.onDeleteNode?.(op.nodeId);
      }
    }
    return null;
  }, [
    inFlightBatchRef,
    inFlightPromiseRef,
    isApplyingExternalRef,
    lastSyncedNodesRef,
    latestRef,
    pendingFlushRef,
    syncMetaSlotsState,
    viewRef,
  ]);

  const triggerFlushChanges = useCallback(() => {
    void flushChanges();
  }, [flushChanges]);

  const debouncedSync = useDebounceCallback(
    triggerFlushChanges,
    syncDebounceMs,
    syncDebounceMs > 0 ? OUTLINE_SYNC_DEBOUNCE_OPTIONS : undefined,
  );
  const lastTeardownFlushedDocRef = useRef<PMNode | null>(null);

  const dispatchOutlineOpsWithHandlers = useCallback(
    (
      ops: readonly OutlineBatchOperation[],
      handlers: Pick<
        OutlineLatestState,
        | "documentId"
        | "onBatchMutate"
        | "onCreateNode"
        | "onUpdateNode"
        | "onMoveNode"
        | "onDeleteNode"
      >,
    ): void => {
      if (ops.length === 0) return;
      if (handlers.onBatchMutate) {
        void Promise.resolve(handlers.onBatchMutate(ops)).catch(() => undefined);
        return;
      }
      for (const op of ops) {
        if (op.op === "create") {
          handlers.onCreateNode?.({
            documentId: handlers.documentId,
            parentNodeId: op.parentNodeId ? asOutlineNodeId(op.parentNodeId) : null,
            orderKey: op.orderKey,
            contentMarkdown: op.contentMarkdown,
            noteMarkdown: op.noteMarkdown,
            checked: op.checked ?? null,
            collapsed: op.collapsed ?? false,
            authorType: op.authorType ?? "human",
            sourceBindingId: op.sourceBindingId,
            mirrorOfNodeId:
              op.mirrorOfNodeId == null ? op.mirrorOfNodeId : asOutlineNodeId(op.mirrorOfNodeId),
          });
        } else if (op.op === "update") {
          handlers.onUpdateNode?.(op.nodeId, {
            contentMarkdown: op.contentMarkdown,
            noteMarkdown: op.noteMarkdown,
            checked: op.checked,
            collapsed: op.collapsed,
            mirrorOfNodeId:
              op.mirrorOfNodeId == null ? op.mirrorOfNodeId : asOutlineNodeId(op.mirrorOfNodeId),
          });
        } else if (op.op === "move") {
          handlers.onMoveNode?.(op.nodeId, {
            parentNodeId:
              op.parentNodeId === null ? null : asOutlineNodeId(op.parentNodeId),
            orderKey: op.orderKey,
          });
        } else if (op.op === "delete") {
          handlers.onDeleteNode?.(op.nodeId);
        }
      }
    },
    [],
  );

  const flushPendingSnapshot = useCallback(
    (
      view: EditorView | null,
      handlers: Pick<
        OutlineLatestState,
        | "documentId"
        | "readOnly"
        | "onBatchMutate"
        | "onCreateNode"
        | "onUpdateNode"
        | "onMoveNode"
        | "onDeleteNode"
      > | null,
    ): void => {
      debouncedSync.cancel();
      if (!view || !handlers || handlers.readOnly) return;
      const finalDoc = view.state.doc;
      if (lastTeardownFlushedDocRef.current === finalDoc) return;
      lastTeardownFlushedDocRef.current = finalDoc;

      const scopeRoot = docScopeRootRef.current;
      const prevSynced = lastSyncedNodesRef.current;
      const existingInFlight = inFlightPromiseRef.current;
      pendingFlushRef.current = false;

      if (existingInFlight) {
        void existingInFlight
          .then((settled) => {
            const baseNodes = settled ? settled.nodes : prevSynced;
            const mappedDoc = settled ? applyTempIdMapToDoc(finalDoc, settled.tempIdMap) : finalDoc;
            const remainingOps = prosemirrorToOutlineBatchOps(baseNodes, mappedDoc, scopeRoot);
            dispatchOutlineOpsWithHandlers(remainingOps, handlers);
          })
          .catch(() => {
            const fallbackOps = prosemirrorToOutlineBatchOps(prevSynced, finalDoc, scopeRoot);
            dispatchOutlineOpsWithHandlers(fallbackOps, handlers);
          });
        return;
      }

      const ops = prosemirrorToOutlineBatchOps(prevSynced, finalDoc, scopeRoot);
      dispatchOutlineOpsWithHandlers(ops, handlers);
    },
    [
      debouncedSync,
      dispatchOutlineOpsWithHandlers,
      inFlightPromiseRef,
      lastSyncedNodesRef,
      pendingFlushRef,
    ],
  );

  const scheduleFlush = useCallback(
    (immediate = false) => {
      debouncedSync.cancel();
      pendingFlushRef.current = true;
      if (immediate) {
        void flushChanges();
        return;
      }
      debouncedSync();
    },
    [debouncedSync, flushChanges, pendingFlushRef],
  );

  const resetSyncScope = useCallback(
    (initialScopeRootId: OutlineNodeId | null) => {
      debouncedSync.cancel();
      lastTeardownFlushedDocRef.current = null;
      scopeEpochRef.current += 1;
      docScopeRootRef.current = initialScopeRootId;
      pendingTargetFocusRootRef.current = initialScopeRootId;
      pendingFlushRef.current = false;
      inFlightBatchRef.current = false;
      inFlightPromiseRef.current = null;
      inFlightOpsRef.current = [];
      tempToServerIdRef.current.clear();
    },
    [debouncedSync, inFlightBatchRef, inFlightPromiseRef, pendingFlushRef],
  );

  const requestFocusRootChange = useCallback(
    async (
      nextId: OutlineNodeId | null,
      options?: { readonly notifyParent?: boolean | undefined },
    ): Promise<void> => {
      const notifyParent = options?.notifyParent ?? true;
      if (nextId === pendingTargetFocusRootRef.current) {
        return;
      }

      pendingTargetFocusRootRef.current = nextId;
      const reqSeq = ++zoomRequestSeqRef.current;
      const view = viewRef.current;

      debouncedSync.cancel();

      try {
        if (view && !latestRef.current.readOnly) {
          let drainAttempts = 0;
          while (drainAttempts < 4) {
            if (zoomRequestSeqRef.current !== reqSeq || viewRef.current !== view) {
              return;
            }
            const currentOps = prosemirrorToOutlineBatchOps(
              lastSyncedNodesRef.current,
              view.state.doc,
              docScopeRootRef.current,
            );
            if (
              !pendingFlushRef.current &&
              !inFlightBatchRef.current &&
              currentOps.length === 0
            ) {
              break;
            }
            const hadOpsOrInFlight = currentOps.length > 0 || inFlightBatchRef.current;
            drainAttempts += 1;
            const batchRes = await flushChanges();
            if (!latestRef.current.onBatchMutate) {
              break;
            }
            if (hadOpsOrInFlight && !batchRes) {
              if (
                zoomRequestSeqRef.current === reqSeq &&
                pendingTargetFocusRootRef.current === nextId
              ) {
                pendingTargetFocusRootRef.current = docScopeRootRef.current;
              }
              return;
            }
          }
        }
      } catch {
        if (
          zoomRequestSeqRef.current === reqSeq &&
          pendingTargetFocusRootRef.current === nextId
        ) {
          pendingTargetFocusRootRef.current = docScopeRootRef.current;
        }
        return;
      }

      if (zoomRequestSeqRef.current !== reqSeq) {
        return;
      }

      const resolvedNext = nextId ? asOutlineNodeId(resolveLiveNodeId(nextId) ?? nextId) : null;
      pendingTargetFocusRootRef.current = resolvedNext;
      scopeEpochRef.current += 1;

      if (onCommitFocusRootId) {
        onCommitFocusRootId(resolvedNext, notifyParent);
      } else {
        latestRef.current.setFocusRootId(resolvedNext);
      }
    },
    [
      debouncedSync,
      flushChanges,
      inFlightBatchRef,
      lastSyncedNodesRef,
      latestRef,
      onCommitFocusRootId,
      pendingFlushRef,
      resolveLiveNodeId,
      viewRef,
    ],
  );

  const ensurePersistedNode = useCallback(
    async (itemPos: number, knownNodeId?: string | null): Promise<OutlineNode | null> => {
      const view = viewRef.current;
      if (!view) return null;
      const initialLiveId = resolveLiveNodeId(knownNodeId);
      const livePos = resolveOutlineItemPos(view.state.doc, itemPos, initialLiveId);
      if (livePos === null) return null;

      const item = view.state.doc.nodeAt(livePos);
      if (!item || item.type.name !== "outlineItem") return null;

      const rawAttrs = getOutlineItemAttrs(item.attrs);
      let resolvedId = initialLiveId ?? rawAttrs.nodeId;

      debouncedSync.cancel();

      let nodeObj = resolvedId
        ? latestRef.current.activeById.get(asOutlineNodeId(resolvedId)) ??
          lastSyncedNodesRef.current.find(
            (n) => n.deletedAt === null && n.id === resolvedId,
          )
        : undefined;
      if (pendingFlushRef.current || !nodeObj) {
        pendingFlushRef.current = true;
        const batchRes = await flushChanges();
        if (batchRes) {
          if (resolvedId && batchRes.tempIdMap[resolvedId]) {
            resolvedId = batchRes.tempIdMap[resolvedId] ?? resolvedId;
          }
          const isTempOrAnonymous = !resolvedId || resolvedId.startsWith("temp_");
          const expectedText = item.child(0).textContent;
          nodeObj =
            (resolvedId ? batchRes.nodes.find((n) => n.id === resolvedId) : undefined) ??
            (isTempOrAnonymous
              ? batchRes.created.find((n) => n.contentMarkdown === expectedText)
              : undefined);
        } else if (resolvedId) {
          nodeObj = latestRef.current.activeById.get(asOutlineNodeId(resolvedId));
        }
      }
      return nodeObj ?? null;
    },
    [debouncedSync, flushChanges, lastSyncedNodesRef, latestRef, pendingFlushRef, resolveLiveNodeId, viewRef],
  );

  const executeDeferNode = useCallback(
    async (itemPos: number, target: OutlineDeferTarget, knownNodeId?: string | null) => {
      const view = viewRef.current;
      const deferFn = latestRef.current.onDeferNode;
      if (!view || latestRef.current.readOnly || !deferFn) return;
      const nodeObj = await ensurePersistedNode(itemPos, knownNodeId);
      if (!nodeObj) return;
      const result = await deferFn(nodeObj, target);
      if (result?.targetDocId && viewRef.current === view) {
        const targetPos = findItemPosByNodeId(view.state.doc, nodeObj.id);
        if (targetPos !== null) {
          const targetNode = view.state.doc.nodeAt(targetPos);
          if (targetNode) {
            const tr = view.state.tr.setNodeMarkup(targetPos, undefined, {
              ...targetNode.attrs,
              rolledOverToDocId: result.targetDocId,
            });
            tr.setMeta("addToHistory", false);
            tr.setMeta("inkadeExternalSync", true);
            view.dispatch(tr);
            syncMetaSlotsState();
          }
        }
      }
    },
    [ensurePersistedNode, latestRef, syncMetaSlotsState, viewRef],
  );

  const applyCheckedTransition = useCallback(
    (
      itemPos: number,
      computeNext: (current: boolean | null) => boolean | null,
      nodeId?: string | null,
    ) => {
      const view = viewRef.current;
      if (!view || latestRef.current.readOnly) return;
      const livePos = resolveLiveItemPos(itemPos, nodeId);
      if (livePos === null) return;
      const item = view.state.doc.nodeAt(livePos);
      if (!item || item.type.name !== "outlineItem") return;
      const attrs = getOutlineItemAttrs(item.attrs);
      const tr = view.state.tr.setNodeMarkup(livePos, undefined, {
        ...item.attrs,
        checked: computeNext(attrs.checked),
      });
      view.dispatch(tr);
    },
    [latestRef, resolveLiveItemPos, viewRef],
  );

  const executeToggleTodo = useCallback(
    (itemPos: number, nodeId?: string | null) =>
      applyCheckedTransition(itemPos, cycleTodoState, nodeId),
    [applyCheckedTransition],
  );

  const executeToggleTodoCheckbox = useCallback(
    (itemPos: number, nodeId?: string | null) =>
      applyCheckedTransition(itemPos, toggleTodoCheckedState, nodeId),
    [applyCheckedTransition],
  );

  const executeToggleCollapse = useCallback(
    (itemPos: number, nodeId?: string | null) => {
      const view = viewRef.current;
      if (!view) return;
      const livePos = resolveLiveItemPos(itemPos, nodeId);
      if (livePos === null) return;
      const item = view.state.doc.nodeAt(livePos);
      if (!item || item.type.name !== "outlineItem") return;
      const attrs = getOutlineItemAttrs(item.attrs);
      const tr = view.state.tr.setNodeMarkup(livePos, undefined, {
        ...item.attrs,
        collapsed: !attrs.collapsed,
      });
      view.dispatch(tr);
    },
    [resolveLiveItemPos, viewRef],
  );

  const executeAddOrFocusNote = useCallback(
    (itemPos: number, nodeId?: string | null) => {
      const view = viewRef.current;
      if (!view || latestRef.current.readOnly) return;
      const livePos = resolveLiveItemPos(itemPos, nodeId);
      if (livePos === null) return;
      const item = view.state.doc.nodeAt(livePos);
      if (!item || item.type.name !== "outlineItem") return;

      const existing = findNoteInItem(item, livePos);
      if (existing) {
        const tr = view.state.tr.setSelection(
          TextSelection.create(view.state.doc, existing.pos + 1 + existing.node.content.size),
        );
        view.dispatch(tr);
        view.focus();
        return;
      }

      const insertPos = livePos + 1 + item.child(0).nodeSize;
      const noteNode = outlineSchema.nodes["outlineNote"].create();
      let tr = view.state.tr.insert(insertPos, noteNode);
      tr = tr.setSelection(TextSelection.create(tr.doc, insertPos + 1));
      view.dispatch(tr);
      view.focus();
    },
    [latestRef, resolveLiveItemPos, viewRef],
  );

  const executeProtectedDelete = useCallback(
    (itemPos: number, nodeId: string | null, sourceBindingId: string | null, force = false) => {
      const view = viewRef.current;
      if (!view || latestRef.current.readOnly) return;

      const resolvedNodeId = resolveLiveNodeId(nodeId);
      const livePos = resolveOutlineItemPos(view.state.doc, itemPos, resolvedNodeId);
      if (livePos === null) return;
      const item = view.state.doc.nodeAt(livePos);
      if (!item || item.type.name !== "outlineItem") return;

      const itemAttrs = getOutlineItemAttrs(item.attrs);
      const effectiveNodeId = itemAttrs.nodeId ?? resolvedNodeId;
      const effectiveSourceBindingId = itemAttrs.sourceBindingId ?? sourceBindingId;

      if (
        !force &&
        isNodeBindingProtected(
          { nodeId: effectiveNodeId, sourceBindingId: effectiveSourceBindingId },
          latestRef.current.bindingsCountByNode,
        )
      ) {
        if (effectiveNodeId) {
          setDeleteGuard({
            nodeId: effectiveNodeId,
            bindingCount:
              (latestRef.current.bindingsCountByNode.get(asOutlineNodeId(effectiveNodeId)) ?? 0) ||
              1,
          });
        }
        return;
      }

      if (view.state.doc.childCount === 1 && livePos === 0) {
        const para = item.child(0);
        const tr = view.state.tr
          .delete(1, item.nodeSize - 1)
          .insert(1, outlineSchema.nodes["outlineParagraph"].create())
          .setNodeMarkup(0, undefined, {
            nodeId: createClientTempNodeId(),
            checked: null,
            collapsed: false,
            authorType: "human",
            sourceBindingId: null,
            mirrorOfNodeId: null,
            rolledOverToDocId: null,
          });
        if (para.nodeSize > 0) {
          view.dispatch(tr);
        }
        return;
      }

      const prevPos = findPreviousOutlineItemPos(view.state.doc, livePos);
      let tr = view.state.tr.delete(livePos, livePos + item.nodeSize);
      if (prevPos !== null) {
        const mappedPrev = tr.mapping.map(prevPos);
        const prevNode = tr.doc.nodeAt(mappedPrev);
        if (prevNode) {
          const bounds = getParaBoundsInItem(prevNode, mappedPrev);
          tr = tr.setSelection(TextSelection.create(tr.doc, bounds.to));
        }
      }
      view.dispatch(tr);
      view.focus();
    },
    [latestRef, resolveLiveNodeId, viewRef],
  );

  // Re-sync ProseMirror doc when external `nodes` or `focusRootId` changes
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (collaborativeDoc && collaborativeDoc.getXmlFragment(syncFragmentName).length > 0) return;

    const nodesPropChanged = prevNodesPropRef.current !== nodes;
    prevNodesPropRef.current = nodes;

    // Item 2 lazy-materialize bridge: if the parent is transitioning `/docs/new` -> materialized `docId`
    // while local prose is already typed or a batch mutation is pending/in-flight, never let an empty
    // initial server snapshot (`nodes = []`) wipe out the live ProseMirror document, cursor, or IME.
    if (
      nodes.length === 0 &&
      (inFlightBatchRef.current ||
        pendingFlushRef.current ||
        (lastSyncedNodesRef.current.length === 0 && view.state.doc.textContent.trim().length > 0))
    ) {
      return;
    }

    const activeServerById = new Map(
      nodes.filter((n) => n.deletedAt === null).map((n) => [n.id, n]),
    );
    const activeBaseById = new Map(
      lastSyncedNodesRef.current.filter((n) => n.deletedAt === null).map((n) => [n.id, n]),
    );

    // If the currently zoomed root was deleted externally on the server, reset to root scope
    if (
      docScopeRootRef.current !== null &&
      docScopeRootRef.current === focusRootId &&
      !activeServerById.has(docScopeRootRef.current) &&
      activeBaseById.has(docScopeRootRef.current)
    ) {
      debouncedSync.cancel();
      scopeEpochRef.current += 1;
      docScopeRootRef.current = null;
      pendingTargetFocusRootRef.current = null;
      pendingFlushRef.current = false;
      const nextDoc = outlineToProseMirrorDoc(nodes, null, outlineSchema);
      isApplyingExternalRef.current = true;
      try {
        const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, nextDoc.content);
        tr.setMeta("addToHistory", false);
        tr.setMeta("inkadeExternalSync", true);
        view.dispatch(tr);
      } finally {
        isApplyingExternalRef.current = false;
      }
      lastSyncedNodesRef.current = nodes;
      onCommitFocusRootId?.(null, true);
      requestAnimationFrame(() => syncMetaSlotsState());
      return;
    }

    // Scope switch path (zoom in / zoom out)
    if (docScopeRootRef.current !== focusRootId) {
      debouncedSync.cancel();
      const oldScopeRoot = docScopeRootRef.current;
      const pendingOldOps = prosemirrorToOutlineBatchOps(
        lastSyncedNodesRef.current,
        view.state.doc,
        oldScopeRoot,
      );
      if ((pendingFlushRef.current || pendingOldOps.length > 0) && !inFlightBatchRef.current) {
        void flushChanges();
      }
      scopeEpochRef.current += 1;
      pendingFlushRef.current = false;

      const sourceNodes = nodesPropChanged ? nodes : lastSyncedNodesRef.current;
      const nextDoc = outlineToProseMirrorDoc(sourceNodes, focusRootId, outlineSchema);
      isApplyingExternalRef.current = true;
      try {
        const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, nextDoc.content);
        tr.setMeta("addToHistory", false);
        tr.setMeta("inkadeExternalSync", true);
        view.dispatch(tr);
      } finally {
        isApplyingExternalRef.current = false;
      }
      docScopeRootRef.current = focusRootId;
      pendingTargetFocusRootRef.current = focusRootId;
      lastSyncedNodesRef.current = sourceNodes;
      requestAnimationFrame(() => syncMetaSlotsState());
      return;
    }

    // Same-scope external `nodes` update: incremental per-node reconciliation
    if (nodesPropChanged) {
      sseUpdateSeqRef.current += 1;
    }

    const { tr, nextLastSyncedNodes } = reconcileExternalNodesIntoDoc({
      state: view.state,
      schema: outlineSchema,
      baseNodes: lastSyncedNodesRef.current,
      serverNodes: nodes,
      focusRootId: docScopeRootRef.current,
      hasEditorFocus: typeof view.hasFocus === "function" ? view.hasFocus() : false,
      isComposing: Boolean(view.composing) || isComposingIme,
      inFlightOps: inFlightBatchRef.current ? inFlightOpsRef.current : [],
    });

    lastSyncedNodesRef.current = nextLastSyncedNodes;

    if (tr) {
      isApplyingExternalRef.current = true;
      try {
        view.dispatch(tr);
      } finally {
        isApplyingExternalRef.current = false;
      }
      requestAnimationFrame(() => syncMetaSlotsState());
      return;
    }

    // No structural/content changes in PM doc, refresh decorations if nodes changed
    if (nodesPropChanged) {
      const refreshTr = view.state.tr.setMeta("inkadeRefreshDecos", true);
      refreshTr.setMeta("addToHistory", false);
      isApplyingExternalRef.current = true;
      try {
        view.dispatch(refreshTr);
      } finally {
        isApplyingExternalRef.current = false;
      }
      requestAnimationFrame(() => syncMetaSlotsState());
    }
  }, [
    collaborativeDoc,
    debouncedSync,
    flushChanges,
    focusRootId,
    inFlightBatchRef,
    isApplyingExternalRef,
    isComposingIme,
    lastSyncedNodesRef,
    nodes,
    onCommitFocusRootId,
    pendingFlushRef,
    syncFragmentName,
    syncMetaSlotsState,
    viewRef,
  ]);

  // Re-run decorations when bindings or highlightedNodeId change
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const tr = view.state.tr.setMeta("inkadeRefreshDecos", true);
    tr.setMeta("addToHistory", false);
    isApplyingExternalRef.current = true;
    try {
      view.dispatch(tr);
    } finally {
      isApplyingExternalRef.current = false;
    }
    requestAnimationFrame(() => syncMetaSlotsState());
  }, [bindings, highlightedNodeId, isApplyingExternalRef, syncMetaSlotsState, viewRef]);

  // Scroll highlighted node into view when jumped to from Tasks / Search
  useEffect(() => {
    if (!highlightedNodeId || !editorHostRef.current) return;
    const el = editorHostRef.current.querySelector(
      `[data-outline-item][data-node-id="${CSS.escape(highlightedNodeId)}"]`,
    );
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [editorHostRef, highlightedNodeId, nodes]);

  const handleConfirmProtectedDelete = useCallback((): void => {
    if (!deleteGuard || !viewRef.current) return;
    const pos = findItemPosByNodeId(viewRef.current.state.doc, deleteGuard.nodeId);
    if (pos !== null) {
      executeProtectedDelete(pos, deleteGuard.nodeId, null, true);
    }
    setDeleteGuard(null);
  }, [deleteGuard, executeProtectedDelete, viewRef]);

  return {
    deleteGuard,
    setDeleteGuard,
    metaSlotEntries,
    syncMetaSlotsState,
    debouncedSync,
    scheduleFlush,
    flushChanges,
    flushPendingSnapshot,
    requestFocusRootChange,
    resetSyncScope,
    resolveLiveItemPos,
    ensurePersistedNode,
    executeDeferNode,
    executeToggleTodo,
    executeToggleTodoCheckbox,
    executeToggleCollapse,
    executeAddOrFocusNote,
    executeProtectedDelete,
    handleConfirmProtectedDelete,
  };
}
