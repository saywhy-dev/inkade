import type { useInkadeTranslation } from "@inkade/i18n";
import { getDocumentKindLabel } from "../shell/document-kind-ui-registry.ts";
import { formatLocalizedBriefingError, formatLocalizedBriefingSummary } from "./briefings-i18n.ts";
import type {
  UnifiedInboxActiveBucket,
  UnifiedInboxEntry,
  UnifiedInboxKind,
} from "./inbox-engine.ts";
import { DOCUMENT_KINDS, HUMAN_DECISION_URGENCIES, INBOX_TABS } from "@inkade/core";

export type InboxItemCategory = "binding" | "conflict" | "briefing" | "doc" | "comment_reply";

export interface InboxKindDescriptor {
  readonly bucket: UnifiedInboxActiveBucket;
  readonly category: InboxItemCategory;
  readonly isException: boolean;
  readonly canArchiveBinding: boolean;
  readonly defaultDotClassName: string;
}

/**
 * Exhaustive 8-kind registry unifying bucket classification, triage guards, dot semantics,
 * and localized label resolution across the Inbox feature.
 */
export const INBOX_KIND_META: Readonly<Record<UnifiedInboxKind, InboxKindDescriptor>> = {
  blocking_question: {
    bucket: INBOX_TABS.byKey.Exceptions,
    category: "binding",
    isException: true,
    canArchiveBinding: false,
    defaultDotClassName: "bg-warning",
  },
  conflict: {
    bucket: INBOX_TABS.byKey.Exceptions,
    category: "conflict",
    isException: true,
    canArchiveBinding: false,
    defaultDotClassName: "bg-warning",
  },
  failed: {
    bucket: INBOX_TABS.byKey.Exceptions,
    category: "binding",
    isException: true,
    canArchiveBinding: true,
    defaultDotClassName: "bg-destructive",
  },
  briefing_failed: {
    bucket: INBOX_TABS.byKey.Exceptions,
    category: "briefing",
    isException: true,
    canArchiveBinding: false,
    defaultDotClassName: "bg-destructive",
  },
  completed: {
    bucket: INBOX_TABS.byKey.Exceptions,
    category: "binding",
    isException: true,
    canArchiveBinding: true,
    defaultDotClassName: "bg-success",
  },
  attention: {
    bucket: INBOX_TABS.byKey.Exceptions,
    category: "binding",
    isException: true,
    canArchiveBinding: true,
    defaultDotClassName: "bg-orange-500",
  },
  digest: {
    bucket: INBOX_TABS.byKey.Digest,
    category: "doc",
    isException: false,
    canArchiveBinding: false,
    defaultDotClassName: "bg-primary",
  },
  comment_reply: {
    bucket: INBOX_TABS.byKey.Digest,
    category: "comment_reply",
    isException: false,
    canArchiveBinding: false,
    defaultDotClassName: "bg-primary",
  },
  clip: {
    bucket: INBOX_TABS.byKey.Clips,
    category: "doc",
    isException: false,
    canArchiveBinding: false,
    defaultDotClassName: "bg-blue-500",
  },
};

export type DocBackedInboxEntry = Extract<UnifiedInboxEntry, { kind: "clip" | "digest" }>;
export type BindingBackedInboxEntry = Extract<
  UnifiedInboxEntry,
  { kind: "blocking_question" | "failed" | "completed" | "attention" }
>;
export type ExceptionInboxEntry = Extract<
  UnifiedInboxEntry,
  {
    kind:
      | "blocking_question"
      | "conflict"
      | "failed"
      | "briefing_failed"
      | "completed"
      | "attention";
  }
>;
export type ArchivableBindingInboxEntry = Extract<
  UnifiedInboxEntry,
  { kind: "failed" | "completed" | "attention" }
>;

export function isDocBackedInboxItem(item: UnifiedInboxEntry | null | undefined): item is DocBackedInboxEntry {
  return Boolean(item && INBOX_KIND_META[item.kind].category === "doc");
}

export function isBindingBackedInboxItem(
  item: UnifiedInboxEntry | null | undefined,
): item is BindingBackedInboxEntry {
  return Boolean(item && INBOX_KIND_META[item.kind].category === "binding");
}

export function isExceptionInboxItem(item: UnifiedInboxEntry | null | undefined): item is ExceptionInboxEntry {
  return Boolean(item && INBOX_KIND_META[item.kind].isException);
}

/** System operations noise is split out of the human-facing triage river. */
export function isSystemInboxItem(item: UnifiedInboxEntry | null | undefined): boolean {
  return Boolean(item && (item.kind === "conflict" || item.kind === "failed" || item.kind === "briefing_failed" || item.kind === "attention"));
}

export function isArchivableBindingInboxItem(
  item: UnifiedInboxEntry | null | undefined,
): item is ArchivableBindingInboxEntry {
  return Boolean(item && INBOX_KIND_META[item.kind].canArchiveBinding);
}

export function getInboxQueueDotClassName(item: UnifiedInboxEntry): string {
  switch (item.kind) {
    case "blocking_question":
      return item.binding.pendingApproval?.urgency === HUMAN_DECISION_URGENCIES.byKey.High
        ? "bg-destructive"
        : INBOX_KIND_META.blocking_question.defaultDotClassName;
    case "digest":
    case "comment_reply":
      return item.unread ? "bg-primary" : "bg-primary/50";
    case "clip":
      return item.unread ? "bg-blue-500" : "bg-muted-foreground/45";
    default:
      return INBOX_KIND_META[item.kind].defaultDotClassName;
  }
}

export function getInboxItemSubtitle(
  item: UnifiedInboxEntry,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (item.kind === "conflict") {
    return t("inbox.conflictBindingsCount", { count: item.conflict.bindings.length });
  }
  if (item.kind === "briefing_failed") {
    return item.subtitle
      ? formatLocalizedBriefingError(item.subtitle, t("inbox.briefingFailedTitle"), t)
      : t("inbox.briefingFailedTitle");
  }
  return formatLocalizedBriefingSummary(item.subtitle, item.subtitle, t);
}

const STATIC_INBOX_KIND_LABEL_KEYS: Readonly<
  Partial<
    Record<
      UnifiedInboxKind,
      | "inbox.kindBlockingQuestion"
      | "inbox.kindConflict"
      | "inbox.kindFailed"
      | "inbox.kindBriefingFailed"
      | "inbox.kindCompleted"
      | "inbox.kindAttention"
      | "inbox.kindDigest"
      | "inbox.kindCommentReply"
    >
  >
> = {
  blocking_question: "inbox.kindBlockingQuestion",
  conflict: "inbox.kindConflict",
  failed: "inbox.kindFailed",
  briefing_failed: "inbox.kindBriefingFailed",
  completed: "inbox.kindCompleted",
  attention: "inbox.kindAttention",
  digest: "inbox.kindDigest",
  comment_reply: "inbox.kindCommentReply",
};

export function getInboxItemKindLabel(
  item: UnifiedInboxEntry,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (item.kind === "clip") {
    if (item.doc.kind === DOCUMENT_KINDS.byKey.Clip) return t("inbox.kindClip");
    return getDocumentKindLabel(item.doc.kind, t);
  }
  const key = STATIC_INBOX_KIND_LABEL_KEYS[item.kind];
  return key ? t(key) : t("inbox.kindClip");
}
