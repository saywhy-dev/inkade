import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  asDocumentId,
  asHighlightCommentId,
  asHighlightId,
  asSpaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type ActorType,
  type DocumentHighlight,
  type HighlightComment,
  type HighlightCommentId,
  type HighlightId,
  type HighlightStatus,
  type InboxFeedHighlightReplyItem,
  type WakeEventId,
} from "@inkade/core";
import { documentHighlights, documents, highlightComments } from "../../schema/sqlite.ts";
import type { CreateHighlightCommentRecordInput } from "../ports/revision-link.port.ts";
import { nowIso, type SqliteRepoContext } from "./helpers.ts";
import { mapHighlightCommentRow, mapHighlightRow } from "./mappers/index.ts";
import {
  buildDrizzleDocumentScopeConditions,
  type DocumentScopePushdownFilter,
} from "./scope-pushdown.ts";
import { lookupDocumentMetaForSync, recordSyncChangeSync } from "./sync-tracker.ts";

export function countCommentsForHighlightSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  highlightId: string,
): number {
  const row = ctx.db
    .select({ count: sql<number>`count(*)` })
    .from(highlightComments)
    .where(
      and(
        eq(highlightComments.workspaceId, workspaceId),
        eq(highlightComments.highlightId, highlightId),
      ),
    )
    .get();
  return Number(row?.count ?? 0);
}

export function listHighlightCommentsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  highlightId: HighlightId | string,
): readonly HighlightComment[] {
  return ctx.db
    .select()
    .from(highlightComments)
    .where(
      and(
        eq(highlightComments.workspaceId, workspaceId),
        eq(highlightComments.highlightId, highlightId),
      ),
    )
    .orderBy(asc(highlightComments.createdAt), asc(highlightComments.id))
    .all()
    .map(mapHighlightCommentRow);
}

export function listDocumentHighlightCommentsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): readonly HighlightComment[] {
  return ctx.db
    .select()
    .from(highlightComments)
    .where(
      and(
        eq(highlightComments.workspaceId, workspaceId),
        eq(highlightComments.documentId, documentId),
      ),
    )
    .orderBy(asc(highlightComments.createdAt), asc(highlightComments.id))
    .all()
    .map(mapHighlightCommentRow);
}

export function createHighlightCommentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  input: CreateHighlightCommentRecordInput,
): HighlightComment {
  const id = input.id ?? createId(ID_PREFIXES.highlightComment);
  const createdAt = input.createdAt ?? nowIso();
  const row: typeof highlightComments.$inferSelect = {
    id,
    workspaceId,
    highlightId: input.highlightId,
    documentId: input.documentId,
    authorType: input.authorType,
    authorId: input.authorId ?? null,
    authorName: input.authorName,
    bodyMarkdown: input.bodyMarkdown,
    sentToAgentAt: input.sentToAgentAt ?? null,
    wakeEventId: input.wakeEventId ?? null,
    createdAt,
  };
  ctx.db.insert(highlightComments).values(row).run();
  const docMeta = lookupDocumentMetaForSync(ctx.sqlite, workspaceId, input.documentId);
  if (docMeta && docMeta.trashedAt === null) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: "highlight_comment",
        entityId: id,
        op: "put",
        documentId: input.documentId,
        spaceId: docMeta.spaceId,
        kind: docMeta.kind,
        visibility: docMeta.visibility,
        occurredAt: createdAt,
      },
    ]);
  }
  return mapHighlightCommentRow(row);
}

export function markHighlightCommentsSentToAgentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  commentIds: readonly (HighlightCommentId | string)[],
  wakeEventId: WakeEventId | string,
  sentAt: string,
): readonly HighlightComment[] {
  if (commentIds.length === 0) return [];
  ctx.db
    .update(highlightComments)
    .set({ sentToAgentAt: sentAt, wakeEventId })
    .where(
      and(
        eq(highlightComments.workspaceId, workspaceId),
        inArray(highlightComments.id, [...commentIds]),
      ),
    )
    .run();

  const rows = ctx.db
    .select()
    .from(highlightComments)
    .where(
      and(
        eq(highlightComments.workspaceId, workspaceId),
        inArray(highlightComments.id, [...commentIds]),
      ),
    )
    .orderBy(asc(highlightComments.createdAt), asc(highlightComments.id))
    .all();
  for (const r of rows) {
    const docMeta = lookupDocumentMetaForSync(ctx.sqlite, workspaceId, r.documentId);
    if (docMeta && docMeta.trashedAt === null) {
      recordSyncChangeSync(ctx.sqlite, workspaceId, [
        {
          entityType: "highlight_comment",
          entityId: r.id,
          op: "put",
          documentId: r.documentId,
          spaceId: docMeta.spaceId,
          kind: docMeta.kind,
          visibility: docMeta.visibility,
          occurredAt: sentAt,
        },
      ]);
    }
  }
  return rows.map(mapHighlightCommentRow);
}

