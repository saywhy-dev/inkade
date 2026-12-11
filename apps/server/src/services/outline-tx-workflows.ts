import {
  InkadeError,
  type ActorType,
  type DocumentRecord,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
  type TokenScope,
  type WorkspaceId,
} from "@inkade/core";
import type { SpaceRepo, WorkspaceOutlineNodeMatch } from "@inkade/db";
import { getAllWorkspaceSpaces, hasScopeAccess } from "./scope-guard.ts";
import {
  orderOutlineNodesTree,
  rolloverUncheckedNodesInTx,
  restoreOutlineRevisionInTx,
  syncOutlineSideEffects,
  type OutlineTxActorOptions,
  type OutlineTxRepos,
} from "./outline/tx-helpers.ts";

export type { OutlineTxActorOptions, OutlineTxRepos };
export { rolloverUncheckedNodesInTx, restoreOutlineRevisionInTx, syncOutlineSideEffects };

export interface SyncMirrorClusterOptions {
  readonly actorType: ActorType;
  readonly actorId: string | null;
  readonly spaceRepo?: SpaceRepo | undefined;
  readonly scope?: TokenScope | undefined;
  readonly enforceWriteScope?: boolean | undefined;
  readonly onSynced?: ((siblingDoc: DocumentRecord, syncedNode: OutlineNode) => void) | undefined;
}

export interface BatchUpdatedNodeTransition {
  readonly previous: OutlineNode | undefined;
  readonly updated: OutlineNode;
}

export interface BatchOutlineNodesWithTransitionsResult {
  readonly result: {
    readonly documentId: DocumentRecord["id"];
    readonly tempIdMap: Readonly<Record<string, OutlineNodeId>>;
    readonly created: readonly OutlineNode[];
    readonly updated: readonly OutlineNode[];
    readonly moved: readonly OutlineNode[];
    readonly deletedIds: readonly OutlineNodeId[];
    readonly nodes: readonly OutlineNode[];
  };
  readonly updatedTransitions: readonly BatchUpdatedNodeTransition[];
}

