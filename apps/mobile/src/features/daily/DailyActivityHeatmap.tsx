import { useInkadeTranslation } from "@inkade/i18n";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  build12WeekHeatmapGrid,
  type DailyHeatmapDocInput,
  type HeatmapIntensityLevel,
} from "./daily-helpers.ts";

export interface DailyActivityHeatmapProps {
  readonly docs: readonly DailyHeatmapDocInput[];
  readonly selectedDate: string;
  readonly todayDate: string;
  readonly onSelectDate: (isoDate: string) => void;
  readonly testID?: string | undefined;
}

const LEVEL_FILL_OPACITY: Readonly<Record<HeatmapIntensityLevel, number>> = {
  0: 0,
  1: 0.28,
  2: 0.52,
  3: 0.78,
  4: 1,
};

/**
 * Flomo-inspired compact 12-week x 7-day rounded-square activity heatmap.
 * Outlines today's cell in a crisp high-contrast stroke and jumps to any tapped day.
 */
export function DailyActivityHeatmap({
  docs,
  selectedDate,
  todayDate,
  onSelectDate,
  testID,
}: DailyActivityHeatmapProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const grid = useMemo(
    () => build12WeekHeatmapGrid(docs, todayDate),
    [docs, todayDate],
  );

  return (
    <View
      testID={testID ?? "daily-activity-heatmap"}
      style={[
        styles.section,
        { borderTopColor: theme.colors.border },
      ]}
    >
      <View style={styles.headerRow}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.title, { color: theme.colors.foreground }]}
        >
          {t("mobile.daily.heatmapTitle")}
        </Text>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.activeDays, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.daily.heatmapActiveDays", { count: grid.activeDays })}
        </Text>
      </View>

      <View style={styles.columnsRow}>
        {grid.weeks.map((week) => (
          <View key={`hm-wk-${week.weekIndex}`} style={styles.weekColumn}>
            {week.days.map((cell) => {
              const fillOpacity = LEVEL_FILL_OPACITY[cell.level];
              const isSelected = cell.isoDate === selectedDate;
              let strokeColor = "transparent";
              let strokeWidth = 0;
              if (cell.isToday) {
                strokeColor = theme.colors.foreground;
                strokeWidth = 1.5;
              } else if (isSelected) {
                strokeColor = theme.colors.primary;
                strokeWidth = 1.5;
              }

              return (
                <Pressable
                  key={cell.isoDate}
                  testID={`daily-heatmap-cell-${cell.isoDate}`}
                  accessibilityRole="button"
                  accessibilityLabel={cell.isoDate}
                  accessibilityState={{ selected: isSelected, disabled: cell.isFuture }}
                  disabled={cell.isFuture}
                  hitSlop={4}
                  onPress={() => {
                    void triggerSelectionHaptic(hapticsEnabled);
                    onSelectDate(cell.isoDate);
                  }}
                  style={({ pressed }) => {
                    let cellOpacity = 1;
                    if (cell.isFuture) {
                      cellOpacity = 0.3;
                    } else if (pressed) {
                      cellOpacity = 0.72;
                    }
                    return [
                      styles.cell,
                      {
                        backgroundColor: theme.colors.muted,
                        borderColor: strokeColor,
                        borderWidth: strokeWidth,
                        opacity: cellOpacity,
                      },
                    ];
                  }}
                >
                  {fillOpacity > 0 ? (
                    <View
                      pointerEvents="none"
                      style={[
                        styles.cellFill,
                        {
                          backgroundColor: theme.colors.primary,
                          opacity: fillOpacity,
                        },
                      ]}
                    />
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 14,
    gap: 10,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  title: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
  activeDays: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  columnsRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 4,
  },
  weekColumn: {
    flex: 1,
    gap: 4,
  },
  cell: {
    width: "100%",
    aspectRatio: 1,
    borderRadius: 3,
    overflow: "hidden",
    position: "relative",
  },
  cellFill: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
});
