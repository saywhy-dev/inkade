import {
  asDocumentId,
  asOutlineNodeId,
  type DocumentId,
  markdownToPlainText,
  outlineBatchOperationSchema,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import { z } from "zod";
import {
  doesDraftOwnerMatch,
  resolveCurrentDraftOwnerKey,
} from "../../../lib/draft-owner-key.ts";
import {
  parseDraftStorageScope,
  resolveEffectiveDraftStorageScope,
} from "./article-storage.ts";
import {
  readLocalStorageJson,
  removeLocalStorageKey,
  writeLocalStorageJson,
} from "../../../lib/storage.ts";

const EMERGENCY_OUTLINE_OPS_PREFIX = "inkade:outline-emergency-ops:v1:";

export interface StoredEmergencyOutlineSnapshot {
  readonly documentId: DocumentId;
  readonly operations: readonly OutlineBatchOperation[];
  readonly baseCreateCounts: Readonly<Record<string, number>>;
  readonly updatedAt: string;
  readonly ownerKey?: string | undefined;
}

function emergencyOutlineOpsKey(workspaceScope: string, documentId: DocumentId): string {
  return `${EMERGENCY_OUTLINE_OPS_PREFIX}${resolveEffectiveDraftStorageScope(workspaceScope)}:${documentId}`;
}

function normalizeCreateParentRef(parentNodeId: string | null | undefined): string {
  if (!parentNodeId) return "";
  return parentNodeId.startsWith("temp_") ? "__temp__" : parentNodeId;
}

function createOpMatchKey(contentMarkdown: string, parentNodeId: string | null | undefined): string {
  return `${contentMarkdown}\u0000${normalizeCreateParentRef(parentNodeId)}`;
}

function computeBaselineCreateCounts(nodes: readonly OutlineNode[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const node of nodes) {
    if (node.deletedAt !== null) continue;
    const directKey = createOpMatchKey(node.contentMarkdown, node.parentNodeId);
    counts[directKey] = (counts[directKey] ?? 0) + 1;
    const tempKey = createOpMatchKey(node.contentMarkdown, "__temp__");
    if (tempKey !== directKey) {
      counts[tempKey] = (counts[tempKey] ?? 0) + 1;
    }
  }
  return counts;
}

const STORED_EMERGENCY_OUTLINE_OPS_SCHEMA = z.object({
  documentId: z.string(),
  operations: z.array(outlineBatchOperationSchema),
  baseCreateCounts: z.record(z.string(), z.unknown()),
  updatedAt: z.string(),
  ownerKey: z.unknown().optional(),
});

export function readStoredEmergencyOutlineOps(
  workspaceScope: string,
  documentId: DocumentId,
): StoredEmergencyOutlineSnapshot | null {
  if (typeof window === "undefined") return null;
  const raw = readLocalStorageJson(
    emergencyOutlineOpsKey(workspaceScope, documentId),
  );
  const parsedResult = STORED_EMERGENCY_OUTLINE_OPS_SCHEMA.safeParse(raw);
  if (!parsedResult.success || parsedResult.data.documentId !== documentId) {
    return null;
  }
  const parsed = parsedResult.data;
  if (
    !doesDraftOwnerMatch(
      parsed.ownerKey,
      resolveCurrentDraftOwnerKey(parseDraftStorageScope(workspaceScope).baseUrl),
    )
  ) {
    return null;
  }
  const baseCreateCounts: Record<string, number> = {};
  for (const [key, value] of Object.entries(parsed.baseCreateCounts)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      baseCreateCounts[key] = value;
    }
  }
  return {
    documentId,
    operations: parsed.operations,
    baseCreateCounts,
    updatedAt: parsed.updatedAt,
    ...(typeof parsed.ownerKey === "string" && parsed.ownerKey.trim().length > 0
      ? { ownerKey: parsed.ownerKey.trim() }
      : {}),
  };
}

export function buildEmergencyOutlineOpsSnapshot(
  workspaceScope: string,
  documentId: DocumentId,
  operations: readonly OutlineBatchOperation[],
  baselineNodes: readonly OutlineNode[],
): StoredEmergencyOutlineSnapshot | null {
  if (typeof window === "undefined" || operations.length === 0) return null;
  const existing = readStoredEmergencyOutlineOps(workspaceScope, documentId);
  const merged: OutlineBatchOperation[] = existing ? [...existing.operations] : [];
  for (const nextOp of operations) {
    if (nextOp.op === "update") {
      let mergedIndex = -1;
      for (let i = merged.length - 1; i >= 0; i -= 1) {
        const candidate = merged[i];
        if (candidate?.op === "update" && candidate.nodeId === nextOp.nodeId) {
          mergedIndex = i;
          break;
        }
      }
      if (mergedIndex >= 0) {
        const prev = merged[mergedIndex];
        if (prev?.op === "update") {
          merged[mergedIndex] = { ...prev, ...nextOp };
          continue;
        }
      }
    }
    merged.push(nextOp);
  }
  const ownerKey = resolveCurrentDraftOwnerKey(parseDraftStorageScope(workspaceScope).baseUrl);
  return {
    documentId,
    operations: merged,
    baseCreateCounts: existing?.baseCreateCounts ?? computeBaselineCreateCounts(baselineNodes),
    updatedAt: new Date().toISOString(),
    ...(ownerKey ? { ownerKey } : {}),
  };
}

