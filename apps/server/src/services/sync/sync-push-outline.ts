import {
  type DocumentId,
  type DocumentRecord,
  ID_PREFIXES,
  InkadeError,
  type OutlineNode,
  type OutlineNodeId,
  type Space,
  type SyncMutationOp,
  asOutlineNodeId,
  evaluateScopeAccess,
  isValidOrderKey,
  markdownToPlainText,
} from "@inkade/core";
import type {
  DocumentRepo,
  OutlineRepo,
  RevisionLinkRepo,
  SearchFtsRepo,
  SpaceRepo,
  SyncRepo,
  TransactionRunner,
  WorkspaceRepo,
} from "@inkade/db";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import { reconcileRecurrenceOnUpdateOp } from "../outline/recurrence.ts";
import type { OutlineServiceDeps } from "../outline/types.ts";
import type { OutlineService } from "../outline-service.ts";
import { getAllWorkspaceSpaces } from "../scope-guard.ts";
import {
  type SyncOpHandledResult,
  assertDocumentScopeAccess,
  assertSyncDeterministicId,
  resolveSyncActorMeta,
} from "./sync-push-document.ts";

export interface SyncOutlineHandlerDeps {
  readonly tx: TransactionRunner;
  readonly syncRepo: SyncRepo;
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionLinkRepo: RevisionLinkRepo;
  readonly workspaceRepo: WorkspaceRepo;
  readonly sseHub: SseHub;
  readonly outlineService: OutlineService;
}

export type SyncOutlineOp = Extract<
  SyncMutationOp,
  { kind: "outline.batch" | "daily.append" }
>;

type OutlineBatchSubOp = Extract<SyncOutlineOp, { kind: "outline.batch" }>["operations"][number];

const UNUSED_SEARCH_FTS_REPO: SearchFtsRepo = {
  searchFts: () => Promise.resolve([]),
  upsertFtsEntry: () => Promise.resolve(),
  deleteFtsByEntityKeyPrefix: () => Promise.resolve(),
};

function createOutlineRecurrenceDeps(deps: SyncOutlineHandlerDeps): OutlineServiceDeps {
  return {
    repos: {
      tx: deps.tx,
      spaceRepo: deps.spaceRepo,
      documentRepo: deps.documentRepo,
      outlineRepo: deps.outlineRepo,
      revisionLinkRepo: deps.revisionLinkRepo,
      workspaceRepo: deps.workspaceRepo,
      searchFtsRepo: UNUSED_SEARCH_FTS_REPO,
    },
    sseHub: deps.sseHub,
  };
}

async function loadDocumentNodeMap(
  outlineRepo: OutlineRepo,
  documentId: DocumentId,
): Promise<Map<string, OutlineNode>> {
  const nodes = await outlineRepo.listOutlineNodes(documentId, { includeDeleted: true });
  return new Map(nodes.map((node) => [node.id, node]));
}

/**
 * Records the document's own `put` changelog + checksum entry after an outline-node mutation.
 *
 * Outline mutations (`outline.batch` / `daily.append`) bump `documents.version` through
 * `recordOutlinePostMutationRevisionSync`, but only the touched `outline_node` rows enter
 * `sync_changelog` / `sync_entity_checksums`. Without this entry the document's
 * `entity_seq` never advances, so the push response could not echo a seq that matches the
 * server-side bucket checksum and clients would drift forever (and other clients would never
 * learn the new document version).
 */
async function recordOutlineDocumentSyncChange(
  deps: SyncOutlineHandlerDeps,
  doc: DocumentRecord,
): Promise<void> {
  if (doc.trashedAt !== null) {
    return;
  }
  await deps.syncRepo.recordChanges(doc.workspaceId, [
    {
      entityType: "document",
      entityId: doc.id,
      op: "put",
      documentId: doc.id,
      spaceId: doc.spaceId,
      kind: doc.kind,
      visibility: doc.visibility ?? null,
      occurredAt: doc.updatedAt,
    },
  ]);
}

function findNearestAliveAncestorId(
  nodeMap: ReadonlyMap<string, OutlineNode>,
  startParentId: OutlineNodeId | string | null | undefined,
  selfId: string,
): OutlineNodeId | null {
  let cursor: string | null = startParentId ?? null;
  const visited = new Set<string>([selfId]);
  while (cursor !== null) {
    if (visited.has(cursor)) {
      return null;
    }
    visited.add(cursor);
    const parent = nodeMap.get(cursor);
    if (!parent) {
      return null;
    }
    if (parent.deletedAt === null) {
      return parent.id;
    }
    cursor = parent.parentNodeId;
  }
  return null;
}

