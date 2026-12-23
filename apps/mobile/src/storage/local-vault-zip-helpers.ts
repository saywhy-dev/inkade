import {
  asSpaceId,
  isCustomEntityType,
  isPlainRecord,
  OBJECT_CAPABILITIES,
  OBJECT_DEFAULT_LAYOUTS,
  type OpenEntityType,
} from "@inkade/core";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import { type SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import {
  ensureLocalVaultBlobColumns,
  inferLocalVaultBlobEntityType,
  type LocalVaultBlobRecord,
} from "./local-vault-blobs.ts";
import {
  readNumOr,
  readStr,
  readStrArray,
  readStrOrEmpty,
} from "./local-vault-record-readers.ts";
import {
  LOCAL_VAULT_COMMIT_SEQ_META_KEY,
  runInLocalVaultTx,
} from "./local-vault-sqlite-ops.ts";

export interface ZipOutlineNodeData {
  readonly id: string;
  readonly parentNodeId: string | null;
  readonly orderKey: string;
  readonly contentMarkdown: string;
  readonly noteMarkdown: string;
  readonly checked: boolean | null;
  readonly deletedAt: string | null;
}

export function sanitizePathSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 80) : fallback;
}

export function sanitizeFilename(raw: string): string {
  const base = raw
    .normalize("NFC")
    .replace(/[\\/]/g, "_")
    .replace(/\.\./g, "_")
    .trim();
  const safe = base.replace(/[^A-Za-z0-9._-]/g, "_");
  return safe.length > 0 ? safe.slice(0, 120) : "attachment.bin";
}

function compareOutlineNodes(a: ZipOutlineNodeData, b: ZipOutlineNodeData): number {
  if (a.orderKey < b.orderKey) return -1;
  if (a.orderKey > b.orderKey) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function groupAndSortOutlineChildren(
  nodes: readonly ZipOutlineNodeData[],
): {
  readonly sortedActive: readonly ZipOutlineNodeData[];
  readonly byParent: ReadonlyMap<string | null, readonly ZipOutlineNodeData[]>;
} {
  const active = nodes.filter((node) => node.deletedAt === null).sort(compareOutlineNodes);
  const byParent = new Map<string | null, ZipOutlineNodeData[]>();
  for (const node of active) {
    const key = node.parentNodeId ?? null;
    let list = byParent.get(key);
    if (!list) {
      list = [];
      byParent.set(key, list);
    }
    list.push(node);
  }
  return { sortedActive: active, byParent };
}

export function parseOutlineNodeData(
  data: Record<string, unknown>,
  fallbackId: string,
): ZipOutlineNodeData {
  const checkedRaw = data["checked"];
  return {
    id: readStr(data, "id") ?? fallbackId,
    parentNodeId: readStr(data, "parentNodeId"),
    orderKey: readStr(data, "orderKey") ?? "a0",
    contentMarkdown: readStrOrEmpty(data, "contentMarkdown"),
    noteMarkdown: readStrOrEmpty(data, "noteMarkdown"),
    checked: typeof checkedRaw === "boolean" ? checkedRaw : null,
    deletedAt: readStr(data, "deletedAt"),
  };
}

/**
 * Traverses all active outline nodes in deterministic DFS order starting from `null`,
 * then recovers disconnected orphans and cycles without silently dropping nodes (`L6-P1-1`).
 */
export function orderOutlineNodesDfs(nodes: readonly ZipOutlineNodeData[]): {
  readonly ordered: readonly ZipOutlineNodeData[];
  readonly orphanOrCycleCount: number;
} {
  const { sortedActive, byParent } = groupAndSortOutlineChildren(nodes);
  const ordered: ZipOutlineNodeData[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null): void => {
    const children = byParent.get(parentId);
    if (!children) return;
    for (const node of children) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      ordered.push(node);
      walk(node.id);
    }
  };
  walk(null);
  let orphanOrCycleCount = 0;
  for (const node of sortedActive) {
    if (visited.has(node.id)) continue;
    orphanOrCycleCount += 1;
    visited.add(node.id);
    ordered.push(node);
    walk(node.id);
  }
  return { ordered, orphanOrCycleCount };
}