export function writeStoredEmergencyOutlineOps(
  workspaceScope: string,
  snapshot: StoredEmergencyOutlineSnapshot,
): boolean {
  if (typeof window === "undefined") return false;
  const ownerKey =
    snapshot.ownerKey?.trim() ||
    resolveCurrentDraftOwnerKey(parseDraftStorageScope(workspaceScope).baseUrl);
  return writeLocalStorageJson(emergencyOutlineOpsKey(workspaceScope, snapshot.documentId), {
    ...snapshot,
    ...(ownerKey ? { ownerKey } : {}),
  } satisfies StoredEmergencyOutlineSnapshot);
}

export function recordEmergencyOutlineOps(
  workspaceScope: string,
  documentId: DocumentId,
  operations: readonly OutlineBatchOperation[],
  baselineNodes: readonly OutlineNode[],
): void {
  const snapshot = buildEmergencyOutlineOpsSnapshot(
    workspaceScope,
    documentId,
    operations,
    baselineNodes,
  );
  if (!snapshot) return;
  writeStoredEmergencyOutlineOps(workspaceScope, snapshot);
}

export function clearStoredEmergencyOutlineOps(
  workspaceScope: string,
  documentId: DocumentId,
): void {
  if (typeof window === "undefined") return;
  removeLocalStorageKey(emergencyOutlineOpsKey(workspaceScope, documentId));
}

export function listStoredEmergencyOutlineOps(
  workspaceScope: string,
): StoredEmergencyOutlineSnapshot[] {
  if (typeof window === "undefined") return [];
  const effectiveScope = resolveEffectiveDraftStorageScope(workspaceScope);
  const scopePrefix = `${EMERGENCY_OUTLINE_OPS_PREFIX}${effectiveScope}:`;
  const snapshots: StoredEmergencyOutlineSnapshot[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (!key || !key.startsWith(scopePrefix)) continue;
    const docId = asDocumentId(key.slice(scopePrefix.length));
    const snapshot = readStoredEmergencyOutlineOps(effectiveScope, docId);
    if (snapshot) snapshots.push(snapshot);
  }
  return snapshots;
}

function resolveBatchNodeRef(
  ref: string | null | undefined,
  resolvedTempIds: ReadonlyMap<string, OutlineNodeId>,
): string | null | undefined {
  if (ref === undefined || ref === null) return ref;
  return resolvedTempIds.get(ref) ?? ref;
}

function doesNodeDifferFromUpdate(
  node: OutlineNode,
  op: Extract<OutlineBatchOperation, { readonly op: "update" }>,
): boolean {
  if (op.contentMarkdown !== undefined && node.contentMarkdown !== op.contentMarkdown) return true;
  if (op.noteMarkdown !== undefined && (node.noteMarkdown ?? "") !== op.noteMarkdown) return true;
  if (op.checked !== undefined && node.checked !== op.checked) return true;
  if (op.collapsed !== undefined && node.collapsed !== op.collapsed) return true;
  if (op.rolledOverToDocId !== undefined && (node.rolledOverToDocId ?? null) !== op.rolledOverToDocId) {
    return true;
  }
  if (op.sourceBindingId !== undefined && (node.sourceBindingId ?? null) !== op.sourceBindingId) {
    return true;
  }
  if (op.mirrorOfNodeId !== undefined && (node.mirrorOfNodeId ?? null) !== op.mirrorOfNodeId) {
    return true;
  }
  if (
    op.embeddedEntity !== undefined &&
    JSON.stringify(node.embeddedEntity ?? null) !== JSON.stringify(op.embeddedEntity ?? null)
  ) {
    return true;
  }
  return false;
}

