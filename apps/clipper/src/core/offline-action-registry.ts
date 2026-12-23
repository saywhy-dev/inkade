import { formatMarkdownBlockquote } from "@inkade/clipper-core/utils";
import { asEntityCommentId, ID_PREFIXES, isPrefixedId } from "@inkade/core/pure";
import type { InkadeClient } from "@inkade/sdk";
import type { ClipperOfflineQueueItem } from "../shared/storage/types.ts";
import { appendClipToDaily } from "./connection.ts";
import {
  assembleOfflineQueueMarkdown,
  buildDailyAppendMarkdown,
} from "./offline-queue-format.ts";
import { dispatchClipToAde, syncHighlightToInkade } from "./sync.ts";
import type { ClipperQueuedSyncMeta } from "./sync-protocol.ts";

export type ClipperOfflineActionKind = ClipperOfflineQueueItem["kind"];

/**
 * High-level replay policy category shared by offline flush, OptionsSystemSection, and side panel.
 * - `authorized-storage`: idempotent writes to the user's own authorized Inkade workspace
 * - `external-fetch`: server-side fetch of a URL that triggers outbound network access
 * - `outbound-dispatch`: dispatch to an external agent/host or runner requiring re-confirmation
 */
export type OfflineActionCategory =
  | "authorized-storage"
  | "external-fetch"
  | "outbound-dispatch";

export interface OutboundConfirmationMeta {
  readonly confirmedAt: string;
  readonly recipient: string;
  readonly scopeSummary: string;
}

export interface OutboundConfirmationPreview {
  readonly kind: ClipperOfflineActionKind;
  readonly category: OfflineActionCategory;
  readonly recipient: string;
  readonly targetUrl: string;
  readonly scopeSummary: string;
  readonly requiresConfirmation: boolean;
  readonly confirmed: boolean;
}

export class OutboundConfirmationRequiredError extends Error {
  readonly code = "OUTBOUND_CONFIRMATION_REQUIRED" as const;
  readonly preview: OutboundConfirmationPreview;

  constructor(preview: OutboundConfirmationPreview) {
    super(
      `Outbound action "${preview.kind}" requires explicit confirmation before sending to ${preview.recipient}`,
    );
    this.name = "OutboundConfirmationRequiredError";
    this.preview = preview;
  }
}

const SYNC_META_PAYLOAD_FIELD = "__inkadeSync" as const;
const OUTBOUND_CONFIRM_PAYLOAD_FIELD = "__inkadeOutboundConfirm" as const;

type PayloadWithSyncMeta<P> = P & {
  readonly __inkadeSync?: ClipperQueuedSyncMeta | undefined;
  readonly __inkadeOutboundConfirm?: OutboundConfirmationMeta | undefined;
};

function readOutboundConfirmation(
  payload: unknown,
): OutboundConfirmationMeta | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const candidate = (payload as PayloadWithSyncMeta<Record<string, unknown>>)
    .__inkadeOutboundConfirm;
  if (!candidate || typeof candidate !== "object") return undefined;
  if (
    typeof candidate.confirmedAt !== "string" ||
    candidate.confirmedAt.trim().length === 0 ||
    typeof candidate.recipient !== "string" ||
    candidate.recipient.trim().length === 0 ||
    typeof candidate.scopeSummary !== "string"
  ) {
    return undefined;
  }
  return candidate;
}

export function attachOutboundConfirmationToPayload<P extends object>(
  payload: P,
  confirmation: OutboundConfirmationMeta,
): P {
  return {
    ...payload,
    [OUTBOUND_CONFIRM_PAYLOAD_FIELD]: confirmation,
  };
}

export function stripOutboundConfirmationFromPayload<P extends object>(payload: P): P {
  if (!(OUTBOUND_CONFIRM_PAYLOAD_FIELD in payload)) {
    return payload;
  }
  const rest = { ...payload } as Record<string, unknown>;
  delete rest[OUTBOUND_CONFIRM_PAYLOAD_FIELD];
  return rest as P;
}

function getOfflineActionCategory(
  kind: ClipperOfflineActionKind,
  payload?: unknown,
): OfflineActionCategory {
  if (kind === "dispatch-ade") return "outbound-dispatch";
  if (kind === "ingest-url") return "external-fetch";
  if (
    kind === "clip-page" &&
    payload &&
    typeof payload === "object" &&
    (payload as { readonly mode?: unknown }).mode === "server-ingest"
  ) {
    return "external-fetch";
  }
  return "authorized-storage";
}

type OfflineActionRef = {
  readonly [K in ClipperOfflineActionKind]: Pick<
    Extract<ClipperOfflineQueueItem, { readonly kind: K }>,
    "kind" | "payload"
  >;
}[ClipperOfflineActionKind];

