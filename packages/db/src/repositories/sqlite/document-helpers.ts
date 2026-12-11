import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import {
  asSpaceId,
  asWorkspaceId,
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
import { registerEntityRootSync } from "./entity-root.repo.ts";
import {
  replaceOutgoingEntityLinksSync,
  resolveSameSpacePendingLinksSync,
  syncOutgoingEntityLinksSync,
  toSqlLikePattern,
  upsertSearchIndexAndFtsSync,
  type SqliteRepoContext,
} from "./helpers/index.ts";
import { mapDocumentRow } from "./mappers/documents.ts";
import { buildEntityScopeConditions } from "./scope-pushdown.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

export const DOCUMENT_SUMMARY_COLUMNS = {
  id: documents.id,
  workspaceId: documents.workspaceId,
  spaceId: documents.spaceId,
  kind: documents.kind,
  visibility: documents.visibility,
  trustTier: documents.trustTier,
  ownerAttestedAt: documents.ownerAttestedAt,
  ownerAttestedBy: documents.ownerAttestedBy,
  ownerAttestedHash: documents.ownerAttestedHash,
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
  const conditions = buildEntityScopeConditions(
    workspaceId,
    ["document"],
    {
      spaceId: options?.spaceId,
      spaceIds: options?.spaceIds,
      entitySubtypes: options?.entitySubtypes ?? (options?.kind ? [options.kind] : undefined),
      allowedEntityTypes: options?.allowedEntityTypes,
      visibility: options?.visibility,
      tag: options?.tag,
      tags: options?.tags,
      tagAllowlist: options?.tagAllowlist,
      allowedTrustTiers: options?.allowedTrustTiers,
      includeTrashed: options?.includeTrashed,
      trashedOnly: options?.trashedOnly,
      includeSystem: options?.includeSystem,
    },
    {
      workspaceCol: documents.workspaceId,
      spaceIdCol: documents.spaceId,
      entityIdCol: documents.id,
      fixedEntityType: "document",
      entitySubtypeCol: documents.kind,
      trashedAtCol: documents.trashedAt,
      visibilityCol: documents.visibility,
      trustTierCol: documents.trustTier,
    },
  );
  if (!conditions) return null;
  if (options?.kind) conditions.push(eq(documents.kind, options.kind));
  if (options?.pinnedOnly) conditions.push(eq(documents.pinned, true));
  if (options?.unreadOnly) {
    conditions.push(
      sql`EXISTS (SELECT 1 FROM document_triage tri WHERE tri.document_id = ${documents.id} AND tri.marked_unread = 1)`,
    );
  }
  if (options?.query) {
    const pattern = toSqlLikePattern(options.query);
    conditions.push(
      sql`(${documents.title} LIKE ${pattern} ESCAPE '\\' OR ${documents.slug} LIKE ${pattern} ESCAPE '\\' OR ${documents.excerpt} LIKE ${pattern} ESCAPE '\\' OR EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ${documents.workspaceId} AND et.entity_type = 'document' AND et.entity_id = ${documents.id} AND et.deleted_at IS NULL AND et.tag_key LIKE ${pattern} ESCAPE '\\'))`,
    );
  }
  return conditions;
}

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
    upsertSearchIndexAndFtsSync(ctx.sqlite, {
      entityKey: `nod:${node.id}`,
      workspaceId,
      entityType: "outline_node",
      entitySubtype: doc.kind,
      entityId: node.id,
      scopeRootId: doc.id,
      spaceId: doc.spaceId,
      trustTier: doc.trustTier,
      trashedAt: null,
      updatedAt: doc.updatedAt,
      title: doc.title,
      body: [node.content_text, node.note_text].filter((s) => s.length > 0).join(" "),
    });
  }
}

export function syncDocumentOutgoingLinksSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceDocumentId: string,
  sourceSpaceId: string,
  sourceNodeId: string | null,
  extracted: readonly ExtractedWikilink[],
): void {
  replaceOutgoingEntityLinksSync(ctx.sqlite, ctx.db, {
    workspaceId,
    srcType: sourceNodeId ? "outline_node" : "document",
    srcId: sourceNodeId ?? sourceDocumentId,
    srcSpaceId: sourceSpaceId,
    extracted,
  });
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
  registerEntityRootSync(ctx.db, {
    workspaceId: asWorkspaceId(workspaceId),
    entityType: "document",
    entityId: row.id,
    spaceId: asSpaceId(row.spaceId),
    trashedAt: row.trashedAt,
  });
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
    syncDocumentOutgoingLinksSync(ctx, workspaceId, row.id, row.spaceId, null, params.extractedWikilinks);
  } else {
    syncOutgoingEntityLinksSync(ctx.sqlite, ctx.db, {
      workspaceId,
      srcType: "document",
      srcId: row.id,
      srcSpaceId: row.spaceId,
      markdown: row.contentMarkdown,
    });
  }
  resolveSameSpacePendingLinksSync(ctx.sqlite, workspaceId, {
    id: row.id,
    spaceId: row.spaceId,
    slug: row.slug,
    title: row.title,
  });
  upsertSearchIndexAndFtsSync(ctx.sqlite, {
    entityKey: `doc:${row.id}`,
    workspaceId,
    entityType: "document",
    entitySubtype: row.kind,
    entityId: row.id,
    scopeRootId: row.id,
    spaceId: row.spaceId,
    trustTier: row.trustTier,
    trashedAt: row.trashedAt,
    updatedAt: row.updatedAt,
    title: row.title,
    body: row.contentText,
  });
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: "document",
      entityId: row.id,
      op: "put",
      scopeRootType: "document",
      scopeRootId: row.id,
      spaceId: asSpaceId(row.spaceId),
      entitySubtype: row.kind,
      visibility: row.visibility,
      occurredAt: row.createdAt,
    },
  ]);
  return mapDocumentRow(row, params.tags);
}
