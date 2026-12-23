import type {
  BatchOutlineNodesResult,
  DocumentId,
  OutlineNode,
  OutlineNodeId,
  ParsedOutlineBatchOperation,
} from "@inkade/core";
import {
  asOutlineNodeId,
  createClientDeterministicId,
  createOrderKeyBetween,
  CORE_ENTITY_TYPES,
  ID_PREFIXES,
} from "@inkade/core/pure";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { normalizeLocalVaultOutlineNode } from "../shell/local-vault-queries.ts";
import type {
  LocalOutlineNodePatchOp,
  LocalVaultOutlineNodeInput,
  LocalVaultWriter,
} from "../storage/local-vault-store.ts";

interface OutlineOrderEntry {
  readonly id: OutlineNodeId;
  readonly parentNodeId: OutlineNodeId | null;
  readonly orderKey: string;
  readonly deleted: boolean;
}

interface OutlineBatchState {
  readonly documentId: DocumentId;
  readonly nowIso: string;
  readonly orderEntries: Map<OutlineNodeId, OutlineOrderEntry>;
  readonly existingIds: Set<OutlineNodeId>;
  readonly patchOps: LocalOutlineNodePatchOp[];
  readonly tempIdMap: Record<string, OutlineNodeId>;
  readonly createdIds: OutlineNodeId[];
  readonly updatedIds: OutlineNodeId[];
  readonly movedIds: OutlineNodeId[];
  readonly deletedIds: OutlineNodeId[];
}

function compareOrderEntries(a: OutlineOrderEntry, b: OutlineOrderEntry): number {
  if (a.orderKey < b.orderKey) return -1;
  if (a.orderKey > b.orderKey) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function compareOutlineNodes(a: OutlineNode, b: OutlineNode): number {
  if (a.orderKey < b.orderKey) return -1;
  if (a.orderKey > b.orderKey) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function resolveNodeId(rawId: string, tempIdMap: Readonly<Record<string, OutlineNodeId>>): OutlineNodeId {
  const mapped = tempIdMap[rawId];
  return mapped ?? asOutlineNodeId(rawId);
}

function resolveNodeRef(
  rawId: string | null | undefined,
  tempIdMap: Readonly<Record<string, OutlineNodeId>>,
): OutlineNodeId | null {
  if (rawId === undefined || rawId === null) return null;
  return resolveNodeId(rawId, tempIdMap);
}

function computeSiblingOrderKey(
  entries: ReadonlyMap<OutlineNodeId, OutlineOrderEntry>,
  parentNodeId: OutlineNodeId | null,
  afterNodeId: OutlineNodeId | null,
  beforeNodeId: OutlineNodeId | null,
  excludeId?: OutlineNodeId,
): string {
  const siblings = [...entries.values()]
    .filter(
      (entry) =>
        !entry.deleted &&
        entry.parentNodeId === parentNodeId &&
        (excludeId === undefined || entry.id !== excludeId),
    )
    .sort(compareOrderEntries);
  const afterIdx =
    afterNodeId !== null ? siblings.findIndex((entry) => entry.id === afterNodeId) : -1;
  const beforeIdx =
    beforeNodeId !== null ? siblings.findIndex((entry) => entry.id === beforeNodeId) : -1;
  if (afterIdx >= 0 && beforeIdx >= 0 && afterIdx < beforeIdx) {
    return createOrderKeyBetween(
      siblings[afterIdx]?.orderKey ?? null,
      siblings[beforeIdx]?.orderKey ?? null,
    );
  }
  if (afterIdx >= 0) {
    return createOrderKeyBetween(
      siblings[afterIdx]?.orderKey ?? null,
      siblings[afterIdx + 1]?.orderKey ?? null,
    );
  }
  if (beforeIdx >= 0) {
    return createOrderKeyBetween(
      beforeIdx > 0 ? (siblings[beforeIdx - 1]?.orderKey ?? null) : null,
      siblings[beforeIdx]?.orderKey ?? null,
    );
  }
  const lastSibling = siblings[siblings.length - 1];
  return createOrderKeyBetween(lastSibling?.orderKey ?? null, null);
}

function collectSubtreeIds(rootId: OutlineNodeId, state: OutlineBatchState): OutlineNodeId[] {
  const collected: OutlineNodeId[] = [];
  const queue: OutlineNodeId[] = [rootId];
  const seen = new Set<OutlineNodeId>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined || seen.has(current)) continue;
    seen.add(current);
    const entry = state.orderEntries.get(current);
    if (!entry || entry.deleted) continue;
    collected.push(current);
    for (const candidate of state.orderEntries.values()) {
      if (candidate.parentNodeId === current && !candidate.deleted && !seen.has(candidate.id)) {
        queue.push(candidate.id);
      }
    }
  }
  return collected;
}