export function updateHighlightStatusSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  highlightId: HighlightId | string,
  input: {
    readonly status: HighlightStatus;
    readonly resolvedAt: string | null;
    readonly resolvedByType: ActorType | null;
  },
): DocumentHighlight {
  const current = ctx.db
    .select()
    .from(documentHighlights)
    .where(
      and(
        eq(documentHighlights.workspaceId, workspaceId),
        eq(documentHighlights.id, highlightId),
      ),
    )
    .get();
  if (!current) {
    throw new InkadeError("NOT_FOUND", `Highlight "${highlightId}" not found`);
  }
  const ts = nowIso();
  ctx.db
    .update(documentHighlights)
    .set({
      status: input.status,
      resolvedAt: input.resolvedAt,
      resolvedByType: input.resolvedByType,
      updatedAt: ts,
    })
    .where(eq(documentHighlights.id, highlightId))
    .run();
  const updated = ctx.db
    .select()
    .from(documentHighlights)
    .where(eq(documentHighlights.id, highlightId))
    .get();
  if (!updated) {
    throw new InkadeError("INTERNAL_ERROR", "Failed to read updated highlight");
  }
  const docMeta = lookupDocumentMetaForSync(ctx.sqlite, workspaceId, updated.documentId);
  if (docMeta && docMeta.trashedAt === null) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: "document_highlight",
        entityId: updated.id,
        op: "put",
        documentId: updated.documentId,
        spaceId: docMeta.spaceId,
        kind: docMeta.kind,
        visibility: docMeta.visibility,
        occurredAt: ts,
      },
    ]);
  }
  return mapHighlightRow(updated, countCommentsForHighlightSync(ctx, workspaceId, updated.id));
}

export function deleteHighlightCommentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  commentId: HighlightCommentId | string,
): void {
  const existing = ctx.db
    .select({ id: highlightComments.id, documentId: highlightComments.documentId })
    .from(highlightComments)
    .where(
      and(
        eq(highlightComments.workspaceId, workspaceId),
        eq(highlightComments.id, commentId),
      ),
    )
    .get();
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Highlight comment "${commentId}" not found`);
  }
  const docMeta = lookupDocumentMetaForSync(ctx.sqlite, workspaceId, existing.documentId);
  ctx.db.delete(highlightComments).where(eq(highlightComments.id, commentId)).run();
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: "highlight_comment",
      entityId: commentId,
      op: "del",
      documentId: existing.documentId,
      spaceId: docMeta?.spaceId ?? null,
    },
  ]);
}

export function listInboxHighlightRepliesSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  options?: DocumentScopePushdownFilter & { readonly limit?: number | undefined },
): readonly InboxFeedHighlightReplyItem[] {
  const conds = buildDrizzleDocumentScopeConditions(workspaceId, options, {
    allowedVisibilities: ["user"],
    extraConditions: [eq(highlightComments.workspaceId, workspaceId)],
  });
  if (!conds) return [];

  const limit = Math.max(1, Math.min(options?.limit ?? 100, 400));
  const rows = ctx.db
    .select({
      comment: highlightComments,
      highlight: documentHighlights,
      documentTitle: documents.title,
      documentKind: documents.kind,
      spaceId: documents.spaceId,
    })
    .from(highlightComments)
    .innerJoin(documentHighlights, eq(highlightComments.highlightId, documentHighlights.id))
    .innerJoin(documents, eq(documentHighlights.documentId, documents.id))
    .where(and(...conds))
    .orderBy(desc(highlightComments.createdAt), desc(highlightComments.id))
    .limit(limit)
    .all();

  return rows.map((row) => ({
    kind: "highlight_reply",
    id: row.comment.id,
    highlightId: asHighlightId(row.highlight.id),
    commentId: asHighlightCommentId(row.comment.id),
    documentId: asDocumentId(row.highlight.documentId),
    spaceId: asSpaceId(row.spaceId),
    documentTitle: row.documentTitle,
    documentKind: row.documentKind,
    anchorKind: row.highlight.anchorKind ?? "quote",
    quote: row.highlight.quote,
    authorType: row.comment.authorType,
    authorName: row.comment.authorName,
    bodyMarkdown: row.comment.bodyMarkdown,
    highlightStatus: row.highlight.status,
    updatedAt: row.comment.createdAt,
    isRead: row.highlight.status === "resolved",
  }));
}
