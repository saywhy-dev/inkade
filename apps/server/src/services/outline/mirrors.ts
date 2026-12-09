import {
  InkadeError,
  asOutlineNodeId,
  type DocumentId,
  type OutlineNode,
  type WorkspaceId,
} from "@inkade/core";
import type { WorkspaceOutlineNodeMatch } from "@inkade/db";
import { publishDocumentEntityChanged, type EntityChange } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import { syncMirrorClusterForNode } from "../outline-tx-workflows.ts";
import type { OutlineServiceDeps, PendingOutlineEvent } from "./types.ts";

export async function resolveCanonicalMirrorSource(
  repos: OutlineServiceDeps["repos"],
  workspaceId: WorkspaceId,
  candidateNodeId: string,
  disallowNodeIds?: ReadonlySet<string>,
): Promise<WorkspaceOutlineNodeMatch> {
  const visited = new Set<string>();
  let current = await repos.outlineRepo.findOutlineNodeByIdInWorkspace(
    workspaceId,
    asOutlineNodeId(candidateNodeId),
  );
  if (!current || current.node.deletedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Outline node "${candidateNodeId}" not found`);
  }
  while (true) {
    if (disallowNodeIds?.has(current.node.id) || visited.has(current.node.id)) {
      throw new InkadeError(
        "INVALID_PARENT_CYCLE",
        `Cyclic outline mirror reference detected around "${candidateNodeId}"`,
      );
    }
    visited.add(current.node.id);
    if (!current.node.mirrorOfNodeId) {
      return current;
    }
    const next = await repos.outlineRepo.findOutlineNodeByIdInWorkspace(
      workspaceId,
      current.node.mirrorOfNodeId,
    );
    if (!next || next.node.deletedAt !== null) {
      return current;
    }
    current = next;
  }
}

export async function syncMirrorClusterOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  changedNode: OutlineNode,
  sourceDocumentId?: DocumentId,
  pendingEvents?: PendingOutlineEvent[],
): Promise<boolean> {
  let syncedSourceDocument = false;
  await syncMirrorClusterForNode(deps.repos, principal.workspaceId, changedNode, {
    actorType: principal.actorType,
    actorId: principal.actorId,
    spaceRepo: deps.repos.spaceRepo,
    scope: principal.scope,
    enforceWriteScope: principal.scope.permission !== "admin" || principal.scope.spaceIds !== "*",
    onSynced: (siblingDoc, synced) => {
      if (sourceDocumentId && siblingDoc.id === sourceDocumentId) {
        syncedSourceDocument = true;
      }
      const payload: EntityChange = {
        entity: "outline",
        action: "updated",
        entityId: synced.id,
        relatedDocumentId: siblingDoc.id,
      };
      if (pendingEvents) {
        pendingEvents.push({ doc: siblingDoc, payload });
      } else {
        publishDocumentEntityChanged(deps.sseHub, principal, siblingDoc, payload);
        deps.onDocumentChanged?.(principal.workspaceId, siblingDoc.id);
      }
    },
  });
  return syncedSourceDocument;
}
