import { useInkadeTranslation } from "@inkade/i18n";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import React, { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import { createUndoToastTimerController } from "./native-primitive-helpers.ts";

export type MobileUndoToastTone = "default" | "success" | "warning" | "error";

export interface MobileUndoToastProps {
  readonly visible: boolean;
  readonly message: string;
  readonly undoLabel?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly bottomOffset?: number | undefined;
  readonly tone?: MobileUndoToastTone | undefined;
  readonly onUndo?: (() => void | Promise<void>) | undefined;
  readonly onDismiss: () => void;
  readonly testID?: string | undefined;
}

function resolveToneDotColor(theme: MobileTheme, tone: MobileUndoToastTone): string {
  switch (tone) {
    case "success":
      return theme.colors.success;
    case "warning":
      return theme.colors.warning;
    case "error":
      return theme.colors.destructive;
    default:
      return theme.colors.primary;
  }
}

function resolveToneHapticOutcome(tone: MobileUndoToastTone): "success" | "warning" | "error" {
  if (tone === "error") return "error";
  if (tone === "warning") return "warning";
  return "success";
}

export function MobileUndoToast({
  visible,
  message,
  undoLabel,
  durationMs = 5000,
  bottomOffset = 72,
  tone = "default",
  onUndo,
  onDismiss,
  testID,
}: MobileUndoToastProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const opacity = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const translateY = useRef(new Animated.Value(visible ? 0 : 18)).current;
  const timerController = useMemo(() => createUndoToastTimerController(), []);
  const onDismissRef = useRef(onDismiss);
  useLayoutEffect(() => {
    onDismissRef.current = onDismiss;
  });

  useEffect(() => {
    if (!visible) {
      timerController.cancel();
      return;
    }
    void triggerOutcomeHaptic(hapticsEnabled, resolveToneHapticOutcome(tone));

    if (theme.effectiveReducedMotion) {
      opacity.setValue(1);
      translateY.setValue(0);
    } else {
      opacity.setValue(0);
      translateY.setValue(18);
      Animated.parallel([
        Animated.timing(opacity, {
          toValue: 1,
          duration: theme.motion.quick,
          useNativeDriver: true,
        }),
        Animated.spring(translateY, {
          toValue: 0,
          damping: 22,
          stiffness: 280,
          useNativeDriver: true,
        }),
      ]).start();
    }

    timerController.schedule(durationMs, () => {
      onDismissRef.current();
    });
    return () => {
      timerController.cancel();
    };
  }, [
    durationMs,
    hapticsEnabled,
    message,
    opacity,
    theme.effectiveReducedMotion,
    theme.motion.quick,
    timerController,
    tone,
    translateY,
    visible,
  ]);

  if (!visible) return null;

  const resolvedUndoLabel = undoLabel ?? t("mobile.common.undo");
  const surfaceBg = theme.isDark ? theme.colors.popover : "#18181b";
  const borderColor = theme.isDark ? theme.colors.borderOverlay : "rgba(255, 255, 255, 0.14)";
  const textColor = "#fafafa";

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.wrapper,
        {
          bottom: Math.max(insets.bottom, 12) + bottomOffset,
          paddingHorizontal: theme.spacing.screenX,
        },
      ]}
    >
      <Animated.View
        testID={testID}
        accessibilityRole="alert"
        style={[
          styles.toast,
          {
            backgroundColor: surfaceBg,
            borderColor,
            borderWidth: theme.borderWidth,
            borderRadius: theme.radii.control,
            opacity,
            transform: [{ translateY }],
          },
        ]}
      >
        <View style={[styles.dot, { backgroundColor: resolveToneDotColor(theme, tone) }]} />
        <Text
          numberOfLines={2}
          maxFontSizeMultiplier={1.25}
          style={[styles.message, { color: textColor }]}
        >
          {message}
        </Text>

        {onUndo ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={resolvedUndoLabel}
            hitSlop={4}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              timerController.handleUndo(onUndo);
            }}
            style={({ pressed }) => [
              styles.undoBtn,
              {
                minHeight: Math.max(44, theme.spacing.touchTarget),
                minWidth: Math.max(44, theme.spacing.touchTarget),
                borderRadius: Math.max(0, theme.radii.control - 2),
                opacity: pressed ? 0.78 : 1,
              },
            ]}
          >
            <UndoLeftRoundIcon size={16} color={textColor} />
            <Text maxFontSizeMultiplier={1.2} style={[styles.undoLabel, { color: textColor }]}>
              {resolvedUndoLabel}
            </Text>
          </Pressable>
        ) : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: "absolute",
    left: 0,
    right: 0,
    zIndex: 120,
    alignItems: "center",
  },
  toast: {
    width: "100%",
    maxWidth: 480,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 14,
    paddingRight: 6,
    paddingVertical: 6,
    minHeight: 54,
    shadowColor: "#000000",
    shadowOpacity: 0.24,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  message: {
    flex: 1,
    fontSize: 14.5,
    lineHeight: 20,
    fontWeight: "500",
  },
  undoBtn: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    backgroundColor: "rgba(255, 255, 255, 0.14)",
  },
  undoLabel: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "600",
  },
});
