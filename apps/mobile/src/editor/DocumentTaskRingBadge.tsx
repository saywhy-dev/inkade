import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export {
  type DocumentTaskCounts,
} from "./document-inspector-helpers.ts";

export interface DocumentTaskRingBadgeProps {
  readonly completed: number;
  readonly total: number;
  readonly onPress?: (() => void) | undefined;
  readonly testID?: string | undefined;
}

const RING_SIZE = 14;
const RING_HALF = RING_SIZE / 2;
const RING_STROKE = 2.2;

/**
 * Pure React Native circular progress ring (two clipped half-circles, zero SVG dependency).
 */
function CircularProgressRing({
  progress,
  trackColor,
  fillColor,
}: {
  readonly progress: number;
  readonly trackColor: string;
  readonly fillColor: string;
}): React.ReactElement {
  const clamped = Math.max(0, Math.min(1, progress));
  const deg = clamped * 360;
  const rightRotateDeg = -135 + Math.min(deg, 180);
  const leftRotateDeg = -135 + Math.max(0, deg - 180);

  return (
    <View style={styles.ringRoot}>
      <View
        testID="doc-title-task-ring-track"
        style={[
          styles.ringTrack,
          { borderColor: trackColor, borderWidth: RING_STROKE },
        ]}
      />
      {deg > 0 ? (
        <View style={[styles.halfClip, styles.rightHalfClip]}>
          <View
            style={[
              styles.halfCircleBase,
              styles.rightHalfCircle,
              {
                borderWidth: RING_STROKE,
                borderTopColor: fillColor,
                borderRightColor: fillColor,
                borderBottomColor: "transparent",
                borderLeftColor: "transparent",
                transform: [{ rotate: `${rightRotateDeg}deg` }],
              },
            ]}
          />
        </View>
      ) : null}
      {deg > 180 ? (
        <View style={[styles.halfClip, styles.leftHalfClip]}>
          <View
            style={[
              styles.halfCircleBase,
              styles.leftHalfCircle,
              {
                borderWidth: RING_STROKE,
                borderBottomColor: fillColor,
                borderLeftColor: fillColor,
                borderTopColor: "transparent",
                borderRightColor: "transparent",
                transform: [{ rotate: `${leftRotateDeg}deg` }],
              },
            ]}
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Craft-inspired inline title task progress ring pill (`◔ completed/total`, tabular-nums) rendered
 * inline in the Read Mode header when a document has checklist tasks (zero extra vertical row).
 */
export function DocumentTaskRingBadge({
  completed,
  total,
  onPress,
  testID,
}: DocumentTaskRingBadgeProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  if (total <= 0) return null;

  const remaining = Math.max(0, total - completed);
  const progress = completed / total;
  const allDone = remaining === 0;
  const accentColor = allDone ? theme.colors.success : theme.colors.actionTint;
  const bgColor = allDone ? theme.colors.successSubtle : theme.colors.subtleSurface;
  let trackColor = theme.isDark ? "rgba(255, 255, 255, 0.22)" : "rgba(15, 23, 42, 0.16)";
  if (allDone) {
    trackColor = theme.isDark ? "rgba(52, 211, 153, 0.3)" : "rgba(5, 150, 105, 0.24)";
  }
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <Pressable
      testID={testID ?? "doc-title-task-ring"}
      accessibilityRole={onPress ? "button" : "text"}
      accessibilityLabel={t("mobile.doc.tasksProgress", { completed, total })}
      disabled={!onPress}
      hitSlop={7}
      onPress={
        onPress
          ? () => {
              void triggerSelectionHaptic(hapticsEnabled);
              onPress();
            }
          : undefined
      }
      style={({ pressed }) => [
        styles.pill,
        {
          backgroundColor: bgColor,
          borderRadius: theme.radii.pill,
          opacity: pressed && onPress ? 0.78 : 1,
          transform: [{ scale: pressed && onPress ? pressScale : 1 }],
        },
      ]}
    >
      <CircularProgressRing
        progress={progress}
        trackColor={trackColor}
        fillColor={accentColor}
      />
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.15}
        style={[styles.countText, theme.typography.tabularNums, { color: accentColor }]}
      >
        {`${completed}/${total}`}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 32,
    paddingHorizontal: 9,
    gap: 5,
  },
  ringRoot: {
    width: RING_SIZE,
    height: RING_SIZE,
    position: "relative",
  },
  ringTrack: {
    position: "absolute",
    top: 0,
    left: 0,
    width: RING_SIZE,
    height: RING_SIZE,
    borderRadius: RING_HALF,
  },
  halfClip: {
    position: "absolute",
    top: 0,
    width: RING_HALF,
    height: RING_SIZE,
    overflow: "hidden",
  },
  rightHalfClip: {
    right: 0,
  },
  leftHalfClip: {
    left: 0,
  },
  halfCircleBase: {
    position: "absolute",
    top: 0,
    width: RING_SIZE,
    height: RING_SIZE,
    borderRadius: RING_HALF,
  },
  rightHalfCircle: {
    right: 0,
  },
  leftHalfCircle: {
    left: 0,
  },
  countText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
});
