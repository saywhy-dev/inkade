import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  DocumentId,
  OutlineBatchOp,
  DocumentRecord,
  OutlineNode,
  OutlineNodeId,
  SyncOutlineBatchOperation,
} from "@inkade/core";
import {
  asOutlineNodeId,
  createClientDeterministicId,
  ID_PREFIXES,
  stripMarkdownToPlainText,
  outlineBaselineFromNode,
  OUTLINE_BATCH_MAX_OPS,
  OUTLINE_CONCURRENT_FIELDS,
  withOutlineBatchBaselines,
  CORE_ENTITY_TYPES,
} from "@inkade/core/pure";
import type { EntityDeleteRef, StoredSyncEntity } from "@inkade/sync-engine";
import type { DailyOutlineResponse } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import type { InkadeMutationOptions } from "../mutations/mutation-helpers.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import {
  buildReplicaEntityRecord,
  readReplicaDocument,
  readReplicaOutlineNodes,
} from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  collectSubtreeNodeIds,
  compareOrderKeyAndId,
  computeSiblingOrderKey,
  resolveMappedNodeId,
} from "./sync-hook-helpers.ts";

export interface LocalFirstOutlineBatchInput {
  readonly documentId: DocumentId;
  readonly dailyDate?: string | undefined;
  readonly requestId?: string | undefined;
  readonly operations: readonly SyncOutlineBatchOperation[];
}

interface OutlineBatchRetryState {
  readonly requestId: string;
  readonly generatedCreateIds: Map<number, OutlineNodeId>;
}

const outlineBatchRetryMap = new WeakMap<LocalFirstOutlineBatchInput, OutlineBatchRetryState>();

function stabilizeOutlineCreateOperations(
  operations: readonly SyncOutlineBatchOperation[],
  generatedCreateIds: Map<number, OutlineNodeId>,
): readonly SyncOutlineBatchOperation[] {
  return operations.map((op, index) => {
    if (op.op !== "create" || op.id !== undefined) return op;
    let nodeId = generatedCreateIds.get(index);
    if (!nodeId) {
      nodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
      generatedCreateIds.set(index, nodeId);
    }
    return { ...op, id: nodeId };
  });
}

export interface LocalFirstOutlineBatchResult {
  readonly documentId: DocumentId;
  readonly nodes: readonly OutlineNode[];
  readonly tempIdMap: Readonly<Record<string, OutlineNodeId>>;
  /** In send order; locally saved, not an application receipt. Empty on the direct REST path. */
  readonly mutationIds: readonly string[];
}

export interface OutlineBatchDraftState {
  readonly documentId: DocumentId;
  readonly nowIso: string;
  readonly nodesById: Map<OutlineNodeId, OutlineNode>;
  readonly baselineById: ReadonlyMap<OutlineNodeId, OutlineNode>;
  readonly dirtyPutIds: Set<OutlineNodeId>;
  readonly deleteIds: Set<OutlineNodeId>;
  readonly tempIdMap: Record<string, OutlineNodeId>;
  readonly normalizedOps: SyncOutlineBatchOperation[];
}

function applyCreateOp(
  state: OutlineBatchDraftState,
  rawOp: Extract<SyncOutlineBatchOperation, { readonly op: "create" }>,
): void {
  const nodeId = rawOp.id ?? createClientDeterministicId(ID_PREFIXES.outlineNode);
  if (rawOp.tempId) {
    if (rawOp.tempId in state.tempIdMap) throw new Error("Ambiguous temporary outline node ID");
    state.tempIdMap[rawOp.tempId] = nodeId;
  }
  const parentNodeId = resolveMappedNodeId(rawOp.parentNodeId, state.tempIdMap);
  const afterNodeId = resolveMappedNodeId(rawOp.afterNodeId, state.tempIdMap);
  const beforeNodeId = resolveMappedNodeId(rawOp.beforeNodeId, state.tempIdMap);
  const mirrorOfNodeId = resolveMappedNodeId(rawOp.mirrorOfNodeId, state.tempIdMap);
  const orderKey = computeSiblingOrderKey(
    state.nodesById,
    parentNodeId,
    afterNodeId,
    beforeNodeId,
    rawOp.explicitOrderKey ?? rawOp.orderKey,
  );
  const contentMarkdown = rawOp.contentMarkdown ?? "";
  const noteMarkdown = rawOp.noteMarkdown;
  const createdNode: OutlineNode = {
    id: nodeId,
    documentId: state.documentId,
    parentNodeId,
    orderKey,
    contentMarkdown,
    contentText: stripMarkdownToPlainText(contentMarkdown),
    noteMarkdown: noteMarkdown !== undefined ? noteMarkdown : "",
    noteText: noteMarkdown ? stripMarkdownToPlainText(noteMarkdown) : "",
    checked: rawOp.checked ?? null,
    collapsed: rawOp.collapsed ?? false,
    authorType: rawOp.authorType ?? "human",
    authorId: null,
    sourceBindingId: rawOp.sourceBindingId ?? null,
    mirrorOfNodeId,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: rawOp.embeddedEntity ?? null,
    createdAt: state.nowIso,
    updatedAt: state.nowIso,
    deletedAt: null,
  };

  state.nodesById.set(nodeId, createdNode);
  state.dirtyPutIds.add(nodeId);
  state.deleteIds.delete(nodeId);
  state.normalizedOps.push({
    ...rawOp,
    id: nodeId,
    parentNodeId,
    ...(afterNodeId !== null ? { afterNodeId } : {}),
    ...(beforeNodeId !== null ? { beforeNodeId } : {}),
    ...(mirrorOfNodeId !== null ? { mirrorOfNodeId } : {}),
    orderKey,
    explicitOrderKey: orderKey,
  });
}

