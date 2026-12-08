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
import {
  resolveSegmentedIndicatorMetrics,
  type MobileSegmentedControlVariant,
} from "./native-primitive-helpers.ts";

export type { MobileSegmentedControlVariant };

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
  readonly variant?: MobileSegmentedControlVariant | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly testID?: string | undefined;
}

const PILL_TRACK_PADDING = 3;

export function MobileSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  variant = "underline",
  accessibilityLabel,
  testID,
}: MobileSegmentedControlProps<T>): React.ReactElement {
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [trackWidth, setTrackWidth] = useState(0);

  const selectedIndex = options.findIndex((opt) => opt.value === value);
  const hasSelection = selectedIndex >= 0;
  const isUnderline = variant === "underline";
  const { segmentWidth, targetX } = resolveSegmentedIndicatorMetrics({
    variant,
    trackWidth,
    optionCount: options.length,
    selectedIndex,
  });

  const indicatorX = useRef(new Animated.Value(0)).current;
  const initializedRef = useRef(false);

  useEffect(() => {
    if (segmentWidth <= 0 || !hasSelection) return;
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
  }, [hasSelection, indicatorX, segmentWidth, targetX, theme.effectiveReducedMotion]);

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
        isUnderline
          ? {
              padding: 0,
              backgroundColor: "transparent",
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: theme.colors.hairline,
            }
          : {
              padding: PILL_TRACK_PADDING,
              backgroundColor: theme.colors.subtleSurface,
              borderRadius: theme.radii.control,
            },
      ]}
    >
      {hasSelection && segmentWidth > 0 && isUnderline ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.underlineIndicatorWrap,
            {
              width: segmentWidth,
              transform: [{ translateX: indicatorX }],
            },
          ]}
        >
          <View
            style={[
              styles.underlineIndicatorBar,
              { backgroundColor: theme.colors.actionTint },
            ]}
          />
        </Animated.View>
      ) : null}

      {hasSelection && segmentWidth > 0 && !isUnderline ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.activePill,
            {
              width: segmentWidth,
              backgroundColor: theme.colors.canvas,
              borderColor: theme.colors.hairline,
              borderWidth: StyleSheet.hairlineWidth,
              borderRadius: innerRadius,
              transform: [{ translateX: indicatorX }],
            },
          ]}
        />
      ) : null}

      {options.map((option) => {
        const isSelected = option.value === value;
        const showFallbackIndicator = isSelected && segmentWidth === 0;
        const labelColor = isSelected ? theme.colors.actionTint : theme.colors.mutedForeground;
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
              isUnderline ? styles.underlineSegment : { borderRadius: innerRadius },
              showFallbackIndicator && isUnderline
                ? {
                    borderBottomWidth: 2,
                    borderBottomColor: theme.colors.actionTint,
                  }
                : undefined,
              showFallbackIndicator && !isUnderline
                ? {
                    backgroundColor: theme.colors.canvas,
                    borderColor: theme.colors.hairline,
                    borderWidth: StyleSheet.hairlineWidth,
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
                  color: labelColor,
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
                    color: labelColor,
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
    position: "relative",
  },
  underlineIndicatorWrap: {
    position: "absolute",
    left: 0,
    bottom: 0,
    height: 2,
    paddingHorizontal: 10,
    zIndex: 2,
  },
  underlineIndicatorBar: {
    flex: 1,
    height: 2,
    borderRadius: 1,
  },
  activePill: {
    position: "absolute",
    top: PILL_TRACK_PADDING,
    bottom: PILL_TRACK_PADDING,
    left: PILL_TRACK_PADDING,
    ...Platform.select({
      ios: {
        shadowColor: "#000000",
        shadowOpacity: 0.06,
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
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
    gap: 5,
    zIndex: 1,
  },
  underlineSegment: {
    paddingVertical: 10,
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
