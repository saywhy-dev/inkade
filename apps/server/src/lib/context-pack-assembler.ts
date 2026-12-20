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
 * then most recently updated, packing strictly within `maxTokens` BPE tokens and producing a full
 * per-entity breakdown.
 */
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
    const aKey = formatContextPackEntityKey(a.target);
    const bKey = formatContextPackEntityKey(b.target);
    const aPinned = Boolean(a.explicitPinned || pinnedKeySet.has(aKey) || a.pinned);
    const bPinned = Boolean(b.explicitPinned || pinnedKeySet.has(bKey) || b.pinned);
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    if (a.hop !== b.hop) return a.hop - b.hop;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  const headerLines = [
    `# Context Pack: ${options.pack.name}`,
    `URI: inkade://pack/${options.pack.slug}`,
    ...(options.pack.description ? [options.pack.description] : []),
    "",
  ];
  const headerText = headerLines.join("\n");
  let usedTokens = countBpeTokens(headerText);

  const items: ContextPackItem[] = [];
  const breakdown: ContextPackBreakdownItem[] = [];
  const markdownBlocks: string[] = [headerText];
  let truncated = false;
  let omittedCount = 0;

  for (const candidate of sorted) {
    const entityKey = formatContextPackEntityKey(candidate.target);
    const isPinned = Boolean(candidate.explicitPinned || pinnedKeySet.has(entityKey) || candidate.pinned);
    const exclusionReason =
      candidate.exclusionReason ??
      (candidate.excluded || excludedKeySet.has(entityKey) ? "excluded" : undefined);
    const isSummaryOnly = Boolean(candidate.summaryOnly || summaryOnlyKeySet.has(entityKey));
    const trustTier = candidate.trustTier;

    if (exclusionReason) {
      breakdown.push({
        target: candidate.target,
        title: candidate.title,
        ...(candidate.kind !== undefined ? { kind: candidate.kind } : {}),
        spaceId: candidate.spaceId,
        tokens: 0,
        trustTier,
        hop: candidate.hop,
        ...(candidate.viaLinkId ? { viaLinkId: candidate.viaLinkId } : {}),
        inclusionReason: exclusionReason,
        status: exclusionReason,
      });
      continue;
    }

    const baseReason = isSummaryOnly
      ? "summary_only"
      : isPinned
        ? "pinned"
        : candidate.hop === 1
          ? "link_hop"
          : "rule";

    const sectionHeader = formatContextSectionHeader(candidate, { summaryOnly: isSummaryOnly });
    const sectionHeaderTokens = countBpeTokens(sectionHeader);
    const remaining = budgetTokens - usedTokens;

    if (remaining <= sectionHeaderTokens + 24) {
      omittedCount += 1;
      truncated = true;
      breakdown.push({
        target: candidate.target,
        title: candidate.title,
        ...(candidate.kind !== undefined ? { kind: candidate.kind } : {}),
        spaceId: candidate.spaceId,
        tokens: 0,
        trustTier,
        hop: candidate.hop,
        ...(candidate.viaLinkId ? { viaLinkId: candidate.viaLinkId } : {}),
        inclusionReason: "truncated_budget",
        status: "truncated",
      });
      continue;
    }

    const cleanBody = candidate.bodyText.trim();
    const bodyBudget = remaining - sectionHeaderTokens - 2;
    const rawBodyTokens = countBpeTokens(cleanBody);

    let finalBody = cleanBody;
    let docTruncated = false;
    if (rawBodyTokens > bodyBudget) {
      finalBody = truncateToTokenBudget(cleanBody, Math.max(16, bodyBudget - 4));
      if (finalBody) {
        finalBody = `${finalBody}\n…`;
      }
      docTruncated = true;
      truncated = true;
    }

    const block = `${sectionHeader}${finalBody}\n\n`;
    const blockTokens = countBpeTokens(block);
    if (usedTokens + blockTokens > budgetTokens) {
      const tighter = truncateToTokenBudget(
        finalBody,
        Math.max(8, budgetTokens - usedTokens - sectionHeaderTokens - 6),
      );
      if (!tighter) {
        omittedCount += 1;
        truncated = true;
        breakdown.push({
          target: candidate.target,
          title: candidate.title,
          ...(candidate.kind !== undefined ? { kind: candidate.kind } : {}),
          spaceId: candidate.spaceId,
          tokens: 0,
          trustTier,
          hop: candidate.hop,
          ...(candidate.viaLinkId ? { viaLinkId: candidate.viaLinkId } : {}),
          inclusionReason: "truncated_budget",
          status: "truncated",
        });
        continue;
      }
      const safeBlock = `${sectionHeader}${tighter}\n`;
      const safeTokens = countBpeTokens(safeBlock);
      if (usedTokens + safeTokens > budgetTokens) {
        omittedCount += 1;
        truncated = true;
        breakdown.push({
          target: candidate.target,
          title: candidate.title,
          ...(candidate.kind !== undefined ? { kind: candidate.kind } : {}),
          spaceId: candidate.spaceId,
          tokens: 0,
          trustTier,
          hop: candidate.hop,
          ...(candidate.viaLinkId ? { viaLinkId: candidate.viaLinkId } : {}),
          inclusionReason: "truncated_budget",
          status: "truncated",
        });
        continue;
      }
      usedTokens += safeTokens;
      markdownBlocks.push(safeBlock);
      items.push({
        target: candidate.target,
        title: candidate.title,
        ...(candidate.kind !== undefined ? { kind: candidate.kind } : {}),
        spaceId: candidate.spaceId,
        updatedAt: candidate.updatedAt,
        pinned: isPinned,
        truncated: true,
        tokens: safeTokens,
        content: tighter,
        trustTier,
        hop: candidate.hop,
        ...(candidate.viaLinkId ? { viaLinkId: candidate.viaLinkId } : {}),
      });
      breakdown.push({
        target: candidate.target,
        title: candidate.title,
        ...(candidate.kind !== undefined ? { kind: candidate.kind } : {}),
        spaceId: candidate.spaceId,
        tokens: safeTokens,
        trustTier,
        hop: candidate.hop,
        ...(candidate.viaLinkId ? { viaLinkId: candidate.viaLinkId } : {}),
        inclusionReason: baseReason,
        status: "truncated",
      });
      truncated = true;
      continue;
    }

    usedTokens += blockTokens;
    markdownBlocks.push(block);
    items.push({
      target: candidate.target,
      title: candidate.title,
      ...(candidate.kind !== undefined ? { kind: candidate.kind } : {}),
      spaceId: candidate.spaceId,
      updatedAt: candidate.updatedAt,
      pinned: isPinned,
      truncated: docTruncated,
      tokens: blockTokens,
      content: finalBody,
      trustTier,
      hop: candidate.hop,
      ...(candidate.viaLinkId ? { viaLinkId: candidate.viaLinkId } : {}),
    });
    breakdown.push({
      target: candidate.target,
      title: candidate.title,
      ...(candidate.kind !== undefined ? { kind: candidate.kind } : {}),
      spaceId: candidate.spaceId,
      tokens: blockTokens,
      trustTier,
      hop: candidate.hop,
      ...(candidate.viaLinkId ? { viaLinkId: candidate.viaLinkId } : {}),
      inclusionReason: baseReason,
      status: docTruncated ? "truncated" : isSummaryOnly ? "summary_only" : "included",
    });
  }

  const renderedMarkdown = markdownBlocks.join("");
  const totalTokens = countBpeTokens(renderedMarkdown);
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
