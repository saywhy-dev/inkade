import { and, eq } from "drizzle-orm";
import { InkadeError, type DocumentRecord } from "@inkade/core";
import { documents } from "../../schema/sqlite.ts";
import {
  requireDocumentSync,
  restoreActiveOutlineNodesFtsSync,
} from "./document-helpers.ts";
import {
  addDocumentTagsSync,
  deleteDocumentFtsSync,
  nowIso,
  upsertFtsEntrySync,
  type SqliteRepoContext,
} from "./helpers.ts";
import { hydrateDocumentRowSync } from "./document-repo-hydrate.ts";
import { findActiveDailyRowSync } from "./document-repo-create.ts";
import { recordRestoredDocumentChildrenSync, recordSyncChangeSync } from "./sync-tracker.ts";
import { deleteDocumentTasksSync, syncDocumentTasksForDocumentSync } from "./task-sync-helpers.ts";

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
}

/** Trashes a document, dropping it (and its outline nodes / tasks) from FTS. */
export function trashDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): DocumentRecord {
  const current = requireDocumentSync(ctx, workspaceId, documentId);
  const ts = current.trashedAt ?? nowIso();
  setTrashedAtSync(ctx, workspaceId, documentId, ts, ts);
  deleteDocumentFtsSync(ctx.sqlite, documentId);
  deleteDocumentTasksSync(ctx, documentId);
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: "document",
      entityId: documentId,
      op: "del",
      documentId,
      spaceId: current.spaceId,
      kind: current.kind,
      visibility: current.visibility,
      occurredAt: ts,
    },
  ]);
  return hydrateDocumentRowSync(ctx, { ...current, trashedAt: ts, updatedAt: ts });
}

/** Rejects restoring a daily outline when another active one took its date meanwhile. */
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
  upsertFtsEntrySync(ctx.sqlite, {
    entityKey: `doc:${documentId}`,
    workspaceId,
    entityType: "document",
    documentId,
    nodeId: null,
    spaceId: current.spaceId,
    kind: current.kind,
    title: current.title,
    body: current.contentText,
  });
  restoreActiveOutlineNodesFtsSync(ctx, workspaceId, current);
  syncDocumentTasksForDocumentSync(ctx, workspaceId, documentId);
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: "document",
      entityId: documentId,
      op: "put",
      documentId,
      spaceId: current.spaceId,
      kind: current.kind,
      visibility: current.visibility,
      occurredAt: ts,
    },
  ]);
  recordRestoredDocumentChildrenSync(ctx.sqlite, workspaceId, current, ts);
  return hydrateDocumentRowSync(ctx, { ...current, trashedAt: null, updatedAt: ts });
}

/** Permanently deletes a document row (dependent tables cascade / null out). */
export function hardDeleteDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): void {
  const current = requireDocumentSync(ctx, workspaceId, documentId);
  deleteDocumentFtsSync(ctx.sqlite, documentId);
  ctx.db
    .delete(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .run();
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: "document",
      entityId: documentId,
      op: "del",
      documentId,
      spaceId: current.spaceId,
      kind: current.kind,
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
        documentId,
        spaceId: current.spaceId,
        kind: current.kind,
        visibility: current.visibility,
      },
    ]);
  }
  return hydrateDocumentRowSync(ctx, { ...current, unreadAgentUpdate: unread });
}

/** Appends tags and emits a changelog entry for the (possibly cross-workspace) document. */
export function addDocumentTagsToDocSync(
  ctx: SqliteRepoContext,
  documentId: string,
  extraTags: readonly string[],
): readonly string[] {
  const tags = addDocumentTagsSync(ctx.sqlite, ctx.db, documentId, extraTags);
  const doc = ctx.db
    .select({
      workspaceId: documents.workspaceId,
      spaceId: documents.spaceId,
      kind: documents.kind,
      visibility: documents.visibility,
      trashedAt: documents.trashedAt,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .get();
  if (doc && doc.trashedAt === null) {
    recordSyncChangeSync(ctx.sqlite, doc.workspaceId, [
      {
        entityType: "document",
        entityId: documentId,
        op: "put",
        documentId,
        spaceId: doc.spaceId,
        kind: doc.kind,
        visibility: doc.visibility,
      },
    ]);
  }
  return tags;
}
