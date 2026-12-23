import {
  asDocumentId,
  extractReferencedAttachmentIds,
  sha256Hex,
  SYNC_MUTATION_STATUSES,
  todayLocalDateString,
  DOCUMENT_KINDS,
} from "@inkade/core/pure";
import type {
  DocumentId,
  SyncMutationEnvelope,
  SyncMutationOp,
  SyncPushMutationResult,
} from "@inkade/core";
import { type InkadeClient } from "@inkade/sdk";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { prepareClipImages, type PreparedClipImage } from "../image-mirror.ts";
import {
  attachSyncMetaToPayload,
  readSyncMetaFromPayload,
  stripSyncMetaFromPayload,
} from "../offline-action-registry.ts";
import { buildDailyAppendMarkdown } from "../offline-queue-format.ts";
import {
  buildClipperSyncEnvelope,
  createClipperAttachmentId,
  createClipperMutationId,
  createClipperOutlineNodeId,
  prepareSyncOpWithBlobChunking,
} from "../sync-protocol.ts";
import { buildQueuedSyncMeta } from "./metadata.ts";
import { createPlaceholderBaseDocMeta, resolveReplaySpace } from "./replay-shared.ts";
import { prepareHighlightEntry } from "./replay-highlight.ts";
import { textEncoder } from "./types.ts";
import type { PreparedSyncReplayEntry, ReplayPrepState } from "./types.ts";