export function renderOutlineMarkdown(nodes: readonly ZipOutlineNodeData[]): string {
  const { sortedActive, byParent } = groupAndSortOutlineChildren(nodes);
  const lines: string[] = [];
  const visited = new Set<string>();
  const appendNodeLine = (node: ZipOutlineNodeData, depth: number): void => {
    const indent = "  ".repeat(depth);
    let prefix = "- ";
    if (node.checked === true) prefix = "- [x] ";
    else if (node.checked === false) prefix = "- [ ] ";
    lines.push(`${indent}${prefix}${node.contentMarkdown}`);
    if (node.noteMarkdown.trim().length > 0) {
      lines.push(`${indent}  ${node.noteMarkdown.trim()}`);
    }
  };
  const walk = (parentId: string | null, depth: number): void => {
    const children = byParent.get(parentId);
    if (!children) return;
    for (const node of children) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      appendNodeLine(node, depth);
      walk(node.id, depth + 1);
    }
  };
  walk(null, 0);
  for (const node of sortedActive) {
    if (visited.has(node.id)) continue;
    visited.add(node.id);
    appendNodeLine(node, 0);
    walk(node.id, 1);
  }
  return lines.join("\n");
}

function disambiguateSlugPath(
  candidate: string,
  spaceId: string,
  usedLower: Set<string>,
  warnings: string[],
): string {
  if (!usedLower.has(candidate.toLowerCase())) {
    usedLower.add(candidate.toLowerCase());
    return candidate;
  }
  const safeId = sanitizePathSegment(spaceId, "space");
  let deduped = `${candidate}-${safeId}`;
  let suffix = 2;
  while (usedLower.has(deduped.toLowerCase())) {
    deduped = `${candidate}-${safeId}-${suffix}`;
    suffix += 1;
  }
  usedLower.add(deduped.toLowerCase());
  warnings.push(`Disambiguated duplicate space slugPath "${candidate}" to "${deduped}"`);
  return deduped;
}

export function buildSpacePathMap(
  spaces: readonly StoredSyncEntity[],
  warnings: string[],
): {
  readonly manifestEntries: readonly Record<string, unknown>[];
  readonly pathBySpaceId: ReadonlyMap<string, string>;
} {
  const byId = new Map<string, { readonly data: Record<string, unknown>; readonly updatedAt: string }>();
  for (const entity of spaces) {
    if (!isPlainRecord(entity.data)) continue;
    byId.set(entity.entityId, { data: entity.data, updatedAt: entity.updatedAt });
  }
  const rawPathBySpaceId = new Map<string, string>();
  const cycleWarnedIds = new Set<string>();
  const resolveSlugPath = (spaceId: string, stack: Set<string>): string => {
    const cached = rawPathBySpaceId.get(spaceId);
    if (cached) return cached;
    const entry = byId.get(spaceId);
    if (!entry) return sanitizePathSegment(spaceId, "space");
    if (stack.has(spaceId)) {
      if (!cycleWarnedIds.has(spaceId)) {
        cycleWarnedIds.add(spaceId);
        warnings.push(`Detected cyclic space parent hierarchy at "${spaceId}"`);
      }
      return sanitizePathSegment(readStr(entry.data, "slug") ?? readStr(entry.data, "name") ?? spaceId, "space");
    }
    stack.add(spaceId);
    const slug = sanitizePathSegment(
      readStr(entry.data, "slug") ?? readStr(entry.data, "name") ?? spaceId,
      "space",
    );
    const parentId = readStr(entry.data, "parentId");
    const fullPath =
      parentId && byId.has(parentId) && parentId !== spaceId
        ? `${resolveSlugPath(parentId, stack)}/${slug}`
        : slug;
    stack.delete(spaceId);
    rawPathBySpaceId.set(spaceId, fullPath);
    return fullPath;
  };

  const sortedIds = [...byId.keys()].sort((a, b) => a.localeCompare(b));
  const usedLower = new Set<string>();
  const pathBySpaceId = new Map<string, string>();
  const manifestEntries: Record<string, unknown>[] = [];
  for (const spaceId of sortedIds) {
    const entry = byId.get(spaceId);
    if (!entry) continue;
    const data = entry.data;
    const rawSlugPath = resolveSlugPath(spaceId, new Set());
    const slugPath = disambiguateSlugPath(rawSlugPath, spaceId, usedLower, warnings);
    pathBySpaceId.set(spaceId, slugPath);
    const guidanceDocId = readStr(data, "guidanceDocId");
    const archivedAt = readStr(data, "archivedAt");
    const workspaceId = readStr(data, "workspaceId");
    manifestEntries.push({
      id: spaceId,
      slugPath,
      name: readStr(data, "name") ?? spaceId,
      slug: readStr(data, "slug") ?? slugPath.split("/").pop() ?? spaceId,
      sortOrder: readNumOr(data, "sortOrder", 0),
      archivedAt,
      guidanceDocId,
      ...(workspaceId ? { workspaceId } : {}),
      createdAt: readStr(data, "createdAt") ?? entry.updatedAt,
      updatedAt: entry.updatedAt,
      ...(readStr(data, "icon") ? { icon: readStr(data, "icon") } : {}),
      ...(readStr(data, "color") ? { color: readStr(data, "color") } : {}),
      ...(readStr(data, "defaultKind") ? { defaultKind: readStr(data, "defaultKind") } : {}),
    });
  }
  return { manifestEntries, pathBySpaceId };
}

