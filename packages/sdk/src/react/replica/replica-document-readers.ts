import {
  extractExcerpt,
  markdownToPlainText,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import {
  compareLexicalAsc,
  isStoredDocumentRecord,
  isStoredOutlineNode,
} from "./replica-reader-primitives.ts";

/**
 * Document and outline-node replica readers.
 *
 * They live apart from {@link ./replica-readers.ts} because both sides need the same row guards,
 * and the hydration freshness rules need the replica provenance (`syncSeq`) these readers expose.
 */

export interface ReplicaDocumentSnapshot {
  readonly document: DocumentRecord;
  /**
   * Server sequence this row was pulled at. `0` marks an optimistic local write that the server
   * has not acknowledged yet, so it must never outrank a server-fetched QueryCache entry.
   */
  readonly syncSeq: number;
}

function normalizeStoredDocument(doc: DocumentRecord): DocumentRecord {
  const contentMarkdown = typeof doc.contentMarkdown === "string" ? doc.contentMarkdown : "";
  const contentText =
    typeof doc.contentText === "string" ? doc.contentText : markdownToPlainText(contentMarkdown);
  const excerpt =
    typeof doc.excerpt === "string" && doc.excerpt.length > 0
      ? doc.excerpt
      : extractExcerpt(contentMarkdown);
  return { ...doc, contentMarkdown, contentText, excerpt };
}

/** Reads a full `DocumentRecord` plus its replica pull metadata by `documentId`. */
export async function readReplicaDocumentSnapshot(
  replicaStore: LocalReplicaStore,
  documentId: DocumentId,
): Promise<ReplicaDocumentSnapshot | null> {
  const entity = await replicaStore.getEntity("document", documentId);
  if (!entity || !isStoredDocumentRecord(entity.data)) return null;
  return { document: normalizeStoredDocument(entity.data), syncSeq: entity.syncSeq };
}

/** Reads a full `DocumentRecord` from `LocalReplicaStore` by `documentId`. */
export async function readReplicaDocument(
  replicaStore: LocalReplicaStore,
  documentId: DocumentId,
): Promise<DocumentRecord | null> {
  const snapshot = await readReplicaDocumentSnapshot(replicaStore, documentId);
  return snapshot?.document ?? null;
}

function sortOutlineNodes(nodes: readonly OutlineNode[]): OutlineNode[] {
  return [...nodes].sort((a, b) => {
    const orderCmp = compareLexicalAsc(a.orderKey, b.orderKey);
    return orderCmp !== 0 ? orderCmp : compareLexicalAsc(a.id, b.id);
  });
}

/** Reads active outline nodes for a document sorted by `(orderKey ASC, id ASC)`. */
export async function readReplicaOutlineNodes(
  replicaStore: LocalReplicaStore,
  documentId: DocumentId,
): Promise<OutlineNode[]> {
  const entities = await replicaStore.listEntities("outline_node", { documentId });
  const nodes: OutlineNode[] = [];
  for (const entity of entities) {
    if (isStoredOutlineNode(entity.data) && entity.data.deletedAt === null) {
      nodes.push(entity.data);
    }
  }
  return sortOutlineNodes(nodes);
}

export interface ReplicaOutlineSnapshot {
  readonly nodes: OutlineNode[];
  /**
   * Whether the row set (document row or any outline node, including tombstones) was pulled from
   * the server (`syncSeq > 0`).
   *
   * A server-sourced set is authoritative for its document version: it is the node tree the server
   * holds, so it may legitimately be *smaller* than the QueryCache copy (remote deletion) or hold
   * different text at the same version (remote in-place edit). A purely optimistic local set
   * (`syncSeq === 0`) carries no such guarantee and keeps the legacy monotonic admission rules.
   */
  readonly serverAuthoritative: boolean;
}

/**
 * Reads a document's outline node set together with its server-authority marker.
 *
 * Pass the document row's `syncSeq` when the caller already read it (hydration always has), so the
 * node read is the only storage hit.
 */
export async function readReplicaOutlineSnapshot(
  replicaStore: LocalReplicaStore,
  documentId: DocumentId,
  documentSyncSeq?: number,
): Promise<ReplicaOutlineSnapshot> {
  const [resolvedDocSyncSeq, entities] = await Promise.all([
    documentSyncSeq !== undefined
      ? Promise.resolve(documentSyncSeq)
      : replicaStore.getEntity("document", documentId).then((entity) => entity?.syncSeq ?? 0),
    replicaStore.listEntities("outline_node", { documentId }),
  ]);
  const nodes: OutlineNode[] = [];
  let serverAuthoritative = resolvedDocSyncSeq > 0;
  for (const entity of entities) {
    if (entity.syncSeq > 0) serverAuthoritative = true;
    if (isStoredOutlineNode(entity.data) && entity.data.deletedAt === null) {
      nodes.push(entity.data);
    }
  }
  return { nodes: sortOutlineNodes(nodes), serverAuthoritative };
}
