import {
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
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
  inferLocalVaultBlobEntityType,
  LocalVaultBlobIntegrityError,
  type LocalVaultBlobRecord,
  type LocalVaultBlobStore,
} from "./local-vault-blobs.ts";
import type { LocalVaultId } from "./local-vault-id.ts";
import {
  readStr,
  readStrArray,
  readStrOrEmpty,
} from "./local-vault-record-readers.ts";
import {
  buildDocumentAssetsExport,
  buildSpacePathMap,
  buildStandaloneObjectsExportData,
  orderOutlineNodesDfs,
  parseOutlineNodeData,
  readConsistentExportSnapshot,
  readCurrentCommitSeq,
  renderOutlineMarkdown,
  sanitizeFilename,
  sanitizePathSegment,
  type ZipOutlineNodeData,
} from "./local-vault-zip-helpers.ts";
import type { MobileSharedSyncStores } from "./sync-sqlite-store.ts";
import {
  DEFAULT_MOBILE_ZIP_LIMITS,
  mobileZipArchiveCodec,
  type MobileZipUnzipLimits,
} from "./zip-archive-codec.ts";

/** Aligns with `packages/db/drizzle/meta/_journal.json` latest idx (`0003_worker_jobs_and_fts_leases`). */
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
const FILESYSTEM_IO_ERROR_CODES = new Set([
  "ENOENT",
  "EACCES",
  "EPERM",
  "EISDIR",
  "ENOSPC",
  "EIO",
  "EBADF",
  "EMFILE",
  "ENFILE",
]);

function getOrEmptyList<T>(map: ReadonlyMap<string, readonly T[]>, key: string): readonly T[] {
  const hit = map.get(key);
  return hit !== undefined ? hit : [];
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
    if (Object.prototype.hasOwnProperty.call(this.files, path)) {
      throw new Error(`Duplicate ZIP archive entry path "${path}"`);
    }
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

function isExpectedFileIoError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = "code" in err && typeof err.code === "string" ? err.code : "";
  if (FILESYSTEM_IO_ERROR_CODES.has(code)) return true;
  if (err instanceof Error && /^(ENOENT|EACCES|EPERM|EISDIR|ENOSPC|EIO)\b/.test(err.message)) {
    return true;
  }
  return false;
}

