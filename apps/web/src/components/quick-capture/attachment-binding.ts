import {
  asObjectId,
  asSpaceId,
  asWorkspaceId,
  CORE_ENTITY_TYPES,
  createClientDeterministicId,
  ID_PREFIXES,
  ignoreExpectedError,
  isPlainRecord,
  type AttachmentId,
  type AttachmentRecord,
  type EntityAttachmentRecord,
  type EntityRef,
  type ObjectBlobRecord,
  type OpenEntityType,
  type Space,
  type SpaceId,
  type WorkspaceId,
  ATTACHMENT_EXTRACTION_STATUSES,
  OBJECT_BLOB_ROLES,
  OBJECT_BLOB_SOURCES,
} from "@inkade/core";
import { inkadeInvalidations, inkadeQueryKeys, isInkadeApiError, type InkadeClient } from "@inkade/sdk";
import type { LocalReplicaStore, SyncEngine } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";

export interface ReadyComposerAttachment {
  readonly localId: string;
  readonly attachmentId: AttachmentId;
  readonly filename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly downloadUrl: string;
  readonly insertedInline: boolean;
}

const IMAGE_EXT_PATTERN = /\.(png|jpe?g|gif|webp|avif)$/i;

/**
 * One attachment that could not reach its binding terminal state. `requiresReupload` is the
 * server-authoritative signal that the draft lease expired and the bytes were reclaimed, so only a
 * fresh upload can recover it; transport failures keep the original attachment id for a cheap retry.
 */
export interface AttachmentBindFailure {
  readonly localId: string;
  readonly attachmentId: AttachmentId;
  readonly code: string;
  readonly message: string;
  readonly requiresReupload: boolean;
}

export interface AttachmentBindOutcome {
  readonly boundLocalIds: readonly string[];
  readonly failures: readonly AttachmentBindFailure[];
}

const NO_ATTACHMENT_BIND_FAILURES: AttachmentBindOutcome = { boundLocalIds: [], failures: [] };

/** Classifies a bind rejection into a recoverable-upload vs transient-retry signal. */
export function classifyAttachmentBindFailure(
  localId: string,
  attachmentId: AttachmentId,
  reason: unknown,
): AttachmentBindFailure {
  const message = reason instanceof Error ? reason.message : String(reason);
  if (isInkadeApiError(reason)) {
    const reclaimed = reason.details?.attachmentStatus === "reclaimed";
    return {
      localId,
      attachmentId,
      code: reason.code,
      message,
      requiresReupload: reclaimed || reason.code === "NOT_FOUND" || reason.code === "CONFLICT",
    };
  }
  return {
    localId,
    attachmentId,
    code: reason instanceof Error ? reason.name : "UNKNOWN",
    message,
    requiresReupload: false,
  };
}

export function isImageAttachment(mimeType: string, filename: string): boolean {
  const lowerMime = mimeType.toLowerCase();
  return lowerMime.startsWith("image/") || IMAGE_EXT_PATTERN.test(filename.toLowerCase());
}

export function isPdfAttachment(mimeType: string, filename: string): boolean {
  const normalizedMime = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  return normalizedMime === "application/pdf" || filename.toLowerCase().endsWith(".pdf");
}

export function formatAttachmentMarkdownLink(params: {
  readonly filename: string;
  readonly downloadUrl: string;
  readonly mimeType: string;
}): string {
  const cleanLabel = params.filename.replace(/[[\]]/g, "").trim() || "attachment";
  const prefix = isImageAttachment(params.mimeType, params.filename) ? "!" : "";
  return `${prefix}[${cleanLabel}](${params.downloadUrl})`;
}

export function formatUninsertedAttachmentLinks(
  attachments: readonly ReadyComposerAttachment[],
): string {
  return attachments
    .filter((att) => !att.insertedInline)
    .map((att) =>
      formatAttachmentMarkdownLink({
        filename: att.filename,
        downloadUrl: att.downloadUrl,
        mimeType: att.mimeType,
      }),
    )
    .join(" ");
}

function resolveQuickCaptureWorkspaceId(queryClient: QueryClient | undefined): WorkspaceId {
  const spaces = queryClient?.getQueryData<readonly Space[]>(inkadeQueryKeys.spaces(false));
  const first = spaces?.[0];
  return first?.workspaceId ?? asWorkspaceId("ws_default");
}

function mergeAttachmentsList(
  prev: readonly AttachmentRecord[] | undefined,
  optimisticAttachments: readonly AttachmentRecord[],
): readonly AttachmentRecord[] {
  const list = prev ?? [];
  const ids = new Set(list.map((item) => item.id));
  return [...list, ...optimisticAttachments.filter((item) => !ids.has(item.id))];
}

