import { createId, ID_PREFIXES, type UpdateDocumentInput } from "@inkade/core";
import { documentRevisions } from "../../schema/sqlite.ts";
import type { UpdateDocumentOptions } from "../ports/document.port.ts";
import {
  resolvePendingIncomingLinksSync,
  upsertFtsEntrySync,
  type SqliteRepoContext,
} from "./helpers.ts";
import { syncDocumentOutgoingLinksSync } from "./document-helpers.ts";
import type { DocumentUpdatePlan } from "./document-repo-update-plan.ts";
import {
  recordSyncChangeSync,
  updateDocumentChildrenSpaceInChecksumsSync,
} from "./sync-tracker.ts";
import { pruneDocumentRevisionsSync } from "./revision-helpers.ts";
import {
  syncDocumentTasksForDocumentSync,
  updateDocumentTasksMetadataSync,
} from "./task-sync-helpers.ts";

/** Writes the Markdown revision snapshot (only when the content actually changed). */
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

/** Keeps outgoing wikilinks + pending incoming links consistent with the new title/slug. */
function syncUpdateLinksSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  plan: DocumentUpdatePlan,
): void {
  if (plan.mdChanged && plan.parsedNext) {
    syncDocumentOutgoingLinksSync(ctx, workspaceId, documentId, null, plan.parsedNext.wikilinks);
  }
  if (plan.nextTitle !== plan.current.title || plan.nextSlug !== plan.current.slug) {
    resolvePendingIncomingLinksSync(ctx.sqlite, workspaceId, {
      id: documentId,
      slug: plan.nextSlug,
      title: plan.nextTitle,
    });
  }
}

/** Re-points outline-node FTS rows and dependent checksums at the document's new space. */
function migrateDocumentSpaceSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  nextSpaceId: string,
): void {
  ctx.sqlite
    .query(
      "UPDATE search_fts SET space_id = ? WHERE document_id = ? AND entity_type = 'outline_node'",
    )
    .run(nextSpaceId, documentId);
  updateDocumentChildrenSpaceInChecksumsSync(ctx.sqlite, workspaceId, documentId, nextSpaceId);
}

/** Refreshes the FTS document row and, when the space moved, every dependent row too. */
function syncUpdateFtsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  plan: DocumentUpdatePlan,
): void {
  if (plan.current.trashedAt !== null) return;
  upsertFtsEntrySync(ctx.sqlite, {
    entityKey: `doc:${documentId}`,
    workspaceId,
    entityType: "document",
    documentId,
    nodeId: null,
    spaceId: plan.nextSpaceId,
    kind: plan.current.kind,
    title: plan.nextTitle,
    body: plan.nextText,
  });
  if (plan.nextSpaceId !== plan.current.spaceId) {
    migrateDocumentSpaceSync(ctx, workspaceId, documentId, plan.nextSpaceId);
  }
}

/** Mirrors Markdown / tag / space changes onto derived task rows. */
function syncUpdateTasksSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  input: UpdateDocumentInput,
  plan: DocumentUpdatePlan,
  savedTags: readonly string[],
): void {
  if (!(plan.mdChanged || input.tags !== undefined || input.spaceId !== undefined)) return;
  if (plan.current.kind === "outline" && !plan.mdChanged) {
    updateDocumentTasksMetadataSync(ctx, documentId, {
      ...(input.spaceId !== undefined ? { spaceId: plan.nextSpaceId } : {}),
      ...(input.tags !== undefined ? { tagsJson: JSON.stringify(savedTags) } : {}),
    });
    return;
  }
  syncDocumentTasksForDocumentSync(ctx, workspaceId, documentId);
}

/** Emits the changelog entry that drives downstream replica pulls. */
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
      documentId,
      spaceId: plan.nextSpaceId,
      kind: plan.current.kind,
      visibility: plan.current.visibility,
      occurredAt: plan.ts,
    },
  ]);
}

/** Runs every post-write side effect (revision, links, FTS, tasks, changelog) in order. */
export function applyDocumentUpdateEffectsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  input: UpdateDocumentInput,
  plan: DocumentUpdatePlan,
  options: UpdateDocumentOptions | undefined,
  savedTags: readonly string[],
): void {
  recordUpdateRevisionSync(ctx, documentId, input, plan, options);
  syncUpdateLinksSync(ctx, workspaceId, documentId, plan);
  syncUpdateFtsSync(ctx, workspaceId, documentId, plan);
  syncUpdateTasksSync(ctx, workspaceId, documentId, input, plan, savedTags);
  recordUpdateSyncChangeSync(ctx, workspaceId, documentId, plan);
}
