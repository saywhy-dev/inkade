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
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  MobileSegmentedChipsTrack,
  type MobileSegmentedOption,
} from "./MobileSegmentedChipsTrack.tsx";
import {
  resolveCompactHitSlop,
  resolveMobilePressScale,
  resolveMobileTouchTarget,
  resolvePillSegmentRadii,
  resolveSegmentedIndicatorMetrics,
  resolveUnderlineIndicatorWidth,
  type MobileSegmentedControlVariant,
  type PillSegmentRadii,
} from "./native-primitive-helpers.ts";

const PILL_SEGMENT_HEIGHT = 32;
const UNDERLINE_SEGMENT_HEIGHT = 38;

export type { MobileSegmentedControlVariant, MobileSegmentedOption };

export interface MobileSegmentedControlProps<T extends string> {
  readonly options: readonly MobileSegmentedOption<T>[];
  readonly value: T;
  readonly onChange: (next: T) => void;
  readonly variant?: MobileSegmentedControlVariant | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly testID?: string | undefined;
}

function SegmentedActiveIndicator({
  isUnderline,
  segmentWidth,
  underlineBarWidth,
  indicatorX,
  pillRadii,
  pillThumbBg,
  theme,
}: {
  readonly isUnderline: boolean;
  readonly segmentWidth: number;
  readonly underlineBarWidth: number;
  readonly indicatorX: Animated.Value;
  readonly pillRadii: PillSegmentRadii;
  readonly pillThumbBg: string;
  readonly theme: MobileTheme;
}): React.ReactElement {
  const pillThumbElevation = theme.isDark ? 0 : 1.5;

  if (isUnderline) {
    return (
      <Animated.View
        pointerEvents="none"
        style={[
          styles.underlineIndicatorWrap,
          { width: segmentWidth, transform: [{ translateX: indicatorX }] },
        ]}
      >
        <View
          style={[
            styles.underlineIndicatorBar,
            { width: underlineBarWidth, backgroundColor: theme.colors.actionTint },
          ]}
        />
      </Animated.View>
    );
  }

  return (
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
            default: { elevation: pillThumbElevation },
          }),
        },
      ]}
    />
  );
}

function SegmentedOptionButton<T extends string>({
  option,
  isSelected,
  isUnderline,
  segmentWidth,
  pillRadii,
  pillThumbBg,
  theme,
  hapticsEnabled,
  onSelect,
  onContentLayout,
}: {
  readonly option: MobileSegmentedOption<T>;
  readonly isSelected: boolean;
  readonly isUnderline: boolean;
  readonly segmentWidth: number;
  readonly pillRadii: PillSegmentRadii;
  readonly pillThumbBg: string;
  readonly theme: MobileTheme;
  readonly hapticsEnabled: boolean;
  readonly onSelect: (next: T) => void;
  readonly onContentLayout: (optionValue: string, event: LayoutChangeEvent) => void;
}): React.ReactElement {
  const showFallback = isSelected && segmentWidth === 0;
  const segmentMinHeight = isUnderline ? UNDERLINE_SEGMENT_HEIGHT : PILL_SEGMENT_HEIGHT;
  const hitSlop = resolveCompactHitSlop(segmentMinHeight, resolveMobileTouchTarget(theme), 2);
  let labelColor = theme.colors.mutedForeground;
  if (isSelected) {
    labelColor = isUnderline ? theme.colors.actionTint : theme.colors.foreground;
  }
  return (
    <Pressable
      testID={option.testID}
      accessibilityRole="tab"
      accessibilityLabel={option.label}
      accessibilityState={{ selected: isSelected }}
      hitSlop={hitSlop}
      onPress={() => {
        if (isSelected) return;
        void triggerSelectionHaptic(hapticsEnabled);
        onSelect(option.value);
      }}
      style={({ pressed }) => [
        styles.segment,
        { minHeight: segmentMinHeight },
        isUnderline ? styles.underlineSegment : { borderRadius: pillRadii.thumbRadius },
        showFallback && isUnderline
          ? { borderBottomWidth: 2.5, borderBottomColor: theme.colors.actionTint }
          : undefined,
        showFallback && !isUnderline
          ? {
              backgroundColor: pillThumbBg,
              borderColor: theme.colors.surfaceRim,
              borderWidth: StyleSheet.hairlineWidth,
            }
          : undefined,
        { transform: [{ scale: resolveMobilePressScale(theme, pressed && !isSelected) }] },
      ]}
    >
      <View
        style={styles.segmentContent}
        onLayout={(event) => onContentLayout(option.value, event)}
      >
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.25}
          style={[styles.label, { color: labelColor, fontWeight: isSelected ? "600" : "500" }]}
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
      </View>
    </Pressable>
  );
}

function resolveSegmentedTrackStyle(
  isUnderline: boolean,
  theme: MobileTheme,
  pillRadii: PillSegmentRadii,
) {
  if (isUnderline) {
    return {
      padding: 0,
      backgroundColor: "transparent",
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.hairline,
    };
  }
  return {
    padding: pillRadii.trackPadding,
    backgroundColor: theme.colors.subtleSurface,
    borderRadius: pillRadii.trackRadius,
  };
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

  if (isChips) {
    return (
      <MobileSegmentedChipsTrack
        options={options}
        value={value}
        onChange={onChange}
        theme={theme}
        hapticsEnabled={hapticsEnabled}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
      />
    );
  }

  const handleLayout = (event: LayoutChangeEvent) => {
    const nextWidth = event.nativeEvent.layout.width;
    if (nextWidth !== trackWidth) setTrackWidth(nextWidth);
  };

  const handleContentLayout = (optionValue: string, event: LayoutChangeEvent) => {
    const measured = Math.round(event.nativeEvent.layout.width);
    setContentWidths((prev) =>
      prev[optionValue] === measured ? prev : { ...prev, [optionValue]: measured },
    );
  };

  const selectedContentWidth = hasSelection ? (contentWidths[value] ?? 0) : 0;
  const underlineBarWidth = resolveUnderlineIndicatorWidth(selectedContentWidth, segmentWidth);
  const pillThumbBg = theme.isDark ? theme.colors.elevatedSurface : "#FFFFFF";

  return (
    <View
      testID={testID}
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
      onLayout={handleLayout}
      style={[styles.track, resolveSegmentedTrackStyle(isUnderline, theme, pillRadii)]}
    >
      {hasSelection && segmentWidth > 0 ? (
        <SegmentedActiveIndicator
          isUnderline={isUnderline}
          segmentWidth={segmentWidth}
          underlineBarWidth={underlineBarWidth}
          indicatorX={indicatorX}
          pillRadii={pillRadii}
          pillThumbBg={pillThumbBg}
          theme={theme}
        />
      ) : null}

      {options.map((option) => (
        <SegmentedOptionButton
          key={option.value}
          option={option}
          isSelected={option.value === value}
          isUnderline={isUnderline}
          segmentWidth={segmentWidth}
          pillRadii={pillRadii}
          pillThumbBg={pillThumbBg}
          theme={theme}
          hapticsEnabled={hapticsEnabled}
          onSelect={onChange}
          onContentLayout={handleContentLayout}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: "row", alignItems: "center", position: "relative" },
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
  activePill: { position: "absolute" },
  segment: {
    flex: 1,
    minHeight: PILL_SEGMENT_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
    zIndex: 1,
  },
  segmentContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  underlineSegment: { paddingVertical: 8 },
  label: { fontSize: 13.5, lineHeight: 18 },
  count: {
    fontSize: 12.5,
    lineHeight: 16,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
});