function writeOptimisticAttachmentCaches(
  queryClient: QueryClient,
  target: EntityRef,
  optimisticBindings: readonly EntityAttachmentRecord[],
  optimisticAttachments: readonly AttachmentRecord[],
): void {
  const entityAttKey = inkadeQueryKeys.entityAttachments({
    entityType: target.entityType,
    entityId: target.entityId,
  });
  queryClient.setQueryData<readonly EntityAttachmentRecord[]>(entityAttKey, (prev) => {
    const list = prev ?? [];
    const ids = new Set(list.map((item) => item.id));
    return [...list, ...optimisticBindings.filter((item) => !ids.has(item.id))];
  });
  const targetAttKey = inkadeQueryKeys.attachments({
    entityType: target.entityType,
    entityId: target.entityId,
  });
  queryClient.setQueryData<readonly AttachmentRecord[]>(targetAttKey, (prev) =>
    mergeAttachmentsList(prev, optimisticAttachments),
  );
  for (const q of queryClient.getQueryCache().findAll({ queryKey: inkadeQueryKeys.attachmentsPrefix() })) {
    const qk = q.queryKey;
    if (qk.length !== 3 || !isPlainRecord(qk[2])) continue;
    const filter = qk[2] as {
      readonly entityType?: string;
      readonly entityId?: string;
      readonly orphanOnly?: boolean;
    };
    if (filter.orphanOnly) continue;
    if (filter.entityType !== undefined && filter.entityType !== target.entityType) continue;
    if (filter.entityId !== undefined && filter.entityId !== target.entityId) continue;
    queryClient.setQueryData<readonly AttachmentRecord[]>(qk, (prev) =>
      mergeAttachmentsList(prev, optimisticAttachments),
    );
  }
}

function toEntityAttachmentProjection(
  blob: ObjectBlobRecord,
  fallbackSpaceId: SpaceId,
): EntityAttachmentRecord {
  return {
    id: blob.id,
    workspaceId: blob.workspaceId,
    spaceId: blob.spaceId ?? fallbackSpaceId,
    entityType: blob.objectType,
    entityId: blob.objectId,
    attachmentId: blob.blobId,
    role: blob.role,
    createdAt: blob.createdAt,
    deletedAt: blob.deletedAt,
  };
}

function resolveObjectBlobScopeRootType(targetType: OpenEntityType): OpenEntityType | null {
  if (
    targetType === CORE_ENTITY_TYPES.byKey.Document ||
    targetType === CORE_ENTITY_TYPES.byKey.Task ||
    targetType === CORE_ENTITY_TYPES.byKey.Project ||
    targetType.startsWith("custom:")
  ) {
    return targetType;
  }
  return null;
}