function classifyBlobFailureReason(err: unknown): WorkspaceAttachmentMissingReason {
  if (err instanceof LocalVaultBlobIntegrityError) {
    if (err.reason === "missing_file") return "missing_file";
    if (err.reason === "hash_mismatch") return "hash_mismatch";
  }
  if (
    err &&
    typeof err === "object" &&
    "code" in err &&
    err.code === "ENOENT"
  ) {
    return "missing_file";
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
  usedPathsLower: Set<string>,
): string {
  const stem = sanitizePathSegment(slug ?? title, sanitizePathSegment(docId.slice(-8), "note"));
  const safeId = sanitizePathSegment(docId, "doc");
  let candidate = `${spacePath}/${stem}.md`;
  if (usedPathsLower.has(candidate.toLowerCase())) {
    candidate = `${spacePath}/${stem}-${safeId}.md`;
  }
  let suffix = 2;
  while (usedPathsLower.has(candidate.toLowerCase())) {
    candidate = `${spacePath}/${stem}-${safeId}-${suffix}.md`;
    suffix += 1;
  }
  usedPathsLower.add(candidate.toLowerCase());
  return candidate;
}

function buildDocumentFrontmatter(
  doc: StoredSyncEntity,
  data: Record<string, unknown>,
  title: string,
  kind: string,
): Record<string, unknown> {
  const slug = readStr(data, "slug");
  const icon = readStr(data, "icon");
  const docStatus = readStr(data, "docStatus");
  const dailyDate = readStr(data, "dailyDate");
  const sourceUrl = readStr(data, "sourceUrl");
  const trashedAt = readStr(data, "trashedAt");
  const visibility = readStr(data, "visibility") ?? DOCUMENT_VISIBILITIES.byKey.User;
  const properties = isPlainRecord(data["properties"]) ? data["properties"] : null;
  const sourceMeta = isPlainRecord(data["sourceMeta"]) ? data["sourceMeta"] : null;
  return {
    title,
    kind,
    ...(slug ? { slug } : {}),
    ...(icon ? { icon } : {}),
    pinned: data["pinned"] === true,
    visibility,
    tags: readStrArray(data, "tags"),
    aliases: readStrArray(data, "aliases"),
    ...(docStatus ? { docStatus } : {}),
    ...(dailyDate ? { dailyDate } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(properties && Object.keys(properties).length > 0 ? { properties } : {}),
    ...(sourceMeta ? { sourceMeta } : {}),
    ...(trashedAt !== null ? { trashedAt } : {}),
    createdAt: readStr(data, "createdAt") ?? doc.updatedAt,
    updatedAt: doc.updatedAt,
  };
}

function packageDocuments(
  collector: ZipFileCollector,
  documents: readonly StoredSyncEntity[],
  outlineNodesByDoc: ReadonlyMap<string, readonly ZipOutlineNodeData[]>,
  spacePaths: ReadonlyMap<string, string>,
  warnings: string[],
): {
  readonly docPathById: ReadonlyMap<string, string>;
  readonly outlineNodesManifest: Readonly<Record<string, readonly string[]>>;
} {
  const usedPathsLower = new Set<string>();
  const docPathById = new Map<string, string>();
  const outlineNodesManifest: Record<string, readonly string[]> = {};

  for (const doc of documents) {
    if (!isPlainRecord(doc.data)) continue;
    const data = doc.data;
    const spaceId = doc.spaceId ?? readStr(data, "spaceId") ?? "default";
    const spacePath = spacePaths.get(spaceId) ?? sanitizePathSegment(spaceId, "notes");
    const title = readStr(data, "title") ?? doc.entityId;
    const kind = readStr(data, "kind") ?? DOCUMENT_KINDS.byKey.Article;
    const docPath = buildUniqueDocumentPath(
      spacePath,
      title,
      readStr(data, "slug"),
      doc.entityId,
      usedPathsLower,
    );
    docPathById.set(doc.entityId, docPath);

    const { ordered: orderedNodes, orphanOrCycleCount } = orderOutlineNodesDfs(
      getOrEmptyList(outlineNodesByDoc, doc.entityId),
    );
    if (orphanOrCycleCount > 0) {
      warnings.push(
        `Recovered ${orphanOrCycleCount} orphaned or cyclic outline node(s) in document "${doc.entityId}"`,
      );
    }
    if (orderedNodes.length > 0) {
      outlineNodesManifest[docPath] = orderedNodes.map((n) => n.id);
    }
    const baseMarkdown = readStrOrEmpty(data, "contentMarkdown");
    const bodyMarkdown =
      kind === DOCUMENT_KINDS.byKey.Outline && orderedNodes.length > 0
        ? renderOutlineMarkdown(orderedNodes)
        : baseMarkdown;

    collector.addText(
      docPath,
      serializeMarkdownWithFrontmatter({
        bodyMarkdown,
        frontmatter: buildDocumentFrontmatter(doc, data, title, kind),
      }),
    );
  }

  return { docPathById, outlineNodesManifest };
}

interface LocalVaultTaskAttachmentBinding {
  readonly entityType: "task";
  readonly entityId: string;
  readonly source: "entity_attachment";
}

type LocalVaultExportAttachmentBinding =
  | WorkspaceAttachmentBinding
  | LocalVaultTaskAttachmentBinding;

interface LocalVaultExportAttachmentEntry extends Omit<WorkspaceAttachmentEntry, "bindings"> {
  readonly bindings: readonly LocalVaultExportAttachmentBinding[];
}

interface LocalVaultExportAttachmentManifest
  extends Omit<WorkspaceAttachmentManifest, "attachments"> {
  readonly attachments: readonly LocalVaultExportAttachmentEntry[];
}

async function packageBlobs(
  collector: ZipFileCollector,
  blobRecords: readonly LocalVaultBlobRecord[],
  blobs: LocalVaultBlobStore,
  docPathById: ReadonlyMap<string, string>,
  taskIdSet: ReadonlySet<string>,
  warnings: string[],
): Promise<{
  readonly manifest: LocalVaultExportAttachmentManifest;
  readonly missingBlobIds: readonly string[];
}> {
  const entries: LocalVaultExportAttachmentEntry[] = [];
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
      const targetEntityType = inferLocalVaultBlobEntityType(record.entityType, record.documentId);
      let bindings: LocalVaultExportAttachmentBinding[] = [];
      if (
        record.documentId &&
        targetEntityType === CORE_ENTITY_TYPES.byKey.Task &&
        taskIdSet.has(record.documentId)
      ) {
        bindings = [
          {
            entityType: CORE_ENTITY_TYPES.byKey.Task,
            entityId: record.documentId,
            source: "entity_attachment",
          },
        ];
      } else if (record.documentId && targetEntityType === CORE_ENTITY_TYPES.byKey.Document) {
        const docPath = docPathById.get(record.documentId);
        if (docPath) {
          bindings = [
            {
              documentPath: docPath,
              documentId: record.documentId,
              source: "entity_attachment",
            },
          ];
        }
      }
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
      if (!(err instanceof LocalVaultBlobIntegrityError) && !isExpectedFileIoError(err)) {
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

  const snapshot = await readConsistentExportSnapshot(input.stores.executor);
  const byType = groupEntitiesByType(snapshot.entities);
  const spaces = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.Space);
  const documents = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.Document);
  const outlineNodes = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.OutlineNode);
  const tasks = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.Task);
  const projects = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.Project);
  const links = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.EntityLink);
  const schemas = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.EntityPropertySchema);
  const objectTypes = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.ObjectType);
  const objectBlobs = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.ObjectBlob);
  const documentAssets = getOrEmptyList(byType, CORE_ENTITY_TYPES.byKey.DocumentAsset);
  const customObjects = snapshot.entities.filter((e) => e.entityType.startsWith("custom:"));

  const { manifestEntries: spaceManifest, pathBySpaceId } = buildSpacePathMap(spaces, warnings);
  collector.addJson("_inkade/spaces.json", spaceManifest);

  const outlineNodesByDoc = new Map<string, ZipOutlineNodeData[]>();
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
    warnings,
  );
  collector.addJson("_inkade/outline-nodes.json", { version: 1, documents: outlineNodesManifest });
  collector.addJson("_inkade/document-schemas.json", {
    version: 1,
    schemas: schemas.map((s) => s.data),
  });

  const assetsExport = buildDocumentAssetsExport(documentAssets, docPathById, warnings);
  collector.addJson("_inkade/document-assets.json", { version: 1, assets: assetsExport.assets });

  const taskIdSet = new Set(tasks.map((task) => task.entityId));
  const blobExport = await packageBlobs(
    collector,
    snapshot.blobRecords,
    input.blobs,
    docPathById,
    taskIdSet,
    warnings,
  );
  collector.addJson(INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH, blobExport.manifest);

  const standaloneObjects = buildStandaloneObjectsExportData({
    objectTypeEntities: objectTypes,
    customObjects,
    schemas,
    links,
    objectBlobs,
    pathBySpaceId,
    warnings,
  });

  const postCommitSeq = await readCurrentCommitSeq(input.stores.executor);
  let concurrentMutation = false;
  if (postCommitSeq !== snapshot.commitSeq) {
    concurrentMutation = true;
    warnings.push(
      `Local vault changed during export (commitSeq ${snapshot.commitSeq} -> ${postCommitSeq}); marking backup partial`,
    );
  }

  const completeness: "complete" | "partial" =
    blobExport.manifest.completeness === "complete" &&
    !assetsExport.hadUnexportable &&
    !standaloneObjects.hadUnexportable &&
    !concurrentMutation
      ? "complete"
      : "partial";

  collector.addJson(INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH, {
    version: INKADE_WORKSPACE_OBJECTS_MANIFEST_VERSION,
    completeness,
    objectTypes: standaloneObjects.objectTypes,
    objects: standaloneObjects.objects,
    objectLinks: standaloneObjects.objectLinks,
    missingFiles: standaloneObjects.missingFiles,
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