function wouldCreateParentCycle(
  nodeMap: ReadonlyMap<string, OutlineNode>,
  nodeId: OutlineNodeId | string,
  candidateParentId: OutlineNodeId | string | null,
): boolean {
  let cursor: string | null = candidateParentId;
  const visited = new Set<string>();
  while (cursor !== null) {
    if (cursor === nodeId || visited.has(cursor)) {
      return true;
    }
    visited.add(cursor);
    const current = nodeMap.get(cursor);
    if (!current || current.deletedAt !== null) {
      return false;
    }
    cursor = current.parentNodeId;
  }
  return false;
}

function validateSiblingPositionRefs(
  nodeMap: ReadonlyMap<string, OutlineNode>,
  parentNodeId: OutlineNodeId | null,
  rawAfterId: string | null | undefined,
  rawBeforeId: string | null | undefined,
  rawExplicitOrderKey: string | undefined,
  excludeNodeId: string,
  warnings: string[],
): {
  afterNodeId: OutlineNodeId | undefined;
  beforeNodeId: OutlineNodeId | undefined;
  orderKey: string | undefined;
} {
  let afterNodeId: OutlineNodeId | undefined;
  let beforeNodeId: OutlineNodeId | undefined;
  let orderKey = rawExplicitOrderKey;

  if (rawAfterId !== undefined && rawAfterId !== null) {
    const afterNode = nodeMap.get(rawAfterId);
    if (
      afterNode &&
      afterNode.deletedAt === null &&
      afterNode.parentNodeId === parentNodeId &&
      afterNode.id !== excludeNodeId
    ) {
      afterNodeId = afterNode.id;
    } else {
      warnings.push(`Dropped stale or mismatched afterNodeId ${rawAfterId} for ${excludeNodeId}`);
    }
  }

  if (rawBeforeId !== undefined && rawBeforeId !== null) {
    const beforeNode = nodeMap.get(rawBeforeId);
    if (
      beforeNode &&
      beforeNode.deletedAt === null &&
      beforeNode.parentNodeId === parentNodeId &&
      beforeNode.id !== excludeNodeId
    ) {
      beforeNodeId = beforeNode.id;
    } else {
      warnings.push(
        `Dropped stale or mismatched beforeNodeId ${rawBeforeId} for ${excludeNodeId}`,
      );
    }
  }

  if (afterNodeId !== undefined && beforeNodeId !== undefined) {
    const afterKey = nodeMap.get(afterNodeId)?.orderKey ?? "";
    const beforeKey = nodeMap.get(beforeNodeId)?.orderKey ?? "";
    if (afterKey >= beforeKey) {
      warnings.push(
        `Dropped inverted beforeNodeId ${beforeNodeId} relative to ${afterNodeId}`,
      );
      beforeNodeId = undefined;
    }
  }

  if (orderKey !== undefined && !isValidOrderKey(orderKey)) {
    warnings.push(`Dropped invalid orderKey ${orderKey} for ${excludeNodeId}`);
    orderKey = undefined;
  }

  return { afterNodeId, beforeNodeId, orderKey };
}

async function resolveAuthorizedMirrorTarget(
  deps: SyncOutlineHandlerDeps,
  principal: Principal,
  spaces: readonly Space[],
  targetNodeId: string | null | undefined,
  warnings: string[],
  contextId: string,
): Promise<OutlineNodeId | null | undefined> {
  if (targetNodeId === undefined || targetNodeId === null) {
    return targetNodeId;
  }
  const brandedTargetId = asOutlineNodeId(targetNodeId);
  const match = await deps.outlineRepo.findOutlineNodeByIdInWorkspace(
    principal.workspaceId,
    brandedTargetId,
  );
  if (!match || match.node.deletedAt !== null) {
    warnings.push(`Skipped missing or deleted mirror target ${targetNodeId} on ${contextId}`);
    return undefined;
  }
  const targetDoc = await deps.documentRepo.getDocumentById(
    principal.workspaceId,
    match.documentId,
  );
  if (!targetDoc) {
    warnings.push(`Skipped missing mirror target document for ${targetNodeId} on ${contextId}`);
    return undefined;
  }
  const decision = evaluateScopeAccess(
    principal.scope,
    "read",
    {
      spaceId: targetDoc.spaceId,
      kind: targetDoc.kind,
      tags: targetDoc.tags,
    },
    spaces,
  );
  if (!decision.allowed) {
    warnings.push(`Skipped unauthorized mirror target ${targetNodeId} on ${contextId}`);
    return undefined;
  }
  return brandedTargetId;
}