function applyUpdateOp(
  state: OutlineBatchDraftState,
  rawOp: Extract<SyncOutlineBatchOperation, { readonly op: "update" }>,
): void {
  const nodeId = resolveMappedNodeId(rawOp.nodeId, state.tempIdMap) ?? rawOp.nodeId;
  const prev = state.nodesById.get(nodeId);
  const mirrorOfNodeId =
    rawOp.mirrorOfNodeId !== undefined
      ? resolveMappedNodeId(rawOp.mirrorOfNodeId, state.tempIdMap)
      : undefined;

  if (prev) {
    const nextContent = rawOp.contentMarkdown ?? prev.contentMarkdown;
    const nextNote = rawOp.noteMarkdown ?? prev.noteMarkdown;
    let nextNoteText = prev.noteText;
    if (rawOp.noteMarkdown !== undefined) {
      nextNoteText = nextNote ? stripMarkdownToPlainText(nextNote) : "";
    }
    const updatedNode: OutlineNode = {
      ...prev,
      contentMarkdown: nextContent,
      contentText:
        rawOp.contentMarkdown !== undefined ? stripMarkdownToPlainText(nextContent) : prev.contentText,
      ...(nextNote !== undefined ? { noteMarkdown: nextNote, noteText: nextNoteText } : {}),
      ...(rawOp.checked !== undefined ? { checked: rawOp.checked } : {}),
      ...(rawOp.collapsed !== undefined ? { collapsed: rawOp.collapsed } : {}),
      ...(rawOp.sourceBindingId !== undefined ? { sourceBindingId: rawOp.sourceBindingId } : {}),
      ...(mirrorOfNodeId !== undefined ? { mirrorOfNodeId } : {}),
      ...(rawOp.rolledOverToDocId !== undefined ? { rolledOverToDocId: rawOp.rolledOverToDocId } : {}),
      ...(rawOp.embeddedEntity !== undefined ? { embeddedEntity: rawOp.embeddedEntity } : {}),
      updatedAt: state.nowIso,
      deletedAt: null,
    };
    state.nodesById.set(nodeId, updatedNode);
    state.dirtyPutIds.add(nodeId);
    state.deleteIds.delete(nodeId);
  }

  const original = state.baselineById.get(nodeId) ?? prev;
  const baseline = original && rawOp.baseFields === undefined ? outlineBaselineFromNode(original) : undefined;
  if (baseline && prev && prev !== original) {
    // The server advances touched fields after every operation, including across page
    // boundaries. Keep the original snapshot for the fields this edit does not touch.
    const beforeEdit = outlineBaselineFromNode(prev);
    for (const field of OUTLINE_CONCURRENT_FIELDS) {
      if (rawOp[field] !== undefined) Object.assign(baseline.baseFields, { [field]: beforeEdit.baseFields[field] });
    }
  }
  state.normalizedOps.push({
    ...baseline,
    ...rawOp,
    nodeId,
    ...(mirrorOfNodeId !== undefined ? { mirrorOfNodeId } : {}),
  });
}

