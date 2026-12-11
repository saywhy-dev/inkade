import type { Database } from "bun:sqlite";
import { inArray } from "drizzle-orm";
import { slugifyTitle, type DocumentTriageState } from "@inkade/core";
import type { InkadeSqliteDb } from "../../../client.ts";
import { documentTriage } from "../../../schema/sqlite.ts";
import { chunkIdsForInArray } from "./common.ts";

function computeUniqueSlugFromTableSync(
  sqlite: Database,
  tableName: "documents" | "projects",
  workspaceId: string,
  requestedSlugOrTitle: string,
  excludeId?: string,
): string {
  const base = slugifyTitle(requestedSlugOrTitle);
  let candidate = base;
  let suffix = 2;

  while (true) {
    const existing = sqlite
      .query<{ id: string }, [string, string]>(
        `SELECT id FROM ${tableName} WHERE workspace_id = ? AND slug = ? LIMIT 1`,
      )
      .get(workspaceId, candidate);
    if (!existing || existing.id === excludeId) return candidate;
    candidate = `${base}-${suffix}`;
    suffix++;
  }
}

export function computeUniqueDocumentSlugSync(
  sqlite: Database,
  workspaceId: string,
  requestedSlugOrTitle: string,
  excludeDocumentId?: string,
): string {
  return computeUniqueSlugFromTableSync(
    sqlite,
    "documents",
    workspaceId,
    requestedSlugOrTitle,
    excludeDocumentId,
  );
}

export function computeUniqueProjectSlugSync(
  sqlite: Database,
  workspaceId: string,
  requestedSlugOrTitle: string,
  excludeProjectId?: string,
): string {
  return computeUniqueSlugFromTableSync(
    sqlite,
    "projects",
    workspaceId,
    requestedSlugOrTitle,
    excludeProjectId,
  );
}

export function loadTriageForDocumentsSync(
  db: InkadeSqliteDb,
  docIds: readonly string[],
): Map<string, DocumentTriageState> {
  const map = new Map<string, DocumentTriageState>();
  if (docIds.length === 0) return map;

  const rows = chunkIdsForInArray([...new Set(docIds)]).flatMap((chunk) =>
    db.select().from(documentTriage).where(inArray(documentTriage.documentId, chunk)).all(),
  );

  for (const row of rows) {
    map.set(row.documentId, {
      archived: Boolean(row.archived),
      snoozedUntil: row.snoozedUntil,
      markedUnread: Boolean(row.markedUnread),
      noteMarkdown: row.noteMarkdown ?? null,
    });
  }
  return map;
}
