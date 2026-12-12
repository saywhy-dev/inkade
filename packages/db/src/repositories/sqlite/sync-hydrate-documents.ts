import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  artifactCapabilitiesSchema,
  artifactSourcesArraySchema,
  asDocumentArtifactId,
  asDocumentAssetId,
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  jsonRecordSchema,
  parseJsonWithSchema,
  pdfAnnotationArraySchema,
  type ContentTrustTier,
  type DocumentRecord,
  type DocumentTriageState,
  type EntityRef,
  type SyncEntityType,
} from "@inkade/core";
import {
  attachments,
  documentArtifacts,
  documentAssets,
  documents,
  documentTriage,
  entityAttachments,
  entityComments,
  entityLinks,
  entityTags,
  outlineNodes,
} from "../../schema/sqlite.ts";
import type { SyncHydratedEntityItem } from "../ports/sync.port.ts";
import { chunkIdsForInArray, loadTagsForEntitiesSync } from "./helpers/index.ts";
import {
  mapAttachmentRow,
  mapEntityAttachmentRow,
  mapEntityCommentRow,
  mapEntityLinkRow,
  mapEntityTagRow,
  mapOutlineNodeRow,
} from "./mappers/entities.ts";
import {
  loadAllowedDocumentMeta,
  loadAllowedTargetRoots,
  loadRowsByIds,
  type AllowedTargetRootInfo,
  type SyncHydrateContext,
  type SyncSeqMap,
} from "./sync-hydrate-core.ts";
import { isDocAllowedByScope, isEntitySpaceAllowed, isEntityTypeAllowed, isTrustTierAllowed } from "./sync-hydrate-scope.ts";

function mapSyncDocumentRow(
  row: typeof documents.$inferSelect,
  tags: readonly string[],
  triage?: DocumentTriageState,
): DocumentRecord {
  return {
    id: asDocumentId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: asSpaceId(row.spaceId),
    kind: row.kind,
    visibility: row.visibility,
    trustTier: row.trustTier,
    ownerAttestedAt: row.ownerAttestedAt,
    ownerAttestedBy: row.ownerAttestedBy ? (row.ownerAttestedBy as DocumentRecord["ownerAttestedBy"]) : null,
    ownerAttestedHash: row.ownerAttestedHash,
    ...(triage ? { triage } : {}),
    title: row.title,
    ...(row.icon !== null && row.icon !== undefined ? { icon: row.icon } : {}),
    ...(row.docStatus !== null && row.docStatus !== undefined ? { docStatus: row.docStatus } : {}),
    slug: row.slug,
    dailyDate: row.dailyDate,
    excerpt: row.excerpt,
    tags,
    sourceUrl: row.sourceUrl ?? undefined,
    sourceMeta: parseJsonWithSchema(row.sourceMetaJson, jsonRecordSchema.nullable(), null),
    properties: parseJsonWithSchema(row.propertiesJson, jsonRecordSchema.nullable(), null),
    version: row.version,
    pinned: row.pinned,
    unreadAgentUpdate: row.unreadAgentUpdate,
    lastEditedByType: row.lastEditedByType,
    trashedAt: row.trashedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    contentMarkdown: row.contentMarkdown,
    contentText: row.contentText,
  };
}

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
      ...(row.noteMarkdown !== null ? { noteMarkdown: row.noteMarkdown } : {}),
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
        entityType: "document",
        entityId: row.id,
        syncSeq,
        scopeRootType: "document",
        scopeRootId: row.id,
        spaceId: asSpaceId(row.spaceId),
        data: mapSyncDocumentRow(row, tags, triageMap.get(row.id)),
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
      entityType: "outline_node",
      entityId: row.id,
      syncSeq,
      scopeRootType: "document",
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

