import {
  asOutlineNodeId,
  buildOutlineChildrenMap,
  collectSubtreeIds,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import type { Schema } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { longestIncreasingSubsequenceIds } from "../outline-diff-ops.ts";
import { applyReconcileDeltasToDoc } from "./outline-reconcile-apply.ts";
import {
  areNodesFieldEquivalent,
  captureSelectionAnchor,
  computeLocallyReorderedIds,
  snapshotPmOutlineDoc,
} from "./outline-reconcile-helpers.ts";

function collectServerDeletedIds(params: {
  readonly scopedBaseIds: ReadonlySet<OutlineNodeId>;
  readonly scopedServerIds: ReadonlySet<OutlineNodeId>;
  readonly baseById: ReadonlyMap<OutlineNodeId, OutlineNode>;
  readonly pmById: ReadonlyMap<string, { readonly childIds: readonly (string | null)[] }>;
  readonly fieldsDirtySet: ReadonlySet<string>;
  readonly isComposing: boolean;
  readonly activeFocusSet: ReadonlySet<string>;
}): {
  readonly deletedIds: OutlineNodeId[];
  readonly deferredDeletedIds: Set<OutlineNodeId>;
} {
  const {
    scopedBaseIds,
    scopedServerIds,
    baseById,
    pmById,
    fieldsDirtySet,
    isComposing,
    activeFocusSet,
  } = params;
  // Protect unsaved local edits, unsaved locally-created children, and active IME composition
  // from silent destruction, while NEVER letting an idle clean caret turn deleted nodes into ghosts.
  const isDeletionProtected = (id: string): boolean =>
    fieldsDirtySet.has(id) || (isComposing && activeFocusSet.has(id));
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
        !baseById.has(asOutlineNodeId(childId)) ||
        isDeletionProtected(childId) ||
        hasProtectedDescendant(childId)
      ) {
        protectedDescendantCache.set(id, true);
        return true;
      }
    }
    protectedDescendantCache.set(id, false);
    return false;
  };
  const deletedIds: OutlineNodeId[] = [];
  const deferredDeletedIds = new Set<OutlineNodeId>();
  for (const id of scopedBaseIds) {
    if (scopedServerIds.has(id) || !pmById.has(id)) continue;
    if (isDeletionProtected(id) || hasProtectedDescendant(id)) {
      deferredDeletedIds.add(id);
    } else {
      deletedIds.push(id);
    }
  }
  return { deletedIds, deferredDeletedIds };
}

export function reconcileExternalNodesIntoDoc(params: {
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
  const { state, schema, baseNodes, serverNodes, focusRootId, hasEditorFocus, isComposing, inFlightOps } =
    params;

  const activeBase = baseNodes.filter((n) => n.deletedAt === null);
  const baseById = new Map<OutlineNodeId, OutlineNode>(activeBase.map((n) => [n.id, n]));
  const activeServer = serverNodes.filter((n) => n.deletedAt === null);
  const serverById = new Map<OutlineNodeId, OutlineNode>(activeServer.map((n) => [n.id, n]));

  const scopedRootId = focusRootId !== null && serverById.has(focusRootId) ? focusRootId : null;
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
  const capturedSel = captureSelectionAnchor(state.doc, state.selection);

  // 2. Snapshot current PM doc
  const { pmById, pmChildrenByParent, emptyPlaceholderId, isEmptySinglePlaceholder } =
    snapshotPmOutlineDoc(state.doc, scopedRootId, scopedBaseIds.size, baseById);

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
      if (fieldsDirty) fieldsDirtySet.add(id);
      if (pm.parentId !== base.parentNodeId) parentDirtySet.add(id);
    }
    if ((hasEditorFocus || isComposing) && (capturedSel.anchorNodeId === id || capturedSel.headNodeId === id)) {
      activeFocusSet.add(id);
    }
  }

  const isDirectlyProtected = (id: string): boolean =>
    fieldsDirtySet.has(id) || activeFocusSet.has(id);

  const locallyReorderedIds = computeLocallyReorderedIds(baseChildrenMap, pmChildrenByParent);

  // 4. Compute server deltas inside scopedRootId
  const { deletedIds, deferredDeletedIds } = collectServerDeletedIds({
    scopedBaseIds,
    scopedServerIds,
    baseById,
    pmById,
    fieldsDirtySet,
    isComposing,
    activeFocusSet,
  });

  const updatedIds: OutlineNodeId[] = [];
  const skippedFocusCleanUpdates = new Map<OutlineNodeId, OutlineNode>();
  for (const id of scopedServerIds) {
    if (!scopedBaseIds.has(id) || !pmById.has(id)) continue;
    const base = baseById.get(id);
    const srv = serverById.get(id);
    if (!base || !srv || areNodesFieldEquivalent(base, srv)) continue;

    if (isDirectlyProtected(id)) {
      if (!fieldsDirtySet.has(id) && activeFocusSet.has(id)) {
        skippedFocusCleanUpdates.set(id, base);
      }
      continue;
    }
    updatedIds.push(id);
  }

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
        if (matchingInFlight) matchingInFlight.consumed = true;
        else insertedNodes.push(child);
      }
      collectInserts(child.id);
    }
  }
  collectInserts(scopedRootId);

  const serverMovedSet = new Set<OutlineNodeId>();
  for (const id of scopedServerIds) {
    if (!scopedBaseIds.has(id) || !pmById.has(id)) continue;
    const base = baseById.get(id);
    const srv = serverById.get(id);
    if (base && srv && srv.parentNodeId !== base.parentNodeId) serverMovedSet.add(id);
  }
  for (const [parentId, srvSibs] of serverChildrenMap.entries()) {
    if (parentId !== scopedRootId && (parentId === null || !scopedServerIds.has(parentId))) continue;
    const baseSibs = (baseChildrenMap.get(parentId) ?? []).filter(
      (s) => scopedServerIds.has(s.id) && serverById.get(s.id)?.parentNodeId === parentId,
    );
    const baseRank = new Map<OutlineNodeId, number>();
    baseSibs.forEach((s, idx) => baseRank.set(s.id, idx));
    const comparableSrvIds = srvSibs.filter((s) => baseRank.has(s.id)).map((s) => s.id);
    const anchors = longestIncreasingSubsequenceIds(comparableSrvIds, baseRank);
    for (const id of comparableSrvIds) {
      if (!anchors.has(id)) serverMovedSet.add(id);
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
        if (activeFocusSet.has(child.id) || parentDirtySet.has(child.id) || locallyReorderedIds.has(child.id)) {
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

  const nextLastSyncedNodes: OutlineNode[] = activeServer.map((srv) => {
    const skippedFieldBase = skippedFocusCleanUpdates.get(srv.id);
    if (skippedFieldBase) return skippedFieldBase;
    if (skippedProtectedMoveIds.has(srv.id)) {
      const base = baseById.get(srv.id);
      if (base) return { ...srv, parentNodeId: base.parentNodeId, orderKey: base.orderKey };
    }
    return srv;
  });
  for (const deferredId of deferredDeletedIds) {
    const deferredBase = baseById.get(deferredId);
    if (deferredBase) nextLastSyncedNodes.push(deferredBase);
  }

  if (
    deletedIds.length === 0 &&
    updatedIds.length === 0 &&
    insertedNodes.length === 0 &&
    movedNodes.length === 0
  ) {
    return { tr: null, nextLastSyncedNodes };
  }

  // 5. Apply incremental edits to ProseMirror transaction
  const tr = applyReconcileDeltasToDoc({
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
  });
  return { tr, nextLastSyncedNodes };
}
