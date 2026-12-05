import { inArray } from "drizzle-orm";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  buildFtsMatchQuery,
  type DocumentKind,
  type SearchHit,
} from "@inkade/core";
import { documents } from "../../schema/sqlite.ts";
import type {
  SearchFtsOptions,
  SearchFtsRepo,
  UpsertFtsEntryInput,
} from "../ports/search-fts.port.ts";
import {
  deleteFtsByEntityKeyPrefixSync,
  loadTagsForDocumentsSync,
  nowIso,
  syncToPromise,
  upsertFtsEntrySync,
  type SqliteRepoContext,
} from "./helpers.ts";

function highlightSnippetFallback(snippet: string, rawQuery: string): string {
  if (!snippet || snippet.includes("<mark>")) return snippet;
  const terms = rawQuery
    .trim()
    .split(/[^\p{L}\p{N}_]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length >= 1)
    .sort((a, b) => b.length - a.length);
  if (terms.length === 0) return snippet;
  const regex = new RegExp(
    `(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
    "gi",
  );
  return snippet.replace(regex, "<mark>$1</mark>");
}

export class SqliteSearchFtsRepo implements SearchFtsRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  searchFts(
    workspaceId: string,
    query: string,
    options?: SearchFtsOptions,
  ): Promise<readonly SearchHit[]> {
    return syncToPromise(() => {
      const ftsQuery = buildFtsMatchQuery(query);
      if (!ftsQuery) return [];
      if (options?.spaceIds !== undefined && options.spaceIds.length === 0) return [];
      if (options?.allowedKinds !== undefined && options.allowedKinds.length === 0) return [];

      const whereClauses: string[] = ["workspace_id = ?", "search_fts MATCH ?"];
      const params: Array<string | number> = [query.trim(), workspaceId, ftsQuery];

      // Orphaned FTS rows (parent document missing or trashed) must never leak, even for system docs.
      whereClauses.push(
        options?.includeSystem
          ? "EXISTS (SELECT 1 FROM documents d WHERE d.id = search_fts.document_id AND d.trashed_at IS NULL)"
          : "EXISTS (SELECT 1 FROM documents d WHERE d.id = search_fts.document_id AND d.trashed_at IS NULL AND d.visibility = 'user')",
      );

      if (options?.spaceIds && options.spaceIds.length > 0) {
        whereClauses.push(`space_id IN (${options.spaceIds.map(() => "?").join(", ")})`);
        params.push(...options.spaceIds);
      }
      if (options?.kind) {
        whereClauses.push("kind = ?");
        params.push(options.kind);
      }
      if (options?.allowedKinds && options.allowedKinds.length > 0) {
        whereClauses.push(`kind IN (${options.allowedKinds.map(() => "?").join(", ")})`);
        params.push(...options.allowedKinds);
      }
      if (options?.tag) {
        whereClauses.push(
          "EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = search_fts.document_id AND dt.tag = ?)",
        );
        params.push(options.tag);
      }
      if (options?.tagAllowlist && options.tagAllowlist.length > 0) {
        whereClauses.push(
          `EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = search_fts.document_id AND dt.tag IN (${options.tagAllowlist.map(() => "?").join(", ")}))`,
        );
        params.push(...options.tagAllowlist);
      }
      params.push(Math.min(Math.max(options?.limit ?? 25, 1), 100));

      const rows = this.ctx.sqlite
        .query<{
          entity_type: "document" | "outline_node";
          document_id: string;
          node_id: string | null;
          space_id: string;
          kind: DocumentKind;
          title: string;
          snippet: string | null;
          rank: number;
        }, Array<string | number>>(
          `SELECT entity_type, document_id, node_id, space_id, kind, title,
             snippet(search_fts, 8, '<mark>', '</mark>', '…', 20) AS snippet,
             (CASE WHEN instr(lower(title), lower(?)) > 0 THEN -50.0 ELSE 0.0 END) +
               bm25(search_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 10.0, 2.0, 1.0) AS rank
           FROM search_fts WHERE ${whereClauses.join(" AND ")} ORDER BY rank ASC LIMIT ?`,
        )
        .all(...params);
      if (rows.length === 0) return [];

      const docIds = [...new Set(rows.map((r) => r.document_id))];
      const tagsMap = loadTagsForDocumentsSync(this.ctx.db, docIds);
      const updatedAtMap = new Map(
        this.ctx.db
          .select({ id: documents.id, updatedAt: documents.updatedAt })
          .from(documents)
          .where(inArray(documents.id, docIds))
          .all()
          .map((d) => [d.id, d.updatedAt]),
      );

      return rows.map((row) => ({
        entityType: row.entity_type,
        documentId: asDocumentId(row.document_id),
        nodeId: row.node_id ? asOutlineNodeId(row.node_id) : null,
        spaceId: asSpaceId(row.space_id),
        kind: row.kind,
        title: row.title,
        snippet: highlightSnippetFallback(row.snippet ?? "", query),
        tags: tagsMap.get(row.document_id) ?? [],
        score: Math.abs(row.rank),
        updatedAt: updatedAtMap.get(row.document_id) ?? nowIso(),
      }));
    });
  }

  upsertFtsEntry(entry: UpsertFtsEntryInput): Promise<void> {
    return this.ctx.tx.runAtomic(() => upsertFtsEntrySync(this.ctx.sqlite, entry));
  }

  deleteFtsByEntityKeyPrefix(prefix: string): Promise<void> {
    return this.ctx.tx.runAtomic(() => deleteFtsByEntityKeyPrefixSync(this.ctx.sqlite, prefix));
  }
}
