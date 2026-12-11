import type { TaskId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import { CheckIcon } from "@inkade/ui/icons";
import type React from "react";

export function TaskLeadingBatchToggle({
  cleanTitle,
  checkedForBatch,
  taskId,
  onToggleBatchSelect,
}: {
  readonly cleanTitle: string;
  readonly checkedForBatch: boolean;
  readonly taskId: TaskId;
  readonly onToggleBatchSelect: (taskId: TaskId, shiftKey: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex shrink-0 items-center" onClick={(e) => e.stopPropagation()}>
      <button
        aria-label={t("tasks.selectTaskAria", { title: cleanTitle })}
        aria-pressed={checkedForBatch}
        className="inline-flex size-5 -m-0.5 cursor-pointer items-center justify-center rounded-[5px] focus-visible:outline-2 focus-visible:outline-ring"
        data-slot="task-batch-select"
        data-testid="task-batch-select"
        onClick={(e) => onToggleBatchSelect(taskId, e.shiftKey)}
        type="button"
      >
        <span
          aria-hidden="true"
          className={cn(
            "inline-flex size-3.5 items-center justify-center rounded-[4px] border transition-[border-color,background-color] duration-[var(--duration-micro)]",
            checkedForBatch
              ? "border-primary bg-primary text-primary-foreground"
              : "border-dashed border-muted-foreground/60 bg-background/80 hover:border-foreground/60",
          )}
        >
          {checkedForBatch ? <CheckIcon className="size-2.5 stroke-[3]" /> : null}
        </span>
      </button>
    </div>
  );
}
