import { CORE_ENTITY_TYPES, isPlainRecord, type EntityRef, type OpenEntityType } from "@inkade/core";
import { DOCUMENT_KINDS } from "@inkade/core/pure";
import { buildSearchDocInputFromRecord } from "../core/engine-helpers.ts";
import {
  aggregateOutlineNodesPlainText,
  isDocumentHiddenFromSearch,
  resolveOutlineNodeDocumentId,
} from "../core/rebase-replica.ts";
import type {
  ReplicaQueryEntity,
  SqliteBatchStatement,
  SqliteExecutor,
  StoredSyncEntity,
  SyncSearchDocInput,
} from "../types/index.ts";
import {
  buildSqliteFtsDeleteStatementsForMappedRows,
  buildSqliteFtsUpsertStatements,
  fetchSqliteFtsRowids,
} from "./fts-search.ts";
import { makeReplicaEntityKey } from "./replica-mappers.ts";
import { isSqlitePlainRecord, parseJsonUnknown, runSqliteBatchInTx } from "./tx.ts";

const OUTLINE_SYNC_IN_CHUNK_SIZE = 500;
const OUTLINE_NODE_KEY_PREFIX = "outline_node:";
const EMPTY_NODE_MAP: ReadonlyMap<string, Record<string, unknown>> = new Map();

export interface OutlineParentDocRow {
  readonly entity_id: string;
  readonly space_id: string | null;
  readonly updated_at: string;
  readonly data_json: string;
}

interface OutlineNodeParentRefRow {
  readonly scope_root_type: string | null;
  readonly scope_root_id: string | null;
  readonly data_json: string;
}

export interface LiveOutlineParentDoc {
  readonly docId: string;
  readonly spaceId: string | null;
  readonly updatedAt: string;
  readonly data: Record<string, unknown>;
}

export interface OutlineParentSnapshotRef {
  readonly scopeRootType: OpenEntityType | null;
  readonly scopeRootId: string | null;
}

export interface OutlineApplyState {
  readonly parentDocsById: Map<string, LiveOutlineParentDoc>;
  readonly nodesByDocId: Map<string, Map<string, Record<string, unknown>>>;
  readonly affectedDocIds: Set<string>;
  readonly postBatchDocIds: Set<string>;
  readonly skippedDocIds: Set<string>;
}

export function createOutlineApplyState(
  parentDocsById: Map<string, LiveOutlineParentDoc>,
  nodesByDocId: Map<string, Map<string, Record<string, unknown>>>,
): OutlineApplyState {
  return {
    parentDocsById,
    nodesByDocId,
    affectedDocIds: new Set<string>(),
    postBatchDocIds: new Set<string>(),
    skippedDocIds: new Set<string>(),
  };
}

/**
 * Identifies document payloads whose FTS body must be aggregated from live child `outline_node`s
 * rather than indexed from the document row's own empty text columns.
 */
function isOutlineDocumentData(data: unknown): boolean {
  return (
    isPlainRecord(data) &&
    DOCUMENT_KINDS.is(data.kind) &&
    data.kind === DOCUMENT_KINDS.byKey.Outline
  );
}

/**
 * Collects document IDs requiring FTS rowid lookups plus missing outline parent/node preload IDs.
 */
export function collectOutlinePreloadIds(entries: readonly ReplicaQueryEntity[]): {
  readonly uniqueDocIds: Set<string>;
  readonly missingOutlineParentIds: string[];
  readonly candidateOutlineDocIds: string[];
} {
  const uniqueDocIds = new Set<string>();
  const entryDocIds = new Set<string>();
  const candidateOutlineDocIds = new Set<string>();

  for (const entry of entries) {
    if (entry.entityType === CORE_ENTITY_TYPES.byKey.Document) {
      entryDocIds.add(entry.entityId);
      uniqueDocIds.add(entry.entityId);
      if (isOutlineDocumentData(entry.data)) {
        candidateOutlineDocIds.add(entry.entityId);
      }
    } else if (entry.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
      const dataRec = isSqlitePlainRecord(entry.data) ? entry.data : null;
      const docId = resolveOutlineNodeDocumentId(entry.scopeRootType, entry.scopeRootId, dataRec);
      if (docId) {
        candidateOutlineDocIds.add(docId);
        uniqueDocIds.add(docId);
      }
    }
  }

  const candidateList = [...candidateOutlineDocIds];
  return {
    uniqueDocIds,
    missingOutlineParentIds: candidateList.filter((id) => !entryDocIds.has(id)),
    candidateOutlineDocIds: candidateList,
  };
}

/**
 * Updates pending FTS state when a `document` entry is accepted inside `applyEntriesMonotonicInTx`.
 */
