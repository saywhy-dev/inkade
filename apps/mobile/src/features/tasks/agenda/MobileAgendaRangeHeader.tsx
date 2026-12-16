/**
 * Agenda range header: focused range label, return-to-today chip, previous/next paging,
 * and the Day / 3-Day segmented switch.
 */
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileChip,
  MobileSegmentedControl,
  type MobileSegmentedOption,
} from "../../../components/native/index.ts";
import { useMobileTheme } from "../../../theme/ThemeProvider.tsx";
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
      <View style={styles.titleRow}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.25}
          style={[styles.rangeLabel, { color: theme.colors.foreground }]}
          testID="agenda-range-label"
        >
          {rangeLabel}
        </Text>
        <MobileChip
          testID="agenda-today-btn"
          label={t("mobile.agenda.today")}
          selected={focusDate === todayIso}
          onPress={() => onChangeFocusDate(todayIso)}
        />
      </View>
      <View style={styles.navRow}>
        <Pressable
          testID="agenda-prev-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.agenda.previousRange")}
          hitSlop={8}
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
          <AltArrowLeftIcon size={17} color={theme.colors.foreground} />
        </Pressable>
        <View style={styles.modeSwitch}>
          <MobileSegmentedControl
            variant="chips"
            options={modeOptions}
            value={mode}
            onChange={onChangeMode}
            accessibilityLabel={t("mobile.agenda.rangeModeLabel")}
            testID="agenda-range-mode"
          />
        </View>
        <Pressable
          testID="agenda-next-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.agenda.nextRange")}
          hitSlop={8}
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
          <AltArrowRightIcon size={17} color={theme.colors.foreground} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingTop: 10, paddingBottom: 8, gap: 8 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  rangeLabel: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: "700" },
  navRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  navButton: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  modeSwitch: { flex: 1 },
});
