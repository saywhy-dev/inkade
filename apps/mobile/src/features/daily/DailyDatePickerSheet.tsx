import { formatLocalIsoDate, parseIsoToLocalCalendarDate, shiftLocalCalendarDate } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileBottomSheet, MobileChip } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { DailyActivityHeatmap } from "./DailyActivityHeatmap.tsx";
import {
  buildMonthCalendarGrid,
  formatMonthYearLabel,
  formatWeekdayShort,
  shiftCalendarMonth,
  type DailyCalendarCell,
  type DailyHeatmapDocInput,
} from "./daily-helpers.ts";

export interface DailyDatePickerSheetProps {
  readonly visible: boolean;
  readonly selectedDate: string;
  readonly todayDate: string;
  readonly documents?: readonly DailyHeatmapDocInput[] | undefined;
  readonly onSelectDate: (isoDate: string) => void;
  readonly onClose: () => void;
}

const WEEKDAY_INDICES = [0, 1, 2, 3, 4, 5, 6] as const;

function DailyMonthGridView({
  weekdayLabels,
  cells,
  onPickDate,
}: {
  readonly weekdayLabels: readonly string[];
  readonly cells: readonly DailyCalendarCell[];
  readonly onPickDate: (isoDate: string) => void;
}): React.ReactElement {
  const { theme } = useMobileTheme();

  return (
    <>
      <View style={styles.weekdayRow}>
        {weekdayLabels.map((label, idx) => (
          <View key={`wk-${idx}`} style={styles.weekdayCell}>
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.weekdayText, { color: theme.colors.mutedForeground }]}
            >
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

          const cellOpacity = cell.inCurrentMonth ? 1 : 0.48;
          return (
            <Pressable
              key={cell.isoDate}
              accessibilityRole="button"
              accessibilityLabel={cell.isoDate}
              accessibilityState={{ selected: cell.isSelected }}
              onPress={() => onPickDate(cell.isoDate)}
              style={({ pressed }) => [styles.dayCell, { opacity: pressed ? 0.72 : cellOpacity }]}
            >
              <View
                style={[
                  styles.dayCircle,
                  {
                    borderRadius: theme.radii.pill === 0 ? 0 : 18,
                    backgroundColor: cell.isSelected ? theme.colors.actionTint : "transparent",
                  },
                ]}
              >
                <Text
                  maxFontSizeMultiplier={1.2}
                  style={[
                    styles.dayText,
                    theme.typography.tabularNums,
                    { color: textColor, fontWeight: cell.isSelected || cell.isToday ? "700" : "500" },
                  ]}
                >
                  {String(cell.dayOfMonth)}
                </Text>
              </View>
              <View
                style={[
                  styles.todayDot,
                  {
                    backgroundColor:
                      cell.isToday && !cell.isSelected ? theme.colors.todayFlag : "transparent",
                  },
                ]}
              />
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

function DailyMonthHeader({
  monthTitle,
  onShiftMonth,
}: {
  readonly monthTitle: string;
  readonly onShiftMonth: (delta: number) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View style={styles.monthHeader}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("daily.prevMonth")}
        onPress={() => onShiftMonth(-1)}
        style={({ pressed }) => [
          styles.monthNavBtn,
          { borderRadius: theme.radii.control },
          pressed ? { backgroundColor: theme.colors.subtleSurface } : undefined,
        ]}
      >
        <AltArrowLeftIcon size={20} color={theme.colors.statusIconForeground} />
      </Pressable>
      <Text maxFontSizeMultiplier={1.25} style={[styles.monthTitle, { color: theme.colors.foreground }]}>
        {monthTitle}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("daily.nextMonth")}
        onPress={() => onShiftMonth(1)}
        style={({ pressed }) => [
          styles.monthNavBtn,
          { borderRadius: theme.radii.control },
          pressed ? { backgroundColor: theme.colors.subtleSurface } : undefined,
        ]}
      >
        <AltArrowRightIcon size={20} color={theme.colors.statusIconForeground} />
      </Pressable>
    </View>
  );
}

export function DailyDatePickerSheet({
  visible,
  selectedDate,
  todayDate,
  documents,
  onSelectDate,
  onClose,
}: DailyDatePickerSheetProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const initialDate = useMemo(() => parseIsoToLocalCalendarDate(selectedDate), [selectedDate]);
  const [cursor, setCursor] = useState(() => ({
    year: initialDate.getFullYear(),
    monthIndex0: initialDate.getMonth(),
  }));

  useEffect(() => {
    if (!visible) return;
    const parsed = parseIsoToLocalCalendarDate(selectedDate);
    setCursor({ year: parsed.getFullYear(), monthIndex0: parsed.getMonth() });
  }, [selectedDate, visible]);

  const todayRef = useMemo(() => parseIsoToLocalCalendarDate(todayDate), [todayDate]);
  const yesterdayIso = useMemo(
    () => formatLocalIsoDate(shiftLocalCalendarDate(todayRef, -1)),
    [todayRef],
  );
  const tomorrowIso = useMemo(
    () => formatLocalIsoDate(shiftLocalCalendarDate(todayRef, 1)),
    [todayRef],
  );
  const cells = useMemo(
    () => buildMonthCalendarGrid(cursor.year, cursor.monthIndex0, selectedDate, todayDate),
    [cursor.monthIndex0, cursor.year, selectedDate, todayDate],
  );
  const monthTitle = useMemo(
    () => formatMonthYearLabel(cursor.year, cursor.monthIndex0, locale),
    [cursor.monthIndex0, cursor.year, locale],
  );
  const weekdayLabels = useMemo(
    () => WEEKDAY_INDICES.map((idx) => formatWeekdayShort(idx, locale)),
    [locale],
  );

  const handlePickDate = (isoDate: string): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    onSelectDate(isoDate);
    onClose();
  };
  const handleShiftMonth = (delta: number): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    setCursor((prev) => shiftCalendarMonth(prev.year, prev.monthIndex0, delta));
  };

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="tall"
      title={t("mobile.daily.calendarPicker")}
    >
      <View style={styles.body}>
        <View style={styles.quickJumpRow}>
          <MobileChip
            label={t("mobile.daily.yesterday")}
            selected={selectedDate === yesterdayIso}
            onPress={() => handlePickDate(yesterdayIso)}
          />
          <MobileChip
            label={t("mobile.daily.today")}
            selected={selectedDate === todayDate}
            onPress={() => handlePickDate(todayDate)}
          />
          <MobileChip
            label={t("mobile.daily.tomorrow")}
            selected={selectedDate === tomorrowIso}
            onPress={() => handlePickDate(tomorrowIso)}
          />
        </View>
        <DailyMonthHeader monthTitle={monthTitle} onShiftMonth={handleShiftMonth} />
        <DailyMonthGridView weekdayLabels={weekdayLabels} cells={cells} onPickDate={handlePickDate} />
        <DailyActivityHeatmap
          docs={documents ?? []}
          selectedDate={selectedDate}
          todayDate={todayDate}
          onSelectDate={handlePickDate}
        />
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14, paddingBottom: 12 },
  quickJumpRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  monthHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  monthNavBtn: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  monthTitle: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  weekdayRow: { flexDirection: "row", alignItems: "center" },
  weekdayCell: { flex: 1, alignItems: "center", paddingVertical: 4 },
  weekdayText: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  dayCell: { width: "14.2857%", minHeight: 48, alignItems: "center", justifyContent: "center", gap: 2 },
  dayCircle: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  todayDot: { width: 4, height: 4, borderRadius: 2 },
  dayText: { fontSize: 15, lineHeight: 19 },
});
