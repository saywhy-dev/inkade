import { and, asc, desc, eq, isNull, lte, sql } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  renderOutlineNodesToMarkdown,
  type ActorType,
  type AuditBatchId,
  type ExecutionMode,
  type OutlineNode,
} from "@inkade/core";
import type { InkadeSqliteDb } from "../../client.ts";
import { documentRevisions, documents, outlineNodes } from "../../schema/sqlite.ts";
import {
  MAX_CONFIGURABLE_RETAINED_REVISIONS,
  MAX_RETAINED_REVISIONS_PER_DOCUMENT,
  MIN_CONFIGURABLE_RETAINED_REVISIONS,
} from "../ports/revision-link.port.ts";
import { mapOutlineNodeRow } from "./mappers/index.ts";

/**
 * Resolves the per-document revision retention window from `INKADE_MAX_RETAINED_REVISIONS`.
 *
 * - Unset / invalid: defaults to {@link MAX_RETAINED_REVISIONS_PER_DOCUMENT} (200).
 * - `"0"`: explicitly disables automatic pruning (keep full archival history).
 * - Positive integer: clamped to `[10, 10_000]`.
 */
export function resolveMaxRetainedRevisionsPerDocument(
  rawEnv: string | undefined = process.env.INKADE_MAX_RETAINED_REVISIONS,
): number {
  const trimmed = rawEnv?.trim();
  if (!trimmed) return MAX_RETAINED_REVISIONS_PER_DOCUMENT;
  if (!/^\d+$/.test(trimmed)) return MAX_RETAINED_REVISIONS_PER_DOCUMENT;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) return MAX_RETAINED_REVISIONS_PER_DOCUMENT;
  if (parsed === 0) return 0;
  return Math.min(
    MAX_CONFIGURABLE_RETAINED_REVISIONS,
    Math.max(MIN_CONFIGURABLE_RETAINED_REVISIONS, parsed),
  );
}

/**
 * Bounded revision retention.
 *
 * Every outline mutation stores a full rendered Markdown body **and** the complete node array, and
 * nothing ever deleted a row: a 1 000-node daily outline edited 20×/day grew ~2.4 GB of SQLite text
 * per document per year. Keep the newest `keep` snapshots per document (default 200, configurable
 * via `INKADE_MAX_RETAINED_REVISIONS`, or `0` to disable pruning); the list API is bounded
 * separately and `getRevision(version)` only ever reads one row.
 */
export function pruneDocumentRevisionsSync(
  db: InkadeSqliteDb,
  documentId: string,
  keep = resolveMaxRetainedRevisionsPerDocument(),
): number {
  if (keep <= 0) return 0;
  const cutoff = db
    .select({ version: documentRevisions.version })
    .from(documentRevisions)
    .where(eq(documentRevisions.documentId, documentId))
    .orderBy(desc(documentRevisions.version))
    .limit(1)
    .offset(keep)
    .get();
  if (!cutoff) return 0;
  const result = db
    .delete(documentRevisions)
    .where(
      and(
        eq(documentRevisions.documentId, documentId),
        lte(documentRevisions.version, cutoff.version),
      ),
    )
    .returning({ id: documentRevisions.id })
    .all();
  return result.length;
}

function loadActiveOutlineNodesSync(
  db: InkadeSqliteDb,
  documentId: string,
): OutlineNode[] {
  return db
    .select()
    .from(outlineNodes)
    .where(and(eq(outlineNodes.documentId, documentId), isNull(outlineNodes.deletedAt)))
    .orderBy(asc(outlineNodes.orderKey), asc(outlineNodes.id))
    .all()
    .map(mapOutlineNodeRow);
}

export function ensureOutlineBaselineRevisionSync(
  db: InkadeSqliteDb,
  doc: { readonly id: string; readonly version: number; readonly createdAt: string },
  ts: string,
): void {
  const authoritativeDoc =
    db
      .select({
        id: documents.id,
        version: documents.version,
        createdAt: documents.createdAt,
      })
      .from(documents)
      .where(eq(documents.id, doc.id))
      .get() ?? doc;

  const existing = db
    .select()
    .from(documentRevisions)
    .where(
      and(
        eq(documentRevisions.documentId, authoritativeDoc.id),
        eq(documentRevisions.version, authoritativeDoc.version),
      ),
    )
    .get();

  const activeNodes = loadActiveOutlineNodesSync(db, authoritativeDoc.id);
  const md = renderOutlineNodesToMarkdown(activeNodes);
  const snapshotJson = JSON.stringify(activeNodes);

  if (!existing) {
    db.insert(documentRevisions)
      .values({
        id: createId(ID_PREFIXES.revision),
        documentId: authoritativeDoc.id,
        version: authoritativeDoc.version,
        contentMarkdown: md,
        outlineSnapshotJson: snapshotJson,
        changeSummary: "Baseline outline snapshot",
        actorType: "system",
        actorId: null,
        batchId: null,
        executionMode: "autonomous",
        reversedByAuditId: null,
        createdAt: authoritativeDoc.createdAt || ts,
      })
      .run();
    return;
  }

  if (existing.outlineSnapshotJson === null) {
    db.update(documentRevisions)
      .set({ contentMarkdown: md, outlineSnapshotJson: snapshotJson })
      .where(eq(documentRevisions.id, existing.id))
      .run();
  }
}

export function recordOutlinePostMutationRevisionSync(
  db: InkadeSqliteDb,
  params: {
    readonly documentId: string;
    readonly currentVersion: number;
    readonly actorType: ActorType;
    readonly actorId: string | null;
    readonly changeSummary: string;
    readonly batchId?: AuditBatchId | null | undefined;
    readonly executionMode?: ExecutionMode | undefined;
    readonly ts: string;
    readonly updateLastEditedBy?: boolean | undefined;
  },
): typeof documentRevisions.$inferSelect {
  const activeNodes = loadActiveOutlineNodesSync(db, params.documentId);
  const md = renderOutlineNodesToMarkdown(activeNodes);
  const snapshotJson = JSON.stringify(activeNodes);

  const updatedDocRows = db
    .update(documents)
    .set({
      version: sql`${documents.version} + 1`,
      updatedAt: params.ts,
      ...(params.updateLastEditedBy !== false ? { lastEditedByType: params.actorType } : {}),
    })
    .where(eq(documents.id, params.documentId))
    .returning({ version: documents.version })
    .all();

  const nextVersion = updatedDocRows[0]?.version;
  if (nextVersion === undefined) {
    throw new InkadeError("NOT_FOUND", `Document "${params.documentId}" not found`);
  }

  const revId = createId(ID_PREFIXES.revision);
  const row: typeof documentRevisions.$inferInsert = {
    id: revId,
    documentId: params.documentId,
    version: nextVersion,
    contentMarkdown: md,
    outlineSnapshotJson: snapshotJson,
    changeSummary: params.changeSummary,
    actorType: params.actorType,
    actorId: params.actorId,
    batchId: params.batchId ?? null,
    executionMode: params.executionMode ?? "autonomous",
    reversedByAuditId: null,
    createdAt: params.ts,
  };
  db.insert(documentRevisions).values(row).run();
  pruneDocumentRevisionsSync(db, params.documentId);

  const inserted = db
    .select()
    .from(documentRevisions)
    .where(eq(documentRevisions.id, revId))
    .get();
  if (!inserted) {
    throw new InkadeError("INTERNAL_ERROR", "Failed to read newly created outline revision");
  }
  return inserted;
}
