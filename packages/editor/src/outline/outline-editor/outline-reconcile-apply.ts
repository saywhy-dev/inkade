import type { OutlineNode, OutlineNodeId } from "@inkade/core";
import type { Schema } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { restoreHumanCaretSelection, type CapturedSelectionAnchor } from "./outline-reconcile-helpers.ts";
import {
  applyDeletedDeltas,
  applyInsertedDeltas,
  applyMovedDeltas,
  applyUpdatedDeltas,
  removeEmptyPlaceholderIfInserted,
} from "./outline-reconcile-deltas.ts";
import { markExternalSyncTr } from "./pm-helpers.ts";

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

/**
 * Applies Phases 1-4 reconcile deltas onto a single external-sync ProseMirror transaction.
 * Deletes -> field/content updates -> inserts -> placeholder cleanup -> moves, then the caret is
 * restored and the transaction is marked as an external sync (Outline `nodeId` /
 * `AdeThreadBinding` identity is preserved because every phase works on stable node ids).
 */
export function applyReconcileDeltasToDoc(plan: ReconcileDeltaPlan): Transaction | null {
  const tr = plan.state.tr;

  const syntheticPlaceholderId = applyDeletedDeltas(tr, plan.schema, plan.deletedIds);
  applyUpdatedDeltas(tr, plan.schema, plan.serverById, plan.updatedIds);
  const insertedAny = applyInsertedDeltas(
    tr,
    plan.schema,
    plan.scopedRootId,
    plan.insertedNodes,
    plan.serverChildrenMap,
  );
  removeEmptyPlaceholderIfInserted(
    tr,
    plan.isEmptySinglePlaceholder || syntheticPlaceholderId !== null,
    syntheticPlaceholderId ?? plan.emptyPlaceholderId,
    insertedAny,
  );
  applyMovedDeltas(tr, plan.scopedRootId, plan.movedNodes, plan.serverChildrenMap);

  if (!tr.docChanged) return null;
  if (plan.capturedSel) restoreHumanCaretSelection(tr, plan.capturedSel, plan.isComposing);
  markExternalSyncTr(tr);
  return tr;
}
