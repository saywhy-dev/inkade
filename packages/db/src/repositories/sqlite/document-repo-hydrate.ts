import type { DocumentRecord, DocumentTriageState } from "@inkade/core";
import { documents } from "../../schema/sqlite.ts";
import { loadTagsForDocumentsSync, loadTriageForDocumentsSync, type SqliteRepoContext } from "./helpers.ts";
import { mapDocumentRow, type DocumentSummaryRow } from "./mappers/index.ts";

/** Maps a batch of summary rows, joining tags + triage in exactly two queries. */
export function hydrateDocumentRowsSync<T extends DocumentSummaryRow, R>(
  ctx: SqliteRepoContext,
  rows: readonly T[],
  mapper: (row: T, tags: readonly string[], triage?: DocumentTriageState) => R,
): R[] {
  if (rows.length === 0) return [];
  const docIds = rows.map((row) => row.id);
  const tagsMap = loadTagsForDocumentsSync(ctx.db, docIds);
  const triageMap = loadTriageForDocumentsSync(ctx.db, docIds);
  return rows.map((row) => mapper(row, tagsMap.get(row.id) ?? [], triageMap.get(row.id)));
}

/** Maps one full document row into a `DocumentRecord` (optionally reusing already-loaded tags). */
export function hydrateDocumentRowSync(
  ctx: SqliteRepoContext,
  row: typeof documents.$inferSelect,
  tagsOverride?: readonly string[],
): DocumentRecord {
  const tags =
    tagsOverride ?? (loadTagsForDocumentsSync(ctx.db, [row.id]).get(row.id) ?? []);
  const triage = loadTriageForDocumentsSync(ctx.db, [row.id]).get(row.id);
  return mapDocumentRow(row, tags, triage);
}
