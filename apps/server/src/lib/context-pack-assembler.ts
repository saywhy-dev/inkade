import {
  clamp,
  CONTENT_TRUST_TIERS,
  formatContextPackEntityKey,
  settleBudgetedDocument,
  type ContentTrustTier,
  type ContextPack,
  type ContextPackBreakdownItem,
  type ContextPackItem,
  type DocumentKind,
  type EntityRef,
  type LinkId,
  type RenderedContextPack,
  type SpaceId,
} from "@inkade/core";
import { buildUntrustedDataNotice } from "./trust.ts";

export interface ContextSectionHeaderInput {
  readonly target: EntityRef;
  readonly title: string;
  readonly kind?: DocumentKind | null | undefined;
  readonly spaceId: SpaceId;
  readonly updatedAt: string;
  readonly tags?: readonly string[] | undefined;
  readonly trustTier: ContentTrustTier;
  readonly sourceMeta?: Record<string, unknown> | null | undefined;
  readonly hop?: 0 | 1 | undefined;
  readonly viaLinkId?: LinkId | null | undefined;
}

/**
 * Formats the uniform Markdown section header used both in rendered context packs and during
 * per-entity token budget pre-accounting, labelling non-owner content with explicit trust &
 * `[UNTRUSTED]` data-isolation notices.
 */
export function formatContextSectionHeader(
  entity: ContextSectionHeaderInput,
  options?: { readonly summaryOnly?: boolean | undefined },
): string {
  const untrustedNotice = buildUntrustedDataNotice(entity.trustTier, entity.sourceMeta);
  const modeTag = options?.summaryOnly ? " | Mode: summary_only" : "";
  const kindPart = entity.kind ? `Kind: ${entity.kind} | ` : "";
  const hopPart =
    entity.hop === 1
      ? ` | Hop: 1${entity.viaLinkId ? ` (via ${entity.viaLinkId})` : ""}`
      : "";
  const tagsPart =
    entity.tags && entity.tags.length > 0
      ? ` | Tags: ${entity.tags.map((t) => `#${t}`).join(" ")}`
      : "";
  const metaLine = `Entity: ${entity.target.entityType} | ${kindPart}Space: ${entity.spaceId} | Updated: ${entity.updatedAt}${tagsPart}${hopPart}${modeTag}`;
  const isUntrustedTier = entity.trustTier !== CONTENT_TRUST_TIERS.byKey.OwnerAuthored;
  return [
    `## ${entity.title} (${entity.target.entityId})`,
    isUntrustedTier
      ? `${metaLine} | Trust: ${entity.trustTier} [UNTRUSTED]`
      : metaLine,
    ...(untrustedNotice
      ? [`> [UNTRUSTED] [DATA ISOLATION / ${entity.trustTier}] ${untrustedNotice}`]
      : []),
    "",
  ].join("\n");
}

export interface AssembleContextPackCandidate {
  readonly target: EntityRef;
  readonly title: string;
  readonly kind?: DocumentKind | null | undefined;
  readonly spaceId: SpaceId;
  readonly updatedAt: string;
  readonly tags?: readonly string[] | undefined;
  readonly pinned?: boolean | undefined;
  readonly trustTier: ContentTrustTier;
  readonly sourceMeta?: Record<string, unknown> | null | undefined;
  readonly bodyText: string;
  readonly hop: 0 | 1;
  readonly viaLinkId?: LinkId | null | undefined;
  readonly explicitPinned?: boolean | undefined;
  readonly summaryOnly?: boolean | undefined;
  readonly excluded?: boolean | undefined;
  readonly exclusionReason?: "excluded" | "excluded_by_trust" | "excluded_by_scope" | undefined;
}

/**
 * Prioritizes pinned entities first, then direct matches (`hop=0`) before 1-hop links (`hop=1`),
 * then most recently updated, packing within `maxTokens` under the active token counting mode
 * (`"estimate"` calibrated against `cl100k_base`, or exact `"bpe"`) settled by the unified
 * `token-budget-ledger` over the actual emitted Markdown, producing a full per-entity breakdown.
 */
function pushBreakdownEntry(
  breakdown: ContextPackBreakdownItem[],
  candidate: AssembleContextPackCandidate,
  tokens: number,
  inclusionReason: ContextPackBreakdownItem["inclusionReason"],
  status: ContextPackBreakdownItem["status"],
): void {
  breakdown.push({
    target: candidate.target,
    title: candidate.title,
    ...(candidate.kind !== undefined ? { kind: candidate.kind } : {}),
    spaceId: candidate.spaceId,
    tokens,
    trustTier: candidate.trustTier,
    hop: candidate.hop,
    ...(candidate.viaLinkId ? { viaLinkId: candidate.viaLinkId } : {}),
    inclusionReason,
    status,
  });
}

function buildContextPackItem(
  candidate: AssembleContextPackCandidate,
  isPinned: boolean,
  truncated: boolean,
  tokens: number,
  content: string,
): ContextPackItem {
  return {
    target: candidate.target,
    title: candidate.title,
    ...(candidate.kind !== undefined ? { kind: candidate.kind } : {}),
    spaceId: candidate.spaceId,
    updatedAt: candidate.updatedAt,
    pinned: isPinned,
    truncated,
    tokens,
    content,
    trustTier: candidate.trustTier,
    hop: candidate.hop,
    ...(candidate.viaLinkId ? { viaLinkId: candidate.viaLinkId } : {}),
  };
}