async function bindQuickCaptureWithSyncEngine(
  target: EntityRef,
  attachments: readonly ReadyComposerAttachment[],
  syncEngine: SyncEngine,
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient | undefined,
  explicitSpaceId: SpaceId | undefined,
): Promise<AttachmentBindOutcome> {
  const failures: AttachmentBindFailure[] = [];
  const boundLocalIds: string[] = [];
  const nowIso = new Date().toISOString();
  const workspaceId = resolveQuickCaptureWorkspaceId(queryClient);
  const spaceId = explicitSpaceId ?? asSpaceId("spc_inbox");
  const scopeRootType = resolveObjectBlobScopeRootType(target.entityType);
  const optimisticObjectBlobs: ObjectBlobRecord[] = [];
  const optimisticAttachments: AttachmentRecord[] = [];
  for (const att of attachments) {
    const entityAttachmentId = createClientDeterministicId(ID_PREFIXES.entityAttachment);
    const blobRecord: ObjectBlobRecord = {
      id: entityAttachmentId,
      workspaceId,
      spaceId,
      objectType: target.entityType,
      objectId: asObjectId(target.entityId),
      blobId: att.attachmentId,
      role: OBJECT_BLOB_ROLES.byKey.Inline,
      source: OBJECT_BLOB_SOURCES.byKey.Explicit,
      sourceRefId: "",
      createdAt: nowIso,
      deletedAt: null,
    };
    const attMeta: AttachmentRecord = {
      id: att.attachmentId,
      workspaceId,
      mimeType: att.mimeType,
      byteSize: att.byteSize,
      sha256: "",
      storageKey: `${workspaceId}/${att.attachmentId}`,
      filename: att.filename,
      extractedText: null,
      extractionStatus: ATTACHMENT_EXTRACTION_STATUSES.byKey.None,
      uploadedByActorKey: null,
      createdAt: nowIso,
      draftLeaseExpiresAt: null,
      deletedAt: null,
    };
    try {
      const hasMeta = replicaStore
        ? Boolean(await replicaStore.getEntity("attachment_meta", att.attachmentId))
        : true;
      await syncEngine.enqueueMutationWithProjection({
        op: {
          op: "relation.mutate",
          relation: "object_blob",
          action: "bind",
          entityId: entityAttachmentId,
          blobId: att.attachmentId,
          targetType: target.entityType,
          targetId: target.entityId,
          role: OBJECT_BLOB_ROLES.byKey.Inline,
          source: OBJECT_BLOB_SOURCES.byKey.Explicit,
          sourceRefId: "",
        },
        ...(replicaStore
          ? {
              projection: {
                puts: [
                  {
                    key: `object_blob:${blobRecord.id}`,
                    entityType: "object_blob" as const,
                    entityId: blobRecord.id,
                    spaceId: blobRecord.spaceId,
                    scopeRootType,
                    scopeRootId: scopeRootType ? blobRecord.objectId : null,
                    syncSeq: 0,
                    version: null,
                    updatedAt: nowIso,
                    data: blobRecord,
                  },
                  ...(!hasMeta
                    ? [
                        {
                          key: `attachment_meta:${attMeta.id}`,
                          entityType: "attachment_meta" as const,
                          entityId: attMeta.id,
                          spaceId,
                          scopeRootType: null,
                          scopeRootId: null,
                          syncSeq: 0,
                          version: 1,
                          updatedAt: nowIso,
                          data: attMeta,
                        },
                      ]
                    : []),
                ],
              },
            }
          : {}),
      });
      optimisticObjectBlobs.push(blobRecord);
      boundLocalIds.push(att.localId);
      optimisticAttachments.push(attMeta);
    } catch (err) {
      failures.push(classifyAttachmentBindFailure(att.localId, att.attachmentId, err));
      console.warn("[quick-capture] local-first attachment bind enqueue failed", err);
    }
  }
  if (queryClient && optimisticObjectBlobs.length > 0) {
    writeOptimisticAttachmentCaches(
      queryClient,
      target,
      optimisticObjectBlobs.map((blob) => toEntityAttachmentProjection(blob, spaceId)),
      optimisticAttachments,
    );
  }
  void syncEngine
    .syncNow()
    .then(() => {
      if (queryClient) void Promise.all(inkadeInvalidations.attachmentBound(queryClient, target));
    })
    .catch((err: unknown) => {
      // syncNow records cycle failures into engine lastError and diagnostics.
      ignoreExpectedError(err, "optimistic_secondary");
    });
  return { boundLocalIds, failures };
}

export async function bindQuickCaptureAttachments(
  client: Pick<InkadeClient, "entityAttachments">,
  target: EntityRef,
  attachments: readonly ReadyComposerAttachment[],
  options?: {
    readonly syncEngine?: SyncEngine | null | undefined;
    readonly replicaStore?: LocalReplicaStore | null | undefined;
    readonly queryClient?: QueryClient | undefined;
    readonly spaceId?: SpaceId | undefined;
  },
): Promise<AttachmentBindOutcome> {
  if (attachments.length === 0) return NO_ATTACHMENT_BIND_FAILURES;
  const syncEngine = options?.syncEngine ?? null;
  const queryClient = options?.queryClient;
  if (syncEngine) {
    return bindQuickCaptureWithSyncEngine(
      target,
      attachments,
      syncEngine,
      options?.replicaStore ?? null,
      queryClient,
      options?.spaceId,
    );
  }
  const results = await Promise.allSettled(
    attachments.map((att) =>
      client.entityAttachments.bind(att.attachmentId, {
        entityType: target.entityType,
        entityId: target.entityId,
        role: OBJECT_BLOB_ROLES.byKey.Inline,
      }),
    ),
  );
  const boundLocalIds: string[] = [];
  const failures: AttachmentBindFailure[] = [];
  results.forEach((res, index) => {
    const attachment = attachments[index];
    if (!attachment) return;
    if (res.status === "fulfilled") {
      boundLocalIds.push(attachment.localId);
      return;
    }
    console.warn("[quick-capture] attachment bind failed", res.reason);
    failures.push(
      classifyAttachmentBindFailure(attachment.localId, attachment.attachmentId, res.reason),
    );
  });
  if (queryClient) await Promise.all(inkadeInvalidations.attachmentBound(queryClient, target));
  return { boundLocalIds, failures };
}