async function resolveCanonicalMirrorInBatchTx(
  repos: Pick<OutlineTxRepos, "outlineRepo">,
  workspaceId: WorkspaceId,
  nodeId: OutlineNodeId,
  targetMirrorId: OutlineNodeId,
  nodeMap: ReadonlyMap<string, OutlineNode>,
): Promise<OutlineNodeId> {
  if (targetMirrorId === nodeId) {
    throw new InkadeError("INVALID_PARENT_CYCLE", "An outline node cannot mirror itself");
  }
  const visited = new Set<string>([nodeId]);
  let cursor: OutlineNodeId | null = targetMirrorId;
  let canonicalId = targetMirrorId;
  while (cursor) {
    if (visited.has(cursor)) {
      throw new InkadeError("INVALID_PARENT_CYCLE", `Mirroring outline node "${targetMirrorId}" creates a cycle`);
    }
    visited.add(cursor);
    const local = nodeMap.get(cursor);
    const current: OutlineNode | undefined =
      local && local.deletedAt === null
        ? local
        : (await repos.outlineRepo.findOutlineNodeByIdInWorkspace(workspaceId, cursor))?.node;
    if (!current || current.deletedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Outline node "${cursor}" not found`);
    }
    canonicalId = current.id;
    cursor = current.mirrorOfNodeId ?? null;
  }
  return canonicalId;
}

export async function syncMirrorClusterForNode(
  repos: Pick<OutlineTxRepos, "outlineRepo" | "documentRepo">,
  workspaceId: WorkspaceId,
  changedNode: OutlineNode,
  options: SyncMirrorClusterOptions,
): Promise<void> {
  let canonicalId = changedNode.id;
  let canonicalMatch: WorkspaceOutlineNodeMatch | null = null;
  if (changedNode.mirrorOfNodeId) {
    const visited = new Set<string>([changedNode.id]);
    let nextId: string | null = changedNode.mirrorOfNodeId ?? null;
    while (nextId) {
      if (visited.has(nextId)) break;
      visited.add(nextId);
      const match = await repos.outlineRepo.findOutlineNodeByIdInWorkspace(
        workspaceId,
        nextId as OutlineNodeId,
      );
      if (!match || match.node.deletedAt !== null) break;
      canonicalId = match.node.id;
      canonicalMatch = match;
      nextId = match.node.mirrorOfNodeId ?? null;
    }
  } else {
    canonicalMatch = await repos.outlineRepo.findOutlineNodeByIdInWorkspace(
      workspaceId,
      canonicalId,
    );
  }

  const mirrorSiblings = await repos.outlineRepo.listMirrorNodesOf(
    workspaceId,
    canonicalId,
  );
  const clusterMatches: WorkspaceOutlineNodeMatch[] = [
    ...(canonicalMatch ? [canonicalMatch] : []),
    ...mirrorSiblings,
  ];
  const seenSiblingIds = new Set<string>();
  const allSpaces =
    options.enforceWriteScope && options.spaceRepo
      ? await getAllWorkspaceSpaces(options.spaceRepo, workspaceId)
      : null;

  for (const match of clusterMatches) {
    const sibling = match.node;
    if (sibling.id === changedNode.id || seenSiblingIds.has(sibling.id)) continue;
    seenSiblingIds.add(sibling.id);
    if (sibling.deletedAt !== null) continue;
    if (
      sibling.contentMarkdown === changedNode.contentMarkdown &&
      sibling.noteMarkdown === changedNode.noteMarkdown &&
      sibling.checked === changedNode.checked &&
      sibling.embeddedEntity?.entityType === changedNode.embeddedEntity?.entityType &&
      sibling.embeddedEntity?.entityId === changedNode.embeddedEntity?.entityId
    ) {
      continue;
    }

    const siblingDoc = await repos.documentRepo.getDocumentById(
      workspaceId,
      match.documentId,
    );
    if (!siblingDoc || siblingDoc.trashedAt !== null) continue;

    if (options.enforceWriteScope && allSpaces && options.scope) {
      const allowed = hasScopeAccess(
        options.scope,
        "write",
        {
          entityType: "document",
          spaceId: siblingDoc.spaceId,
          tags: siblingDoc.tags,
        },
        allSpaces,
      );
      if (!allowed) continue;
    }

    const synced = await repos.outlineRepo.updateOutlineNode(
      workspaceId,
      siblingDoc.id,
      sibling.id,
      {
        contentMarkdown: changedNode.contentMarkdown,
        noteMarkdown: changedNode.noteMarkdown,
        checked: changedNode.checked,
        ...(changedNode.embeddedEntity !== undefined
          ? { embeddedEntity: changedNode.embeddedEntity }
          : {}),
      },
      {
        recordRevision: false,
        actorType: options.actorType,
        actorId: options.actorId,
      },
    );
    options.onSynced?.(siblingDoc, synced);
  }
}

export async function batchMutateOutlineInTx(
  repos: OutlineTxRepos,
  workspaceId: WorkspaceId,
  doc: DocumentRecord,
  operations: readonly OutlineBatchOperation[],
  options: OutlineTxActorOptions = {},
): Promise<BatchOutlineNodesWithTransitionsResult["result"]> {
  const { result } = await batchMutateOutlineWithTransitionsInTx(
    repos,
    workspaceId,
    doc,
    operations,
    options,
  );
  return result;
}

export async function batchMutateOutlineWithTransitionsInTx(
  repos: OutlineTxRepos,
  workspaceId: WorkspaceId,
  doc: DocumentRecord,
  operations: readonly OutlineBatchOperation[],
  options: OutlineTxActorOptions = {},
): Promise<BatchOutlineNodesWithTransitionsResult> {
  return repos.tx.runInTx(async () => {
    const now = new Date().toISOString();
    const actorType: ActorType = options.actorType ?? "human";
    const actorId = options.actorId ?? null;
    const existingNodes = await repos.outlineRepo.listOutlineNodes(doc.id);
    const nodeMap = new Map<string, OutlineNode>(existingNodes.map((n) => [n.id, n]));
    const preUpdateById = new Map<OutlineNodeId, OutlineNode>();

    const currentDoc =
      (await repos.documentRepo.getDocumentById(workspaceId, doc.id)) ?? doc;
    if (operations.length > 0) {
      await repos.revisionRepo.ensureOutlineBaselineRevision(currentDoc, now);
    }

    const tempIdMap: Record<string, OutlineNodeId> = {};
    const created: OutlineNode[] = [];
    const updated: OutlineNode[] = [];
    const moved: OutlineNode[] = [];
    const deletedIds: OutlineNodeId[] = [];
    const updatedTransitions: BatchUpdatedNodeTransition[] = [];

    const resolveNodeRef = (
      ref: string | null | undefined,
    ): OutlineNodeId | null | undefined => {
      if (ref === undefined || ref === null) return ref;
      return tempIdMap[ref] ?? (ref as OutlineNodeId);
    };

    for (const op of operations) {
      if (op.op === "create") {
        const node = await repos.outlineRepo.createOutlineNode(
          workspaceId,
          {
            documentId: currentDoc.id,
            parentNodeId: resolveNodeRef(op.parentNodeId) ?? null,
            afterNodeId: resolveNodeRef(op.afterNodeId),
            beforeNodeId: resolveNodeRef(op.beforeNodeId),
            contentMarkdown: op.contentMarkdown,
            noteMarkdown: op.noteMarkdown,
            checked: op.checked,
            collapsed: op.collapsed,
            authorType: op.authorType ?? (actorType === "agent" ? "agent" : "human"),
            authorId: op.authorId ?? actorId,
            sourceBindingId: op.sourceBindingId,
            mirrorOfNodeId: resolveNodeRef(op.mirrorOfNodeId),
            embeddedEntity: op.embeddedEntity ?? null,
          },
          {
            recordRevision: false,
            actorType,
            actorId,
            batchId: options.batchId,
            executionMode: options.executionMode,
            timestamp: now,
          },
        );
        if (op.tempId) {
          tempIdMap[op.tempId] = node.id;
        }
        nodeMap.set(node.id, node);
        created.push(node);
      } else if (op.op === "update") {
        const previous = nodeMap.get(op.nodeId);
        if (!preUpdateById.has(op.nodeId) && previous) {
          preUpdateById.set(op.nodeId, previous);
        }
        const resolvedMirror = resolveNodeRef(op.mirrorOfNodeId);
        const canonicalMirrorId =
          resolvedMirror !== undefined && resolvedMirror !== null
            ? await resolveCanonicalMirrorInBatchTx(
                repos,
                workspaceId,
                op.nodeId,
                resolvedMirror,
                nodeMap,
              )
            : resolvedMirror;
        const node = await repos.outlineRepo.updateOutlineNode(
          workspaceId,
          currentDoc.id,
          op.nodeId,
          {
            ...(op.contentMarkdown !== undefined
              ? { contentMarkdown: op.contentMarkdown }
              : {}),
            ...(op.noteMarkdown !== undefined ? { noteMarkdown: op.noteMarkdown } : {}),
            ...(op.checked !== undefined ? { checked: op.checked } : {}),
            ...(op.collapsed !== undefined ? { collapsed: op.collapsed } : {}),
            ...(op.sourceBindingId !== undefined
              ? { sourceBindingId: op.sourceBindingId }
              : {}),
            ...(canonicalMirrorId !== undefined ? { mirrorOfNodeId: canonicalMirrorId } : {}),
            ...(op.rolledOverToDocId !== undefined
              ? { rolledOverToDocId: op.rolledOverToDocId }
              : {}),
            ...(op.embeddedEntity !== undefined
              ? { embeddedEntity: op.embeddedEntity }
              : {}),
          },
          {
            recordRevision: false,
            actorType,
            actorId,
            batchId: options.batchId,
            executionMode: options.executionMode,
            timestamp: now,
          },
        );
        nodeMap.set(node.id, node);
        updated.push(node);
        updatedTransitions.push({ previous, updated: node });
      } else if (op.op === "move") {
        const node = await repos.outlineRepo.moveOutlineNode(
          workspaceId,
          currentDoc.id,
          op.nodeId,
          {
            parentNodeId: resolveNodeRef(op.parentNodeId) ?? null,
            afterNodeId: resolveNodeRef(op.afterNodeId),
            beforeNodeId: resolveNodeRef(op.beforeNodeId),
          },
          {
            recordRevision: false,
            actorType,
            actorId,
            batchId: options.batchId,
            executionMode: options.executionMode,
            timestamp: now,
          },
        );
        nodeMap.set(node.id, node);
        moved.push(node);
      } else {
        const deleted = await repos.outlineRepo.softDeleteOutlineNode(
          workspaceId,
          currentDoc.id,
          op.nodeId,
          {
            recordRevision: false,
            actorType,
            actorId,
            batchId: options.batchId,
            executionMode: options.executionMode,
            timestamp: now,
          },
        );
        for (const item of deleted) {
          nodeMap.delete(item.id);
          deletedIds.push(item.id);
        }
      }
    }

    const nodes = orderOutlineNodesTree(
      await repos.outlineRepo.listOutlineNodes(currentDoc.id),
    );
    await syncOutlineSideEffects(repos, currentDoc, nodes, now);

    if (operations.length > 0) {
      await repos.revisionRepo.recordOutlinePostMutationRevision({
        documentId: currentDoc.id,
        currentVersion: currentDoc.version,
        actorType,
        actorId,
        changeSummary: `Batch mutate ${operations.length} outline operation(s)`,
        batchId: options.batchId,
        executionMode: options.executionMode,
        ts: now,
      });
    }

    if (preUpdateById.size === 0 && created.length === 0 && moved.length === 0 && deletedIds.length === 0) {
      throw new InkadeError("VALIDATION_ERROR", "No outline mutations were applied");
    }

    return {
      result: {
        documentId: currentDoc.id,
        tempIdMap,
        created,
        updated,
        moved,
        deletedIds,
        nodes,
      },
      updatedTransitions,
    };
  });
}
