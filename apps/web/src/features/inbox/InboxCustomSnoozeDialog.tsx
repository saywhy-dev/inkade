import { formatLocalIsoDate, parseIsoToLocalCalendarDate } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Calendar,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@inkade/ui";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import { buildLocalPresetIso } from "./inbox-presenter.ts";
import type { UnifiedInboxItem } from "./types.ts";

export interface InboxCustomSnoozeDialogProps {
  readonly item: UnifiedInboxItem | null;
  readonly todayStr: string;
  readonly pending?: boolean | undefined;
  readonly onClose: () => void;
  readonly onConfirmSnooze: (item: UnifiedInboxItem, untilIso: string) => void;
}

/** Custom date picker dialog triggered from right-click Snooze → Custom date… */
export function InboxCustomSnoozeDialog({
  item,
  todayStr,
  pending = false,
  onClose,
  onConfirmSnooze,
}: InboxCustomSnoozeDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const tomorrowStr = computeDeferTargetDate(todayStr, "tomorrow");
  const defaultDate = useMemo(
    () => parseIsoToLocalCalendarDate(tomorrowStr) ?? new Date(),
    [tomorrowStr],
  );
  const [selectedDay, setSelectedDay] = useState<Date | undefined>(undefined);
  const [month, setMonth] = useState<Date>(defaultDate);

  useEffect(() => {
    if (!item) return;
    setSelectedDay(undefined);
    setMonth(defaultDate);
  }, [defaultDate, item]);

  const formatters = useMemo(() => {
    const captionFmt = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" });
    const weekdayFmt = new Intl.DateTimeFormat(locale, {
      weekday: locale.startsWith("zh") ? "narrow" : "short",
    });
    return {
      formatCaption: (d: Date) => captionFmt.format(d),
      formatWeekdayName: (d: Date) => weekdayFmt.format(d),
    };
  }, [locale]);

  return (
    <Dialog onOpenChange={(open) => { if (!open) onClose(); }} open={item !== null}>
      <DialogPopup className="max-w-xs" data-testid="inbox-custom-snooze-dialog">
        <DialogHeader>
          <DialogTitle>{t("inbox.snoozeCustomDialogTitle")}</DialogTitle>
          <DialogDescription>{t("inbox.snoozeCustomDialogDesc")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex justify-center pt-1 pb-2">
          <Calendar
            className="p-0"
            disabled={{ before: defaultDate }}
            formatters={formatters}
            mode="single"
            month={month}
            onMonthChange={setMonth}
            onSelect={(day) => {
              if (!day || !item) return;
              setSelectedDay(day);
              onConfirmSnooze(item, buildLocalPresetIso(formatLocalIsoDate(day), 9));
              onClose();
            }}
            selected={selectedDay}
            weekStartsOn={1}
          />
        </DialogPanel>
        <DialogFooter className="flex items-center justify-between gap-2">
          <Button
            disabled={pending || !item}
            onClick={() => {
              if (!item) return;
              onConfirmSnooze(item, buildLocalPresetIso(tomorrowStr, 9));
              onClose();
            }}
            size="xs"
            type="button"
            variant="ghost"
          >
            {t("inbox.snoozeTomorrowMorning")}
          </Button>
          <Button onClick={onClose} size="xs" type="button" variant="outline">
            {t("common.cancel")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
