import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { cn } from "@inkade/ui";
import type React from "react";

export function TaskCardTitle({
  taskKey,
  showTaskKey = false,
  cleanTitle,
  cleanMarkdownTitle,
  descriptionMarkdown,
  isCompleted,
  singleLine = false,
}: {
  readonly taskKey?: string | null | undefined;
  readonly showTaskKey?: boolean | undefined;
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
          "cursor-pointer [font-size:var(--inkade-text-schedule-title-size)] [line-height:var(--inkade-text-schedule-title-leading)] [text-wrap:pretty]",
          isCompleted ? "text-muted-foreground line-through" : "font-medium text-foreground",
          singleLine
            ? "line-clamp-2 whitespace-normal break-words"
            : "line-clamp-2 break-words",
        )}
      >
        {showTaskKey && taskKey ? (
          <>
            <span
              className="mr-1.5 font-mono [font-size:var(--inkade-text-schedule-numeric-size)] [line-height:var(--inkade-text-schedule-numeric-leading)] font-medium text-muted-foreground"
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
        <p className="mt-0.5 line-clamp-2 [font-size:var(--inkade-text-schedule-meta-size)] [line-height:var(--inkade-text-schedule-meta-leading)] text-muted-foreground">
          <InkadeInlineMarkdown text={descriptionMarkdown} />
        </p>
      ) : null}
    </>
  );
}
