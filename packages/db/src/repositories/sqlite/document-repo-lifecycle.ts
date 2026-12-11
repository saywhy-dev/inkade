import { and, eq, inArray, sql } from "drizzle-orm";
import { asSpaceId, asWorkspaceId, InkadeError, type DocumentRecord, type EntityType, type UserId } from "@inkade/core";
import { documents, entityLinks, entityRoots, outlineNodes } from "../../schema/sqlite.ts";
import { requireDocumentSync, restoreActiveOutlineNodesFtsSync } from "./document-helpers.ts";
import { findActiveDailyRowSync } from "./document-repo-create.ts";
import { hydrateDocumentRowSync } from "./document-repo-hydrate.ts";
import { deleteEntityRootSync, markEntityRootTrashedSync } from "./entity-root.repo.ts";
import {
  addEntityTagsSync,
  chunkIdsForInArray,
  deleteSearchIndexByScopeRootSync,
  nowIso,
  upsertSearchIndexAndFtsSync,
  type SqliteRepoContext,
} from "./helpers/index.ts";
import {
  deleteScopeRootChildChecksumsSync,
  recordRestoredEntityChildrenSync,
  recordSyncChangeSync,
} from "./sync-tracker.ts";

function setTrashedAtSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  trashedAt: string | null,
  updatedAt: string,
): void {
  ctx.db
    .update(documents)
    .set({ trashedAt, updatedAt })
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .run();
  markEntityRootTrashedSync(ctx.db, asWorkspaceId(workspaceId), "document", documentId, trashedAt);
  ctx.sqlite
    .query(
      `UPDATE entity_roots SET trashed_at = ?
       WHERE workspace_id = ? AND entity_type = 'outline_node'
         AND entity_id IN (SELECT id FROM outline_nodes WHERE document_id = ? AND deleted_at IS NULL)`,
    )
    .run(trashedAt, workspaceId, documentId);
}

/** Trashes a document, dropping it and its outline nodes from search index and FTS. */
export function trashDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): DocumentRecord {
  const current = requireDocumentSync(ctx, workspaceId, documentId);
  const ts = current.trashedAt ?? nowIso();
  setTrashedAtSync(ctx, workspaceId, documentId, ts, ts);
  deleteSearchIndexByScopeRootSync(ctx.sqlite, documentId);
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: "document",
      entityId: documentId,
      op: "del",
      scopeRootType: "document",
      scopeRootId: documentId,
      spaceId: asSpaceId(current.spaceId),
      entitySubtype: current.kind,
      visibility: current.visibility,
      occurredAt: ts,
    },
  ]);
  return hydrateDocumentRowSync(ctx, { ...current, trashedAt: ts, updatedAt: ts });
}

function assertDailyDateRestorable(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  current: typeof documents.$inferSelect,
): void {
  if (current.dailyDate === null || current.trashedAt === null) return;
  const colliding = findActiveDailyRowSync(ctx, workspaceId, current.dailyDate);
  if (colliding && colliding.id !== documentId) {
    throw new InkadeError(
      "CONFLICT",
      `An active daily outline for "${current.dailyDate}" already exists`,
    );
  }
}

/** Restores a trashed document, re-indexing the document and its active outline nodes. */
export function restoreDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): DocumentRecord {
  const current = requireDocumentSync(ctx, workspaceId, documentId);
  assertDailyDateRestorable(ctx, workspaceId, documentId, current);
  const ts = nowIso();
  setTrashedAtSync(ctx, workspaceId, documentId, null, ts);
  const restored = { ...current, trashedAt: null, updatedAt: ts };
  upsertSearchIndexAndFtsSync(ctx.sqlite, {
    entityKey: `doc:${documentId}`,
    workspaceId,
    entityType: "document",
    entitySubtype: current.kind,
    entityId: documentId,
    scopeRootId: documentId,
    spaceId: current.spaceId,
    trustTier: current.trustTier,
    trashedAt: null,
    updatedAt: ts,
    title: current.title,
    body: current.contentText,
  });
  restoreActiveOutlineNodesFtsSync(ctx, workspaceId, restored);
  const spaceId = asSpaceId(current.spaceId);
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: "document",
      entityId: documentId,
      op: "put",
      scopeRootType: "document",
      scopeRootId: documentId,
      spaceId,
      entitySubtype: current.kind,
      visibility: current.visibility,
      occurredAt: ts,
    },
  ]);
  recordRestoredEntityChildrenSync(ctx.sqlite, workspaceId, {
    entityType: "document",
    entityId: documentId,
    spaceId,
    entitySubtype: current.kind,
    visibility: current.visibility,
  });
  return hydrateDocumentRowSync(ctx, restored);
}