interface RawReplicaRow {
  readonly entity_key: string;
  readonly entity_type: OpenEntityType;
  readonly entity_id: string;
  readonly space_id: string | null;
  readonly scope_root_type: OpenEntityType | null;
  readonly scope_root_id: string | null;
  readonly sync_seq: number;
  readonly version: number | null;
  readonly updated_at: string;
  readonly data_json: string;
  readonly oversize: number;
  readonly content_sha256: string | null;
  readonly byte_size: number | null;
}

interface RawPendingBlobRow {
  readonly attachment_id: string;
  readonly entity_type?: string | null | undefined;
  readonly document_id: string | null;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_size: number;
  readonly sha256: string;
  readonly blob_storage_ref: string | null;
  readonly status: string;
  readonly created_at: string;
}

export interface LocalVaultExportSnapshot {
  readonly entities: readonly StoredSyncEntity[];
  readonly blobRecords: readonly LocalVaultBlobRecord[];
  readonly commitSeq: number;
}

/**
 * Captures entities, blob metadata, and the monotonic commit sequence inside a single
 * SQLite transaction so exported manifests reflect one consistent snapshot (`L6-P2-6`).
 */
export async function readConsistentExportSnapshot(
  executor: SqliteExecutor,
): Promise<LocalVaultExportSnapshot> {
  await ensureLocalVaultBlobColumns(executor);
  return runInLocalVaultTx(executor, async (tx) => {
    const seqRow = await tx.get<{ readonly value_text?: string }>(
      "SELECT value_text FROM local_outbox_meta WHERE key = ?",
      [LOCAL_VAULT_COMMIT_SEQ_META_KEY],
    );
    const parsedSeq = seqRow?.value_text ? Number.parseInt(seqRow.value_text, 10) : 0;
    const commitSeq = Number.isFinite(parsedSeq) && parsedSeq >= 0 ? parsedSeq : 0;

    const entityRows = await tx.all<RawReplicaRow>(
      `SELECT entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
              sync_seq, version, updated_at, data_json, oversize, content_sha256, byte_size
       FROM local_replica_entities
       ORDER BY entity_type ASC, entity_id ASC`,
    );
    const entities: StoredSyncEntity[] = entityRows.map((row) => ({
      key: row.entity_key,
      entityType: row.entity_type,
      entityId: row.entity_id,
      spaceId: row.space_id !== null ? asSpaceId(row.space_id) : null,
      scopeRootType: row.scope_root_type,
      scopeRootId: row.scope_root_id,
      syncSeq: Number(row.sync_seq),
      version: row.version !== null ? Number(row.version) : null,
      updatedAt: row.updated_at,
      data: JSON.parse(row.data_json) as unknown,
      ...(row.oversize !== 0 ? { oversize: true } : {}),
      ...(row.content_sha256 !== null ? { contentSha256: row.content_sha256 } : {}),
      ...(row.byte_size !== null ? { byteSize: Number(row.byte_size) } : {}),
    }));

    const blobRows = await tx.all<RawPendingBlobRow>(
      `SELECT attachment_id, entity_type, document_id, filename, mime_type, byte_size, sha256,
              blob_storage_ref, status, created_at
       FROM local_pending_blobs
       ORDER BY created_at ASC, attachment_id ASC`,
    );
    const blobRecords: LocalVaultBlobRecord[] = blobRows.map((row) => ({
      attachmentId: row.attachment_id,
      entityType: inferLocalVaultBlobEntityType(row.entity_type, row.document_id),
      documentId: row.document_id,
      filename: row.filename,
      mimeType: row.mime_type,
      byteSize: Number(row.byte_size),
      sha256: row.sha256,
      blobStorageRef: row.blob_storage_ref !== null ? row.blob_storage_ref : "",
      status: row.status,
      createdAt: row.created_at,
    }));

    return { entities, blobRecords, commitSeq };
  });
}

