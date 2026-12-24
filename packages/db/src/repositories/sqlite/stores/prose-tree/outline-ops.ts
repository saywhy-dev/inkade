import { and, eq, inArray } from "drizzle-orm";
import {
  asOutlineNodeId,
  asSpaceId,
  DOCUMENT_KINDS,
  InkadeError,
  markdownToPlainText,
  type CreateOutlineNodeInput,
  type DocumentId,
  type DocumentKind,
  type DocumentVisibility,
  type MoveOutlineNodeInput,
  type OutlineNode,
  type OutlineNodeId,
  type UpdateOutlineNodeInput,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core";
import { outlineNodes } from "../../../../schema/sqlite.ts";
import type {
  FindOutlineNodeInWorkspaceOptions,
  ListOutlineNodesOptions,
  OutlineCreateNodeOptions,
  OutlineNodeMutationOptions,
  PaginatedWorkspaceOutlineNodeMatches,
  SearchOutlineNodesOptions,
  WorkspaceMirrorNodePair,
  WorkspaceOutlineNodeMatch,
} from "./types.ts";
import { assertStrictIsoTimestamp, chunkIdsForInArray, nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/index.ts";
import { mapOutlineNodeRow } from "../../mappers/documents.ts";
import {
  assertOutlineCycleSync, insertOutlineNodeRowSync, recordOutlineOrTouchDocSync,
  requireActiveDocSync, requireActiveNodeSync, resolveOutlineOrderKeySync,
  syncOutlineNodeContentEffectsSync, updateOutlineNodeRowSync,
} from "./outline-helpers.ts";
import {
  softDeleteOutlineNodeSync, UnboundMirrorTracker, upsertOutlineNodeFromSnapshotSync,
} from "./outline-lifecycle.ts";
import {
  findDocumentIdByNodeIdSync, findOutlineNodeByIdInWorkspaceSync, listMirrorNodesOfSync,
  listOutlineNodesSync, listWorkspaceMirrorNodePairsSync, searchOutlineNodesPageSync,
  searchOutlineNodesSync,
} from "./outline-queries.ts";
import { ensureOutlineBaselineRevisionSync } from "./revision-helpers.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

export class OutlineOps {
  private readonly unboundMirrors = new UnboundMirrorTracker();

  constructor(private readonly ctx: SqliteRepoContext) {}

  listOutlineNodes(documentId: DocumentId, options?: ListOutlineNodesOptions): Promise<readonly OutlineNode[]> {
    return syncToPromise(() => listOutlineNodesSync(this.ctx, documentId, options));
  }

  getOutlineNodeById(documentId: DocumentId, nodeId: OutlineNodeId): Promise<OutlineNode | null> {
    return syncToPromise(() => {
      const row = this.ctx.db.select().from(outlineNodes)
        .where(and(eq(outlineNodes.documentId, documentId), eq(outlineNodes.id, nodeId))).get();
      return row ? mapOutlineNodeRow(row) : null;
    });
  }

  findDocumentIdByNodeId(workspaceId: WorkspaceId, nodeId: OutlineNodeId): Promise<DocumentId | null> {
    return syncToPromise(() => findDocumentIdByNodeIdSync(this.ctx, workspaceId, nodeId));
  }

  createOutlineNode(
    workspaceId: WorkspaceId, input: CreateOutlineNodeInput, options?: OutlineCreateNodeOptions,
  ): Promise<OutlineNode> {
    return this.ctx.tx.runAtomic(() => {
      const doc = requireActiveDocSync(this.ctx, workspaceId, input.documentId);
      const parentNodeId = input.parentNodeId ?? null;
      if (parentNodeId !== null) requireActiveNodeSync(this.ctx, input.documentId, parentNodeId);
      const orderKey = resolveOutlineOrderKeySync(this.ctx, input.documentId, parentNodeId, {
        afterNodeId: input.afterNodeId, beforeNodeId: input.beforeNodeId, explicitOrderKey: input.orderKey,
      });
      const ts = options?.timestamp ?? nowIso();
      const shouldRecordRevision = options?.recordRevision !== false;
      if (shouldRecordRevision && doc.kind === DOCUMENT_KINDS.byKey.Outline) ensureOutlineBaselineRevisionSync(this.ctx.db, doc, ts);

      const contentText = markdownToPlainText(input.contentMarkdown);
      const noteMarkdown = input.noteMarkdown ?? "";
      const noteText = noteMarkdown ? markdownToPlainText(noteMarkdown) : "";
      const node = insertOutlineNodeRowSync(this.ctx, {
        id: options?.id ? asOutlineNodeId(options.id) : undefined,
        documentId: input.documentId, parentNodeId, orderKey,
        contentMarkdown: input.contentMarkdown, contentText, noteMarkdown, noteText,
        checked: input.checked ?? null, collapsed: input.collapsed ?? false,
        authorType: input.authorType ?? "human", authorId: input.authorId ?? null,
        sourceBindingId: input.sourceBindingId ?? null, mirrorOfNodeId: input.mirrorOfNodeId ?? null,
        embeddedEntity: input.embeddedEntity ?? null, ts,
      });
      syncOutlineNodeContentEffectsSync(this.ctx, {
        workspaceId, doc, nodeId: node.id, contentMarkdown: input.contentMarkdown,
        contentText, noteMarkdown, noteText,
      });
      if (shouldRecordRevision) {
        recordOutlineOrTouchDocSync(
          this.ctx, doc, node.authorType, node.authorId, "Added outline node", ts, true,
          { batchId: options?.batchId, executionMode: options?.executionMode },
        );
      }
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [{
        entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: node.id, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: doc.id, spaceId: asSpaceId(doc.spaceId), entitySubtype: doc.kind,
        visibility: doc.visibility, occurredAt: ts,
      }]);
      return node;
    });
  }

  /** Restores imported outline node timestamps on `outline_nodes` and its `objects` root atomically. */
  restoreOutlineNodeTimestamps(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    nodeId: OutlineNodeId,
    createdAt: string,
    updatedAt: string,
  ): Promise<void> {
    assertStrictIsoTimestamp(createdAt, "createdAt");
    assertStrictIsoTimestamp(updatedAt, "updatedAt");
    return this.ctx.tx.runAtomic(() => {
      const result = this.ctx.sqlite
        .query(
          "UPDATE outline_nodes SET created_at = ?, updated_at = ? WHERE id = ? AND document_id = ?",
        )
        .run(createdAt, updatedAt, nodeId, documentId);
      const objectResult = this.ctx.sqlite
        .query(
          "UPDATE objects SET created_at = ?, updated_at = ? WHERE id = ? AND type_id = 'outline_node' AND workspace_id = ?",
        )
        .run(createdAt, updatedAt, nodeId, workspaceId);
      if (result.changes !== 1 || objectResult.changes !== 1) {
        throw new InkadeError(
          "NOT_FOUND",
          `Imported outline node "${nodeId}" was not found`,
        );
      }
    });
  }

  updateOutlineNode(
    workspaceId: WorkspaceId, documentId: DocumentId, nodeId: OutlineNodeId,
    input: UpdateOutlineNodeInput, options?: OutlineNodeMutationOptions,
  ): Promise<OutlineNode> {
    return this.ctx.tx.runAtomic(() => {
      const doc = requireActiveDocSync(this.ctx, workspaceId, documentId);
      const current = requireActiveNodeSync(this.ctx, documentId, nodeId);
      const ts = options?.timestamp ?? nowIso();
      const shouldRecordRevision = options?.recordRevision !== false;
      if (shouldRecordRevision && doc.kind === DOCUMENT_KINDS.byKey.Outline) ensureOutlineBaselineRevisionSync(this.ctx.db, doc, ts);

      const nextMd = input.contentMarkdown ?? current.contentMarkdown;
      const mdChanged = input.contentMarkdown !== undefined && nextMd !== current.contentMarkdown;
      const nextText = mdChanged ? markdownToPlainText(nextMd) : current.contentText;
      const nextNote = input.noteMarkdown ?? current.noteMarkdown;
      const noteChanged = input.noteMarkdown !== undefined && nextNote !== current.noteMarkdown;
      const nextNoteText = noteChanged ? (nextNote ? markdownToPlainText(nextNote) : "") : current.noteText;

      const updated = updateOutlineNodeRowSync(this.ctx, documentId, nodeId, {
        contentMarkdown: nextMd, contentText: nextText, noteMarkdown: nextNote, noteText: nextNoteText,
        checked: input.checked !== undefined ? input.checked : current.checked,
        collapsed: input.collapsed ?? current.collapsed,
        sourceBindingId: input.sourceBindingId !== undefined ? input.sourceBindingId : current.sourceBindingId,
        mirrorOfNodeId: input.mirrorOfNodeId !== undefined ? input.mirrorOfNodeId : current.mirrorOfNodeId,
        rolledOverToDocId: input.rolledOverToDocId !== undefined ? input.rolledOverToDocId : current.rolledOverToDocId,
        ...(input.embeddedEntity !== undefined ? { embeddedEntity: input.embeddedEntity } : {}),
        updatedAt: ts,
      });

      if (mdChanged || noteChanged) {
        syncOutlineNodeContentEffectsSync(this.ctx, {
          workspaceId, doc, nodeId, contentMarkdown: nextMd, contentText: nextText, noteMarkdown: nextNote, noteText: nextNoteText,
        });
      }
      if (shouldRecordRevision) {
        recordOutlineOrTouchDocSync(
          this.ctx, doc, options?.actorType ?? "human", options?.actorId ?? null,
          "Updated outline node", ts, options?.actorType !== undefined,
          { batchId: options?.batchId, executionMode: options?.executionMode },
        );
      }
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [{
        entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: updated.id, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: doc.id, spaceId: asSpaceId(doc.spaceId), entitySubtype: doc.kind,
        visibility: doc.visibility, occurredAt: ts,
      }]);
      return updated;
    });
  }

  moveOutlineNode(
    workspaceId: WorkspaceId, documentId: DocumentId, nodeId: OutlineNodeId,
    input: MoveOutlineNodeInput, options?: OutlineNodeMutationOptions,
  ): Promise<OutlineNode> {
    return this.ctx.tx.runAtomic(() => {
      const doc = requireActiveDocSync(this.ctx, workspaceId, documentId);
      requireActiveNodeSync(this.ctx, documentId, nodeId);
      assertOutlineCycleSync(this.ctx, documentId, nodeId, input.parentNodeId);
      const nextOrderKey = resolveOutlineOrderKeySync(this.ctx, documentId, input.parentNodeId, {
        excludeNodeId: nodeId, afterNodeId: input.afterNodeId, beforeNodeId: input.beforeNodeId, explicitOrderKey: input.orderKey,
      });
      const ts = options?.timestamp ?? nowIso();
      const shouldRecordRevision = options?.recordRevision !== false;
      if (shouldRecordRevision && doc.kind === DOCUMENT_KINDS.byKey.Outline) ensureOutlineBaselineRevisionSync(this.ctx.db, doc, ts);
      this.ctx.db.update(outlineNodes).set({ parentNodeId: input.parentNodeId, orderKey: nextOrderKey, updatedAt: ts })
        .where(and(eq(outlineNodes.documentId, documentId), eq(outlineNodes.id, nodeId))).run();
      if (shouldRecordRevision) {
        recordOutlineOrTouchDocSync(
          this.ctx, doc, options?.actorType ?? "human", options?.actorId ?? null,
          "Moved outline node", ts, options?.actorType !== undefined,
          { batchId: options?.batchId, executionMode: options?.executionMode },
        );
      }
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [{
        entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: nodeId, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: doc.id, spaceId: asSpaceId(doc.spaceId), entitySubtype: doc.kind,
        visibility: doc.visibility, occurredAt: ts,
      }]);
      return mapOutlineNodeRow(requireActiveNodeSync(this.ctx, documentId, nodeId));
    });
  }

  softDeleteOutlineNode(
    workspaceId: WorkspaceId, documentId: DocumentId, nodeId: OutlineNodeId, options?: OutlineNodeMutationOptions,
  ): Promise<readonly OutlineNode[]> {
    return this.ctx.tx.runAtomic(() =>
      softDeleteOutlineNodeSync(this.ctx, this.unboundMirrors, workspaceId, documentId, nodeId, options),
    );
  }

  markNodesRolledOver(nodeIds: readonly OutlineNodeId[], toDocumentId: DocumentId, updatedAt: string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      if (nodeIds.length === 0) return;
      for (const chunk of chunkIdsForInArray([...nodeIds])) {
        this.ctx.db.update(outlineNodes).set({ rolledOverToDocId: toDocumentId, updatedAt }).where(inArray(outlineNodes.id, chunk)).run();
        const rows = this.ctx.sqlite.query<
          { id: string; document_id: string; workspace_id: string; space_id: string; kind: DocumentKind; visibility: DocumentVisibility },
          string[]
        >(
          `SELECT n.id, n.document_id, d.workspace_id, d.space_id, d.kind, d.visibility
           FROM outline_nodes n INNER JOIN documents d ON d.id = n.document_id
           WHERE n.id IN (${chunk.map(() => "?").join(", ")})`,
        ).all(...chunk);
        for (const r of rows) {
          recordSyncChangeSync(this.ctx.sqlite, r.workspace_id, [{
            entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: r.id, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
            scopeRootId: r.document_id, spaceId: asSpaceId(r.space_id), entitySubtype: r.kind,
            visibility: r.visibility, occurredAt: updatedAt,
          }]);
        }
      }
    });
  }

  upsertOutlineNodeFromSnapshot(
    documentId: DocumentId, snap: OutlineNode,
    computed: { readonly contentText: string; readonly noteMarkdown: string; readonly noteText: string; readonly updatedAt: string },
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() =>
      upsertOutlineNodeFromSnapshotSync(this.ctx, this.unboundMirrors, documentId, snap, computed),
    );
  }

  findOutlineNodeByIdInWorkspace(
    workspaceId: WorkspaceId,
    nodeId: OutlineNodeId,
    options?: FindOutlineNodeInWorkspaceOptions,
  ): Promise<WorkspaceOutlineNodeMatch | null> {
    return syncToPromise(() =>
      findOutlineNodeByIdInWorkspaceSync(this.ctx, workspaceId, nodeId, options),
    );
  }

  listMirrorNodesOf(workspaceId: WorkspaceId, sourceNodeId: OutlineNodeId): Promise<readonly WorkspaceOutlineNodeMatch[]> {
    return syncToPromise(() => listMirrorNodesOfSync(this.ctx, workspaceId, sourceNodeId));
  }

  searchOutlineNodes(workspaceId: WorkspaceId, query: string, options?: SearchOutlineNodesOptions): Promise<readonly WorkspaceOutlineNodeMatch[]> {
    return syncToPromise(() => searchOutlineNodesSync(this.ctx, workspaceId, query, options));
  }

  searchOutlineNodesPage(workspaceId: WorkspaceId, query: string, options?: SearchOutlineNodesOptions): Promise<PaginatedWorkspaceOutlineNodeMatches> {
    return syncToPromise(() => searchOutlineNodesPageSync(this.ctx, workspaceId, query, options));
  }

  listWorkspaceMirrorNodePairs(workspaceId: WorkspaceId): Promise<readonly WorkspaceMirrorNodePair[]> {
    return syncToPromise(() => listWorkspaceMirrorNodePairsSync(this.ctx, workspaceId));
  }
}

