import { and, eq, inArray, isNull } from "drizzle-orm";
import { asDocumentId, asSpaceId } from "@inkade/core";
import {
  adeThreadBindings,
  attachments,
  documentArtifacts,
  documentAssets,
  documentHighlights,
  documents,
  highlightComments,
  outlineNodes,
} from "../../schema/sqlite.ts";
import type { SyncHydratedEntityItem } from "../ports/sync.port.ts";
import { chunkIdsForInArray, loadTagsForDocumentsSync, loadTriageForDocumentsSync } from "./helpers.ts";
import {
  mapAttachmentRow,
  mapDocumentArtifactRow,
  mapDocumentAssetRow,
  mapDocumentRow,
  mapHighlightCommentRow,
  mapHighlightRow,
  mapOutlineNodeRow,
  mapThreadBindingRow,
} from "./mappers/index.ts";
import {
  loadRowsByIds,
  loadAllowedDocumentMeta,
  type SyncHydrateContext,
  type SyncSeqMap,
} from "./sync-hydrate-core.ts";
import { isDocAllowedByScope } from "./sync-hydrate-scope.ts";

/** Hydrates `document` rows (embeds tags + triage, strict visibility/active filter). */
export function hydrateDocumentEntities(
  hydrate: SyncHydrateContext,
  docMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!docMap || docMap.size === 0) return [];
  const results: SyncHydratedEntityItem[] = [];
  for (const chunk of chunkIdsForInArray([...docMap.keys()])) {
    const rows = hydrate.ctx.db
      .select()
      .from(documents)
      .where(and(eq(documents.workspaceId, hydrate.workspaceId), inArray(documents.id, chunk)))
      .all();
    const rowIds = rows.map((row) => row.id);
    const tagsMap = loadTagsForDocumentsSync(hydrate.ctx.db, rowIds);
    const triageMap = loadTriageForDocumentsSync(hydrate.ctx.db, rowIds);
    for (const row of rows) {
      const tags = tagsMap.get(row.id) ?? [];
      if (!isDocAllowedByScope(row, tags, hydrate.scope)) continue;
      results.push({
        entityType: "document",
        entityId: row.id,
        syncSeq: docMap.get(row.id)!,
        spaceId: asSpaceId(row.spaceId),
        documentId: asDocumentId(row.id),
        data: mapDocumentRow(row, tags, triageMap.get(row.id)),
      });
    }
  }
  return results;
}

/** Shared hydrator for entity families that are keyed by `documentId` and scope-gated by it. */
function hydrateDocumentDependents<T>(
  hydrate: SyncHydrateContext,
  map: SyncSeqMap | undefined,
  entityType: SyncHydratedEntityItem["entityType"],
  readRows: (ids: readonly string[]) => readonly T[],
  documentIdOf: (row: T) => string | null,
  mapRow: (row: T) => unknown,
): SyncHydratedEntityItem[] {
  if (!map || map.size === 0) return [];
  const rows = loadRowsByIds([...map.keys()], readRows);
  const docIds = rows
    .map(documentIdOf)
    .filter((id): id is string => id !== null);
  const allowedDocs = loadAllowedDocumentMeta(hydrate, docIds);
  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const documentId = documentIdOf(row);
    if (documentId === null) continue;
    const docMeta = allowedDocs.get(documentId);
    if (!docMeta) continue;
    results.push({
      entityType,
      entityId: (row as { readonly id: string }).id,
      syncSeq: map.get((row as { readonly id: string }).id)!,
      spaceId: asSpaceId(docMeta.spaceId),
      documentId: asDocumentId(documentId),
      data: mapRow(row),
    });
  }
  return results;
}

/** Hydrates active `outline_node` rows whose parent document stays in scope. */
export function hydrateOutlineNodeEntities(
  hydrate: SyncHydrateContext,
  nodeMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  return hydrateDocumentDependents(
    hydrate,
    nodeMap,
    "outline_node",
    (ids) =>
      loadRowsByIds(ids, (chunk) =>
        hydrate.ctx.db
          .select()
          .from(outlineNodes)
          .where(and(inArray(outlineNodes.id, chunk), isNull(outlineNodes.deletedAt)))
          .all(),
      ),
    (row) => row.documentId,
    mapOutlineNodeRow,
  );
}

/** Hydrates `document_highlight` rows whose parent document stays in scope. */
export function hydrateHighlightEntities(
  hydrate: SyncHydrateContext,
  hlMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  return hydrateDocumentDependents(
    hydrate,
    hlMap,
    "document_highlight",
    (ids) =>
      loadRowsByIds(ids, (chunk) =>
        hydrate.ctx.db
          .select()
          .from(documentHighlights)
          .where(
            and(
              eq(documentHighlights.workspaceId, hydrate.workspaceId),
              inArray(documentHighlights.id, chunk),
            ),
          )
          .all(),
      ),
    (row) => row.documentId,
    mapHighlightRow,
  );
}

/** Hydrates `highlight_comment` rows whose parent document stays in scope. */
export function hydrateHighlightCommentEntities(
  hydrate: SyncHydrateContext,
  cmtMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  return hydrateDocumentDependents(
    hydrate,
    cmtMap,
    "highlight_comment",
    (ids) =>
      loadRowsByIds(ids, (chunk) =>
        hydrate.ctx.db
          .select()
          .from(highlightComments)
          .where(
            and(
              eq(highlightComments.workspaceId, hydrate.workspaceId),
              inArray(highlightComments.id, chunk),
            ),
          )
          .all(),
      ),
    (row) => row.documentId,
    mapHighlightCommentRow,
  );
}