function applyOptimisticOutlineOps(
  documentId: DocumentId,
  baseNodes: readonly OutlineNode[],
  ops: readonly OutlineBatchOperation[],
  updatedAt: string,
): OutlineNode[] {
  const nextNodes = [...baseNodes];
  const indexById = new Map<OutlineNodeId, number>();
  nextNodes.forEach((n, idx) => indexById.set(n.id, idx));
  const createdTempToId = new Map<string, OutlineNodeId>();

  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (!op) continue;
    if (op.op === "create") {
      const tempId = asOutlineNodeId(op.tempId ?? `nod_emergency_${i}`);
      if (op.tempId) createdTempToId.set(op.tempId, tempId);
      const resolvedParent = op.parentNodeId
        ? asOutlineNodeId(createdTempToId.get(op.parentNodeId) ?? op.parentNodeId)
        : null;
      let noteMarkdown = "";
      if (op.noteMarkdown !== undefined) {
        noteMarkdown = op.noteMarkdown;
      }
      const newNode: OutlineNode = {
        id: tempId,
        documentId,
        parentNodeId: resolvedParent,
        orderKey: op.orderKey ?? `z${String(i).padStart(4, "0")}`,
        contentMarkdown: op.contentMarkdown,
        contentText: markdownToPlainText(op.contentMarkdown),
        noteMarkdown,
        noteText: op.noteMarkdown ? markdownToPlainText(op.noteMarkdown) : "",
        checked: op.checked ?? null,
        collapsed: op.collapsed ?? false,
        authorType: op.authorType ?? "human",
        authorId: null,
        sourceBindingId: op.sourceBindingId ?? null,
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
        deletedAt: null,
        createdAt: updatedAt,
        updatedAt,
      };
      indexById.set(tempId, nextNodes.length);
      nextNodes.push(newNode);
    } else if (op.op === "update") {
      const idx = indexById.get(op.nodeId);
      if (idx === undefined) continue;
      const existing = nextNodes[idx];
      if (!existing) continue;
      nextNodes[idx] = {
        ...existing,
        ...(op.contentMarkdown !== undefined
          ? {
              contentMarkdown: op.contentMarkdown,
              contentText: markdownToPlainText(op.contentMarkdown),
            }
          : {}),
        ...(op.noteMarkdown !== undefined
          ? {
              noteMarkdown: op.noteMarkdown,
              noteText: op.noteMarkdown ? markdownToPlainText(op.noteMarkdown) : "",
            }
          : {}),
        ...(op.checked !== undefined ? { checked: op.checked } : {}),
        ...(op.collapsed !== undefined ? { collapsed: op.collapsed } : {}),
        updatedAt,
      };
    } else if (op.op === "move") {
      const idx = indexById.get(op.nodeId);
      if (idx === undefined) continue;
      const existing = nextNodes[idx];
      if (!existing) continue;
      const resolvedParent = op.parentNodeId
        ? asOutlineNodeId(createdTempToId.get(op.parentNodeId) ?? op.parentNodeId)
        : null;
      nextNodes[idx] = {
        ...existing,
        parentNodeId: resolvedParent,
        ...(op.orderKey !== undefined ? { orderKey: op.orderKey } : {}),
        updatedAt,
      };
    } else if (op.op === "delete") {
      const idx = indexById.get(op.nodeId);
      if (idx === undefined) continue;
      const existing = nextNodes[idx];
      if (!existing) continue;
      nextNodes[idx] = { ...existing, deletedAt: updatedAt, updatedAt };
    }
  }
  return nextNodes.filter((n) => n.deletedAt === null);
}

function buildLoadedNodeMatchIndex(loadedNodes: readonly OutlineNode[]): Map<string, OutlineNode[]> {
  const loadedMatches = new Map<string, OutlineNode[]>();
  for (const node of loadedNodes) {
    if (node.deletedAt !== null) continue;
    const directKey = createOpMatchKey(node.contentMarkdown, node.parentNodeId);
    const directList = loadedMatches.get(directKey) ?? [];
    directList.push(node);
    loadedMatches.set(directKey, directList);
    const tempKey = createOpMatchKey(node.contentMarkdown, "__temp__");
    if (tempKey !== directKey) {
      const tempList = loadedMatches.get(tempKey) ?? [];
      tempList.push(node);
      loadedMatches.set(tempKey, tempList);
    }
  }
  return loadedMatches;
}

