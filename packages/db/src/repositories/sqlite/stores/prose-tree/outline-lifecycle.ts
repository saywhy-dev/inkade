import { and, eq, inArray, isNull } from "drizzle-orm";
import { asSpaceId, asWorkspaceId, DOCUMENT_KINDS, InkadeError, type OutlineNode, CORE_ENTITY_TYPES, SYNC_CHANGELOG_OPS } from "@inkade/core";
import {
  adeThreadBindings,
  documents,
  entityLinks,
  outlineNodes,
} from "../../../../schema/sqlite.ts";
import type { OutlineNodeMutationOptions } from "./types.ts";
import { syncObjectRootTrashStateSync, upsertObjectRootSync } from "../../helpers/objects-root.ts";
import {
  chunkIdsForInArray,
  deleteEntitySearchIndexSync,
  nowIso,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import { mapOutlineNodeRow } from "../../mappers/documents.ts";
import {
  collectOutlineSubtreeIdsSync,
  recordOutlineOrTouchDocSync,
  requireActiveDocSync,
  requireActiveNodeSync,
} from "./outline-helpers.ts";
import { ensureOutlineBaselineRevisionSync } from "./revision-helpers.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

/**
 * Tracks mirror links unbound during soft-delete so revision restore within the
 * same process can re-attach them cleanly.
 */
export class UnboundMirrorTracker {
  private static readonly MAX_ENTRIES = 10_000;
  private readonly links = new Map<string, Set<string>>();

  remember(sourceNodeId: string, mirrorNodeId: string): void {
    if (this.links.size >= UnboundMirrorTracker.MAX_ENTRIES) {
      const oldest = this.links.keys().next().value;
      if (oldest !== undefined) this.links.delete(oldest);
    }
    const pending = this.links.get(sourceNodeId) ?? new Set<string>();
    pending.add(mirrorNodeId);
    this.links.set(sourceNodeId, pending);
  }

  reattachSync(ctx: SqliteRepoContext, sourceNodeId: string, ts: string): (() => void) | null {
    const pending = this.links.get(sourceNodeId);
    if (!pending) return null;
    for (const mirrorNodeId of pending) {
      ctx.db
        .update(outlineNodes)
        .set({ mirrorOfNodeId: sourceNodeId, updatedAt: ts })
        .where(
          and(
            eq(outlineNodes.id, mirrorNodeId),
            isNull(outlineNodes.deletedAt),
            isNull(outlineNodes.mirrorOfNodeId),
          ),
        )
        .run();
    }
    return () => {
      this.links.delete(sourceNodeId);
    };
  }
}

export function softDeleteOutlineNodeSync(
  ctx: SqliteRepoContext,
  mirrors: UnboundMirrorTracker,
  workspaceId: string,
  documentId: string,
  nodeId: string,
  options?: OutlineNodeMutationOptions,
): readonly OutlineNode[] {
  const doc = requireActiveDocSync(ctx, workspaceId, documentId);
  const allNodes = ctx.db
    .select()
    .from(outlineNodes)
    .where(and(eq(outlineNodes.documentId, documentId), isNull(outlineNodes.deletedAt)))
    .all();
  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
  if (!nodeMap.has(nodeId)) {
    throw new InkadeError("NOT_FOUND", `Outline node "${nodeId}" not found`);
  }

  const subtreeIds = collectOutlineSubtreeIdsSync(allNodes, nodeId);
  const ts = options?.timestamp ?? nowIso();
  const shouldRecordRevision = options?.recordRevision !== false;
  if (shouldRecordRevision && doc.kind === DOCUMENT_KINDS.byKey.Outline) {
    ensureOutlineBaselineRevisionSync(ctx.db, doc, ts);
  }
  for (const chunk of chunkIdsForInArray(subtreeIds)) {
    ctx.db
      .update(outlineNodes)
      .set({ deletedAt: ts, updatedAt: ts })
      .where(inArray(outlineNodes.id, chunk))
      .run();
  }

  const pendingUnbinds: Array<{ sourceNodeId: string; mirrorNodeId: string }> = [];
  for (const chunk of chunkIdsForInArray(subtreeIds)) {
    const affected = ctx.db
      .select({ id: outlineNodes.id, mirrorOfNodeId: outlineNodes.mirrorOfNodeId })
      .from(outlineNodes)
      .where(and(inArray(outlineNodes.mirrorOfNodeId, chunk), isNull(outlineNodes.deletedAt)))
      .all();
    if (affected.length === 0) continue;
    const affectedIds: string[] = [];
    for (const row of affected) {
      affectedIds.push(row.id);
      if (row.mirrorOfNodeId) {
        pendingUnbinds.push({ sourceNodeId: row.mirrorOfNodeId, mirrorNodeId: row.id });
      }
    }
    for (const idChunk of chunkIdsForInArray(affectedIds)) {
      ctx.db
        .update(outlineNodes)
        .set({ mirrorOfNodeId: null, updatedAt: ts })
        .where(inArray(outlineNodes.id, idChunk))
        .run();
    }
  }
  for (const id of subtreeIds) {
    deleteEntitySearchIndexSync(ctx.sqlite, "outline_node", id);
    syncObjectRootTrashStateSync(
      ctx.db,
      asWorkspaceId(workspaceId),
      "outline_node",
      id,
      ts,
      undefined,
      { updatedAt: ts },
    );
    ctx.db
      .delete(entityLinks)
      .where(
        and(
          eq(entityLinks.workspaceId, workspaceId),
          eq(entityLinks.srcType, "outline_node"),
          eq(entityLinks.srcId, id),
        ),
      )
      .run();
  }
  if (shouldRecordRevision) {
    recordOutlineOrTouchDocSync(
      ctx,
      doc,
      options?.actorType ?? "human",
      options?.actorId ?? null,
      `Deleted outline subtree (${subtreeIds.length} nodes)`,
      ts,
      options?.actorType !== undefined,
      { batchId: options?.batchId, executionMode: options?.executionMode },
    );
  }
  for (const entry of pendingUnbinds) {
    mirrors.remember(entry.sourceNodeId, entry.mirrorNodeId);
  }

  const preserveBindingIds = options?.preserveBindingNodeIds;
  const bindingDetachNodeIds = preserveBindingIds
    ? subtreeIds.filter((id) => !preserveBindingIds.has(id))
    : subtreeIds;
  const unboundBindingIds: string[] = [];
  for (const chunk of chunkIdsForInArray(bindingDetachNodeIds)) {
    const affected = ctx.db
      .select({ id: adeThreadBindings.id })
      .from(adeThreadBindings)
      .where(
        and(
          eq(adeThreadBindings.workspaceId, workspaceId),
          eq(adeThreadBindings.targetType, "outline_node"),
          inArray(adeThreadBindings.targetId, chunk),
        ),
      )
      .all();
    if (affected.length === 0) continue;
    for (const row of affected) unboundBindingIds.push(row.id);
    // Re-target soft-deleted node bindings back to the parent document root so FK remains valid.
    ctx.db
      .update(adeThreadBindings)
      .set({
        targetType: "document",
        targetId: doc.id,
        spaceId: doc.spaceId,
        lastSyncedAt: ts,
      })
      .where(
        and(
          eq(adeThreadBindings.workspaceId, workspaceId),
          eq(adeThreadBindings.targetType, "outline_node"),
          inArray(adeThreadBindings.targetId, chunk),
        ),
      )
      .run();
  }

  const spaceId = asSpaceId(doc.spaceId);
  recordSyncChangeSync(
    ctx.sqlite,
    workspaceId,
    subtreeIds.map((id) => ({
      entityType: "outline_node" as const,
      entityId: id,
      op: "del" as const,
      scopeRootType: "document" as const,
      scopeRootId: doc.id,
      spaceId,
      entitySubtype: doc.kind,
      visibility: doc.visibility,
      occurredAt: ts,
    })),
  );
  if (unboundBindingIds.length > 0) {
    recordSyncChangeSync(
      ctx.sqlite,
      workspaceId,
      unboundBindingIds.map((id) => ({
        entityType: "thread_binding" as const,
        entityId: id,
        op: "put" as const,
        scopeRootType: "document" as const,
        scopeRootId: doc.id,
        spaceId,
        entitySubtype: doc.kind,
        visibility: doc.visibility,
        occurredAt: ts,
      })),
    );
  }
  return subtreeIds
    .map((id) => nodeMap.get(id))
    .filter((n): n is typeof outlineNodes.$inferSelect => n !== undefined)
    .map((n) => mapOutlineNodeRow({ ...n, deletedAt: ts, updatedAt: ts }));
}

export function upsertOutlineNodeFromSnapshotSync(
  ctx: SqliteRepoContext,
  mirrors: UnboundMirrorTracker,
  documentId: string,
  snap: OutlineNode,
  computed: {
    readonly contentText: string;
    readonly noteMarkdown: string;
    readonly noteText: string;
    readonly updatedAt: string;
  },
): void {
  const existing = ctx.db
    .select({ id: outlineNodes.id })
    .from(outlineNodes)
    .where(and(eq(outlineNodes.documentId, documentId), eq(outlineNodes.id, snap.id)))
    .get();
  const baseFields = {
    parentNodeId: snap.parentNodeId,
    orderKey: snap.orderKey,
    contentMarkdown: snap.contentMarkdown,
    contentText: computed.contentText,
    noteMarkdown: computed.noteMarkdown,
    noteText: computed.noteText,
    checked: snap.checked,
    collapsed: snap.collapsed,
    sourceBindingId: snap.sourceBindingId,
    mirrorOfNodeId: snap.mirrorOfNodeId ?? null,
    rolledOverToDocId: snap.rolledOverToDocId ?? null,
    embeddedEntityType: snap.embeddedEntity?.entityType ?? null,
    embeddedEntityId: snap.embeddedEntity?.entityId ?? null,
    deletedAt: null,
    updatedAt: computed.updatedAt,
  };
  const docRow = ctx.db
    .select({
      id: documents.id,
      workspaceId: documents.workspaceId,
      spaceId: documents.spaceId,
      kind: documents.kind,
      visibility: documents.visibility,
      trashedAt: documents.trashedAt,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .get();
  if (docRow) {
    upsertObjectRootSync(ctx.db, {
      workspaceId: asWorkspaceId(docRow.workspaceId),
      entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      entityId: snap.id,
      spaceId: asSpaceId(docRow.spaceId),
      trashedAt: docRow.trashedAt,
      createdAt: snap.createdAt || computed.updatedAt,
      updatedAt: computed.updatedAt,
    });
  }
  if (existing) {
    ctx.db.update(outlineNodes).set(baseFields).where(eq(outlineNodes.id, snap.id)).run();
  } else {
    ctx.db
      .insert(outlineNodes)
      .values({
        ...baseFields,
        id: snap.id,
        documentId,
        authorType: snap.authorType,
        authorId: snap.authorId,
        createdAt: snap.createdAt || computed.updatedAt,
      })
      .run();
  }
  const clearReattachedMirrors = mirrors.reattachSync(ctx, snap.id, computed.updatedAt);
  if (docRow) {
    requireActiveNodeSync(ctx, documentId, snap.id);
    if (docRow.trashedAt === null) {
      recordSyncChangeSync(ctx.sqlite, docRow.workspaceId, [
        {
          entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
          entityId: snap.id,
          op: SYNC_CHANGELOG_OPS.byKey.Put,
          scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
          scopeRootId: docRow.id,
          spaceId: asSpaceId(docRow.spaceId),
          entitySubtype: docRow.kind,
          visibility: docRow.visibility,
          occurredAt: computed.updatedAt,
        },
      ]);
    }
  }
  clearReattachedMirrors?.();
}
