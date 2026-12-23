import { asSpaceId, createId, DOCUMENT_KINDS, DOCUMENT_VISIBILITIES, ID_PREFIXES, type UpdateDocumentInput, CORE_ENTITY_TYPES, SYNC_CHANGELOG_OPS } from "@inkade/core";
import { documentRevisions } from "../../../../schema/sqlite.ts";
import type { UpdateDocumentOptions } from "./types.ts";
import { syncDocumentOutgoingLinksSync } from "./document-helpers.ts";
import type { DocumentUpdatePlan } from "./document-update-plan.ts";
import {
  ASYNC_FTS_THRESHOLD_CHARS,
  deletePendingIndexJobSync,
  enqueuePendingIndexJobSync,
  migrateEntitySpaceSync,
  resolveSameSpacePendingLinksSync,
  upsertSearchIndexAndFtsSync,
  upsertSearchIndexOnlySync,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import { pruneDocumentRevisionsSync } from "./revision-helpers.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

function recordUpdateRevisionSync(
  ctx: SqliteRepoContext,
  documentId: string,
  input: UpdateDocumentInput,
  plan: DocumentUpdatePlan,
  options: UpdateDocumentOptions | undefined,
): void {
  if (!plan.shouldRecordRevision) return;
  ctx.db
    .insert(documentRevisions)
    .values({
      id: createId(ID_PREFIXES.revision),
      documentId,
      version: plan.nextVersion,
      contentMarkdown: plan.nextMarkdown,
      changeSummary: input.changeSummary ?? null,
      actorType: plan.actorType,
      actorId: options?.actorId ?? null,
      batchId: options?.batchId ?? null,
      executionMode: options?.executionMode ?? "autonomous",
      reversedByAuditId: null,
      createdAt: plan.ts,
    })
    .run();
  pruneDocumentRevisionsSync(ctx.db, documentId);
}

function syncUpdateLinksSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  plan: DocumentUpdatePlan,
): void {
  if (plan.mdChanged && plan.parsedNext) {
    syncDocumentOutgoingLinksSync(
      ctx,
      workspaceId,
      documentId,
      plan.nextSpaceId,
      null,
      plan.parsedNext.wikilinks,
    );
  }
  if (
    plan.nextTitle !== plan.current.title ||
    plan.nextSlug !== plan.current.slug ||
    plan.nextSpaceId !== plan.current.spaceId
  ) {
    resolveSameSpacePendingLinksSync(ctx.sqlite, workspaceId, {
      id: documentId,
      spaceId: plan.nextSpaceId,
      slug: plan.nextSlug,
      title: plan.nextTitle,
    });
  }
}

function migrateDocumentSpaceSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  nextSpaceId: string,
  occurredAt: string,
): void {
  const spaceId = asSpaceId(nextSpaceId);
  migrateEntitySpaceSync(ctx, workspaceId, "document", [documentId], spaceId, occurredAt);
  const nodeIds = ctx.sqlite
    .query<{ id: string }, [string]>("SELECT id FROM outline_nodes WHERE document_id = ?")
    .all(documentId)
    .map((r) => r.id);
  if (nodeIds.length > 0) {
    migrateEntitySpaceSync(ctx, workspaceId, "outline_node", nodeIds, spaceId, occurredAt);
  }
}

function syncUpdateFtsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  plan: DocumentUpdatePlan,
  options: UpdateDocumentOptions | undefined,
): void {
  if (plan.current.trashedAt !== null) return;
  const entityKey = `doc:${documentId}`;
  if (plan.current.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) {
    deletePendingIndexJobSync(ctx.sqlite, entityKey);
    return;
  }
  const isOutline = plan.current.kind === DOCUMENT_KINDS.byKey.Outline;
  const body = isOutline ? "" : plan.nextText;
  const trustTier = options?.trustTier ?? plan.current.trustTier;
  if (!isOutline && body.length >= ASYNC_FTS_THRESHOLD_CHARS) {
    upsertSearchIndexOnlySync(ctx.sqlite, {
      entityKey,
      workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entitySubtype: plan.current.kind,
      entityId: documentId,
      scopeRootId: documentId,
      spaceId: plan.nextSpaceId,
      trustTier,
      trashedAt: null,
      updatedAt: plan.ts,
    });
    enqueuePendingIndexJobSync(ctx.sqlite, {
      entityKey,
      workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: documentId,
      scopeRootId: documentId,
      spaceId: plan.nextSpaceId,
      targetVersion: plan.nextVersion,
      trashedAt: null,
      updatedAt: plan.ts,
      nextRetryAt: plan.ts,
    });
    return;
  }
  upsertSearchIndexAndFtsSync(ctx.sqlite, {
    entityKey,
    workspaceId,
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entitySubtype: plan.current.kind,
    entityId: documentId,
    scopeRootId: documentId,
    spaceId: plan.nextSpaceId,
    trustTier,
    trashedAt: null,
    updatedAt: plan.ts,
    title: plan.nextTitle,
    body,
  });
}

function recordUpdateSyncChangeSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  plan: DocumentUpdatePlan,
): void {
  if (plan.current.trashedAt !== null) return;
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: documentId,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: documentId,
      spaceId: asSpaceId(plan.nextSpaceId),
      entitySubtype: plan.current.kind,
      visibility: plan.current.visibility,
      occurredAt: plan.ts,
    },
  ]);
}

/** Runs every post-write side effect (revision, links, FTS, changelog) in order. */
export function applyDocumentUpdateEffectsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  input: UpdateDocumentInput,
  plan: DocumentUpdatePlan,
  options: UpdateDocumentOptions | undefined,
  _savedTags: readonly string[],
): void {
  recordUpdateRevisionSync(ctx, documentId, input, plan, options);
  syncUpdateLinksSync(ctx, workspaceId, documentId, plan);
  if (plan.nextSpaceId !== plan.current.spaceId) {
    migrateDocumentSpaceSync(ctx, workspaceId, documentId, plan.nextSpaceId, plan.ts);
  }
  syncUpdateFtsSync(ctx, workspaceId, documentId, plan, options);
  recordUpdateSyncChangeSync(ctx, workspaceId, documentId, plan);
}
