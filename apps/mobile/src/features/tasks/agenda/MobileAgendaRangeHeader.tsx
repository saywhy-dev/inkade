/**
 * Compact single-row Agenda range header: date paging & clickable date picker trigger,
 * return-to-today chip, and the Day / 3-Day segmented switch.
 */
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileChip,
  MobileSegmentedControl,
  resolveCompactHitSlop,
  resolveMobileTouchTarget,
  type MobileSegmentedOption,
} from "../../../components/native/index.ts";
import { useMobileTheme } from "../../../theme/ThemeProvider.tsx";
import { TaskInlineCalendarPicker } from "../TaskInlineCalendarPicker.tsx";
import type { AgendaRangeMode } from "./agenda-geometry.ts";

export interface MobileAgendaRangeHeaderProps {
  readonly mode: AgendaRangeMode;
  readonly focusDate: string;
  readonly todayIso: string;
  readonly rangeLabel: string;
  readonly onChangeMode: (mode: AgendaRangeMode) => void;
  readonly onChangeFocusDate: (date: string) => void;
  readonly onStep: (direction: -1 | 1) => void;
}

export function MobileAgendaRangeHeader({
  mode,
  focusDate,
  todayIso,
  rangeLabel,
  onChangeMode,
  onChangeFocusDate,
  onStep,
}: MobileAgendaRangeHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [pickerOpen, setPickerOpen] = useState(false);
  const minTouch = resolveMobileTouchTarget(theme);
  const navHitSlop = resolveCompactHitSlop(30, minTouch, 6);
  const modeOptions = useMemo<readonly MobileSegmentedOption<AgendaRangeMode>[]>(
    () => [
      { value: "day", label: t("mobile.agenda.rangeDay"), testID: "agenda-range-day" },
      {
        value: "three-day",
        label: t("mobile.agenda.rangeThreeDay"),
        testID: "agenda-range-three-day",
      },
    ],
    [t],
  );

  return (
    <View style={[styles.header, { paddingHorizontal: theme.spacing.screenX }]}>
      <View style={styles.singleRow}>
        <View style={styles.dateCluster}>
          <Pressable
            testID="agenda-prev-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.agenda.previousRange")}
            hitSlop={navHitSlop}
            onPress={() => onStep(-1)}
            style={({ pressed }) => [
              styles.navButton,
              {
                backgroundColor: theme.colors.subtleSurface,
                opacity: pressed ? 0.7 : 1,
                borderRadius: theme.radii.pill,
              },
            ]}
          >
            <AltArrowLeftIcon size={15} color={theme.colors.foreground} />
          </Pressable>
          <Pressable
            testID="agenda-date-picker-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.daily.calendarPicker")}
            hitSlop={4}
            onPress={() => setPickerOpen((open) => !open)}
            style={styles.dateTrigger}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.rangeLabel, { color: theme.colors.foreground }]}
              testID="agenda-range-label"
            >
              {rangeLabel}
            </Text>
          </Pressable>
          <Pressable
            testID="agenda-next-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.agenda.nextRange")}
            hitSlop={navHitSlop}
            onPress={() => onStep(1)}
            style={({ pressed }) => [
              styles.navButton,
              {
                backgroundColor: theme.colors.subtleSurface,
                opacity: pressed ? 0.7 : 1,
                borderRadius: theme.radii.pill,
              },
            ]}
          >
            <AltArrowRightIcon size={15} color={theme.colors.foreground} />
          </Pressable>
        </View>

        <View style={styles.controlsCluster}>
          <MobileChip
            testID="agenda-today-btn"
            label={t("mobile.agenda.today")}
            selected={focusDate === todayIso}
            onPress={() => {
              setPickerOpen(false);
              onChangeFocusDate(todayIso);
            }}
          />
          <View style={styles.modeSwitch}>
            <MobileSegmentedControl
              variant="pill"
              options={modeOptions}
              value={mode}
              onChange={onChangeMode}
              accessibilityLabel={t("mobile.agenda.rangeModeLabel")}
              testID="agenda-range-mode"
            />
          </View>
        </View>
      </View>

      {pickerOpen ? (
        <TaskInlineCalendarPicker
          testIDPrefix="agenda-inline-date-picker"
          title={t("mobile.daily.calendarPicker")}
          selectedDate={focusDate}
          todayIso={todayIso}
          onSelectDate={(nextDate) => {
            if (nextDate) onChangeFocusDate(nextDate);
          }}
          onClose={() => setPickerOpen(false)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingTop: 6, paddingBottom: 6, gap: 8 },
  singleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  dateCluster: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  dateTrigger: {
    flexShrink: 1,
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 2,
  },
  rangeLabel: { fontSize: 13.5, lineHeight: 18, fontWeight: "700" },
  navButton: {
    width: 30,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  controlsCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  modeSwitch: { width: 108 },
});