export function recordAppliedDocumentForFts(
  entry: ReplicaQueryEntity,
  pendingDocFts: Map<string, SyncSearchDocInput | null>,
  outlineState: OutlineApplyState,
  extractDocFts: (doc: StoredSyncEntity) => SyncSearchDocInput | null,
): void {
  const dataRec = isSqlitePlainRecord(entry.data) ? entry.data : null;
  if (dataRec && isOutlineDocumentData(dataRec)) {
    pendingDocFts.delete(entry.entityId);
    outlineState.affectedDocIds.add(entry.entityId);
    outlineState.parentDocsById.set(entry.entityId, {
      docId: entry.entityId,
      spaceId: entry.spaceId,
      updatedAt: entry.updatedAt,
      data: dataRec,
    });
    return;
  }
  outlineState.affectedDocIds.delete(entry.entityId);
  outlineState.parentDocsById.delete(entry.entityId);
  pendingDocFts.set(entry.entityId, extractDocFts(entry));
}

/**
 * Updates pending outline FTS state when an `outline_node` entry is accepted (including reparents).
 */
export function recordAppliedOutlineNodeForFts(
  entry: ReplicaQueryEntity,
  existingSnapshot: OutlineParentSnapshotRef | null,
  outlineState: OutlineApplyState,
): void {
  const dataRec = isSqlitePlainRecord(entry.data) ? entry.data : null;
  const docId = resolveOutlineNodeDocumentId(entry.scopeRootType, entry.scopeRootId, dataRec);
  if (
    existingSnapshot?.scopeRootType === CORE_ENTITY_TYPES.byKey.Document &&
    existingSnapshot.scopeRootId &&
    existingSnapshot.scopeRootId !== docId
  ) {
    outlineState.nodesByDocId.get(existingSnapshot.scopeRootId)?.delete(entry.entityId);
    outlineState.postBatchDocIds.add(existingSnapshot.scopeRootId);
  }
  if (!docId) return;

  outlineState.affectedDocIds.add(docId);
  let docMap = outlineState.nodesByDocId.get(docId);
  if (!docMap) {
    docMap = new Map<string, Record<string, unknown>>();
    outlineState.nodesByDocId.set(docId, docMap);
  }
  if (dataRec) {
    docMap.set(entry.entityId, dataRec);
  } else {
    docMap.delete(entry.entityId);
  }
  if (outlineState.skippedDocIds.has(docId) && !outlineState.parentDocsById.has(docId)) {
    outlineState.postBatchDocIds.add(docId);
  }
}

/**
 * Appends inline outline FTS upsert/delete statements for docs ready to commit in the same batch.
 */
export function appendInlineOutlineFtsStatements(
  writeStmts: SqliteBatchStatement[],
  outlineState: OutlineApplyState,
  ftsRowidByDocId: ReadonlyMap<string, number | bigint>,
): void {
  const inlineOutlineIds = new Set<string>();
  for (const docId of outlineState.affectedDocIds) {
    if (!outlineState.postBatchDocIds.has(docId)) {
      inlineOutlineIds.add(docId);
    }
  }
  if (inlineOutlineIds.size === 0) return;
  writeStmts.push(
    ...buildOutlineFtsStatementsFromState(
      inlineOutlineIds,
      outlineState.parentDocsById,
      outlineState.nodesByDocId,
      ftsRowidByDocId,
    ),
  );
}

/**
 * Syncs remaining affected outline documents after deletes/reparents while skipping deleted docs.
 */
export async function finalizePostBatchOutlineFtsInTx(
  tx: SqliteExecutor,
  outlineState: OutlineApplyState,
  deletedByKey: ReadonlyMap<string, EntityRef>,
): Promise<void> {
  for (const docId of outlineState.postBatchDocIds) {
    outlineState.affectedDocIds.add(docId);
  }
  for (const ref of deletedByKey.values()) {
    if (ref.entityType === CORE_ENTITY_TYPES.byKey.Document) {
      outlineState.affectedDocIds.delete(ref.entityId);
    }
  }
  if (outlineState.affectedDocIds.size > 0) {
    await syncOutlineDocumentFtsInTx(tx, outlineState.affectedDocIds);
  }
}

/**
 * Builds parameterized statements to preload outline parent documents and child `outline_node`
 * rows inside `preloadApplyContextInTx`, keeping mixed article/outline batches within 4 RPCs.
 */
