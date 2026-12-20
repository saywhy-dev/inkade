import {
  buildOutlineChildrenMap,
  DOCUMENT_VISIBILITIES,
  extractReferencedBlobIds,
  InkadeError,
  type ActorType,
  type ApiTokenId,
  type AttachmentId,
  type AuditBatchId,
  type DocumentRecord,
  type DocumentRevision,
  type ExecutionMode,
  type OutlineNode,
  type OutlineNodeId,
  type RevisionId,
  type TokenScope,
  type UserId,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { getAllWorkspaceSpaces, hasScopeAccess } from "../scope-guard.ts";
import {
  reconcileInlineBlobRefsInTx,
  type PreparedInlineBlobRefs,
} from "../inline-blob-refs.ts";

/** Prose-tree writes plus side-effect indexes an outline transaction touches. */
export type OutlineTxKernel = Pick<
  InkadeDbKernel,
  "tx" | "proseTree" | "object" | "searchRag" | "blob" | "getCachedWorkspaceSpaces"
>;

/** Result of an atomic outline revision restore: the document, its restored tree and both snapshots. */
export interface OutlineRevisionRestoreResult {
  readonly document: DocumentRecord;
  readonly nodes: readonly OutlineNode[];
  readonly beforeRevision: DocumentRevision | null;
  readonly afterRevision: DocumentRevision;
}

export interface OutlineTxActorOptions {
  readonly actorType?: ActorType | undefined;
  readonly actorId?: UserId | ApiTokenId | string | null | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
}

export function orderOutlineNodesTree(nodes: readonly OutlineNode[]): OutlineNode[] {
  const childrenMap = buildOutlineChildrenMap(nodes);
  const ordered: OutlineNode[] = [];
  const visited = new Set<OutlineNodeId>();
  const walk = (parentId: OutlineNodeId | null): void => {
    for (const child of childrenMap.get(parentId) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      ordered.push(child);
      walk(child.id);
    }
  };
  walk(null);
  return ordered;
}

export async function syncOutlineSideEffects(
  kernel: Pick<OutlineTxKernel, "object" | "searchRag">,
  doc: DocumentRecord,
  nodes: readonly OutlineNode[],
  updatedAt: string,
): Promise<void> {
  const ordered = orderOutlineNodesTree(nodes);
  const fullMarkdown = ordered
    .map((node) => `${node.contentMarkdown}\n${node.noteMarkdown}`.trim())
    .filter((s) => s.length > 0)
    .join("\n");

  await kernel.object.syncOutgoingEntityLinks(
    doc.workspaceId,
    { entityType: "document", entityId: doc.id },
    doc.spaceId,
    fullMarkdown,
  );

  await kernel.searchRag.deleteSearchIndexByScopeRootAndType(doc.id, "outline_node");
  if (doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden || doc.trashedAt !== null) {
    return;
  }
  await kernel.searchRag.upsertSearchIndexAndFts({
    entityKey: `doc:${doc.id}`,
    workspaceId: doc.workspaceId,
    entityType: "document",
    entitySubtype: doc.kind,
    entityId: doc.id,
    scopeRootId: doc.id,
    spaceId: doc.spaceId,
    trustTier: doc.trustTier,
    trashedAt: doc.trashedAt,
    updatedAt,
    title: doc.title,
    body: "",
  });

  for (const node of ordered) {
    if (node.deletedAt !== null) continue;
    await kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `nod:${node.id}`,
      workspaceId: doc.workspaceId,
      entityType: "outline_node",
      entitySubtype: doc.kind,
      entityId: node.id,
      scopeRootId: doc.id,
      spaceId: doc.spaceId,
      trustTier: doc.trustTier,
      trashedAt: doc.trashedAt,
      updatedAt,
      title: doc.title,
      body: [node.contentText, node.noteText]
        .filter((s): s is string => typeof s === "string" && s.length > 0)
        .join(" "),
    });
  }
}

