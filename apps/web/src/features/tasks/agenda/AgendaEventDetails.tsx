import type { CalendarEventInstance, TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button } from "@inkade/ui";
import { CalendarIcon, ExternalLinkIcon, RepeatIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatTimestamp } from "../../shell/dates.ts";

function safeHttpUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    // intentional-fallback: a plain-text venue name is not a link.
    return null;
  }
}

export function AgendaExternalDetails({
  instance,
  subscriptionName,
}: {
  readonly instance: CalendarEventInstance;
  readonly subscriptionName: string;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const locationUrl = safeHttpUrl(instance.location);
  const startText = formatTimestamp(instance.startAt, { variant: "hm" });
  const endText = formatTimestamp(instance.endAt, { variant: "hm" });
  const calendarName = subscriptionName || instance.subscriptionName;
  return (
    <div className="flex min-h-0 flex-col gap-2 overflow-y-auto p-2.5 text-xs">
      <div className="flex items-start gap-1.5">
        <span
          aria-hidden="true"
          className="mt-1 size-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: instance.color }}
        />
        <span className="min-w-0 flex-1 font-medium text-foreground">{instance.title}</span>
      </div>
      <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
        {instance.allDay
          ? t("tasks.agendaEventAllDay")
          : `${startText} – ${endText}`}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        {calendarName ? (
          <Badge className="w-fit" size="sm" variant="secondary">
            {calendarName}
          </Badge>
        ) : null}
        <Badge className="w-fit" data-testid="agenda-external-readonly-badge" size="sm" variant="outline">
          {t("entities.agendaExternalReadOnly")}
        </Badge>
      </div>
      {instance.location ? (
        locationUrl ? (
          <a
            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
            href={locationUrl}
            rel="noreferrer noopener"
            target="_blank"
          >
            <ExternalLinkIcon className="size-3" />
            <span className="truncate">{instance.location}</span>
          </a>
        ) : (
          <span className="text-xs text-muted-foreground">{instance.location}</span>
        )
      ) : null}
      {instance.description ? (
        <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-muted-foreground">
          {instance.description}
        </p>
      ) : null}
    </div>
  );
}

export function AgendaRecurrencePreview({
  task,
  occurrenceDate,
  onOpenSourceTask,
  onJumpToDate,
}: {
  readonly task: TaskRecord;
  readonly occurrenceDate: string;
  readonly onOpenSourceTask: (task: TaskRecord) => void;
  readonly onJumpToDate: (date: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex min-h-0 flex-col gap-2 overflow-y-auto p-2.5 text-xs">
      <div className="flex items-start gap-1.5">
        <RepeatIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 font-medium text-foreground">{task.title}</span>
      </div>
      <Badge className="w-fit" size="sm" variant="secondary">
        {t("tasks.agendaRecurrencePreviewBadge")}
      </Badge>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t("tasks.agendaRecurrencePreviewDesc", { date: occurrenceDate })}
      </p>
      <div className="flex flex-wrap gap-1.5 border-t border-border/70 pt-2">
        <Button
          onClick={() => onJumpToDate(task.scheduledDate ?? task.dueDate ?? occurrenceDate)}
          size="xs"
          type="button"
          variant="outline"
        >
          <CalendarIcon className="size-3" />
          {t("tasks.agendaJumpToSource")}
        </Button>
        <Button onClick={() => onOpenSourceTask(task)} size="xs" type="button" variant="ghost">
          {t("tasks.agendaOpenDetailsAction")}
        </Button>
      </div>
    </div>
  );
}
