import {
  asOutlineNodeId,
  extractInlineTags,
  InkadeError,
  markdownToPlainText,
  type ActorType,
  type ApiTokenId,
  type AuditBatchId,
  type BatchOutlineNodesResult,
  type DocumentRecord,
  type ExecutionMode,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
  type RevisionId,
  type UserId,
  type WorkspaceId,
} from "@inkade/core";
import type {
  DocumentRepo,
  OutlineRepo,
  OutlineRevisionRestoreResult,
  RevisionLinkRepo,
  SearchFtsRepo,
  TransactionRunner,
} from "@inkade/db";

export interface OutlineTxRepos {
  readonly tx: TransactionRunner;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionLinkRepo: RevisionLinkRepo;
  readonly searchFtsRepo: SearchFtsRepo;
}

export interface OutlineTxActorOptions {
  readonly actorType?: ActorType | undefined;
  readonly actorId?: UserId | ApiTokenId | string | null | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
}

async function syncNodeSideEffects(
  repos: Pick<OutlineTxRepos, "revisionLinkRepo" | "searchFtsRepo">,
  workspaceId: WorkspaceId,
  doc: Pick<DocumentRecord, "id" | "spaceId" | "kind" | "title">,
  node: OutlineNode,
  inlineTags: Set<string>,
): Promise<void> {
  const combinedMarkdown = [node.contentMarkdown, node.noteMarkdown].filter(Boolean).join("\n");
  for (const tag of extractInlineTags(combinedMarkdown)) {
    inlineTags.add(tag);
  }
  await repos.revisionLinkRepo.syncOutgoingLinks(
    workspaceId,
    doc.id,
    node.id,
    combinedMarkdown,
  );
  await repos.searchFtsRepo.upsertFtsEntry({
    entityKey: `nod:${node.id}`,
    workspaceId,
    entityType: "outline_node",
    documentId: doc.id,
    nodeId: node.id,
    spaceId: doc.spaceId,
    kind: doc.kind,
    title: doc.title,
    body: [node.contentText, node.noteText].filter(Boolean).join(" "),
  });
}

function orderSnapshotTopologically(snapshot: readonly OutlineNode[]): OutlineNode[] {
  const byId = new Set(snapshot.map((n) => n.id));
  const sorted = [...snapshot].sort(
    (a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id),
  );
  const childrenByParent = new Map<string | null, OutlineNode[]>();
  for (const node of sorted) {
    const parentKey = node.parentNodeId && byId.has(node.parentNodeId) ? node.parentNodeId : null;
    const list = childrenByParent.get(parentKey);
    if (list) list.push(node);
    else childrenByParent.set(parentKey, [node]);
  }

  const ordered: OutlineNode[] = [];
  const queue: Array<string | null> = [null];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const parentId = queue.shift()!;
    for (const node of childrenByParent.get(parentId) ?? []) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      ordered.push(node);
      queue.push(node.id);
    }
  }
  return ordered;
}