function hasSubstantiveUpdateFields(
  subOp: Extract<OutlineBatchSubOp, { op: "update" }>,
): boolean {
  return (
    subOp.contentMarkdown !== undefined ||
    subOp.noteMarkdown !== undefined ||
    subOp.checked !== undefined ||
    subOp.dueDate !== undefined ||
    subOp.scheduledDate !== undefined ||
    subOp.priority !== undefined ||
    subOp.recurrenceRule !== undefined ||
    subOp.mirrorOfNodeId !== undefined ||
    subOp.rolledOverToDocId !== undefined
  );
}

async function syncPermittedMirrorSiblings(
  deps: SyncOutlineHandlerDeps,
  principal: Principal,
  spaces: readonly Space[],
  sourceNode: OutlineNode,
  warnings: string[],
): Promise<void> {
  const rootSourceId = sourceNode.mirrorOfNodeId ?? sourceNode.id;
  const clusterMatches = await deps.outlineRepo.listMirrorNodesOf(
    principal.workspaceId,
    rootSourceId,
  );
  const rootMatch =
    rootSourceId !== sourceNode.id
      ? await deps.outlineRepo.findOutlineNodeByIdInWorkspace(
          principal.workspaceId,
          rootSourceId,
        )
      : null;

  const targets = [
    ...(rootMatch ? [rootMatch] : []),
    ...clusterMatches.filter((m) => m.node.id !== sourceNode.id),
  ];

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const now = new Date().toISOString();

  for (const target of targets) {
    if (target.node.id === sourceNode.id || target.node.deletedAt !== null) {
      continue;
    }
    const targetDoc = await deps.documentRepo.getDocumentById(
      principal.workspaceId,
      target.documentId,
    );
    if (!targetDoc) {
      continue;
    }
    const access = evaluateScopeAccess(
      principal.scope,
      "write",
      {
        spaceId: targetDoc.spaceId,
        kind: targetDoc.kind,
        tags: targetDoc.tags,
      },
      spaces,
    );
    if (!access.allowed) {
      warnings.push(
        `Skipped mirror propagation to unauthorized document ${targetDoc.id} (node ${target.node.id})`,
      );
      continue;
    }
    await deps.outlineRepo.updateOutlineNode(
      principal.workspaceId,
      targetDoc.id,
      target.node.id,
      {
        contentMarkdown: sourceNode.contentMarkdown,
        noteMarkdown: sourceNode.noteMarkdown,
        checked: sourceNode.checked,
        dueDate: sourceNode.dueDate,
        scheduledDate: sourceNode.scheduledDate,
        priority: sourceNode.priority,
        recurrenceRule: sourceNode.recurrenceRule,
      },
      { recordRevision: false, actorType, actorId, timestamp: now },
    );
  }
}

async function executeOutlineCreateOp(
  deps: SyncOutlineHandlerDeps,
  principal: Principal,
  docId: DocumentId,
  spaces: readonly Space[],
  subOp: Extract<OutlineBatchSubOp, { op: "create" }>,
  warnings: string[],
  nodeMap: Map<string, OutlineNode>,
): Promise<boolean> {
  if (!subOp.id) {
    throw new InkadeError("VALIDATION_ERROR", "Missing deterministic outline node id in create op");
  }
  assertSyncDeterministicId(ID_PREFIXES.outlineNode, subOp.id, "outline.batch create");

  if (nodeMap.has(subOp.id)) {
    return false;
  }

  let resolvedParentId: OutlineNodeId | null = null;
  if (subOp.parentNodeId) {
    const parent = nodeMap.get(subOp.parentNodeId);
    if (!parent || parent.deletedAt !== null) {
      warnings.push(
        `Parent ${subOp.parentNodeId} missing or deleted for ${subOp.id}; attached to document root`,
      );
    } else {
      resolvedParentId = parent.id;
    }
  }

  const { afterNodeId, beforeNodeId, orderKey } = validateSiblingPositionRefs(
    nodeMap,
    resolvedParentId,
    subOp.afterNodeId,
    subOp.beforeNodeId,
    subOp.explicitOrderKey ?? subOp.orderKey,
    subOp.id,
    warnings,
  );

  const authorizedMirrorId = await resolveAuthorizedMirrorTarget(
    deps,
    principal,
    spaces,
    subOp.mirrorOfNodeId,
    warnings,
    subOp.id,
  );

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const created = await deps.outlineRepo.createOutlineNode(
    principal.workspaceId,
    {
      documentId: docId,
      parentNodeId: resolvedParentId,
      afterNodeId,
      beforeNodeId,
      ...(orderKey !== undefined ? { orderKey } : {}),
      contentMarkdown: subOp.contentMarkdown,
      noteMarkdown: subOp.noteMarkdown,
      collapsed: subOp.collapsed,
      checked: subOp.checked,
      dueDate: subOp.dueDate,
      scheduledDate: subOp.scheduledDate,
      priority: subOp.priority,
      recurrenceRule: subOp.recurrenceRule,
      ...(authorizedMirrorId !== undefined ? { mirrorOfNodeId: authorizedMirrorId } : {}),
    },
    {
      id: asOutlineNodeId(subOp.id),
      recordRevision: false,
      actorType,
      actorId,
    },
  );
  nodeMap.set(created.id, created);
  return true;
}

