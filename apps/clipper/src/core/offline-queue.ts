import { formatMarkdownBlockquote } from "@inkade/clipper-core/extractor";
import {
  asDocumentId,
  asHighlightId,
  asSpaceId,
  ID_PREFIXES,
  isPrefixedId,
  sha256Hex,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MIN_PROTOCOL_VERSION,
  todayLocalDateString,
  type AttachmentId,
  type DocumentId,
  type HighlightId,
  type OutlineNodeId,
  type SpaceId,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushMutationResult,
} from "@inkade/core";
import { isInkadeApiError, type InkadeClient } from "@inkade/sdk";
import {
  derivePartitionKey,
  extractReferencedAttachmentIds,
  utf8ByteLength,
} from "@inkade/sync-engine";
import { loadOfflineQueueItems, saveOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { generateNonce } from "../shared/storage/pairing.ts";
import {
  computeClipperConnectionScopeKey,
  loadActiveClipperScopeKey,
} from "../shared/storage/scope.ts";
import type {
  ClipperOfflineQueueItem,
  ClipperOfflineQueueItemStatus,
} from "../shared/storage/types.ts";
import { formatErrorMessage } from "../shared/webext.ts";
import { lookupClipState, resolveTargetSpaceId } from "./connection.ts";
import {
  prepareClipImages,
  uploadPreparedClipImages,
  type PreparedClipImage,
} from "./image-mirror.ts";
import {
  attachSyncMetaToPayload,
  executeOfflineQueueItem,
  readSyncMetaFromPayload,
  stripSyncMetaFromPayload,
  type ClipperOfflineActionKind,
} from "./offline-action-registry.ts";
import { buildDailyAppendMarkdown } from "./offline-queue-format.ts";
import {
  assertSavedOfflineQueue,
  buildFailedQueueItemPatch,
  buildInitialQueueError,
  capClipperQueueItems,
  combineQueueErrors,
  countClipperQueueBuckets,
  finalizeQueueSave,
  getOfflineQueueBadgeCount,
  MAX_DEAD_LETTER_ITEMS,
  updateOfflineBadge,
  type OfflineFlushOptions,
  type OfflineFlushResult,
  type OfflineRetryItemResult,
} from "./offline-queue-policy.ts";
import {
  allocateClipperSyncIdentity,
  buildClipperSyncEnvelope,
  consumeAttemptedSyncMeta,
  createClipperAttachmentId,
  createClipperDocumentId,
  createClipperHighlightId,
  createClipperMutationId,
  createClipperOutlineNodeId,
  hasSyncPushSupport,
  prepareSyncOpWithBlobChunking,
  toClipperApiErrorFromPushResult,
  type ClipperQueuedSyncMeta,
} from "./sync-protocol.ts";

export type EnqueueOfflineActionInput = {
  readonly [K in ClipperOfflineActionKind]: {
    readonly kind: K;
    readonly payload: Extract<ClipperOfflineQueueItem, { readonly kind: K }>["payload"];
  };
}[ClipperOfflineActionKind] & {
  readonly label: string;
  readonly error?: unknown;
  readonly syncMeta?: Partial<ClipperQueuedSyncMeta> | undefined;
};

export type ClipperQueuedSyncItem = ClipperOfflineQueueItem & {
  readonly syncMeta: ClipperQueuedSyncMeta;
  readonly mutationId: string;
  readonly entityId: string;
  readonly partitionKey: string;
  readonly clientId: string;
};

let offlineQueueWriteChain: Promise<void> = Promise.resolve();
const textEncoder = new TextEncoder();

/** Single-flight mutex serializing every read-modify-write sequence on `CLIPPER_OFFLINE_QUEUE_KEY`. */
function withOfflineQueueLock<T>(operation: () => Promise<T>): Promise<T> {
  const run = offlineQueueWriteChain.then(operation, operation);
  offlineQueueWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function persistQueueAndBadge(next: ClipperOfflineQueueItem[]): Promise<void> {
  assertSavedOfflineQueue(await saveOfflineQueueItems(next));
  await updateOfflineBadge(getOfflineQueueBadgeCount(next));
}

function findPendingQueuedDocumentIdForUrl(
  existingItems: readonly ClipperOfflineQueueItem[],
  url: string,
): DocumentId | undefined {
  for (let i = existingItems.length - 1; i >= 0; i -= 1) {
    const candidate = existingItems[i]!;
    if (candidate.kind !== "clip-page") continue;
    if (candidate.payload.extracted.url !== url) continue;
    if (candidate.payload.existingDocumentId) {
      return candidate.payload.existingDocumentId;
    }
    const meta = readSyncMetaFromPayload(candidate.payload);
    if (meta?.documentId) {
      return meta.documentId;
    }
  }
  return undefined;
}

function resolvePartitionKeyForQueuedItem(
  kind: ClipperOfflineActionKind,
  payload: ClipperOfflineQueueItem["payload"],
  ids: {
    readonly entityId: string;
    readonly documentId?: DocumentId | undefined;
    readonly nodeId?: OutlineNodeId | undefined;
    readonly dailyDate?: string | undefined;
    readonly baseVersion?: number | undefined;
  },
): string {
  switch (kind) {
    case "clip-page": {
      const clipPayload = payload as Extract<
        ClipperOfflineQueueItem,
        { readonly kind: "clip-page" }
      >["payload"];
      if (clipPayload.existingDocumentId) {
        return derivePartitionKey({
          kind: "document.update_content",
          entityId: clipPayload.existingDocumentId,
          baseVersion: ids.baseVersion ?? 1,
          contentSha256: "0".repeat(64),
        });
      }
      return derivePartitionKey({
        kind: "document.create",
        entityId: asDocumentId(ids.entityId),
        input: {
          spaceId: clipPayload.spaceId ?? asSpaceId("spc_pending"),
          kind: "clip",
          title: clipPayload.title ?? clipPayload.extracted.title,
          contentMarkdown: "",
          tags: [],
          pinned: false,
        },
      });
    }
    case "append-daily": {
      const dailyPayload = payload as Extract<
        ClipperOfflineQueueItem,
        { readonly kind: "append-daily" }
      >["payload"];
      const dateStr = ids.dailyDate ?? dailyPayload.date ?? todayLocalDateString();
      const nodeId = ids.nodeId ?? createClipperOutlineNodeId();
      return derivePartitionKey({
        kind: "daily.append",
        entityId: `daily:${dateStr}`,
        date: dateStr,
        nodeId,
        input: { contentMarkdown: buildDailyAppendMarkdown(dailyPayload) },
      });
    }
    case "save-highlight": {
      const hlPayload = payload as Extract<
        ClipperOfflineQueueItem,
        { readonly kind: "save-highlight" }
      >["payload"];
      const targetDocId = ids.documentId ?? hlPayload.existingDocumentId ?? createClipperDocumentId();
      return derivePartitionKey({
        kind: "highlight.create",
        entityId: asHighlightId(ids.entityId),
        documentId: targetDocId,
        baseDocVersion: 1,
        input: {
          quote: hlPayload.anchor.quote,
          prefixContext: hlPayload.anchor.prefixContext ?? "",
          suffixContext: hlPayload.anchor.suffixContext ?? "",
          color: hlPayload.color ?? "amber",
          noteMarkdown: hlPayload.noteMarkdown ?? "",
        },
      });
    }
    case "dispatch-ade":
    case "ingest-url":
      return `doc:${ids.documentId ?? ids.entityId}`;
  }
}

async function buildQueuedSyncMeta(
  kind: ClipperOfflineActionKind,
  payload: ClipperOfflineQueueItem["payload"],
  existingItems: readonly ClipperOfflineQueueItem[],
  overrides?: Partial<ClipperQueuedSyncMeta>,
): Promise<ClipperQueuedSyncMeta> {
  const identity =
    overrides?.clientId !== undefined && overrides?.clientSeq !== undefined
      ? { clientId: overrides.clientId, clientSeq: overrides.clientSeq }
      : await allocateClipperSyncIdentity(overrides?.clientId);
  const mutationId = overrides?.mutationId ?? createClipperMutationId();

  switch (kind) {
    case "clip-page": {
      const clipPayload = payload as Extract<
        ClipperOfflineQueueItem,
        { readonly kind: "clip-page" }
      >["payload"];
      const documentId =
        clipPayload.existingDocumentId ??
        overrides?.documentId ??
        (overrides?.entityId && isPrefixedId(ID_PREFIXES.document, overrides.entityId)
          ? asDocumentId(overrides.entityId)
          : createClipperDocumentId());
      const entityId = overrides?.entityId ?? documentId;
      const baseVersion = clipPayload.existingDocumentId ? (overrides?.baseVersion ?? 1) : undefined;
      const hasHtmlSnapshot =
        !clipPayload.existingDocumentId &&
        clipPayload.saveHtmlSnapshot !== false &&
        clipPayload.extracted.htmlSnapshot.trim().length > 0;
      const snapshotAttachmentId = hasHtmlSnapshot
        ? (overrides?.snapshotAttachmentId ?? createClipperAttachmentId())
        : undefined;
      const dailyDate = clipPayload.appendToDaily
        ? (overrides?.dailyDate ?? todayLocalDateString())
        : undefined;
      const nodeId = clipPayload.appendToDaily
        ? (overrides?.nodeId ?? createClipperOutlineNodeId())
        : undefined;
      const dailyNodeMutationId = clipPayload.appendToDaily
        ? (overrides?.dailyNodeMutationId ?? createClipperMutationId())
        : undefined;
      return {
        clientId: identity.clientId,
        clientSeq: identity.clientSeq,
        mutationId,
        entityId,
        documentId,
        ...(baseVersion !== undefined ? { baseVersion } : {}),
        ...(snapshotAttachmentId ? { snapshotAttachmentId } : {}),
        ...(dailyDate ? { dailyDate } : {}),
        ...(nodeId ? { nodeId } : {}),
        ...(dailyNodeMutationId ? { dailyNodeMutationId } : {}),
        partitionKey: resolvePartitionKeyForQueuedItem(kind, payload, {
          entityId,
          documentId,
          baseVersion,
        }),
      };
    }
    case "append-daily": {
      const dailyPayload = payload as Extract<
        ClipperOfflineQueueItem,
        { readonly kind: "append-daily" }
      >["payload"];
      const dailyDate = dailyPayload.date ?? overrides?.dailyDate ?? todayLocalDateString();
      const nodeId =
        overrides?.nodeId ??
        (overrides?.entityId && isPrefixedId(ID_PREFIXES.outlineNode, overrides.entityId)
          ? overrides.entityId
          : createClipperOutlineNodeId());
      const entityId = overrides?.entityId ?? nodeId;
      return {
        clientId: identity.clientId,
        clientSeq: identity.clientSeq,
        mutationId,
        entityId,
        nodeId,
        dailyDate,
        partitionKey: resolvePartitionKeyForQueuedItem(kind, payload, {
          entityId,
          nodeId,
          dailyDate,
        }),
      };
    }
    case "save-highlight": {
      const hlPayload = payload as Extract<
        ClipperOfflineQueueItem,
        { readonly kind: "save-highlight" }
      >["payload"];
      const entityId = overrides?.entityId ?? createClipperHighlightId();
      const documentId =
        hlPayload.existingDocumentId ??
        overrides?.documentId ??
        findPendingQueuedDocumentIdForUrl(existingItems, hlPayload.url) ??
        createClipperDocumentId();
      const clipMutationId = overrides?.dailyNodeMutationId ?? createClipperMutationId();
      return {
        clientId: identity.clientId,
        clientSeq: identity.clientSeq,
        mutationId,
        entityId,
        documentId,
        dailyNodeMutationId: clipMutationId,
        partitionKey: resolvePartitionKeyForQueuedItem(kind, payload, {
          entityId,
          documentId,
        }),
      };
    }
    case "dispatch-ade": {
      const adePayload = payload as Extract<
        ClipperOfflineQueueItem,
        { readonly kind: "dispatch-ade" }
      >["payload"];
      const documentId =
        adePayload.existingDocumentId ?? overrides?.documentId ?? createClipperDocumentId();
      const entityId = overrides?.entityId ?? documentId;
      const nodeId = adePayload.appendToDaily
        ? (overrides?.nodeId ?? createClipperOutlineNodeId())
        : undefined;
      return {
        clientId: identity.clientId,
        clientSeq: identity.clientSeq,
        mutationId,
        entityId,
        documentId,
        ...(nodeId ? { nodeId } : {}),
        partitionKey: resolvePartitionKeyForQueuedItem(kind, payload, {
          entityId,
          documentId,
        }),
      };
    }
    case "ingest-url": {
      const documentId = overrides?.documentId ?? createClipperDocumentId();
      const entityId = overrides?.entityId ?? documentId;
      return {
        clientId: identity.clientId,
        clientSeq: identity.clientSeq,
        mutationId,
        entityId,
        documentId,
        partitionKey: resolvePartitionKeyForQueuedItem(kind, payload, {
          entityId,
          documentId,
        }),
      };
    }
  }
}

function decorateQueuedSyncItem(
  item: ClipperOfflineQueueItem,
  syncMeta: ClipperQueuedSyncMeta,
): ClipperQueuedSyncItem {
  return {
    ...item,
    payload: attachSyncMetaToPayload(item.payload, syncMeta),
    syncMeta,
    mutationId: syncMeta.mutationId,
    entityId: syncMeta.entityId,
    partitionKey: syncMeta.partitionKey,
    clientId: syncMeta.clientId,
  } as ClipperQueuedSyncItem;
}

/**
 * Extracts (or lazily synthesizes) deterministic sync metadata (`mutationId`, `entityId`,
 * `partitionKey`, `clientId`) for a queued item stored in `CLIPPER_OFFLINE_QUEUE_KEY`.
 */
export async function getOfflineQueueItemSyncMeta(
  item: ClipperOfflineQueueItem,
): Promise<ClipperQueuedSyncMeta> {
  const existing = readSyncMetaFromPayload(item.payload);
  if (existing) return existing;
  return buildQueuedSyncMeta(item.kind, item.payload, []);
}

async function resolveClientFlushScopeKey(client: InkadeClient): Promise<string | null> {
  if (typeof client.getConnectionConfig === "function") {
    const cfg = client.getConnectionConfig();
    if (cfg && typeof cfg.baseUrl === "string" && cfg.baseUrl.trim().length > 0) {
      return computeClipperConnectionScopeKey(cfg.baseUrl, cfg.token ?? "");
    }
  }
  return loadActiveClipperScopeKey();
}

function isForeignScopeQueueItem(
  item: ClipperOfflineQueueItem,
  activeScope: string | null,
): boolean {
  return (
    item.targetScope !== undefined &&
    activeScope !== null &&
    item.targetScope !== activeScope
  );
}

export async function enqueueOfflineAction(
  input: EnqueueOfflineActionInput,
): Promise<ClipperQueuedSyncItem> {
  return withOfflineQueueLock(async () => {
    const existing = await loadOfflineQueueItems();
    const targetScope = await loadActiveClipperScopeKey();
    const createdAt = new Date().toISOString();
    const attempted = consumeAttemptedSyncMeta(input.error);
    const existingOnPayload = readSyncMetaFromPayload(input.payload);
    const mergedOverrides: Partial<ClipperQueuedSyncMeta> | undefined =
      attempted || existingOnPayload || input.syncMeta
        ? {
            ...existingOnPayload,
            ...attempted,
            ...input.syncMeta,
          }
        : undefined;
    const syncMeta = await buildQueuedSyncMeta(
      input.kind,
      input.payload,
      existing,
      mergedOverrides,
    );
    const payloadWithMeta = attachSyncMetaToPayload(input.payload, syncMeta);

    const entry = {
      id: `oq_${generateNonce()}`,
      kind: input.kind,
      payload: payloadWithMeta,
      label: input.label.trim() || input.kind,
      createdAt,
      attempts: 0,
      status: "pending" as const,
      nextRetryAt: null,
      lastError: buildInitialQueueError(input.error, createdAt),
      ...(targetScope !== null ? { targetScope } : {}),
    } as ClipperOfflineQueueItem;
    const next = capClipperQueueItems([...existing, entry]);
    await persistQueueAndBadge(next);
    return decorateQueuedSyncItem(entry, syncMeta);
  });
}

export async function listClipperDeadLetterItems(options?: {
  readonly includeEvicted?: boolean | undefined;
}): Promise<ClipperOfflineQueueItem[]> {
  return (await loadOfflineQueueItems()).filter(
    (item) => item.status === "dead_letter" || (options?.includeEvicted === true && item.status === "evicted"),
  );
}

export async function listClipperEvictedItems(): Promise<ClipperOfflineQueueItem[]> {
  return (await loadOfflineQueueItems()).filter((item) => item.status === "evicted");
}

export async function retryClipperDeadLetterItem(
  id: string,
): Promise<ClipperOfflineQueueItem | null> {
  return withOfflineQueueLock(async () => {
    const items = await loadOfflineQueueItems();
    const target = items.find((item) => item.id === id);
    if (!target) return null;
    const reset: ClipperOfflineQueueItem = {
      ...target,
      status: "pending",
      attempts: 0,
      nextRetryAt: null,
      lastError: null,
    };
    const next = items.map((item) => (item.id === id ? reset : item));
    await persistQueueAndBadge(next);
    return reset;
  });
}

export async function removeOfflineQueueItem(id: string): Promise<ClipperOfflineQueueItem[]> {
  return withOfflineQueueLock(async () => {
    const next = (await loadOfflineQueueItems()).filter((item) => item.id !== id);
    await persistQueueAndBadge(next);
    return next;
  });
}

export function discardClipperDeadLetterItem(id: string): Promise<ClipperOfflineQueueItem[]> {
  return removeOfflineQueueItem(id);
}

export async function clearOfflineQueue(): Promise<void> {
  return withOfflineQueueLock(() =>
    persistQueueAndBadge([]),
  );
}

function isSyncPushBatchEligible(item: ClipperOfflineQueueItem): boolean {
  if (item.kind === "append-daily" || item.kind === "save-highlight") {
    return true;
  }
  if (item.kind === "clip-page") {
    if (item.payload.mode === "server-ingest") return false;
    if (item.payload.existingDocumentId && item.payload.updateMetadataOnly) return false;
    return true;
  }
  return false;
}

interface PreparedSyncReplayEntry {
  readonly item: ClipperOfflineQueueItem;
  readonly syncMeta: ClipperQueuedSyncMeta;
  readonly primaryMutationId: string;
  readonly companionMutationIds: readonly string[];
  readonly envelopes: readonly SyncMutationEnvelope[];
  readonly docId?: DocumentId | undefined;
  readonly snapshotBytes?: Uint8Array | undefined;
  readonly snapshotSha256?: string | undefined;
  readonly snapshotAttachmentId?: AttachmentId | undefined;
  readonly preparedImages: readonly PreparedClipImage[];
}

function createPlaceholderBaseDocMeta(
  extracted: Extract<ClipperOfflineQueueItem, { readonly kind: "clip-page" }>["payload"]["extracted"],
): Record<string, unknown> {
  return {
    ...extracted.meta,
    extractor: `extension-${extracted.extractor}`,
  };
}

function isPayloadTooLargeError(err: unknown): boolean {
  return isInkadeApiError(err) && (err.status === 413 || err.code === "PAYLOAD_TOO_LARGE");
}

async function prepareSyncReplayEntry(
  client: InkadeClient,
  item: ClipperOfflineQueueItem,
  existingItems: readonly ClipperOfflineQueueItem[],
  state: {
    defaultSpaceId?: SpaceId | undefined;
    readonly createdByUrl: Map<string, { readonly documentId: DocumentId; readonly mutationId: string }>;
    readonly uploadedBlobShas: Set<string>;
  },
): Promise<PreparedSyncReplayEntry> {
  const existingMeta = readSyncMetaFromPayload(item.payload);
  const syncMeta =
    existingMeta ?? (await buildQueuedSyncMeta(item.kind, item.payload, existingItems));
  const itemWithMeta: ClipperOfflineQueueItem = {
    ...item,
    payload: attachSyncMetaToPayload(item.payload, syncMeta),
  } as ClipperOfflineQueueItem;

  const resolveSpace = async (preferred?: SpaceId): Promise<SpaceId> => {
    if (preferred) return preferred;
    if (state.defaultSpaceId) return state.defaultSpaceId;
    state.defaultSpaceId = await resolveTargetSpaceId(client, undefined);
    return state.defaultSpaceId;
  };

  if (itemWithMeta.kind === "append-daily") {
    const cleanPayload = stripSyncMetaFromPayload(itemWithMeta.payload);
    const dateStr = cleanPayload.date ?? syncMeta.dailyDate ?? todayLocalDateString();
    const nodeId = syncMeta.nodeId ?? createClipperOutlineNodeId();
    const contentMarkdown = buildDailyAppendMarkdown(cleanPayload);
    const op: SyncMutationOp = {
      kind: "daily.append",
      entityId: `daily:${dateStr}`,
      date: dateStr,
      nodeId,
      input: { contentMarkdown },
    };
    const envelope = buildClipperSyncEnvelope({
      mutationId: syncMeta.mutationId,
      clientId: syncMeta.clientId,
      clientSeq: syncMeta.clientSeq,
      createdAt: itemWithMeta.createdAt,
      op,
    });
    return {
      item: itemWithMeta,
      syncMeta,
      primaryMutationId: syncMeta.mutationId,
      companionMutationIds: [],
      envelopes: [envelope],
      preparedImages: [],
    };
  }

  if (itemWithMeta.kind === "clip-page") {
    const cleanPayload = stripSyncMetaFromPayload(itemWithMeta.payload);
    const baseMarkdown = cleanPayload.markdownOverride ?? cleanPayload.extracted.markdown;
    const preparedImagesResult =
      cleanPayload.mirrorImages !== false && cleanPayload.extracted.imageUrls.length > 0
        ? await prepareClipImages({
            originalMarkdown: baseMarkdown,
            imageUrls: cleanPayload.extracted.imageUrls,
            sourcePageUrl: cleanPayload.extracted.url,
            compressWebp: cleanPayload.compressWebp,
          })
        : { preparedImages: [] as readonly PreparedClipImage[], updatedMarkdown: baseMarkdown };

    const effectiveMarkdown = preparedImagesResult.updatedMarkdown;
    const baseSourceMeta = createPlaceholderBaseDocMeta(cleanPayload.extracted);

    if (cleanPayload.existingDocumentId) {
      const referencedAttachmentIds = [
        ...new Set([
          ...extractReferencedAttachmentIds(effectiveMarkdown),
          ...preparedImagesResult.preparedImages.map((img) => img.attachmentId),
        ]),
      ];
      const rawOp: SyncMutationOp = {
        kind: "document.update_content",
        entityId: cleanPayload.existingDocumentId,
        baseVersion: syncMeta.baseVersion ?? 1,
        contentMarkdown: effectiveMarkdown,
        contentSha256: sha256Hex(effectiveMarkdown),
        ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
      };
      const wireOp = await prepareSyncOpWithBlobChunking(client, rawOp, state.uploadedBlobShas);
      const envelope = buildClipperSyncEnvelope({
        mutationId: syncMeta.mutationId,
        clientId: syncMeta.clientId,
        clientSeq: syncMeta.clientSeq,
        createdAt: itemWithMeta.createdAt,
        op: wireOp,
      });
      return {
        item: itemWithMeta,
        syncMeta,
        primaryMutationId: syncMeta.mutationId,
        companionMutationIds: [],
        envelopes: [envelope],
        docId: cleanPayload.existingDocumentId,
        preparedImages: preparedImagesResult.preparedImages,
      };
    }

    const spaceId = await resolveSpace(cleanPayload.spaceId);
    const docId = syncMeta.documentId ?? asDocumentId(syncMeta.entityId);
    const finalTitle = cleanPayload.title?.trim() || cleanPayload.extracted.title;
    const hasSnapshot =
      cleanPayload.saveHtmlSnapshot !== false &&
      cleanPayload.extracted.htmlSnapshot.trim().length > 0;
    const snapshotAttachmentId = hasSnapshot
      ? (syncMeta.snapshotAttachmentId ?? createClipperAttachmentId())
      : undefined;
    const snapshotBytes = hasSnapshot
      ? textEncoder.encode(cleanPayload.extracted.htmlSnapshot)
      : undefined;
    const snapshotSha256 = snapshotBytes ? sha256Hex(snapshotBytes) : undefined;
    const referencedAttachmentIds = [
      ...new Set([
        ...extractReferencedAttachmentIds(effectiveMarkdown),
        ...preparedImagesResult.preparedImages.map((img) => img.attachmentId),
        ...(snapshotAttachmentId ? [snapshotAttachmentId] : []),
      ]),
    ];

    const createOp: SyncMutationOp = {
      kind: "document.create",
      entityId: docId,
      ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
      input: {
        spaceId,
        kind: "clip",
        title: finalTitle,
        contentMarkdown: effectiveMarkdown,
        tags: [...(cleanPayload.tags ?? [])],
        sourceUrl: cleanPayload.extracted.url,
        sourceMeta: {
          ...baseSourceMeta,
          ...(snapshotAttachmentId ? { snapshotAttachmentId } : {}),
          mirroredImages: preparedImagesResult.preparedImages.length,
        },
        ...(cleanPayload.properties !== undefined ? { properties: cleanPayload.properties } : {}),
        pinned: false,
      },
    };
    const wireCreateOp = await prepareSyncOpWithBlobChunking(client, createOp, state.uploadedBlobShas);
    const envelopes: SyncMutationEnvelope[] = [
      buildClipperSyncEnvelope({
        mutationId: syncMeta.mutationId,
        clientId: syncMeta.clientId,
        clientSeq: syncMeta.clientSeq,
        createdAt: itemWithMeta.createdAt,
        op: wireCreateOp,
      }),
    ];
    state.createdByUrl.set(cleanPayload.extracted.url, {
      documentId: docId,
      mutationId: syncMeta.mutationId,
    });

    const companionMutationIds: string[] = [];
    if (cleanPayload.appendToDaily) {
      const dailyDate = syncMeta.dailyDate ?? todayLocalDateString();
      const nodeId = syncMeta.nodeId ?? createClipperOutlineNodeId();
      const dailyMutationId = syncMeta.dailyNodeMutationId ?? createClipperMutationId();
      const dailyMarkdown =
        cleanPayload.dailyLineOverride?.trim() ||
        `- [[${finalTitle}]] ([source](${cleanPayload.extracted.url})) #clip`;
      const dailyOp: SyncMutationOp = {
        kind: "daily.append",
        entityId: `daily:${dailyDate}`,
        date: dailyDate,
        nodeId,
        input: { contentMarkdown: dailyMarkdown },
      };
      companionMutationIds.push(dailyMutationId);
      envelopes.push(
        buildClipperSyncEnvelope({
          mutationId: dailyMutationId,
          clientId: syncMeta.clientId,
          clientSeq: syncMeta.clientSeq + 1,
          createdAt: itemWithMeta.createdAt,
          dependsOn: [syncMeta.mutationId],
          op: dailyOp,
        }),
      );
    }

    return {
      item: itemWithMeta,
      syncMeta,
      primaryMutationId: syncMeta.mutationId,
      companionMutationIds,
      envelopes,
      docId,
      snapshotBytes,
      snapshotSha256,
      snapshotAttachmentId,
      preparedImages: preparedImagesResult.preparedImages,
    };
  }

  // "save-highlight"
  const hlPayload = stripSyncMetaFromPayload(
    (itemWithMeta as Extract<ClipperOfflineQueueItem, { readonly kind: "save-highlight" }>).payload,
  );
  const highlightId: HighlightId = isPrefixedId(ID_PREFIXES.highlight, syncMeta.entityId)
    ? syncMeta.entityId
    : createClipperHighlightId();
  const envelopes: SyncMutationEnvelope[] = [];
  const companionMutationIds: string[] = [];
  let targetDocId: DocumentId;
  let baseDocVersion = 1;
  let dependsOn: readonly string[] | undefined;

  if (hlPayload.existingDocumentId) {
    targetDocId = hlPayload.existingDocumentId;
    baseDocVersion = syncMeta.baseVersion ?? 1;
  } else {
    const batchDoc = state.createdByUrl.get(hlPayload.url);
    if (batchDoc) {
      targetDocId = batchDoc.documentId;
      baseDocVersion = 1;
      dependsOn = [batchDoc.mutationId];
    } else {
      const existingServer =
        typeof client.clips?.lookup === "function"
          ? await lookupClipState(client, hlPayload.url)
          : { found: false, document: null };
      if (existingServer.document) {
        targetDocId = existingServer.document.id;
        baseDocVersion = existingServer.document.version;
      } else {
        const spaceId = await resolveSpace(hlPayload.spaceId);
        const clipDocId = syncMeta.documentId ?? createClipperDocumentId();
        const clipMutId = syncMeta.dailyNodeMutationId ?? createClipperMutationId();
        const rawClipMarkdown = hlPayload.extracted
          ? hlPayload.extracted.markdown
          : formatMarkdownBlockquote(hlPayload.anchor.quote);
        const clipTitle =
          hlPayload.title?.trim() || hlPayload.extracted?.title || hlPayload.url;
        const clipOp: SyncMutationOp = {
          kind: "document.create",
          entityId: clipDocId,
          input: {
            spaceId,
            kind: "clip",
            title: clipTitle,
            contentMarkdown: rawClipMarkdown,
            tags: [...(hlPayload.tags ?? [])],
            sourceUrl: hlPayload.url,
            sourceMeta: hlPayload.extracted
              ? {
                  ...hlPayload.extracted.meta,
                  extractor: `extension-${hlPayload.extracted.extractor}`,
                }
              : { extractor: "extension-highlight" },
            pinned: false,
          },
        };
        const wireClipOp = await prepareSyncOpWithBlobChunking(
          client,
          clipOp,
          state.uploadedBlobShas,
        );
        companionMutationIds.push(clipMutId);
        envelopes.push(
          buildClipperSyncEnvelope({
            mutationId: clipMutId,
            clientId: syncMeta.clientId,
            clientSeq: syncMeta.clientSeq,
            createdAt: itemWithMeta.createdAt,
            op: wireClipOp,
          }),
        );
        state.createdByUrl.set(hlPayload.url, {
          documentId: clipDocId,
          mutationId: clipMutId,
        });
        targetDocId = clipDocId;
        baseDocVersion = 1;
        dependsOn = [clipMutId];
      }
    }
  }

  const hlOp: SyncMutationOp = {
    kind: "highlight.create",
    entityId: highlightId,
    documentId: targetDocId,
    baseDocVersion,
    input: {
      quote: hlPayload.anchor.quote,
      prefixContext: hlPayload.anchor.prefixContext ?? "",
      suffixContext: hlPayload.anchor.suffixContext ?? "",
      color: hlPayload.color ?? "amber",
      noteMarkdown: hlPayload.noteMarkdown ?? "",
    },
  };
  envelopes.push(
    buildClipperSyncEnvelope({
      mutationId: syncMeta.mutationId,
      clientId: syncMeta.clientId,
      clientSeq: syncMeta.clientSeq + (companionMutationIds.length > 0 ? 1 : 0),
      createdAt: itemWithMeta.createdAt,
      dependsOn,
      op: hlOp,
    }),
  );

  return {
    item: itemWithMeta,
    syncMeta,
    primaryMutationId: syncMeta.mutationId,
    companionMutationIds,
    envelopes,
    docId: targetDocId,
    preparedImages: [],
  };
}

function findEntryFailureResult(
  entry: PreparedSyncReplayEntry,
  resultByMutationId: ReadonlyMap<string, SyncPushMutationResult>,
): SyncPushMutationResult | null {
  for (const mutId of [...entry.companionMutationIds, entry.primaryMutationId]) {
    const res = resultByMutationId.get(mutId);
    if (!res) {
      return {
        mutationId: mutId,
        status: "rejected",
        errorCode: "INTERNAL_ERROR",
        errorMessage: `Missing push result for mutation ${mutId}`,
      };
    }
    if (res.status === "conflict" || res.status === "rejected") {
      return res;
    }
  }
  return null;
}

async function uploadEntryAttachments(
  client: InkadeClient,
  entry: PreparedSyncReplayEntry,
  primaryResult: SyncPushMutationResult | undefined,
  aliasMap: Map<string, string>,
): Promise<void> {
  if (!entry.docId) return;
  const resolvedDocId =
    primaryResult?.canonicalDocumentId ??
    (primaryResult?.canonicalEntityId &&
    isPrefixedId(ID_PREFIXES.document, primaryResult.canonicalEntityId)
      ? asDocumentId(primaryResult.canonicalEntityId)
      : undefined) ??
    (aliasMap.has(entry.docId) ? asDocumentId(aliasMap.get(entry.docId)!) : entry.docId);

  if (
    primaryResult?.status === "redirected" &&
    primaryResult.canonicalEntityId &&
    entry.docId !== resolvedDocId
  ) {
    aliasMap.set(entry.docId, resolvedDocId);
  }

  if (
    entry.snapshotAttachmentId &&
    entry.snapshotBytes &&
    entry.snapshotSha256 &&
    typeof client.attachments?.upload === "function"
  ) {
    try {
      await client.attachments.upload({
        id: entry.snapshotAttachmentId,
        sha256: entry.snapshotSha256,
        documentId: resolvedDocId,
        filename: "snapshot.html",
        mimeType: "text/html; charset=utf-8",
        data: entry.snapshotBytes,
      });
    } catch {
      /* Non-fatal: half-state uploading semantics or subsequent retry handles snapshot */
    }
  }

  if (entry.preparedImages.length > 0 && typeof client.attachments?.upload === "function") {
    await uploadPreparedClipImages(client, resolvedDocId, entry.preparedImages);
  }
}

async function executePreparedPushBatch(
  client: InkadeClient,
  batch: readonly PreparedSyncReplayEntry[],
  clientId: string,
  nowMs: number,
  aliasMap: Map<string, string>,
): Promise<{
  readonly synced: number;
  readonly remaining: ClipperOfflineQueueItem[];
  readonly lastError?: string | undefined;
  readonly stoppedOnRetryWait: boolean;
}> {
  if (batch.length === 0) {
    return { synced: 0, remaining: [], stoppedOnRetryWait: false };
  }

  const allEnvelopes = batch.flatMap((entry) => entry.envelopes);
  let response;
  try {
    response = await client.sync.push({
      clientId,
      protocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      mutations: allEnvelopes,
    });
  } catch (err) {
    if (isPayloadTooLargeError(err) && batch.length > 1) {
      let totalSynced = 0;
      const combinedRemaining: ClipperOfflineQueueItem[] = [];
      let lastError: string | undefined;
      for (let i = 0; i < batch.length; i += 1) {
        const single = await executePreparedPushBatch(
          client,
          [batch[i]!],
          clientId,
          nowMs,
          aliasMap,
        );
        totalSynced += single.synced;
        combinedRemaining.push(...single.remaining);
        if (single.lastError) lastError = single.lastError;
        if (single.stoppedOnRetryWait) {
          combinedRemaining.push(...batch.slice(i + 1).map((e) => e.item));
          return {
            synced: totalSynced,
            remaining: combinedRemaining,
            lastError,
            stoppedOnRetryWait: true,
          };
        }
      }
      return {
        synced: totalSynced,
        remaining: combinedRemaining,
        lastError,
        stoppedOnRetryWait: false,
      };
    }

    const head = batch[0]!;
    const updatedHead = buildFailedQueueItemPatch(head.item, err, nowMs);
    const lastError = updatedHead.lastError?.message;
    if (updatedHead.status !== "dead_letter") {
      return {
        synced: 0,
        remaining: [updatedHead, ...batch.slice(1).map((e) => e.item)],
        lastError,
        stoppedOnRetryWait: true,
      };
    }
    if (batch.length === 1) {
      return {
        synced: 0,
        remaining: [updatedHead],
        lastError,
        stoppedOnRetryWait: false,
      };
    }
    const tail = await executePreparedPushBatch(client, batch.slice(1), clientId, nowMs, aliasMap);
    return {
      synced: tail.synced,
      remaining: [updatedHead, ...tail.remaining],
      lastError: tail.lastError ?? lastError,
      stoppedOnRetryWait: tail.stoppedOnRetryWait,
    };
  }

  const resultByMutationId = new Map<string, SyncPushMutationResult>();
  for (const res of response.results) {
    resultByMutationId.set(res.mutationId, res);
  }

  let synced = 0;
  let lastError: string | undefined;
  const remaining: ClipperOfflineQueueItem[] = [];
  let stoppedOnRetryWait = false;

  for (let i = 0; i < batch.length; i += 1) {
    const entry = batch[i]!;
    const failure = findEntryFailureResult(entry, resultByMutationId);
    if (!failure) {
      const primaryResult = resultByMutationId.get(entry.primaryMutationId);
      await uploadEntryAttachments(client, entry, primaryResult, aliasMap);
      synced += 1;
      continue;
    }

    const apiErr = toClipperApiErrorFromPushResult(failure);
    const updated = buildFailedQueueItemPatch(entry.item, apiErr, nowMs);
    lastError = updated.lastError?.message;
    remaining.push(updated);
    if (updated.status !== "dead_letter") {
      stoppedOnRetryWait = true;
      // Check if later mutations in this already-executed server batch actually applied
      for (let j = i + 1; j < batch.length; j += 1) {
        const later = batch[j]!;
        const laterFailure = findEntryFailureResult(later, resultByMutationId);
        if (!laterFailure) {
          await uploadEntryAttachments(
            client,
            later,
            resultByMutationId.get(later.primaryMutationId),
            aliasMap,
          );
          synced += 1;
        } else {
          remaining.push(later.item);
        }
      }
      break;
    }
  }

  return { synced, remaining, lastError, stoppedOnRetryWait };
}

async function flushSyncEligibleRun(
  client: InkadeClient,
  runItems: readonly ClipperOfflineQueueItem[],
  allItems: readonly ClipperOfflineQueueItem[],
  nowMs: number,
  aliasMap: Map<string, string>,
): Promise<{
  readonly synced: number;
  readonly remaining: ClipperOfflineQueueItem[];
  readonly lastError?: string | undefined;
  readonly stoppedOnRetryWait: boolean;
}> {
  const prepState = {
    defaultSpaceId: undefined as SpaceId | undefined,
    createdByUrl: new Map<string, { readonly documentId: DocumentId; readonly mutationId: string }>(),
    uploadedBlobShas: new Set<string>(),
  };

  let totalSynced = 0;
  const remaining: ClipperOfflineQueueItem[] = [];
  let lastError: string | undefined;

  let currentBatch: PreparedSyncReplayEntry[] = [];
  let currentClientId: string | null = null;
  let currentMutationCount = 0;
  let currentBytes = 128;

  const flushCurrentBatch = async (): Promise<boolean> => {
    if (currentBatch.length === 0 || !currentClientId) return false;
    const outcome = await executePreparedPushBatch(
      client,
      currentBatch,
      currentClientId,
      nowMs,
      aliasMap,
    );
    totalSynced += outcome.synced;
    remaining.push(...outcome.remaining);
    if (outcome.lastError) lastError = outcome.lastError;
    currentBatch = [];
    currentClientId = null;
    currentMutationCount = 0;
    currentBytes = 128;
    return outcome.stoppedOnRetryWait;
  };

  for (let i = 0; i < runItems.length; i += 1) {
    const item = runItems[i]!;
    let entry: PreparedSyncReplayEntry;
    try {
      entry = await prepareSyncReplayEntry(client, item, allItems, prepState);
    } catch (err) {
      const stopped = await flushCurrentBatch();
      const updated = buildFailedQueueItemPatch(item, err, nowMs);
      lastError = updated.lastError?.message;
      remaining.push(updated);
      if (stopped || updated.status !== "dead_letter") {
        remaining.push(...runItems.slice(i + 1));
        return { synced: totalSynced, remaining, lastError, stoppedOnRetryWait: true };
      }
      continue;
    }

    const entryBytes = entry.envelopes.reduce(
      (sum, env) => sum + utf8ByteLength(JSON.stringify(env)) + 1,
      0,
    );
    const clientMismatch =
      currentClientId !== null && entry.syncMeta.clientId !== currentClientId;
    const exceedsCount =
      currentBatch.length > 0 &&
      currentMutationCount + entry.envelopes.length > SYNC_MAX_PUSH_BATCH_SIZE;
    const exceedsBytes =
      currentBatch.length > 0 && currentBytes + entryBytes > SYNC_MAX_BATCH_BYTES;

    if (clientMismatch || exceedsCount || exceedsBytes) {
      const stopped = await flushCurrentBatch();
      if (stopped) {
        remaining.push(entry.item, ...runItems.slice(i + 1));
        return { synced: totalSynced, remaining, lastError, stoppedOnRetryWait: true };
      }
    }

    currentClientId = entry.syncMeta.clientId;
    currentBatch.push(entry);
    currentMutationCount += entry.envelopes.length;
    currentBytes += entryBytes;
  }

  const stopped = await flushCurrentBatch();
  return { synced: totalSynced, remaining, lastError, stoppedOnRetryWait: stopped };
}

export async function retryOfflineQueueItem(
  client: InkadeClient,
  id: string,
): Promise<OfflineRetryItemResult> {
  return withOfflineQueueLock(async () => {
    const items = await loadOfflineQueueItems();
    const target = items.find((item) => item.id === id);
    if (!target) {
      const counts = countClipperQueueBuckets(items);
      return { synced: false, remaining: counts.activeCount, deadLetterCount: counts.deadLetterCount };
    }

    const activeScope = await resolveClientFlushScopeKey(client);
    if (isForeignScopeQueueItem(target, activeScope)) {
      const counts = countClipperQueueBuckets(items);
      return {
        synced: false,
        remaining: counts.activeCount,
        deadLetterCount: counts.deadLetterCount,
        status: target.status,
        error: "Queued item belongs to a different Inkade server or account",
      };
    }

    let next: ClipperOfflineQueueItem[];
    let synced = false;
    let status: ClipperOfflineQueueItemStatus | undefined;
    let errMsg: string | undefined;

    if (hasSyncPushSupport(client) && isSyncPushBatchEligible(target)) {
      const aliasMap = new Map<string, string>();
      const res = await flushSyncEligibleRun(client, [target], items, Date.now(), aliasMap);
      if (res.synced === 1 && res.remaining.length === 0) {
        next = items.filter((item) => item.id !== id);
        synced = true;
      } else {
        const patched = res.remaining[0] ?? target;
        next = capClipperQueueItems(items.map((item) => (item.id === id ? patched : item)));
        status = patched.status;
        errMsg = patched.lastError?.message ?? res.lastError;
      }
    } else {
      try {
        await executeOfflineQueueItem(client, target);
        next = items.filter((item) => item.id !== id);
        synced = true;
      } catch (err) {
        const updated = buildFailedQueueItemPatch(target, err, Date.now());
        next = capClipperQueueItems(items.map((item) => (item.id === id ? updated : item)));
        status = updated.status;
        errMsg = updated.lastError?.message ?? formatErrorMessage(err);
      }
    }

    const summary = await finalizeQueueSave(items, next, await saveOfflineQueueItems(next));
    const combinedErr = combineQueueErrors(errMsg, summary.storageError);
    return {
      synced: summary.saved && synced,
      remaining: summary.remaining,
      deadLetterCount: summary.deadLetterCount,
      ...(status ? { status } : {}),
      ...(combinedErr ? { error: combinedErr } : {}),
    };
  });
}

export async function flushOfflineQueue(
  client: InkadeClient,
  options?: OfflineFlushOptions,
): Promise<OfflineFlushResult> {
  return withOfflineQueueLock(async () => {
    const items = await loadOfflineQueueItems();
    if (items.length === 0) {
      await updateOfflineBadge(0);
      return { synced: 0, remaining: 0 };
    }
    const nowMs = options?.now ?? Date.now();
    // Background/interval flushes respect retry_wait backoff; retryOfflineQueueItem bypasses it.
    const respectBackoff = options?.respectBackoff ?? true;
    const requestedDeadCap = options?.maxDeadLetterItems ?? MAX_DEAD_LETTER_ITEMS;
    const maxDeadLetterItems = requestedDeadCap > 0 ? requestedDeadCap : MAX_DEAD_LETTER_ITEMS;
    const activeScope = await resolveClientFlushScopeKey(client);
    let synced = 0;
    let lastError: string | undefined;
    const remaining: ClipperOfflineQueueItem[] = [];
    const useSyncPushBatch = hasSyncPushSupport(client);
    const aliasMap = new Map<string, string>();

    let i = 0;
    while (i < items.length) {
      const item = items[i]!;
      if (isForeignScopeQueueItem(item, activeScope)) {
        remaining.push(item);
        i += 1;
        continue;
      }
      if (item.status === "dead_letter" || item.status === "evicted") {
        remaining.push(item);
        i += 1;
        continue;
      }
      if (respectBackoff && item.status === "retry_wait" && item.nextRetryAt) {
        const retryAtMs = Date.parse(item.nextRetryAt);
        if (Number.isFinite(retryAtMs) && retryAtMs > nowMs) {
          remaining.push(...items.slice(i));
          break;
        }
      }

      if (useSyncPushBatch && isSyncPushBatchEligible(item)) {
        const run: ClipperOfflineQueueItem[] = [item];
        let j = i + 1;
        while (j < items.length) {
          const nextItem = items[j]!;
          if (isForeignScopeQueueItem(nextItem, activeScope)) {
            break;
          }
          if (nextItem.status === "dead_letter" || nextItem.status === "evicted") {
            break;
          }
          if (respectBackoff && nextItem.status === "retry_wait" && nextItem.nextRetryAt) {
            const retryAtMs = Date.parse(nextItem.nextRetryAt);
            if (Number.isFinite(retryAtMs) && retryAtMs > nowMs) {
              break;
            }
          }
          if (!isSyncPushBatchEligible(nextItem)) {
            break;
          }
          run.push(nextItem);
          j += 1;
        }

        const batchOutcome = await flushSyncEligibleRun(client, run, items, nowMs, aliasMap);
        synced += batchOutcome.synced;
        remaining.push(...batchOutcome.remaining);
        if (batchOutcome.lastError) lastError = batchOutcome.lastError;
        if (batchOutcome.stoppedOnRetryWait) {
          remaining.push(...items.slice(j));
          break;
        }
        i = j;
        continue;
      }

      try {
        await executeOfflineQueueItem(client, item);
        synced += 1;
      } catch (err) {
        const updated = buildFailedQueueItemPatch(item, err, nowMs);
        lastError = updated.lastError?.message;
        remaining.push(updated);
        if (updated.status !== "dead_letter") {
          remaining.push(...items.slice(i + 1));
          break;
        }
      }
      i += 1;
    }

    const capped = capClipperQueueItems(remaining, maxDeadLetterItems);
    const summary = await finalizeQueueSave(items, capped, await saveOfflineQueueItems(capped));
    const combinedErr = combineQueueErrors(lastError, summary.storageError);
    return {
      synced,
      remaining: summary.remaining,
      ...(summary.deadLetterCount > 0 ? { deadLetterCount: summary.deadLetterCount } : {}),
      ...(combinedErr ? { lastError: combinedErr } : {}),
    };
  });
}
