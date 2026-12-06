import {
  matchHighlightAnchor,
  type AdeThreadBinding,
  type AnchorMatchResult,
  type AnchorSpec,
  type DocumentHighlight,
  type HighlightColor,
  type HighlightComment,
  type HighlightStatus,
  type HighlightWakeDeliveryTarget,
} from "@inkade/core";
import { HIGHLIGHT_COLOR_SPEC_MAP } from "../markdown/block-specs.ts";

export { matchHighlightAnchor, type AnchorMatchResult, type AnchorSpec };

export type MarginaliaStatusFilter = HighlightStatus | "all";

export interface MarginaliaDeliveryReceipt {
  readonly deliveryTarget: HighlightWakeDeliveryTarget;
  readonly wakeStatus?: string | undefined;
  readonly agentLabel?: string | undefined;
}

export interface MarginaliaReceiptSummary {
  readonly kind: "woke" | "queued" | "unowned" | "sent";
  readonly targetLabel?: string | undefined;
}

export function filterMarginaliaHighlights(
  highlights: readonly DocumentHighlight[],
  filter: MarginaliaStatusFilter,
): readonly DocumentHighlight[] {
  if (filter === "all") return highlights;
  return highlights.filter((hl) => hl.status === filter);
}

export function resolveHighlightBinding(
  highlight: DocumentHighlight,
  bindings: readonly AdeThreadBinding[],
): AdeThreadBinding | null {
  if (highlight.bindingId) {
    const direct = bindings.find((b) => b.id === highlight.bindingId && b.status !== "archived");
    if (direct) return direct;
  }
  return (
    bindings.find((b) => b.status === "running") ??
    bindings.find((b) => b.status === "waiting_input") ??
    bindings.find((b) => b.status === "queued") ??
    null
  );
}

export function formatCompactWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.length <= 34) return trimmed;
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length <= 3) return trimmed;
  return `…/${parts.slice(-3).join("/")}`;
}

export function isLegacyArtifactBoilerplateNote(highlight: DocumentHighlight): boolean {
  return Boolean(
    highlight.prefixContext?.startsWith("inkade-artifact:") &&
      highlight.noteMarkdown.startsWith("Interactive artifact comment thread"),
  );
}

export interface EstimateMarginaliaHeightOptions {
  readonly hasReplyForm?: boolean | undefined;
  readonly hasReceipt?: boolean | undefined;
  readonly ignoreBoilerplateNote?: boolean | undefined;
}

export function estimateMarginaliaCardHeight(
  highlight: DocumentHighlight,
  comments: readonly HighlightComment[] = [],
  options?: EstimateMarginaliaHeightOptions,
): number {
  if (highlight.status === "resolved") return 76;
  if (!options) {
    return 124 + (highlight.noteMarkdown ? 44 : 24) + comments.length * 46;
  }
  const hasVisibleNote =
    Boolean(highlight.noteMarkdown) &&
    !(options.ignoreBoilerplateNote && isLegacyArtifactBoilerplateNote(highlight));
  const noteHeight = hasVisibleNote
    ? Math.max(44, 18 + Math.ceil(highlight.noteMarkdown.length / 24) * 20)
    : options.hasReplyForm
      ? 24
      : 0;
  const commentsHeight = comments.reduce(
    (sum, c) => sum + Math.max(54, 34 + Math.ceil(c.bodyMarkdown.length / 22) * 18),
    0,
  );
  return 72 + noteHeight + commentsHeight + (options.hasReplyForm ? 104 : 0) + (options.hasReceipt ? 28 : 0);
}

export function formatThreadReceiptInfo(params: {
  readonly highlight: DocumentHighlight;
  readonly comments: readonly HighlightComment[];
  readonly receipt?: MarginaliaDeliveryReceipt | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
}): MarginaliaReceiptSummary | null {
  const { highlight, comments, receipt, bindings = [] } = params;
  if (receipt) {
    if (receipt.deliveryTarget === "unowned") return { kind: "unowned" };
    if (receipt.wakeStatus === "pending") return { kind: "queued" };
    return { kind: "woke", targetLabel: receipt.agentLabel || "Agent" };
  }

  const latestSent = [...comments].reverse().find((c) => c.sentToAgentAt !== null);
  if (!latestSent) return null;

  const bound = resolveHighlightBinding(highlight, bindings);
  if (bound) return { kind: "woke", targetLabel: bound.title || bound.adeKind };
  return { kind: "sent" };
}

