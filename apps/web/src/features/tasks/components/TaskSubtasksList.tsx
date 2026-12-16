import { isTaskCompleted, type TaskId, type TaskRecord } from "@inkade/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, TaskCheckbox } from "@inkade/ui";
import type React from "react";

export function TaskSubtasksList({
  subtasks,
  readonly,
  onToggleSubtask,
}: {
  readonly subtasks: readonly TaskRecord[];
  readonly readonly: boolean;
  readonly onToggleSubtask?: ((subtaskId: TaskId, nextCompleted: boolean) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="mt-2 ml-0.5 flex flex-col gap-1 border-l-2 border-border/70 pl-3"
      onClick={(e) => e.stopPropagation()}
    >
      {subtasks.map((sub) => {
        const done = isTaskCompleted(sub);
        return (
          <button
            aria-pressed={done}
            className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-muted/50 disabled:cursor-default"
            disabled={readonly || !onToggleSubtask}
            key={sub.id}
            onClick={() => onToggleSubtask?.(sub.id, !done)}
            type="button"
          >
            <span aria-hidden="true" className="flex h-4 shrink-0 items-center">
              <TaskCheckbox checked={done} decorative variant="subtask" />
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 break-words",
                done ? "text-muted-foreground line-through" : "text-foreground/90",
              )}
            >
              {sub.title ? (
                <InkadeInlineMarkdown interactive={false} text={sub.title} />
              ) : (
                t("common.untitled")
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
