import React from "react";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  resolveChipColors,
  resolveCompactHitSlop,
  resolveMobilePressScale,
  resolveMobileTouchTarget,
} from "./native-primitive-helpers.ts";

const CHIP_SEGMENT_HEIGHT = 32;

export interface MobileSegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly count?: number | undefined;
  readonly testID?: string | undefined;
}

export function MobileSegmentedChipsTrack<T extends string>({
  options,
  value,
  onChange,
  theme,
  hapticsEnabled,
  accessibilityLabel,
  testID,
}: {
  readonly options: readonly MobileSegmentedOption<T>[];
  readonly value: T;
  readonly onChange: (next: T) => void;
  readonly theme: MobileTheme;
  readonly hapticsEnabled: boolean;
  readonly accessibilityLabel?: string | undefined;
  readonly testID?: string | undefined;
}): React.ReactElement {
  const touchTarget = resolveMobileTouchTarget(theme);
  const hitSlop = resolveCompactHitSlop(CHIP_SEGMENT_HEIGHT, touchTarget, 4);

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      testID={testID}
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
      contentContainerStyle={styles.chipsTrack}
    >
      {options.map((option) => {
        const isSelected = option.value === value;
        const colors = resolveChipColors(theme, isSelected, "default");
        return (
          <Pressable
            key={option.value}
            testID={option.testID}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected: isSelected }}
            hitSlop={hitSlop}
            onPress={() => {
              if (option.value === value) return;
              void triggerSelectionHaptic(hapticsEnabled);
              onChange(option.value);
            }}
            style={({ pressed }) => [
              styles.chipSegment,
              {
                minHeight: CHIP_SEGMENT_HEIGHT,
                borderRadius: theme.radii.pill,
                backgroundColor: colors.backgroundColor,
                borderColor: colors.borderColor,
                borderWidth: colors.borderColor !== "transparent" ? StyleSheet.hairlineWidth : 0,
                transform: [{ scale: resolveMobilePressScale(theme, pressed) }],
              },
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.25}
              style={[
                styles.chipLabel,
                { color: colors.textColor, fontWeight: isSelected ? "600" : "500" },
              ]}
            >
              {option.label}
            </Text>
            {option.count !== undefined ? (
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[styles.count, { color: colors.textColor, opacity: isSelected ? 0.78 : 0.62 }]}
              >
                {String(option.count)}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  chipsTrack: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2 },
  chipSegment: {
    minHeight: CHIP_SEGMENT_HEIGHT,
    paddingHorizontal: 12,
    paddingVertical: 5,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  chipLabel: { fontSize: 13.5, lineHeight: 18 },
  count: {
    fontSize: 12.5,
    lineHeight: 16,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
});