export function buildOutlinePreloadStatements(
  missingParentDocIds: readonly string[],
  nodeParentDocIds: readonly string[],
): {
  readonly statements: SqliteBatchStatement[];
  readonly parentEndOffset: number;
} {
  const statements: SqliteBatchStatement[] = [];
  for (let i = 0; i < missingParentDocIds.length; i += OUTLINE_SYNC_IN_CHUNK_SIZE) {
    const chunk = missingParentDocIds.slice(i, i + OUTLINE_SYNC_IN_CHUNK_SIZE);
    const entityKeys = chunk.map((id) => makeReplicaEntityKey("document", id));
    const placeholders = entityKeys.map(() => "?").join(", ");
    statements.push({
      kind: "all",
      sql: `SELECT entity_id, space_id, updated_at, data_json
            FROM local_replica_entities
            WHERE entity_key IN (${placeholders})`,
      params: entityKeys,
    });
  }
  const parentEndOffset = statements.length;
  for (let i = 0; i < nodeParentDocIds.length; i += OUTLINE_SYNC_IN_CHUNK_SIZE) {
    const chunk = nodeParentDocIds.slice(i, i + OUTLINE_SYNC_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    statements.push({
      kind: "all",
      sql: `SELECT entity_id, scope_root_id, data_json
            FROM local_replica_entities
            WHERE entity_type = 'outline_node'
              AND scope_root_type = 'document'
              AND scope_root_id IN (${placeholders})`,
      params: chunk,
    });
  }
  return { statements, parentEndOffset };
}

/**
 * Parses a preloaded parent document row into a `LiveOutlineParentDoc` if `kind === "outline"`.
 */
export function parseOutlineParentDocRow(
  row: Record<string, unknown>,
): LiveOutlineParentDoc | null {
  const docId = row["entity_id"];
  const dataJson = row["data_json"];
  if (typeof docId !== "string" || typeof dataJson !== "string") return null;
  const parsed = parseJsonUnknown(dataJson);
  if (!isSqlitePlainRecord(parsed) || parsed.kind !== DOCUMENT_KINDS.byKey.Outline) return null;
  return {
    docId,
    spaceId: typeof row["space_id"] === "string" ? row["space_id"] : null,
    updatedAt: typeof row["updated_at"] === "string" ? row["updated_at"] : "",
    data: parsed,
  };
}

/**
 * Appends preloaded `outline_node` rows into `nodesByDocId`.
 */
export function collectOutlineNodeBodyRows(
  rows: readonly Record<string, unknown>[],
  nodesByDocId: Map<string, Map<string, Record<string, unknown>>>,
): void {
  for (const row of rows) {
    const entityId = row["entity_id"];
    const scopeRootId = row["scope_root_id"];
    const dataJson = row["data_json"];
    if (
      typeof entityId !== "string" ||
      typeof scopeRootId !== "string" ||
      typeof dataJson !== "string"
    ) {
      continue;
    }
    const parsed = parseJsonUnknown(dataJson);
    if (!isSqlitePlainRecord(parsed)) continue;
    let docMap = nodesByDocId.get(scopeRootId);
    if (!docMap) {
      docMap = new Map<string, Record<string, unknown>>();
      nodesByDocId.set(scopeRootId, docMap);
    }
    docMap.set(entityId, parsed);
  }
}

/**
 * Builds parameterized FTS upsert/delete statements for outline documents from in-memory
 * post-merge state (shared by both single-batch `writeStmts` and `syncOutlineDocumentFtsInTx`).
 */
function buildOutlineFtsStatementsFromState(
  docIds: ReadonlySet<string>,
  parentDocsById: ReadonlyMap<string, LiveOutlineParentDoc>,
  nodesByDocId: ReadonlyMap<string, ReadonlyMap<string, Record<string, unknown>>>,
  ftsRowidByDocId: ReadonlyMap<string, number | bigint>,
): SqliteBatchStatement[] {
  const docIdsToDeleteFts: string[] = [];
  const docsToUpsert: SyncSearchDocInput[] = [];

  for (const docId of docIds) {
    const doc = parentDocsById.get(docId);
    if (!doc || doc.data.kind !== DOCUMENT_KINDS.byKey.Outline) continue;
    if (isDocumentHiddenFromSearch(doc.data)) {
      docIdsToDeleteFts.push(doc.docId);
      continue;
    }
    const aggregatedText = aggregateOutlineNodesPlainText(
      nodesByDocId.get(doc.docId) ?? EMPTY_NODE_MAP,
    );
    const rawSpaceId =
      typeof doc.data.spaceId === "string" && doc.data.spaceId.length > 0
        ? doc.data.spaceId
        : doc.spaceId;
    const searchDoc = buildSearchDocInputFromRecord({
      ...doc.data,
      id: doc.docId,
      spaceId: rawSpaceId || "spc_unknown",
      updatedAt:
        doc.updatedAt || (typeof doc.data.updatedAt === "string" ? doc.data.updatedAt : ""),
      contentText: aggregatedText,
    });
    if (searchDoc) {
      docsToUpsert.push(searchDoc);
    } else {
      docIdsToDeleteFts.push(doc.docId);
    }
  }

  const stmts: SqliteBatchStatement[] = [];
  const deleteRows: Array<{ readonly doc_id: string; readonly fts_rowid: number | bigint }> = [];
  for (const docId of docIdsToDeleteFts) {
    const existingRowid = ftsRowidByDocId.get(docId);
    if (existingRowid !== undefined) {
      deleteRows.push({ doc_id: docId, fts_rowid: existingRowid });
    }
  }
  if (deleteRows.length > 0) {
    stmts.push(...buildSqliteFtsDeleteStatementsForMappedRows(deleteRows));
  }
  for (const doc of docsToUpsert) {
    stmts.push(...buildSqliteFtsUpsertStatements(doc, ftsRowidByDocId.get(doc.id)));
  }
  return stmts;
}

/**
 * Resolves parent outline document IDs for any `outline_node:*` keys in `keys` before deletion.
 */
export async function collectOutlineParentDocIdsFromKeysInTx(
  tx: SqliteExecutor,
  keys: readonly string[],
  out: Set<string>,
): Promise<void> {
  const nodeKeys = keys.filter((key) => key.startsWith(OUTLINE_NODE_KEY_PREFIX));
  if (nodeKeys.length === 0) return;

  for (let i = 0; i < nodeKeys.length; i += OUTLINE_SYNC_IN_CHUNK_SIZE) {
    const chunk = nodeKeys.slice(i, i + OUTLINE_SYNC_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await tx.all<OutlineNodeParentRefRow>(
      `SELECT scope_root_type, scope_root_id, data_json
       FROM local_replica_entities
       WHERE entity_key IN (${placeholders})`,
      chunk,
    );
    for (const row of rows) {
      let docId = resolveOutlineNodeDocumentId(row.scope_root_type, row.scope_root_id, null);
      if (!docId && row.data_json) {
        const parsed = parseJsonUnknown(row.data_json);
        if (isSqlitePlainRecord(parsed)) {
          docId = resolveOutlineNodeDocumentId(row.scope_root_type, row.scope_root_id, parsed);
        }
      }
      if (docId) {
        out.add(docId);
      }
    }
  }
}

/**
 * Rebuilds or deletes `local_replica_fts` rows for the affected outline documents strictly inside
 * the caller's SQLite transaction using post-merge `local_replica_entities` state.
 */
export async function syncOutlineDocumentFtsInTx(
  tx: SqliteExecutor,
  affectedDocIds: ReadonlySet<string>,
): Promise<void> {
  if (affectedDocIds.size === 0) return;
  const docIds = [...affectedDocIds].filter((id) => id.length > 0);
  if (docIds.length === 0) return;

  const parentDocsById = new Map<string, LiveOutlineParentDoc>();
  const liveOutlineDocIds: string[] = [];
  for (let i = 0; i < docIds.length; i += OUTLINE_SYNC_IN_CHUNK_SIZE) {
    const chunk = docIds.slice(i, i + OUTLINE_SYNC_IN_CHUNK_SIZE);
    const entityKeys = chunk.map((id) => makeReplicaEntityKey("document", id));
    const placeholders = entityKeys.map(() => "?").join(", ");
    const rows = await tx.all<OutlineParentDocRow>(
      `SELECT entity_id, space_id, updated_at, data_json
       FROM local_replica_entities
       WHERE entity_key IN (${placeholders})`,
      entityKeys,
    );
    for (const row of rows) {
      const parsedDoc = parseOutlineParentDocRow({ ...row });
      if (!parsedDoc) continue;
      parentDocsById.set(parsedDoc.docId, parsedDoc);
      if (!isDocumentHiddenFromSearch(parsedDoc.data)) {
        liveOutlineDocIds.push(parsedDoc.docId);
      }
    }
  }
  if (parentDocsById.size === 0) return;

  const nodesByDocId = new Map<string, Map<string, Record<string, unknown>>>();
  for (let i = 0; i < liveOutlineDocIds.length; i += OUTLINE_SYNC_IN_CHUNK_SIZE) {
    const chunk = liveOutlineDocIds.slice(i, i + OUTLINE_SYNC_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await tx.all<Record<string, unknown>>(
      `SELECT entity_id, scope_root_id, data_json
       FROM local_replica_entities
       WHERE entity_type = 'outline_node'
         AND scope_root_type = 'document'
         AND scope_root_id IN (${placeholders})`,
      chunk,
    );
    collectOutlineNodeBodyRows(rows, nodesByDocId);
  }

  const mappedRowids = await fetchSqliteFtsRowids(tx, [...parentDocsById.keys()]);
  const rowidByDocId = new Map<string, number | bigint>();
  for (const row of mappedRowids) {
    rowidByDocId.set(row.doc_id, row.fts_rowid);
  }

  const stmts = buildOutlineFtsStatementsFromState(
    new Set(parentDocsById.keys()),
    parentDocsById,
    nodesByDocId,
    rowidByDocId,
  );
  if (stmts.length > 0) {
    await runSqliteBatchInTx(tx, stmts);
  }
}
