import {
  formatScheduledStartMin,
  resolveDocumentDisplayTitle,
  type DocumentSummary,
  type ParsedQuickTaskSyntax,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn } from "@inkade/ui";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CircleDashedIcon } from "@solar-icons/react/linear/circle-dashed";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { DocumentTextIcon } from "@solar-icons/react/linear/document-text";
import { FlagIcon } from "@solar-icons/react/linear/flag";
import { RepeatIcon } from "@solar-icons/react/linear/repeat";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import { formatTaskDurationLabel } from "../../shared/formatters.ts";
import {
  getTaskPriorityLabelKey,
  getTaskRecurrenceLabelKey,
  getTaskSlotLabelKey,
  TASK_PRIORITY_STYLES,
} from "../../shared/task-presenters.ts";
import { TaskSlotIcon } from "../../shared/TaskSlotIcon.tsx";

export function QuickAddSyntaxPreview({
  hasQuickTokens,
  parsedQuickSyntax,
  selectedLinkDoc,
  onClearLinkDoc,
}: {
  readonly hasQuickTokens: boolean;
  readonly parsedQuickSyntax: ParsedQuickTaskSyntax;
  readonly selectedLinkDoc: DocumentSummary | null;
  readonly onClearLinkDoc?: (() => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!hasQuickTokens && !selectedLinkDoc) return null;

  return (
    <div
      className="flex flex-wrap items-center gap-1.5 px-1 text-[11px]"
      data-testid="quick-syntax-preview"
    >
      {selectedLinkDoc && onClearLinkDoc && (
        <Badge className="gap-1" size="sm" variant="info">
          <DocumentTextIcon className="size-3" />
          <span className="max-w-44 truncate">
            {t("tasks.quickAddLinkedDocLabel", {
              title: resolveDocumentDisplayTitle(selectedLinkDoc, t("common.untitled")),
            })}
          </span>
          <button
            aria-label={t("tasks.quickAddClearDocAria")}
            className="inline-flex cursor-pointer items-center text-current/80 hover:text-current"
            onClick={onClearLinkDoc}
            type="button"
          >
            <CloseIcon className="size-2.5" />
          </button>
        </Badge>
      )}
      {hasQuickTokens && (
        <>
          <span className="inline-flex items-center gap-1 font-medium text-muted-foreground">
            <SparklesIcon className="size-3 text-primary" />
            <span>{t("tasks.quickSyntaxDetected")}</span>
          </span>
          {parsedQuickSyntax.priority && parsedQuickSyntax.priority !== "none" && (
            <span
              className={cn(
                "inline-flex h-5 items-center gap-1 rounded-md border px-1.5 text-[11px] font-semibold",
                TASK_PRIORITY_STYLES[parsedQuickSyntax.priority].pillClass,
              )}
            >
              <FlagIcon className="size-2.5" />
              <span>{t(getTaskPriorityLabelKey(parsedQuickSyntax.priority, true))}</span>
            </span>
          )}
          {parsedQuickSyntax.scheduledDate !== undefined && (
            <Badge size="sm" variant="info">
              {parsedQuickSyntax.scheduledDate === null ? (
                <>
                  <CircleDashedIcon className="size-3" />
                  <span>{t("tasks.anytimeBadge")}</span>
                </>
              ) : (
                <>
                  <CalendarIcon className="size-3" />
                  <span className="font-mono">{parsedQuickSyntax.scheduledDate}</span>
                </>
              )}
            </Badge>
          )}
          {parsedQuickSyntax.scheduledSlot && (
            <Badge size="sm" variant="secondary">
              <TaskSlotIcon slot={parsedQuickSyntax.scheduledSlot} />
              <span>{t(getTaskSlotLabelKey(parsedQuickSyntax.scheduledSlot))}</span>
            </Badge>
          )}
          {parsedQuickSyntax.durationMin !== undefined && (
            <Badge className="font-mono tabular-nums" size="sm" variant="outline">
              <ClockCircleIcon className="size-3" />
              <span>{formatTaskDurationLabel(parsedQuickSyntax.durationMin, t)}</span>
            </Badge>
          )}
          {parsedQuickSyntax.scheduledStartMin !== undefined && (
            <Badge className="font-mono tabular-nums" size="sm" variant="secondary">
              <ClockCircleIcon className="size-3 text-primary" />
              <span>{formatScheduledStartMin(parsedQuickSyntax.scheduledStartMin)}</span>
            </Badge>
          )}
          {parsedQuickSyntax.dueDate && (
            <Badge className="font-mono" size="sm" variant="outline">
              <span>{t("tasks.dueBadge", { date: parsedQuickSyntax.dueDate })}</span>
            </Badge>
          )}
          {parsedQuickSyntax.recurrenceRule && (
            <Badge size="sm" variant="outline">
              <RepeatIcon className="size-3" />
              <span>{t(getTaskRecurrenceLabelKey(parsedQuickSyntax.recurrenceRule))}</span>
            </Badge>
          )}
        </>
      )}
    </div>
  );
}