export function collectRolloverOutlineNodes(
  sourceNodes: readonly OutlineNode[],
): { readonly unchecked: OutlineNode[]; readonly orderedSources: OutlineNode[] } {
  const orderedAll = orderOutlineNodesTree(sourceNodes);
  const activeById = new Map<string, OutlineNode>(orderedAll.map((n) => [n.id, n]));
  const unchecked = orderedAll.filter(
    (n) => n.deletedAt === null && n.checked === false && !n.rolledOverToDocId,
  );
  if (unchecked.length === 0) {
    return { unchecked: [], orderedSources: [] };
  }
  const included = new Map<string, OutlineNode>();
  for (const node of unchecked) {
    included.set(node.id, node);
    let curParentId = node.parentNodeId;
    const visited = new Set<string>([node.id]);
    while (curParentId && !visited.has(curParentId)) {
      visited.add(curParentId);
      const ancestor = activeById.get(curParentId);
      if (
        !ancestor ||
        ancestor.deletedAt !== null ||
        ancestor.checked === true ||
        Boolean(ancestor.rolledOverToDocId)
      ) {
        break;
      }
      included.set(ancestor.id, ancestor);
      curParentId = ancestor.parentNodeId;
    }
  }
  return { unchecked, orderedSources: orderOutlineNodesTree([...included.values()]) };
}

