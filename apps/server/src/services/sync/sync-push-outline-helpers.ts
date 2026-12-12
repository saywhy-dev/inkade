import {
  asOutlineNodeId,
  evaluateScopeAccess,
  InkadeError,
  isValidOrderKey,
  type DocumentId,
  type DocumentRecord,
  type EntityRef,
  type OutlineNode,
  type OutlineNodeId,
  type Space,
} from "@inkade/core";
import type { OutlineRepo } from "@inkade/db";
import type { Principal } from "../../types.ts";
import {
  assertReadableEmbeddedEntity,
  type OutlineServiceRepos,
} from "../outline/types.ts";
import type { SyncPushServiceDeps } from "./sync-push-entity-types.ts";
import { resolveSyncActorMeta } from "./sync-push-document-helpers.ts";

export async function loadDocumentNodeMap(
  outlineRepo: OutlineRepo,
  documentId: DocumentId,
): Promise<Map<string, OutlineNode>> {
  const nodes = await outlineRepo.listOutlineNodes(documentId, { includeDeleted: true });
  return new Map(nodes.map((node) => [node.id, node]));
}

export async function recordOutlineDocumentSyncChange(
  deps: SyncPushServiceDeps,
  doc: DocumentRecord,
): Promise<void> {
  if (doc.trashedAt !== null) return;
  await deps.syncRepo.recordChanges(doc.workspaceId, [
    {
      entityType: "document",
      entityId: doc.id,
      op: "put",
      scopeRootType: "document",
      scopeRootId: doc.id,
      spaceId: doc.spaceId,
      entitySubtype: doc.kind,
      visibility: doc.visibility ?? null,
      occurredAt: doc.updatedAt,
    },
  ]);
}

export function assertOutlineEmbeddedEntityReadable(
  deps: SyncPushServiceDeps,
  principal: Principal,
  embeddedEntity: EntityRef | null | undefined,
): Promise<void> {
  if (!embeddedEntity) return Promise.resolve();
  const repos: OutlineServiceRepos = {
    tx: deps.tx,
    documentRepo: deps.documentRepo,
    outlineRepo: deps.outlineRepo,
    revisionRepo: deps.revisionRepo,
    entityLinkRepo: deps.entityLinkRepo,
    taskRepo: deps.taskRepo,
    projectRepo: deps.projectRepo,
    entityTagRepo: deps.entityTagRepo,
    workspaceRepo: deps.workspaceRepo,
    spaceRepo: deps.spaceRepo,
    searchFtsRepo: {
      searchFts: () => Promise.resolve([]),
      searchFtsPaginated: () => Promise.resolve({ hits: [], nextCursor: null }),
      upsertSearchIndexAndFts: () => Promise.resolve(),
      deleteEntitySearchIndex: () => Promise.resolve(),
      deleteSearchIndexByScopeRoot: () => Promise.resolve(),
      deleteFtsByEntityKeyPrefix: () => Promise.resolve(),
    },
  };
  return assertReadableEmbeddedEntity(repos, principal, embeddedEntity);
}

export function findNearestAliveAncestorId(
  nodeMap: ReadonlyMap<string, OutlineNode>,
  startParentId: OutlineNodeId | string | null | undefined,
  selfId: string,
): OutlineNodeId | null {
  let cursor: string | null = startParentId ?? null;
  const visited = new Set<string>([selfId]);
  while (cursor !== null) {
    if (visited.has(cursor)) return null;
    visited.add(cursor);
    const parent = nodeMap.get(cursor);
    if (!parent) return null;
    if (parent.deletedAt === null) return parent.id;
    cursor = parent.parentNodeId;
  }
  return null;
}

export function wouldCreateParentCycle(
  nodeMap: ReadonlyMap<string, OutlineNode>,
  nodeId: OutlineNodeId | string,
  candidateParentId: OutlineNodeId | string | null,
): boolean {
  let cursor: string | null = candidateParentId;
  const visited = new Set<string>([nodeId]);
  while (cursor !== null) {
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    const current = nodeMap.get(cursor);
    if (!current || current.deletedAt !== null) return false;
    cursor = current.parentNodeId;
  }
  return false;
}

export function validateSiblingPositionRefs(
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
      warnings.push(`Dropped stale or mismatched beforeNodeId ${rawBeforeId} for ${excludeNodeId}`);
    }
  }

  if (afterNodeId !== undefined && beforeNodeId !== undefined) {
    const afterKey = nodeMap.get(afterNodeId)?.orderKey ?? "";
    const beforeKey = nodeMap.get(beforeNodeId)?.orderKey ?? "";
    if (afterKey >= beforeKey) {
      warnings.push(`Dropped inverted beforeNodeId ${beforeNodeId} relative to ${afterNodeId}`);
      beforeNodeId = undefined;
    }
  }

  if (orderKey !== undefined && !isValidOrderKey(orderKey)) {
    warnings.push(`Dropped invalid orderKey ${orderKey} for ${excludeNodeId}`);
    orderKey = undefined;
  }

  return { afterNodeId, beforeNodeId, orderKey };
}

export async function resolveAuthorizedMirrorTarget(
  deps: SyncPushServiceDeps,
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
  if (!targetDoc || targetDoc.trashedAt !== null) {
    warnings.push(`Skipped mirror target in deleted document ${match.documentId} on ${contextId}`);
    return undefined;
  }
  const access = evaluateScopeAccess(
    principal.scope,
    "read",
    { entityType: "document", spaceId: targetDoc.spaceId, tags: targetDoc.tags, trustTier: targetDoc.trustTier },
    spaces,
  );
  if (!access.allowed) {
    throw new InkadeError("FORBIDDEN", `Insufficient scope to read mirror target node ${targetNodeId}`);
  }
  return brandedTargetId;
}

export async function syncPermittedMirrorSiblings(
  deps: SyncPushServiceDeps,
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
      ? await deps.outlineRepo.findOutlineNodeByIdInWorkspace(principal.workspaceId, rootSourceId)
      : null;

  const targets = [
    ...(rootMatch ? [rootMatch] : []),
    ...clusterMatches.filter((m) => m.node.id !== sourceNode.id),
  ];

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const now = new Date().toISOString();

  for (const target of targets) {
    if (target.node.id === sourceNode.id || target.node.deletedAt !== null) continue;
    const targetDoc = await deps.documentRepo.getDocumentById(
      principal.workspaceId,
      target.documentId,
    );
    if (!targetDoc || targetDoc.trashedAt !== null) continue;
    const access = evaluateScopeAccess(
      principal.scope,
      "write",
      { entityType: "document", spaceId: targetDoc.spaceId, tags: targetDoc.tags, trustTier: targetDoc.trustTier },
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
        ...(sourceNode.embeddedEntity !== undefined
          ? { embeddedEntity: sourceNode.embeddedEntity }
          : {}),
      },
      { recordRevision: false, actorType, actorId, timestamp: now },
    );
  }
}
