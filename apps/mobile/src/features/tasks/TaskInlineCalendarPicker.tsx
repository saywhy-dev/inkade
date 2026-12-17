import {
  formatDailyMonthYearLabel,
  formatDailyWeekdayShort,
  formatLocalIsoDate,
  parseIsoToLocalCalendarDate,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileChip,
  resolveCompactHitSlop,
  resolveMobileTouchTarget,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { computeTomorrowIsoDate } from "./task-helpers.ts";

export interface TaskInlineCalendarPickerProps {
  readonly title: string;
  readonly selectedDate: string | null;
  readonly todayIso: string;
  readonly testIDPrefix?: string | undefined;
  readonly onSelectDate: (isoDate: string | null) => void;
  readonly onClose: () => void;
}

interface TaskCalendarCell {
  readonly isoDate: string;
  readonly dayOfMonth: number;
  readonly inCurrentMonth: boolean;
  readonly isSelected: boolean;
  readonly isToday: boolean;
}

const WEEKDAY_INDICES = [0, 1, 2, 3, 4, 5, 6] as const;

function buildTaskCalendarGrid(
  year: number,
  monthIndex0: number,
  selectedDate: string | null,
  todayIso: string,
): readonly TaskCalendarCell[] {
  const firstOfMonth = new Date(year, monthIndex0, 1);
  const startOffset = firstOfMonth.getDay();
  const daysInMonth = new Date(year, monthIndex0 + 1, 0).getDate();
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
  const gridStart = new Date(year, monthIndex0, 1 - startOffset);
  const cells: TaskCalendarCell[] = [];

  for (let index = 0; index < totalCells; index += 1) {
    const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + index);
    const isoDate = formatLocalIsoDate(date);
    cells.push({
      isoDate,
      dayOfMonth: date.getDate(),
      inCurrentMonth: date.getMonth() === monthIndex0 && date.getFullYear() === year,
      isSelected: selectedDate !== null && isoDate === selectedDate,
      isToday: isoDate === todayIso,
    });
  }
  return cells;
}

