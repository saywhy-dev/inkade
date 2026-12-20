import type { EntityCommentRecord } from "@inkade/core/clipper-lite";
import { COMMENT_ANCHOR_KINDS } from "@inkade/core/clipper-lite";

export interface TemplateHighlightSummary {
  readonly quote: string;
  readonly color: string;
  readonly noteMarkdown?: string | undefined;
}

/** Extracts the trimmed text-quote string stored on a V2 entity comment anchor. */
export function getCommentQuote(comment: EntityCommentRecord): string {
  return comment.anchor?.quote ?? "";
}

/** Returns whether an entity comment carries a live DOM text-quote anchor. */
export function isTextQuoteComment(comment: EntityCommentRecord): boolean {
  return comment.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote && Boolean(comment.anchor?.quote?.trim());
}

/** Maps active text-quote comments onto the Liquid template `highlights` view model. */
export function commentsToTemplateHighlights(
  comments: readonly EntityCommentRecord[] | undefined,
): readonly TemplateHighlightSummary[] | undefined {
  if (!comments) return undefined;
  return comments
    .filter((comment) => comment.deletedAt === null && isTextQuoteComment(comment))
    .map((comment) => ({
      quote: getCommentQuote(comment).trim(),
      color: comment.color,
      noteMarkdown: comment.bodyMarkdown,
    }));
}
