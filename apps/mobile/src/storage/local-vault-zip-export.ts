import {
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  INKADE_STANDALONE_BLOB_PATH_PREFIX,
  INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
  INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
  INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
  INKADE_WORKSPACE_BACKUP_MANIFEST_VERSION,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_VERSION,
  isPlainRecord,
  serializeMarkdownWithFrontmatter,
  sha256Hex,
  SYNC_MAX_PROTOCOL_VERSION,
  workspaceBackupManifestSchema,
  type OpenEntityType,
  type WorkspaceAttachmentBinding,
  type WorkspaceAttachmentEntry,
  type WorkspaceAttachmentManifest,
  type WorkspaceAttachmentMissingReason,
  type WorkspaceBackupManifest,
  type WorkspaceMissingAttachment,
} from "@inkade/core";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import {
  LocalVaultBlobIntegrityError,
  type LocalVaultBlobRecord,
  type LocalVaultBlobStore,
} from "./local-vault-blobs.ts";
import type { LocalVaultId } from "./local-vault-id.ts";
import type { MobileSharedSyncStores } from "./sync-sqlite-store.ts";
import {
  DEFAULT_MOBILE_ZIP_LIMITS,
  mobileZipArchiveCodec,
  type MobileZipUnzipLimits,
} from "./zip-archive-codec.ts";

/** Aligns with `INLINE_MIGRATION_JOURNAL` latest idx (`0003_worker_jobs_and_fts_leases`). */
export const LOCAL_VAULT_DB_SCHEMA_JOURNAL_IDX = 3 as const;

export class LocalVaultArchiveBudgetError extends Error {
  readonly code = "ARCHIVE_BUDGET_EXCEEDED" as const;

  constructor(message: string) {
    super(message);
    this.name = "LocalVaultArchiveBudgetError";
  }
}

export interface ExportLocalVaultBackupZipInput {
  readonly vaultId: LocalVaultId;
  readonly stores: MobileSharedSyncStores;
  readonly blobs: LocalVaultBlobStore;
  readonly nowIso?: string | undefined;
  readonly limits?: Partial<MobileZipUnzipLimits> | undefined;
}

export interface ExportLocalVaultBackupZipResult {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly completeness: "complete" | "partial";
  readonly manifest: WorkspaceBackupManifest;
  readonly missingBlobs: readonly string[];
  readonly warnings: readonly string[];
}

const textEncoder = new TextEncoder();

function readStr(record: Record<string, unknown>, key: string): string | null {
  const val = record[key];
  return typeof val === "string" ? val : null;
}

function readStrOrEmpty(record: Record<string, unknown>, key: string): string {
  const val = record[key];
  return typeof val === "string" ? val : "";
}

function getOrEmptyList<T>(map: ReadonlyMap<string, readonly T[]>, key: string): readonly T[] {
  const hit = map.get(key);
  return hit !== undefined ? hit : [];
}

function readStrArray(record: Record<string, unknown>, key: string): string[] {
  const val = record[key];
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is string => typeof item === "string");
}

function sanitizePathSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 80) : fallback;
}

function sanitizeFilename(raw: string): string {
  const base = raw.replace(/[\\/]/g, "_").replace(/\.\./g, "_").trim();
  const safe = base.replace(/[^A-Za-z0-9._-]/g, "_");
  return safe.length > 0 ? safe.slice(0, 120) : "attachment.bin";
}

function resolveBudgetLimits(overrides?: Partial<MobileZipUnzipLimits>): MobileZipUnzipLimits {
  return {
    maxCompressedBytes:
      overrides?.maxCompressedBytes ?? DEFAULT_MOBILE_ZIP_LIMITS.maxCompressedBytes,
    maxEntries: overrides?.maxEntries ?? DEFAULT_MOBILE_ZIP_LIMITS.maxEntries,
    maxEntryBytes: overrides?.maxEntryBytes ?? DEFAULT_MOBILE_ZIP_LIMITS.maxEntryBytes,
    maxTotalBytes: overrides?.maxTotalBytes ?? DEFAULT_MOBILE_ZIP_LIMITS.maxTotalBytes,
    maxCompressionRatio:
      overrides?.maxCompressionRatio ?? DEFAULT_MOBILE_ZIP_LIMITS.maxCompressionRatio,
  };
}

