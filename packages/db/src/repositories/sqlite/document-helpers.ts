import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  type ActorType,
  type DocumentRecord,
  type ExecutionMode,
  type ExtractedWikilink,
} from "@inkade/core";
import { documentRevisions, documents, spaces } from "../../schema/sqlite.ts";
import type { ListDocumentsOptions } from "../ports/document.port.ts";
import {
  replaceOutgoingLinksSync,
  resolvePendingIncomingLinksSync,
  syncOutgoingLinksSync,
  upsertFtsEntrySync,
  type SqliteRepoContext,
} from "./helpers.ts";
import { mapDocumentRow } from "./mappers/index.ts";
import {
  buildDrizzleDocumentScopeConditions,
  toSqlLikePattern,
} from "./scope-pushdown.ts";
import { syncDocumentTasksForDocumentSync } from "./task-sync-helpers.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

export const DOCUMENT_SUMMARY_COLUMNS = {
  id: documents.id,
  workspaceId: documents.workspaceId,
  spaceId: documents.spaceId,
  kind: documents.kind,
  visibility: documents.visibility,
  trustTier: documents.trustTier,
  title: documents.title,
  icon: documents.icon,
  docStatus: documents.docStatus,
  slug: documents.slug,
  dailyDate: documents.dailyDate,
  excerpt: documents.excerpt,
  sourceUrl: documents.sourceUrl,
  sourceMetaJson: documents.sourceMetaJson,
  propertiesJson: documents.propertiesJson,
  version: documents.version,
  pinned: documents.pinned,
  unreadAgentUpdate: documents.unreadAgentUpdate,
  lastEditedByType: documents.lastEditedByType,
  trashedAt: documents.trashedAt,
  createdAt: documents.createdAt,
  updatedAt: documents.updatedAt,
} as const;

export function requireDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): typeof documents.$inferSelect {
  const row = ctx.db
    .select()
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .get();
  if (!row) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  return row;
}

export function requireSpaceSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  spaceId: string,
): void {
  const space = ctx.db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId)))
    .get();
  if (!space) {
    throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
  }
}

export function buildDocumentListConditions(
  workspaceId: string,
  options?: ListDocumentsOptions,
): SQL[] | null {
  const conditions = buildDrizzleDocumentScopeConditions(workspaceId, options);
  if (!conditions) return null;

  if (options?.pinnedOnly) conditions.push(eq(documents.pinned, true));
  if (options?.unreadOnly) {
    conditions.push(
      sql`EXISTS (SELECT 1 FROM document_triage tri WHERE tri.document_id = ${documents.id} AND tri.marked_unread = 1)`,
    );
  }
  if (options?.query) {
    const pattern = toSqlLikePattern(options.query);
    // Must mirror the client projection (`packages/core/src/projections/library-projection.ts`):
    // it matches title / slug / excerpt **or any tag**. Without the tag branch the server dropped
    // every tag-only match before the client filter ever ran, so searching a tag returned nothing.
    conditions.push(
      sql`(${documents.title} LIKE ${pattern} ESCAPE '\\' OR ${documents.slug} LIKE ${pattern} ESCAPE '\\' OR ${documents.excerpt} LIKE ${pattern} ESCAPE '\\' OR EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = ${documents.id} AND dt.tag LIKE ${pattern} ESCAPE '\\'))`,
    );
  }
  return conditions;
}

/**
 * Shared ordering for both document listings so `countDocumentSummaries` filters match.
 * Must line up with `idx_documents_ws_trashed_pinned_updated` to avoid a sort step.
 */
export function buildDocumentListOrder(options?: ListDocumentsOptions): SQL[] {
  if (options?.trashedOnly) {
    return [desc(documents.trashedAt), asc(documents.id)];
  }
  return [desc(documents.pinned), desc(documents.updatedAt), asc(documents.id)];
}

export function encodeOptionalJson(
  val: Record<string, unknown> | null | undefined,
  prev: string | null,
): string | null {
  if (val === undefined) return prev;
  return val ? JSON.stringify(val) : null;
}

export function restoreActiveOutlineNodesFtsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  doc: typeof documents.$inferSelect,
): void {
  const activeNodes = ctx.sqlite
    .query<{ id: string; content_text: string; note_text: string }, [string]>(
      "SELECT id, content_text, note_text FROM outline_nodes WHERE document_id = ? AND deleted_at IS NULL",
    )
    .all(doc.id);
  for (const node of activeNodes) {
    upsertFtsEntrySync(ctx.sqlite, {
      entityKey: `nod:${node.id}`,
      workspaceId,
      entityType: "outline_node",
      documentId: doc.id,
      nodeId: node.id,
      spaceId: doc.spaceId,
      kind: doc.kind,
      title: doc.title,
      body: [node.content_text, node.note_text].filter((s) => s.length > 0).join(" "),
    });
  }
}

export function syncDocumentOutgoingLinksSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceDocumentId: string,
  sourceNodeId: string | null,
  extracted: readonly ExtractedWikilink[],
): void {
  replaceOutgoingLinksSync(
    ctx.sqlite,
    ctx.db,
    workspaceId,
    sourceDocumentId,
    sourceNodeId,
    extracted,
  );
}

export function finalizeCreatedDocumentSync(
  ctx: SqliteRepoContext,
  params: {
    readonly workspaceId: string;
    readonly row: typeof documents.$inferSelect;
    readonly tags: readonly string[];
    readonly changeSummary: string;
    readonly actorType: ActorType;
    readonly actorId: string | null;
    readonly outlineSnapshotJson: string | null;
    readonly batchId?: string | null | undefined;
    readonly executionMode?: ExecutionMode | undefined;
    readonly extractedWikilinks?: readonly ExtractedWikilink[] | undefined;
  },
): DocumentRecord {
  const { workspaceId, row } = params;
  ctx.db
    .insert(documentRevisions)
    .values({
      id: createId(ID_PREFIXES.revision),
      documentId: row.id,
      version: 1,
      contentMarkdown: row.contentMarkdown,
      outlineSnapshotJson: params.outlineSnapshotJson,
      changeSummary: params.changeSummary,
      actorType: params.actorType,
      actorId: params.actorId,
      batchId: params.batchId ?? null,
      executionMode: params.executionMode ?? "autonomous",
      reversedByAuditId: null,
      createdAt: row.createdAt,
    })
    .run();
  if (params.extractedWikilinks !== undefined) {
    syncDocumentOutgoingLinksSync(ctx, workspaceId, row.id, null, params.extractedWikilinks);
  } else {
    syncOutgoingLinksSync(ctx.sqlite, ctx.db, workspaceId, row.id, null, row.contentMarkdown);
  }
  resolvePendingIncomingLinksSync(ctx.sqlite, workspaceId, {
    id: row.id,
    slug: row.slug,
    title: row.title,
  });
  upsertFtsEntrySync(ctx.sqlite, {
    entityKey: `doc:${row.id}`,
    workspaceId,
    entityType: "document",
    documentId: row.id,
    nodeId: null,
    spaceId: row.spaceId,
    kind: row.kind,
    title: row.title,
    body: row.contentText,
  });
  syncDocumentTasksForDocumentSync(ctx, workspaceId, row.id);
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: "document",
      entityId: row.id,
      op: "put",
      documentId: row.id,
      spaceId: row.spaceId,
      kind: row.kind,
      visibility: row.visibility,
      occurredAt: row.createdAt,
    },
  ]);
  return mapDocumentRow(row, params.tags);
}
