import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Input } from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import type React from "react";
import { useState } from "react";

export interface BoardQuickAddFooterProps {
  readonly placeholder: string;
  readonly addLabel: string;
  readonly triggerLabel: string;
  readonly onSubmit: (trimmedText: string) => void;
}

/**
 * Shared inline quick-add footer inside Kanban and Tasks board columns.
 */
export function BoardQuickAddFooter({
  placeholder,
  addLabel,
  triggerLabel,
  onSubmit,
}: BoardQuickAddFooterProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");

  const handleFormSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
    setDraft("");
  };

  if (!adding) {
    return (
      <button
        className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
        onClick={() => setAdding(true)}
        type="button"
      >
        <AddIcon className="size-3.5 shrink-0" />
        <span>{triggerLabel}</span>
      </button>
    );
  }

  return (
    <form
      className="flex flex-col gap-1.5"
      onBlur={(e) => {
        if (
          !draft.trim() &&
          e.relatedTarget instanceof Node &&
          !e.currentTarget.contains(e.relatedTarget)
        ) {
          setAdding(false);
        }
      }}
      onSubmit={handleFormSubmit}
    >
      <Input
        autoFocus
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            setDraft("");
            setAdding(false);
          }
        }}
        placeholder={placeholder}
        size="sm"
        value={draft}
      />
      <div className="flex items-center justify-end gap-1.5">
        <Button
          onClick={() => {
            setDraft("");
            setAdding(false);
          }}
          size="xs"
          type="button"
          variant="ghost"
        >
          {t("common.cancel")}
        </Button>
        <Button disabled={!draft.trim()} size="xs" type="submit">
          {addLabel}
        </Button>
      </div>
    </form>
  );
}
