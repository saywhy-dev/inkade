import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  asSpaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type CreateDocumentHighlightInput,
  type DocumentHighlight,
  type HighlightId,
  type UpdateDocumentHighlightInput,
  type WorkspaceHighlightItem,
  type WorkspaceHighlightsPageResponse,
} from "@inkade/core";
import {
  adeThreadBindings,
  documentHighlights,
  documents,
  highlightComments,
} from "../../schema/sqlite.ts";
import type { ListWorkspaceHighlightsRepoOptions } from "../ports/revision-link.port.ts";
import { loadTagsForDocumentsSync, nowIso, type SqliteRepoContext } from "./helpers.ts";
import { countCommentsForHighlightSync } from "./highlight-comments.ts";
import { mapHighlightRow } from "./mappers/index.ts";
import { buildDrizzleDocumentScopeConditions, toSqlLikePattern } from "./scope-pushdown.ts";
import { lookupDocumentMetaForSync, recordSyncChangeSync } from "./sync-tracker.ts";

export function listDocumentHighlightsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): readonly DocumentHighlight[] {
  const rows = ctx.db
    .select()
    .from(documentHighlights)
    .where(
      and(
        eq(documentHighlights.workspaceId, workspaceId),
        eq(documentHighlights.documentId, documentId),
      ),
    )
    .orderBy(desc(documentHighlights.createdAt))
    .all();
  const counts = ctx.db
    .select({
      highlightId: highlightComments.highlightId,
      count: sql<number>`count(*)`,
    })
    .from(highlightComments)
    .where(
      and(
        eq(highlightComments.workspaceId, workspaceId),
        eq(highlightComments.documentId, documentId),
      ),
    )
    .groupBy(highlightComments.highlightId)
    .all();
  const countMap = new Map(counts.map((c) => [c.highlightId, Number(c.count)]));
  return rows.map((row) => mapHighlightRow(row, countMap.get(row.id) ?? 0));
}

export function listWorkspaceHighlightsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  options?: ListWorkspaceHighlightsRepoOptions,
): WorkspaceHighlightsPageResponse {
  const conditions = buildDrizzleDocumentScopeConditions(workspaceId, options, {
    extraConditions: [eq(documentHighlights.workspaceId, workspaceId)],
  });
  if (!conditions) {
    return { highlights: [], total: 0, hasMore: false };
  }

  if (options?.color) conditions.push(eq(documentHighlights.color, options.color));
  if (options?.status && options.status !== "all") {
    conditions.push(eq(documentHighlights.status, options.status));
  }
  if (options?.query?.trim()) {
    const pattern = toSqlLikePattern(options.query.trim());
    conditions.push(
      sql`(${documentHighlights.quote} LIKE ${pattern} ESCAPE '\\' OR ${documentHighlights.noteMarkdown} LIKE ${pattern} ESCAPE '\\' OR ${documents.title} LIKE ${pattern} ESCAPE '\\')`,
    );
  }

  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
  const offset = Math.max(options?.offset ?? 0, 0);

  const countRow = ctx.db
    .select({ count: sql<number>`count(*)` })
    .from(documentHighlights)
    .innerJoin(documents, eq(documentHighlights.documentId, documents.id))
    .where(and(...conditions))
    .get();
  const total = Number(countRow?.count ?? 0);
  if (total === 0) {
    return { highlights: [], total: 0, hasMore: false };
  }

  const rows = ctx.db
    .select({
      highlight: documentHighlights,
      documentTitle: documents.title,
      documentKind: documents.kind,
      spaceId: documents.spaceId,
    })
    .from(documentHighlights)
    .innerJoin(documents, eq(documentHighlights.documentId, documents.id))
    .where(and(...conditions))
    .orderBy(desc(documentHighlights.updatedAt), desc(documentHighlights.id))
    .limit(limit)
    .offset(offset)
    .all();

  const highlightIds = rows.map((r) => r.highlight.id);
  const docIds = [...new Set(rows.map((r) => r.highlight.documentId))];
  const tagsMap = loadTagsForDocumentsSync(ctx.db, docIds);
  const counts =
    highlightIds.length > 0
      ? ctx.db
          .select({
            highlightId: highlightComments.highlightId,
            count: sql<number>`count(*)`,
          })
          .from(highlightComments)
          .where(
            and(
              eq(highlightComments.workspaceId, workspaceId),
              inArray(highlightComments.highlightId, highlightIds),
            ),
          )
          .groupBy(highlightComments.highlightId)
          .all()
      : [];
  const countMap = new Map(counts.map((c) => [c.highlightId, Number(c.count)]));

  const highlights: WorkspaceHighlightItem[] = rows.map((r) => ({
    ...mapHighlightRow(r.highlight, countMap.get(r.highlight.id) ?? 0),
    documentTitle: r.documentTitle,
    documentKind: r.documentKind,
    spaceId: asSpaceId(r.spaceId),
    documentTags: tagsMap.get(r.highlight.documentId) ?? [],
  }));

  return { highlights, total, hasMore: offset + highlights.length < total };
}

export function getDocumentHighlightByIdSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  highlightId: HighlightId | string,
): DocumentHighlight | null {
  const row = ctx.db
    .select()
    .from(documentHighlights)
    .where(
      and(
        eq(documentHighlights.workspaceId, workspaceId),
        eq(documentHighlights.id, highlightId),
      ),
    )
    .get();
  if (!row) return null;
  return mapHighlightRow(row, countCommentsForHighlightSync(ctx, workspaceId, row.id));
}

export function createDocumentHighlightSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  input: CreateDocumentHighlightInput,
  options?: { readonly id?: string | undefined },
): DocumentHighlight {
  const doc = ctx.db
    .select({ id: documents.id, trashedAt: documents.trashedAt })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .get();
  if (!doc || doc.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }

  if (input.bindingId) {
    const binding = ctx.db
      .select({ id: adeThreadBindings.id })
      .from(adeThreadBindings)
      .where(
        and(
          eq(adeThreadBindings.workspaceId, workspaceId),
          eq(adeThreadBindings.id, input.bindingId),
        ),
      )
      .get();
    if (!binding) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${input.bindingId}" not found`);
    }
  }

  const id = options?.id ?? createId(ID_PREFIXES.highlight);
  const ts = nowIso();
  const row: typeof documentHighlights.$inferSelect = {
    id,
    workspaceId,
    documentId,
    anchorKind: input.anchorKind ?? "quote",
    quote: input.quote ?? "",
    prefixContext: input.prefixContext ?? "",
    suffixContext: input.suffixContext ?? "",
    color: input.color ?? "amber",
    noteMarkdown: input.noteMarkdown ?? "",
    bindingId: input.bindingId ?? null,
    status: "open",
    anchorStatus: "anchored",
    resolvedAt: null,
    resolvedByType: null,
    createdAt: ts,
    updatedAt: ts,
  };
  ctx.db.insert(documentHighlights).values(row).run();
  const docMeta = lookupDocumentMetaForSync(ctx.sqlite, workspaceId, documentId);
  if (docMeta && docMeta.trashedAt === null) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: "document_highlight",
        entityId: id,
        op: "put",
        documentId,
        spaceId: docMeta.spaceId,
        kind: docMeta.kind,
        visibility: docMeta.visibility,
        occurredAt: ts,
      },
    ]);
  }
  return mapHighlightRow(row, 0);
}

export function updateDocumentHighlightSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  highlightId: HighlightId | string,
  input: UpdateDocumentHighlightInput,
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
      color: input.color ?? current.color,
      noteMarkdown: input.noteMarkdown ?? current.noteMarkdown,
      bindingId: input.bindingId !== undefined ? input.bindingId : current.bindingId,
      status: input.status ?? current.status,
      anchorStatus: input.anchorStatus ?? current.anchorStatus,
      resolvedAt: input.resolvedAt !== undefined ? input.resolvedAt : current.resolvedAt,
      resolvedByType:
        input.resolvedByType !== undefined ? input.resolvedByType : current.resolvedByType,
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

export function deleteDocumentHighlightSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  highlightId: HighlightId | string,
): void {
  const current = ctx.db
    .select({ id: documentHighlights.id, documentId: documentHighlights.documentId })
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
  const childComments = ctx.db
    .select({ id: highlightComments.id })
    .from(highlightComments)
    .where(
      and(
        eq(highlightComments.workspaceId, workspaceId),
        eq(highlightComments.highlightId, highlightId),
      ),
    )
    .all();
  const docMeta = lookupDocumentMetaForSync(ctx.sqlite, workspaceId, current.documentId);
  ctx.db.delete(documentHighlights).where(eq(documentHighlights.id, highlightId)).run();
  const delEntries = [
    ...childComments.map((c) => ({
      entityType: "highlight_comment" as const,
      entityId: c.id,
      op: "del" as const,
      documentId: current.documentId,
      spaceId: docMeta?.spaceId ?? null,
    })),
    {
      entityType: "document_highlight" as const,
      entityId: highlightId,
      op: "del" as const,
      documentId: current.documentId,
      spaceId: docMeta?.spaceId ?? null,
    },
  ];
  recordSyncChangeSync(ctx.sqlite, workspaceId, delEntries);
}
