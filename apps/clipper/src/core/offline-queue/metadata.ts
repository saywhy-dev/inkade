import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  derivePartitionKey,
  ID_PREFIXES,
  isPrefixedId,
  todayLocalDateString,
  COMMENT_ANCHOR_KINDS,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
} from "@inkade/core/pure";
import type { DocumentId, OutlineNodeId } from "@inkade/core";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import {
  readSyncMetaFromPayload,
  attachSyncMetaToPayload,
} from "../offline-action-registry.ts";
import type { ClipperOfflineActionKind } from "../offline-action-registry.ts";
import { buildDailyAppendMarkdown } from "../offline-queue-format.ts";
import {
  allocateClipperSyncIdentity,
  createClipperAttachmentId,
  createClipperDocumentId,
  createClipperCommentId,
  createClipperMutationId,
  createClipperOutlineNodeId,
  type ClipperQueuedSyncMeta,
} from "../sync-protocol.ts";
import type { ClipperQueuedSyncItem } from "./types.ts";

interface SyncIdentity {
  readonly clientId: string;
  readonly clientSeq: number;
}

type MetaOverrides = Partial<ClipperQueuedSyncMeta> | undefined;

function findPendingQueuedDocumentIdForUrl(
  existingItems: readonly ClipperOfflineQueueItem[],
  url: string,
): DocumentId | undefined {
  for (let i = existingItems.length - 1; i >= 0; i -= 1) {
    const candidate = existingItems[i];
    if (!candidate || candidate.kind !== "clip-page") continue;
    if (candidate.payload.extracted.url !== url) continue;
    if (candidate.payload.existingDocumentId) return candidate.payload.existingDocumentId;
    const meta = readSyncMetaFromPayload(candidate.payload);
    if (meta?.documentId) return meta.documentId;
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
          op: "prose.patch",
          documentId: clipPayload.existingDocumentId,
          baseVersion: ids.baseVersion ?? 1,
          baseContentSha256: "0".repeat(64),
          contentMarkdown: "",
          referencedAttachmentIds: [],
        });
      }
      return derivePartitionKey({
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId(ids.entityId),
        payload: {
          spaceId: clipPayload.spaceId ?? asSpaceId("spc_pending"),
          kind: DOCUMENT_KINDS.byKey.Clip,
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
        op: "daily.append",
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
      const targetDocId =
        ids.documentId ?? hlPayload.existingDocumentId ?? createClipperDocumentId();
      return derivePartitionKey({
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: asEntityCommentId(ids.entityId),
        targetType: CORE_ENTITY_TYPES.byKey.Document,
        targetId: targetDocId,
        input: {
          targetType: CORE_ENTITY_TYPES.byKey.Document,
          targetId: targetDocId,
          anchorKind: COMMENT_ANCHOR_KINDS.byKey.TextQuote,
          anchor: {
            quote: hlPayload.anchor.quote,
            prefixContext: hlPayload.anchor.prefixContext ?? "",
            suffixContext: hlPayload.anchor.suffixContext ?? "",
          },
          color: hlPayload.color ?? "amber",
          bodyMarkdown: hlPayload.bodyMarkdown ?? "",
        },
      });
    }
    case "dispatch-ade":
    case "ingest-url":
      return `doc:${ids.documentId ?? ids.entityId}`;
  }
}

function buildClipPageMeta(
  identity: SyncIdentity,
  mutationId: string,
  payload: ClipperOfflineQueueItem["payload"],
  overrides: MetaOverrides,
): ClipperQueuedSyncMeta {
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
  const baseVersion = clipPayload.existingDocumentId
    ? (overrides?.baseVersion ?? clipPayload.baseVersion ?? 1)
    : undefined;
  const baseContentSha256 = clipPayload.existingDocumentId
    ? (overrides?.baseContentSha256 ?? clipPayload.baseContentSha256)
    : undefined;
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
    ...(overrides?.ingestedDocumentId ? { ingestedDocumentId: overrides.ingestedDocumentId } : {}),
    ...(baseVersion !== undefined ? { baseVersion } : {}),
    ...(baseContentSha256 !== undefined ? { baseContentSha256 } : {}),
    ...(overrides?.notePersisted
      ? {
          notePersisted: true,
          ...(overrides.noteFingerprint ? { noteFingerprint: overrides.noteFingerprint } : {}),
        }
      : {}),
    ...(snapshotAttachmentId ? { snapshotAttachmentId } : {}),
    ...(dailyDate ? { dailyDate } : {}),
    ...(nodeId ? { nodeId } : {}),
    ...(dailyNodeMutationId ? { dailyNodeMutationId } : {}),
    partitionKey: resolvePartitionKeyForQueuedItem("clip-page", payload, {
      entityId,
      documentId,
      baseVersion,
    }),
  };
}

