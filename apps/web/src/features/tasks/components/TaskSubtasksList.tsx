import type { OutlineNodeId, WorkspaceTaskItem } from "@inkade/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import { CheckIcon } from "@solar-icons/react/linear/check";
import type React from "react";

type SubtaskItem = NonNullable<WorkspaceTaskItem["subtasks"]>[number];

export function TaskSubtasksList({
  subtasks,
  readonly,
  onToggleSubtask,
}: {
  readonly subtasks: readonly SubtaskItem[];
  readonly readonly: boolean;
  readonly onToggleSubtask?: ((subtaskId: OutlineNodeId, nextChecked: boolean) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="mt-2 ml-0.5 flex flex-col gap-1 border-l-2 border-border/70 pl-3"
      onClick={(e) => e.stopPropagation()}
    >
      {subtasks.map((sub) => (
        <button
          aria-pressed={sub.checked}
          className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-muted/50 disabled:cursor-default"
          disabled={readonly || !onToggleSubtask}
          key={sub.id}
          onClick={() => onToggleSubtask?.(sub.id, !sub.checked)}
          type="button"
        >
          <span
            aria-hidden="true"
            className={cn(
              "mt-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm border",
              sub.checked
                ? "border-primary bg-primary text-primary-foreground"
                : "border-input bg-background",
            )}
          >
            {sub.checked && <CheckIcon className="size-2.5 stroke-[3]" />}
          </span>
          <span
            className={cn(
              "min-w-0 flex-1 break-words",
              sub.checked ? "text-muted-foreground line-through" : "text-foreground/90",
            )}
          >
            {sub.contentMarkdown || sub.contentText ? (
              <InkadeInlineMarkdown
                interactive={false}
                text={sub.contentMarkdown || sub.contentText}
              />
            ) : (
              t("common.untitled")
            )}
          </span>
        </button>
      ))}
    </div>
  );
}