function prepareAppendDailyEntry(
  itemWithMeta: ClipperOfflineQueueItem,
  syncMeta: Awaited<ReturnType<typeof buildQueuedSyncMeta>>,
): PreparedSyncReplayEntry {
  const cleanPayload = stripSyncMetaFromPayload(itemWithMeta.payload) as Extract<
    ClipperOfflineQueueItem,
    { readonly kind: "append-daily" }
  >["payload"];
  const dateStr = cleanPayload.date ?? syncMeta.dailyDate ?? todayLocalDateString();
  const nodeId = syncMeta.nodeId ?? createClipperOutlineNodeId();
  const op: SyncMutationOp = {
    op: "daily.append",
    entityId: `daily:${dateStr}`,
    date: dateStr,
    nodeId,
    input: { contentMarkdown: buildDailyAppendMarkdown(cleanPayload) },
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

async function prepareClipPageUpdateEntry(
  client: InkadeClient,
  itemWithMeta: ClipperOfflineQueueItem,
  syncMeta: Awaited<ReturnType<typeof buildQueuedSyncMeta>>,
  cleanPayload: Extract<ClipperOfflineQueueItem, { readonly kind: "clip-page" }>["payload"],
  entityId: DocumentId,
  effectiveMarkdown: string,
  preparedImages: readonly PreparedClipImage[],
  state: ReplayPrepState,
): Promise<PreparedSyncReplayEntry> {
  const referencedAttachmentIds = [
    ...new Set([
      ...extractReferencedAttachmentIds(effectiveMarkdown),
      ...preparedImages.map((img) => img.attachmentId),
    ]),
  ];
  const rawOp: SyncMutationOp = {
    op: "prose.patch",
    documentId: entityId,
    baseVersion: syncMeta.baseVersion ?? cleanPayload.baseVersion ?? 1,
    baseContentSha256:
      syncMeta.baseContentSha256 ?? cleanPayload.baseContentSha256 ?? sha256Hex(""),
    contentMarkdown: effectiveMarkdown,
    contentSha256: sha256Hex(effectiveMarkdown),
    referencedAttachmentIds,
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
    docId: entityId,
    preparedImages,
  };
}

function buildDailyAppendCompanion(
  itemWithMeta: ClipperOfflineQueueItem,
  syncMeta: Awaited<ReturnType<typeof buildQueuedSyncMeta>>,
  cleanPayload: Extract<ClipperOfflineQueueItem, { readonly kind: "clip-page" }>["payload"],
  finalTitle: string,
): { readonly envelope: SyncMutationEnvelope; readonly mutationId: string } {
  const dailyDate = syncMeta.dailyDate ?? todayLocalDateString();
  const nodeId = syncMeta.nodeId ?? createClipperOutlineNodeId();
  const dailyMutationId = syncMeta.dailyNodeMutationId ?? createClipperMutationId();
  const dailyMarkdown =
    cleanPayload.dailyLineOverride?.trim() ||
    `- [[${finalTitle}]] ([source](${cleanPayload.extracted.url})) #clip`;
  return {
    mutationId: dailyMutationId,
    envelope: buildClipperSyncEnvelope({
      mutationId: dailyMutationId,
      clientId: syncMeta.clientId,
      clientSeq: syncMeta.clientSeq + 1,
      createdAt: itemWithMeta.createdAt,
      dependsOn: [syncMeta.mutationId],
      op: {
        op: "daily.append",
        entityId: `daily:${dailyDate}`,
        date: dailyDate,
        nodeId,
        input: { contentMarkdown: dailyMarkdown },
      },
    }),
  };
}

async function prepareClipPageCreateEntry(
  client: InkadeClient,
  itemWithMeta: ClipperOfflineQueueItem,
  syncMeta: Awaited<ReturnType<typeof buildQueuedSyncMeta>>,
  cleanPayload: Extract<ClipperOfflineQueueItem, { readonly kind: "clip-page" }>["payload"],
  effectiveMarkdown: string,
  preparedImages: readonly PreparedClipImage[],
  state: ReplayPrepState,
): Promise<PreparedSyncReplayEntry> {
  const spaceId = await resolveReplaySpace(client, state, cleanPayload.spaceId);
  const docId = syncMeta.documentId ?? asDocumentId(syncMeta.entityId);
  const finalTitle = cleanPayload.title?.trim() || cleanPayload.extracted.title;
  const hasSnapshot =
    cleanPayload.saveHtmlSnapshot !== false &&
    cleanPayload.extracted.htmlSnapshot.trim().length > 0;
  const snapshotAttachmentId = hasSnapshot
    ? (syncMeta.snapshotAttachmentId ?? createClipperAttachmentId())
    : undefined;
  const snapshotBytes = hasSnapshot ? textEncoder.encode(cleanPayload.extracted.htmlSnapshot) : undefined;
  const snapshotSha256 = snapshotBytes ? sha256Hex(snapshotBytes) : undefined;
  const referencedAttachmentIds = [
    ...new Set([
      ...extractReferencedAttachmentIds(effectiveMarkdown),
      ...preparedImages.map((img) => img.attachmentId),
      ...(snapshotAttachmentId ? [snapshotAttachmentId] : []),
    ]),
  ];

  const createOp: SyncMutationOp = {
    op: "object.upsert",
    entityType: "document",
    entityId: docId,
    payload: {
      spaceId,
      kind: DOCUMENT_KINDS.byKey.Clip,
      title: finalTitle,
      contentMarkdown: effectiveMarkdown,
      tags: [...(cleanPayload.tags ?? [])],
      sourceUrl: cleanPayload.extracted.url,
      sourceMeta: {
        ...createPlaceholderBaseDocMeta(cleanPayload.extracted),
        ...(snapshotAttachmentId ? { snapshotAttachmentId } : {}),
        mirroredImages: preparedImages.length,
      },
      ...(cleanPayload.properties !== undefined ? { properties: cleanPayload.properties } : {}),
      pinned: false,
      ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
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
    const companion = buildDailyAppendCompanion(itemWithMeta, syncMeta, cleanPayload, finalTitle);
    companionMutationIds.push(companion.mutationId);
    envelopes.push(companion.envelope);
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
    preparedImages,
  };
}

async function prepareClipPageEntry(
  client: InkadeClient,
  itemWithMeta: ClipperOfflineQueueItem,
  syncMeta: Awaited<ReturnType<typeof buildQueuedSyncMeta>>,
  state: ReplayPrepState,
): Promise<PreparedSyncReplayEntry> {
  const cleanPayload = stripSyncMetaFromPayload(itemWithMeta.payload) as Extract<
    ClipperOfflineQueueItem,
    { readonly kind: "clip-page" }
  >["payload"];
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

  const personalNote = cleanPayload.personalNote?.trim() || undefined;
  const noteAlreadyPersisted = Boolean(
    personalNote &&
      syncMeta.notePersisted === true &&
      syncMeta.noteFingerprint === sha256Hex(personalNote),
  );
  const entry = cleanPayload.existingDocumentId
    ? await prepareClipPageUpdateEntry(
        client,
        itemWithMeta,
        syncMeta,
        cleanPayload,
        cleanPayload.existingDocumentId,
        effectiveMarkdown,
        preparedImagesResult.preparedImages,
        state,
      )
    : await prepareClipPageCreateEntry(
        client,
        itemWithMeta,
        syncMeta,
        cleanPayload,
        effectiveMarkdown,
        preparedImagesResult.preparedImages,
        state,
      );
  if (!personalNote) return entry;
  return { ...entry, personalNote, noteAlreadyPersisted };
}

export async function prepareSyncReplayEntry(
  client: InkadeClient,
  item: ClipperOfflineQueueItem,
  existingItems: readonly ClipperOfflineQueueItem[],
  state: ReplayPrepState,
): Promise<PreparedSyncReplayEntry> {
  const existingMeta = readSyncMetaFromPayload(item.payload);
  const syncMeta = existingMeta ?? (await buildQueuedSyncMeta(item.kind, item.payload, existingItems));
  const itemWithMeta: ClipperOfflineQueueItem = {
    ...item,
    payload: attachSyncMetaToPayload(item.payload, syncMeta),
  } as ClipperOfflineQueueItem;

  if (itemWithMeta.kind === "append-daily") {
    return prepareAppendDailyEntry(itemWithMeta, syncMeta);
  }
  if (itemWithMeta.kind === "clip-page") {
    return prepareClipPageEntry(client, itemWithMeta, syncMeta, state);
  }
  return prepareHighlightEntry(client, itemWithMeta, syncMeta, state);
}

export function findEntryFailureResult(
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
    if (res.status === SYNC_MUTATION_STATUSES.byKey.Conflict || res.status === SYNC_MUTATION_STATUSES.byKey.Rejected) return res;
  }
  return null;
}
