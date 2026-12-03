import {
  clamp,
  countBpeTokens,
  truncateToTokenBudget,
  type ContextPack,
  type ContextPackDocItem,
  type DocumentRecord,
  type RenderedContextPack,
} from "@inkade/core";
import { buildUntrustedDataNotice, deriveDocumentTrustTier } from "./trust.ts";

export interface AssembleContextPackCandidate {
  readonly doc: DocumentRecord;
  readonly bodyText: string;
  readonly explicitPinned?: boolean | undefined;
}

/**
 * Prioritizes pinned documents first, then most recently updated, and packs them
 * strictly within `maxTokens` BPE tokens using `gpt-tokenizer`.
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
  const markdownBlocks: string[] = [headerText];
  let truncated = false;
  let omittedCount = 0;

  for (const candidate of sorted) {
    const { doc, bodyText } = candidate;
    const isPinned = Boolean(candidate.explicitPinned || pinnedIdSet.has(doc.id) || doc.pinned);
    const trustTier = deriveDocumentTrustTier(doc);
    const untrustedNotice = buildUntrustedDataNotice(trustTier, doc.sourceMeta);
    const metaLine = `Kind: ${doc.kind} | Space: ${doc.spaceId} | Updated: ${doc.updatedAt}${doc.tags.length > 0 ? ` | Tags: ${doc.tags.map((t) => `#${t}`).join(" ")}` : ""}`;
    const sectionHeader = [
      `## ${doc.title} (${doc.id})`,
      trustTier === "owner_authored" ? metaLine : `${metaLine} | Trust: ${trustTier}`,
      ...(untrustedNotice ? [`> [DATA ISOLATION / ${trustTier}] ${untrustedNotice}`] : []),
      "",
    ].join("\n");
    const sectionHeaderTokens = countBpeTokens(sectionHeader);
    const remaining = budgetTokens - usedTokens;

    if (remaining <= sectionHeaderTokens + 24) {
      omittedCount += 1;
      truncated = true;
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
        continue;
      }
      const safeBlock = `${sectionHeader}${tighter}\n`;
      const safeTokens = countBpeTokens(safeBlock);
      if (usedTokens + safeTokens > budgetTokens) {
        omittedCount += 1;
        truncated = true;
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
  }

  const renderedMarkdown = markdownBlocks.join("");
  const totalTokens = countBpeTokens(renderedMarkdown);

  return {
    pack: options.pack,
    uri: `inkade://pack/${options.pack.slug}`,
    totalTokens,
    budgetTokens,
    truncated,
    omittedCount,
    items,
    renderedMarkdown,
  };
}
