import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";

export type MobileProgressBarTone = "accent" | "success" | "warning" | "destructive" | "info";

export interface MobileProgressBarProps {
  readonly value?: number | undefined;
  readonly height?: number | undefined;
  readonly tone?: MobileProgressBarTone | undefined;
  readonly trackColor?: string | undefined;
  readonly fillColor?: string | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
}

/** Clamps a 0..1 progress value into an integer 0..100 percentage. */
export function resolveMobileProgressPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value * 100)));
}

function resolveProgressToneColor(theme: Pick<MobileTheme, "colors">, tone: MobileProgressBarTone): string {
  switch (tone) {
    case "success":
      return theme.colors.success;
    case "warning":
      return theme.colors.warning;
    case "destructive":
      return theme.colors.destructive;
    case "info":
      return theme.colors.info;
    case "accent":
      return theme.colors.actionTint;
  }
}

export function MobileProgressBar({
  value,
  height = 4,
  tone = "accent",
  trackColor,
  fillColor,
  accessibilityLabel,
  style,
  testID,
}: MobileProgressBarProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const percent = resolveMobileProgressPercent(value ?? 0);

  return (
    <View
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min: 0, max: 100, now: percent }}
      style={[
        styles.track,
        {
          height,
          borderRadius: theme.radii.pill,
          backgroundColor: trackColor ?? theme.colors.trough,
        },
        style,
      ]}
    >
      <View
        testID={testID ? `${testID}-fill` : undefined}
        style={[
          styles.fill,
          {
            height,
            width: `${percent}%`,
            borderRadius: theme.radii.pill,
            backgroundColor: fillColor ?? resolveProgressToneColor(theme, tone),
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  track: { width: "100%", overflow: "hidden" },
  fill: { height: 4 },
});