export async function readCurrentCommitSeq(executor: SqliteExecutor): Promise<number> {
  const seqRow = await executor.get<{ readonly value_text?: string }>(
    "SELECT value_text FROM local_outbox_meta WHERE key = ?",
    [LOCAL_VAULT_COMMIT_SEQ_META_KEY],
  );
  const parsed = seqRow?.value_text ? Number.parseInt(seqRow.value_text, 10) : 0;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

const VALID_OBJECT_CAPABILITIES = new Set<string>(OBJECT_CAPABILITIES.values);
const VALID_OBJECT_LAYOUTS = new Set<string>(OBJECT_DEFAULT_LAYOUTS.values);

export function buildDocumentAssetsExport(
  assetEntities: readonly StoredSyncEntity[],
  docPathById: ReadonlyMap<string, string>,
  warnings: string[],
): { readonly assets: readonly Record<string, unknown>[]; readonly hadUnexportable: boolean } {
  const assets: Record<string, unknown>[] = [];
  let hadUnexportable = false;
  for (const entity of assetEntities) {
    if (!isPlainRecord(entity.data)) {
      hadUnexportable = true;
      warnings.push(`Skipped malformed document_asset "${entity.entityId}" (non-object payload)`);
      continue;
    }
    const data = entity.data;
    const attachmentId = readStr(data, "attachmentId");
    if (!attachmentId) {
      hadUnexportable = true;
      warnings.push(`Skipped document_asset "${entity.entityId}" missing attachmentId`);
      continue;
    }
    const companionDocumentId = readStr(data, "companionDocumentId");
    const companionDocumentPath = companionDocumentId
      ? docPathById.get(companionDocumentId) ?? null
      : null;
    assets.push({
      id: readStr(data, "id") ?? entity.entityId,
      attachmentId,
      companionDocumentId,
      companionDocumentPath,
      assetKind: readStr(data, "assetKind") ?? "pdf",
      pageCount: readNumOr(data, "pageCount", 0),
      annotations: Array.isArray(data["annotations"]) ? data["annotations"] : [],
      extractedPages: Array.isArray(data["extractedPages"]) ? data["extractedPages"] : [],
      createdAt: readStr(data, "createdAt") ?? entity.updatedAt,
      updatedAt: entity.updatedAt,
    });
  }
  return { assets, hadUnexportable };
}

export function buildStandaloneObjectsExportData(input: {
  readonly objectTypeEntities: readonly StoredSyncEntity[];
  readonly customObjects: readonly StoredSyncEntity[];
  readonly schemas: readonly StoredSyncEntity[];
  readonly links: readonly StoredSyncEntity[];
  readonly objectBlobs: readonly StoredSyncEntity[];
  readonly pathBySpaceId: ReadonlyMap<string, string>;
  readonly warnings: string[];
}): {
  readonly objectTypes: readonly Record<string, unknown>[];
  readonly objects: readonly Record<string, unknown>[];
  readonly objectLinks: readonly Record<string, unknown>[];
  readonly missingFiles: readonly Record<string, unknown>[];
  readonly hadUnexportable: boolean;
} {
  let hadUnexportable = false;
  const fieldsByType = new Map<string, unknown[]>();
  for (const schemaEntity of input.schemas) {
    if (!isPlainRecord(schemaEntity.data)) continue;
    const targetType = readStr(schemaEntity.data, "entityType");
    const fields: unknown = schemaEntity.data["fields"];
    if (!targetType || !isCustomEntityType(targetType) || !Array.isArray(fields)) continue;
    const typedFields: readonly unknown[] = fields;
    const prev = fieldsByType.get(targetType);
    if (prev) {
      prev.push(...typedFields);
    } else {
      fieldsByType.set(targetType, [...typedFields]);
    }
  }

  const objectTypes: Record<string, unknown>[] = [];
  for (const entity of input.objectTypeEntities) {
    if (!isPlainRecord(entity.data)) {
      hadUnexportable = true;
      input.warnings.push(`Skipped malformed object_type "${entity.entityId}"`);
      continue;
    }
    const data = entity.data;
    if (readStr(data, "deletedAt") !== null) continue;
    const typeId = readStr(data, "typeId") ?? entity.entityId;
    if (!isCustomEntityType(typeId)) continue;
    const name = readStr(data, "name");
    if (!name) {
      hadUnexportable = true;
      input.warnings.push(`Skipped object_type "${typeId}" missing name`);
      continue;
    }
    const capabilities = readStrArray(data, "capabilities").filter((cap) =>
      VALID_OBJECT_CAPABILITIES.has(cap),
    );
    const rawLayout = readStr(data, "defaultLayout") ?? OBJECT_DEFAULT_LAYOUTS.byKey.Table;
    const defaultLayout = VALID_OBJECT_LAYOUTS.has(rawLayout)
      ? rawLayout
      : OBJECT_DEFAULT_LAYOUTS.byKey.Table;
    const typeFields = fieldsByType.get(typeId);
    objectTypes.push({
      typeId,
      name,
      pluralName: readStr(data, "pluralName") ?? name,
      icon: readStr(data, "icon"),
      description: readStrOrEmpty(data, "description"),
      capabilities,
      defaultLayout,
      allowAgentWrite: data["allowAgentWrite"] === true,
      fields: typeFields !== undefined ? typeFields : [],
    });
  }

  const exportedObjectIds = new Set<string>();
  const objects = input.customObjects.map((entity) => {
    exportedObjectIds.add(entity.entityId);
    const data = isPlainRecord(entity.data) ? entity.data : {};
    const spacePath = entity.spaceId ? input.pathBySpaceId.get(entity.spaceId) : undefined;
    return {
      objectId: entity.entityId,
      typeId: entity.entityType,
      spacePath: spacePath !== undefined ? spacePath : "",
      spaceId: entity.spaceId,
      title: readStr(data, "title") ?? entity.entityId,
      summary: readStrOrEmpty(data, "summary"),
      icon: readStr(data, "icon"),
      trustTier: readStr(data, "trustTier") ?? "owner_authored",
      visibility: readStr(data, "visibility") ?? "user",
      data: isPlainRecord(data["data"]) ? data["data"] : {},
      tags: readStrArray(data, "tags"),
      coverBlobId: readStr(data, "coverBlobId"),
      createdAt: readStr(data, "createdAt") ?? entity.updatedAt,
      updatedAt: entity.updatedAt,
      files: [],
    };
  });

  if (input.objectBlobs.length > 0) {
    hadUnexportable = true;
    input.warnings.push(
      `Standalone local vault contains ${input.objectBlobs.length} object_blob link(s) not yet packaged under objects/blobs/`,
    );
  }

  const objectLinks: Record<string, unknown>[] = [];
  for (const linkEntity of input.links) {
    if (!isPlainRecord(linkEntity.data)) continue;
    const data = linkEntity.data;
    const srcType = readStr(data, "srcType");
    const srcId = readStr(data, "srcId");
    const dstType = readStr(data, "dstType");
    const dstId = readStr(data, "dstId");
    if (
      !srcType ||
      !srcId ||
      !dstType ||
      !dstId ||
      !isCustomEntityType(srcType) ||
      !isCustomEntityType(dstType) ||
      !exportedObjectIds.has(srcId) ||
      !exportedObjectIds.has(dstId)
    ) {
      continue;
    }
    const anchor = isPlainRecord(data["anchor"]) ? data["anchor"] : null;
    const label = readStr(data, "label") ?? (anchor ? readStr(anchor, "anchorText") : null);
    objectLinks.push({
      srcType,
      srcId,
      dstType,
      dstId,
      relationKind: readStr(data, "relationKind") ?? "relates_to",
      ...(label ? { label } : {}),
    });
  }

  return {
    objectTypes,
    objects,
    objectLinks,
    missingFiles: [],
    hadUnexportable,
  };
}
