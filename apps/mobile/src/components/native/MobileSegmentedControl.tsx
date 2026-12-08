import React, { useEffect, useRef, useState } from "react";
import {
  Animated,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  resolvePillSegmentRadii,
  resolveSegmentedIndicatorMetrics,
  resolveUnderlineIndicatorWidth,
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
  const [contentWidths, setContentWidths] = useState<Readonly<Record<string, number>>>({});

  const selectedIndex = options.findIndex((opt) => opt.value === value);
  const hasSelection = selectedIndex >= 0;
  const isUnderline = variant === "underline";
  const isChips = variant === "chips";
  const pillRadii = resolvePillSegmentRadii(theme);

  const { segmentWidth, targetX } = resolveSegmentedIndicatorMetrics({
    variant,
    trackWidth,
    optionCount: options.length,
    selectedIndex,
  });

  const indicatorX = useRef(new Animated.Value(0)).current;
  const initializedRef = useRef(false);

  useEffect(() => {
    if (isChips || segmentWidth <= 0 || !hasSelection) return;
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
  }, [hasSelection, indicatorX, isChips, segmentWidth, targetX, theme.effectiveReducedMotion]);

  const handleLayout = (event: LayoutChangeEvent) => {
    const nextWidth = event.nativeEvent.layout.width;
    if (nextWidth !== trackWidth) {
      setTrackWidth(nextWidth);
    }
  };

  const handleContentLayout = (optionValue: string, event: LayoutChangeEvent) => {
    const measured = Math.round(event.nativeEvent.layout.width);
    setContentWidths((prev) => {
      if (prev[optionValue] === measured) {
        return prev;
      }
      return { ...prev, [optionValue]: measured };
    });
  };

  if (isChips) {
    const activeChipBg = theme.isDark ? theme.colors.elevatedSurface : "#EFEFF1";
    const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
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
                  borderRadius: theme.radii.pill,
                  backgroundColor: isSelected ? activeChipBg : "transparent",
                  borderColor: isSelected ? theme.colors.surfaceRim : theme.colors.hairline,
                  borderWidth: StyleSheet.hairlineWidth,
                  transform: [{ scale: pressed ? pressScale : 1 }],
                },
              ]}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.25}
                style={[
                  styles.chipLabel,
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
                      opacity: isSelected ? 0.78 : 0.62,
                    },
                  ]}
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

  const selectedContentWidth = hasSelection ? (contentWidths[value] ?? 0) : 0;
  const underlineBarWidth = resolveUnderlineIndicatorWidth(selectedContentWidth, segmentWidth);
  const pillThumbBg = theme.isDark ? theme.colors.elevatedSurface : "#FFFFFF";
  const pillThumbElevation = theme.isDark ? 0 : 1.5;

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
              padding: pillRadii.trackPadding,
              backgroundColor: theme.colors.subtleSurface,
              borderRadius: pillRadii.trackRadius,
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
              {
                width: underlineBarWidth,
                backgroundColor: theme.colors.actionTint,
              },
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
              top: pillRadii.trackPadding,
              bottom: pillRadii.trackPadding,
              left: pillRadii.trackPadding,
              width: segmentWidth,
              backgroundColor: pillThumbBg,
              borderColor: theme.colors.surfaceRim,
              borderWidth: StyleSheet.hairlineWidth,
              borderRadius: pillRadii.thumbRadius,
              transform: [{ translateX: indicatorX }],
              ...Platform.select({
                ios: {
                  shadowColor: "#000000",
                  shadowOpacity: theme.isDark ? 0 : 0.08,
                  shadowRadius: 4,
                  shadowOffset: { width: 0, height: 1 },
                },
                default: {
                  elevation: pillThumbElevation,
                },
              }),
            },
          ]}
        />
      ) : null}

      {options.map((option) => {
        const isSelected = option.value === value;
        const showFallbackIndicator = isSelected && segmentWidth === 0;
        let labelColor = theme.colors.mutedForeground;
        if (isSelected) {
          labelColor = isUnderline ? theme.colors.actionTint : theme.colors.foreground;
        }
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
              isUnderline ? styles.underlineSegment : { borderRadius: pillRadii.thumbRadius },
              showFallbackIndicator && isUnderline
                ? {
                    borderBottomWidth: 2.5,
                    borderBottomColor: theme.colors.actionTint,
                  }
                : undefined,
              showFallbackIndicator && !isUnderline
                ? {
                    backgroundColor: pillThumbBg,
                    borderColor: theme.colors.surfaceRim,
                    borderWidth: StyleSheet.hairlineWidth,
                  }
                : undefined,
            ]}
          >
            <View
              style={styles.segmentContent}
              onLayout={(event) => handleContentLayout(option.value, event)}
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
                      opacity: isSelected ? 0.78 : 0.62,
                    },
                  ]}
                >
                  {String(option.count)}
                </Text>
              ) : null}
            </View>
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
  chipsTrack: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 2,
  },
  chipSegment: {
    minHeight: 34,
    paddingHorizontal: 13,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  chipLabel: {
    fontSize: 13.5,
    lineHeight: 18,
  },
  underlineIndicatorWrap: {
    position: "absolute",
    left: 0,
    bottom: 0,
    height: 2.5,
    alignItems: "center",
    justifyContent: "flex-end",
    zIndex: 2,
  },
  underlineIndicatorBar: {
    height: 2.5,
    borderTopLeftRadius: 2,
    borderTopRightRadius: 2,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  activePill: {
    position: "absolute",
  },
  segment: {
    flex: 1,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
    zIndex: 1,
  },
  segmentContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  underlineSegment: {
    paddingVertical: 10,
  },
  label: {
    fontSize: 14.5,
    lineHeight: 19,
  },
  count: {
    fontSize: 12.5,
    lineHeight: 16,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
});
