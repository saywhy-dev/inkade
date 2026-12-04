import type { InboxTabPref } from "@inkade/core";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import type { useInkadeTranslation } from "@inkade/i18n";
import { formatTimestamp } from "../shell/dates.ts";
import { formatLocalizedBriefingSummary } from "./briefings-i18n.ts";

export interface ShareTargetParams {
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  readonly url?: string | undefined;
}

export type InboxFilterTab = InboxTabPref;

export interface InboxViewUrlState {
  readonly tab?: InboxFilterTab | undefined;
  readonly q?: string | undefined;
  readonly item?: string | undefined;
}

export interface InboxViewProps {
  readonly shareTarget?: ShareTargetParams | undefined;
  readonly readonly?: boolean | undefined;
  readonly initialTab?: InboxFilterTab | undefined;
  readonly initialQuery?: string | undefined;
  readonly initialItemId?: string | undefined;
  readonly urlState?: InboxViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<InboxViewUrlState>) => void) | undefined;
  readonly onClearShareTarget?: (() => void) | undefined;
}

export type UnifiedInboxItem = UnifiedInboxEntry;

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

export function getInboxItemSubtitle(
  item: UnifiedInboxItem,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (item.kind === "conflict") {
    return t("inbox.conflictBindingsCount", { count: item.conflict.bindings.length });
  }
  if (item.kind === "briefing_failed" && !item.subtitle) {
    return t("inbox.briefingFailedTitle");
  }
  return formatLocalizedBriefingSummary(item.subtitle, item.subtitle, t);
}

export function getQueueDotClassName(item: UnifiedInboxItem): string {
  switch (item.kind) {
    case "blocking_question":
      return item.binding.pendingApproval?.urgency === "high"
        ? "bg-destructive"
        : "bg-amber-500";
    case "conflict":
      return "bg-amber-500";
    case "failed":
    case "briefing_failed":
      return "bg-destructive";
    case "completed":
      return "bg-emerald-500";
    case "attention":
      return "bg-orange-500";
    case "digest":
      return item.unread ? "bg-primary" : "bg-primary/50";
    case "clip":
      return item.unread ? "bg-blue-500" : "bg-muted-foreground/45";
  }
}

export function getItemKindLabel(
  item: UnifiedInboxItem,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  switch (item.kind) {
    case "blocking_question":
      return t("inbox.kindBlockingQuestion");
    case "conflict":
      return t("inbox.kindConflict");
    case "failed":
      return t("inbox.kindFailed");
    case "briefing_failed":
      return t("inbox.kindBriefingFailed");
    case "completed":
      return t("inbox.kindCompleted");
    case "attention":
      return t("inbox.kindAttention");
    case "digest":
      return t("inbox.kindDigest");
    case "clip":
      if (item.doc.kind === "outline") return t("common.kindOutline");
      if (item.doc.kind === "article") return t("common.kindArticle");
      return t("inbox.kindClip");
  }
}
