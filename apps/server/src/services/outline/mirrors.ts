import {
  InkadeError,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { WorkspaceOutlineNodeMatch } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { syncMirrorClusterForNode } from "../outline-tx-workflows.ts";
import {
  publishOutlineEventAfterCommit,
  type OutlineServiceDeps,
  type OutlineServiceKernel,
  type PendingOutlineEvent,
} from "./types.ts";

export async function resolveCanonicalMirrorSource(
  kernel: Pick<OutlineServiceKernel, "proseTree">,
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
  const initial = await kernel.proseTree.findOutlineNodeByIdInWorkspace(
    workspaceId,
    startNodeId,
  );
  if (!initial || initial.node.deletedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Outline node "${startNodeId}" not found`);
  }
  const initialDoc = await kernel.proseTree.getDocumentById(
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
    const parent = await kernel.proseTree.findOutlineNodeByIdInWorkspace(
      workspaceId,
      current.node.mirrorOfNodeId,
    );
    if (!parent || parent.node.deletedAt !== null) {
      break;
    }
    const parentDoc = await kernel.proseTree.getDocumentById(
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
  ctx?: ExecutionContext,
): Promise<DocumentId | null> {
  let syncedSourceDocument: DocumentId | null = null;
  await syncMirrorClusterForNode(deps.kernel, principal.workspaceId, changedNode, {
    actorType: principal.actorType,
    actorId: principal.actorId,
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
          entity: CORE_ENTITY_TYPES.byKey.OutlineNode,
          action: "updated",
          entityId: syncedNode.id,
        });
      } else {
        publishOutlineEventAfterCommit(
          deps,
          principal,
          { doc: siblingDoc, entity: CORE_ENTITY_TYPES.byKey.OutlineNode, action: "updated", entityId: syncedNode.id },
          ctx,
        );
      }
    },
  });
  return syncedSourceDocument;
}