export async function rolloverUncheckedNodesInTx(
  kernel: OutlineTxKernel,
  workspaceId: WorkspaceId,
  fromDoc: DocumentRecord,
  toDoc: DocumentRecord,
  options: OutlineTxActorOptions = {},
): Promise<readonly OutlineNode[]> {
  if (fromDoc.id === toDoc.id) {
    return [];
  }

  return kernel.tx.runInTx(async () => {
    const now = new Date().toISOString();
    const actorType: ActorType = options.actorType ?? "human";
    const actorId = options.actorId ?? null;
    const { unchecked, orderedSources } = collectRolloverOutlineNodes(
      await kernel.proseTree.listOutlineNodes(fromDoc.id),
    );
    if (unchecked.length === 0) {
      return [];
    }

    const currentToDoc =
      (await kernel.proseTree.getDocumentById(workspaceId, toDoc.id)) ?? toDoc;
    await kernel.proseTree.ensureOutlineBaselineRevision(currentToDoc, now);
    const clonedIdBySourceId = new Map<string, OutlineNodeId>();
    const insertedNodes: OutlineNode[] = [];

    for (const src of orderedSources) {
      const targetParentId =
        src.parentNodeId && clonedIdBySourceId.has(src.parentNodeId)
          ? (clonedIdBySourceId.get(src.parentNodeId) ?? null)
          : null;
      const created = await kernel.proseTree.createOutlineNode(
        workspaceId,
        {
          documentId: toDoc.id,
          parentNodeId: targetParentId,
          contentMarkdown: src.contentMarkdown,
          noteMarkdown: src.noteMarkdown,
          checked: src.checked,
          collapsed: src.collapsed,
          authorType: src.authorType,
          authorId: src.authorId,
          sourceBindingId: src.sourceBindingId,
          mirrorOfNodeId: src.mirrorOfNodeId ?? src.id,
          embeddedEntity: src.embeddedEntity ?? null,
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
      clonedIdBySourceId.set(src.id, created.id);
      insertedNodes.push(created);
    }

    await kernel.proseTree.markNodesRolledOver(
      unchecked.map((n) => n.id),
      toDoc.id,
      now,
    );

    const finalToNodes = await kernel.proseTree.listOutlineNodes(toDoc.id);
    await syncOutlineSideEffects(kernel, currentToDoc, finalToNodes, now);
    await kernel.proseTree.recordOutlinePostMutationRevision({
      documentId: toDoc.id,
      currentVersion: currentToDoc.version,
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
  kernel: OutlineTxKernel,
  workspaceId: WorkspaceId,
  doc: DocumentRecord,
  targetRevisionId: RevisionId,
  options: OutlineTxActorOptions & {
    readonly changeSummary?: string | undefined;
    readonly expectedVersion?: number | undefined;
    readonly scope?: TokenScope | undefined;
    readonly enforceWriteScope?: boolean | undefined;
    readonly syncMirrorCluster?: ((
      changedNode: OutlineNode,
    ) => Promise<void>) | undefined;
    /** Prepared inline blob refs keyed by restored snapshot node id (authorized outside the tx). */
    readonly preparedInlineRefsByNodeId?:
      | ReadonlyMap<string, PreparedInlineBlobRefs>
      | undefined;
    readonly callerActorKey?: string | null | undefined;
  } = {},
): Promise<OutlineRevisionRestoreResult> {
  return kernel.tx.runInTx(async () => {
    const now = new Date().toISOString();
    const actorType: ActorType = options.actorType ?? "human";
    const actorId = options.actorId ?? null;
    const currentDoc =
      (await kernel.proseTree.getDocumentById(workspaceId, doc.id)) ?? doc;
    const targetRevision = await kernel.proseTree.getRevisionById(targetRevisionId);
    if (!targetRevision || targetRevision.documentId !== currentDoc.id) {
      throw new InkadeError(
        "NOT_FOUND",
        `Revision "${targetRevisionId}" not found for document "${currentDoc.id}"`,
      );
    }

    if (options.enforceWriteScope && options.scope) {
      const spaces = await getAllWorkspaceSpaces(kernel, workspaceId);
      const allowed = hasScopeAccess(
        options.scope,
        "write",
        {
          entityType: "document",
          spaceId: currentDoc.spaceId,
          tags: currentDoc.tags,
          trustTier: currentDoc.trustTier,
        },
        spaces,
      );
      if (!allowed) {
        throw new InkadeError("FORBIDDEN", "Caller lacks write scope to restore revision");
      }
    }

    if (options.expectedVersion !== undefined && currentDoc.version !== options.expectedVersion) {
      throw new InkadeError(
        "VERSION_CONFLICT",
        `Document version mismatch: expected v${options.expectedVersion}, actual v${currentDoc.version}`,
        { expectedVersion: options.expectedVersion, actualVersion: currentDoc.version },
      );
    }

    const beforeRevision = await kernel.proseTree.getLatestRevision(currentDoc.id);
    await kernel.proseTree.ensureOutlineBaselineRevision(currentDoc, now);
    const snapshotNodes = targetRevision.outlineSnapshot;
    if (!snapshotNodes) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Revision "${targetRevisionId}" does not contain an outline snapshot`,
      );
    }

    const snapshotNodeIds = new Set(snapshotNodes.map((n) => n.id));
    const existingNodes = await kernel.proseTree.listOutlineNodes(currentDoc.id);
    const reverseExisting = [...orderOutlineNodesTree(existingNodes)].reverse();
    for (const node of reverseExisting) {
      if (!snapshotNodeIds.has(node.id)) {
        await kernel.proseTree.softDeleteOutlineNode(workspaceId, currentDoc.id, node.id, {
          recordRevision: false,
          actorType,
          actorId,
          timestamp: now,
        });
      }
    }

    const orderedSnapshot = orderOutlineNodesTree(snapshotNodes);
    for (const snap of orderedSnapshot) {
      await kernel.proseTree.upsertOutlineNodeFromSnapshot(currentDoc.id, snap, {
        contentText: snap.contentText,
        noteMarkdown: snap.noteMarkdown ?? "",
        noteText: snap.noteText ?? "",
        updatedAt: now,
      });
      let prepared = options.preparedInlineRefsByNodeId?.get(snap.id);
      if (!prepared) {
        const segments = [snap.contentMarkdown ?? "", snap.noteMarkdown ?? ""];
        if (!segments.some((text) => text.includes("att_"))) continue;
        const wanted = new Set<AttachmentId>();
        for (const text of segments) {
          if (!text.includes("att_")) continue;
          for (const id of extractReferencedBlobIds(text)) wanted.add(id);
        }
        const liveAuthorized: AttachmentId[] = [];
        for (const id of wanted) {
          const blob = await kernel.blob.getAttachmentById(workspaceId, id);
          if (blob && blob.deletedAt === null) liveAuthorized.push(id);
        }
        prepared = { authorizedBlobIds: liveAuthorized, hasBlobMarker: true };
      }
      await reconcileInlineBlobRefsInTx(kernel, {
        workspaceId,
        objectType: "outline_node",
        objectId: snap.id,
        prepared,
        spaceId: currentDoc.spaceId,
        callerActorKey: options.callerActorKey,
      });
    }

    const restoredNodes = await kernel.proseTree.listOutlineNodes(currentDoc.id);
    await syncOutlineSideEffects(kernel, currentDoc, restoredNodes, now);
    const afterRevision = await kernel.proseTree.recordOutlinePostMutationRevision({
      documentId: currentDoc.id,
      currentVersion: currentDoc.version,
      actorType,
      actorId,
      changeSummary: options.changeSummary ?? `Restore revision ${targetRevision.version}`,
      batchId: options.batchId,
      executionMode: options.executionMode,
      ts: now,
    });
    const updatedDoc =
      (await kernel.proseTree.getDocumentById(workspaceId, currentDoc.id)) ?? currentDoc;

    if (options.syncMirrorCluster) {
      for (const node of restoredNodes) {
        if (node.deletedAt === null) {
          await options.syncMirrorCluster(node);
        }
      }
    }

    return {
      document: updatedDoc,
      nodes: restoredNodes,
      beforeRevision,
      afterRevision,
    };
  });
}
