import { formatMarkdownBlockquote } from "@inkade/clipper-core/utils";
import { asEntityCommentId, ID_PREFIXES, isPrefixedId } from "@inkade/core/pure";
import type { InkadeClient } from "@inkade/sdk";
import type { ClipperOfflineQueueItem } from "../shared/storage/types.ts";
import { syncClipPage } from "./clip-sync.ts";
import { appendClipToDaily } from "./connection.ts";
import {
  assembleOfflineQueueMarkdown,
  buildDailyAppendMarkdown,
} from "./offline-queue-format.ts";
import { dispatchClipToAde, syncHighlightToInkade } from "./sync.ts";
import type { ClipperQueuedSyncMeta } from "./sync-protocol.ts";

export type ClipperOfflineActionKind = ClipperOfflineQueueItem["kind"];

const SYNC_META_PAYLOAD_FIELD = "__inkadeSync" as const;

type PayloadWithSyncMeta<P> = P & {
  readonly __inkadeSync?: ClipperQueuedSyncMeta | undefined;
};

export function readSyncMetaFromPayload(payload: unknown): ClipperQueuedSyncMeta | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const candidate = (payload as PayloadWithSyncMeta<Record<string, unknown>>).__inkadeSync;
  if (!candidate || typeof candidate !== "object") return undefined;
  if (
    typeof candidate.clientId !== "string" ||
    typeof candidate.mutationId !== "string" ||
    typeof candidate.entityId !== "string" ||
    typeof candidate.partitionKey !== "string"
  ) {
    return undefined;
  }
  return candidate;
}

export function stripSyncMetaFromPayload<P extends object>(payload: P): P {
  if (!(SYNC_META_PAYLOAD_FIELD in payload)) {
    return payload;
  }
  const rest = { ...payload } as Record<string, unknown>;
  delete rest[SYNC_META_PAYLOAD_FIELD];
  return rest as P;
}

export function attachSyncMetaToPayload<P extends object>(
  payload: P,
  syncMeta: ClipperQueuedSyncMeta,
): P {
  return {
    ...stripSyncMetaFromPayload(payload),
    [SYNC_META_PAYLOAD_FIELD]: syncMeta,
  };
}

export interface OfflineActionStrategy<K extends ClipperOfflineActionKind> {
  readonly execute: (
    client: InkadeClient,
    item: Extract<ClipperOfflineQueueItem, { readonly kind: K }>,
  ) => Promise<void>;
  readonly formatMarkdown: (
    item: Extract<ClipperOfflineQueueItem, { readonly kind: K }>,
  ) => string;
}

