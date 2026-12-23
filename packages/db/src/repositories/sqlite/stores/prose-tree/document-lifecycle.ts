import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { asSpaceId, asWorkspaceId, computeGuidanceContentHash, CORE_ENTITY_TYPES, DOCUMENT_KINDS, InkadeError, type DocumentRecord, type EntityType, type SyncEntityType, type UserId, CONTENT_TRUST_TIERS, SYNC_CHANGELOG_OPS } from "@inkade/core";
import { documents, entityLinks, objects, outlineNodes } from "../../../../schema/sqlite.ts";
import {
  requireDocumentSync,
  restoreActiveOutlineNodesFtsSync,
  upsertDocumentSearchIndexSync,
} from "./document-helpers.ts";
import { findActiveDailyRowSync } from "./document-create.ts";
import { hydrateDocumentRowSync } from "./document-hydrate.ts";
import { unbindGuidanceRefsForDocumentSync } from "../../helpers/guidance-unbind.ts";
import {
  deleteObjectRootSync,
  syncObjectRootTitleTrustSync,
  syncObjectRootTrashStateSync,
} from "../../helpers/objects-root.ts";
import {
  addEntityTagsSync,
  assertDocumentSlugAvailableSync,
  chunkIdsForInArray,
  deleteSearchIndexByScopeRootSync,
  nowIso,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import {
  deleteScopeRootChildChecksumsSync,
  recordRestoredEntityChildrenSync,
  recordSyncChangeSync,
} from "../../sync-tracker.ts";

function setTrashedAtSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  trashedAt: string | null,
  trashGeneration: string | null,
  updatedAt: string,
): void {
  ctx.db
    .update(documents)
    .set({ trashedAt, trashGeneration, updatedAt })
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .run();
  syncObjectRootTrashStateSync(
    ctx.db,
    asWorkspaceId(workspaceId),
    "document",
    documentId,
    trashedAt,
    undefined,
    { updatedAt },
  );
  if (trashedAt !== null) {
    // Sync post-trigger attestation columns cleared by `trg_documents_invalidate_guidance_on_trust_drop`.
    const postDoc = ctx.db
      .select({
        ownerAttestedAt: documents.ownerAttestedAt,
        ownerAttestedBy: documents.ownerAttestedBy,
        ownerAttestedHash: documents.ownerAttestedHash,
      })
      .from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
      .get();
    if (postDoc) {
      syncObjectRootTitleTrustSync(
        ctx.db,
        asWorkspaceId(workspaceId),
        CORE_ENTITY_TYPES.byKey.Document,
        documentId,
        {
          ownerAttestedAt: postDoc.ownerAttestedAt,
          ownerAttestedBy: postDoc.ownerAttestedBy,
          ownerAttestedHash: postDoc.ownerAttestedHash,
        },
        updatedAt,
      );
    }
  }
  ctx.sqlite
    .query(
      `UPDATE objects SET trashed_at = ?, updated_at = ?
       WHERE workspace_id = ? AND type_id = 'outline_node'
         AND id IN (SELECT id FROM outline_nodes WHERE document_id = ? AND deleted_at IS NULL)`,
    )
    .run(trashedAt, updatedAt, workspaceId, documentId);
}

