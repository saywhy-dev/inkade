import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  asSpaceId,
  type ContentTrustTier,
  type DocumentTriageState,
  type EntityRef,
  type SyncEntityType,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import {
  blobs,
  documentArtifacts,
  documentAssets,
  documents,
  documentTriage,
  objectBlobs,
  entityComments,
  entityLinks,
  entityTags,
  outlineNodes,
} from "../../schema/sqlite.ts";
import type { SyncHydratedEntityItem } from "./stores/sync-audit/types.ts";
import {
  chunkIdsForInArray,
  loadExtractedTextDerivativeMapSync,
  loadTagsForEntitiesSync,
} from "./helpers/index.ts";
import { mapDocumentArtifactRow, mapDocumentAssetSyncRow } from "./mappers/assets.ts";
import {
  mapAttachmentRow,
  mapEntityCommentRow,
  mapEntityLinkRow,
  mapEntityTagRow,
  mapObjectBlobRow,
} from "./mappers/entities.ts";
import { mapDocumentSyncRow, mapOutlineNodeRow } from "./mappers/documents.ts";
import {
  loadAllowedDocumentMeta,
  loadAllowedTargetRoots,
  loadRowsByIds,
  type AllowedTargetRootInfo,
  type SyncHydrateContext,
  type SyncSeqMap,
} from "./sync-hydrate-core.ts";
import { isDocAllowedByScope, isEntitySpaceAllowed, isEntityTypeAllowed, isTrustTierAllowed } from "./sync-hydrate-scope.ts";

function loadDocumentTriageMap(hydrate: SyncHydrateContext, docIds: readonly string[]): Map<string, DocumentTriageState> {
  const map = new Map<string, DocumentTriageState>();
  if (docIds.length === 0) return map;
  for (const row of loadRowsByIds(docIds, (chunk) =>
    hydrate.ctx.db
      .select()
      .from(documentTriage)
      .where(and(eq(documentTriage.workspaceId, hydrate.workspaceId), inArray(documentTriage.documentId, chunk)))
      .all(),
  )) {
    map.set(row.documentId, {
      archived: row.archived,
      snoozedUntil: row.snoozedUntil,
      markedUnread: row.markedUnread,
      noteMarkdown: row.noteMarkdown,
    });
  }
  return map;
}

function hydrateTargetScopedChildren<TRow extends { readonly id: string }>(
  hydrate: SyncHydrateContext,
  seqMap: SyncSeqMap | undefined,
  entityType: SyncEntityType,
  fetchRows: (chunk: readonly string[]) => readonly TRow[],
  getTarget: (row: TRow) => EntityRef,
  getSubtype: (row: TRow) => string | null,
  mapData: (row: TRow) => unknown,
): SyncHydratedEntityItem[] {
  if (!seqMap || seqMap.size === 0) return [];
  const rows = loadRowsByIds([...seqMap.keys()], fetchRows);
  const allowed = loadAllowedTargetRoots(hydrate, rows.map(getTarget));
  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = seqMap.get(row.id);
    if (syncSeq === undefined || !isEntityTypeAllowed(entityType, getSubtype(row), hydrate.scope)) continue;
    const target = getTarget(row);
    const root = allowed.get(`${target.entityType}:${target.entityId}`);
    if (!root) continue;
    results.push({
      entityType,
      entityId: row.id,
      syncSeq,
      scopeRootType: root.scopeRootType,
      scopeRootId: root.scopeRootId,
      spaceId: root.spaceId,
      data: mapData(row),
    });
  }
  return results;
}

export function hydrateDocumentEntities(hydrate: SyncHydrateContext, docMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!docMap || docMap.size === 0) return [];
  const results: SyncHydratedEntityItem[] = [];
  for (const chunk of chunkIdsForInArray([...docMap.keys()])) {
    const rows = hydrate.ctx.db.select().from(documents).where(and(eq(documents.workspaceId, hydrate.workspaceId), inArray(documents.id, chunk))).all();
    const rowIds = rows.map((row) => row.id);
    const tagsMap = loadTagsForEntitiesSync(hydrate.ctx.db, hydrate.workspaceId, "document", rowIds);
    const triageMap = loadDocumentTriageMap(hydrate, rowIds);
    for (const row of rows) {
      const syncSeq = docMap.get(row.id);
      if (syncSeq === undefined) continue;
      const tags = tagsMap.get(row.id) ?? [];
      if (!isDocAllowedByScope(row, tags, hydrate.scope)) continue;
      results.push({
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        entityId: row.id,
        syncSeq,
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: row.id,
        spaceId: asSpaceId(row.spaceId),
        data: mapDocumentSyncRow(row, tags, triageMap.get(row.id) ?? null),
      });
    }
  }
  return results;
}

