import { useInkadeTranslation } from "@inkade/i18n";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import { usePathname, useSegments } from "expo-router";
import React, { useEffect, useRef } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { resolveToastAccentColor } from "../lib/view-models.ts";
import {
  useAppStore,
  type MobileToastDismissReason,
  type MobileToastHapticMode,
  type MobileToastItem,
  type MobileToastTone,
} from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { MOBILE_NATIVE_I18N_KEYS } from "./native/i18n-keys.ts";
import {
  resolveToastHostBottomOffset,
  resolveUndoToastRadii,
} from "./native/native-primitive-helpers.ts";

const TOAST_SURFACE_DARK = "#23252B";
const TOAST_SURFACE_LIGHT = "#1C1E23";
const TOAST_TEXT_COLOR = "#F4F5F7";
const TOAST_ACTION_TEXT_COLOR = "#93C5FD";

function resolveToastOutcomeHaptic(
  tone: MobileToastTone,
  haptic: MobileToastHapticMode | undefined,
): "success" | "warning" | "error" | null {
  if (haptic === "none") return null;
  if (haptic && haptic !== "auto") return haptic;
  if (tone === "success" || tone === "warning" || tone === "error") return tone;
  return null;
}

function ToastCapsuleActionButton({
  label,
  icon,
  minSize,
  radius,
  pressScale,
  accent,
  testID,
  onPress,
}: {
  readonly label: string;
  readonly icon?: React.ReactNode | undefined;
  readonly minSize: number;
  readonly radius: number;
  readonly pressScale: number;
  readonly accent?: string | undefined;
  readonly testID?: string | undefined;
  readonly onPress: () => void;
}): React.ReactElement {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionBtn,
        {
          minHeight: minSize,
          minWidth: minSize,
          borderRadius: radius,
          backgroundColor: pressed ? "rgba(255, 255, 255, 0.14)" : "rgba(255, 255, 255, 0.08)",
          transform: [{ scale: pressed ? pressScale : 1 }],
        },
      ]}
    >
      {icon}
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.2}
        style={[styles.actionText, { color: accent ?? TOAST_TEXT_COLOR }]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function ToastCard({
  item,
  bottomOffset,
  hapticsEnabled,
  onDismiss,
}: {
  readonly item: MobileToastItem;
  readonly bottomOffset: number;
  readonly hapticsEnabled: boolean;
  readonly onDismiss: (id: string, reason: MobileToastDismissReason) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const opacity = useRef(new Animated.Value(theme.effectiveReducedMotion ? 1 : 0)).current;
  const translateY = useRef(new Animated.Value(theme.effectiveReducedMotion ? 0 : 18)).current;
  const lastHapticIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (lastHapticIdRef.current !== item.id) {
      lastHapticIdRef.current = item.id;
      const outcome = resolveToastOutcomeHaptic(item.tone, item.haptic);
      if (outcome) void triggerOutcomeHaptic(hapticsEnabled, outcome);
    }

    if (theme.effectiveReducedMotion) {
      opacity.setValue(1);
      translateY.setValue(0);
      return;
    }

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
  }, [
    hapticsEnabled,
    item.haptic,
    item.id,
    item.tone,
    opacity,
    theme.effectiveReducedMotion,
    theme.motion.quick,
    translateY,
  ]);

  const accentColor = resolveToastAccentColor(theme)[item.tone];
  const toastRadii = resolveUndoToastRadii(theme);
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const minTouch = Math.max(44, theme.spacing.touchTarget);

  const runCallback = (
    fn: (() => void | Promise<void>) | undefined,
    reason: MobileToastDismissReason,
  ): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    onDismiss(item.id, reason);
    if (!fn) return;
    void Promise.resolve(fn()).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : t("common.undoFailed");
      useAppStore.getState().showToast({ message: msg, tone: "error" });
    });
  };

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.wrapper,
        {
          bottom: bottomOffset,
          paddingHorizontal: theme.spacing.screenX,
        },
      ]}
    >
      <Animated.View
        testID={item.testID ?? "global-toast-card"}
        accessibilityRole="alert"
        style={[
          styles.toast,
          {
            backgroundColor: theme.isDark ? TOAST_SURFACE_DARK : TOAST_SURFACE_LIGHT,
            borderRadius: toastRadii.containerRadius,
            paddingRight: toastRadii.paddingRight,
            paddingVertical: toastRadii.paddingVertical,
            borderColor: "rgba(255, 255, 255, 0.10)",
            opacity,
            transform: [{ translateY }],
          },
        ]}
      >
        <View style={[styles.statusDot, { backgroundColor: accentColor }]} />
        <Text
          numberOfLines={2}
          maxFontSizeMultiplier={1.25}
          style={[styles.message, { color: TOAST_TEXT_COLOR }]}
        >
          {item.message}
        </Text>
        {item.actionLabel && item.onAction ? (
          <ToastCapsuleActionButton
            testID="global-toast-action-btn"
            label={item.actionLabel}
            minSize={minTouch}
            radius={toastRadii.buttonRadius}
            pressScale={pressScale}
            accent={TOAST_ACTION_TEXT_COLOR}
            onPress={() => runCallback(item.onAction, "action")}
          />
        ) : null}
        {item.onUndo ? (
          <ToastCapsuleActionButton
            testID="global-toast-undo-btn"
            label={item.undoLabel ?? t(MOBILE_NATIVE_I18N_KEYS.common.undo)}
            icon={<UndoLeftRoundIcon size={15} color={TOAST_TEXT_COLOR} />}
            minSize={minTouch}
            radius={toastRadii.buttonRadius}
            pressScale={pressScale}
            onPress={() => runCallback(item.onUndo, "undo")}
          />
        ) : null}
      </Animated.View>
    </View>
  );
}

export interface ToastHostProps {
  readonly insideModal?: boolean | undefined;
  readonly active?: boolean | undefined;
}

/**
 * Global Toast overlay rendered at app root or inside the top-most active `<Modal>`
 * so failed mutations inside bottom sheets never render hidden behind native modal layers.
 */
export function ToastHost({
  insideModal = false,
  active = true,
}: ToastHostProps = {}): React.ReactElement | null {
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const segments = useSegments();
  const toasts = useAppStore((s) => s.toasts);
  const activeModalCount = useAppStore((s) => s.activeModalIds.length);
  const dismissToast = useAppStore((s) => s.dismissToast);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  if (insideModal && !active) return null;
  if (!insideModal && activeModalCount > 0) return null;
  if (toasts.length === 0) return null;
  const latest = toasts[toasts.length - 1];
  if (!latest) return null;

  const bottomOffset = resolveToastHostBottomOffset({
    bottomInset: insets.bottom,
    pathname,
    segments,
    insideModal,
  });

  return (
    <ToastCard
      key={latest.id}
      item={latest}
      bottomOffset={bottomOffset}
      hapticsEnabled={hapticsEnabled}
      onDismiss={dismissToast}
    />
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: "absolute",
    left: 0,
    right: 0,
    zIndex: 9999,
    alignItems: "center",
  },
  toast: {
    width: "100%",
    maxWidth: 480,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 14,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.22,
    shadowRadius: 16,
    elevation: 10,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  message: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "500",
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingHorizontal: 10,
    flexShrink: 0,
  },
  actionText: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
});
