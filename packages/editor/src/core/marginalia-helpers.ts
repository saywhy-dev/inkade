import {
  ADE_THREAD_STATUSES,
  asEntityCommentId,
  COMMENT_ANCHOR_KINDS,
  COMMENT_STATUS_FILTERS,
  COMMENT_STATUSES,
  CORE_ENTITY_TYPES,
  matchHighlightAnchor,
  type CommentStatusFilter,
} from "@inkade/core/pure";
import { formatDocumentWikilinkTarget } from "@inkade/core/editor-lite";
import type {
  AdeThreadBinding,
  AnchorMatchResult,
  AnchorSpec,
  EntityCommentId,
  EntityCommentRecord,
  WakeEnvelope,
} from "@inkade/core";
import { t as translate } from "@inkade/i18n";
import type { CommentColorSpec } from "./marginalia-colors.ts";

export {
  matchHighlightAnchor,
  type AnchorMatchResult,
  type AnchorSpec,
  type CommentColorSpec,
};

export type MarginaliaStatusFilter = CommentStatusFilter;
export type BatchSendCommentsMode = "ai_rewrite" | "agent_dispatch";
export type CommentWakeDeliveryTarget = "bound_session" | "bridge_session" | "unowned";

export interface DispatchEntityCommentResult {
  readonly comment: EntityCommentRecord;
  readonly binding?: AdeThreadBinding | null | undefined;
  readonly wakeEvent?: WakeEnvelope | null | undefined;
}

export interface MarginaliaDeliveryReceipt {
  readonly deliveryTarget: CommentWakeDeliveryTarget;
  readonly wakeStatus?: string | undefined;
  readonly agentLabel?: string | undefined;
}

export interface MarginaliaReceiptSummary {
  readonly kind: "woke" | "queued" | "unowned" | "sent";
  readonly targetLabel?: string | undefined;
}

export function filterMarginaliaComments(
  comments: readonly EntityCommentRecord[],
  filter: MarginaliaStatusFilter,
): readonly EntityCommentRecord[] {
  const active = comments.filter((c) => c.deletedAt === null && c.parentId === null);
  if (filter === COMMENT_STATUS_FILTERS.byKey.All) return active;
  return active.filter((c) => c.status === filter);
}

/**
 * Separates prose text-quote marginalia (`anchorKind === "text_quote"`) from
 * whole-entity discussions (`anchorKind === "entity" | "pdf_region"`), which never
 * enter `orphanComments`.
 */
export function partitionMarginaliaComments(
  comments: readonly EntityCommentRecord[],
): {
  readonly anchoredComments: readonly EntityCommentRecord[];
  readonly entityDiscussions: readonly EntityCommentRecord[];
} {
  const anchoredComments: EntityCommentRecord[] = [];
  const entityDiscussions: EntityCommentRecord[] = [];
  for (const comment of comments) {
    if (comment.deletedAt !== null || comment.parentId !== null) continue;
    if (comment.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote && comment.anchor?.quote?.trim()) {
      anchoredComments.push(comment);
    } else {
      entityDiscussions.push(comment);
    }
  }
  return { anchoredComments, entityDiscussions };
}

export function resolveCommentBinding(
  comment: EntityCommentRecord,
  bindings: readonly AdeThreadBinding[],
): AdeThreadBinding | null {
  if (comment.bindingId) {
    const direct = bindings.find(
      (b) =>
        b.id === comment.bindingId &&
        b.releasedAt === null &&
        b.status !== ADE_THREAD_STATUSES.byKey.Archived &&
        b.status !== ADE_THREAD_STATUSES.byKey.Canceled &&
        b.status !== ADE_THREAD_STATUSES.byKey.Expired,
    );
    if (direct) return direct;
  }
  return (
    bindings.find((b) => b.releasedAt === null && b.status === ADE_THREAD_STATUSES.byKey.Running) ??
    bindings.find((b) => b.releasedAt === null && b.status === ADE_THREAD_STATUSES.byKey.WaitingInput) ??
    bindings.find((b) => b.releasedAt === null && b.status === ADE_THREAD_STATUSES.byKey.Queued) ??
    null
  );
}

export function formatCompactWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.length <= 34) return trimmed;
  const parts = rawPath.trim().split("/").filter(Boolean);
  if (parts.length <= 3) return trimmed;
  return `…/${parts.slice(-3).join("/")}`;
}

