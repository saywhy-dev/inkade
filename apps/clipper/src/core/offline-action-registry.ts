import { formatMarkdownBlockquote } from "@inkade/clipper-core/extractor";
import type { InkadeClient } from "@inkade/sdk";
import type { ClipperOfflineQueueItem } from "../shared/storage/types.ts";
import { syncClipPage } from "./clip-sync.ts";
import { appendClipToDaily } from "./connection.ts";
import {
  assembleOfflineQueueMarkdown,
  buildDailyAppendMarkdown,
} from "./offline-queue-format.ts";
import { dispatchClipToAde, syncHighlightToInkade } from "./sync.ts";

export type ClipperOfflineActionKind = ClipperOfflineQueueItem["kind"];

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
      await syncClipPage(client, item.payload);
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
      await syncHighlightToInkade(client, item.payload);
    },
    formatMarkdown: (item) =>
      assembleOfflineQueueMarkdown({
        heading: item.payload.title?.trim() || item.label,
        url: item.payload.url,
        tags: item.payload.tags,
        error: item.lastError,
        sections: [
          formatMarkdownBlockquote(item.payload.anchor.quote),
          item.payload.noteMarkdown ?? "",
        ],
      }),
  },
  "append-daily": {
    execute: async (client, item) => {
      await appendClipToDaily(client, {
        title: item.payload.title,
        url: item.payload.url,
        customMarkdown: item.payload.customMarkdown,
        date: item.payload.date,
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
      await dispatchClipToAde(client, item.payload);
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
      const { tags, ...rest } = item.payload;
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
