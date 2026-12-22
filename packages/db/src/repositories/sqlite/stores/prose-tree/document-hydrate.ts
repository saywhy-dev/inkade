import type { DocumentRecord, DocumentSummary, DocumentTriageState } from "@inkade/core";
import { documents } from "../../../../schema/sqlite.ts";
import {
  loadTagsForEntitiesSync,
  loadTriageForDocumentsSync,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import { mapDocumentRow, type DocumentSummaryRow } from "../../mappers/documents.ts";
import { withProjectedReadingMinutes } from "./document-helpers.ts";

/** Maps a batch of summary rows, joining tags + triage in exactly two queries. */
export function hydrateDocumentRowsSync<T extends DocumentSummaryRow, R extends DocumentSummary>(
  ctx: SqliteRepoContext,
  rows: readonly T[],
  mapper: (row: T, tags: readonly string[], triage: DocumentTriageState | null) => R,
): R[] {
  const first = rows[0];
  if (!first) return [];
  const docIds = rows.map((row) => row.id);
  const tagsMap = loadTagsForEntitiesSync(ctx.db, first.workspaceId, "document", docIds);
  const triageMap = loadTriageForDocumentsSync(ctx.db, docIds);
  return rows.map((row) =>
    withProjectedReadingMinutes(
      mapper(row, tagsMap.get(row.id) ?? [], triageMap.get(row.id) ?? null),
    ),
  );
}

/** Maps one full document row into a `DocumentRecord` (optionally reusing already-loaded tags). */
export function hydrateDocumentRowSync(
  ctx: SqliteRepoContext,
  row: typeof documents.$inferSelect,
  tagsOverride?: readonly string[],
): DocumentRecord {
  const tags =
    tagsOverride ??
    (loadTagsForEntitiesSync(ctx.db, row.workspaceId, "document", [row.id]).get(row.id) ?? []);
  const triage = loadTriageForDocumentsSync(ctx.db, [row.id]).get(row.id) ?? null;
  return withProjectedReadingMinutes(mapDocumentRow(row, tags, triage));
}