function appendCreateOperation(
  state: OutlineBatchState,
  op: Extract<ParsedOutlineBatchOperation, { readonly op: "create" }>,
): void {
  const nodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
  if (op.tempId) {
    if (state.tempIdMap[op.tempId]) {
      throw new Error("Ambiguous temporary outline node ID");
    }
    state.tempIdMap[op.tempId] = nodeId;
  }
  const parentNodeId = resolveNodeRef(op.parentNodeId, state.tempIdMap);
  const afterNodeId = resolveNodeRef(op.afterNodeId, state.tempIdMap);
  const beforeNodeId = resolveNodeRef(op.beforeNodeId, state.tempIdMap);
  const orderKey =
    op.orderKey ??
    computeSiblingOrderKey(state.orderEntries, parentNodeId, afterNodeId, beforeNodeId);
  const node: LocalVaultOutlineNodeInput = {
    id: nodeId,
    parentNodeId,
    orderKey,
    contentMarkdown: op.contentMarkdown,
    noteMarkdown: op.noteMarkdown ?? "",
    checked: op.checked ?? null,
    collapsed: op.collapsed ?? false,
    authorType: op.authorType ?? "human",
    ...(op.authorId !== undefined ? { authorId: op.authorId } : {}),
    ...(op.sourceBindingId !== undefined ? { sourceBindingId: op.sourceBindingId } : {}),
    ...(op.mirrorOfNodeId !== undefined
      ? { mirrorOfNodeId: resolveNodeRef(op.mirrorOfNodeId, state.tempIdMap) }
      : {}),
    ...(op.embeddedEntity !== undefined ? { embeddedEntity: op.embeddedEntity } : {}),
    createdAt: state.nowIso,
    updatedAt: state.nowIso,
  };
  state.patchOps.push({ op: "upsert", node });
  state.orderEntries.set(nodeId, {
    id: nodeId,
    parentNodeId,
    orderKey,
    deleted: false,
  });
  state.existingIds.add(nodeId);
  state.createdIds.push(nodeId);
}

function appendUpdateOperation(
  state: OutlineBatchState,
  op: Extract<ParsedOutlineBatchOperation, { readonly op: "update" }>,
): void {
  const nodeId = resolveNodeId(op.nodeId, state.tempIdMap);
  if (!state.existingIds.has(nodeId)) return;
  const node: LocalVaultOutlineNodeInput = {
    id: nodeId,
    ...(op.contentMarkdown !== undefined ? { contentMarkdown: op.contentMarkdown } : {}),
    ...(op.noteMarkdown !== undefined ? { noteMarkdown: op.noteMarkdown } : {}),
    ...(op.checked !== undefined ? { checked: op.checked } : {}),
    ...(op.collapsed !== undefined ? { collapsed: op.collapsed } : {}),
    ...(op.sourceBindingId !== undefined ? { sourceBindingId: op.sourceBindingId } : {}),
    ...(op.mirrorOfNodeId !== undefined
      ? { mirrorOfNodeId: resolveNodeRef(op.mirrorOfNodeId, state.tempIdMap) }
      : {}),
    ...(op.rolledOverToDocId !== undefined ? { rolledOverToDocId: op.rolledOverToDocId } : {}),
    ...(op.embeddedEntity !== undefined ? { embeddedEntity: op.embeddedEntity } : {}),
    updatedAt: state.nowIso,
  };
  state.patchOps.push({ op: "upsert", node });
  state.updatedIds.push(nodeId);
}