export async function batchMutateOutlineInTx(
  repos: OutlineTxRepos,
  workspaceId: WorkspaceId,
  doc: DocumentRecord,
  operations: readonly OutlineBatchOperation[],
  options: OutlineTxActorOptions = {},
): Promise<BatchOutlineNodesResult> {
  return repos.tx.runInTx(async () => {
    const now = new Date().toISOString();
    const actorType: ActorType = options.actorType ?? "human";
    const actorId = options.actorId ?? null;
    const existingNodes = await repos.outlineRepo.listOutlineNodes(doc.id);
    const nodeMap = new Map<string, OutlineNode>(existingNodes.map((n) => [n.id, n]));

    if (operations.length > 0) {
      await repos.revisionLinkRepo.ensureOutlineBaselineRevision(doc, now);
    }

    const tempIdMap: Record<string, OutlineNodeId> = {};
    const created: OutlineNode[] = [];
    const updated: OutlineNode[] = [];
    const moved: OutlineNode[] = [];
    const deletedIds: OutlineNodeId[] = [];

    const resolveOptionalNodeId = (raw?: string | null): OutlineNodeId | null => {
      if (!raw) return null;
      return asOutlineNodeId(tempIdMap[raw] ?? raw);
    };
    const resolveRequiredId = (raw: string): string => tempIdMap[raw] ?? raw;

    for (const op of operations) {
      if (op.op === "create") {
        const node = await repos.outlineRepo.createOutlineNode(
          workspaceId,
          {
            documentId: doc.id,
            parentNodeId: resolveOptionalNodeId(op.parentNodeId),
            ...(op.afterNodeId !== undefined
              ? { afterNodeId: resolveOptionalNodeId(op.afterNodeId) }
              : {}),
            ...(op.beforeNodeId !== undefined
              ? { beforeNodeId: resolveOptionalNodeId(op.beforeNodeId) }
              : {}),
            ...(op.orderKey !== undefined ? { orderKey: op.orderKey } : {}),
            contentMarkdown: op.contentMarkdown,
            ...(op.noteMarkdown !== undefined ? { noteMarkdown: op.noteMarkdown } : {}),
            ...(op.checked !== undefined ? { checked: op.checked } : {}),
            ...(op.collapsed !== undefined ? { collapsed: op.collapsed } : {}),
            authorType: op.authorType ?? (actorType === "agent" ? "agent" : "human"),
            authorId: op.authorId ?? actorId,
            ...(op.sourceBindingId !== undefined ? { sourceBindingId: op.sourceBindingId } : {}),
            ...(op.mirrorOfNodeId !== undefined
              ? { mirrorOfNodeId: resolveOptionalNodeId(op.mirrorOfNodeId) }
              : {}),
            ...(op.priority !== undefined ? { priority: op.priority } : {}),
            ...(op.scheduledDate !== undefined ? { scheduledDate: op.scheduledDate } : {}),
            ...(op.scheduledSlot !== undefined ? { scheduledSlot: op.scheduledSlot } : {}),
            ...(op.scheduledStartMin !== undefined
              ? { scheduledStartMin: op.scheduledStartMin }
              : {}),
            ...(op.dueDate !== undefined ? { dueDate: op.dueDate } : {}),
            ...(op.durationMin !== undefined ? { durationMin: op.durationMin } : {}),
            ...(op.recurrenceRule !== undefined ? { recurrenceRule: op.recurrenceRule } : {}),
          },
          { recordRevision: false, timestamp: now },
        );

        if (op.tempId) {
          tempIdMap[op.tempId] = node.id;
        }
        nodeMap.set(node.id, node);
        created.push(node);
        continue;
      }

      if (op.op === "update") {
        const targetId = resolveRequiredId(op.nodeId);
        const existing = nodeMap.get(targetId);
        if (!existing) {
          throw new InkadeError("NOT_FOUND", `Outline node "${op.nodeId}" not found`);
        }

        const resolvedMirrorId =
          op.mirrorOfNodeId !== undefined ? resolveOptionalNodeId(op.mirrorOfNodeId) : undefined;
        if (resolvedMirrorId === targetId) {
          throw new InkadeError("INVALID_PARENT_CYCLE", `Outline node "${targetId}" cannot mirror itself`);
        }

        const updatedNode = await repos.outlineRepo.updateOutlineNode(
          workspaceId,
          doc.id,
          targetId,
          {
            ...(op.contentMarkdown !== undefined ? { contentMarkdown: op.contentMarkdown } : {}),
            ...(op.noteMarkdown !== undefined ? { noteMarkdown: op.noteMarkdown } : {}),
            ...(op.checked !== undefined ? { checked: op.checked } : {}),
            ...(op.collapsed !== undefined ? { collapsed: op.collapsed } : {}),
            ...(op.sourceBindingId !== undefined ? { sourceBindingId: op.sourceBindingId } : {}),
            ...(op.mirrorOfNodeId !== undefined ? { mirrorOfNodeId: resolvedMirrorId } : {}),
            ...(op.rolledOverToDocId !== undefined
              ? { rolledOverToDocId: op.rolledOverToDocId }
              : {}),
            ...(op.priority !== undefined ? { priority: op.priority } : {}),
            ...(op.scheduledDate !== undefined ? { scheduledDate: op.scheduledDate } : {}),
            ...(op.scheduledSlot !== undefined ? { scheduledSlot: op.scheduledSlot } : {}),
            ...(op.scheduledStartMin !== undefined
              ? { scheduledStartMin: op.scheduledStartMin }
              : {}),
            ...(op.dueDate !== undefined ? { dueDate: op.dueDate } : {}),
            ...(op.durationMin !== undefined ? { durationMin: op.durationMin } : {}),
            ...(op.recurrenceRule !== undefined ? { recurrenceRule: op.recurrenceRule } : {}),
            ...(op.spawnedNextNodeId !== undefined
              ? { spawnedNextNodeId: op.spawnedNextNodeId }
              : {}),
          },
          { recordRevision: false, timestamp: now },
        );
        nodeMap.set(updatedNode.id, updatedNode);
        updated.push(updatedNode);
        continue;
      }

      if (op.op === "move") {
        const targetId = resolveRequiredId(op.nodeId);
        if (!nodeMap.has(targetId)) {
          throw new InkadeError("NOT_FOUND", `Outline node "${op.nodeId}" not found`);
        }
        const movedNode = await repos.outlineRepo.moveOutlineNode(
          workspaceId,
          doc.id,
          targetId,
          {
            parentNodeId: resolveOptionalNodeId(op.parentNodeId),
            ...(op.afterNodeId !== undefined
              ? { afterNodeId: resolveOptionalNodeId(op.afterNodeId) }
              : {}),
            ...(op.beforeNodeId !== undefined
              ? { beforeNodeId: resolveOptionalNodeId(op.beforeNodeId) }
              : {}),
            ...(op.orderKey !== undefined ? { orderKey: op.orderKey } : {}),
          },
          { recordRevision: false, timestamp: now },
        );
        nodeMap.set(movedNode.id, movedNode);
        moved.push(movedNode);
        continue;
      }

      if (op.op === "delete") {
        const targetId = resolveRequiredId(op.nodeId);
        if (!nodeMap.has(targetId)) {
          throw new InkadeError("NOT_FOUND", `Outline node "${op.nodeId}" not found`);
        }
        const deletedSubtree = await repos.outlineRepo.softDeleteOutlineNode(
          workspaceId,
          doc.id,
          targetId,
          { recordRevision: false, timestamp: now },
        );
        for (const removed of deletedSubtree) {
          nodeMap.delete(removed.id);
          deletedIds.push(removed.id);
        }
      }
    }

    if (operations.length > 0) {
      await repos.revisionLinkRepo.recordOutlinePostMutationRevision({
        documentId: doc.id,
        currentVersion: doc.version,
        actorType,
        actorId,
        changeSummary: `Batch mutated outline (${operations.length} ops)`,
        batchId: options.batchId,
        executionMode: options.executionMode,
        ts: now,
      });
    }

    const nodes = await repos.outlineRepo.listOutlineNodes(doc.id);
    return {
      documentId: doc.id,
      tempIdMap,
      created,
      updated,
      moved,
      deletedIds,
      nodes,
    };
  });
}

