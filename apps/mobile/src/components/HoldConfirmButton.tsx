import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { Animated, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { DEFAULT_HOLD_DURATION_MS } from "../lib/v35-primitives.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { useHoldConfirmEngine } from "./useHoldConfirmEngine.ts";

export interface HoldConfirmButtonProps {
  readonly label: string;
  readonly holdingLabel?: string | undefined;
  readonly icon?: React.ReactNode;
  readonly holdDurationMs?: number | undefined;
  readonly disabled?: boolean | undefined;
  readonly onConfirm: () => void;
  readonly onCancel?: (() => void) | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly style?: StyleProp<ViewStyle>;
}

/**
 * Neutral-resting destructive hold button driven by `Animated.Value` for the fill rail and
 * tint overlay, triggering React re-renders only on `holding` / `almostReady` state transitions.
 */
export function HoldConfirmButton({
  label,
  holdingLabel,
  icon,
  holdDurationMs = DEFAULT_HOLD_DURATION_MS,
  disabled = false,
  onConfirm,
  onCancel,
  accessibilityLabel,
  style,
}: HoldConfirmButtonProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const { holding, fillWidth, shakeX, startHold, releaseHold } = useHoldConfirmEngine({
    holdDurationMs,
    disabled,
    hapticsEnabled,
    reducedMotion: theme.effectiveReducedMotion,
    onConfirm,
    onCancel,
  });

  const visibleLabel = holding ? (holdingLabel ?? t("mobile.common.keepHolding")) : label;
  const resolvedAriaLabel = accessibilityLabel ?? label;
  const pillRadius = theme.radii.pill === 0 ? 0 : 16;
  const chargeFillOpacity = theme.isDark ? 0.22 : 0.14;
  const holdScale = holding && !theme.effectiveReducedMotion ? 0.985 : 1;

  return (
    <Animated.View style={{ transform: [{ translateX: shakeX }, { scale: holdScale }] }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={resolvedAriaLabel}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPressIn={startHold}
        onPressOut={releaseHold}
        style={[
          styles.button,
          {
            borderRadius: pillRadius,
            backgroundColor: theme.colors.subtleSurface,
            borderColor: holding ? theme.colors.destructive : theme.colors.surfaceRim,
            opacity: disabled ? 0.55 : 1,
          },
          style,
        ]}
      >
        <Animated.View
          pointerEvents="none"
          style={[
            styles.chargeFill,
            {
              backgroundColor: theme.colors.destructive,
              opacity: chargeFillOpacity,
              width: fillWidth,
            },
          ]}
        />
        <View style={styles.content}>
          {icon}
          <Text numberOfLines={1} style={[styles.label, { color: theme.colors.destructive }]}>
            {visibleLabel}
          </Text>
        </View>
        <View
          pointerEvents="none"
          style={[
            styles.railTrack,
            { backgroundColor: theme.colors.hairline, opacity: holding ? 0.9 : 0 },
          ]}
        >
          <Animated.View
            style={[styles.railFill, { backgroundColor: theme.colors.destructive, width: fillWidth }]}
          />
        </View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  button: {
    position: "relative",
    overflow: "hidden",
    minHeight: 48,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  chargeFill: { position: "absolute", top: 0, bottom: 0, left: 0 },
  content: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  label: { fontSize: 15, lineHeight: 20, fontWeight: "600", flexShrink: 1 },
  railTrack: { position: "absolute", left: 0, right: 0, bottom: 0, height: 2 },
  railFill: { height: "100%" },
});
