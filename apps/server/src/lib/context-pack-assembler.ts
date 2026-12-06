import {
  clamp,
  countBpeTokens,
  truncateToTokenBudget,
  type ContextPack,
  type ContextPackDocBreakdownItem,
  type ContextPackDocItem,
  type DocumentRecord,
  type RenderedContextPack,
  type TrustClassifiableDocument,
} from "@inkade/core";
import { buildUntrustedDataNotice, deriveDocumentTrustTier } from "./trust.ts";

/**
 * Formats the uniform Markdown section header used both in rendered context packs and during
 * per-document token budget pre-accounting.
 */
export function formatContextSectionHeader(
  doc: Pick<DocumentRecord, "id" | "title" | "kind" | "spaceId" | "updatedAt" | "tags" | "sourceMeta"> &
    TrustClassifiableDocument,
  options?: { readonly summaryOnly?: boolean | undefined },
): string {
  const trustTier = deriveDocumentTrustTier(doc);
  const untrustedNotice = buildUntrustedDataNotice(trustTier, doc.sourceMeta);
  const modeTag = options?.summaryOnly ? " | Mode: summary_only" : "";
  const metaLine = `Kind: ${doc.kind} | Space: ${doc.spaceId} | Updated: ${doc.updatedAt}${doc.tags.length > 0 ? ` | Tags: ${doc.tags.map((t) => `#${t}`).join(" ")}` : ""}${modeTag}`;
  return [
    `## ${doc.title} (${doc.id})`,
    trustTier === "owner_authored" ? metaLine : `${metaLine} | Trust: ${trustTier}`,
    ...(untrustedNotice ? [`> [DATA ISOLATION / ${trustTier}] ${untrustedNotice}`] : []),
    "",
  ].join("\n");
}

export interface AssembleContextPackCandidate {
  readonly doc: DocumentRecord;
  readonly bodyText: string;
  readonly explicitPinned?: boolean | undefined;
  readonly summaryOnly?: boolean | undefined;
  readonly excluded?: boolean | undefined;
}

/**
 * Prioritizes pinned documents first, then most recently updated, and packs them
 * strictly within `maxTokens` BPE tokens using `gpt-tokenizer`, returning a full
 * per-document transparent breakdown (included / summary_only / truncated / excluded).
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
  const pinnedIdSet = new Set(options.pack.rules.pinnedDocIds ?? []);
  const summaryOnlySet = new Set(options.pack.rules.summaryOnlyDocIds ?? []);
  const excludedSet = new Set(options.pack.rules.excludedDocIds ?? []);

  const sorted = [...options.candidates].sort((a, b) => {
    const aPinned = Boolean(a.explicitPinned || pinnedIdSet.has(a.doc.id) || a.doc.pinned);
    const bPinned = Boolean(b.explicitPinned || pinnedIdSet.has(b.doc.id) || b.doc.pinned);
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    return b.doc.updatedAt.localeCompare(a.doc.updatedAt);
  });

  const headerLines = [
    `# Context Pack: ${options.pack.name}`,
    `URI: inkade://pack/${options.pack.slug}`,
    ...(options.pack.description ? [options.pack.description] : []),
    "",
  ];
  const headerText = headerLines.join("\n");
  let usedTokens = countBpeTokens(headerText);

  const items: ContextPackDocItem[] = [];
  const breakdown: ContextPackDocBreakdownItem[] = [];
  const markdownBlocks: string[] = [headerText];
  let truncated = false;
  let omittedCount = 0;

  for (const candidate of sorted) {
    const { doc, bodyText } = candidate;
    const isPinned = Boolean(candidate.explicitPinned || pinnedIdSet.has(doc.id) || doc.pinned);
    const isExcluded = Boolean(candidate.excluded || excludedSet.has(doc.id));
    const isSummaryOnly = Boolean(candidate.summaryOnly || summaryOnlySet.has(doc.id));
    const trustTier = deriveDocumentTrustTier(doc);

    if (isExcluded) {
      breakdown.push({
        docId: doc.id,
        title: doc.title,
        kind: doc.kind,
        spaceId: doc.spaceId,
        tokens: 0,
        trustTier,
        inclusionReason: "excluded",
        status: "excluded",
      });
      continue;
    }

    const sectionHeader = formatContextSectionHeader(doc, { summaryOnly: isSummaryOnly });
    const sectionHeaderTokens = countBpeTokens(sectionHeader);
    const remaining = budgetTokens - usedTokens;

    if (remaining <= sectionHeaderTokens + 24) {
      omittedCount += 1;
      truncated = true;
      breakdown.push({
        docId: doc.id,
        title: doc.title,
        kind: doc.kind,
        spaceId: doc.spaceId,
        tokens: 0,
        trustTier,
        inclusionReason: "truncated_budget",
        status: "truncated",
      });
      continue;
    }

    const cleanBody = bodyText.trim();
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
          docId: doc.id,
          title: doc.title,
          kind: doc.kind,
          spaceId: doc.spaceId,
          tokens: 0,
          trustTier,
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
          docId: doc.id,
          title: doc.title,
          kind: doc.kind,
          spaceId: doc.spaceId,
          tokens: 0,
          trustTier,
          inclusionReason: "truncated_budget",
          status: "truncated",
        });
        continue;
      }
      usedTokens += safeTokens;
      markdownBlocks.push(safeBlock);
      items.push({
        docId: doc.id,
        title: doc.title,
        kind: doc.kind,
        spaceId: doc.spaceId,
        updatedAt: doc.updatedAt,
        pinned: isPinned,
        truncated: true,
        tokens: safeTokens,
        content: tighter,
        trustTier,
      });
      breakdown.push({
        docId: doc.id,
        title: doc.title,
        kind: doc.kind,
        spaceId: doc.spaceId,
        tokens: safeTokens,
        trustTier,
        inclusionReason: isSummaryOnly ? "summary_only" : isPinned ? "pinned" : "rule",
        status: "truncated",
      });
      truncated = true;
      continue;
    }

    usedTokens += blockTokens;
    markdownBlocks.push(block);
    items.push({
      docId: doc.id,
      title: doc.title,
      kind: doc.kind,
      spaceId: doc.spaceId,
      updatedAt: doc.updatedAt,
      pinned: isPinned,
      truncated: docTruncated,
      tokens: blockTokens,
      content: finalBody,
      trustTier,
    });
    breakdown.push({
      docId: doc.id,
      title: doc.title,
      kind: doc.kind,
      spaceId: doc.spaceId,
      tokens: blockTokens,
      trustTier,
      inclusionReason: isSummaryOnly ? "summary_only" : isPinned ? "pinned" : "rule",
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
