import {
  evaluateScopeAccess,
  InkadeError,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  type Space,
  type WorkspaceId,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { resolveRecurrenceNextDate, resolveRecurrenceTransition } from "../task/recurrence.ts";
import { getOrCreateDailyOutlineOp } from "./daily.ts";
import type { OutlineServiceDeps, PendingOutlineEvent } from "./types.ts";

async function resolveActiveSpawnedNode(
  repos: OutlineServiceDeps["repos"],
  workspaceId: WorkspaceId,
  spawnedNextNodeId: OutlineNodeId,
): Promise<{ readonly doc: DocumentRecord; readonly node: OutlineNode } | null> {
  const spawnedDocId = await repos.outlineRepo.findDocumentIdByNodeId(
    workspaceId,
    spawnedNextNodeId,
  );
  if (!spawnedDocId) return null;
  const [spawnedDoc, spawnedNode] = await Promise.all([
    repos.documentRepo.getDocumentById(workspaceId, spawnedDocId),
    repos.outlineRepo.getOutlineNodeById(spawnedDocId, spawnedNextNodeId),
  ]);
  if (
    !spawnedDoc ||
    spawnedDoc.trashedAt !== null ||
    !spawnedNode ||
    spawnedNode.deletedAt !== null
  ) {
    return null;
  }
  return { doc: spawnedDoc, node: spawnedNode };
}

async function spawnNextRecurrenceNodeOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  doc: DocumentRecord,
  updated: OutlineNode,
  allSpaces: readonly Space[],
  pendingEvents: PendingOutlineEvent[],
): Promise<{ readonly updatedNode: OutlineNode; readonly spawnedNextNode: OutlineNode | null }> {
  const currentSource = await deps.repos.outlineRepo.getOutlineNodeById(doc.id, updated.id);
  if (!currentSource || currentSource.deletedAt !== null || currentSource.checked !== true) {
    return { updatedNode: updated, spawnedNextNode: null };
  }

  if (currentSource.spawnedNextNodeId) {
    const existingSpawned = await resolveActiveSpawnedNode(
      deps.repos,
      principal.workspaceId,
      currentSource.spawnedNextNodeId,
    );
    if (existingSpawned) {
      return { updatedNode: currentSource, spawnedNextNode: null };
    }
  }

  const recurrenceRule = currentSource.recurrenceRule;
  if (!recurrenceRule) {
    return { updatedNode: currentSource, spawnedNextNode: null };
  }

  const nextDate = resolveRecurrenceNextDate(
    currentSource.scheduledDate,
    doc.dailyDate,
    recurrenceRule,
  );
  let targetDoc = doc;
  if (doc.dailyDate !== null) {
    try {
      const nextDaily = await getOrCreateDailyOutlineOp(deps, principal, nextDate, pendingEvents);
      const canWriteTarget = evaluateScopeAccess(
        principal.scope,
        "append",
        {
          spaceId: nextDaily.document.spaceId,
          kind: nextDaily.document.kind,
          tags: nextDaily.document.tags,
        },
        allSpaces,
      );
      if (canWriteTarget.allowed) {
        targetDoc = nextDaily.document;
      }
    } catch (err) {
      if (err instanceof InkadeError && (err.code === "FORBIDDEN" || err.code === "NOT_FOUND")) {
        targetDoc = doc;
      } else {
        throw err;
      }
    }
  }

  const spawnedNextNode = await deps.repos.outlineRepo.createOutlineNode(principal.workspaceId, {
    documentId: targetDoc.id,
    parentNodeId: targetDoc.id === doc.id ? currentSource.parentNodeId : null,
    afterNodeId: targetDoc.id === doc.id ? currentSource.id : undefined,
    contentMarkdown: currentSource.contentMarkdown,
    noteMarkdown: currentSource.noteMarkdown,
    checked: false,
    collapsed: false,
    authorType: principal.kind === "token" ? "agent" : "human",
    authorId: principal.actorId,
    priority: currentSource.priority ?? null,
    scheduledDate: nextDate,
    scheduledSlot: currentSource.scheduledSlot ?? null,
    scheduledStartMin: currentSource.scheduledStartMin ?? null,
    dueDate: null,
    durationMin: currentSource.durationMin ?? null,
    recurrenceRule: currentSource.recurrenceRule,
  });

  const linkedNode = await deps.repos.outlineRepo.updateOutlineNode(
    principal.workspaceId,
    doc.id,
    currentSource.id,
    { spawnedNextNodeId: spawnedNextNode.id },
    { actorType: principal.actorType, actorId: principal.actorId },
  );

  pendingEvents.push({
    doc: targetDoc,
    payload: {
      entity: "outline",
      action: "created",
      entityId: spawnedNextNode.id,
      relatedDocumentId: targetDoc.id,
    },
  });

  return { updatedNode: linkedNode, spawnedNextNode };
}

async function undoSpawnedRecurrenceNodeOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  doc: DocumentRecord,
  previous: OutlineNode,
  updated: OutlineNode,
  allSpaces: readonly Space[],
  pendingEvents: PendingOutlineEvent[],
): Promise<{ readonly updatedNode: OutlineNode; readonly deletedSpawnedNodeId: OutlineNodeId | null }> {
  const spawnedId = previous.spawnedNextNodeId;
  if (!spawnedId) {
    return { updatedNode: updated, deletedSpawnedNodeId: null };
  }

  const existing = await resolveActiveSpawnedNode(deps.repos, principal.workspaceId, spawnedId);
  if (!existing) {
    const clearedNode = await deps.repos.outlineRepo.updateOutlineNode(
      principal.workspaceId,
      doc.id,
      updated.id,
      { spawnedNextNodeId: null },
      { actorType: principal.actorType, actorId: principal.actorId },
    );
    return { updatedNode: clearedNode, deletedSpawnedNodeId: null };
  }

  const canSoftDelete =
    existing.node.checked === false &&
    existing.node.updatedAt === existing.node.createdAt &&
    evaluateScopeAccess(
      principal.scope,
      "soft_delete",
      {
        spaceId: existing.doc.spaceId,
        kind: existing.doc.kind,
        tags: existing.doc.tags,
      },
      allSpaces,
    ).allowed;

  if (!canSoftDelete) {
    return { updatedNode: updated, deletedSpawnedNodeId: null };
  }

  let deletedSpawnedNodeId: OutlineNodeId | null = null;
  try {
    await deps.repos.outlineRepo.softDeleteOutlineNode(
      principal.workspaceId,
      existing.doc.id,
      existing.node.id,
      { actorType: principal.actorType, actorId: principal.actorId },
    );
    deletedSpawnedNodeId = existing.node.id;
    pendingEvents.push({
      doc: existing.doc,
      payload: {
        entity: "outline",
        action: "deleted",
        entityId: existing.node.id,
        relatedDocumentId: existing.doc.id,
      },
    });
  } catch (err) {
    if (!(err instanceof InkadeError && err.code === "NOT_FOUND")) {
      throw err;
    }
  }

  const clearedNode = await deps.repos.outlineRepo.updateOutlineNode(
    principal.workspaceId,
    doc.id,
    updated.id,
    { spawnedNextNodeId: null },
    { actorType: principal.actorType, actorId: principal.actorId },
  );

  return { updatedNode: clearedNode, deletedSpawnedNodeId };
}

export async function reconcileRecurrenceOnUpdateOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  doc: DocumentRecord,
  previous: OutlineNode | null | undefined,
  updatedNode: OutlineNode,
  allSpaces: readonly Space[],
  pendingEvents: PendingOutlineEvent[],
): Promise<{
  readonly node: OutlineNode;
  readonly spawnedNextNode: OutlineNode | null;
  readonly deletedSpawnedNodeId: OutlineNodeId | null;
}> {
  if (!previous) {
    return { node: updatedNode, spawnedNextNode: null, deletedSpawnedNodeId: null };
  }
  const transition = resolveRecurrenceTransition({
    wasCompleted: previous.checked === true,
    isNowCompleted: updatedNode.checked === true,
    recurrenceRule: updatedNode.recurrenceRule,
    hasTrackedSpawnedId: Boolean(previous.spawnedNextNodeId),
  });
  if (transition === "spawn_next") {
    const spawned = await spawnNextRecurrenceNodeOp(
      deps,
      principal,
      doc,
      updatedNode,
      allSpaces,
      pendingEvents,
    );
    return {
      node: spawned.updatedNode,
      spawnedNextNode: spawned.spawnedNextNode,
      deletedSpawnedNodeId: null,
    };
  }
  if (transition === "undo_spawned" && previous.spawnedNextNodeId) {
    const undone = await undoSpawnedRecurrenceNodeOp(
      deps,
      principal,
      doc,
      previous,
      updatedNode,
      allSpaces,
      pendingEvents,
    );
    return {
      node: undone.updatedNode,
      spawnedNextNode: null,
      deletedSpawnedNodeId: undone.deletedSpawnedNodeId,
    };
  }
  return { node: updatedNode, spawnedNextNode: null, deletedSpawnedNodeId: null };
}
