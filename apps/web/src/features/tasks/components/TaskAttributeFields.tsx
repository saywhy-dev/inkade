import {
  defineLiteralSet,
  isValidTaskRecurrenceRule,
  TASK_PRIORITIES,
  TASK_RECURRENCE_RULES,
  type TaskPriority,
  type TaskRecurrenceRule,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Input, StatusDot } from "@inkade/ui";
import { ChevronDownIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import {
  getTaskPriorityLabelKey,
  getTaskRecurrenceLabelKey,
  TASK_PRIORITY_STYLES,
} from "../../shared/task-presenters.ts";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";

const PRIORITY_SEMANTIC_KEYS: Readonly<
  Record<
    Exclude<TaskPriority, "none">,
    "tasks.priorityUrgent" | "tasks.priorityHigh" | "tasks.priorityMedium" | "tasks.priorityLow"
  >
> = {
  p1: "tasks.priorityUrgent",
  p2: "tasks.priorityHigh",
  p3: "tasks.priorityMedium",
  p4: "tasks.priorityLow",
};

const PRIORITY_LAYOUT_MODES = /*#__PURE__*/ defineLiteralSet(["grid", "list"]);

export function TaskPriorityButtonsList({
  value,
  layout = "grid",
  disabled,
  onSelect,
}: {
  readonly value: TaskPriority;
  readonly layout?: "grid" | "list" | undefined;
  readonly disabled?: boolean | undefined;
  readonly onSelect: (priority: TaskPriority) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className={layout === PRIORITY_LAYOUT_MODES.byKey.Grid ? "grid grid-cols-5 gap-1" : "flex flex-col gap-0.5"}>
      {TASK_PRIORITIES.values.map((priority) => {
        const active = value === priority;
        const style = TASK_PRIORITY_STYLES[priority];
        const fullLabel = t(getTaskPriorityLabelKey(priority, false));
        const shortLabel =
          priority === TASK_PRIORITIES.byKey.None ? t("tasks.priorityShortNone") : t(getTaskPriorityLabelKey(priority, true));
        const semanticLabel = priority === TASK_PRIORITIES.byKey.None ? null : t(PRIORITY_SEMANTIC_KEYS[priority]);
        return (
          <Button
            aria-label={fullLabel}
            className={
              layout === PRIORITY_LAYOUT_MODES.byKey.Grid
                ? "h-auto flex-col gap-0.5 px-1 py-1 text-[11px]"
                : "justify-start gap-2 text-xs"
            }
            disabled={disabled}
            key={priority}
            onClick={() => onSelect(priority)}
            size="xs"
            title={fullLabel}
            type="button"
            variant={active ? "secondary" : "ghost"}
          >
            {layout === PRIORITY_LAYOUT_MODES.byKey.Grid ? (
              <>
                <span className="inline-flex items-center gap-1">
                  <StatusDot className={style.dotClass} size="sm" />
                  <span className="truncate font-medium">{shortLabel}</span>
                </span>
                {semanticLabel ? (
                  <span className="max-w-full truncate text-[11px] leading-none text-muted-foreground">
                    {semanticLabel}
                  </span>
                ) : null}
              </>
            ) : (
              <>
                <StatusDot className={style.dotClass} size="sm" />
                <span className="truncate">{shortLabel}</span>
              </>
            )}
          </Button>
        );
      })}
    </div>
  );
}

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
  const isPreset = (TASK_RECURRENCE_RULES as readonly string[]).includes(value);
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
        {TASK_RECURRENCE_RULES.map((rule) => {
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