async function executeOutlineMoveOp(
  deps: SyncOutlineHandlerDeps,
  principal: Principal,
  docId: DocumentId,
  subOp: Extract<OutlineBatchSubOp, { op: "move" }>,
  warnings: string[],
  nodeMap: Map<string, OutlineNode>,
): Promise<boolean> {
  const existing = nodeMap.get(subOp.nodeId);
  if (!existing || existing.deletedAt !== null) {
    warnings.push(`Skipped move for missing or deleted node ${subOp.nodeId}`);
    return false;
  }

  let resolvedParentId: OutlineNodeId | null = null;
  if (subOp.parentNodeId !== null && subOp.parentNodeId !== undefined) {
    const targetParent = nodeMap.get(subOp.parentNodeId);
    if (!targetParent || targetParent.deletedAt !== null) {
      warnings.push(
        `Move target parent ${subOp.parentNodeId} missing or deleted for ${subOp.nodeId}; moved to root`,
      );
    } else if (wouldCreateParentCycle(nodeMap, existing.id, targetParent.id)) {
      warnings.push(
        `Move would create ancestor cycle for ${subOp.nodeId} -> ${subOp.parentNodeId}; moved to root`,
      );
    } else {
      resolvedParentId = targetParent.id;
    }
  }

  const { afterNodeId, beforeNodeId, orderKey } = validateSiblingPositionRefs(
    nodeMap,
    resolvedParentId,
    subOp.afterNodeId,
    subOp.beforeNodeId,
    subOp.explicitOrderKey ?? subOp.orderKey,
    existing.id,
    warnings,
  );

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const moved = await deps.outlineRepo.moveOutlineNode(
    principal.workspaceId,
    docId,
    existing.id,
    {
      parentNodeId: resolvedParentId,
      afterNodeId,
      beforeNodeId,
      ...(orderKey !== undefined ? { orderKey } : {}),
    },
    {
      recordRevision: false,
      actorType,
      actorId,
    },
  );
  nodeMap.set(moved.id, moved);
  return true;
}

async function executeOutlineDeleteOp(
  deps: SyncOutlineHandlerDeps,
  principal: Principal,
  docId: DocumentId,
  subOp: Extract<OutlineBatchSubOp, { op: "delete" }>,
  nodeMap: Map<string, OutlineNode>,
): Promise<boolean> {
  const existing = nodeMap.get(subOp.nodeId);
  if (!existing || existing.deletedAt !== null) {
    return false;
  }
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const deletedNodes = await deps.outlineRepo.softDeleteOutlineNode(
    principal.workspaceId,
    docId,
    existing.id,
    {
      recordRevision: false,
      actorType,
      actorId,
    },
  );
  for (const deletedNode of deletedNodes) {
    nodeMap.set(deletedNode.id, deletedNode);
  }
  return true;
}

