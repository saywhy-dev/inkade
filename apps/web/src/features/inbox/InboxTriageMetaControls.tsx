import { computeTomorrowMorningIso } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, DatePicker, Popover, PopoverPopup, PopoverTrigger } from "@inkade/ui";
import {
  BellRingIcon,
  ClockIcon,
  MailIcon,
  MailOpenIcon,
  MoonIcon,
  SunIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import { formatTimestamp } from "../shell/dates.ts";
import { buildLocalPresetIso } from "./inbox-presenter.ts";
import type { UnifiedInboxItem } from "./types.ts";

export interface InboxTriageMetaControlsProps {
  readonly item: UnifiedInboxItem;
  readonly todayStr: string;
  readonly snoozePopoverOpen: boolean;
  readonly onSnoozePopoverOpenChange: (open: boolean) => void;
  readonly customSnoozeDate: string;
  readonly onCustomSnoozeDateChange: (date: string) => void;
  readonly onResetCustomSnoozeDate: () => void;
  readonly snoozePending: boolean;
  readonly unreadPending: boolean;
  readonly onSnooze: (untilIso: string | null) => void;
  readonly onToggleUnread: () => void;
}

function InboxSnoozePopover({
  todayStr,
  snoozePopoverOpen,
  onSnoozePopoverOpenChange,
  customSnoozeDate,
  onCustomSnoozeDateChange,
  onResetCustomSnoozeDate,
  onSnooze,
}: Pick<
  InboxTriageMetaControlsProps,
  | "todayStr"
  | "snoozePopoverOpen"
  | "onSnoozePopoverOpenChange"
  | "customSnoozeDate"
  | "onCustomSnoozeDateChange"
  | "onResetCustomSnoozeDate"
  | "onSnooze"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  const tomorrowDate = computeDeferTargetDate(todayStr, "tomorrow");
  const nextMondayDate = computeDeferTargetDate(todayStr, "next_monday");

  return (
    <Popover
      onOpenChange={(open) => {
        if (open) onResetCustomSnoozeDate();
        onSnoozePopoverOpenChange(open);
      }}
      open={snoozePopoverOpen}
    >
      <PopoverTrigger render={<Button size="xs" title={t("inbox.snoozeAction")} variant="ghost" />}>
        <ClockIcon />
        <span>{t("inbox.snoozeAction")}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" className="flex w-64 flex-col p-2.5" density="flush">
        <p className="mb-1 px-1.5 text-[11px] font-medium text-muted-foreground">
          {t("inbox.snoozePresetsLabel")}
        </p>
        <div className="flex flex-col gap-1">
          <Button
            className="justify-start"
            onClick={() => onSnooze(new Date(Date.now() + 3 * 3_600_000).toISOString())}
            size="xs"
            variant="ghost"
          >
            <ClockIcon className="size-3.5 text-amber-500" />
            <span className="flex-1 text-left">{t("inbox.snoozeLaterToday")}</span>
          </Button>
          <Button
            className="justify-start"
            onClick={() => onSnooze(computeTomorrowMorningIso())}
            size="xs"
            variant="ghost"
          >
            <SunIcon className="size-3.5 text-sky-500" />
            <span className="flex-1 text-left">{t("inbox.snoozeTomorrowMorning")}</span>
            <span className="font-mono text-[11px] text-muted-foreground">
              {formatTimestamp(`${tomorrowDate}T12:00:00`, { variant: "month-day" })}
            </span>
          </Button>
          <Button
            className="justify-start"
            onClick={() => onSnooze(buildLocalPresetIso(nextMondayDate, 9))}
            size="xs"
            variant="ghost"
          >
            <MoonIcon className="size-3.5 text-indigo-500" />
            <span className="flex-1 text-left">{t("inbox.snoozeNextMonday")}</span>
            <span className="font-mono text-[11px] text-muted-foreground">
              {formatTimestamp(`${nextMondayDate}T12:00:00`, { variant: "month-day" })}
            </span>
          </Button>
          <div className="mt-1 border-t border-border/60 pt-2">
            <DatePicker
              ariaLabel={t("inbox.snoozeCustomDate")}
              className="w-full"
              onChange={(nextDate) => {
                if (!nextDate) {
                  onCustomSnoozeDateChange("");
                  return;
                }
                const effectiveDate = nextDate < tomorrowDate ? tomorrowDate : nextDate;
                onCustomSnoozeDateChange(effectiveDate);
                onSnooze(buildLocalPresetIso(effectiveDate, 9));
              }}
              placeholder={t("inbox.snoozeCustomDate")}
              size="xs"
              value={customSnoozeDate}
            />
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function InboxTriageMetaControls(props: InboxTriageMetaControlsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      {props.item.snoozedUntil && (
        <Button loading={props.snoozePending} onClick={() => props.onSnooze(null)} size="xs" variant="ghost">
          <BellRingIcon />
          <span>{t("inbox.wakeUp")}</span>
        </Button>
      )}
      <InboxSnoozePopover
        customSnoozeDate={props.customSnoozeDate}
        onCustomSnoozeDateChange={props.onCustomSnoozeDateChange}
        onResetCustomSnoozeDate={props.onResetCustomSnoozeDate}
        onSnooze={props.onSnooze}
        onSnoozePopoverOpenChange={props.onSnoozePopoverOpenChange}
        snoozePopoverOpen={props.snoozePopoverOpen}
        todayStr={props.todayStr}
      />
      <Button
        loading={props.unreadPending}
        onClick={props.onToggleUnread}
        size="xs"
        title={props.item.unread ? t("inbox.markRead") : t("inbox.markUnread")}
        variant="ghost"
      >
        {props.item.unread ? <MailOpenIcon /> : <MailIcon />}
        <span className="hidden md:inline">
          {props.item.unread ? t("inbox.markRead") : t("inbox.markUnread")}
        </span>
      </Button>
    </>
  );
}