export function hydrateEntityAttachmentEntities(hydrate: SyncHydrateContext, eaMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  return hydrateTargetScopedChildren(
    hydrate,
    eaMap,
    "entity_attachment",
    (chunk) => hydrate.ctx.db.select().from(entityAttachments).where(and(eq(entityAttachments.workspaceId, hydrate.workspaceId), inArray(entityAttachments.id, chunk), isNull(entityAttachments.deletedAt))).all(),
    (r) => ({ entityType: r.entityType, entityId: r.entityId }),
    (r) => r.role,
    mapEntityAttachmentRow,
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
      entityType: "entity_link",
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
    hydrate.ctx.db.select().from(attachments).where(and(eq(attachments.workspaceId, hydrate.workspaceId), inArray(attachments.id, chunk))).all(),
  );
  const bindings = loadRowsByIds(attIds, (chunk) =>
    hydrate.ctx.db.select().from(entityAttachments).where(and(eq(entityAttachments.workspaceId, hydrate.workspaceId), inArray(entityAttachments.attachmentId, chunk), isNull(entityAttachments.deletedAt))).all(),
  );
  const allowedTargets = loadAllowedTargetRoots(hydrate, bindings.map((b) => ({ entityType: b.entityType, entityId: b.entityId })));
  const bindingsByAtt = new Map<string, Array<(typeof bindings)[number]>>();
  for (const b of bindings) {
    const arr = bindingsByAtt.get(b.attachmentId) ?? [];
    arr.push(b);
    bindingsByAtt.set(b.attachmentId, arr);
  }

  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = attMap.get(row.id);
    if (syncSeq === undefined) continue;
    const attBindings = bindingsByAtt.get(row.id) ?? [];
    if (attBindings.length === 0) {
      if (hydrate.scope.allowedSpaceIds !== "*") continue;
      results.push({ entityType: "attachment_meta", entityId: row.id, syncSeq, scopeRootType: "attachment_meta", scopeRootId: row.id, spaceId: null, data: mapAttachmentRow(row) });
      continue;
    }
    let root: AllowedTargetRootInfo | undefined;
    for (const b of attBindings) {
      const candidate = allowedTargets.get(`${b.entityType}:${b.entityId}`);
      if (candidate) {
        root = candidate;
        break;
      }
    }
    if (!root) continue;
    results.push({ entityType: "attachment_meta", entityId: row.id, syncSeq, scopeRootType: root.scopeRootType, scopeRootId: root.scopeRootId, spaceId: root.spaceId, data: mapAttachmentRow(row) });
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
      hydrate.ctx.db.select().from(attachments).where(inArray(attachments.id, chunk)).all(),
    ).map((a) => [a.id, a]),
  );

  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = assetMap.get(row.id);
    if (syncSeq === undefined) continue;
    const docMeta = row.companionDocumentId ? allowedDocs.get(row.companionDocumentId) : null;
    if ((row.companionDocumentId && !docMeta) || (!row.companionDocumentId && !isEntitySpaceAllowed(null, hydrate.scope))) continue;
    const att = attById.get(row.attachmentId);
    results.push({
      entityType: "document_asset",
      entityId: row.id,
      syncSeq,
      scopeRootType: docMeta ? "document" : "document_asset",
      scopeRootId: row.companionDocumentId ?? row.id,
      spaceId: docMeta ? asSpaceId(docMeta.spaceId) : null,
      data: {
        id: asDocumentAssetId(row.id),
        workspaceId: asWorkspaceId(row.workspaceId),
        attachmentId: row.attachmentId,
        companionDocumentId: row.companionDocumentId ? asDocumentId(row.companionDocumentId) : null,
        assetKind: row.assetKind,
        pageCount: row.pageCount,
        annotations: parseJsonWithSchema(row.annotationsJson, pdfAnnotationArraySchema, []),
        ...(att ? { filename: att.filename, mimeType: att.mimeType, byteSize: att.byteSize } : {}),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      },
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
      entityType: "document_artifact",
      entityId: row.id,
      syncSeq,
      scopeRootType: "document",
      scopeRootId: row.documentId,
      spaceId: asSpaceId(docMeta.spaceId),
      data: {
        id: asDocumentArtifactId(row.id),
        workspaceId: asWorkspaceId(row.workspaceId),
        documentId: asDocumentId(row.documentId),
        title: row.title,
        htmlSource: row.htmlSource,
        capabilities: parseJsonWithSchema(row.capabilitiesJson, artifactCapabilitiesSchema, {}),
        sources: parseJsonWithSchema(row.sourcesJson, artifactSourcesArraySchema, []),
        fallbackMarkdown: row.fallbackMarkdown,
        heightPx: row.heightPx,
        sha256: row.sha256,
        version: row.version,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        deletedAt: row.deletedAt,
      },
    }];
  });
}
