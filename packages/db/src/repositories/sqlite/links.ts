import { and, eq, isNotNull } from "drizzle-orm";
import { asDocumentId, type DocumentId, type DocumentLink } from "@inkade/core";
import { documentLinks } from "../../schema/sqlite.ts";
import type { WorkspaceDocumentLinkEdge } from "../ports/revision-link.port.ts";
import type { SqliteRepoContext } from "./helpers.ts";
import { mapLinkRow } from "./mappers/index.ts";

export function listBacklinksSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): readonly DocumentLink[] {
  return ctx.db
    .select()
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.workspaceId, workspaceId),
        eq(documentLinks.targetDocumentId, documentId),
      ),
    )
    .all()
    .map(mapLinkRow);
}

export function listOutgoingLinksSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): readonly DocumentLink[] {
  return ctx.db
    .select()
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.workspaceId, workspaceId),
        eq(documentLinks.sourceDocumentId, documentId),
      ),
    )
    .all()
    .map(mapLinkRow);
}

export function listIncomingLinkSourceDocIdsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  renamedDocId: string,
  oldTitle: string,
): readonly DocumentId[] {
  const rows = ctx.sqlite
    .query<{ source_document_id: string }, [string, string, string, string]>(
      `SELECT DISTINCT source_document_id
       FROM document_links
       WHERE workspace_id = ?
         AND source_document_id != ?
         AND (target_document_id = ? OR lower(target_slug_or_title) = lower(?))`,
    )
    .all(workspaceId, renamedDocId, renamedDocId, oldTitle);
  return rows.map((r) => asDocumentId(r.source_document_id));
}

export function listWorkspaceDocumentLinksSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
): readonly WorkspaceDocumentLinkEdge[] {
  const rows = ctx.db
    .select({
      sourceDocumentId: documentLinks.sourceDocumentId,
      targetDocumentId: documentLinks.targetDocumentId,
    })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.workspaceId, workspaceId),
        isNotNull(documentLinks.targetDocumentId),
      ),
    )
    .all();

  const seen = new Set<string>();
  const edges: WorkspaceDocumentLinkEdge[] = [];
  for (const row of rows) {
    if (!row.targetDocumentId || row.sourceDocumentId === row.targetDocumentId) continue;
    const key = `${row.sourceDocumentId}->${row.targetDocumentId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({
      sourceDocumentId: asDocumentId(row.sourceDocumentId),
      targetDocumentId: asDocumentId(row.targetDocumentId),
    });
  }
  return edges;
}
