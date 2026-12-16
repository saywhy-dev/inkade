import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import { formatWeekdayShort, type DailyStripDay } from "./daily-helpers.ts";

interface StripDayVisuals {
  readonly pillBg: string;
  readonly pillBorderWidth: number;
  readonly pillBorderColor: string;
  readonly dayNumColor: string;
  readonly weekdayColor: string;
  readonly dotColor: string;
  readonly dotOpacity: number;
}

function resolveStripDayVisuals(
  day: DailyStripDay,
  isPopulated: boolean,
  theme: MobileTheme,
): StripDayVisuals {
  let pillBg = "transparent";
  let pillBorderWidth = 0;
  let pillBorderColor = "transparent";
  let dayNumColor = theme.colors.foreground;
  let weekdayColor = theme.colors.mutedForeground;

  if (day.isSelected && day.isToday) {
    pillBg = theme.colors.actionTint;
    dayNumColor = theme.colors.actionTintOnSolid;
    weekdayColor = theme.colors.actionTint;
  } else if (day.isSelected) {
    pillBg = theme.isDark ? theme.colors.elevatedSurface : theme.colors.subtleSurface;
    pillBorderWidth = StyleSheet.hairlineWidth;
    pillBorderColor = theme.colors.surfaceRim;
    dayNumColor = theme.colors.foreground;
    weekdayColor = theme.colors.foreground;
  } else if (day.isToday) {
    dayNumColor = theme.colors.foreground;
    weekdayColor = theme.colors.foreground;
  }

  let dotColor = "transparent";
  let dotOpacity = 0;
  if (day.isToday && !day.isSelected) {
    dotColor = theme.colors.actionTint;
    dotOpacity = 1;
  } else if (day.isSelected && isPopulated) {
    dotColor = theme.colors.actionTint;
    dotOpacity = 1;
  } else if (isPopulated) {
    dotColor = theme.colors.mutedForeground;
    dotOpacity = 0.45;
  }

  return { pillBg, pillBorderWidth, pillBorderColor, dayNumColor, weekdayColor, dotColor, dotOpacity };
}

export interface DailySevenDayStripProps {
  readonly stripDays: readonly DailyStripDay[];
  readonly populatedDates: ReadonlySet<string>;
  readonly locale: string;
  readonly hapticsEnabled: boolean;
  readonly onSelectDate: (isoDate: string) => void;
}

export function DailySevenDayStrip({
  stripDays,
  populatedDates,
  locale,
  hapticsEnabled,
  onSelectDate,
}: DailySevenDayStripProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const sharpRadii = theme.radii.pill === 0;

  return (
    <View
      style={[
        styles.stripContainer,
        {
          paddingHorizontal: theme.spacing.screenX,
          backgroundColor: theme.colors.canvas,
          borderBottomColor: theme.colors.hairline,
        },
      ]}
    >
      <View accessibilityLabel={t("daily.weekStripAria")} style={styles.stripRow}>
        {stripDays.map((day) => {
          const visuals = resolveStripDayVisuals(day, populatedDates.has(day.isoDate), theme);
          return (
            <Pressable
              key={day.isoDate}
              accessibilityRole="button"
              accessibilityLabel={day.isoDate}
              accessibilityState={{ selected: day.isSelected }}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onSelectDate(day.isoDate);
              }}
              style={({ pressed }) => [styles.stripDayBtn, { opacity: pressed ? 0.72 : 1 }]}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.15}
                style={[
                  styles.stripWeekday,
                  { color: visuals.weekdayColor, fontWeight: day.isSelected || day.isToday ? "600" : "500" },
                ]}
              >
                {formatWeekdayShort(day.weekdayIndex, locale)}
              </Text>
              <View
                style={[
                  styles.stripDayPill,
                  {
                    backgroundColor: visuals.pillBg,
                    borderWidth: visuals.pillBorderWidth,
                    borderColor: visuals.pillBorderColor,
                    borderRadius: sharpRadii ? 0 : 11,
                  },
                ]}
              >
                <Text
                  maxFontSizeMultiplier={1.2}
                  style={[
                    styles.stripDayNum,
                    theme.typography.tabularNums,
                    { color: visuals.dayNumColor, fontWeight: day.isSelected || day.isToday ? "700" : "500" },
                  ]}
                >
                  {String(day.dayOfMonth)}
                </Text>
              </View>
              <View
                style={[
                  styles.presenceDot,
                  { backgroundColor: visuals.dotColor, opacity: visuals.dotOpacity },
                ]}
              />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stripContainer: { paddingTop: 2, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  stripRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 },
  stripDayBtn: {
    flex: 1,
    minHeight: 58,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 2,
    gap: 4,
  },
  stripWeekday: { fontSize: 12, lineHeight: 15 },
  stripDayPill: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  stripDayNum: { fontSize: 14.5, lineHeight: 18, textAlign: "center" },
  presenceDot: { width: 4, height: 4, borderRadius: 2 },
});