export function TaskInlineCalendarPicker({
  title,
  selectedDate,
  todayIso,
  testIDPrefix = "task-date-picker",
  onSelectDate,
  onClose,
}: TaskInlineCalendarPickerProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const minTouch = resolveMobileTouchTarget(theme);
  const closeHitSlop = resolveCompactHitSlop(20, minTouch, 12);
  const navHitSlop = resolveCompactHitSlop(40, minTouch, 6);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const locale = i18n.language || "en-US";

  const anchorIso = selectedDate ?? todayIso;
  const [cursor, setCursor] = useState(() => {
    const parsed = parseIsoToLocalCalendarDate(anchorIso);
    return { year: parsed.getFullYear(), monthIndex0: parsed.getMonth() };
  });

  useEffect(() => {
    const parsed = parseIsoToLocalCalendarDate(anchorIso);
    setCursor({ year: parsed.getFullYear(), monthIndex0: parsed.getMonth() });
  }, [anchorIso]);

  const tomorrowIso = useMemo(() => computeTomorrowIsoDate(todayIso), [todayIso]);
  const cells = useMemo(
    () => buildTaskCalendarGrid(cursor.year, cursor.monthIndex0, selectedDate, todayIso),
    [cursor.monthIndex0, cursor.year, selectedDate, todayIso],
  );
  const monthTitle = useMemo(
    () => formatDailyMonthYearLabel(cursor.year, cursor.monthIndex0, locale),
    [cursor.monthIndex0, cursor.year, locale],
  );
  const weekdayLabels = useMemo(
    () => WEEKDAY_INDICES.map((idx) => formatDailyWeekdayShort(idx, locale)),
    [locale],
  );

  const handlePick = (nextDate: string | null): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    onSelectDate(nextDate);
    onClose();
  };

  const handleShiftMonth = (delta: number): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    setCursor((prev) => {
      const shifted = new Date(prev.year, prev.monthIndex0 + delta, 1);
      return { year: shifted.getFullYear(), monthIndex0: shifted.getMonth() };
    });
  };

  return (
    <View
      testID={testIDPrefix}
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.trough,
          borderRadius: theme.radii.card,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.surfaceRim,
          padding: 12,
        },
      ]}
    >
      <View style={styles.topRow}>
        <Text maxFontSizeMultiplier={1.2} style={[styles.title, { color: theme.colors.foreground }]}>
          {title}
        </Text>
        <Pressable
          testID={`${testIDPrefix}-close`}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.close")}
          onPress={onClose}
          hitSlop={closeHitSlop}
          style={styles.closeBtn}
        >
          <Text style={[styles.closeLabel, { color: theme.colors.actionTint }]}>
            {t("mobile.common.done")}
          </Text>
        </Pressable>
      </View>

      <View style={styles.quickRow}>
        <MobileChip
          testID={`${testIDPrefix}-today`}
          label={t("mobile.tasks.dueDateToday")}
          selected={selectedDate === todayIso}
          onPress={() => handlePick(todayIso)}
        />
        <MobileChip
          testID={`${testIDPrefix}-tomorrow`}
          label={t("mobile.tasks.dueDateTomorrow")}
          selected={selectedDate === tomorrowIso}
          onPress={() => handlePick(tomorrowIso)}
        />
        {selectedDate !== null ? (
          <MobileChip
            testID={`${testIDPrefix}-clear`}
            label={t("mobile.tasks.dueDateClear")}
            tone="warning"
            onPress={() => handlePick(null)}
          />
        ) : null}
      </View>

      <View style={styles.monthHeader}>
        <Pressable
          testID={`${testIDPrefix}-prev-month`}
          accessibilityRole="button"
          accessibilityLabel={t("daily.prevMonth")}
          hitSlop={navHitSlop}
          onPress={() => handleShiftMonth(-1)}
          style={[styles.monthNavBtn, { minWidth: minTouch, minHeight: minTouch }]}
        >
          <AltArrowLeftIcon size={18} color={theme.colors.statusIconForeground} />
        </Pressable>
        <Text maxFontSizeMultiplier={1.2} style={[styles.monthTitle, { color: theme.colors.foreground }]}>
          {monthTitle}
        </Text>
        <Pressable
          testID={`${testIDPrefix}-next-month`}
          accessibilityRole="button"
          accessibilityLabel={t("daily.nextMonth")}
          hitSlop={navHitSlop}
          onPress={() => handleShiftMonth(1)}
          style={[styles.monthNavBtn, { minWidth: minTouch, minHeight: minTouch }]}
        >
          <AltArrowRightIcon size={18} color={theme.colors.statusIconForeground} />
        </Pressable>
      </View>

      <View style={styles.weekdayRow}>
        {weekdayLabels.map((label, idx) => (
          <View key={`wk-${idx}`} style={styles.weekdayCell}>
            <Text style={[styles.weekdayText, { color: theme.colors.mutedForeground }]}>
              {label}
            </Text>
          </View>
        ))}
      </View>

      <View style={styles.grid}>
        {cells.map((cell) => {
          let textColor = theme.colors.foreground;
          if (cell.isSelected) textColor = theme.colors.actionTintOnSolid;
          else if (!cell.inCurrentMonth) textColor = theme.colors.mutedForeground;
          else if (cell.isToday) textColor = theme.colors.todayFlag;

          const baseOpacity = cell.inCurrentMonth ? 1 : 0.45;

          return (
            <Pressable
              key={cell.isoDate}
              testID={`${testIDPrefix}-day-${cell.isoDate}`}
              accessibilityRole="button"
              accessibilityLabel={cell.isoDate}
              accessibilityState={{ selected: cell.isSelected }}
              onPress={() => handlePick(cell.isoDate)}
              style={({ pressed }) => [
                styles.dayCell,
                { minHeight: minTouch, opacity: pressed ? 0.72 : baseOpacity },
              ]}
            >
              <View
                style={[
                  styles.dayCircle,
                  {
                    borderRadius: 16,
                    backgroundColor: cell.isSelected ? theme.colors.actionTint : "transparent",
                  },
                ]}
              >
                <Text
                  style={[
                    styles.dayText,
                    theme.typography.tabularNums,
                    { color: textColor, fontWeight: cell.isSelected || cell.isToday ? "700" : "500" },
                  ]}
                >
                  {String(cell.dayOfMonth)}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 10 },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  closeBtn: { minHeight: 28, justifyContent: "center" },
  closeLabel: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  quickRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  monthHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  monthNavBtn: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  monthTitle: { fontSize: 14.5, lineHeight: 19, fontWeight: "600" },
  weekdayRow: { flexDirection: "row" },
  weekdayCell: { flex: 1, alignItems: "center", paddingVertical: 2 },
  weekdayText: { fontSize: 12, lineHeight: 16, fontWeight: "600" },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  dayCell: { width: "14.2857%", minHeight: 44, alignItems: "center", justifyContent: "center" },
  dayCircle: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  dayText: { fontSize: 13.5, lineHeight: 18 },
});