async function executeOutlineUpdateOp(
  deps: SyncOutlineHandlerDeps,
  principal: Principal,
  doc: DocumentRecord,
  spaces: readonly Space[],
  subOp: Extract<OutlineBatchSubOp, { op: "update" }>,
  warnings: string[],
  nodeMap: Map<string, OutlineNode>,
): Promise<boolean> {
  const existing = nodeMap.get(subOp.nodeId);
  if (!existing) {
    warnings.push(`Skipped update for missing node ${subOp.nodeId}`);
    return false;
  }

  const now = new Date().toISOString();
  if (existing.deletedAt !== null) {
    if (!hasSubstantiveUpdateFields(subOp)) {
      warnings.push(`Skipped collapse-only update on deleted node ${subOp.nodeId}`);
      return false;
    }
    const resurrectParentId = findNearestAliveAncestorId(
      nodeMap,
      existing.parentNodeId,
      existing.id,
    );
    const resurrectedNode: OutlineNode = {
      ...existing,
      parentNodeId: resurrectParentId,
      deletedAt: null,
    };
    const safeNoteMarkdown = existing.noteMarkdown ?? "";
    await deps.outlineRepo.upsertOutlineNodeFromSnapshot(doc.id, resurrectedNode, {
      contentText: markdownToPlainText(existing.contentMarkdown),
      noteMarkdown: safeNoteMarkdown,
      noteText: safeNoteMarkdown ? markdownToPlainText(safeNoteMarkdown) : "",
      updatedAt: now,
    });
    nodeMap.set(resurrectedNode.id, resurrectedNode);
    warnings.push(
      `Resurrected deleted node ${subOp.nodeId} under ancestor ${resurrectParentId ?? "root"}`,
    );
  }

  const authorizedMirrorId =
    subOp.mirrorOfNodeId !== undefined
      ? await resolveAuthorizedMirrorTarget(
          deps,
          principal,
          spaces,
          subOp.mirrorOfNodeId,
          warnings,
          subOp.nodeId,
        )
      : undefined;

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const updateInput = {
    ...(subOp.contentMarkdown !== undefined ? { contentMarkdown: subOp.contentMarkdown } : {}),
    ...(subOp.noteMarkdown !== undefined ? { noteMarkdown: subOp.noteMarkdown } : {}),
    ...(subOp.collapsed !== undefined ? { collapsed: subOp.collapsed } : {}),
    ...(subOp.checked !== undefined ? { checked: subOp.checked } : {}),
    ...(subOp.dueDate !== undefined ? { dueDate: subOp.dueDate } : {}),
    ...(subOp.scheduledDate !== undefined ? { scheduledDate: subOp.scheduledDate } : {}),
    ...(subOp.priority !== undefined ? { priority: subOp.priority } : {}),
    ...(subOp.recurrenceRule !== undefined ? { recurrenceRule: subOp.recurrenceRule } : {}),
    ...(authorizedMirrorId !== undefined ? { mirrorOfNodeId: authorizedMirrorId } : {}),
    ...(subOp.rolledOverToDocId !== undefined
      ? { rolledOverToDocId: subOp.rolledOverToDocId }
      : {}),
  };

  let updatedNode = await deps.outlineRepo.updateOutlineNode(
    principal.workspaceId,
    doc.id,
    existing.id,
    updateInput,
    { recordRevision: false, actorType, actorId, timestamp: now },
  );

  if (hasSubstantiveUpdateFields(subOp)) {
    await syncPermittedMirrorSiblings(deps, principal, spaces, updatedNode, warnings);
  }

  const recurrenceResult = await reconcileRecurrenceOnUpdateOp(
    createOutlineRecurrenceDeps(deps),
    principal,
    doc,
    existing,
    updatedNode,
    spaces,
    [],
  );
  updatedNode = recurrenceResult.node;
  nodeMap.set(updatedNode.id, updatedNode);

  return true;
}

