import { and, eq, inArray } from "drizzle-orm";
import { blobDerivatives } from "../../../schema/sqlite.ts";
import { chunkIdsForInArray, type SqliteRepoContext } from "./common.ts";

export type BlobDerivativeRow = typeof blobDerivatives.$inferSelect;

/**
 * Batch-loads the `extracted_text` derivative per blob id (chunked to respect SQLite's
 * bound-parameter cap) so attachment projections never incur per-row derivative queries.
 */
export function loadExtractedTextDerivativeMapSync(
  db: SqliteRepoContext["db"],
  workspaceId: string,
  blobIds: readonly string[],
): Map<string, BlobDerivativeRow> {
  const unique = [...new Set(blobIds)];
  const map = new Map<string, BlobDerivativeRow>();
  if (unique.length === 0) return map;
  for (const chunk of chunkIdsForInArray(unique)) {
    const rows = db
      .select()
      .from(blobDerivatives)
      .where(
        and(
          eq(blobDerivatives.workspaceId, workspaceId),
          eq(blobDerivatives.kind, "extracted_text"),
          inArray(blobDerivatives.blobId, chunk),
        ),
      )
      .all();
    for (const row of rows) map.set(row.blobId, row);
  }
  return map;
}
