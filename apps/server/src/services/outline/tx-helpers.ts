import {
  buildOutlineChildrenMap,
  InkadeError,
  type ActorType,
  type AuditBatchId,
  type DocumentRecord,
  type ExecutionMode,
  type OutlineNode,
  type OutlineNodeId,
  type RevisionId,
  type TokenScope,
  type UserId,
  type ApiTokenId,
  type WorkspaceId,
} from "@inkade/core";
import type {
  DocumentRepo,
  EntityLinkRepo,
  OutlineRepo,
  OutlineRevisionRestoreResult,
  RevisionRepo,
  SearchFtsRepo,
  SpaceRepo,
  TransactionRunner,
} from "@inkade/db";
import { getAllWorkspaceSpaces, hasScopeAccess } from "../scope-guard.ts";

export interface OutlineTxRepos {
  readonly tx: TransactionRunner;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionRepo: RevisionRepo;
  readonly entityLinkRepo: EntityLinkRepo;
  readonly searchFtsRepo: SearchFtsRepo;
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
  repos: Pick<OutlineTxRepos, "entityLinkRepo" | "searchFtsRepo">,
  doc: DocumentRecord,
  nodes: readonly OutlineNode[],
  updatedAt: string,
): Promise<void> {
  const ordered = orderOutlineNodesTree(nodes);
  const fullMarkdown = ordered
    .map((node) => `${node.contentMarkdown}\n${node.noteMarkdown}`.trim())
    .filter((s) => s.length > 0)
    .join("\n");

  await repos.entityLinkRepo.syncOutgoingEntityLinks(
    doc.workspaceId,
    { entityType: "document", entityId: doc.id },
    doc.spaceId,
    fullMarkdown,
  );

  await repos.searchFtsRepo.deleteFtsByEntityKeyPrefix(`nod:${doc.id}:`);
  await repos.searchFtsRepo.upsertSearchIndexAndFts({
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
    body: fullMarkdown || doc.contentText,
  });

  if (doc.visibility !== "system_hidden") {
    for (const node of ordered) {
      if (node.deletedAt !== null) continue;
      await repos.searchFtsRepo.upsertSearchIndexAndFts({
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
    const sourceNodes = orderOutlineNodesTree(
      await repos.outlineRepo.listOutlineNodes(fromDoc.id),
    );
    const activeById = new Map<string, OutlineNode>(sourceNodes.map((n) => [n.id, n]));
    const unchecked = sourceNodes.filter(
      (n) => n.deletedAt === null && n.checked === false && !n.rolledOverToDocId,
    );
    if (unchecked.length === 0) {
      return [];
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

    const currentToDoc =
      (await repos.documentRepo.getDocumentById(workspaceId, toDoc.id)) ?? toDoc;
    await repos.revisionRepo.ensureOutlineBaselineRevision(currentToDoc, now);

    const orderedSources = orderOutlineNodesTree([...included.values()]);
    const clonedIdBySourceId = new Map<string, OutlineNodeId>();
    const insertedNodes: OutlineNode[] = [];

    for (const src of orderedSources) {
      const targetParentId =
        src.parentNodeId && clonedIdBySourceId.has(src.parentNodeId)
          ? (clonedIdBySourceId.get(src.parentNodeId) ?? null)
          : null;
      const created = await repos.outlineRepo.createOutlineNode(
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

    await repos.outlineRepo.markNodesRolledOver(
      unchecked.map((n) => n.id),
      toDoc.id,
      now,
    );

    const finalToNodes = await repos.outlineRepo.listOutlineNodes(toDoc.id);
    await syncOutlineSideEffects(repos, currentToDoc, finalToNodes, now);
    await repos.revisionRepo.recordOutlinePostMutationRevision({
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
  repos: OutlineTxRepos,
  workspaceId: WorkspaceId,
  doc: DocumentRecord,
  targetRevisionId: RevisionId,
  options: OutlineTxActorOptions & {
    readonly changeSummary?: string | undefined;
    readonly spaceRepo?: SpaceRepo | undefined;
    readonly scope?: TokenScope | undefined;
    readonly enforceWriteScope?: boolean | undefined;
    readonly syncMirrorCluster?: ((
      changedNode: OutlineNode,
    ) => Promise<void>) | undefined;
  } = {},
): Promise<OutlineRevisionRestoreResult> {
  return repos.tx.runInTx(async () => {
    const now = new Date().toISOString();
    const actorType: ActorType = options.actorType ?? "human";
    const actorId = options.actorId ?? null;
    const currentDoc =
      (await repos.documentRepo.getDocumentById(workspaceId, doc.id)) ?? doc;
    const targetRevision = await repos.revisionRepo.getRevisionById(targetRevisionId);
    if (!targetRevision || targetRevision.documentId !== currentDoc.id) {
      throw new InkadeError(
        "NOT_FOUND",
        `Revision "${targetRevisionId}" not found for document "${currentDoc.id}"`,
      );
    }

    if (options.enforceWriteScope && options.spaceRepo && options.scope) {
      const spaces = await getAllWorkspaceSpaces(options.spaceRepo, workspaceId);
      const allowed = hasScopeAccess(
        options.scope,
        "write",
        {
          entityType: "document",
          spaceId: currentDoc.spaceId,
          tags: currentDoc.tags,
        },
        spaces,
      );
      if (!allowed) {
        throw new InkadeError("FORBIDDEN", "Caller lacks write scope to restore revision");
      }
    }

    const beforeRevision = await repos.revisionRepo.getLatestRevision(currentDoc.id);
    await repos.revisionRepo.ensureOutlineBaselineRevision(currentDoc, now);
    const snapshotNodes = targetRevision.outlineSnapshot;
    if (!snapshotNodes) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Revision "${targetRevisionId}" does not contain an outline snapshot`,
      );
    }

    const snapshotNodeIds = new Set(snapshotNodes.map((n) => n.id));
    const existingNodes = await repos.outlineRepo.listOutlineNodes(currentDoc.id);
    const reverseExisting = [...orderOutlineNodesTree(existingNodes)].reverse();
    for (const node of reverseExisting) {
      if (!snapshotNodeIds.has(node.id)) {
        await repos.outlineRepo.softDeleteOutlineNode(workspaceId, currentDoc.id, node.id, {
          recordRevision: false,
          actorType,
          actorId,
          timestamp: now,
        });
      }
    }

    const orderedSnapshot = orderOutlineNodesTree(snapshotNodes);
    for (const snap of orderedSnapshot) {
      await repos.outlineRepo.upsertOutlineNodeFromSnapshot(currentDoc.id, snap, {
        contentText: snap.contentText,
        noteMarkdown: snap.noteMarkdown ?? "",
        noteText: snap.noteText ?? "",
        updatedAt: now,
      });
    }

    const restoredNodes = await repos.outlineRepo.listOutlineNodes(currentDoc.id);
    await syncOutlineSideEffects(repos, currentDoc, restoredNodes, now);
    const afterRevision = await repos.revisionRepo.recordOutlinePostMutationRevision({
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
      (await repos.documentRepo.getDocumentById(workspaceId, currentDoc.id)) ?? currentDoc;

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
