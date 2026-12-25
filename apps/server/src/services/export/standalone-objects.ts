import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import {
  asObjectId,
  evaluateScopeAccess,
  INKADE_ERROR_CODES,
  INKADE_STANDALONE_BLOB_PATH_PREFIX,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_VERSION,
  InkadeError,
  isCustomEntityType,
  OBJECT_BLOB_ROLES,
  OBJECT_BLOB_SOURCES,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  type AttachmentId,
  type ExportedObjectEntry,
  type ExportedObjectFile,
  type ExportedObjectType,
  type ObjectRecord,
  type Space,
  type SpaceId,
  type StandaloneObjectMissingFile,
  type WorkspaceStandaloneObjectManifest,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../../types.ts";
import type { AttachmentService } from "../attachment-service.ts";
import { buildEntityScopePushdown, matchesAnyEntityType } from "../scope-guard.ts";
import {
  AttachmentStageSession,
  classifyAttachmentStreamFailure,
  type ExportTotalByteBudget,
  type StreamingZipWriter,
} from "./streaming-zip-writer.ts";
import { resolveExportTempDir } from "./temp-file-stream.ts";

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

interface PlannedBlobRef {
  readonly blobId: AttachmentId;
  readonly fileTemplate: Omit<ExportedObjectFile, "archivePath" | "byteSize" | "sha256">;
  readonly isCover: boolean;
}

interface PlannedStandaloneObject {
  readonly object: ObjectRecord;
  readonly spacePath: string;
  readonly tags: readonly string[];
  readonly blobRefs: readonly PlannedBlobRef[];
}

export interface PlannedStandaloneObjectExport {
  readonly objectTypes: readonly ExportedObjectType[];
  readonly objects: readonly PlannedStandaloneObject[];
  readonly objectLinks: readonly WorkspaceStandaloneObjectManifest["objectLinks"][number][];
  readonly spaceIds: readonly SpaceId[];
}

type StreamBlobOutcome =
  | { readonly status: "ok"; readonly file: ExportedObjectFile }
  | { readonly status: "denied" }
  | { readonly status: "missing"; readonly reason: StandaloneObjectMissingFile["reason"] };

interface BlobStreamSink {
  readonly totalByteBudget: () => ExportTotalByteBudget;
  readonly writeStaged: (
    archivePath: string,
    staged: Extract<Awaited<ReturnType<AttachmentStageSession["stageFromBlobHandle"]>>, { readonly ok: true }>,
  ) => Promise<void>;
  readonly writeBytes: (
    archivePath: string,
    bytes: Uint8Array,
    metadata: { readonly filename: string; readonly mimeType: string },
  ) => Promise<void>;
}

function isBudgetError(err: unknown): boolean {
  return (
    err instanceof InkadeError &&
    err.code === INKADE_ERROR_CODES.byKey.ValidationError &&
    typeof err.details === "object" &&
    err.details !== null &&
    ("maxTotalBytes" in err.details || "maxEntries" in err.details || "maxCompressedBytes" in err.details)
  );
}

async function listPlannedCustomObjects(
  deps: StandaloneObjectExportDeps,
  typeId: ExportedObjectType["typeId"],
): Promise<PlannedStandaloneObject[]> {
  const { kernel, principal, allSpaces, spacePaths } = deps;
  const pushdown = buildEntityScopePushdown(principal, allSpaces, typeId);
  if (pushdown.isEmpty) return [];
  const entries: PlannedStandaloneObject[] = [];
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
      const blobRefs: PlannedBlobRef[] = [];
      const seenBlobIds = new Set<AttachmentId>();
      for (const binding of bindings) {
        if (binding.source === OBJECT_BLOB_SOURCES.byKey.InlineRef && binding.sourceRefId.length > 0) {
          continue;
        }
        seenBlobIds.add(binding.blobId);
        blobRefs.push({
          blobId: binding.blobId,
          fileTemplate: {
            blobId: binding.blobId,
            role: binding.role,
            source: binding.source,
            sourceRefId: binding.sourceRefId,
            filename: "file",
            mimeType: "application/octet-stream",
          },
          isCover: false,
        });
      }
      if (object.coverBlobId !== null && !seenBlobIds.has(object.coverBlobId)) {
        blobRefs.push({
          blobId: object.coverBlobId,
          fileTemplate: {
            blobId: object.coverBlobId,
            role: OBJECT_BLOB_ROLES.byKey.Cover,
            source: OBJECT_BLOB_SOURCES.byKey.Explicit,
            sourceRefId: "",
            filename: "file",
            mimeType: "application/octet-stream",
          },
          isCover: true,
        });
      }
      entries.push({
        object,
        spacePath: object.spaceId ? (spacePaths.get(object.spaceId) ?? object.spaceId) : "",
        tags: [...tags],
        blobRefs,
      });
    }
    const next = page.nextCursor;
    if (!next || seenCursors.has(next)) break;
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

/** Phase 1 pure DB planner for standalone objects (zero attachment/blob bytes read). */
export async function planStandaloneObjectExport(
  deps: StandaloneObjectExportDeps,
): Promise<PlannedStandaloneObjectExport> {
  const { kernel, principal } = deps;
  const registeredTypes = await kernel.object.listObjectTypes(principal.workspaceId);
  const objectTypes: ExportedObjectType[] = [];
  const objects: PlannedStandaloneObject[] = [];
  const exportedIds = new Set<string>();
  const exportedTypeIds = new Set<string>();
  const authorizedSpaceIds = new Set<string>(deps.exportedSpaceIds);
  const spaceIds = new Set<SpaceId>();

  for (const type of registeredTypes) {
    if (type.deletedAt !== null || !isCustomEntityType(type.typeId)) continue;
    if (!matchesAnyEntityType(type.typeId, principal.scope.allowedEntityTypes)) continue;
    const entries = await listPlannedCustomObjects(deps, type.typeId);
    if (entries.length === 0) continue;
    exportedTypeIds.add(type.typeId);
    for (const entry of entries) {
      exportedIds.add(entry.object.id);
      if (entry.object.spaceId !== null) {
        authorizedSpaceIds.add(entry.object.spaceId);
        spaceIds.add(entry.object.spaceId);
      }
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

  const objectLinks: WorkspaceStandaloneObjectManifest["objectLinks"][number][] = [];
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

  return {
    objectTypes,
    objects,
    objectLinks,
    spaceIds: [...spaceIds],
  };
}

const UNBOUNDED_DEDUPED_BUDGET: ExportTotalByteBudget = {
  currentUncompressedBytes: 0,
  maxTotalBytes: Number.MAX_SAFE_INTEGER,
};

async function resolveAndStreamBlob(input: {
  readonly kernel: InkadeDbKernel;
  readonly principal: Principal;
  readonly attachmentService: AttachmentService | undefined;
  readonly stageSession: AttachmentStageSession;
  readonly sink: BlobStreamSink;
  readonly writtenArchivePaths: Set<string>;
  readonly ref: PlannedBlobRef;
}): Promise<StreamBlobOutcome> {
  const {
    kernel,
    principal,
    attachmentService,
    stageSession,
    sink,
    writtenArchivePaths,
    ref,
  } = input;
  if (!attachmentService) {
    return { status: "missing", reason: "read_error" };
  }
  try {
    await attachmentService.getAttachment(principal, ref.blobId);
  } catch (err) {
    if (err instanceof InkadeError && err.code === INKADE_ERROR_CODES.byKey.Forbidden) {
      return { status: "denied" };
    }
    if (err instanceof InkadeError && err.code === INKADE_ERROR_CODES.byKey.NotFound) {
      const existsInLiveDb =
        (await kernel.blob.getAttachmentById(principal.workspaceId, ref.blobId)) !== null;
      if (existsInLiveDb) return { status: "denied" };
    }
    return { status: "missing", reason: classifyAttachmentStreamFailure(err) };
  }

  try {
    if (typeof attachmentService.resolveDownloadBlob === "function") {
      const resolved = await attachmentService.resolveDownloadBlob(principal, ref.blobId);
      const candidateArchivePath = `${INKADE_STANDALONE_BLOB_PATH_PREFIX}${resolved.attachment.sha256}`;
      const alreadyWritten = writtenArchivePaths.has(candidateArchivePath);
      const staged = await stageSession.stageFromBlobHandle(
        resolved,
        alreadyWritten ? UNBOUNDED_DEDUPED_BUDGET : sink.totalByteBudget(),
      );
      if (!staged.ok) {
        return { status: "missing", reason: staged.reason };
      }
      const archivePath = `${INKADE_STANDALONE_BLOB_PATH_PREFIX}${staged.sha256}`;
      if (!writtenArchivePaths.has(archivePath)) {
        writtenArchivePaths.add(archivePath);
        await sink.writeStaged(archivePath, staged);
      }
      return {
        status: "ok",
        file: {
          ...ref.fileTemplate,
          filename: staged.attachment.filename,
          mimeType: staged.attachment.mimeType,
          archivePath,
          byteSize: staged.byteSize,
          sha256: staged.sha256,
        },
      };
    }

    const { attachment, bytes } = await attachmentService.downloadAttachment(principal, ref.blobId);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== attachment.byteSize) {
      return { status: "missing", reason: "byte_size_mismatch" };
    }
    if (sha256 !== attachment.sha256) {
      return { status: "missing", reason: "hash_mismatch" };
    }
    const archivePath = `${INKADE_STANDALONE_BLOB_PATH_PREFIX}${sha256}`;
    if (!writtenArchivePaths.has(archivePath)) {
      writtenArchivePaths.add(archivePath);
      await sink.writeBytes(archivePath, bytes, {
        filename: attachment.filename,
        mimeType: attachment.mimeType,
      });
    }
    return {
      status: "ok",
      file: {
        ...ref.fileTemplate,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        archivePath,
        byteSize: bytes.byteLength,
        sha256,
      },
    };
  } catch (err) {
    if (isBudgetError(err)) throw err;
    return { status: "missing", reason: classifyAttachmentStreamFailure(err) };
  }
}

async function materializeStandaloneObjectsWithSink(input: {
  readonly plan: PlannedStandaloneObjectExport;
  readonly kernel: InkadeDbKernel;
  readonly principal: Principal;
  readonly attachmentService: AttachmentService | undefined;
  readonly stageSession: AttachmentStageSession;
  readonly sink: BlobStreamSink;
}): Promise<{
  readonly manifest: WorkspaceStandaloneObjectManifest;
  readonly objectCount: number;
  readonly spaceIds: readonly SpaceId[];
}> {
  const { plan, kernel, principal, attachmentService, stageSession, sink } = input;
  const missingFiles: StandaloneObjectMissingFile[] = [];
  const exportedEntries: ExportedObjectEntry[] = [];
  const writtenArchivePaths = new Set<string>();
  const verifiedCache = new Map<string, StreamBlobOutcome>();

  for (const planned of plan.objects) {
    const files: ExportedObjectFile[] = [];
    const packagedBlobIds = new Set<AttachmentId>();
    for (const ref of planned.blobRefs) {
      if (ref.isCover && packagedBlobIds.has(ref.blobId)) continue;
      let outcome = verifiedCache.get(ref.blobId);
      if (!outcome) {
        outcome = await resolveAndStreamBlob({
          kernel,
          principal,
          attachmentService,
          stageSession,
          sink,
          writtenArchivePaths,
          ref,
        });
        verifiedCache.set(ref.blobId, outcome);
      }
      if (outcome.status === "ok") {
        files.push({
          ...ref.fileTemplate,
          filename: outcome.file.filename,
          mimeType: outcome.file.mimeType,
          archivePath: outcome.file.archivePath,
          byteSize: outcome.file.byteSize,
          sha256: outcome.file.sha256,
        });
        packagedBlobIds.add(ref.blobId);
      } else if (outcome.status === "missing") {
        missingFiles.push({
          objectId: planned.object.id,
          blobId: ref.blobId,
          reason: outcome.reason,
        });
      }
    }
    const coverBlobId =
      planned.object.coverBlobId !== null && packagedBlobIds.has(planned.object.coverBlobId)
        ? planned.object.coverBlobId
        : null;
    exportedEntries.push({
      objectId: planned.object.id,
      typeId: planned.object.typeId,
      spacePath: planned.spacePath,
      spaceId: planned.object.spaceId,
      title: planned.object.title,
      summary: planned.object.summary,
      icon: planned.object.icon,
      trustTier: planned.object.trustTier,
      visibility: planned.object.visibility,
      data: planned.object.data,
      tags: [...planned.tags],
      coverBlobId,
      createdAt: planned.object.createdAt,
      updatedAt: planned.object.updatedAt,
      files,
    });
  }

  const manifest: WorkspaceStandaloneObjectManifest = {
    version: INKADE_WORKSPACE_OBJECTS_MANIFEST_VERSION,
    completeness: missingFiles.length === 0 ? "complete" : "partial",
    objectTypes: [...plan.objectTypes],
    objects: exportedEntries,
    objectLinks: [...plan.objectLinks],
    missingFiles,
  };
  return { manifest, objectCount: exportedEntries.length, spaceIds: plan.spaceIds };
}

/** Phase 2 streaming standalone-object exporter: streams blobs straight to `StreamingZipWriter` without heap aggregation. */
export async function streamStandaloneObjectExport(input: {
  readonly plan: PlannedStandaloneObjectExport;
  readonly kernel: InkadeDbKernel;
  readonly principal: Principal;
  readonly attachmentService: AttachmentService | undefined;
  readonly writer: StreamingZipWriter;
  readonly stageSession: AttachmentStageSession;
}): Promise<{
  readonly manifest: WorkspaceStandaloneObjectManifest;
  readonly objectCount: number;
  readonly spaceIds: readonly SpaceId[];
}> {
  return await materializeStandaloneObjectsWithSink({
    plan: input.plan,
    kernel: input.kernel,
    principal: input.principal,
    attachmentService: input.attachmentService,
    stageSession: input.stageSession,
    sink: {
      totalByteBudget: () => input.writer.getTotalByteBudget(),
      writeStaged: async (archivePath, staged) => {
        await input.writer.addFileHandleEntry(archivePath, staged.stageHandle, staged.byteSize, {
          filename: staged.attachment.filename,
          mimeType: staged.attachment.mimeType,
        });
      },
      writeBytes: async (archivePath, bytes, metadata) => {
        await input.writer.addBytesEntry(archivePath, bytes, metadata);
      },
    },
  });
}

/**
 * Compatibility entry point used directly by standalone-object unit tests; production workspace
 * ZIP export uses `planStandaloneObjectExport` + `streamStandaloneObjectExport` to avoid buffering.
 */
export async function buildStandaloneObjectExport(
  deps: StandaloneObjectExportDeps,
): Promise<StandaloneObjectExportResult> {
  const plan = await planStandaloneObjectExport(deps);
  const files: Record<string, Uint8Array> = {};
  const ephemeralTempDir = resolveExportTempDir();
  const stageSession = new AttachmentStageSession(ephemeralTempDir);
  try {
    const streamed = await materializeStandaloneObjectsWithSink({
      plan,
      kernel: deps.kernel,
      principal: deps.principal,
      attachmentService: deps.attachmentService,
      stageSession,
      sink: {
        totalByteBudget: () => UNBOUNDED_DEDUPED_BUDGET,
        writeStaged: async (archivePath, staged) => {
          const buf = new Uint8Array(staged.byteSize);
          let pos = 0;
          while (pos < staged.byteSize) {
            const { bytesRead } = await staged.stageHandle.read(
              buf,
              pos,
              staged.byteSize - pos,
              pos,
            );
            if (bytesRead <= 0) break;
            pos += bytesRead;
          }
          files[archivePath] = pos === staged.byteSize ? buf : buf.subarray(0, pos);
        },
        writeBytes: (archivePath, bytes) => {
          files[archivePath] = bytes;
          return Promise.resolve();
        },
      },
    });
    return { ...streamed, files };
  } finally {
    try {
      await stageSession.close();
    } finally {
      await rm(ephemeralTempDir, { recursive: true, force: true });
    }
  }
}
