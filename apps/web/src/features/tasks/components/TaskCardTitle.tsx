import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { cn } from "@inkade/ui";
import type React from "react";

export function TaskCardTitle({
  taskKey,
  cleanTitle,
  cleanMarkdownTitle,
  descriptionMarkdown,
  isCompleted,
  singleLine = false,
}: {
  readonly taskKey?: string | null | undefined;
  readonly cleanTitle: string;
  readonly cleanMarkdownTitle: string;
  readonly descriptionMarkdown: string | null | undefined;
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
        {taskKey ? (
          <>
            <span
              className="mr-1.5 font-mono text-[11px] font-medium text-muted-foreground"
              data-testid="task-card-key"
            >
              {taskKey}
            </span>{" "}
          </>
        ) : null}
        <span className="min-w-0" data-testid="task-card-title-text">
          {cleanMarkdownTitle ? (
            <InkadeInlineMarkdown hideTags text={cleanMarkdownTitle} />
          ) : (
            cleanTitle
          )}
        </span>
      </p>
      {!singleLine && descriptionMarkdown ? (
        <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
          <InkadeInlineMarkdown text={descriptionMarkdown} />
        </p>
      ) : null}
    </>
  );
}
