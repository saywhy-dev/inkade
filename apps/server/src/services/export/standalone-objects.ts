import { createHash } from "node:crypto";
import {
  asObjectId,
  evaluateScopeAccess,
  INKADE_ERROR_CODES,
  InkadeError,
  isCustomEntityType,
  OBJECT_BLOB_SOURCES,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  type AttachmentId,
  type ExportedObjectEntry,
  type ExportedObjectFile,
  type ExportedObjectType,
  type Space,
  type SpaceId,
  type StandaloneObjectMissingFile,
  type WorkspaceStandaloneObjectManifest,
  OBJECT_BLOB_ROLES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../../types.ts";
import { buildEntityScopePushdown, matchesAnyEntityType } from "../scope-guard.ts";
import type { AttachmentService } from "../attachment-service.ts";
import { INKADE_STANDALONE_BLOB_PATH_PREFIX, INKADE_WORKSPACE_OBJECTS_MANIFEST_VERSION } from "@inkade/core";

export interface StandaloneObjectExportDeps {
  readonly kernel: InkadeDbKernel;
  readonly principal: Principal;
  readonly attachmentService?: AttachmentService | undefined;
  readonly allSpaces: readonly Space[];
  readonly spacePaths: ReadonlyMap<SpaceId, string>;
  readonly exportedSpaceIds: ReadonlySet<SpaceId>;
}

export interface StandaloneObjectExportResult {
  readonly manifest: WorkspaceStandaloneObjectManifest;
  readonly files: Record<string, Uint8Array>;
  readonly objectCount: number;
  /** Space ids that own at least one exported object (for space/schema manifest inclusion). */
  readonly spaceIds: readonly SpaceId[];
}

interface BlobReadResult {
  readonly file?: ExportedObjectFile;
  readonly bytes?: Uint8Array;
  readonly missing?: StandaloneObjectMissingFile;
}

function classifyBlobFailure(err: unknown): StandaloneObjectMissingFile["reason"] {
  if (err instanceof InkadeError && err.code === INKADE_ERROR_CODES.byKey.NotFound) return "missing_file";
  const message = err instanceof Error ? err.message : String(err);
  if (/SHA-256/i.test(message)) return "hash_mismatch";
  if (/missing on disk/i.test(message)) return "missing_file";
  return "read_error";
}

async function readAuthorizedBlob(
  deps: StandaloneObjectExportDeps,
  objectId: string,
  blobId: AttachmentId,
  file: Omit<ExportedObjectFile, "archivePath" | "byteSize" | "sha256">,
): Promise<BlobReadResult> {
  const { kernel, principal, attachmentService } = deps;
  if (!attachmentService) {
    return { missing: { objectId: asObjectId(objectId), blobId, reason: "read_error" } };
  }
  try {
    await attachmentService.getAttachment(principal, blobId);
  } catch (err) {
    const denied =
      err instanceof InkadeError &&
      (err.code === INKADE_ERROR_CODES.byKey.Forbidden ||
        err.code === INKADE_ERROR_CODES.byKey.NotFound);
    if (denied) {
      const existing = await kernel.blob.getAttachmentById(principal.workspaceId, blobId);
      // A live row this principal cannot read is silently excluded, never named in the ZIP.
      if (existing) return {};
    }
    return { missing: { objectId: asObjectId(objectId), blobId, reason: classifyBlobFailure(err) } };
  }
  try {
    const { attachment, bytes } = await attachmentService.downloadAttachment(principal, blobId);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== attachment.sha256 || bytes.byteLength !== attachment.byteSize) {
      return { missing: { objectId: asObjectId(objectId), blobId, reason: "hash_mismatch" } };
    }
    return {
      file: {
        ...file,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        archivePath: `${INKADE_STANDALONE_BLOB_PATH_PREFIX}${sha256}`,
        byteSize: bytes.byteLength,
        sha256,
      },
      bytes,
    };
  } catch (err) {
    const reason = classifyBlobFailure(err);
    return { missing: { objectId: asObjectId(objectId), blobId, reason } };
  }
}

