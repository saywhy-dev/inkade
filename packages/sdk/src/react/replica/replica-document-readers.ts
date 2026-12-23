import type { DocumentId, DocumentRecord, OutlineNode } from "@inkade/core";
import { stripMarkdownToExcerpt, stripMarkdownToPlainText, CORE_ENTITY_TYPES } from "@inkade/core/pure";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import {
  compareLexicalAsc,
  parseStoredEntity,
} from "./replica-reader-primitives.ts";

export interface ReplicaDocumentSnapshot {
  readonly document: DocumentRecord;
  readonly syncSeq: number;
}

export function normalizeStoredDocument(doc: DocumentRecord): DocumentRecord {
  const contentMarkdown = typeof doc.contentMarkdown === "string" ? doc.contentMarkdown : "";
  const contentText =
    typeof doc.contentText === "string" ? doc.contentText : stripMarkdownToPlainText(contentMarkdown);
  const excerpt =
    typeof doc.excerpt === "string" && doc.excerpt.length > 0
      ? doc.excerpt
      : stripMarkdownToExcerpt(contentMarkdown);
  return { ...doc, contentMarkdown, contentText, excerpt };
}

/** Reads a full `DocumentRecord` plus its replica pull metadata by `documentId`. */
export async function readReplicaDocumentSnapshot(
  replicaStore: LocalReplicaStore,
  documentId: DocumentId,
): Promise<ReplicaDocumentSnapshot | null> {
  const entity = await replicaStore.getEntity("document", documentId);
  if (!entity) return null;
  const doc = parseStoredEntity("document", entity.data);
  if (!doc) return null;
  return { document: normalizeStoredDocument(doc), syncSeq: entity.syncSeq };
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

/** Reads active outline nodes for a document using V2 `scopeRootType`/`scopeRootId` filter. */
export async function readReplicaOutlineNodes(
  replicaStore: LocalReplicaStore,
  documentId: DocumentId,
): Promise<OutlineNode[]> {
  const entities = await replicaStore.listEntities("outline_node", {
    scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
    scopeRootId: documentId,
  });
  const nodes: OutlineNode[] = [];
  for (const entity of entities) {
    const node = parseStoredEntity("outline_node", entity.data);
    if (node && node.documentId === documentId && node.deletedAt === null) {
      nodes.push(node);
    }
  }
  return sortOutlineNodes(nodes);
}

export interface ReplicaOutlineSnapshot {
  readonly nodes: OutlineNode[];
  readonly serverAuthoritative: boolean;
}

/** Reads a document's outline node set together with its server-authority marker. */
export async function readReplicaOutlineSnapshot(
  replicaStore: LocalReplicaStore,
  documentId: DocumentId,
  documentSyncSeq?: number,
): Promise<ReplicaOutlineSnapshot> {
  const [resolvedDocSyncSeq, entities] = await Promise.all([
    documentSyncSeq !== undefined
      ? Promise.resolve(documentSyncSeq)
      : replicaStore.getEntity("document", documentId).then((entity) => entity?.syncSeq ?? 0),
    replicaStore.listEntities("outline_node", {
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: documentId,
    }),
  ]);
  const nodes: OutlineNode[] = [];
  let serverAuthoritative = resolvedDocSyncSeq > 0;
  for (const entity of entities) {
    if (entity.syncSeq > 0) serverAuthoritative = true;
    const node = parseStoredEntity("outline_node", entity.data);
    if (node && node.documentId === documentId && node.deletedAt === null) {
      nodes.push(node);
    }
  }
  return { nodes: sortOutlineNodes(nodes), serverAuthoritative };
}
