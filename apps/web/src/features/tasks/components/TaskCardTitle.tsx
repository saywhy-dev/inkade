import { InkadeInlineMarkdown } from "@inkade/editor/render";
import type React from "react";

/** Card headline: Markdown title with inline tag stripping, plus the optional note preview. */
export function TaskCardTitle({
  cleanTitle,
  cleanMarkdownTitle,
  noteMarkdown,
  isCompleted,
  singleLine = false,
}: {
  readonly cleanTitle: string;
  readonly cleanMarkdownTitle: string;
  readonly noteMarkdown: string | null | undefined;
  readonly isCompleted: boolean;
  readonly singleLine?: boolean | undefined;
}): React.ReactElement {
  return (
    <>
      <p
        className={
          isCompleted
            ? singleLine
              ? "truncate text-sm leading-snug text-muted-foreground line-through"
              : "break-words text-sm leading-snug text-muted-foreground line-through"
            : singleLine
              ? "truncate text-sm leading-snug font-medium text-foreground"
              : "break-words text-sm leading-snug font-medium text-foreground"
        }
      >
        {cleanMarkdownTitle ? (
          <InkadeInlineMarkdown hideTags text={cleanMarkdownTitle} />
        ) : (
          cleanTitle
        )}
      </p>
      {!singleLine && noteMarkdown ? (
        <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
          <InkadeInlineMarkdown text={noteMarkdown} />
        </p>
      ) : null}
    </>
  );
}