/** Records human owner attestation hash and promotes the document to `owner_authored`. */
export function attestDocumentOwnerSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  input: {
    readonly attestedBy: UserId;
    readonly attestedHash: string;
    readonly attestedAt?: string | undefined;
    readonly expectedVersion?: number | undefined;
  },
): DocumentRecord {
  const current = requireDocumentSync(ctx, workspaceId, documentId);
  if (current.trashedAt !== null) {
    throw new InkadeError("VALIDATION_ERROR", `Cannot attest trashed document "${documentId}"`);
  }
  if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
    throw new InkadeError(
      "VERSION_CONFLICT",
      `Version mismatch for document "${documentId}": expected ${input.expectedVersion}, actual ${current.version}`,
      { expectedVersion: input.expectedVersion, actualVersion: current.version },
    );
  }
  const cleanHash = input.attestedHash.trim();
  if (!cleanHash) {
    throw new InkadeError("VALIDATION_ERROR", "attestedHash must be non-empty");
  }
  const ts = nowIso();
  const attestedAt = input.attestedAt ?? ts;
  const nextVersion = current.version + 1;
  ctx.db
    .update(documents)
    .set({
      trustTier: "owner_authored",
      ownerAttestedAt: attestedAt,
      ownerAttestedBy: input.attestedBy,
      ownerAttestedHash: cleanHash,
      version: nextVersion,
      updatedAt: ts,
    })
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .run();

  const updatedRow: typeof documents.$inferSelect = {
    ...current,
    trustTier: "owner_authored",
    ownerAttestedAt: attestedAt,
    ownerAttestedBy: input.attestedBy,
    ownerAttestedHash: cleanHash,
    version: nextVersion,
    updatedAt: ts,
  };
  upsertSearchIndexAndFtsSync(ctx.sqlite, {
    entityKey: `doc:${documentId}`,
    workspaceId,
    entityType: "document",
    entitySubtype: current.kind,
    entityId: documentId,
    scopeRootId: documentId,
    spaceId: current.spaceId,
    trustTier: "owner_authored",
    trashedAt: null,
    updatedAt: ts,
    title: current.title,
    body: current.contentText,
  });
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: "document",
      entityId: documentId,
      op: "put",
      scopeRootType: "document",
      scopeRootId: documentId,
      spaceId: asSpaceId(current.spaceId),
      entitySubtype: current.kind,
      visibility: current.visibility,
      occurredAt: ts,
    },
  ]);
  return hydrateDocumentRowSync(ctx, updatedRow);
}

export function orphanIncomingEntityLinksSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  dstType: EntityType,
  dstIds: readonly string[],
  ts: string,
): void {
  if (dstIds.length === 0) return;
  for (const chunk of chunkIdsForInArray(dstIds)) {
    const incoming = ctx.db
      .select({
        id: entityLinks.id,
        srcType: entityLinks.srcType,
        srcId: entityLinks.srcId,
        srcSpaceId: entityLinks.srcSpaceId,
        relationKind: entityLinks.relationKind,
      })
      .from(entityLinks)
      .where(
        and(
          eq(entityLinks.workspaceId, workspaceId),
          eq(entityLinks.dstType, dstType),
          inArray(entityLinks.dstId, chunk),
        ),
      )
      .all();
    if (incoming.length === 0) continue;

    ctx.db
      .update(entityLinks)
      .set({
        dstId: null,
        dstSpaceId: null,
        reanchorStatus: "orphaned",
        version: sql`${entityLinks.version} + 1`,
        updatedAt: ts,
      })
      .where(
        and(
          eq(entityLinks.workspaceId, workspaceId),
          eq(entityLinks.dstType, dstType),
          inArray(entityLinks.dstId, chunk),
        ),
      )
      .run();

    recordSyncChangeSync(
      ctx.sqlite,
      workspaceId,
      incoming.map((link) => ({
        entityType: "entity_link" as const,
        entityId: link.id,
        op: "put" as const,
        scopeRootType: link.srcType === "entity_property_index" ? ("document" as const) : link.srcType,
        scopeRootId: link.srcId,
        spaceId: asSpaceId(link.srcSpaceId),
        entitySubtype: link.relationKind,
        occurredAt: ts,
      })),
      ts,
    );
  }
}

/** Permanently deletes a document and its child entity roots + search entries. */
export function hardDeleteDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): void {
  const current = requireDocumentSync(ctx, workspaceId, documentId);
  const childNodeIds = ctx.db
    .select({ id: outlineNodes.id })
    .from(outlineNodes)
    .where(eq(outlineNodes.documentId, documentId))
    .all()
    .map((r) => r.id);
  const ts = nowIso();

  orphanIncomingEntityLinksSync(ctx, workspaceId, "document", [documentId], ts);
  orphanIncomingEntityLinksSync(ctx, workspaceId, "outline_node", childNodeIds, ts);
  deleteScopeRootChildChecksumsSync(ctx.sqlite, workspaceId, "document", documentId);
  deleteSearchIndexByScopeRootSync(ctx.sqlite, documentId);
  ctx.db
    .delete(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .run();
  for (const chunk of chunkIdsForInArray(childNodeIds)) {
    ctx.db
      .delete(entityRoots)
      .where(
        and(
          eq(entityRoots.workspaceId, workspaceId),
          eq(entityRoots.entityType, "outline_node"),
          inArray(entityRoots.entityId, chunk),
        ),
      )
      .run();
  }
  deleteEntityRootSync(ctx.db, asWorkspaceId(workspaceId), "document", documentId);

  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: "document",
      entityId: documentId,
      op: "del",
      scopeRootType: "document",
      scopeRootId: documentId,
      spaceId: asSpaceId(current.spaceId),
      entitySubtype: current.kind,
      visibility: current.visibility,
    },
  ]);
}

/** Sets the agent-update badge, emitting a changelog entry only for live documents. */
export function setDocumentUnreadAgentUpdateSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  unread: boolean,
): DocumentRecord {
  const current = requireDocumentSync(ctx, workspaceId, documentId);
  ctx.db
    .update(documents)
    .set({ unreadAgentUpdate: unread })
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .run();
  if (current.trashedAt === null) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: "document",
        entityId: documentId,
        op: "put",
        scopeRootType: "document",
        scopeRootId: documentId,
        spaceId: asSpaceId(current.spaceId),
        entitySubtype: current.kind,
        visibility: current.visibility,
      },
    ]);
  }
  return hydrateDocumentRowSync(ctx, { ...current, unreadAgentUpdate: unread });
}

/** Appends tags via polymorphic `entity_tags` and emits a changelog entry when active. */
export function addDocumentTagsToDocSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  extraTags: readonly string[],
): readonly string[] {
  const doc = requireDocumentSync(ctx, workspaceId, documentId);
  const tags = addEntityTagsSync(ctx.db, {
    workspaceId,
    spaceId: doc.spaceId,
    entityType: "document",
    entityId: documentId,
    tags: extraTags,
  });
  if (doc.trashedAt === null) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: "document",
        entityId: documentId,
        op: "put",
        scopeRootType: "document",
        scopeRootId: documentId,
        spaceId: asSpaceId(doc.spaceId),
        entitySubtype: doc.kind,
        visibility: doc.visibility,
      },
    ]);
  }
  return tags;
}