export function isLegacyArtifactBoilerplateComment(comment: EntityCommentRecord): boolean {
  return Boolean(
    comment.anchor?.prefixContext?.startsWith("inkade-artifact:") &&
      comment.bodyMarkdown.startsWith("Interactive artifact comment thread"),
  );
}

export interface EstimateMarginaliaHeightOptions {
  readonly hasReplyForm?: boolean | undefined;
  readonly hasReceipt?: boolean | undefined;
  readonly hasBoundThread?: boolean | undefined;
  readonly ignoreBoilerplateNote?: boolean | undefined;
  readonly isExpanded?: boolean | undefined;
}

export function estimateMarginaliaCardHeight(
  comment: EntityCommentRecord,
  replies: readonly EntityCommentRecord[] = [],
  options?: EstimateMarginaliaHeightOptions,
): number {
  const hasBoundThread = Boolean(options?.hasBoundThread ?? comment.bindingId);
  if (comment.status === COMMENT_STATUSES.byKey.Resolved && !options?.isExpanded) {
    return hasBoundThread ? 96 : 76;
  }
  if (!options) {
    return 124 + (comment.bodyMarkdown ? 44 : 24) + replies.length * 46;
  }
  const hasVisibleBody =
    Boolean(comment.bodyMarkdown) &&
    !(options.ignoreBoilerplateNote && isLegacyArtifactBoilerplateComment(comment));

  if (options.isExpanded === false) {
    const previewHeight = hasVisibleBody ? 34 : 0;
    const hasFooter = replies.length > 0 || options.hasReceipt || hasBoundThread;
    const footerHeight = hasFooter ? (hasBoundThread ? 22 : 18) : 0;
    return 52 + previewHeight + footerHeight;
  }

  const bodyHeight = hasVisibleBody
    ? Math.max(44, 18 + Math.ceil(comment.bodyMarkdown.length / 24) * 20)
    : options.hasReplyForm
      ? 24
      : 0;
  const repliesHeight = replies.reduce(
    (sum, r) => sum + Math.max(54, 34 + Math.ceil(r.bodyMarkdown.length / 22) * 18),
    0,
  );
  return (
    72 +
    bodyHeight +
    repliesHeight +
    (hasBoundThread ? 22 : 0) +
    (options.hasReplyForm ? 104 : 0) +
    (options.hasReceipt ? 28 : 0)
  );
}

export function formatThreadReceiptInfo(params: {
  readonly comment: EntityCommentRecord;
  readonly replies: readonly EntityCommentRecord[];
  readonly receipt?: MarginaliaDeliveryReceipt | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
}): MarginaliaReceiptSummary | null {
  const { comment, replies, receipt, bindings = [] } = params;
  if (receipt) {
    if (receipt.deliveryTarget === "unowned") return { kind: "unowned" };
    if (receipt.wakeStatus === "pending") return { kind: "queued" };
    return { kind: "woke", targetLabel: receipt.agentLabel || "Agent" };
  }

  const latestSent =
    [...replies].reverse().find((r) => r.sentToAgentAt !== null) ??
    (comment.sentToAgentAt !== null ? comment : undefined);
  if (!latestSent) return null;

  const bound = resolveCommentBinding(comment, bindings);
  if (bound) return { kind: "woke", targetLabel: bound.title || bound.adeKind };
  return { kind: "sent" };
}

export function formatCommentsReviewMarkdown(input: {
  readonly docTitle: string;
  readonly items: readonly {
    readonly comment: EntityCommentRecord;
    readonly replies: readonly EntityCommentRecord[];
  }[];
}): string {
  const lines: string[] = [
    `## ${translate("editor.reviewChecklistHeading", {
      title: input.docTitle.trim() || translate("common.untitled"),
    })}`,
    "",
  ];
  for (const { comment, replies } of input.items) {
    const quote = comment.anchor?.quote?.trim();
    const header = quote
      ? `> ${quote}`
      : `**${translate("editor.reviewChecklistWholeDocLabel")}**`;
    const statusSuffix =
      comment.status === COMMENT_STATUSES.byKey.Resolved ? ` ${translate("editor.reviewChecklistResolvedTag")}` : "";
    const note = comment.bodyMarkdown.trim();
    lines.push(`- [ ] ${header}${statusSuffix}${note ? ` — ${note}` : ""}`);
    for (const reply of replies) {
      if (reply.deletedAt !== null) continue;
      const author = reply.authorName.trim() || translate("reader.authorOwner");
      lines.push(
        `  - ${translate("editor.reviewChecklistReplyPrefix")} (${author}): ${reply.bodyMarkdown.trim()}`,
      );
    }
  }
  return lines.join("\n");
}

