import {
  InkadeError,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  type WorkspaceId,
} from "@inkade/core";
import type { WorkspaceOutlineNodeMatch } from "@inkade/db";
import type { Principal } from "../../types.ts";
import { syncMirrorClusterForNode } from "../outline-tx-workflows.ts";
import {
  publishOutlineChanged,
  type OutlineServiceDeps,
  type PendingOutlineEvent,
} from "./types.ts";

export async function resolveCanonicalMirrorSource(
  repos: Pick<OutlineServiceDeps["repos"], "outlineRepo" | "documentRepo">,
  workspaceId: WorkspaceId,
  startNodeId: OutlineNodeId,
  visited = new Set<string>(),
): Promise<WorkspaceOutlineNodeMatch> {
  if (visited.has(startNodeId)) {
    throw new InkadeError(
      "INVALID_PARENT_CYCLE",
      `Mirroring outline node "${startNodeId}" creates a cycle`,
    );
  }
  const initial = await repos.outlineRepo.findOutlineNodeByIdInWorkspace(
    workspaceId,
    startNodeId,
  );
  if (!initial || initial.node.deletedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Outline node "${startNodeId}" not found`);
  }
  const initialDoc = await repos.documentRepo.getDocumentById(
    workspaceId,
    initial.documentId,
  );
  if (!initialDoc || initialDoc.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Outline node "${startNodeId}" not found`);
  }

  let current = initial;
  visited.add(current.node.id);
  while (current.node.mirrorOfNodeId) {
    if (visited.has(current.node.mirrorOfNodeId)) {
      throw new InkadeError(
        "INVALID_PARENT_CYCLE",
        `Mirroring outline node "${startNodeId}" creates a cycle`,
      );
    }
    visited.add(current.node.mirrorOfNodeId);
    const parent = await repos.outlineRepo.findOutlineNodeByIdInWorkspace(
      workspaceId,
      current.node.mirrorOfNodeId,
    );
    if (!parent || parent.node.deletedAt !== null) {
      break;
    }
    const parentDoc = await repos.documentRepo.getDocumentById(
      workspaceId,
      parent.documentId,
    );
    if (!parentDoc || parentDoc.trashedAt !== null) {
      break;
    }
    current = parent;
  }

  return current;
}

export async function syncMirrorClusterOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  changedNode: OutlineNode,
  pendingEvents?: PendingOutlineEvent[],
  onSiblingSynced?: (siblingDoc: DocumentRecord, syncedNode: OutlineNode) => void,
): Promise<DocumentId | null> {
  let syncedSourceDocument: DocumentId | null = null;
  await syncMirrorClusterForNode(deps.repos, principal.workspaceId, changedNode, {
    actorType: principal.actorType,
    actorId: principal.actorId,
    spaceRepo: deps.repos.spaceRepo,
    scope: principal.scope,
    enforceWriteScope: true,
    onSynced: (siblingDoc: DocumentRecord, syncedNode: OutlineNode) => {
      onSiblingSynced?.(siblingDoc, syncedNode);
      if (!changedNode.mirrorOfNodeId || syncedNode.id === changedNode.mirrorOfNodeId) {
        syncedSourceDocument = siblingDoc.id;
      }
      if (pendingEvents) {
        pendingEvents.push({
          doc: siblingDoc,
          entity: "outline_node",
          action: "updated",
          entityId: syncedNode.id,
        });
      } else {
        publishOutlineChanged(deps.sseHub, principal, siblingDoc, {
          entity: "outline_node",
          action: "updated",
          entityId: syncedNode.id,
        });
        deps.onDocumentChanged?.(principal.workspaceId, siblingDoc.id);
      }
    },
  });
  return syncedSourceDocument;
}
