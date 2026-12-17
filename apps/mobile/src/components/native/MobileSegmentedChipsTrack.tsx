import React from "react";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import type { MobileTheme } from "../../theme/tokens.ts";
import { resolveMobilePressScale, resolveMobileTouchTarget } from "./native-primitive-helpers.ts";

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
  const activeChipBg = theme.isDark ? theme.colors.elevatedSurface : "#EFEFF1";
  const touchTarget = resolveMobileTouchTarget(theme);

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
        const labelColor = isSelected ? theme.colors.foreground : theme.colors.mutedForeground;
        return (
          <Pressable
            key={option.value}
            testID={option.testID}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected: isSelected }}
            hitSlop={6}
            onPress={() => {
              if (option.value === value) return;
              void triggerSelectionHaptic(hapticsEnabled);
              onChange(option.value);
            }}
            style={({ pressed }) => [
              styles.chipSegment,
              {
                minHeight: touchTarget,
                borderRadius: theme.radii.pill,
                backgroundColor: isSelected ? activeChipBg : "transparent",
                borderColor: isSelected ? theme.colors.surfaceRim : theme.colors.hairline,
                borderWidth: StyleSheet.hairlineWidth,
                transform: [{ scale: resolveMobilePressScale(theme, pressed) }],
              },
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.25}
              style={[
                styles.chipLabel,
                { color: labelColor, fontWeight: isSelected ? "600" : "500" },
              ]}
            >
              {option.label}
            </Text>
            {option.count !== undefined ? (
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[styles.count, { color: labelColor, opacity: isSelected ? 0.78 : 0.62 }]}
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
    minHeight: 34,
    paddingHorizontal: 13,
    paddingVertical: 6,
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