export async function rolloverUncheckedNodesInTx(
  repos: OutlineTxRepos,
  workspaceId: WorkspaceId,
  fromDoc: DocumentRecord,
  toDoc: DocumentRecord,
  options: OutlineTxActorOptions = {},
): Promise<readonly OutlineNode[]> {
  if (fromDoc.id === toDoc.id) {
    return [];
  }

  return repos.tx.runInTx(async () => {
    const now = new Date().toISOString();
    const actorType: ActorType = options.actorType ?? "human";
    const actorId = options.actorId ?? null;
    const sourceNodes = await repos.outlineRepo.listOutlineNodes(fromDoc.id);
    const sourceById = new Map(sourceNodes.map((n) => [n.id, n]));
    const seedUnchecked = sourceNodes.filter(
      (n) => n.checked === false && n.rolledOverToDocId === null,
    );
    if (seedUnchecked.length === 0) {
      return [];
    }

    const includedMap = new Map<OutlineNodeId, OutlineNode>();
    for (const node of seedUnchecked) {
      includedMap.set(node.id, node);
      let cursorParentId = node.parentNodeId;
      const seen = new Set<string>([node.id]);
      while (cursorParentId && !seen.has(cursorParentId)) {
        seen.add(cursorParentId);
        const parent = sourceById.get(cursorParentId);
        if (!parent || parent.rolledOverToDocId !== null || parent.checked === true) {
          break;
        }
        includedMap.set(parent.id, parent);
        cursorParentId = parent.parentNodeId;
      }
    }
    const candidates = [...includedMap.values()];

    await repos.revisionLinkRepo.ensureOutlineBaselineRevision(toDoc, now);

    const candidateById = new Set(candidates.map((c) => c.id));
    const orderedSources = orderSnapshotTopologically(
      candidates.map((c) =>
        c.parentNodeId && !candidateById.has(c.parentNodeId) ? { ...c, parentNodeId: null } : c,
      ),
    );

    const oldToNewId = new Map<string, OutlineNodeId>();
    const insertedNodes: OutlineNode[] = [];

    for (const src of orderedSources) {
      const targetParentId = src.parentNodeId ? (oldToNewId.get(src.parentNodeId) ?? null) : null;
      const inserted = await repos.outlineRepo.createOutlineNode(
        workspaceId,
        {
          documentId: toDoc.id,
          parentNodeId: targetParentId ? asOutlineNodeId(targetParentId) : null,
          contentMarkdown: src.contentMarkdown,
          ...(src.noteMarkdown ? { noteMarkdown: src.noteMarkdown } : {}),
          checked: src.checked,
          collapsed: src.collapsed,
          authorType: src.authorType,
          authorId: src.authorId,
          sourceBindingId: src.sourceBindingId,
          mirrorOfNodeId: src.mirrorOfNodeId ?? null,
          priority: src.priority ?? null,
          scheduledDate: src.scheduledDate ?? toDoc.dailyDate ?? null,
          scheduledSlot: src.scheduledSlot ?? null,
          scheduledStartMin: src.scheduledStartMin ?? null,
          dueDate: src.dueDate ?? null,
          durationMin: src.durationMin ?? null,
          recurrenceRule: src.recurrenceRule ?? null,
        },
        { recordRevision: false, timestamp: now },
      );
      oldToNewId.set(src.id, inserted.id);
      insertedNodes.push(inserted);
    }

    await repos.outlineRepo.markNodesRolledOver(
      orderedSources.map((s) => s.id),
      toDoc.id,
      now,
    );

    await repos.revisionLinkRepo.recordOutlinePostMutationRevision({
      documentId: toDoc.id,
      currentVersion: toDoc.version,
      actorType,
      actorId,
      changeSummary: `Rolled over ${insertedNodes.length} unchecked nodes from "${fromDoc.title}"`,
      batchId: options.batchId,
      executionMode: options.executionMode,
      ts: now,
    });

    return insertedNodes;
  });
}

