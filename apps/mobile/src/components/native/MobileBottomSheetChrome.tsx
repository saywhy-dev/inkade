import { CloseIcon } from "@solar-icons/react-native/linear/close";
import React, { useId } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import { resolveMobilePressScale } from "./native-primitive-helpers.ts";

export function BottomSheetBackdrop({
  coupledBackdropOpacity,
  dismissOnBackdropPress,
  closeLabel,
  onClose,
}: {
  readonly coupledBackdropOpacity: Animated.AnimatedMultiplication;
  readonly dismissOnBackdropPress: boolean;
  readonly closeLabel: string;
  readonly onClose: () => void;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <Animated.View
      style={[
        styles.backdrop,
        { backgroundColor: theme.colors.scrimBackdrop, opacity: coupledBackdropOpacity },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={closeLabel}
        disabled={!dismissOnBackdropPress}
        onPress={dismissOnBackdropPress ? onClose : undefined}
        style={styles.backdropFill}
      />
    </Animated.View>
  );
}

export function BottomSheetHeader({
  title,
  subtitle,
  headerRight,
  theme,
  closeLabel,
  onClose,
}: {
  readonly title?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly headerRight?: React.ReactNode | undefined;
  readonly theme: MobileTheme;
  readonly closeLabel: string;
  readonly onClose: () => void;
}): React.ReactElement {
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const closeButtonSize = Math.max(44, theme.spacing.touchTarget);
  const closeWellBg = theme.colors.closeWellBg;
  const closeWellRadius = theme.radii.pill;

  return (
    <View style={[styles.header, { paddingHorizontal: theme.spacing.screenX }]}>
      <View style={styles.headerText}>
        {title ? (
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={theme.typography.sectionTitle.maxFontSizeMultiplier}
            style={[
              styles.title,
              {
                fontSize: theme.typography.sectionTitle.fontSize,
                lineHeight: Math.max(theme.typography.sectionTitle.lineHeight, 26),
                fontWeight: theme.typography.sectionTitle.fontWeight,
                color: theme.colors.foreground,
              },
            ]}
          >
            {title}
          </Text>
        ) : null}
        {subtitle ? (
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[
              styles.subtitle,
              {
                fontSize: theme.typography.caption.fontSize,
                lineHeight: theme.typography.caption.lineHeight,
                color: theme.colors.mutedForeground,
              },
            ]}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>

      <View style={styles.headerActions}>
        {headerRight}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={closeLabel}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onClose();
          }}
          style={[
            styles.closeBtn,
            {
              minWidth: closeButtonSize,
              minHeight: closeButtonSize,
              borderRadius: closeButtonSize / 2,
            },
          ]}
        >
          {({ pressed }) => (
            <View
              style={[
                styles.closeWell,
                { backgroundColor: closeWellBg, borderRadius: closeWellRadius },
                pressed
                  ? { opacity: 0.78, transform: [{ scale: resolveMobilePressScale(theme, true) }] }
                  : undefined,
              ]}
            >
              <CloseIcon size={15} color={theme.colors.statusIconForeground} />
            </View>
          )}
        </Pressable>
      </View>
    </View>
  );
}

export function BottomSheetFooter({
  footer,
  scrollable,
  sheetBg,
  bottomSafePadding,
  theme,
  onFooterLayout,
}: {
  readonly footer: React.ReactNode;
  readonly scrollable: boolean;
  readonly sheetBg: string;
  readonly bottomSafePadding: number;
  readonly theme: MobileTheme;
  readonly onFooterLayout?: ((height: number) => void) | undefined;
}): React.ReactElement {
  const rawId = useId();
  const gradientId = `inkade-sheet-footer-fade-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <View
      style={styles.footerWrap}
      onLayout={
        onFooterLayout
          ? (event) => {
              onFooterLayout(Math.round(event.nativeEvent.layout.height));
            }
          : undefined
      }
    >
      {scrollable ? (
        <View pointerEvents="none" style={styles.footerTopFade}>
          <Svg width="100%" height="100%">
            <Defs>
              <LinearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={sheetBg} stopOpacity="0" />
                <Stop offset="100%" stopColor={sheetBg} stopOpacity="1" />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradientId})`} />
          </Svg>
        </View>
      ) : null}
      <View
        style={[
          styles.footer,
          {
            backgroundColor: sheetBg,
            paddingHorizontal: theme.spacing.screenX,
            paddingBottom: bottomSafePadding,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: theme.colors.hairline,
          },
        ]}
      >
        {footer}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  backdropFill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    paddingBottom: 10,
    gap: 12,
  },
  headerText: { flex: 1, gap: 2 },
  title: { letterSpacing: -0.2 },
  subtitle: {},
  headerActions: { flexDirection: "row", alignItems: "center", gap: 4 },
  closeBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    marginTop: -6,
    marginRight: -10,
  },
  closeWell: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  footerWrap: { position: "relative" },
  footerTopFade: { position: "absolute", left: 0, right: 0, top: -16, height: 16, zIndex: 4 },
  footer: { paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
});
