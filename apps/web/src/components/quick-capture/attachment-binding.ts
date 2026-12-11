import {
  asSpaceId,
  asWorkspaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  type AttachmentId,
  type AttachmentRecord,
  type EntityAttachmentRecord,
  type EntityRef,
  type Space,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import { inkadeInvalidations, inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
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

async function bindQuickCaptureWithSyncEngine(
  target: EntityRef,
  attachments: readonly ReadyComposerAttachment[],
  syncEngine: SyncEngine,
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient | undefined,
  explicitSpaceId: SpaceId | undefined,
): Promise<number> {
  let failures = 0;
  const nowIso = new Date().toISOString();
  const workspaceId = resolveQuickCaptureWorkspaceId(queryClient);
  const spaceId = explicitSpaceId ?? asSpaceId("spc_inbox");
  const optimisticBindings: EntityAttachmentRecord[] = [];
  const optimisticAttachments: AttachmentRecord[] = [];
  for (const att of attachments) {
    const entityAttachmentId = createClientDeterministicId(ID_PREFIXES.entityAttachment);
    try {
      await syncEngine.enqueueMutation({
        kind: "attachment.bind_entity",
        entityId: entityAttachmentId,
        attachmentId: att.attachmentId,
        targetType: target.entityType,
        targetId: target.entityId,
        role: "inline",
      });
      optimisticBindings.push({
        id: entityAttachmentId,
        workspaceId,
        spaceId,
        entityType: target.entityType,
        entityId: target.entityId,
        attachmentId: att.attachmentId,
        role: "inline",
        createdAt: nowIso,
        deletedAt: null,
      });
      optimisticAttachments.push({
        id: att.attachmentId,
        workspaceId,
        mimeType: att.mimeType,
        byteSize: att.byteSize,
        sha256: "",
        storageKey: `${workspaceId}/${att.attachmentId}`,
        filename: att.filename,
        createdAt: nowIso,
      });
    } catch (err) {
      failures += 1;
      console.warn("[quick-capture] local-first attachment bind enqueue failed", err);
    }
  }
  if (replicaStore && optimisticBindings.length > 0) {
    const scopeRootType =
      target.entityType === "document" || target.entityType === "task" || target.entityType === "project"
        ? target.entityType
        : null;
    const entries = optimisticBindings.map((b) => ({
      key: `entity_attachment:${b.id}`,
      entityType: "entity_attachment" as const,
      entityId: b.id,
      spaceId: b.spaceId,
      scopeRootType,
      scopeRootId: scopeRootType ? b.entityId : null,
      syncSeq: 0,
      version: null,
      updatedAt: nowIso,
      data: b,
    }));
    const metaEntries = await Promise.all(
      optimisticAttachments.map(async (att) => {
        if (await replicaStore.getEntity("attachment_meta", att.id)) return null;
        return {
          key: `attachment_meta:${att.id}`,
          entityType: "attachment_meta" as const,
          entityId: att.id,
          spaceId,
          scopeRootType: null,
          scopeRootId: null,
          syncSeq: 0,
          version: 1,
          updatedAt: nowIso,
          data: att,
        };
      }),
    );
    await replicaStore.applyEntriesMonotonic([
      ...entries,
      ...metaEntries.filter((item): item is NonNullable<typeof item> => item !== null),
    ]);
  }
  if (queryClient && optimisticBindings.length > 0) {
    writeOptimisticAttachmentCaches(queryClient, target, optimisticBindings, optimisticAttachments);
  }
  void syncEngine
    .syncNow()
    .then(() => {
      if (queryClient) void Promise.all(inkadeInvalidations.attachmentBound(queryClient, target));
    })
    .catch(() => undefined);
  return failures;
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
): Promise<number> {
  if (attachments.length === 0) return 0;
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
        role: "inline",
      }),
    ),
  );
  const failures = results.filter((res) => {
    if (res.status === "rejected") {
      console.warn("[quick-capture] attachment bind failed", res.reason);
      return true;
    }
    return false;
  }).length;
  if (queryClient) await Promise.all(inkadeInvalidations.attachmentBound(queryClient, target));
  return failures;
}
