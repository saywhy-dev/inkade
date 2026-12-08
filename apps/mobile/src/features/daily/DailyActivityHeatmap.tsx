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

const HEATMAP_LEGEND_LEVELS: readonly HeatmapIntensityLevel[] = [0, 1, 2, 3, 4] as const;

/**
 * Flomo-inspired compact 12-week x 7-day rounded-square activity heatmap.
 * Outlines today's cell in a harmonized `actionTint` ring and jumps to any tapped day.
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
        { borderTopColor: theme.colors.hairline },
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
                strokeColor = theme.colors.actionTint;
                strokeWidth = 1.5;
              } else if (isSelected) {
                strokeColor = theme.colors.actionTint;
                strokeWidth = 1.5;
              } else if (cell.level === 0) {
                strokeColor = theme.colors.hairline;
                strokeWidth = StyleSheet.hairlineWidth;
              }

              const fillOverlay =
                fillOpacity > 0 ? (
                  <View
                    pointerEvents="none"
                    style={[
                      styles.cellFill,
                      {
                        backgroundColor: theme.colors.actionTint,
                        opacity: fillOpacity,
                      },
                    ]}
                  />
                ) : null;

              const cellContent = cell.isToday ? (
                <View
                  pointerEvents="none"
                  style={[
                    styles.todayCellInner,
                    { backgroundColor: theme.colors.subtleSurface },
                  ]}
                >
                  {fillOverlay}
                </View>
              ) : (
                fillOverlay
              );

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
                      cell.isToday ? styles.todayCell : undefined,
                      {
                        backgroundColor: cell.isToday
                          ? theme.colors.canvas
                          : theme.colors.subtleSurface,
                        borderColor: strokeColor,
                        borderWidth: strokeWidth,
                        opacity: cellOpacity,
                      },
                    ];
                  }}
                >
                  {cellContent}
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>

      <View testID="daily-heatmap-legend" style={styles.legendRow}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.15}
          style={[styles.legendLabel, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.daily.heatmapLess")}
        </Text>
        <View style={styles.legendSwatches}>
          {HEATMAP_LEGEND_LEVELS.map((level) => {
            const fillOpacity = LEVEL_FILL_OPACITY[level];
            return (
              <View
                key={`legend-${level}`}
                style={[
                  styles.legendCell,
                  {
                    backgroundColor: theme.colors.subtleSurface,
                    borderColor: level === 0 ? theme.colors.hairline : "transparent",
                    borderWidth: level === 0 ? StyleSheet.hairlineWidth : 0,
                  },
                ]}
              >
                {fillOpacity > 0 ? (
                  <View
                    style={[
                      styles.cellFill,
                      {
                        backgroundColor: theme.colors.actionTint,
                        opacity: fillOpacity,
                      },
                    ]}
                  />
                ) : null}
              </View>
            );
          })}
        </View>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.15}
          style={[styles.legendLabel, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.daily.heatmapMore")}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
    gap: 8,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  title: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "600",
  },
  activeDays: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  columnsRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 3,
  },
  weekColumn: {
    flex: 1,
    alignItems: "center",
    gap: 3,
  },
  cell: {
    width: "100%",
    maxWidth: 18,
    height: 15,
    borderRadius: 3,
    overflow: "hidden",
    position: "relative",
  },
  todayCell: {
    padding: 1.5,
    borderRadius: 4.5,
  },
  todayCellInner: {
    flex: 1,
    width: "100%",
    borderRadius: 2.5,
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
  legendRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
    paddingTop: 2,
  },
  legendLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
  },
  legendSwatches: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  legendCell: {
    width: 12,
    height: 12,
    borderRadius: 3,
    overflow: "hidden",
    position: "relative",
  },
});
