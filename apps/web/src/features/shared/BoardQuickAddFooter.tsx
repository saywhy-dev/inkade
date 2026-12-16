import type { TaskCreateContextDefaults } from "@inkade/core";
import { PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { TaskComposer } from "../../features/tasks/composer/TaskComposer.tsx";

export interface BoardQuickAddDraft {
  readonly rawText: string;
  readonly dismissedTokenIds: readonly string[];
}

export interface BoardQuickAddFooterProps {
  readonly placeholder: string;
  readonly addLabel: string;
  readonly triggerLabel: string;
  readonly referenceDate: string;
  readonly isPending?: boolean | undefined;
  readonly contextDefaults?: Partial<TaskCreateContextDefaults> | undefined;
  readonly onSubmit: (draft: BoardQuickAddDraft) => void;
}

/**
 * Shared inline quick-add footer inside Kanban board columns. Delegates to the canonical
 * `<TaskComposer variant="inline">` so board columns get the same live dismissible NLP chips,
 * CJK-safe keyboard contract, and matched-height controls as every other creation surface.
 */
export function BoardQuickAddFooter({
  placeholder,
  addLabel,
  triggerLabel,
  referenceDate,
  isPending = false,
  contextDefaults,
  onSubmit,
}: BoardQuickAddFooterProps): React.ReactElement {
  const [adding, setAdding] = useState(false);

  if (!adding) {
    return (
      <button
        className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
        onClick={() => setAdding(true)}
        type="button"
      >
        <PlusIcon className="size-3.5 shrink-0" />
        <span>{triggerLabel}</span>
      </button>
    );
  }

  return (
    <TaskComposer
      autoFocus
      contextDefaults={contextDefaults}
      formTestId="board-quick-add-form"
      isPending={isPending}
      onCancel={() => setAdding(false)}
      onEmptyOutsideBlur={() => setAdding(false)}
      onSubmit={(payload) => {
        onSubmit({ rawText: payload.rawText, dismissedTokenIds: payload.dismissedTokenIds });
        setAdding(false);
      }}
      placeholder={placeholder}
      referenceDate={referenceDate}
      showDatePill={false}
      showNotesToggle={false}
      submitLabel={addLabel}
      variant="inline"
    />
  );
}
