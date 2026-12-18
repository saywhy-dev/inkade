import { type DocumentKind, extractSourceDomain } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { formatTimestamp } from "../shell/dates.ts";
import {
  resolveInboxCaptureProvenance,
  type InboxCaptureProvenance,
} from "./inbox-capture-source.ts";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import {
  getInboxItemKindLabel,
  getInboxItemSubtitle,
  getInboxQueueDotClassName,
  isDocBackedInboxItem,
} from "./inbox-kind-registry.ts";

export function buildLocalPresetIso(dateStr: string, hour: number): string {
  const parts = dateStr.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return new Date(Date.now() + 24 * 3_600_000).toISOString();
  }
  return new Date(year, month - 1, day, hour, 0, 0, 0).toISOString();
}

export function formatSnoozeUntilShort(iso: string): string {
  return formatTimestamp(iso, { variant: "compact" });
}

export interface InboxQueueRowViewModel {
  readonly dotClassName: string;
  readonly kindLabel: string;
  readonly subtitle: string;
  readonly docKind: DocumentKind | null;
  readonly domain: string | null;
  readonly faviconUrl: string | null;
  readonly captureProvenance: InboxCaptureProvenance | null;
  readonly tags: readonly string[];
}

function resolveSafeFaviconUrl(sourceMeta: Readonly<Record<string, unknown>> | null | undefined): string | null {
  const rawFavicon =
    typeof sourceMeta?.["faviconUrl"] === "string"
      ? sourceMeta["faviconUrl"]
      : typeof sourceMeta?.["favicon"] === "string"
        ? sourceMeta["favicon"]
        : null;
  if (!rawFavicon) return null;
  return /^https?:\/\//i.test(rawFavicon) || rawFavicon.startsWith("/api/v1/attachments/")
    ? rawFavicon
    : null;
}

/**
 * Computes pure display view-model fields for a virtualized Inbox queue row outside JSX rendering.
 */
export function toInboxQueueRowViewModel(
  item: UnifiedInboxEntry,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): InboxQueueRowViewModel {
  const isDocBacked = isDocBackedInboxItem(item);
  const captureProvenance = isDocBacked ? resolveInboxCaptureProvenance(item.doc) : null;
  const domain = isDocBacked
    ? (extractSourceDomain(item.doc.sourceUrl) ?? captureProvenance?.originDomain ?? null)
    : null;
  return {
    dotClassName: getInboxQueueDotClassName(item),
    kindLabel: getInboxItemKindLabel(item, t),
    subtitle: getInboxItemSubtitle(item, t),
    docKind: isDocBacked ? item.doc.kind : null,
    domain,
    faviconUrl: isDocBacked ? resolveSafeFaviconUrl(item.doc.sourceMeta) : null,
    captureProvenance,
    tags: isDocBacked ? item.doc.tags : [],
  };
}
