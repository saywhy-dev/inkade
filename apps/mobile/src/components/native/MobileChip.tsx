import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  resolveChipColors,
  resolveChipDotStyle,
  type MobileChipTone,
} from "./native-primitive-helpers.ts";

export type { MobileChipTone };

export interface MobileChipProps {
  readonly label: string;
  readonly selected?: boolean | undefined;
  readonly onPress?: (() => void) | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly dotColor?: string | undefined;
  readonly count?: number | undefined;
  readonly tone?: MobileChipTone | undefined;
  readonly disabled?: boolean | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly testID?: string | undefined;
}

function resolveChipOpacity(disabled: boolean, pressed: boolean, interactive: boolean): number {
  if (disabled) return 0.45;
  if (pressed && interactive) return 0.8;
  return 1;
}

export function MobileChip({
  label,
  selected = false,
  onPress,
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

  const handlePress = () => {
    if (disabled || !onPress) return;
    void triggerSelectionHaptic(hapticsEnabled);
    onPress();
  };

  return (
    <Pressable
      testID={testID}
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled || !onPress}
      hitSlop={6}
      onPress={onPress ? handlePress : undefined}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: colors.backgroundColor,
          borderColor: colors.borderColor,
          borderWidth: theme.borderWidth,
          borderRadius: theme.radii.pill,
          opacity: resolveChipOpacity(disabled, pressed, Boolean(onPress)),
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
    minHeight: 38,
    paddingHorizontal: 13,
    paddingVertical: 6,
    gap: 6,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  label: {
    fontSize: 14,
    lineHeight: 18,
  },
  count: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
});