class ZipFileCollector {
  readonly files: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
  private entryCount = 0;
  private totalBytes = 0;

  constructor(private readonly limits: MobileZipUnzipLimits) {}

  add(path: string, bytes: Uint8Array): void {
    if (bytes.byteLength > this.limits.maxEntryBytes) {
      throw new LocalVaultArchiveBudgetError(
        `Archive entry "${path}" (${bytes.byteLength} bytes) exceeds limit ${this.limits.maxEntryBytes}`,
      );
    }
    const nextEntries = this.entryCount + 1;
    if (nextEntries > this.limits.maxEntries) {
      throw new LocalVaultArchiveBudgetError(
        `Archive entry count (${nextEntries}) exceeds limit ${this.limits.maxEntries}`,
      );
    }
    const nextTotal = this.totalBytes + bytes.byteLength;
    if (nextTotal > this.limits.maxTotalBytes) {
      throw new LocalVaultArchiveBudgetError(
        `Archive total uncompressed size (${nextTotal} bytes) exceeds limit ${this.limits.maxTotalBytes}`,
      );
    }
    Object.defineProperty(this.files, path, {
      value: bytes,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    this.entryCount = nextEntries;
    this.totalBytes = nextTotal;
  }

  addJson(path: string, value: unknown): void {
    this.add(path, textEncoder.encode(JSON.stringify(value, null, 2)));
  }

  addText(path: string, text: string): void {
    this.add(path, textEncoder.encode(text));
  }
}

interface OutlineNodeData {
  readonly id: string;
  readonly parentNodeId: string | null;
  readonly orderKey: string;
  readonly contentMarkdown: string;
  readonly noteMarkdown: string;
  readonly checked: boolean | null;
  readonly deletedAt: string | null;
}

function parseOutlineNodeData(data: Record<string, unknown>, fallbackId: string): OutlineNodeData {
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

function orderOutlineNodesDfs(nodes: readonly OutlineNodeData[]): OutlineNodeData[] {
  const active = nodes.filter((node) => node.deletedAt === null);
  const byParent = new Map<string | null, OutlineNodeData[]>();
  for (const node of active) {
    const key = node.parentNodeId ?? null;
    let list = byParent.get(key);
    if (!list) {
      list = [];
      byParent.set(key, list);
    }
    list.push(node);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => {
      if (a.orderKey < b.orderKey) return -1;
      if (a.orderKey > b.orderKey) return 1;
      return a.id.localeCompare(b.id);
    });
  }
  const ordered: OutlineNodeData[] = [];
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
  return ordered;
}

function renderOutlineMarkdown(nodes: readonly OutlineNodeData[]): string {
  const childrenByParent = new Map<string | null, OutlineNodeData[]>();
  for (const node of nodes) {
    const key = node.parentNodeId ?? null;
    let list = childrenByParent.get(key);
    if (!list) {
      list = [];
      childrenByParent.set(key, list);
    }
    list.push(node);
  }
  const lines: string[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number): void => {
    const children = childrenByParent.get(parentId);
    if (!children) return;
    for (const node of children) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const indent = "  ".repeat(depth);
      let prefix = "- ";
      if (node.checked === true) prefix = "- [x] ";
      else if (node.checked === false) prefix = "- [ ] ";
      lines.push(`${indent}${prefix}${node.contentMarkdown}`);
      if (node.noteMarkdown.trim().length > 0) {
        lines.push(`${indent}  ${node.noteMarkdown.trim()}`);
      }
      walk(node.id, depth + 1);
    }
  };
  walk(null, 0);
  return lines.join("\n");
}

function buildSpacePathMap(spaces: readonly StoredSyncEntity[]): {
  readonly manifestEntries: readonly Record<string, unknown>[];
  readonly pathBySpaceId: ReadonlyMap<string, string>;
} {
  const byId = new Map<string, Record<string, unknown>>();
  for (const entity of spaces) {
    if (!isPlainRecord(entity.data)) continue;
    byId.set(entity.entityId, entity.data);
  }
  const pathBySpaceId = new Map<string, string>();
  const resolveSlugPath = (spaceId: string, seen: Set<string>): string => {
    const cached = pathBySpaceId.get(spaceId);
    if (cached) return cached;
    const data = byId.get(spaceId);
    if (!data || seen.has(spaceId)) return sanitizePathSegment(spaceId, "space");
    seen.add(spaceId);
    const slug = sanitizePathSegment(readStr(data, "slug") ?? readStr(data, "name") ?? spaceId, "space");
    const parentId = readStr(data, "parentId");
    const fullPath = parentId && byId.has(parentId) ? `${resolveSlugPath(parentId, seen)}/${slug}` : slug;
    pathBySpaceId.set(spaceId, fullPath);
    return fullPath;
  };
  const manifestEntries: Record<string, unknown>[] = [];
  for (const [spaceId, data] of byId.entries()) {
    const slugPath = resolveSlugPath(spaceId, new Set());
    manifestEntries.push({
      id: spaceId,
      slugPath,
      name: readStr(data, "name") ?? spaceId,
      slug: readStr(data, "slug") ?? slugPath.split("/").pop() ?? spaceId,
      ...(readStr(data, "icon") ? { icon: readStr(data, "icon") } : {}),
      ...(readStr(data, "color") ? { color: readStr(data, "color") } : {}),
      ...(readStr(data, "defaultKind") ? { defaultKind: readStr(data, "defaultKind") } : {}),
    });
  }
  return { manifestEntries, pathBySpaceId };
}

function classifyBlobFailureReason(err: unknown): WorkspaceAttachmentMissingReason {
  if (err instanceof LocalVaultBlobIntegrityError) {
    if (err.reason === "missing_file") return "missing_file";
    if (err.reason === "hash_mismatch") return "hash_mismatch";
  }
  return "read_error";
}

function groupEntitiesByType(
  entities: readonly StoredSyncEntity[],
): Map<OpenEntityType, StoredSyncEntity[]> {
  const byType = new Map<OpenEntityType, StoredSyncEntity[]>();
  for (const entity of entities) {
    let list = byType.get(entity.entityType);
    if (!list) {
      list = [];
      byType.set(entity.entityType, list);
    }
    list.push(entity);
  }
  return byType;
}

function buildUniqueDocumentPath(
  spacePath: string,
  title: string,
  slug: string | null,
  docId: string,
  usedPaths: Set<string>,
): string {
  const stem = sanitizePathSegment(slug ?? title, docId.slice(-8) || "note");
  let candidate = `${spacePath}/${stem}.md`;
  if (usedPaths.has(candidate)) {
    candidate = `${spacePath}/${stem}-${sanitizePathSegment(docId, "doc")}.md`;
  }
  usedPaths.add(candidate);
  return candidate;
}

function packageDocuments(
  collector: ZipFileCollector,
  documents: readonly StoredSyncEntity[],
  outlineNodesByDoc: ReadonlyMap<string, readonly OutlineNodeData[]>,
  spacePaths: ReadonlyMap<string, string>,
): {
  readonly docPathById: ReadonlyMap<string, string>;
  readonly outlineNodesManifest: Readonly<Record<string, readonly string[]>>;
} {
  const usedPaths = new Set<string>();
  const docPathById = new Map<string, string>();
  const outlineNodesManifest: Record<string, readonly string[]> = {};

  for (const doc of documents) {
    if (!isPlainRecord(doc.data)) continue;
    const data = doc.data;
    if (readStr(data, "trashedAt") !== null) continue;
    const spaceId = doc.spaceId ?? readStr(data, "spaceId") ?? "default";
    const spacePath = spacePaths.get(spaceId) ?? sanitizePathSegment(spaceId, "notes");
    const title = readStr(data, "title") ?? doc.entityId;
    const kind = readStr(data, "kind") ?? DOCUMENT_KINDS.byKey.Article;
    const docPath = buildUniqueDocumentPath(spacePath, title, readStr(data, "slug"), doc.entityId, usedPaths);
    docPathById.set(doc.entityId, docPath);

    const orderedNodes = orderOutlineNodesDfs(getOrEmptyList(outlineNodesByDoc, doc.entityId));
    if (orderedNodes.length > 0) {
      outlineNodesManifest[docPath] = orderedNodes.map((n) => n.id);
    }
    const baseMarkdown = readStrOrEmpty(data, "contentMarkdown");
    const bodyMarkdown =
      kind === DOCUMENT_KINDS.byKey.Outline && orderedNodes.length > 0
        ? renderOutlineMarkdown(orderedNodes)
        : baseMarkdown;

    const frontmatter: Record<string, unknown> = {
      title,
      kind,
      tags: readStrArray(data, "tags"),
      aliases: readStrArray(data, "aliases"),
      ...(readStr(data, "docStatus") ? { docStatus: readStr(data, "docStatus") } : {}),
      ...(readStr(data, "dailyDate") ? { dailyDate: readStr(data, "dailyDate") } : {}),
      ...(readStr(data, "sourceUrl") ? { sourceUrl: readStr(data, "sourceUrl") } : {}),
      createdAt: readStr(data, "createdAt") ?? doc.updatedAt,
      updatedAt: doc.updatedAt,
    };
    collector.addText(docPath, serializeMarkdownWithFrontmatter({ bodyMarkdown, frontmatter }));
  }

  return { docPathById, outlineNodesManifest };
}

async function packageBlobs(
  collector: ZipFileCollector,
  blobRecords: readonly LocalVaultBlobRecord[],
  blobs: LocalVaultBlobStore,
  docPathById: ReadonlyMap<string, string>,
  warnings: string[],
): Promise<{
  readonly manifest: WorkspaceAttachmentManifest;
  readonly missingBlobIds: readonly string[];
  readonly packedShaSet: ReadonlySet<string>;
}> {
  const entries: WorkspaceAttachmentEntry[] = [];
  const missing: WorkspaceMissingAttachment[] = [];
  const missingBlobIds: string[] = [];
  const packedShaSet = new Set<string>();

  for (const record of blobRecords) {
    try {
      const verified = await blobs.readVerifiedBlob(record.attachmentId);
      const entryPath = `${INKADE_STANDALONE_BLOB_PATH_PREFIX}${verified.record.sha256}`;
      if (!packedShaSet.has(verified.record.sha256)) {
        collector.add(entryPath, verified.bytes);
        packedShaSet.add(verified.record.sha256);
      }
      const docPath = record.documentId ? docPathById.get(record.documentId) : undefined;
      const bindings: WorkspaceAttachmentBinding[] = docPath
        ? [
            {
              documentPath: docPath,
              documentId: record.documentId !== null ? record.documentId : "",
              source: "entity_attachment",
            },
          ]
        : [];
      entries.push({
        attachmentId: record.attachmentId,
        entryPath,
        filename: sanitizeFilename(record.filename),
        mimeType: record.mimeType,
        byteSize: verified.record.byteSize,
        sha256: verified.record.sha256,
        bindings,
      });
    } catch (err) {
      if (err instanceof LocalVaultArchiveBudgetError) {
        throw err;
      }
      const reason = classifyBlobFailureReason(err);
      missing.push({ attachmentId: record.attachmentId, reason });
      missingBlobIds.push(record.attachmentId);
      warnings.push(
        `Missing or corrupt local blob "${record.attachmentId}" (${reason}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return {
    manifest: {
      version: INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
      completeness: missing.length === 0 ? "complete" : "partial",
      attachments: entries,
      missingAttachments: missing,
    },
    missingBlobIds,
    packedShaSet,
  };
}

/**
 * Exports an entire standalone local vault into a portable PKZIP backup archive
 * reusing `mobileZipArchiveCodec` (Hermes-safe `fflate` level-0) with strict budget
 * guards and `workspaceBackupManifestSchema.strict()` compliance.
 */
export async function exportLocalVaultBackupZip(
  input: ExportLocalVaultBackupZipInput,
): Promise<ExportLocalVaultBackupZipResult> {
  const limits = resolveBudgetLimits(input.limits);
  const collector = new ZipFileCollector(limits);
  const warnings: string[] = [];

  const allEntities = await input.stores.replicaStore.listAllEntities();
  const byType = groupEntitiesByType(allEntities);
  const spaces = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.Space);
  const documents = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.Document);
  const outlineNodes = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.OutlineNode);
  const tasks = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.Task);
  const projects = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.Project);
  const links = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.EntityLink);
  const schemas = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.EntityPropertySchema);
  const customObjects = allEntities.filter((e) => e.entityType.startsWith("custom:"));

  const { manifestEntries: spaceManifest, pathBySpaceId } = buildSpacePathMap(spaces);
  collector.addJson("_inkade/spaces.json", spaceManifest);

  const outlineNodesByDoc = new Map<string, OutlineNodeData[]>();
  for (const nodeEntity of outlineNodes) {
    if (!isPlainRecord(nodeEntity.data)) continue;
    const docId = readStr(nodeEntity.data, "documentId") ?? nodeEntity.scopeRootId;
    if (!docId) continue;
    let list = outlineNodesByDoc.get(docId);
    if (!list) {
      list = [];
      outlineNodesByDoc.set(docId, list);
    }
    list.push(parseOutlineNodeData(nodeEntity.data, nodeEntity.entityId));
  }

  const { docPathById, outlineNodesManifest } = packageDocuments(
    collector,
    documents,
    outlineNodesByDoc,
    pathBySpaceId,
  );
  collector.addJson("_inkade/outline-nodes.json", { version: 1, documents: outlineNodesManifest });
  collector.addJson("_inkade/document-schemas.json", {
    version: 1,
    schemas: schemas.map((s) => s.data),
  });
  collector.addJson("_inkade/document-assets.json", { version: 1, assets: [] });

  const blobRecords = await input.blobs.listBlobs();
  const blobExport = await packageBlobs(collector, blobRecords, input.blobs, docPathById, warnings);
  collector.addJson(INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH, blobExport.manifest);

  const completeness: "complete" | "partial" = blobExport.manifest.completeness;
  collector.addJson(INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH, {
    version: INKADE_WORKSPACE_OBJECTS_MANIFEST_VERSION,
    completeness,
    objectTypes: [],
    objects: customObjects.map((entity) => {
      const data = isPlainRecord(entity.data) ? entity.data : {};
      const spacePath = entity.spaceId ? pathBySpaceId.get(entity.spaceId) : undefined;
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
    }),
    objectLinks: [],
    missingFiles: [],
  });

  collector.addJson("_inkade/tasks.json", {
    version: 1,
    projects: projects.map((p) => p.data),
    tasks: tasks.map((t) => t.data),
  });
  const documentPathBySourceId: Record<string, string> = {};
  for (const [sourceId, docPath] of docPathById.entries()) {
    documentPathBySourceId[sourceId] = docPath;
  }
  collector.addJson("_inkade/relations.json", {
    version: 1,
    documentPathBySourceId,
    links: links.map((l) => l.data),
  });

  const manifest: WorkspaceBackupManifest = workspaceBackupManifestSchema.strict().parse({
    manifestVersion: INKADE_WORKSPACE_BACKUP_MANIFEST_VERSION,
    syncProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    dbSchemaJournalIdx: LOCAL_VAULT_DB_SCHEMA_JOURNAL_IDX,
    exportedAt: input.nowIso ?? new Date().toISOString(),
    completeness,
  });
  collector.addJson(INKADE_WORKSPACE_BACKUP_MANIFEST_PATH, manifest);

  const zipBytes = mobileZipArchiveCodec.zip(collector.files);
  if (zipBytes.byteLength > limits.maxCompressedBytes) {
    throw new LocalVaultArchiveBudgetError(
      `Compressed archive size (${zipBytes.byteLength} bytes) exceeds limit ${limits.maxCompressedBytes}`,
    );
  }

  return {
    bytes: zipBytes,
    sha256: sha256Hex(zipBytes),
    completeness,
    manifest,
    missingBlobs: blobExport.missingBlobIds,
    warnings,
  };
}