export function describeOutboundConfirmation(
  item: OfflineActionRef,
): OutboundConfirmationPreview {
  const category = getOfflineActionCategory(item.kind, item.payload);
  const confirmed = Boolean(readOutboundConfirmation(item.payload));
  if (item.kind === "dispatch-ade") {
    const p = item.payload;
    const recipient = p.adeKind || "external-host";
    const quoteLen = p.selectionAnchor?.quote.trim().length ?? 0;
    const scopeParts = [
      p.prompt.trim() ? `prompt (${p.prompt.trim().length} chars)` : "",
      quoteLen > 0 ? `selection (${quoteLen} chars)` : "",
      p.extracted ? "page metadata" : "",
    ].filter(Boolean);
    return {
      kind: item.kind,
      category,
      recipient,
      targetUrl: p.url,
      scopeSummary: scopeParts.join(" · ") || "prompt & page reference",
      requiresConfirmation: true,
      confirmed,
    };
  }
  if (item.kind === "ingest-url") {
    const p = item.payload;
    return {
      kind: item.kind,
      category,
      recipient: "Inkade server URL fetcher",
      targetUrl: p.url,
      scopeSummary: "Public URL fetch (no private page DOM sent)",
      requiresConfirmation: true,
      confirmed,
    };
  }
  if (item.kind === "clip-page" && category === "external-fetch") {
    const p = item.payload;
    return {
      kind: item.kind,
      category,
      recipient: "Inkade server URL fetcher",
      targetUrl: p.extracted.url,
      scopeSummary: "Public URL fetch (no private page DOM sent)",
      requiresConfirmation: true,
      confirmed,
    };
  }
  const url =
    item.kind === "clip-page"
      ? item.payload.extracted.url
      : item.payload.url;
  return {
    kind: item.kind,
    category,
    recipient: "Inkade workspace",
    targetUrl: url,
    scopeSummary: "Authorized workspace write",
    requiresConfirmation: false,
    confirmed: true,
  };
}

/**
 * Fail-closed gate for outbound/external-fetch queue entries.
 * Legacy queued `dispatch-ade` and `ingest-url` entries have no confirmation metadata, so they
 * ALWAYS return `true` and are never silently replayed on reconnect.
 */
export function requiresOutboundConfirmation(
  item: OfflineActionRef,
): boolean {
  const preview = describeOutboundConfirmation(item);
  return preview.requiresConfirmation && !preview.confirmed;
}

export function validateOfflineReplayTarget(
  item: OfflineActionRef,
): string | null {
  switch (item.kind) {
    case "clip-page":
      return item.payload.extracted?.url?.trim() ? null : "Missing target URL for clip-page";
    case "save-highlight":
      return item.payload.url?.trim() && item.payload.anchor?.quote?.trim()
        ? null
        : "Missing URL or highlight quote for save-highlight";
    case "append-daily":
      return item.payload.url?.trim() || item.payload.title?.trim()
        ? null
        : "Missing title and URL for append-daily";
    case "dispatch-ade":
      return item.payload.url?.trim() && item.payload.prompt?.trim()
        ? null
        : "Missing URL or prompt for dispatch-ade";
    case "ingest-url":
      return item.payload.url?.trim() ? null : "Missing target URL for ingest-url";
  }
}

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
      const { executeUnifiedClip } = await import("./unified-clip.ts");
      const syncMeta = readSyncMetaFromPayload(item.payload);
      const cleanPayload = stripOutboundConfirmationFromPayload(stripSyncMetaFromPayload(item.payload));
      await executeUnifiedClip(client, {
        ...cleanPayload,
        ...(syncMeta
          ? {
              entityId:
                syncMeta.documentId ??
                (cleanPayload.existingDocumentId ? undefined : undefined),
              ...(syncMeta.ingestedDocumentId
                ? { ingestedDocumentId: syncMeta.ingestedDocumentId }
                : {}),
              mutationId: syncMeta.mutationId,
              clientId: syncMeta.clientId,
              clientSeq: syncMeta.clientSeq,
              ...(syncMeta.baseVersion !== undefined ? { baseVersion: syncMeta.baseVersion } : {}),
              ...(syncMeta.baseContentSha256 !== undefined
                ? { baseContentSha256: syncMeta.baseContentSha256 }
                : {}),
              ...(syncMeta.notePersisted !== undefined
                ? { notePersisted: syncMeta.notePersisted }
                : {}),
              ...(syncMeta.noteFingerprint !== undefined
                ? { noteFingerprint: syncMeta.noteFingerprint }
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
      const cleanPayload = stripOutboundConfirmationFromPayload(stripSyncMetaFromPayload(item.payload));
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
      const { tags, ...rest } = stripOutboundConfirmationFromPayload(
        stripSyncMetaFromPayload(item.payload),
      );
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
  options?: { readonly allowUnconfirmedOutbound?: boolean | undefined },
): Promise<void> {
  if (!options?.allowUnconfirmedOutbound && requiresOutboundConfirmation(item)) {
    return Promise.reject(
      new OutboundConfirmationRequiredError(describeOutboundConfirmation(item)),
    );
  }
  const targetIssue = validateOfflineReplayTarget(item);
  if (targetIssue) {
    return Promise.reject(new Error(targetIssue));
  }
  const strategy = OFFLINE_ACTION_REGISTRY[item.kind] as OfflineActionStrategy<typeof item.kind>;
  return strategy.execute(client, item);
}

export function formatClipperQueueItemAsMarkdown(item: ClipperOfflineQueueItem): string {
  const strategy = OFFLINE_ACTION_REGISTRY[item.kind] as OfflineActionStrategy<typeof item.kind>;
  return strategy.formatMarkdown(item);
}
