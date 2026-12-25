import {
  clamp,
  CONTENT_TRUST_TIERS,
  countBpeTokens,
  formatContextPackEntityKey,
  truncateToTokenBudget,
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
 * (`"estimate"` calibrated against `cl100k_base`, or exact `"bpe"`) with one unified accounting
 * ruler (`countBpeTokens` + `truncateToTokenBudget`), producing a full per-entity breakdown.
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

type FittedCandidateBlock =
  | { readonly kind: "omit" }
  | {
      readonly kind: "include";
      readonly block: string;
      readonly tokens: number;
      readonly content: string;
      readonly itemTruncated: boolean;
      readonly status: ContextPackBreakdownItem["status"];
      readonly packTruncated: boolean;
    };

function tryFitCandidateBlock(params: {
  readonly candidate: AssembleContextPackCandidate;
  readonly isSummaryOnly: boolean;
  readonly budgetTokens: number;
  readonly usedTokens: number;
}): FittedCandidateBlock {
  const { candidate, isSummaryOnly, budgetTokens, usedTokens } = params;
  const sectionHeader = formatContextSectionHeader(candidate, { summaryOnly: isSummaryOnly });
  const sectionHeaderTokens = countBpeTokens(sectionHeader);
  const remaining = budgetTokens - usedTokens;
  if (remaining <= sectionHeaderTokens) return { kind: "omit" };

  const cleanBody = candidate.bodyText.trim();
  const fullBlock = `${sectionHeader}${cleanBody}\n\n`;
  const fullBlockTokens = countBpeTokens(fullBlock);
  if (usedTokens + fullBlockTokens <= budgetTokens) {
    return {
      kind: "include",
      block: fullBlock,
      tokens: fullBlockTokens,
      content: cleanBody,
      itemTruncated: false,
      status: isSummaryOnly ? "summary_only" : "included",
      packTruncated: false,
    };
  }

  const tightBlock = `${sectionHeader}${cleanBody}\n`;
  const tightTokens = countBpeTokens(tightBlock);
  if (usedTokens + tightTokens <= budgetTokens) {
    return {
      kind: "include",
      block: tightBlock,
      tokens: tightTokens,
      content: cleanBody,
      itemTruncated: true,
      status: "truncated",
      packTruncated: true,
    };
  }

  const bodyBudget = remaining - sectionHeaderTokens - 2;
  if (bodyBudget <= 0) return { kind: "omit" };
  let finalBody = truncateToTokenBudget(cleanBody, bodyBudget);
  if (!finalBody) return { kind: "omit" };
  finalBody = `${finalBody}\n…`;
  let block = `${sectionHeader}${finalBody}\n`;
  let tokens = countBpeTokens(block);
  if (usedTokens + tokens > budgetTokens) {
    const tighter = truncateToTokenBudget(finalBody, Math.max(0, bodyBudget - 2));
    if (!tighter) return { kind: "omit" };
    finalBody = tighter;
    block = `${sectionHeader}${finalBody}\n`;
    tokens = countBpeTokens(block);
    if (usedTokens + tokens > budgetTokens) return { kind: "omit" };
  }
  return {
    kind: "include",
    block,
    tokens,
    content: finalBody,
    itemTruncated: true,
    status: "truncated",
    packTruncated: true,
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

function buildContextPackHeader(pack: ContextPack, budgetTokens: number): string {
  const build = (name: string, slug: string, description: string): string =>
    [
      `# Context Pack: ${name}`,
      `URI: inkade://pack/${slug}`,
      ...(description ? [description] : []),
      "",
    ].join("\n");
  const full = build(pack.name, pack.slug, pack.description);
  if (countBpeTokens(full) <= budgetTokens) return full;

  if (pack.description) {
    const base = build(pack.name, pack.slug, "");
    const baseTokens = countBpeTokens(base);
    if (baseTokens < budgetTokens) {
      let descBudget = budgetTokens - baseTokens;
      let fitted = truncateToTokenBudget(pack.description, descBudget);
      let header = build(pack.name, pack.slug, fitted);
      while (fitted && countBpeTokens(header) > budgetTokens) {
        descBudget -= 1;
        if (descBudget <= 0) {
          fitted = "";
          break;
        }
        fitted = truncateToTokenBudget(pack.description, descBudget);
        header = build(pack.name, pack.slug, fitted);
      }
      if (countBpeTokens(header) <= budgetTokens) return header;
    }
  }

  const baseNoName = build("", pack.slug, "");
  const baseNoNameTokens = countBpeTokens(baseNoName);
  if (baseNoNameTokens < budgetTokens) {
    let nameBudget = budgetTokens - baseNoNameTokens;
    let fitted = truncateToTokenBudget(pack.name, nameBudget);
    let header = build(fitted, pack.slug, "");
    while (fitted && countBpeTokens(header) > budgetTokens) {
      nameBudget -= 1;
      if (nameBudget <= 0) {
        fitted = "";
        break;
      }
      fitted = truncateToTokenBudget(pack.name, nameBudget);
      header = build(fitted, pack.slug, "");
    }
    if (countBpeTokens(header) <= budgetTokens) return header;
  }

  return truncateToTokenBudget(baseNoName, budgetTokens);
}

export function assembleContextPack(options: {
  readonly pack: ContextPack;
  readonly candidates: readonly AssembleContextPackCandidate[];
  readonly maxTokensOverride?: number | undefined;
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

  const headerText = buildContextPackHeader(options.pack, budgetTokens);
  let usedTokens = countBpeTokens(headerText);

  const items: ContextPackItem[] = [];
  const breakdown: ContextPackBreakdownItem[] = [];
  const itemBlockLengths: number[] = [];
  const itemBreakdownIndices: number[] = [];
  const markdownBlocks: string[] = [headerText];
  let truncated = false;
  let omittedCount = 0;

  for (const candidate of sorted) {
    const { isPinned, isSummaryOnly, exclusionReason, baseReason } = resolveCandidateFlags(
      candidate,
      pinnedKeySet,
      summaryOnlyKeySet,
      excludedKeySet,
    );
    if (exclusionReason) {
      pushBreakdownEntry(breakdown, candidate, 0, exclusionReason, exclusionReason);
      continue;
    }

    const fitted = tryFitCandidateBlock({ candidate, isSummaryOnly, budgetTokens, usedTokens });
    if (fitted.kind === "omit") {
      omittedCount += 1;
      truncated = true;
      pushBreakdownEntry(breakdown, candidate, 0, "truncated_budget", "truncated");
      continue;
    }

    usedTokens += fitted.tokens;
    markdownBlocks.push(fitted.block);
    itemBlockLengths.push(fitted.block.length);
    items.push(
      buildContextPackItem(candidate, isPinned, fitted.itemTruncated, fitted.tokens, fitted.content),
    );
    const breakdownIndex = breakdown.length;
    pushBreakdownEntry(breakdown, candidate, fitted.tokens, baseReason, fitted.status);
    itemBreakdownIndices.push(breakdownIndex);
    if (fitted.packTruncated) truncated = true;
  }

  let renderedMarkdown = markdownBlocks.join("");
  let totalTokens = countBpeTokens(renderedMarkdown);

  // Boundary tokenization can differ by a token from the per-block sum; drop the trailing
  // block(s) fail-closed so the assembled pack never exceeds its budget.
  while (totalTokens > budgetTokens && items.length > 0) {
    items.pop();
    markdownBlocks.pop();
    itemBlockLengths.pop();
    const droppedBreakdownIndex = itemBreakdownIndices.pop();
    if (droppedBreakdownIndex !== undefined) {
      const entry = breakdown[droppedBreakdownIndex];
      if (entry) {
        breakdown[droppedBreakdownIndex] = {
          ...entry,
          tokens: 0,
          inclusionReason: "truncated_budget",
          status: "truncated",
        };
      }
    }
    omittedCount += 1;
    truncated = true;
    renderedMarkdown = markdownBlocks.join("");
    totalTokens = countBpeTokens(renderedMarkdown);
  }

  // Guarantee `sum(items[].tokens) <= totalTokens` even when header rounding or cross-block
  // tokenization compresses the whole below the sum of per-block counts.
  const sumItemTokens = items.reduce((sum, item) => sum + item.tokens, 0);
  if (sumItemTokens > totalTokens) {
    let offset = headerText.length;
    let prevPrefixTokens = countBpeTokens(headerText);
    for (let i = 0; i < items.length; i += 1) {
      offset += itemBlockLengths[i] ?? 0;
      const prefixTokens = countBpeTokens(renderedMarkdown.slice(0, offset));
      const delta = Math.max(0, prefixTokens - prevPrefixTokens);
      prevPrefixTokens = prefixTokens;
      const item = items[i];
      if (item) {
        items[i] = { ...item, tokens: delta };
        const breakdownIndex = itemBreakdownIndices[i];
        if (breakdownIndex !== undefined) {
          const entry = breakdown[breakdownIndex];
          if (entry) breakdown[breakdownIndex] = { ...entry, tokens: delta };
        }
      }
    }
  }

  const truncatedCount = breakdown.filter((b) => b.status === "truncated").length;

  return {
    pack: options.pack,
    uri: `inkade://pack/${options.pack.slug}`,
    totalTokens,
    budgetTokens,
    truncated,
    omittedCount,
    truncatedCount,
    breakdown,
    items,
    renderedMarkdown,
  };
}