function appendMoveOperation(
  state: OutlineBatchState,
  op: Extract<ParsedOutlineBatchOperation, { readonly op: "move" }>,
): void {
  const nodeId = resolveNodeId(op.nodeId, state.tempIdMap);
  if (!state.existingIds.has(nodeId)) return;
  const parentNodeId = resolveNodeRef(op.parentNodeId, state.tempIdMap);
  const afterNodeId = resolveNodeRef(op.afterNodeId, state.tempIdMap);
  const beforeNodeId = resolveNodeRef(op.beforeNodeId, state.tempIdMap);
  const orderKey =
    op.orderKey ??
    computeSiblingOrderKey(
      state.orderEntries,
      parentNodeId,
      afterNodeId,
      beforeNodeId,
      nodeId,
    );
  state.patchOps.push({
    op: "upsert",
    node: { id: nodeId, parentNodeId, orderKey, updatedAt: state.nowIso },
  });
  state.orderEntries.set(nodeId, {
    id: nodeId,
    parentNodeId,
    orderKey,
    deleted: false,
  });
  state.movedIds.push(nodeId);
}

function appendDeleteOperation(
  state: OutlineBatchState,
  op: Extract<ParsedOutlineBatchOperation, { readonly op: "delete" }>,
): void {
  const nodeId = resolveNodeId(op.nodeId, state.tempIdMap);
  for (const targetId of collectSubtreeIds(nodeId, state)) {
    state.patchOps.push({ op: "delete", nodeId: targetId });
    const entry = state.orderEntries.get(targetId);
    if (entry) {
      state.orderEntries.set(targetId, { ...entry, deleted: true });
    }
    state.deletedIds.push(targetId);
  }
}

export interface ApplyLocalVaultOutlineBatchInput {
  readonly writer: Pick<LocalVaultWriter, "patchOutlineNodes">;
  readonly replicaStore: LocalReplicaStore;
  readonly documentId: DocumentId;
  readonly operations: readonly ParsedOutlineBatchOperation[];
}

/**
 * Applies a parsed editor outline batch directly to a standalone local vault, preserving
 * incremental node identity/order semantics and returning the structured batch result.
 */
export async function applyLocalVaultOutlineBatch(
  input: ApplyLocalVaultOutlineBatchInput,
): Promise<BatchOutlineNodesResult> {
  const nowIso = new Date().toISOString();
  const entities = await input.replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.OutlineNode, {
    scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
    scopeRootId: input.documentId,
  });
  const orderEntries = new Map<OutlineNodeId, OutlineOrderEntry>();
  const existingIds = new Set<OutlineNodeId>();
  for (const entity of entities) {
    const node = normalizeLocalVaultOutlineNode(entity.data);
    if (!node) continue;
    existingIds.add(node.id);
    orderEntries.set(node.id, {
      id: node.id,
      parentNodeId: node.parentNodeId,
      orderKey: node.orderKey,
      deleted: node.deletedAt !== null,
    });
  }
  const state: OutlineBatchState = {
    documentId: input.documentId,
    nowIso,
    orderEntries,
    existingIds,
    patchOps: [],
    tempIdMap: {},
    createdIds: [],
    updatedIds: [],
    movedIds: [],
    deletedIds: [],
  };
  for (const op of input.operations) {
    if (op.op === "create") appendCreateOperation(state, op);
    else if (op.op === "update") appendUpdateOperation(state, op);
    else if (op.op === "move") appendMoveOperation(state, op);
    else appendDeleteOperation(state, op);
  }
  if (state.patchOps.length > 0) {
    await input.writer.patchOutlineNodes(input.documentId, state.patchOps);
  }

  const latestEntities = await input.replicaStore.listEntities(
    CORE_ENTITY_TYPES.byKey.OutlineNode,
    {
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: input.documentId,
    },
  );
  const nodes: OutlineNode[] = [];
  for (const entity of latestEntities) {
    const node = normalizeLocalVaultOutlineNode(entity.data);
    if (node && node.deletedAt === null) nodes.push(node);
  }
  nodes.sort(compareOutlineNodes);
  const nodeById = new Map<OutlineNodeId, OutlineNode>();
  for (const node of nodes) nodeById.set(node.id, node);
  const collectNodes = (ids: readonly OutlineNodeId[]): OutlineNode[] => {
    const collected: OutlineNode[] = [];
    for (const id of ids) {
      const node = nodeById.get(id);
      if (node) collected.push(node);
    }
    return collected;
  };
  return {
    documentId: input.documentId,
    tempIdMap: state.tempIdMap,
    created: collectNodes(state.createdIds),
    updated: collectNodes(state.updatedIds),
    moved: collectNodes(state.movedIds),
    deletedIds: state.deletedIds,
    nodes,
  };
}