function resolvePendingCreateOp(
  op: Extract<OutlineBatchOperation, { readonly op: "create" }>,
  snapshot: StoredEmergencyOutlineSnapshot,
  loadedMatches: ReadonlyMap<string, readonly OutlineNode[]>,
  accountedCreates: Record<string, number>,
  resolvedTempIds: Map<string, OutlineNodeId>,
  pendingCreateTempIds: Set<string>,
): OutlineBatchOperation | null {
  const key = createOpMatchKey(op.contentMarkdown, op.parentNodeId ?? null);
  const baseCount = snapshot.baseCreateCounts[key] ?? 0;
  const matched = loadedMatches.get(key) ?? [];
  const accounted = accountedCreates[key] ?? 0;
  if (matched.length > baseCount + accounted) {
    accountedCreates[key] = accounted + 1;
    const matchedNode = matched[matched.length - 1 - accounted] ?? matched[0];
    if (op.tempId && matchedNode) resolvedTempIds.set(op.tempId, matchedNode.id);
    return null;
  }
  if (op.tempId) pendingCreateTempIds.add(op.tempId);
  const parentNodeId = resolveBatchNodeRef(op.parentNodeId, resolvedTempIds);
  const afterNodeId = resolveBatchNodeRef(op.afterNodeId, resolvedTempIds);
  const beforeNodeId = resolveBatchNodeRef(op.beforeNodeId, resolvedTempIds);
  const mirrorOfNodeId = resolveBatchNodeRef(op.mirrorOfNodeId, resolvedTempIds);
  return {
    ...op,
    ...(parentNodeId !== undefined ? { parentNodeId } : {}),
    ...(afterNodeId !== undefined ? { afterNodeId } : {}),
    ...(beforeNodeId !== undefined ? { beforeNodeId } : {}),
    ...(mirrorOfNodeId !== undefined ? { mirrorOfNodeId } : {}),
  };
}

function resolvePendingUpdateOp(
  op: Extract<OutlineBatchOperation, { readonly op: "update" }>,
  nodesById: ReadonlyMap<OutlineNodeId, OutlineNode>,
  resolvedTempIds: ReadonlyMap<string, OutlineNodeId>,
): OutlineBatchOperation | null {
  const node = nodesById.get(op.nodeId);
  if (!node || node.deletedAt !== null || !doesNodeDifferFromUpdate(node, op)) return null;
  const mirrorOfNodeId = resolveBatchNodeRef(op.mirrorOfNodeId, resolvedTempIds);
  return { ...op, ...(mirrorOfNodeId !== undefined ? { mirrorOfNodeId } : {}) };
}

function resolvePendingMoveOp(
  op: Extract<OutlineBatchOperation, { readonly op: "move" }>,
  nodesById: ReadonlyMap<OutlineNodeId, OutlineNode>,
  resolvedTempIds: ReadonlyMap<string, OutlineNodeId>,
  pendingCreateTempIds: ReadonlySet<string>,
): OutlineBatchOperation | null {
  const node = nodesById.get(op.nodeId);
  if (!node || node.deletedAt !== null) return null;
  const parentNodeId = resolveBatchNodeRef(op.parentNodeId, resolvedTempIds) ?? null;
  const afterNodeId = resolveBatchNodeRef(op.afterNodeId, resolvedTempIds);
  const beforeNodeId = resolveBatchNodeRef(op.beforeNodeId, resolvedTempIds);
  const needsReplay =
    node.parentNodeId !== parentNodeId ||
    (op.parentNodeId !== null && pendingCreateTempIds.has(op.parentNodeId)) ||
    (op.orderKey !== undefined && node.orderKey !== op.orderKey);
  if (!needsReplay) return null;
  return {
    ...op,
    parentNodeId,
    ...(afterNodeId !== undefined ? { afterNodeId } : {}),
    ...(beforeNodeId !== undefined ? { beforeNodeId } : {}),
  };
}

export function reconcileEmergencyOutlineOps(
  documentId: DocumentId,
  snapshot: StoredEmergencyOutlineSnapshot,
  loadedNodes: readonly OutlineNode[],
): {
  readonly pendingOps: OutlineBatchOperation[];
  readonly optimisticNodes: OutlineNode[];
} {
  const nodesById = new Map<OutlineNodeId, OutlineNode>(loadedNodes.map((n) => [n.id, n]));
  const loadedMatches = buildLoadedNodeMatchIndex(loadedNodes);

  const accountedCreates: Record<string, number> = {};
  const resolvedTempIds = new Map<string, OutlineNodeId>();
  const pendingCreateTempIds = new Set<string>();
  const pendingOps: OutlineBatchOperation[] = [];

  for (const op of snapshot.operations) {
    let pending: OutlineBatchOperation | null = null;
    if (op.op === "create") {
      pending = resolvePendingCreateOp(
        op,
        snapshot,
        loadedMatches,
        accountedCreates,
        resolvedTempIds,
        pendingCreateTempIds,
      );
    } else if (op.op === "update") {
      pending = resolvePendingUpdateOp(op, nodesById, resolvedTempIds);
    } else if (op.op === "move") {
      pending = resolvePendingMoveOp(op, nodesById, resolvedTempIds, pendingCreateTempIds);
    } else if (op.op === "delete") {
      const node = nodesById.get(op.nodeId);
      if (node && node.deletedAt === null) pending = op;
    }
    if (pending) pendingOps.push(pending);
  }

  return {
    pendingOps,
    optimisticNodes:
      pendingOps.length > 0
        ? applyOptimisticOutlineOps(documentId, loadedNodes, pendingOps, snapshot.updatedAt)
        : [...loadedNodes],
  };
}
