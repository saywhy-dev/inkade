import { buildSectionIndex, type InternalSectionEntry } from "./markdown/sections.ts";
import type { SupportedLocale } from "./types/common.ts";
import type { DocumentHighlight, HighlightComment } from "./types/index.ts";

export interface HighlightReviewItem {
  readonly highlight: DocumentHighlight;
  readonly comments?: readonly HighlightComment[] | undefined;
}

export interface FormatHighlightsReviewOptions {
  readonly docTitle: string;
  readonly contentMarkdown?: string | undefined;
  readonly items: readonly HighlightReviewItem[];
  readonly instruction?: string | undefined;
  readonly locale?: SupportedLocale | undefined;
}

interface PositionedReviewItem {
  readonly item: HighlightReviewItem;
  readonly offset: number;
  readonly headingPath: string | null;
}

function findHighlightOffset(content: string, hl: DocumentHighlight): number {
  if (!content || !hl.quote) return Number.MAX_SAFE_INTEGER;
  const fullNeedle = `${hl.prefixContext}${hl.quote}${hl.suffixContext}`;
  if (fullNeedle.length > hl.quote.length) {
    const fullIdx = content.indexOf(fullNeedle);
    if (fullIdx >= 0) {
      return fullIdx + hl.prefixContext.length;
    }
  }
  const quoteIdx = content.indexOf(hl.quote);
  if (quoteIdx >= 0) return quoteIdx;
  const normalizedQuote = hl.quote.replace(/\s+/g, " ").trim();
  if (normalizedQuote) {
    const lowerIdx = content.toLowerCase().indexOf(normalizedQuote.toLowerCase());
    if (lowerIdx >= 0) return lowerIdx;
  }
  return Number.MAX_SAFE_INTEGER;
}

function resolveNearestHeading(
  sections: readonly InternalSectionEntry[],
  offset: number,
): string | null {
  if (sections.length === 0 || offset < 0 || offset === Number.MAX_SAFE_INTEGER) return null;
  let nearest: InternalSectionEntry | null = null;
  for (const section of sections) {
    if (section.startOffset <= offset) {
      nearest = section;
    } else {
      break;
    }
  }
  return nearest && nearest.path.length > 0 ? nearest.path.join(" › ") : null;
}

/**
 * Formats a batch of document highlights and comments into clean, position-sorted Markdown
 * suitable for clipboard export, agent wake dispatch, or scoped AI batch revision.
 */
export function formatHighlightsReviewMarkdown(options: FormatHighlightsReviewOptions): string {
  const isZh = options.locale !== "en-US";
  const content = options.contentMarkdown ?? "";
  const sections = content ? buildSectionIndex(content) : [];
  const positioned: PositionedReviewItem[] = options.items.map((item) => {
    const offset = findHighlightOffset(content, item.highlight);
    const headingPath = resolveNearestHeading(sections, offset);
    return { item, offset, headingPath };
  });

  positioned.sort((a, b) => {
    if (a.offset !== b.offset) return a.offset - b.offset;
    return a.item.highlight.createdAt.localeCompare(b.item.highlight.createdAt);
  });

  const title = options.docTitle.trim() || (isZh ? "未命名文档" : "Untitled Document");
  const lines: string[] = [
    isZh
      ? `## 审阅批注清单：《${title}》（共 ${positioned.length} 条）`
      : `## Review Highlights: "${title}" (${positioned.length} ${positioned.length === 1 ? "item" : "items"})`,
  ];

  if (options.instruction?.trim()) {
    lines.push(
      "",
      isZh
        ? `**总体修订说明**：${options.instruction.trim()}`
        : `**Overall instruction**: ${options.instruction.trim()}`,
    );
  }

  for (let i = 0; i < positioned.length; i++) {
    const entry = positioned[i]!;
    const { highlight, comments = [] } = entry.item;
    const idx = i + 1;
    const sectionTag = entry.headingPath ? ` · ${entry.headingPath}` : "";
    const driftTag =
      content && entry.offset === Number.MAX_SAFE_INTEGER
        ? isZh
          ? "（锚点可能已漂移）"
          : " (anchor may have drifted)"
        : "";
    lines.push(
      "",
      `### [${idx}] ${isZh ? "批注" : "Highlight"} (${highlight.id})${sectionTag}${driftTag}`,
      `> ${highlight.quote.replace(/\n+/g, "\n> ").trim()}`,
    );

    const beforeSnippet = highlight.prefixContext.trim().slice(-60);
    const afterSnippet = highlight.suffixContext.trim().slice(0, 60);
    if (beforeSnippet || afterSnippet) {
      lines.push(
        isZh
          ? `- **上下文锚点**：\`...${beforeSnippet}\` [划词] \`${afterSnippet}...\``
          : `- **Context anchor**: \`...${beforeSnippet}\` [quote] \`${afterSnippet}...\``,
      );
    }

    if (highlight.noteMarkdown.trim()) {
      lines.push(
        isZh
          ? `- **批注意见**：${highlight.noteMarkdown.trim()}`
          : `- **Note**: ${highlight.noteMarkdown.trim()}`,
      );
    }

    if (comments.length > 0) {
      lines.push(isZh ? "- **讨论跟进**：" : "- **Comments**:");
      for (const comment of comments) {
        lines.push(`  - [${comment.authorName}] ${comment.bodyMarkdown.trim()}`);
      }
    }
  }

  return lines.join("\n");
}