/** Exhaustive compile-time registry mapping every offline queue kind to execution & Markdown export. */
export const OFFLINE_ACTION_REGISTRY: {
  readonly [K in ClipperOfflineActionKind]: OfflineActionStrategy<K>;
} = {
  "clip-page": {
    execute: async (client, item) => {
      const syncMeta = readSyncMetaFromPayload(item.payload);
      const cleanPayload = stripSyncMetaFromPayload(item.payload);
      await syncClipPage(client, {
        ...cleanPayload,
        ...(syncMeta
          ? {
              entityId: syncMeta.documentId ?? (cleanPayload.existingDocumentId ? undefined : undefined),
              mutationId: syncMeta.mutationId,
              clientId: syncMeta.clientId,
              clientSeq: syncMeta.clientSeq,
              ...(syncMeta.baseVersion !== undefined ? { baseVersion: syncMeta.baseVersion } : {}),
              ...(syncMeta.baseContentSha256 !== undefined
                ? { baseContentSha256: syncMeta.baseContentSha256 }
                : {}),
              ...(syncMeta.snapshotAttachmentId
                ? { snapshotAttachmentId: syncMeta.snapshotAttachmentId }
                : {}),
              ...(syncMeta.nodeId ? { dailyNodeId: syncMeta.nodeId } : {}),
              ...(syncMeta.dailyNodeMutationId
                ? { dailyMutationId: syncMeta.dailyNodeMutationId }
                : {}),
            }
          : {}),
      });
    },
    formatMarkdown: (item) =>
      assembleOfflineQueueMarkdown({
        heading: item.payload.title?.trim() || item.payload.extracted.title || item.label,
        url: item.payload.extracted.url,
        tags: item.payload.tags,
        error: item.lastError,
        sections: [
          item.payload.markdownOverride ??
            item.payload.extracted.markdown ??
            item.payload.extracted.excerpt ??
            "",
        ],
      }),
  },
  "save-highlight": {
    execute: async (client, item) => {
      const syncMeta = readSyncMetaFromPayload(item.payload);
      const cleanPayload = stripSyncMetaFromPayload(item.payload);
      await syncHighlightToInkade(client, {
        ...cleanPayload,
        ...(syncMeta
          ? {
              documentId: syncMeta.documentId,
              ...(isPrefixedId(ID_PREFIXES.entityComment, syncMeta.entityId)
                ? { commentId: asEntityCommentId(syncMeta.entityId) }
                : {}),
              mutationId: syncMeta.mutationId,
              clientId: syncMeta.clientId,
              clientSeq: syncMeta.clientSeq,
            }
          : {}),
      });
    },
    formatMarkdown: (item) =>
      assembleOfflineQueueMarkdown({
        heading: item.payload.title?.trim() || item.label,
        url: item.payload.url,
        tags: item.payload.tags,
        error: item.lastError,
        sections: [
          formatMarkdownBlockquote(item.payload.anchor.quote),
          item.payload.bodyMarkdown ?? "",
        ],
      }),
  },
  "append-daily": {
    execute: async (client, item) => {
      const syncMeta = readSyncMetaFromPayload(item.payload);
      await appendClipToDaily(client, {
        title: item.payload.title,
        url: item.payload.url,
        customMarkdown: item.payload.customMarkdown,
        date: item.payload.date ?? syncMeta?.dailyDate,
        ...(syncMeta
          ? {
              nodeId: syncMeta.nodeId,
              mutationId: syncMeta.mutationId,
              clientId: syncMeta.clientId,
              clientSeq: syncMeta.clientSeq,
            }
          : {}),
      });
    },
    formatMarkdown: (item) =>
      assembleOfflineQueueMarkdown({
        heading: `Daily ${item.payload.date ?? ""}`.trim(),
        url: item.payload.url || undefined,
        error: item.lastError,
        sections: [buildDailyAppendMarkdown(item.payload)],
      }),
  },
  "dispatch-ade": {
    execute: async (client, item) => {
      const syncMeta = readSyncMetaFromPayload(item.payload);
      const cleanPayload = stripSyncMetaFromPayload(item.payload);
      await dispatchClipToAde(client, {
        ...cleanPayload,
        ...(syncMeta
          ? {
              documentId: syncMeta.documentId,
              ...(syncMeta.nodeId ? { dailyNodeId: syncMeta.nodeId } : {}),
            }
          : {}),
      });
    },
    formatMarkdown: (item) =>
      assembleOfflineQueueMarkdown({
        heading: item.payload.title?.trim() || item.label,
        url: item.payload.url,
        host: item.payload.adeKind,
        tags: item.payload.tags,
        error: item.lastError,
        sections: [
          item.payload.prompt,
          item.payload.selectionAnchor?.quote
            ? formatMarkdownBlockquote(item.payload.selectionAnchor.quote)
            : "",
        ],
      }),
  },
  "ingest-url": {
    execute: async (client, item) => {
      const { tags, ...rest } = stripSyncMetaFromPayload(item.payload);
      await client.clips.ingestUrl({
        ...rest,
        ...(tags ? { tags: [...tags] } : {}),
      });
    },
    formatMarkdown: (item) =>
      assembleOfflineQueueMarkdown({
        heading: item.payload.title?.trim() || item.label || item.payload.url,
        url: item.payload.url,
        tags: item.payload.tags,
        error: item.lastError,
      }),
  },
};

export const VALID_QUEUE_KINDS = new Set<ClipperOfflineActionKind>(
  Object.keys(OFFLINE_ACTION_REGISTRY) as ClipperOfflineActionKind[],
);

export function executeOfflineQueueItem(
  client: InkadeClient,
  item: ClipperOfflineQueueItem,
): Promise<void> {
  const strategy = OFFLINE_ACTION_REGISTRY[item.kind] as OfflineActionStrategy<typeof item.kind>;
  return strategy.execute(client, item);
}

export function formatClipperQueueItemAsMarkdown(item: ClipperOfflineQueueItem): string {
  const strategy = OFFLINE_ACTION_REGISTRY[item.kind] as OfflineActionStrategy<typeof item.kind>;
  return strategy.formatMarkdown(item);
}