function buildAppendDailyMeta(
  identity: SyncIdentity,
  mutationId: string,
  payload: ClipperOfflineQueueItem["payload"],
  overrides: MetaOverrides,
): ClipperQueuedSyncMeta {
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
    partitionKey: resolvePartitionKeyForQueuedItem("append-daily", payload, {
      entityId,
      nodeId,
      dailyDate,
    }),
  };
}

function buildSaveHighlightMeta(
  identity: SyncIdentity,
  mutationId: string,
  payload: ClipperOfflineQueueItem["payload"],
  existingItems: readonly ClipperOfflineQueueItem[],
  overrides: MetaOverrides,
): ClipperQueuedSyncMeta {
  const hlPayload = payload as Extract<
    ClipperOfflineQueueItem,
    { readonly kind: "save-highlight" }
  >["payload"];
  const entityId = overrides?.entityId ?? createClipperCommentId();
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
    partitionKey: resolvePartitionKeyForQueuedItem("save-highlight", payload, {
      entityId,
      documentId,
    }),
  };
}

function buildSimpleDocMeta(
  kind: "dispatch-ade" | "ingest-url",
  identity: SyncIdentity,
  mutationId: string,
  payload: ClipperOfflineQueueItem["payload"],
  overrides: MetaOverrides,
): ClipperQueuedSyncMeta {
  const documentId = overrides?.documentId ?? createClipperDocumentId();
  const entityId = overrides?.entityId ?? documentId;
  const nodeId =
    kind === "dispatch-ade" &&
    (payload as Extract<ClipperOfflineQueueItem, { readonly kind: "dispatch-ade" }>["payload"])
      .appendToDaily
      ? (overrides?.nodeId ?? createClipperOutlineNodeId())
      : undefined;
  return {
    clientId: identity.clientId,
    clientSeq: identity.clientSeq,
    mutationId,
    entityId,
    documentId,
    ...(nodeId ? { nodeId } : {}),
    partitionKey: resolvePartitionKeyForQueuedItem(kind, payload, { entityId, documentId }),
  };
}

export async function buildQueuedSyncMeta(
  kind: ClipperOfflineActionKind,
  payload: ClipperOfflineQueueItem["payload"],
  existingItems: readonly ClipperOfflineQueueItem[],
  overrides?: Partial<ClipperQueuedSyncMeta>,
): Promise<ClipperQueuedSyncMeta> {
  const identity: SyncIdentity =
    overrides?.clientId !== undefined && overrides?.clientSeq !== undefined
      ? { clientId: overrides.clientId, clientSeq: overrides.clientSeq }
      : await allocateClipperSyncIdentity(overrides?.clientId);
  const mutationId = overrides?.mutationId ?? createClipperMutationId();

  switch (kind) {
    case "clip-page":
      return buildClipPageMeta(identity, mutationId, payload, overrides);
    case "append-daily":
      return buildAppendDailyMeta(identity, mutationId, payload, overrides);
    case "save-highlight":
      return buildSaveHighlightMeta(identity, mutationId, payload, existingItems, overrides);
    case "dispatch-ade":
    case "ingest-url":
      return buildSimpleDocMeta(kind, identity, mutationId, payload, overrides);
  }
}

export function decorateQueuedSyncItem(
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
 * `partitionKey`, `clientId`) for a queued item stored in CLIPPER_OFFLINE_QUEUE_KEY.
 */
export async function getOfflineQueueItemSyncMeta(
  item: ClipperOfflineQueueItem,
): Promise<ClipperQueuedSyncMeta> {
  const existing = readSyncMetaFromPayload(item.payload);
  if (existing) return existing;
  return buildQueuedSyncMeta(item.kind, item.payload, []);
}
