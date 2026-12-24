import {
  TASK_RECURRENCE_RULES,
  type TaskRecurrenceRule,
} from "@inkade/core";
import { isValidTaskRecurrenceRule } from "@inkade/core/schedule-runtime";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Input } from "@inkade/ui";
import { ChevronDownIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { getTaskRecurrenceLabelKey } from "../../shared/task-presenters.ts";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";

export function TaskRecurrenceSelector({
  value,
  allowCustom = false,
  disabled,
  onSelectRule,
}: {
  readonly value: string;
  readonly allowCustom?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onSelectRule: (rule: TaskRecurrenceRule | null) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isPreset = TASK_RECURRENCE_RULES.is(value);
  const [customOpen, setCustomOpen] = useState(Boolean(value && !isPreset));
  const [customDraft, setCustomDraft] = useState(value);
  const [customError, setCustomError] = useState(false);

  const commitCustom = (): void => {
    const trimmed = customDraft.trim();
    if (!trimmed) {
      setCustomError(false);
      onSelectRule(null);
      return;
    }
    if (!isValidTaskRecurrenceRule(trimmed)) {
      setCustomError(true);
      return;
    }
    setCustomError(false);
    onSelectRule(trimmed);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1">
        <Button
          disabled={disabled}
          onClick={() => {
            setCustomDraft("");
            setCustomError(false);
            onSelectRule(null);
          }}
          size="xs"
          type="button"
          variant={!value ? "secondary" : "ghost"}
        >
          {t("tasks.recurrenceNone")}
        </Button>
        {TASK_RECURRENCE_RULES.values.map((rule) => {
          const active = value === rule;
          return (
            <Button
              disabled={disabled}
              key={rule}
              onClick={() => {
                const next = active ? null : rule;
                setCustomDraft(next ?? "");
                setCustomError(false);
                onSelectRule(next);
              }}
              size="xs"
              type="button"
              variant={active ? "secondary" : "ghost"}
            >
              {t(getTaskRecurrenceLabelKey(rule))}
            </Button>
          );
        })}
      </div>

      {allowCustom ? (
        <div className="border-t border-border/60 pt-2">
          <button
            className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
            onClick={() => setCustomOpen((prev) => !prev)}
            type="button"
          >
            <ChevronDownIcon className={cn("size-3 transition-transform", customOpen && "rotate-180")} />
            <span>{t("tasks.detailRecurrenceToggle")}</span>
          </button>
          {customOpen ? (
            <div className="mt-1.5 flex flex-col gap-1">
              <Input
                aria-label={t("tasks.detailRecurrenceCustomLabel")}
                className="font-mono text-xs"
                onBlur={commitCustom}
                onChange={(e) => {
                  setCustomDraft(e.target.value);
                  setCustomError(false);
                }}
                onKeyDown={(e) => {
                  if (isImeReactKeyEvent(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitCustom();
                  }
                }}
                placeholder={t("tasks.detailRecurrencePresetHint")}
                size="sm"
                value={customDraft}
              />
              {customError ? (
                <span className="text-[11px] text-destructive-text">{t("tasks.detailRecurrencePresetHint")}</span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