async function handleOutlineBatch(
  deps: SyncOutlineHandlerDeps,
  principal: Principal,
  op: Extract<SyncOutlineOp, { kind: "outline.batch" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Outline document not found: ${op.entityId}`);
  }
  if (doc.kind !== "outline") {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Document ${doc.id} is not an outline (kind: ${doc.kind})`,
    );
  }

  const requiredAction = op.operations.every((subOp) => subOp.op === "create")
    ? "append"
    : "write";
  await assertDocumentScopeAccess(
    deps.spaceRepo,
    workspaceId,
    principal,
    doc,
    requiredAction,
  );

  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  await deps.revisionLinkRepo.ensureOutlineBaselineRevision(doc);

  const warnings: string[] = [];
  let mutatedCount = 0;
  // One node map for the whole batch: every sub-op used to re-read the document's entire node
  // table (a 100-op batch over a 2 000-node outline loaded 202 000 rows / 836 ms while holding the
  // workspace write mutex). The map is mutated locally as sub-ops create / move / delete / update.
  const nodeMap = await loadDocumentNodeMap(deps.outlineRepo, doc.id);

  for (const subOp of op.operations) {
    let opMutated = false;
    switch (subOp.op) {
      case "create":
        opMutated = await executeOutlineCreateOp(
          deps,
          principal,
          doc.id,
          spaces,
          subOp,
          warnings,
          nodeMap,
        );
        break;
      case "move":
        opMutated = await executeOutlineMoveOp(
          deps,
          principal,
          doc.id,
          subOp,
          warnings,
          nodeMap,
        );
        break;
      case "delete":
        opMutated = await executeOutlineDeleteOp(deps, principal, doc.id, subOp, nodeMap);
        break;
      case "update":
        opMutated = await executeOutlineUpdateOp(
          deps,
          principal,
          doc,
          spaces,
          subOp,
          warnings,
          nodeMap,
        );
        break;
    }
    if (opMutated) {
      mutatedCount += 1;
    }
  }

  let latestDoc = await deps.documentRepo.getDocumentById(workspaceId, doc.id);
  if (mutatedCount > 0 && latestDoc) {
    const { actorType, actorId } = resolveSyncActorMeta(principal);
    await deps.revisionLinkRepo.recordOutlinePostMutationRevision({
      documentId: doc.id,
      currentVersion: latestDoc.version,
      actorType,
      actorId,
      changeSummary: "offline_outline_batch",
      ts: new Date().toISOString(),
    });
    latestDoc = await deps.documentRepo.getDocumentById(workspaceId, doc.id);
    if (latestDoc) {
      await recordOutlineDocumentSyncChange(deps, latestDoc);
    }
  }

  return {
    status: "applied",
    canonicalEntityId: doc.id,
    canonicalDocumentId: doc.id,
    newVersion: latestDoc?.version ?? doc.version,
    entity: latestDoc ?? doc,
    ...(warnings.length > 0 ? { warnings } : {}),
    mutated: mutatedCount > 0,
  };
}

async function handleDailyAppend(
  deps: SyncOutlineHandlerDeps,
  principal: Principal,
  op: Extract<SyncOutlineOp, { kind: "daily.append" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertSyncDeterministicId(ID_PREFIXES.outlineNode, op.nodeId, "daily.append");

  const dailyView = await deps.outlineService.getOrCreateDailyOutline(principal, op.date);
  const dailyDoc = dailyView.document;
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, dailyDoc, "append");

  const existingNode = await deps.outlineRepo.getOutlineNodeById(dailyDoc.id, op.nodeId);
  if (existingNode) {
    return {
      status: "applied",
      canonicalEntityId: dailyDoc.id,
      canonicalDocumentId: dailyDoc.id,
      newVersion: dailyDoc.version,
      entity: dailyDoc,
      mutated: false,
    };
  }

  await deps.revisionLinkRepo.ensureOutlineBaselineRevision(dailyDoc);
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  await deps.outlineRepo.createOutlineNode(
    workspaceId,
    {
      documentId: dailyDoc.id,
      parentNodeId: op.input.parentNodeId ?? null,
      contentMarkdown: op.input.contentMarkdown,
      noteMarkdown: op.input.noteMarkdown,
      collapsed: op.input.collapsed,
      checked: op.input.checked,
      dueDate: op.input.dueDate,
      scheduledDate: op.input.scheduledDate,
      priority: op.input.priority,
      recurrenceRule: op.input.recurrenceRule,
    },
    {
      id: op.nodeId,
      actorType,
      actorId,
      recordRevision: true,
    },
  );

  const refreshed = await deps.documentRepo.getDocumentById(workspaceId, dailyDoc.id);
  if (refreshed) {
    await recordOutlineDocumentSyncChange(deps, refreshed);
  }
  return {
    status: "applied",
    canonicalEntityId: dailyDoc.id,
    canonicalDocumentId: dailyDoc.id,
    newVersion: refreshed?.version ?? dailyDoc.version,
    entity: refreshed ?? dailyDoc,
    mutated: true,
  };
}

export async function handleOutlineSyncOp(
  deps: SyncOutlineHandlerDeps,
  principal: Principal,
  op: SyncOutlineOp,
): Promise<SyncOpHandledResult> {
  switch (op.kind) {
    case "outline.batch":
      return handleOutlineBatch(deps, principal, op);
    case "daily.append":
      return handleDailyAppend(deps, principal, op);
  }
}