/** Hydrates `document_artifact` rows whose parent document stays in scope. */
export function hydrateArtifactEntities(
  hydrate: SyncHydrateContext,
  artMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  return hydrateDocumentDependents(
    hydrate,
    artMap,
    "document_artifact",
    (ids) =>
      loadRowsByIds(ids, (chunk) =>
        hydrate.ctx.db
          .select()
          .from(documentArtifacts)
          .where(
            and(
              eq(documentArtifacts.workspaceId, hydrate.workspaceId),
              inArray(documentArtifacts.id, chunk),
              isNull(documentArtifacts.deletedAt),
            ),
          )
          .all(),
      ),
    (row) => row.documentId,
    mapDocumentArtifactRow,
  );
}

/** Hydrates `thread_binding` rows whose parent document stays in scope. */
export function hydrateThreadBindingEntities(
  hydrate: SyncHydrateContext,
  bndMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  return hydrateDocumentDependents(
    hydrate,
    bndMap,
    "thread_binding",
    (ids) =>
      loadRowsByIds(ids, (chunk) =>
        hydrate.ctx.db
          .select()
          .from(adeThreadBindings)
          .where(
            and(
              eq(adeThreadBindings.workspaceId, hydrate.workspaceId),
              inArray(adeThreadBindings.id, chunk),
            ),
          )
          .all(),
      ),
    (row) => row.documentId,
    mapThreadBindingRow,
  );
}

/**
 * Hydrates `attachment_meta` rows. Document-attached rows inherit the document scope gate;
 * workspace-level (unattached) rows are only emitted under a wildcard space scope.
 */
export function hydrateAttachmentEntities(
  hydrate: SyncHydrateContext,
  attMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!attMap || attMap.size === 0) return [];
  const rows = loadRowsByIds([...attMap.keys()], (chunk) =>
    hydrate.ctx.db
      .select()
      .from(attachments)
      .where(and(eq(attachments.workspaceId, hydrate.workspaceId), inArray(attachments.id, chunk)))
      .all(),
  );
  const docIds = rows.map((row) => row.documentId).filter((id): id is string => id !== null);
  const allowedDocs = loadAllowedDocumentMeta(hydrate, docIds);
  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    if (row.documentId === null) {
      if (hydrate.scope.allowedSpaceIds !== "*") continue;
      results.push({
        entityType: "attachment_meta",
        entityId: row.id,
        syncSeq: attMap.get(row.id)!,
        spaceId: null,
        documentId: null,
        data: mapAttachmentRow(row),
      });
      continue;
    }
    const docMeta = allowedDocs.get(row.documentId);
    if (!docMeta) continue;
    results.push({
      entityType: "attachment_meta",
      entityId: row.id,
      syncSeq: attMap.get(row.id)!,
      spaceId: asSpaceId(docMeta.spaceId),
      documentId: asDocumentId(row.documentId),
      data: mapAttachmentRow(row),
    });
  }
  return results;
}

/** Strips the unbounded, server-only `extractedPages` payload from a sync asset payload. */
function toSyncSafeAsset(mapped: { readonly extractedPages?: unknown }): Record<string, unknown> {
  const { extractedPages: _stripped, ...syncSafeAsset } = mapped;
  return syncSafeAsset;
}

/**
 * Hydrates `document_asset` rows. `extractedPages` (potentially unbounded page images) is
 * explicitly stripped because it is a server-only payload that must never reach a replica.
 */
export function hydrateDocumentAssetEntities(
  hydrate: SyncHydrateContext,
  assetMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!assetMap || assetMap.size === 0) return [];
  const rows = loadRowsByIds([...assetMap.keys()], (chunk) =>
    hydrate.ctx.db
      .select()
      .from(documentAssets)
      .where(and(eq(documentAssets.workspaceId, hydrate.workspaceId), inArray(documentAssets.id, chunk)))
      .all(),
  );
  const docIds = rows
    .map((row) => row.companionDocumentId)
    .filter((id): id is string => id !== null);
  const allowedDocs = loadAllowedDocumentMeta(hydrate, docIds);
  const attachmentRows = loadRowsByIds([...new Set(rows.map((row) => row.attachmentId))], (chunk) =>
    hydrate.ctx.db.select().from(attachments).where(inArray(attachments.id, chunk)).all(),
  );
  const attachmentById = new Map(attachmentRows.map((row) => [row.id, row]));
  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const docMeta = row.companionDocumentId ? allowedDocs.get(row.companionDocumentId) : null;
    if (row.companionDocumentId && !docMeta) continue;
    if (!row.companionDocumentId && hydrate.scope.allowedSpaceIds !== "*") continue;
    const mapped = mapDocumentAssetRow(row, attachmentById.get(row.attachmentId) ?? null);
    results.push({
      entityType: "document_asset",
      entityId: row.id,
      syncSeq: assetMap.get(row.id)!,
      spaceId: docMeta ? asSpaceId(docMeta.spaceId) : null,
      documentId: row.companionDocumentId ? asDocumentId(row.companionDocumentId) : null,
      data: toSyncSafeAsset(mapped),
    });
  }
  return results;
}
