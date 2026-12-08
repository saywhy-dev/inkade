import React, { useEffect, useRef, useState } from "react";
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface MobileSegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly count?: number | undefined;
  readonly testID?: string | undefined;
}

export interface MobileSegmentedControlProps<T extends string> {
  readonly options: readonly MobileSegmentedOption<T>[];
  readonly value: T;
  readonly onChange: (next: T) => void;
  readonly accessibilityLabel?: string | undefined;
  readonly testID?: string | undefined;
}

const TRACK_PADDING = 3;

export function MobileSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  testID,
}: MobileSegmentedControlProps<T>): React.ReactElement {
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [trackWidth, setTrackWidth] = useState(0);

  const selectedIndex = options.findIndex((opt) => opt.value === value);
  const hasSelection = selectedIndex >= 0;
  const segmentWidth =
    options.length > 0 && trackWidth > TRACK_PADDING * 2
      ? (trackWidth - TRACK_PADDING * 2) / options.length
      : 0;

  const indicatorX = useRef(new Animated.Value(0)).current;
  const initializedRef = useRef(false);

  useEffect(() => {
    if (segmentWidth <= 0 || !hasSelection) return;
    const targetX = selectedIndex * segmentWidth;
    if (!initializedRef.current || theme.effectiveReducedMotion) {
      initializedRef.current = true;
      indicatorX.setValue(targetX);
      return;
    }
    Animated.spring(indicatorX, {
      toValue: targetX,
      damping: 24,
      stiffness: 300,
      mass: 0.75,
      useNativeDriver: true,
    }).start();
  }, [hasSelection, indicatorX, segmentWidth, selectedIndex, theme.effectiveReducedMotion]);

  const handleLayout = (event: LayoutChangeEvent) => {
    const nextWidth = event.nativeEvent.layout.width;
    if (nextWidth !== trackWidth) {
      setTrackWidth(nextWidth);
    }
  };

  const innerRadius = Math.max(0, theme.radii.control - 2);

  return (
    <View
      testID={testID}
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
      onLayout={handleLayout}
      style={[
        styles.track,
        {
          backgroundColor: theme.colors.muted,
          borderColor: theme.colors.border,
          borderWidth: theme.borderWidth,
          borderRadius: theme.radii.control,
        },
      ]}
    >
      {hasSelection && segmentWidth > 0 ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.activePill,
            {
              width: segmentWidth,
              backgroundColor: theme.colors.card,
              borderColor: theme.colors.border,
              borderWidth: Math.max(1, theme.borderWidth),
              borderRadius: innerRadius,
              transform: [{ translateX: indicatorX }],
            },
          ]}
        />
      ) : null}

      {options.map((option) => {
        const isSelected = option.value === value;
        const showFallbackBg = isSelected && segmentWidth === 0;
        return (
          <Pressable
            key={option.value}
            testID={option.testID}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected: isSelected }}
            hitSlop={4}
            onPress={() => {
              if (option.value === value) return;
              void triggerSelectionHaptic(hapticsEnabled);
              onChange(option.value);
            }}
            style={[
              styles.segment,
              { borderRadius: innerRadius },
              showFallbackBg
                ? {
                    backgroundColor: theme.colors.card,
                    borderColor: theme.colors.border,
                    borderWidth: Math.max(1, theme.borderWidth),
                  }
                : undefined,
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.25}
              style={[
                styles.label,
                {
                  color: isSelected ? theme.colors.foreground : theme.colors.mutedForeground,
                  fontWeight: isSelected ? "600" : "500",
                },
              ]}
            >
              {option.label}
            </Text>
            {option.count !== undefined ? (
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[
                  styles.count,
                  {
                    color: isSelected ? theme.colors.subtleText : theme.colors.mutedForeground,
                  },
                ]}
              >
                {String(option.count)}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: "row",
    alignItems: "center",
    padding: TRACK_PADDING,
    position: "relative",
  },
  activePill: {
    position: "absolute",
    top: TRACK_PADDING,
    bottom: TRACK_PADDING,
    left: TRACK_PADDING,
    ...Platform.select({
      ios: {
        shadowColor: "#000000",
        shadowOpacity: 0.08,
        shadowRadius: 4,
        shadowOffset: { width: 0, height: 1 },
      },
      default: {
        elevation: 0,
      },
    }),
  },
  segment: {
    flex: 1,
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
    gap: 5,
    zIndex: 1,
  },
  label: {
    fontSize: 14.5,
    lineHeight: 19,
  },
  count: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
});