function applyMoveOp(
  state: OutlineBatchDraftState,
  rawOp: Extract<SyncOutlineBatchOperation, { readonly op: "move" }>,
): void {
  const nodeId = resolveMappedNodeId(rawOp.nodeId, state.tempIdMap) ?? rawOp.nodeId;
  const parentNodeId = resolveMappedNodeId(rawOp.parentNodeId, state.tempIdMap);
  const afterNodeId = resolveMappedNodeId(rawOp.afterNodeId, state.tempIdMap);
  const beforeNodeId = resolveMappedNodeId(rawOp.beforeNodeId, state.tempIdMap);
  const orderKey = computeSiblingOrderKey(
    state.nodesById,
    parentNodeId,
    afterNodeId,
    beforeNodeId,
    rawOp.explicitOrderKey ?? rawOp.orderKey,
    nodeId,
  );
  const prev = state.nodesById.get(nodeId);
  if (prev) {
    state.nodesById.set(nodeId, { ...prev, parentNodeId, orderKey, updatedAt: state.nowIso });
    state.dirtyPutIds.add(nodeId);
  }
  state.normalizedOps.push({
    ...rawOp,
    nodeId,
    parentNodeId,
    ...(afterNodeId !== null ? { afterNodeId } : {}),
    ...(beforeNodeId !== null ? { beforeNodeId } : {}),
    orderKey,
    explicitOrderKey: orderKey,
  });
}

function applyDeleteOp(
  state: OutlineBatchDraftState,
  rawOp: Extract<SyncOutlineBatchOperation, { readonly op: "delete" }>,
): void {
  const nodeId = resolveMappedNodeId(rawOp.nodeId, state.tempIdMap) ?? rawOp.nodeId;
  const original = state.baselineById.get(nodeId);
  const current = state.nodesById.get(nodeId);
  const baseline = current && rawOp.baseFields === undefined ? outlineBaselineFromNode(current) : undefined;
  for (const targetId of collectSubtreeNodeIds(nodeId, state.nodesById)) {
    state.nodesById.delete(targetId);
    state.dirtyPutIds.delete(targetId);
    state.deleteIds.add(targetId);
  }
  state.normalizedOps.push({
    // A node created in this paste has no observed remote timestamp.
    ...baseline,
    baseUpdatedAt: original?.updatedAt,
    ...rawOp,
    nodeId,
  });
}

export function applyOutlineBatchToDraft(
  state: OutlineBatchDraftState,
  operations: readonly SyncOutlineBatchOperation[],
): void {
  for (const op of operations) {
    if (op.op === "create") applyCreateOp(state, op);
    else if (op.op === "update") applyUpdateOp(state, op);
    else if (op.op === "move") applyMoveOp(state, op);
    else applyDeleteOp(state, op);
  }
}

async function loadMergedOutlineNodesForBatch(
  queryClient: ReturnType<typeof useQueryClient>,
  replicaStore: ReturnType<typeof useOptionalSyncEngine> extends infer T
    ? T extends { readonly replicaStore?: infer R }
      ? R
      : never
    : never,
  vars: LocalFirstOutlineBatchInput,
): Promise<OutlineNode[]> {
  const byId = new Map<OutlineNodeId, OutlineNode>();
  const cachedDaily = vars.dailyDate
    ? queryClient.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(vars.dailyDate))?.nodes
    : undefined;
  const cachedOutline = queryClient.getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(vars.documentId));
  for (const node of cachedDaily ?? []) byId.set(node.id, node);
  for (const node of cachedOutline ?? []) byId.set(node.id, node);
  if (replicaStore) {
    for (const node of await readReplicaOutlineNodes(replicaStore, vars.documentId)) {
      const prev = byId.get(node.id);
      if (!prev || node.updatedAt >= prev.updatedAt) {
        byId.set(node.id, node);
      }
    }
  }
  return [...byId.values()];
}

