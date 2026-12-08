import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { resolveToastAccentColor } from "../lib/view-models.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export function ToastHost(): React.ReactElement | null {
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  const latest = toasts[toasts.length - 1];
  if (!latest) return null;

  const accentColor = resolveToastAccentColor(theme)[latest.tone];
  const toastSurfaceBg = theme.isDark ? "#23252B" : "#1C1E23";
  const toastTextColor = "#F4F5F7";
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.wrapper,
        { bottom: Math.max(insets.bottom + 76, 84) },
      ]}
    >
      <View
        style={[
          styles.toast,
          {
            backgroundColor: toastSurfaceBg,
            borderRadius: theme.radii.control,
          },
        ]}
      >
        <View style={[styles.statusDot, { backgroundColor: accentColor }]} />
        <Text style={[styles.message, { color: toastTextColor }]}>
          {latest.message}
        </Text>
        {latest.actionLabel && latest.onAction ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              const fn = latest.onAction;
              dismissToast(latest.id);
              void fn?.();
            }}
            style={({ pressed }) => [
              styles.actionBtn,
              pressed ? { transform: [{ scale: pressScale }] } : undefined,
            ]}
          >
            <Text style={[styles.actionText, { color: toastTextColor }]}>
              {latest.actionLabel}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: "absolute",
    left: 16,
    right: 16,
    zIndex: 9999,
    alignItems: "center",
  },
  toast: {
    width: "100%",
    maxWidth: 460,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 10,
    shadowColor: "#000000",
    shadowOpacity: 0.16,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    flexShrink: 0,
  },
  message: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: "500",
  },
  actionBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: "rgba(255,255,255,0.14)",
  },
  actionText: {
    fontSize: 13,
    fontWeight: "600",
  },
});
