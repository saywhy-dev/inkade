import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  resolveChipColors,
  resolveChipDotStyle,
  resolveCompactHitSlop,
  resolveMobilePressScale,
  resolveMobileTouchTarget,
  type MobileChipTone,
} from "./native-primitive-helpers.ts";

export type { MobileChipTone };

const COMPACT_CHIP_HEIGHT = 32;

export interface MobileChipProps {
  readonly label: string;
  readonly selected?: boolean | undefined;
  readonly onPress?: (() => void) | undefined;
  readonly onLongPress?: (() => void) | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly dotColor?: string | undefined;
  readonly count?: number | undefined;
  readonly tone?: MobileChipTone | undefined;
  readonly disabled?: boolean | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly testID?: string | undefined;
}

export function MobileChip({
  label,
  selected = false,
  onPress,
  onLongPress,
  icon,
  dotColor,
  count,
  tone = "default",
  disabled = false,
  accessibilityLabel,
  testID,
}: MobileChipProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const colors = resolveChipColors(theme, selected, tone);
  const dotStyle = dotColor ? resolveChipDotStyle(dotColor, colors, selected) : null;
  const interactive = Boolean(onPress || onLongPress) && !disabled;
  const hitSlop = resolveCompactHitSlop(COMPACT_CHIP_HEIGHT, resolveMobileTouchTarget(theme), 4);

  const handlePress = () => {
    if (!interactive || !onPress) return;
    void triggerSelectionHaptic(hapticsEnabled);
    onPress();
  };

  const handleLongPress = () => {
    if (!interactive || !onLongPress) return;
    void triggerSelectionHaptic(hapticsEnabled);
    onLongPress();
  };

  return (
    <Pressable
      testID={testID}
      accessibilityRole={onPress || onLongPress ? "button" : undefined}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected, disabled }}
      disabled={!interactive}
      hitSlop={hitSlop}
      onPress={onPress ? handlePress : undefined}
      onLongPress={onLongPress ? handleLongPress : undefined}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: colors.backgroundColor,
          borderColor: colors.borderColor,
          borderWidth: colors.borderColor !== "transparent" ? StyleSheet.hairlineWidth : 0,
          borderRadius: theme.radii.pill,
          opacity: disabled ? 0.45 : 1,
          transform: [{ scale: resolveMobilePressScale(theme, pressed && interactive) }],
        },
      ]}
    >
      {dotStyle ? (
        <View
          style={[
            styles.dot,
            {
              backgroundColor: dotStyle.backgroundColor,
              borderColor: dotStyle.borderColor,
              borderWidth: dotStyle.borderWidth,
              borderRadius: theme.radii.pill,
            },
          ]}
        />
      ) : null}
      {icon}
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.25}
        style={[
          styles.label,
          {
            color: colors.textColor,
            fontWeight: selected ? "600" : "500",
          },
        ]}
      >
        {label}
      </Text>
      {count !== undefined ? (
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[
            styles.count,
            { color: selected ? colors.textColor : theme.colors.mutedForeground },
          ]}
        >
          {String(count)}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    minHeight: COMPACT_CHIP_HEIGHT,
    paddingHorizontal: 12,
    paddingVertical: 5,
    gap: 6,
  },
  dot: {
    width: 7,
    height: 7,
  },
  label: {
    fontSize: 13.5,
    lineHeight: 18,
  },
  count: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
});
