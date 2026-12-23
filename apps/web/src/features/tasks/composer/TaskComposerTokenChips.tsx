import {
  formatScheduledStartMin,
  type QuickTaskSyntaxToken,
  type QuickTaskSyntaxTokenKind,
  type TaskPriority,
  type TaskRecurrencePreset,
  type TaskScheduleSlot,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, StatusDot } from "@inkade/ui";
import {
  CalendarIcon,
  CircleDashedIcon,
  ClockIcon,
  CloseIcon,
  FlagIcon,
  HashtagIcon,
  RepeatIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { formatTaskDurationLabel } from "../../shared/formatters.ts";
import {
  getTaskPriorityLabelKey,
  getTaskRecurrenceLabelKey,
  getTaskSlotLabelKey,
  TASK_PRIORITY_STYLES,
} from "../../shared/task-presenters.ts";
import { TaskSlotIcon } from "../../shared/TaskSlotIcon.tsx";

const TOKEN_CHIP_CLASS =
  "inline-flex h-5 max-w-full items-center gap-1 rounded-[var(--nest-radius,var(--pill-radius))] border border-border/70 bg-muted/40 px-1.5 text-[11px] font-medium text-foreground";

function tokenValueString(token: QuickTaskSyntaxToken): string {
  return token.value === null ? "" : String(token.value);
}

function priorityDotClass(token: QuickTaskSyntaxToken): string {
  const value = tokenValueString(token);
  const key = value === "p1" || value === "p2" || value === "p3" || value === "p4" ? value : "none";
  return TASK_PRIORITY_STYLES[key].dotClass;
}

function TokenLeading({
  kind,
  token,
}: {
  readonly kind: QuickTaskSyntaxTokenKind;
  readonly token: QuickTaskSyntaxToken;
}): React.ReactElement | null {
  switch (kind) {
    case "priority":
      return <StatusDot className={priorityDotClass(token)} size="xs" />;
    case "tag":
      return <HashtagIcon className="size-2.5 shrink-0 text-muted-foreground" />;
    case "scheduledDate":
      return tokenValueString(token) === "" ? (
        <CircleDashedIcon className="size-3 shrink-0 text-muted-foreground" />
      ) : (
        <CalendarIcon className="size-3 shrink-0 text-muted-foreground" />
      );
    case "scheduledSlot":
      return <TaskSlotIcon slot={tokenValueString(token) as TaskScheduleSlot} />;
    case "scheduledStartMin":
      return <ClockIcon className="size-3 shrink-0 text-primary" />;
    case "durationMin":
      return <ClockIcon className="size-3 shrink-0 text-muted-foreground" />;
    case "dueDate":
    case "dueTimeMin":
      return <FlagIcon className="size-2.5 shrink-0 text-muted-foreground" />;
    case "recurrenceRule":
      return <RepeatIcon className="size-3 shrink-0 text-muted-foreground" />;
    default:
      return null;
  }
}

function describeToken(
  token: QuickTaskSyntaxToken,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  const value = tokenValueString(token);
  switch (token.kind) {
    case "priority":
      return t(getTaskPriorityLabelKey(value as Exclude<TaskPriority, "none">, true));
    case "tag":
      return value;
    case "scheduledDate":
      return value === "" ? t("tasks.anytimeBadge") : value;
    case "scheduledSlot":
      return t(getTaskSlotLabelKey(value as TaskScheduleSlot));
    case "scheduledStartMin":
      return formatScheduledStartMin(Number(value));
    case "durationMin":
      return formatTaskDurationLabel(Number(value), t);
    case "dueDate":
      return t("tasks.dueBadge", { date: value });
    case "dueTimeMin":
      return formatScheduledStartMin(Number(value));
    case "recurrenceRule":
      return t(getTaskRecurrenceLabelKey(value as TaskRecurrencePreset));
    default:
      return token.raw.trim();
  }
}

export interface TaskComposerTokenChipsProps {
  readonly tokens: readonly QuickTaskSyntaxToken[];
  readonly dismissedTokenIds?: readonly string[] | undefined;
  readonly onDismiss?: ((tokenId: string) => void) | undefined;
  readonly onRestore?: ((tokenId: string) => void) | undefined;
  readonly className?: string | undefined;
}

/**
 * Live, dismissible quick-syntax chips. Every recognized phrase is a chip the user can click to
 * keep it as literal title text (Todoist-style trust building); dismissed chips stay visible in a
 * muted "kept as text" state so the decision is reversible.
 *
 * Keeps the `quick-syntax-preview` test id so existing E2E selectors keep resolving.
 */
export function TaskComposerTokenChips({
  tokens,
  dismissedTokenIds = [],
  onDismiss,
  onRestore,
  className,
}: TaskComposerTokenChipsProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (tokens.length === 0) return null;
  const dismissed = new Set(dismissedTokenIds);

  return (
    <div
      aria-live="polite"
      className={cn("flex flex-wrap items-center gap-1 px-0.5 text-[11px]", className)}
      data-composer-chips="true"
      data-testid="quick-syntax-preview"
    >
      <span className="inline-flex items-center gap-1 font-medium text-muted-foreground">
        <SparklesIcon className="size-3 text-primary" />
        <span>{t("tasks.quickSyntaxDetected")}</span>
      </span>
      {tokens.map((token) => {
        const isDismissed = dismissed.has(token.id);
        const label = describeToken(token, t);
        const action = isDismissed ? onRestore : onDismiss;
        return (
          <span
            className={cn(
              TOKEN_CHIP_CLASS,
              isDismissed && "border-dashed bg-transparent text-muted-foreground line-through",
            )}
            data-dismissed={isDismissed ? "true" : undefined}
            data-token-kind={token.kind}
            key={token.id}
          >
            <TokenLeading kind={token.kind} token={token} />
            <span className="max-w-40 truncate">{label}</span>
            {action ? (
              <Button
                aria-label={
                  isDismissed
                    ? t("taskComposer.restoreTokenAria", { token: token.raw.trim() })
                    : t("taskComposer.dismissTokenAria", { token: token.raw.trim() })
                }
                className="ml-0.5 size-3.5 rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                data-token-id={token.id}
                onClick={() => action(token.id)}
                size="icon-xs"
                title={
                  isDismissed
                    ? t("taskComposer.restoreTokenAria", { token: token.raw.trim() })
                    : t("taskComposer.dismissTokenAria", { token: token.raw.trim() })
                }
                type="button"
                variant="ghost"
              >
                <CloseIcon />
              </Button>
            ) : null}
          </span>
        );
      })}
    </div>
  );
}
