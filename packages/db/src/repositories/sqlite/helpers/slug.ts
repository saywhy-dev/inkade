import type { Database } from "bun:sqlite";
import { inArray } from "drizzle-orm";
import { InkadeError, normalizeDocumentSlug, slugifyTitle, type DocumentTriageState } from "@inkade/core";
import type { InkadeSqliteDb } from "../../../client.ts";
import { documentTriage } from "../../../schema/sqlite.ts";
import { chunkIdsForInArray } from "./common.ts";

const DOCUMENT_SLUG_CONFLICT_MESSAGE =
  "Document slug is already in use in this space";

function findActiveSlugCollisionIdSync(
  sqlite: Database,
  workspaceId: string,
  spaceId: string,
  slugLower: string,
  excludeDocumentId?: string,
): string | null {
  const row = excludeDocumentId
    ? sqlite
        .query<{ id: string }, [string, string, string, string]>(
          `SELECT id FROM documents
           WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL AND lower(slug) = ? AND id != ?
           LIMIT 1`,
        )
        .get(workspaceId, spaceId, slugLower, excludeDocumentId)
    : sqlite
        .query<{ id: string }, [string, string, string]>(
          `SELECT id FROM documents
           WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL AND lower(slug) = ?
           LIMIT 1`,
        )
        .get(workspaceId, spaceId, slugLower);
  return row?.id ?? null;
}

/**
 * Throws a sanitized, non-leaking `CONFLICT` if another active document in the same space
 * already holds `slug` (case-insensitively).
 */
export function assertDocumentSlugAvailableSync(
  sqlite: Database,
  workspaceId: string,
  spaceId: string,
  slug: string,
  excludeDocumentId?: string,
): void {
  const collisionId = findActiveSlugCollisionIdSync(
    sqlite,
    workspaceId,
    spaceId,
    slug.trim().toLowerCase(),
    excludeDocumentId,
  );
  if (collisionId !== null) {
    throw new InkadeError("CONFLICT", DOCUMENT_SLUG_CONFLICT_MESSAGE);
  }
}

/**
 * Normalizes an explicit document slug and rejects invalid inputs or active same-space collisions
 * without appending numeric suffixes.
 */
export function assertExplicitDocumentSlugAvailableSync(
  sqlite: Database,
  workspaceId: string,
  spaceId: string,
  rawSlug: string,
  excludeDocumentId?: string,
): string {
  const normalized = normalizeDocumentSlug(rawSlug);
  if (normalized === null) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Document slug must contain at least one URL-safe character",
    );
  }
  assertDocumentSlugAvailableSync(
    sqlite,
    workspaceId,
    spaceId,
    normalized,
    excludeDocumentId,
  );
  return normalized;
}

/**
 * Derives an active slug for omitted-slug creates. On collision, appends a non-sequential
 * short suffix derived from `docId` to avoid `-2/-3` counting oracles.
 */
export function computeAutoDocumentSlugSync(
  sqlite: Database,
  workspaceId: string,
  spaceId: string,
  seed: string,
  docId: string,
  excludeDocumentId?: string,
): string {
  const base = slugifyTitle(seed).slice(0, 160);
  if (
    findActiveSlugCollisionIdSync(
      sqlite,
      workspaceId,
      spaceId,
      base.toLowerCase(),
      excludeDocumentId,
    ) === null
  ) {
    return base;
  }
  const shortId = docId.slice(-6).toLowerCase();
  const maxBaseLen = Math.max(1, 160 - 1 - shortId.length);
  const candidate = `${base.slice(0, maxBaseLen)}-${shortId}`;
  if (
    findActiveSlugCollisionIdSync(
      sqlite,
      workspaceId,
      spaceId,
      candidate.toLowerCase(),
      excludeDocumentId,
    ) === null
  ) {
    return candidate;
  }
  const fallbackSuffix = docId.replace(/[^a-zA-Z0-9]/g, "").slice(-12).toLowerCase();
  const maxFallbackBase = Math.max(1, 160 - 1 - fallbackSuffix.length);
  return `${base.slice(0, maxFallbackBase)}-${fallbackSuffix}`;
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
