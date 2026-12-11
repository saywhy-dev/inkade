import { and, eq } from "drizzle-orm";
import { asSpaceId, asWorkspaceId, createId, ID_PREFIXES, type UpdateDocumentInput } from "@inkade/core";
import { documentRevisions, entityTags } from "../../schema/sqlite.ts";
import type { UpdateDocumentOptions } from "../ports/document.port.ts";
import { syncDocumentOutgoingLinksSync } from "./document-helpers.ts";
import type { DocumentUpdatePlan } from "./document-repo-update-plan.ts";
import { updateEntityRootSpaceSync } from "./entity-root.repo.ts";
import {
  resolveSameSpacePendingLinksSync,
  upsertSearchIndexAndFtsSync,
  type SqliteRepoContext,
} from "./helpers/index.ts";
import { pruneDocumentRevisionsSync } from "./revision-helpers.ts";
import {
  recordSyncChangeSync,
  updateEntityChildrenSpaceInChecksumsSync,
} from "./sync-tracker.ts";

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
): void {
  const spaceId = asSpaceId(nextSpaceId);
  updateEntityRootSpaceSync(ctx.db, asWorkspaceId(workspaceId), "document", documentId, spaceId);
  ctx.db
    .update(entityTags)
    .set({ spaceId })
    .where(
      and(
        eq(entityTags.workspaceId, workspaceId),
        eq(entityTags.entityType, "document"),
        eq(entityTags.entityId, documentId),
      ),
    )
    .run();
  ctx.sqlite
    .query(
      `UPDATE entity_roots SET space_id = ?
       WHERE workspace_id = ? AND entity_type = 'outline_node'
         AND entity_id IN (SELECT id FROM outline_nodes WHERE document_id = ?)`,
    )
    .run(nextSpaceId, workspaceId, documentId);
  ctx.sqlite
    .query("UPDATE search_index SET space_id = ? WHERE workspace_id = ? AND scope_root_id = ?")
    .run(nextSpaceId, workspaceId, documentId);
  ctx.sqlite
    .query("UPDATE search_fts SET space_id = ? WHERE workspace_id = ? AND scope_root_id = ?")
    .run(nextSpaceId, workspaceId, documentId);
  updateEntityChildrenSpaceInChecksumsSync(ctx.sqlite, workspaceId, "document", documentId, spaceId);
}

function syncUpdateFtsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  plan: DocumentUpdatePlan,
  options: UpdateDocumentOptions | undefined,
): void {
  if (plan.current.trashedAt !== null) return;
  upsertSearchIndexAndFtsSync(ctx.sqlite, {
    entityKey: `doc:${documentId}`,
    workspaceId,
    entityType: "document",
    entitySubtype: plan.current.kind,
    entityId: documentId,
    scopeRootId: documentId,
    spaceId: plan.nextSpaceId,
    trustTier: options?.trustTier ?? plan.current.trustTier,
    trashedAt: null,
    updatedAt: plan.ts,
    title: plan.nextTitle,
    body: plan.nextText,
  });
  if (plan.nextSpaceId !== plan.current.spaceId) {
    migrateDocumentSpaceSync(ctx, workspaceId, documentId, plan.nextSpaceId);
  }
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
      entityType: "document",
      entityId: documentId,
      op: "put",
      scopeRootType: "document",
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
  syncUpdateFtsSync(ctx, workspaceId, documentId, plan, options);
  recordUpdateSyncChangeSync(ctx, workspaceId, documentId, plan);
}
