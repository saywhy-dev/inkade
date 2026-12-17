import React from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";

export type MobileBadgeTone =
  | "default"
  | "accent"
  | "success"
  | "warning"
  | "destructive"
  | "info";

export type MobileBadgeSize = "sm" | "md";

export interface MobileBadgeProps {
  readonly label: string;
  readonly tone?: MobileBadgeTone | undefined;
  readonly size?: MobileBadgeSize | undefined;
  readonly dotColor?: string | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly rounded?: "pill" | "control" | undefined;
  readonly uppercase?: boolean | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
  readonly accessibilityLabel?: string | undefined;
}

export interface MobileBadgeColors {
  readonly backgroundColor: string;
  readonly textColor: string;
}

/**
 * Resolves semantic background and text colors for a read-only badge tone.
 */
export function resolveMobileBadgeColors(
  theme: Pick<MobileTheme, "colors">,
  tone: MobileBadgeTone,
): MobileBadgeColors {
  switch (tone) {
    case "accent":
      return { backgroundColor: theme.colors.actionTintSubtle, textColor: theme.colors.actionTint };
    case "success":
      return { backgroundColor: theme.colors.successSubtle, textColor: theme.colors.success };
    case "warning":
      return { backgroundColor: theme.colors.warningSubtle, textColor: theme.colors.warning };
    case "destructive":
      return { backgroundColor: theme.colors.destructiveSubtle, textColor: theme.colors.destructive };
    case "info":
      return { backgroundColor: theme.colors.infoSubtle, textColor: theme.colors.info };
    case "default":
      return { backgroundColor: theme.colors.subtleSurface, textColor: theme.colors.foreground };
  }
}

function resolveBadgeRadius(
  theme: Pick<MobileTheme, "radii">,
  rounded: "pill" | "control",
): number {
  return rounded === "control" ? theme.radii.control : theme.radii.pill;
}

/**
 * Lightweight borderless pill badge for status, tag, space, and count indicators.
 */
export function MobileBadge({
  label,
  tone = "default",
  size = "sm",
  dotColor,
  icon,
  rounded = "pill",
  uppercase = false,
  style,
  testID,
  accessibilityLabel,
}: MobileBadgeProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const colors = resolveMobileBadgeColors(theme, tone);
  const compact = size === "sm";

  return (
    <View
      testID={testID}
      accessibilityLabel={accessibilityLabel ?? label}
      style={[
        styles.badge,
        compact ? styles.badgeSm : styles.badgeMd,
        {
          backgroundColor: colors.backgroundColor,
          borderRadius: resolveBadgeRadius(theme, rounded),
        },
        style,
      ]}
    >
      {dotColor ? (
        <View
          style={[
            styles.dot,
            { backgroundColor: dotColor, borderRadius: theme.radii.pill },
          ]}
        />
      ) : null}
      {icon}
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.2}
        style={[
          styles.label,
          compact ? styles.labelSm : styles.labelMd,
          uppercase ? styles.uppercase : undefined,
          { color: colors.textColor },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 5,
  },
  badgeSm: {
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  badgeMd: {
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  dot: {
    width: 6,
    height: 6,
  },
  label: {
    flexShrink: 1,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  labelSm: {
    fontSize: 11,
    lineHeight: 14,
  },
  labelMd: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  uppercase: {
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
});