export interface MarginaliaLayoutItem {
  readonly id: string;
  readonly idealTop: number;
  readonly estimatedHeight: number;
}

export interface MarginaliaPositionedItem extends MarginaliaLayoutItem {
  readonly top: number;
}

/**
 * Collision-free vertical layout solver for right-rail marginalia cards.
 * Guarantees a minimum `gap` px between adjacent cards while staying as close as possible to `idealTop`.
 */
export function resolveMarginaliaCollisions(
  items: readonly MarginaliaLayoutItem[],
  gap = 12,
): MarginaliaPositionedItem[] {
  const sorted = [...items].sort((a, b) => a.idealTop - b.idealTop);
  const placed: MarginaliaPositionedItem[] = [];
  let cursorBottom = 0;
  for (const item of sorted) {
    const top = Math.max(0, item.idealTop, cursorBottom);
    placed.push({ ...item, top });
    cursorBottom = top + Math.max(48, item.estimatedHeight) + gap;
  }
  return placed;
}

export const HIGHLIGHT_COLOR_SWATCHES: Readonly<
  Record<HighlightColor, { readonly dotClass: string; readonly borderClass: string }>
> = {
  amber: {
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.amber.dotClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.amber.borderClass,
  },
  emerald: {
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.emerald.dotClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.emerald.borderClass,
  },
  blue: {
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.blue.dotClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.blue.borderClass,
  },
  rose: {
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.rose.dotClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.rose.borderClass,
  },
};

export interface MarginaliaAnchorPosition {
  readonly kind: "highlight" | "binding";
  readonly id: string;
  readonly top: number;
}

export interface AnchoredMarginaliaCardItem {
  readonly id: string;
  readonly kind: "highlight" | "binding";
  readonly idealTop: number;
  readonly estimatedHeight: number;
  readonly highlight?: DocumentHighlight;
  readonly binding?: AdeThreadBinding;
}

export function computeMarginaliaLayout(params: {
  readonly filteredHighlights: readonly DocumentHighlight[];
  readonly anchoredBindings: readonly AdeThreadBinding[];
  readonly anchorPositions: readonly MarginaliaAnchorPosition[];
  readonly commentsByHighlightId: Readonly<Record<string, readonly HighlightComment[]>>;
  readonly measuredHeights: Readonly<Record<string, number>>;
  readonly hasReplyForm: boolean;
  readonly deliveryReceipts: Readonly<Record<string, MarginaliaDeliveryReceipt>>;
  readonly bindings: readonly AdeThreadBinding[];
}) {
  const posMap = new Map<string, number>();
  for (const pos of params.anchorPositions) posMap.set(`${pos.kind}:${pos.id}`, pos.top);
  const rawItems: AnchoredMarginaliaCardItem[] = [];
  const orphanHighlights: DocumentHighlight[] = [];

  for (const hl of params.filteredHighlights) {
    const top = posMap.get(`highlight:${hl.id}`);
    if (top === undefined) {
      orphanHighlights.push(hl);
      continue;
    }
    const comments = params.commentsByHighlightId[hl.id] ?? [];
    const receipt = formatThreadReceiptInfo({
      highlight: hl,
      comments,
      receipt: params.deliveryReceipts[hl.id],
      bindings: params.bindings,
    });
    const cardKey = `highlight:${hl.id}`;
    const baseEstimated = estimateMarginaliaCardHeight(hl, comments, {
      hasReplyForm: params.hasReplyForm,
      hasReceipt: Boolean(receipt),
      ignoreBoilerplateNote: true,
    });
    rawItems.push({
      id: cardKey,
      kind: "highlight",
      idealTop: top,
      estimatedHeight: Math.max(baseEstimated, params.measuredHeights[cardKey] ?? 0),
      highlight: hl,
    });
  }

  for (const b of params.anchoredBindings) {
    const top = posMap.get(`binding:${b.id}`);
    if (top === undefined) continue;
    const cardKey = `binding:${b.id}`;
    rawItems.push({
      id: cardKey,
      kind: "binding",
      idealTop: top,
      estimatedHeight: Math.max(96, params.measuredHeights[cardKey] ?? 0),
      binding: b,
    });
  }

  const laidOut = resolveMarginaliaCollisions(rawItems, 12);
  const byId = new Map(rawItems.map((item) => [item.id, item]));
  return {
    anchoredCards: laidOut.map((pos) => ({ ...pos, item: byId.get(pos.id)! })),
    orphanHighlights,
  };
}