export function hydrateOutlineNodeEntities(hydrate: SyncHydrateContext, nodeMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!nodeMap || nodeMap.size === 0 || !isEntityTypeAllowed("outline_node", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...nodeMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(outlineNodes).where(and(inArray(outlineNodes.id, chunk), isNull(outlineNodes.deletedAt))).all(),
  );
  const allowedDocs = loadAllowedDocumentMeta(hydrate, rows.map((r) => r.documentId));
  return rows.flatMap((row): SyncHydratedEntityItem[] => {
    const docMeta = allowedDocs.get(row.documentId);
    const syncSeq = nodeMap.get(row.id);
    if (!docMeta || syncSeq === undefined) return [];
    return [{
      entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      entityId: row.id,
      syncSeq,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: row.documentId,
      spaceId: asSpaceId(docMeta.spaceId),
      data: mapOutlineNodeRow(row),
    }];
  });
}

export function hydrateEntityTagEntities(hydrate: SyncHydrateContext, tagMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  return hydrateTargetScopedChildren(
    hydrate,
    tagMap,
    "entity_tag",
    (chunk) => hydrate.ctx.db.select().from(entityTags).where(and(eq(entityTags.workspaceId, hydrate.workspaceId), inArray(entityTags.id, chunk), isNull(entityTags.deletedAt))).all(),
    (r) => ({ entityType: r.entityType, entityId: r.entityId }),
    () => null,
    mapEntityTagRow,
  );
}

export function hydrateEntityCommentEntities(hydrate: SyncHydrateContext, cmtMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  return hydrateTargetScopedChildren(
    hydrate,
    cmtMap,
    "entity_comment",
    (chunk) => hydrate.ctx.db.select().from(entityComments).where(and(eq(entityComments.workspaceId, hydrate.workspaceId), inArray(entityComments.id, chunk), isNull(entityComments.deletedAt))).all(),
    (r) => ({ entityType: r.targetType, entityId: r.targetId }),
    (r) => r.anchorKind,
    mapEntityCommentRow,
  ).filter((item) =>
    isTrustTierAllowed(
      "entity_comment",
      (item.data as { readonly trustTier?: ContentTrustTier }).trustTier,
      hydrate.scope,
    ),
  );
}

export function hydrateObjectBlobEntities(hydrate: SyncHydrateContext, obMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  return hydrateTargetScopedChildren(
    hydrate,
    obMap,
    "object_blob",
    (chunk) => hydrate.ctx.db.select().from(objectBlobs).where(and(eq(objectBlobs.workspaceId, hydrate.workspaceId), inArray(objectBlobs.id, chunk), isNull(objectBlobs.deletedAt))).all(),
    (r) => ({ entityType: r.objectType, entityId: r.objectId }),
    (r) => r.role,
    (r) => mapObjectBlobRow(r),
  );
}

export function hydrateEntityLinkEntities(hydrate: SyncHydrateContext, linkMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!linkMap || linkMap.size === 0) return [];
  const rows = loadRowsByIds([...linkMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(entityLinks).where(and(eq(entityLinks.workspaceId, hydrate.workspaceId), inArray(entityLinks.id, chunk))).all(),
  );
  const allowed = loadAllowedTargetRoots(
    hydrate,
    rows.flatMap((r) => (r.dstId ? [{ entityType: r.srcType, entityId: r.srcId }, { entityType: r.dstType, entityId: r.dstId }] : [{ entityType: r.srcType, entityId: r.srcId }])),
  );
  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = linkMap.get(row.id);
    if (syncSeq === undefined || !isEntityTypeAllowed("entity_link", row.relationKind, hydrate.scope)) continue;
    const srcRoot = allowed.get(`${row.srcType}:${row.srcId}`);
    if (!srcRoot || (row.dstId && !allowed.has(`${row.dstType}:${row.dstId}`))) continue;
    results.push({
      entityType: CORE_ENTITY_TYPES.byKey.EntityLink,
      entityId: row.id,
      syncSeq,
      scopeRootType: srcRoot.scopeRootType,
      scopeRootId: srcRoot.scopeRootId,
      spaceId: srcRoot.spaceId,
      data: mapEntityLinkRow(row),
    });
  }
  return results;
}

