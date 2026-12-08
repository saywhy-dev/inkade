import { useInkadeTranslation } from "@inkade/i18n";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  AppState,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { triggerImpactHaptic, triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import {
  ALMOST_READY_THRESHOLD,
  DEFAULT_HOLD_DURATION_MS,
  advanceMobileHoldProgress,
} from "../lib/v35-primitives.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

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

  const [holding, setHolding] = useState(false);
  const [almostReady, setAlmostReady] = useState(false);

  const progressRef = useRef(0);
  const modeRef = useRef<"idle" | "fill" | "drain">("idle");
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number | null>(null);
  const confirmedRef = useRef(false);
  const almostHapticFiredRef = useRef(false);
  const almostReadyRef = useRef(false);
  const progressAnim = useRef(new Animated.Value(0)).current;
  const shakeX = useRef(new Animated.Value(0)).current;

  const stopRaf = useCallback(() => {
    if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafRef.current);
    }
    rafRef.current = null;
    lastFrameRef.current = null;
  }, []);

  const syncAlmostReady = useCallback((nextValue: boolean) => {
    if (almostReadyRef.current !== nextValue) {
      almostReadyRef.current = nextValue;
      setAlmostReady(nextValue);
    }
  }, []);

  const updateProgress = useCallback(
    (next: number) => {
      progressRef.current = next;
      progressAnim.setValue(next);
    },
    [progressAnim],
  );

  const stepFrame = useCallback(
    (now: number) => {
      const prevTime = lastFrameRef.current ?? now;
      lastFrameRef.current = now;
      const deltaMs = Math.min(Math.max(0, now - prevTime), 100);
      const mode = modeRef.current;

      if (mode === "fill") {
        const next = advanceMobileHoldProgress(progressRef.current, deltaMs, holdDurationMs, "fill");
        updateProgress(next);

        if (next >= ALMOST_READY_THRESHOLD) {
          syncAlmostReady(true);
          if (!almostHapticFiredRef.current) {
            almostHapticFiredRef.current = true;
            void triggerImpactHaptic(hapticsEnabled, "medium");
          }
        }

        if (next >= 1) {
          stopRaf();
          modeRef.current = "idle";
          setHolding(false);
          syncAlmostReady(false);
          if (!confirmedRef.current) {
            confirmedRef.current = true;
            void triggerOutcomeHaptic(hapticsEnabled, "warning");
            onConfirm();
          }
          updateProgress(0);
          return;
        }
        rafRef.current = requestAnimationFrame(stepFrame);
        return;
      }

      if (mode === "drain") {
        const next = advanceMobileHoldProgress(progressRef.current, deltaMs, holdDurationMs, "drain");
        updateProgress(next);
        if (next <= 0) {
          stopRaf();
          modeRef.current = "idle";
          syncAlmostReady(false);
          return;
        }
        rafRef.current = requestAnimationFrame(stepFrame);
      }
    },
    [hapticsEnabled, holdDurationMs, onConfirm, stopRaf, syncAlmostReady, updateProgress],
  );

  const startHold = useCallback(() => {
    if (disabled || modeRef.current === "fill") return;
    confirmedRef.current = false;
    almostHapticFiredRef.current = false;
    modeRef.current = "fill";
    setHolding(true);
    syncAlmostReady(progressRef.current >= ALMOST_READY_THRESHOLD);
    void triggerSelectionHaptic(hapticsEnabled);
    stopRaf();
    if (typeof requestAnimationFrame === "function") {
      rafRef.current = requestAnimationFrame(stepFrame);
    }
  }, [disabled, hapticsEnabled, stepFrame, stopRaf, syncAlmostReady]);

  const releaseHold = useCallback(() => {
    if (modeRef.current !== "fill") return;
    setHolding(false);
    syncAlmostReady(false);
    const partial = progressRef.current > 0 && !confirmedRef.current;
    if (partial) {
      onCancel?.();
    }
    if (progressRef.current <= 0) {
      stopRaf();
      modeRef.current = "idle";
      return;
    }
    modeRef.current = "drain";
    stopRaf();
    if (typeof requestAnimationFrame === "function") {
      rafRef.current = requestAnimationFrame(stepFrame);
    } else {
      modeRef.current = "idle";
      updateProgress(0);
    }
  }, [onCancel, stepFrame, stopRaf, syncAlmostReady, updateProgress]);

  useEffect(() => {
    return () => {
      stopRaf();
    };
  }, [stopRaf]);

  useEffect(() => {
    if (disabled && modeRef.current === "fill") {
      releaseHold();
    }
  }, [disabled, releaseHold]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active" && modeRef.current === "fill") {
        releaseHold();
      }
    });
    return () => {
      sub.remove();
    };
  }, [releaseHold]);

  useEffect(() => {
    if (!almostReady || theme.effectiveReducedMotion) {
      shakeX.stopAnimation();
      shakeX.setValue(0);
      return;
    }
    const linear = Easing.linear.bind(Easing);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(shakeX, {
          toValue: -1.5,
          duration: 30,
          easing: linear,
          useNativeDriver: true,
        }),
        Animated.timing(shakeX, {
          toValue: 1.5,
          duration: 60,
          easing: linear,
          useNativeDriver: true,
        }),
        Animated.timing(shakeX, {
          toValue: 0,
          duration: 30,
          easing: linear,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
      shakeX.setValue(0);
    };
  }, [almostReady, shakeX, theme.effectiveReducedMotion]);

  const fillWidth = useMemo(
    () =>
      progressAnim.interpolate({
        inputRange: [0, 1],
        outputRange: ["0%", "100%"],
        extrapolate: "clamp",
      }),
    [progressAnim],
  );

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
            style={[
              styles.railFill,
              {
                backgroundColor: theme.colors.destructive,
                width: fillWidth,
              },
            ]}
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
  chargeFill: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
  },
  content: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  label: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
    flexShrink: 1,
  },
  railTrack: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 2,
  },
  railFill: {
    height: "100%",
  },
});
