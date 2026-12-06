import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  type ActorType,
  type DocumentHighlight,
  type HighlightComment,
  type HighlightCommentId,
  type HighlightId,
  type HighlightStatus,
  type WakeEventId,
} from "@inkade/core";
import { documentHighlights, highlightComments } from "../../schema/sqlite.ts";
import type { CreateHighlightCommentRecordInput } from "../ports/revision-link.port.ts";
import { nowIso, type SqliteRepoContext } from "./helpers.ts";
import { mapHighlightCommentRow, mapHighlightRow } from "./mappers/index.ts";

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

  return ctx.db
    .select()
    .from(highlightComments)
    .where(
      and(
        eq(highlightComments.workspaceId, workspaceId),
        inArray(highlightComments.id, [...commentIds]),
      ),
    )
    .orderBy(asc(highlightComments.createdAt), asc(highlightComments.id))
    .all()
    .map(mapHighlightCommentRow);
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
  return mapHighlightRow(updated, countCommentsForHighlightSync(ctx, workspaceId, updated.id));
}