async function listScopedCustomObjects(
  deps: StandaloneObjectExportDeps,
  typeId: ExportedObjectType["typeId"],
  missingFiles: StandaloneObjectMissingFile[],
  blobBytes: Record<string, Uint8Array>,
): Promise<ExportedObjectEntry[]> {
  const { kernel, principal, allSpaces, spacePaths } = deps;
  const pushdown = buildEntityScopePushdown(principal, allSpaces, typeId);
  if (pushdown.isEmpty) return [];
  const entries: ExportedObjectEntry[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  while (true) {
    const page = await kernel.object.listObjects(principal.workspaceId, {
      typeId,
      scope: pushdown.filter,
      includeTrashed: false,
      includeSystem: false,
      limit: 500,
      cursor,
    });
    for (const object of page.objects) {
      const tags = await kernel.object.listTagsForEntity(
        principal.workspaceId,
        object.typeId,
        object.id,
      );
      const decision = evaluateScopeAccess(
        principal.scope,
        "read",
        {
          entityType: object.typeId,
          spaceId: object.spaceId,
          tags,
          trustTier: object.trustTier,
        },
        allSpaces,
      );
      if (!decision.allowed) continue;
      const bindings = await kernel.blob.listObjectBlobs(
        principal.workspaceId,
        object.typeId,
        object.id,
      );
      const files: ExportedObjectFile[] = [];
      const packagedBlobIds = new Set<AttachmentId>();
      for (const binding of bindings) {
        if (binding.source === OBJECT_BLOB_SOURCES.byKey.InlineRef && binding.sourceRefId.length > 0) continue;
        const read = await readAuthorizedBlob(deps, object.id, binding.blobId, {
          blobId: binding.blobId,
          role: binding.role,
          source: binding.source,
          sourceRefId: binding.sourceRefId,
          filename: "file",
          mimeType: "application/octet-stream",
        });
        if (read.file) {
          files.push(read.file);
          packagedBlobIds.add(read.file.blobId);
        }
        if (read.missing) missingFiles.push(read.missing);
        if (read.file && read.bytes) blobBytes[read.file.archivePath] = read.bytes;
      }
      if (object.coverBlobId !== null && !packagedBlobIds.has(object.coverBlobId)) {
        const coverRead = await readAuthorizedBlob(deps, object.id, object.coverBlobId, {
          blobId: object.coverBlobId,
          role: OBJECT_BLOB_ROLES.byKey.Cover,
          source: OBJECT_BLOB_SOURCES.byKey.Explicit,
          sourceRefId: "",
          filename: "file",
          mimeType: "application/octet-stream",
        });
        if (coverRead.file) {
          files.push(coverRead.file);
          packagedBlobIds.add(coverRead.file.blobId);
        }
        if (coverRead.missing) missingFiles.push(coverRead.missing);
        if (coverRead.file && coverRead.bytes) {
          blobBytes[coverRead.file.archivePath] = coverRead.bytes;
        }
      }
      const coverBlobId =
        object.coverBlobId !== null && packagedBlobIds.has(object.coverBlobId)
          ? object.coverBlobId
          : null;
      entries.push({
        objectId: object.id,
        typeId: object.typeId,
        spacePath: object.spaceId ? (spacePaths.get(object.spaceId) ?? object.spaceId) : "",
        spaceId: object.spaceId,
        title: object.title,
        summary: object.summary,
        icon: object.icon,
        trustTier: object.trustTier,
        visibility: object.visibility,
        data: object.data,
        tags: [...tags],
        coverBlobId,
        createdAt: object.createdAt,
        updatedAt: object.updatedAt,
        files,
      });
    }
    const next = page.nextCursor;
    if (!next) break;
    if (seenCursors.has(next)) break;
    seenCursors.add(next);
    cursor = next;
  }
  return entries;
}

async function exportTypeFields(
  deps: StandaloneObjectExportDeps,
  typeId: ExportedObjectType["typeId"],
  authorizedSpaceIds: ReadonlySet<string>,
): Promise<ExportedObjectType["fields"]> {
  const schemas = await deps.kernel.object.listPropertySchemas(deps.principal.workspaceId, typeId);
  const fields: ExportedObjectType["fields"] = [];
  const seen = new Set<string>();
  for (const schema of schemas) {
    const scopeSpaceId = schema.scopeId ?? schema.spaceId;
    if (
      schema.scopeType !== PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace &&
      (scopeSpaceId === null || !authorizedSpaceIds.has(scopeSpaceId))
    ) {
      continue;
    }
    for (const field of schema.fields) {
      if (seen.has(field.key)) continue;
      seen.add(field.key);
      fields.push(field);
    }
  }
  return fields;
}

/**
 * Emits the documentPath-independent `_inkade/objects.json` section plus its content-addressed
 * bytes. Out-of-scope types/objects/blobs are silently omitted; unreadable authorized bytes are
 * reported as `missingFiles` so the manifest never claims a completeness it cannot prove.
 */
export async function buildStandaloneObjectExport(
  deps: StandaloneObjectExportDeps,
): Promise<StandaloneObjectExportResult> {
  const { kernel, principal } = deps;
  const registeredTypes = await kernel.object.listObjectTypes(principal.workspaceId);
  const objectTypes: ExportedObjectType[] = [];
  const objects: ExportedObjectEntry[] = [];
  const missingFiles: StandaloneObjectMissingFile[] = [];
  const blobBytes: Record<string, Uint8Array> = {};
  const exportedIds = new Set<string>();
  const exportedTypeIds = new Set<string>();
  const authorizedSpaceIds = new Set<string>(deps.exportedSpaceIds);

  for (const type of registeredTypes) {
    if (type.deletedAt !== null || !isCustomEntityType(type.typeId)) continue;
    if (!matchesAnyEntityType(type.typeId, principal.scope.allowedEntityTypes)) continue;
    const entries = await listScopedCustomObjects(deps, type.typeId, missingFiles, blobBytes);
    if (entries.length === 0) continue;
    exportedTypeIds.add(type.typeId);
    for (const entry of entries) {
      exportedIds.add(entry.objectId);
      if (entry.spaceId !== null) authorizedSpaceIds.add(entry.spaceId);
    }
    objects.push(...entries);
    objectTypes.push({
      typeId: type.typeId,
      name: type.name,
      pluralName: type.pluralName,
      icon: type.icon,
      description: type.description,
      capabilities: [...type.capabilities],
      defaultLayout: type.defaultLayout,
      allowAgentWrite: type.allowAgentWrite,
      fields: await exportTypeFields(deps, type.typeId, authorizedSpaceIds),
    });
  }

  // Only edges whose BOTH endpoints are exported (therefore authorized) cross the boundary.
  const objectLinks: WorkspaceStandaloneObjectManifest["objectLinks"] = [];
  for (const srcType of exportedTypeIds) {
    const seenPageKeys = new Set<string>();
    let before: { readonly updatedAt: string; readonly id: string } | undefined;
    while (true) {
      const links = await kernel.object.listLinks(principal.workspaceId, {
        srcType: srcType as ExportedObjectType["typeId"],
        limit: 500,
        before,
      });
      for (const link of links) {
        const dstId = link.dstId;
        if (
          dstId === null ||
          !exportedIds.has(link.srcId) ||
          !exportedIds.has(dstId) ||
          !exportedTypeIds.has(link.srcType) ||
          !exportedTypeIds.has(link.dstType)
        ) {
          continue;
        }
        objectLinks.push({
          srcType: link.srcType,
          srcId: asObjectId(link.srcId),
          dstType: link.dstType,
          dstId: asObjectId(dstId),
          relationKind: link.relationKind,
          ...(link.anchor?.anchorText ? { label: link.anchor.anchorText } : {}),
        });
      }
      if (links.length < 500) break;
      const last = links[links.length - 1];
      if (!last) break;
      const pageKey = `${last.updatedAt}\0${last.id}`;
      if (seenPageKeys.has(pageKey)) break;
      seenPageKeys.add(pageKey);
      before = { updatedAt: last.updatedAt, id: last.id };
    }
  }

  const manifest: WorkspaceStandaloneObjectManifest = {
    version: INKADE_WORKSPACE_OBJECTS_MANIFEST_VERSION,
    completeness: missingFiles.length === 0 ? "complete" : "partial",
    objectTypes,
    objects,
    objectLinks,
    missingFiles,
  };
  const spaceIds = [...new Set(
    objects
      .map((object) => object.spaceId)
      .filter((spaceId): spaceId is SpaceId => spaceId !== null),
  )];
  return { manifest, files: blobBytes, objectCount: objects.length, spaceIds };
}