export async function restoreOutlineRevisionInTx(
  repos: OutlineTxRepos,
  workspaceId: WorkspaceId,
  doc: DocumentRecord,
  targetRevisionId: RevisionId,
  options: OutlineTxActorOptions & { readonly changeSummary?: string | undefined } = {},
): Promise<OutlineRevisionRestoreResult> {
  return repos.tx.runInTx(async () => {
    const now = new Date().toISOString();
    const actorType: ActorType = options.actorType ?? "human";
    const actorId = options.actorId ?? null;

    const targetRevision = await repos.revisionLinkRepo.getRevisionById(targetRevisionId);
    if (!targetRevision || targetRevision.documentId !== doc.id) {
      throw new InkadeError(
        "NOT_FOUND",
        `Revision "${targetRevisionId}" not found for document "${doc.id}"`,
      );
    }
    if (targetRevision.outlineSnapshot === null) {
      throw new InkadeError(
        "CONFLICT",
        `Revision "${targetRevisionId}" has no outline snapshot to restore`,
      );
    }

    const beforeRevision = await repos.revisionLinkRepo.getLatestRevision(doc.id);
    await repos.revisionLinkRepo.ensureOutlineBaselineRevision(doc, now);

    const existingNodes = await repos.outlineRepo.listOutlineNodes(doc.id);
    if (existingNodes.length > 0) {
      const existingIdSet = new Set(existingNodes.map((n) => n.id));
      for (const node of existingNodes) {
        if (!node.parentNodeId || !existingIdSet.has(node.parentNodeId)) {
          await repos.outlineRepo.softDeleteOutlineNode(workspaceId, doc.id, node.id, {
            recordRevision: false,
            timestamp: now,
          });
        }
      }
    }

    const orderedSnapshot = orderSnapshotTopologically(targetRevision.outlineSnapshot);
    const inlineTags = new Set<string>();

    for (const snap of orderedSnapshot) {
      const noteMarkdown = snap.noteMarkdown ?? "";
      const contentText = markdownToPlainText(snap.contentMarkdown);
      const noteText = markdownToPlainText(noteMarkdown);
      await repos.outlineRepo.upsertOutlineNodeFromSnapshot(doc.id, snap, {
        contentText,
        noteMarkdown,
        noteText,
        updatedAt: now,
      });

      const hydratedNode: OutlineNode = {
        ...snap,
        contentText,
        noteMarkdown,
        noteText,
        updatedAt: now,
        deletedAt: null,
      };
      await syncNodeSideEffects(repos, workspaceId, doc, hydratedNode, inlineTags);
    }

    if (inlineTags.size > 0) {
      await repos.documentRepo.addDocumentTags(doc.id, [...inlineTags]);
    }

    const afterRevision = await repos.revisionLinkRepo.recordOutlinePostMutationRevision({
      documentId: doc.id,
      currentVersion: doc.version,
      actorType,
      actorId,
      changeSummary:
        options.changeSummary ?? `Restored outline to revision v${targetRevision.version}`,
      batchId: options.batchId,
      executionMode: options.executionMode,
      ts: now,
    });

    const [updatedDoc, nodes] = await Promise.all([
      repos.documentRepo.getDocumentById(workspaceId, doc.id),
      repos.outlineRepo.listOutlineNodes(doc.id),
    ]);
    if (!updatedDoc) {
      throw new InkadeError("NOT_FOUND", `Document "${doc.id}" not found`);
    }

    return {
      document: updatedDoc,
      nodes,
      beforeRevision,
      afterRevision,
    };
  });
}
