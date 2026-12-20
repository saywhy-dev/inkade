import {
  asOutlineNodeId,
  COMMENT_ANCHOR_KINDS,
  COMMENT_STATUSES,
  CORE_ENTITY_TYPES,
  createNormalizedTextIndex,
  ENTITY_LINK_REANCHOR_STATUSES,
  evaluateScopeAccess,
  InkadeError,
  isValidOrderKey,
  markdownToPlainText,
  matchHighlightAnchorContextualWithIndex,
  type DocumentId,
  type DocumentRecord,
  type EntityCommentId,
  type EntityCommentRecord,
  type EntityLinkReanchorStatus,
  type EntityRef,
  type OutlineNode,
  type OutlineNodeId,
  type Space,
  type SyncMutationOp,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../../types.ts";
import {
  assertMirrorSiblingOutlineLimits,
  assertReadableEmbeddedEntity,
} from "../outline/types.ts";
import type { SyncPushServiceDeps } from "./sync-push-entity-types.ts";
import { resolveSyncActorMeta } from "./sync-push-document-helpers.ts";

export async function loadDocumentNodeMap(
  kernel: Pick<InkadeDbKernel, "proseTree">,
  documentId: DocumentId,
): Promise<Map<string, OutlineNode>> {
  const nodes = await kernel.proseTree.listOutlineNodes(documentId, { includeDeleted: true });
  return new Map(nodes.map((node) => [node.id, node]));
}

function buildOutlineNodeSearchableText(node: OutlineNode): string {
  const body =
    typeof node.contentText === "string" && node.contentText.length > 0
      ? node.contentText
      : markdownToPlainText(node.contentMarkdown);
  const note =
    typeof node.noteText === "string" && node.noteText.length > 0
      ? node.noteText
      : node.noteMarkdown
        ? markdownToPlainText(node.noteMarkdown)
        : "";
  return note ? `${body}\n${note}` : body;
}

function resolveOutlineCommentAnchorStatus(
  comment: EntityCommentRecord,
  nodeMap: ReadonlyMap<string, OutlineNode>,
  getNodeTextIndex: (node: OutlineNode) => ReturnType<typeof createNormalizedTextIndex>,
  getCombinedTextIndex: () => ReturnType<typeof createNormalizedTextIndex>,
): EntityLinkReanchorStatus | null {
  const anchor = comment.anchor;
  if (!anchor) return null;
  const scopedNodeId =
    comment.targetType === CORE_ENTITY_TYPES.byKey.OutlineNode
      ? comment.targetId
      : typeof anchor.nodeId === "string" && anchor.nodeId.length > 0
        ? anchor.nodeId
        : null;

  if (scopedNodeId !== null) {
    const node = nodeMap.get(scopedNodeId);
    if (!node || node.deletedAt !== null) {
      return "orphaned";
    }
    if (comment.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote && anchor.quote) {
      const matched = matchHighlightAnchorContextualWithIndex(getNodeTextIndex(node), {
        quote: anchor.quote,
        prefixContext: anchor.prefixContext ?? "",
        suffixContext: anchor.suffixContext ?? "",
      });
      return matched !== null ? "anchored" : "orphaned";
    }
    return "anchored";
  }

  if (comment.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote && anchor.quote) {
    const matched = matchHighlightAnchorContextualWithIndex(getCombinedTextIndex(), {
      quote: anchor.quote,
      prefixContext: anchor.prefixContext ?? "",
      suffixContext: anchor.suffixContext ?? "",
    });
    return matched !== null ? "anchored" : "orphaned";
  }
  return null;
}

/**
 * Re-validates open document- and node-level comment anchors after an `outline.batch` mutation,
 * marking comments referencing deleted nodes or unmatched quotes as `orphaned` (and restoring
 * `anchored` when text matches again or a node is resurrected).
 */
export async function reconcileOutlineCommentAnchors(
  kernel: Pick<InkadeDbKernel, "object">,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  operations: Extract<SyncMutationOp, { op: "outline.batch" }>["operations"],
  nodeMap: ReadonlyMap<string, OutlineNode>,
): Promise<EntityCommentId[]> {
  const touchedNodeIds = new Set<string>();
  for (const subOp of operations) {
    if (subOp.op === "update" || subOp.op === "delete" || subOp.op === "move") {
      touchedNodeIds.add(subOp.nodeId);
    }
  }
  for (const node of nodeMap.values()) {
    if (node.deletedAt !== null) {
      touchedNodeIds.add(node.id);
    }
  }

  const docComments = await kernel.object.listCommentsByTarget(workspaceId, {
    entityType: "document",
    entityId: documentId,
  });
  const candidatesById = new Map<EntityCommentId, EntityCommentRecord>();
  for (const c of docComments) {
    if (c.deletedAt === null && c.status === COMMENT_STATUSES.byKey.Open && c.anchor) {
      candidatesById.set(c.id, c);
    }
  }
  for (const nodeId of touchedNodeIds) {
    const nodeComments = await kernel.object.listCommentsByTarget(workspaceId, {
      entityType: "outline_node",
      entityId: nodeId,
    });
    for (const c of nodeComments) {
      if (c.deletedAt === null && c.status === COMMENT_STATUSES.byKey.Open && c.anchor) {
        candidatesById.set(c.id, c);
      }
    }
  }
  if (candidatesById.size === 0) {
    return [];
  }

  const nodeIndexCache = new Map<string, ReturnType<typeof createNormalizedTextIndex>>();
  const getNodeTextIndex = (node: OutlineNode): ReturnType<typeof createNormalizedTextIndex> => {
    const cached = nodeIndexCache.get(node.id);
    if (cached) return cached;
    const built = createNormalizedTextIndex(buildOutlineNodeSearchableText(node));
    nodeIndexCache.set(node.id, built);
    return built;
  };
  let combinedIndex: ReturnType<typeof createNormalizedTextIndex> | null = null;
  const getCombinedTextIndex = (): ReturnType<typeof createNormalizedTextIndex> => {
    if (combinedIndex) return combinedIndex;
    const aliveText = [...nodeMap.values()]
      .filter((node) => node.deletedAt === null)
      .sort((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id))
      .map(buildOutlineNodeSearchableText)
      .filter((text) => text.length > 0)
      .join("\n");
    combinedIndex = createNormalizedTextIndex(aliveText);
    return combinedIndex;
  };

  const orphanedCommentIds: EntityCommentId[] = [];
  for (const comment of candidatesById.values()) {
    const anchor = comment.anchor;
    if (!anchor) continue;
    const nextAnchorStatus = resolveOutlineCommentAnchorStatus(
      comment,
      nodeMap,
      getNodeTextIndex,
      getCombinedTextIndex,
    );
    if (nextAnchorStatus === null) continue;
    if (anchor.anchorStatus !== nextAnchorStatus) {
      await kernel.object.updateComment(workspaceId, comment.id, {
        anchor: { ...anchor, anchorStatus: nextAnchorStatus },
        expectedVersion: comment.version,
      });
    }
    if (nextAnchorStatus === ENTITY_LINK_REANCHOR_STATUSES.byKey.Orphaned) {
      orphanedCommentIds.push(comment.id);
    }
  }
  return orphanedCommentIds;
}

export async function recordOutlineDocumentSyncChange(
  deps: SyncPushServiceDeps,
  doc: DocumentRecord,
): Promise<void> {
  if (doc.trashedAt !== null) return;
  await deps.kernel.syncAudit.recordChanges(doc.workspaceId, [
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
  return assertReadableEmbeddedEntity(deps.kernel, principal, embeddedEntity);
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
  if (targetNodeId === contextId) {
    throw new InkadeError(
      "INVALID_PARENT_CYCLE",
      `Mirroring outline node "${targetNodeId}" creates a cycle`,
    );
  }
  const brandedTargetId = asOutlineNodeId(targetNodeId);
  const unavailableWarning = `Skipped unavailable mirror target ${targetNodeId} on ${contextId}`;
  const match = await deps.kernel.proseTree.findOutlineNodeByIdInWorkspace(
    principal.workspaceId,
    brandedTargetId,
  );
  if (!match || match.node.deletedAt !== null) {
    warnings.push(unavailableWarning);
    return undefined;
  }
  const targetDoc = await deps.kernel.proseTree.getDocumentById(
    principal.workspaceId,
    match.documentId,
  );
  if (!targetDoc || targetDoc.trashedAt !== null) {
    warnings.push(unavailableWarning);
    return undefined;
  }
  const access = evaluateScopeAccess(
    principal.scope,
    "read",
    { entityType: "document", spaceId: targetDoc.spaceId, tags: targetDoc.tags, trustTier: targetDoc.trustTier },
    spaces,
  );
  if (!access.allowed) {
    warnings.push(unavailableWarning);
    return undefined;
  }
  const visited = new Set<string>([contextId, brandedTargetId]);
  let current = match;
  while (current.node.mirrorOfNodeId) {
    const nextMirrorId = current.node.mirrorOfNodeId;
    if (visited.has(nextMirrorId)) {
      throw new InkadeError(
        "INVALID_PARENT_CYCLE",
        `Mirroring outline node "${targetNodeId}" creates a cycle`,
      );
    }
    visited.add(nextMirrorId);
    const nextMatch = await deps.kernel.proseTree.findOutlineNodeByIdInWorkspace(
      principal.workspaceId,
      nextMirrorId,
    );
    if (!nextMatch || nextMatch.node.deletedAt !== null) break;
    const nextDoc = await deps.kernel.proseTree.getDocumentById(
      principal.workspaceId,
      nextMatch.documentId,
    );
    if (!nextDoc || nextDoc.trashedAt !== null) break;
    const nextAccess = evaluateScopeAccess(
      principal.scope,
      "read",
      { entityType: "document", spaceId: nextDoc.spaceId, tags: nextDoc.tags, trustTier: nextDoc.trustTier },
      spaces,
    );
    if (!nextAccess.allowed) break;
    current = nextMatch;
  }
  return brandedTargetId;
}

export async function syncPermittedMirrorSiblings(
  deps: SyncPushServiceDeps,
  principal: Principal,
  spaces: readonly Space[],
  sourceNode: OutlineNode,
): Promise<void> {
  const rootSourceId = sourceNode.mirrorOfNodeId ?? sourceNode.id;
  const clusterMatches = await deps.kernel.proseTree.listMirrorNodesOf(
    principal.workspaceId,
    rootSourceId,
  );
  const rootMatch =
    rootSourceId !== sourceNode.id
      ? await deps.kernel.proseTree.findOutlineNodeByIdInWorkspace(principal.workspaceId, rootSourceId)
      : null;

  const targets = [
    ...(rootMatch ? [rootMatch] : []),
    ...clusterMatches.filter((m) => m.node.id !== sourceNode.id),
  ];

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const now = new Date().toISOString();

  for (const target of targets) {
    if (target.node.id === sourceNode.id || target.node.deletedAt !== null) continue;
    const targetDoc = await deps.kernel.proseTree.getDocumentById(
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
      continue;
    }
    await assertMirrorSiblingOutlineLimits(deps.kernel, targetDoc, target.node.id, sourceNode);
    await deps.kernel.proseTree.updateOutlineNode(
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
    if (targetDoc.id !== sourceNode.documentId) {
      const updatedTargetDoc =
        (await deps.kernel.proseTree.getDocumentById(principal.workspaceId, targetDoc.id)) ?? {
          ...targetDoc,
          updatedAt: now,
        };
      await recordOutlineDocumentSyncChange(deps, updatedTargetDoc);
    }
  }
}