/** Trashes a document, dropping it and its outline nodes from search index and FTS. */
export function trashDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): DocumentRecord {
  const current = requireDocumentSync(ctx, workspaceId, documentId);
  const ts = current.trashedAt ?? nowIso();
  const trashGeneration =
    current.trashedAt !== null && current.trashGeneration !== null
      ? current.trashGeneration
      : randomUUID();
  unbindGuidanceRefsForDocumentSync(ctx, workspaceId, documentId, ts);
  setTrashedAtSync(ctx, workspaceId, documentId, ts, trashGeneration, ts);
  deleteSearchIndexByScopeRootSync(ctx.sqlite, documentId);
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: documentId,
      op: SYNC_CHANGELOG_OPS.byKey.Del,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: documentId,
      spaceId: asSpaceId(current.spaceId),
      entitySubtype: current.kind,
      visibility: current.visibility,
      occurredAt: ts,
    },
  ]);
  return hydrateDocumentRowSync(ctx, { ...current, trashedAt: ts, trashGeneration, updatedAt: ts });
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
  if (current.trashedAt !== null) {
    assertDocumentSlugAvailableSync(
      ctx.sqlite,
      workspaceId,
      current.spaceId,
      current.slug,
      documentId,
    );
  }
  const ts = nowIso();
  setTrashedAtSync(ctx, workspaceId, documentId, null, null, ts);
  const restored = { ...current, trashedAt: null, trashGeneration: null, updatedAt: ts };
  upsertDocumentSearchIndexSync(ctx.sqlite, restored, ts);
  restoreActiveOutlineNodesFtsSync(ctx, workspaceId, restored);
  const spaceId = asSpaceId(current.spaceId);
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: documentId,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: documentId,
      spaceId,
      entitySubtype: current.kind,
      visibility: current.visibility,
      occurredAt: ts,
    },
  ]);
  recordRestoredEntityChildrenSync(ctx.sqlite, workspaceId, {
    entityType: CORE_ENTITY_TYPES.byKey.Document,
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
    readonly attestedHash?: string | undefined;
    readonly attestedAt?: string | undefined;
    readonly expectedVersion?: number | undefined;
  },
): DocumentRecord {
  const current = requireDocumentSync(ctx, workspaceId, documentId);
  if (current.trashedAt !== null) {
    throw new InkadeError("VALIDATION_ERROR", `Cannot attest trashed document "${documentId}"`);
  }
  if (current.kind !== DOCUMENT_KINDS.byKey.Article) {
    throw new InkadeError("VALIDATION_ERROR", `Guidance document "${documentId}" must be an article`);
  }
  if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
    throw new InkadeError("VERSION_CONFLICT", `Version mismatch for document "${documentId}": expected ${input.expectedVersion}, actual ${current.version}`, { expectedVersion: input.expectedVersion, actualVersion: current.version });
  }
  const canonicalHash = computeGuidanceContentHash(current.title, current.contentMarkdown);
  if (input.attestedHash !== undefined && input.attestedHash.trim().toLowerCase() !== canonicalHash) {
    throw new InkadeError("VALIDATION_ERROR", "attestedHash must match canonical guidance content hash");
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
      ownerAttestedHash: canonicalHash,
      version: nextVersion,
      updatedAt: ts,
    })
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .run();
  syncObjectRootTitleTrustSync(
    ctx.db,
    asWorkspaceId(workspaceId),
    CORE_ENTITY_TYPES.byKey.Document,
    documentId,
    {
      trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
      ownerAttestedAt: attestedAt,
      ownerAttestedBy: input.attestedBy,
      ownerAttestedHash: canonicalHash,
      version: nextVersion,
    },
    ts,
  );

  const updatedRow: typeof documents.$inferSelect = {
    ...current,
    trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
    ownerAttestedAt: attestedAt,
    ownerAttestedBy: input.attestedBy,
    ownerAttestedHash: canonicalHash,
    version: nextVersion,
    updatedAt: ts,
  };
  upsertDocumentSearchIndexSync(ctx.sqlite, updatedRow, ts);
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: documentId,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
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
        scopeRootType: (link.srcType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex ? "document" : link.srcType) as SyncEntityType,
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

  unbindGuidanceRefsForDocumentSync(ctx, workspaceId, documentId, ts);
  orphanIncomingEntityLinksSync(ctx, workspaceId, "document", [documentId], ts);
  orphanIncomingEntityLinksSync(ctx, workspaceId, "outline_node", childNodeIds, ts);
  recordSyncChangeSync(ctx.sqlite, workspaceId, [{
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entityId: documentId,
    op: SYNC_CHANGELOG_OPS.byKey.Del,
    scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
    scopeRootId: documentId,
    spaceId: asSpaceId(current.spaceId),
    entitySubtype: current.kind,
    visibility: current.visibility,
    occurredAt: ts,
  }]);
  deleteScopeRootChildChecksumsSync(ctx.sqlite, workspaceId, "document", documentId);
  deleteSearchIndexByScopeRootSync(ctx.sqlite, documentId);
  ctx.db
    .delete(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .run();
  for (const chunk of chunkIdsForInArray(childNodeIds)) {
    ctx.db
      .delete(objects)
      .where(
        and(
          eq(objects.workspaceId, workspaceId),
          eq(objects.typeId, "outline_node"),
          inArray(objects.id, chunk),
        ),
      )
      .run();
  }
  deleteObjectRootSync(ctx.db, asWorkspaceId(workspaceId), "document", documentId);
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
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        entityId: documentId,
        op: SYNC_CHANGELOG_OPS.byKey.Put,
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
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
  const tags = addEntityTagsSync(ctx, {
    workspaceId,
    spaceId: doc.spaceId,
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entityId: documentId,
    tags: extraTags,
  });
  if (doc.trashedAt === null) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        entityId: documentId,
        op: SYNC_CHANGELOG_OPS.byKey.Put,
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: documentId,
        spaceId: asSpaceId(doc.spaceId),
        entitySubtype: doc.kind,
        visibility: doc.visibility,
      },
    ]);
  }
  return tags;
}