interface SourcedCommentMarkdownEntry {
  readonly comment: EntityCommentRecord;
  readonly targetTitle?: string | undefined;
}

function sanitizeSourcedHeadingSlug(rawSlug: string): string {
  return rawSlug
    .trim()
    .replace(/[\r\n|#\]]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function formatSourcedWikilinkReference(
  comment: EntityCommentRecord,
  targetTitle: string | undefined,
): string {
  const untitled = translate("common.untitled");
  const rawTitle = targetTitle?.trim() ?? "";
  const flattenedTitle = rawTitle
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (comment.targetType !== CORE_ENTITY_TYPES.byKey.Document) return flattenedTitle || untitled;
  const safeAlias = flattenedTitle.replace(/\]\]/g, "] ]");
  const safeSlug = comment.targetId.trim().replace(/[|\]]+/g, "-") || untitled;
  let baseLink: string;
  if (flattenedTitle.length === 0) {
    baseLink = formatDocumentWikilinkTarget({ title: "", slug: comment.targetId }, untitled);
  } else if (flattenedTitle.includes("#")) {
    // A literal `#` in the title must never be parsed as the heading separator: route it through
    // the same slug-target + display-alias fallback shape used by formatDocumentWikilinkTarget.
    baseLink = `[[${safeSlug}|${safeAlias}]]`;
  } else {
    baseLink = formatDocumentWikilinkTarget(
      { title: safeAlias, slug: comment.targetId },
      untitled,
    );
  }
  const headingSlug = sanitizeSourcedHeadingSlug(comment.anchor?.headingSlug ?? "");
  if (!headingSlug) return baseLink;
  const inner = baseLink.slice(2, -2);
  const pipeIndex = inner.indexOf("|");
  if (pipeIndex >= 0) {
    return `[[${inner.slice(0, pipeIndex)}#${headingSlug}|${inner.slice(pipeIndex + 1)}]]`;
  }
  return `[[${inner}#${headingSlug}]]`;
}

/**
 * Formats highlights as pure Markdown blockquotes with source backlinks
 * (`> quote ([[Title#slug]])`), keeping the quote and personal note visibly separate.
 */
export function formatCommentsSourcedMarkdown(input: {
  readonly items: readonly SourcedCommentMarkdownEntry[];
}): string {
  const blocks: string[] = [];
  for (const { comment, targetTitle } of input.items) {
    const reference = formatSourcedWikilinkReference(comment, targetTitle);
    const quote = comment.anchor?.quote?.trim() ?? "";
    const note = comment.bodyMarkdown.trim();
    const quoteLines = quote ? quote.replace(/\r\n?/g, "\n").split("\n") : [];
    const quoted = quoteLines.map((line) => (line.length > 0 ? `> ${line}` : ">")).join("\n");
    const lines: string[] = [quote ? `${quoted} (${reference})` : `— ${reference}`];
    if (note) lines.push("", note);
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n---\n\n");
}

export function readCommentMarkId(mark: Element | null): EntityCommentId | null {
  if (!mark) return null;
  const rawId =
    mark.getAttribute("data-comment-id")?.trim() ||
    mark.getAttribute("data-highlight-id")?.trim();
  return rawId ? asEntityCommentId(rawId) : null;
}

export function resolveClickedCommentMark(eventTarget: EventTarget | null): HTMLElement | null {
  if (!(eventTarget instanceof Element)) return null;
  if (eventTarget.closest('[data-inkade-ui-overlay="true"]')) return null;
  if (typeof window !== "undefined") {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return null;
  }
  const mark = eventTarget.closest("mark[data-comment-id], mark[data-highlight-id]");
  if (!(mark instanceof HTMLElement)) return null;
  return readCommentMarkId(mark) ? mark : null;
}