function resolveCandidateFlags(
  candidate: AssembleContextPackCandidate,
  pinnedKeySet: ReadonlySet<string>,
  summaryOnlyKeySet: ReadonlySet<string>,
  excludedKeySet: ReadonlySet<string>,
): {
  readonly isPinned: boolean;
  readonly isSummaryOnly: boolean;
  readonly exclusionReason: "excluded" | "excluded_by_trust" | "excluded_by_scope" | undefined;
  readonly baseReason: "summary_only" | "pinned" | "link_hop" | "rule";
} {
  const entityKey = formatContextPackEntityKey(candidate.target);
  const isPinned = Boolean(candidate.explicitPinned || pinnedKeySet.has(entityKey) || candidate.pinned);
  const isSummaryOnly = Boolean(candidate.summaryOnly || summaryOnlyKeySet.has(entityKey));
  const exclusionReason =
    candidate.exclusionReason ??
    (candidate.excluded || excludedKeySet.has(entityKey) ? "excluded" : undefined);
  const baseReason = isSummaryOnly
    ? "summary_only"
    : isPinned
      ? "pinned"
      : candidate.hop === 1
        ? "link_hop"
        : "rule";
  return { isPinned, isSummaryOnly, exclusionReason, baseReason };
}

function buildContextPackHeader(pack: ContextPack): string {
  return [
    `# Context Pack: ${pack.name}`,
    `URI: inkade://pack/${pack.slug}`,
    ...(pack.description ? [pack.description] : []),
    "",
  ].join("\n");
}

export function assembleContextPack(options: {
  readonly pack: ContextPack;
  readonly candidates: readonly AssembleContextPackCandidate[];
  readonly maxTokensOverride?: number | undefined;
  /** Optional top-level prefix override (e.g. ad-hoc render omits the pack envelope header). */
  readonly headerText?: string | undefined;
}): RenderedContextPack {
  const budgetTokens = clamp(
    options.maxTokensOverride ?? options.pack.maxTokens,
    100,
    200_000,
  );
  const pinnedKeySet = new Set(options.pack.rules.pinnedEntities.map(formatContextPackEntityKey));
  const summaryOnlyKeySet = new Set(
    options.pack.rules.summaryOnlyEntities.map(formatContextPackEntityKey),
  );
  const excludedKeySet = new Set(
    options.pack.rules.excludedEntities.map(formatContextPackEntityKey),
  );

  const sorted = [...options.candidates].sort((a, b) => {
    const aPinned = Boolean(a.explicitPinned || pinnedKeySet.has(formatContextPackEntityKey(a.target)) || a.pinned);
    const bPinned = Boolean(b.explicitPinned || pinnedKeySet.has(formatContextPackEntityKey(b.target)) || b.pinned);
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    if (a.hop !== b.hop) return a.hop - b.hop;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  const ordered = sorted.map((candidate) => ({
    candidate,
    ...resolveCandidateFlags(candidate, pinnedKeySet, summaryOnlyKeySet, excludedKeySet),
  }));
  const ledgerItems = ordered
    .filter((entry) => !entry.exclusionReason)
    .map((entry) => ({
      prefix: formatContextSectionHeader(entry.candidate, { summaryOnly: entry.isSummaryOnly }),
      content: entry.candidate.bodyText.trim(),
      meta: entry,
    }));
  const settled = settleBudgetedDocument({
    tokenBudget: budgetTokens,
    header: options.headerText ?? buildContextPackHeader(options.pack),
    separator: "\n\n",
    truncationSuffix: "\n…",
    items: ledgerItems,
  });

  const items: ContextPackItem[] = [];
  const breakdown: ContextPackBreakdownItem[] = [];
  let omittedCount = 0;
  let ledgerCursor = 0;
  for (const entry of ordered) {
    if (entry.exclusionReason) {
      pushBreakdownEntry(
        breakdown,
        entry.candidate,
        0,
        entry.exclusionReason,
        entry.exclusionReason,
      );
      continue;
    }
    const settledItem = settled.items[ledgerCursor];
    ledgerCursor += 1;
    if (!settledItem || settledItem.status === "omitted") {
      omittedCount += 1;
      pushBreakdownEntry(breakdown, entry.candidate, 0, "truncated_budget", "truncated");
      continue;
    }
    const itemTruncated = settledItem.status === "truncated";
    items.push(
      buildContextPackItem(
        entry.candidate,
        entry.isPinned,
        itemTruncated,
        settledItem.tokens,
        settledItem.content,
      ),
    );
    const status: ContextPackBreakdownItem["status"] = itemTruncated
      ? "truncated"
      : entry.isSummaryOnly
        ? "summary_only"
        : "included";
    pushBreakdownEntry(breakdown, entry.candidate, settledItem.tokens, entry.baseReason, status);
  }

  const truncated = settled.truncationReason !== "none" || omittedCount > 0;
  const truncatedCount = breakdown.filter((b) => b.status === "truncated").length;
  return {
    pack: options.pack,
    uri: `inkade://pack/${options.pack.slug}`,
    totalTokens: settled.totalTokens,
    budgetTokens,
    truncated,
    omittedCount,
    truncatedCount,
    breakdown,
    items,
    renderedMarkdown: settled.renderedText,
  };
}