/** Local-first outline batch mutation hook with deterministic IDs, optimistic replica write, and outbox enqueue. */
export function useLocalFirstOutlineBatch(
  options?: InkadeMutationOptions<LocalFirstOutlineBatchResult, LocalFirstOutlineBatchInput>,
): UseMutationResult<LocalFirstOutlineBatchResult, Error, LocalFirstOutlineBatchInput> {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "always",
    ...options,
    mutationFn: async (vars): Promise<LocalFirstOutlineBatchResult> => {
      let retryState = outlineBatchRetryMap.get(vars);
      if (!retryState) {
        retryState = {
          requestId:
            vars.requestId ??
            `req_outline_${vars.documentId}_${createClientDeterministicId(ID_PREFIXES.outlineNode)}`,
          generatedCreateIds: new Map(),
        };
        outlineBatchRetryMap.set(vars, retryState);
      }
      const stabilizedOps = stabilizeOutlineCreateOperations(
        vars.operations,
        retryState.generatedCreateIds,
      );
      const existingNodes = await loadMergedOutlineNodesForBatch(
        queryClient,
        syncCtx?.replicaStore ?? null,
        vars,
      );
      if (!syncCtx?.engine) {
        const result = await requireInkadeClient(sdkCtx?.client ?? null).outlineNodes.batch({
          documentId: vars.documentId,
          operations: [...withOutlineBatchBaselines(stabilizedOps, existingNodes)],
        });
        queryClient.setQueryData(inkadeQueryKeys.outlineNodes(vars.documentId), result.nodes);
        await Promise.all(inkadeInvalidations.outlineChanged(queryClient, vars.documentId));
        return {
          documentId: result.documentId,
          nodes: result.nodes,
          tempIdMap: result.tempIdMap,
          mutationIds: [],
        };
      }

      const replicaStore = syncCtx.replicaStore;
      const nowIso = new Date().toISOString();
      const doc = replicaStore
        ? await readReplicaDocument(replicaStore, vars.documentId)
        : (queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(vars.documentId)) ?? null);

      const existingEntitiesById = new Map<OutlineNodeId, StoredSyncEntity>();
      if (replicaStore) {
        for (const entity of await replicaStore.listEntities("outline_node", {
          scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
          scopeRootId: vars.documentId,
        })) {
          existingEntitiesById.set(asOutlineNodeId(entity.entityId), entity);
        }
      }

      const draft: OutlineBatchDraftState = {
        documentId: vars.documentId,
        nowIso,
        nodesById: new Map(existingNodes.map((n) => [n.id, n])),
        baselineById: new Map(existingNodes.map((n) => [n.id, n])),
        dirtyPutIds: new Set(),
        deleteIds: new Set(),
        tempIdMap: {},
        normalizedOps: [],
      };
      applyOutlineBatchToDraft(draft, stabilizedOps);

      const puts: StoredSyncEntity[] = [];
      for (const putId of draft.dirtyPutIds) {
        const node = draft.nodesById.get(putId);
        if (!node) continue;
        puts.push(
          buildReplicaEntityRecord("outline_node", putId, node, {
            existing: existingEntitiesById.get(putId),
            spaceId: doc?.spaceId ?? null,
            scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
            scopeRootId: vars.documentId,
            version: null,
            updatedAt: nowIso,
          }),
        );
      }
      const deletes: EntityDeleteRef[] = [...draft.deleteIds].map((id) => ({
        entityType: "outline_node",
        entityId: id,
      }));
      // Each RPC page is schema-valid. Only the writer knows the final envelope bytes.
      const ops: OutlineBatchOp[] = [];
      for (let start = 0; start < draft.normalizedOps.length; start += OUTLINE_BATCH_MAX_OPS) {
        ops.push({
          op: "outline.batch",
          entityId: vars.documentId,
          ...(vars.dailyDate !== undefined ? { dailyDate: vars.dailyDate } : {}),
          operations: draft.normalizedOps.slice(start, start + OUTLINE_BATCH_MAX_OPS),
        });
      }
      const { records } = await syncCtx.engine.enqueueMutationGroupWithProjection({
        ops,
        atomicity: "outline_sequence",
        requestId: retryState.requestId,
        ...(replicaStore && (puts.length > 0 || deletes.length > 0)
          ? { projection: { puts, deletes } }
          : {}),
      });

      const sortedNodes = [...draft.nodesById.values()]
        .filter((n) => n.deletedAt === null)
        .sort(compareOrderKeyAndId);
      queryClient.setQueryData(inkadeQueryKeys.outlineNodes(vars.documentId), sortedNodes);
      const effectiveDailyDate = vars.dailyDate ?? doc?.dailyDate ?? undefined;
      if (effectiveDailyDate && doc) {
        queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(effectiveDailyDate), {
          document: doc,
          nodes: sortedNodes,
          created: false,
        });
      }

      return {
        documentId: vars.documentId,
        nodes: sortedNodes,
        tempIdMap: draft.tempIdMap,
        mutationIds: records.map((record) => record.mutationId),
      };
    },
    onSettled: (data, error, vars, context, mutCtx) => {
      if (!error) {
        outlineBatchRetryMap.delete(vars);
      }
      options?.onSettled?.(data, error, vars, context, mutCtx);
    },
  });
}
