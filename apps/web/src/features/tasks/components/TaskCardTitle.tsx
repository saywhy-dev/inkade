import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { cn } from "@inkade/ui";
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
        className={cn(
          "cursor-pointer text-sm leading-snug [text-wrap:pretty]",
          isCompleted ? "text-muted-foreground line-through" : "font-medium text-foreground",
          singleLine
            ? "max-sm:line-clamp-2 max-sm:whitespace-normal max-sm:break-words sm:truncate"
            : "break-words",
        )}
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