export function hydrateAttachmentEntities(hydrate: SyncHydrateContext, attMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!attMap || attMap.size === 0 || !isEntityTypeAllowed("attachment_meta", null, hydrate.scope)) return [];
  const attIds = [...attMap.keys()];
  const rows = loadRowsByIds(attIds, (chunk) =>
    hydrate.ctx.db.select().from(blobs).where(and(eq(blobs.workspaceId, hydrate.workspaceId), isNull(blobs.deletedAt), inArray(blobs.id, chunk))).all(),
  );
  const derivatives = loadExtractedTextDerivativeMapSync(
    hydrate.ctx.db,
    hydrate.workspaceId,
    rows.map((row) => row.id),
  );
  const bindings = loadRowsByIds(attIds, (chunk) =>
    hydrate.ctx.db.select().from(objectBlobs).where(and(eq(objectBlobs.workspaceId, hydrate.workspaceId), inArray(objectBlobs.blobId, chunk), isNull(objectBlobs.deletedAt))).all(),
  );
  const allowedTargets = loadAllowedTargetRoots(hydrate, bindings.map((b) => ({ entityType: b.objectType, entityId: b.objectId })));
  const bindingsByBlob = new Map<string, Array<(typeof bindings)[number]>>();
  for (const b of bindings) {
    const arr = bindingsByBlob.get(b.blobId) ?? [];
    arr.push(b);
    bindingsByBlob.set(b.blobId, arr);
  }

  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = attMap.get(row.id);
    if (syncSeq === undefined) continue;
    const derivative = derivatives.get(row.id) ?? null;
    const attBindings = bindingsByBlob.get(row.id) ?? [];
    if (attBindings.length === 0) {
      if (hydrate.scope.allowedSpaceIds !== "*") continue;
      results.push({ entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, entityId: row.id, syncSeq, scopeRootType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, scopeRootId: row.id, spaceId: null, data: mapAttachmentRow(row, derivative) });
      continue;
    }
    let root: AllowedTargetRootInfo | undefined;
    for (const b of attBindings) {
      const candidate = allowedTargets.get(`${b.objectType}:${b.objectId}`);
      if (candidate) {
        root = candidate;
        break;
      }
    }
    if (!root) continue;
    results.push({ entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, entityId: row.id, syncSeq, scopeRootType: root.scopeRootType, scopeRootId: root.scopeRootId, spaceId: root.spaceId, data: mapAttachmentRow(row, derivative) });
  }
  return results;
}

export function hydrateDocumentAssetEntities(hydrate: SyncHydrateContext, assetMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!assetMap || assetMap.size === 0 || !isEntityTypeAllowed("document_asset", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...assetMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(documentAssets).where(and(eq(documentAssets.workspaceId, hydrate.workspaceId), inArray(documentAssets.id, chunk))).all(),
  );
  const allowedDocs = loadAllowedDocumentMeta(hydrate, rows.map((r) => r.companionDocumentId).filter((id): id is string => id !== null));
  const attById = new Map(
    loadRowsByIds([...new Set(rows.map((r) => r.attachmentId))], (chunk) =>
      hydrate.ctx.db.select().from(blobs).where(and(isNull(blobs.deletedAt), inArray(blobs.id, chunk))).all(),
    ).map((a) => [a.id, a]),
  );

  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = assetMap.get(row.id);
    if (syncSeq === undefined) continue;
    const docMeta = row.companionDocumentId ? allowedDocs.get(row.companionDocumentId) : null;
    if ((row.companionDocumentId && !docMeta) || (!row.companionDocumentId && !isEntitySpaceAllowed(null, hydrate.scope))) continue;
    results.push({
      entityType: CORE_ENTITY_TYPES.byKey.DocumentAsset,
      entityId: row.id,
      syncSeq,
      scopeRootType: docMeta ? "document" : "document_asset",
      scopeRootId: row.companionDocumentId ?? row.id,
      spaceId: docMeta ? asSpaceId(docMeta.spaceId) : null,
      data: mapDocumentAssetSyncRow(row, attById.get(row.attachmentId) ?? null),
    });
  }
  return results;
}

export function hydrateDocumentArtifactEntities(hydrate: SyncHydrateContext, artMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!artMap || artMap.size === 0 || !isEntityTypeAllowed("document_artifact", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...artMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(documentArtifacts).where(and(eq(documentArtifacts.workspaceId, hydrate.workspaceId), inArray(documentArtifacts.id, chunk), isNull(documentArtifacts.deletedAt))).all(),
  );
  const allowedDocs = loadAllowedDocumentMeta(hydrate, rows.map((r) => r.documentId));
  return rows.flatMap((row): SyncHydratedEntityItem[] => {
    const docMeta = allowedDocs.get(row.documentId);
    const syncSeq = artMap.get(row.id);
    if (!docMeta || syncSeq === undefined) return [];
    return [{
      entityType: CORE_ENTITY_TYPES.byKey.DocumentArtifact,
      entityId: row.id,
      syncSeq,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: row.documentId,
      spaceId: asSpaceId(docMeta.spaceId),
      data: mapDocumentArtifactRow(row),
    }];
  });
}
