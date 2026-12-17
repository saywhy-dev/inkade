import { useInkadeTranslation } from "@inkade/i18n";
import { CloseCircleIcon } from "@solar-icons/react-native/linear/close-circle";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  resolveCompactHitSlop,
  resolveMobilePressScale,
  resolveMobileTouchTarget,
} from "./native-primitive-helpers.ts";

const BANNER_ACTION_HEIGHT = 28;
const BANNER_DISMISS_VISUAL_SIZE = 25;

export type MobileBannerTone = "info" | "success" | "warning" | "destructive";

export interface MobileBannerItem {
  readonly key?: string | undefined;
  readonly message: string;
  readonly title?: string | undefined;
  readonly tone?: MobileBannerTone | undefined;
  readonly priority?: number | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly actionTestID?: string | undefined;
  readonly onDismiss?: (() => void) | undefined;
  readonly dismissLabel?: string | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly testID?: string | undefined;
}

export interface MobileBannerProps {
  readonly banners?: readonly MobileBannerItem[] | undefined;
  readonly visible?: boolean | undefined;
  readonly message?: string | undefined;
  readonly title?: string | undefined;
  readonly tone?: MobileBannerTone | undefined;
  readonly priority?: number | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly actionTestID?: string | undefined;
  readonly onDismiss?: (() => void) | undefined;
  readonly dismissLabel?: string | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly testID?: string | undefined;
}

export const MOBILE_BANNER_BUDGET = 1 as const;

const BANNER_TONE_PRIORITY: Readonly<Record<MobileBannerTone, number>> = {
  success: 1,
  info: 2,
  warning: 3,
  destructive: 4,
};

function resolveBannerPriority(item: MobileBannerItem): number {
  if (typeof item.priority === "number" && Number.isFinite(item.priority)) {
    return item.priority;
  }
  return BANNER_TONE_PRIORITY[item.tone ?? "info"];
}

/**
 * Budget = 1 arbitration: selects the single highest-priority banner, keeping the first
 * entry on ties so rendering is deterministic across re-renders.
 */
export function selectHighestPriorityBanner<T extends MobileBannerItem>(
  banners: readonly T[],
): T | null {
  let selected: T | null = null;
  let selectedPriority = Number.NEGATIVE_INFINITY;
  for (const banner of banners) {
    const priority = resolveBannerPriority(banner);
    if (priority > selectedPriority) {
      selected = banner;
      selectedPriority = priority;
    }
  }
  return selected;
}

function resolveBannerPalette(theme: Pick<MobileTheme, "colors">, tone: MobileBannerTone) {
  switch (tone) {
    case "destructive":
      return { backgroundColor: theme.colors.destructiveSubtle, accentColor: theme.colors.destructive };
    case "warning":
      return { backgroundColor: theme.colors.warningSubtle, accentColor: theme.colors.warning };
    case "success":
      return { backgroundColor: theme.colors.successSubtle, accentColor: theme.colors.success };
    case "info":
      return { backgroundColor: theme.colors.infoSubtle, accentColor: theme.colors.info };
  }
}

/**
 * Alert banner with enforced global `Budget = 1` priority arbitration. Callers pass all
 * candidate alert states and only the single most urgent banner renders.
 */
export function MobileBanner({
  banners,
  visible = true,
  message: singleMessage,
  title: singleTitle,
  tone: singleTone,
  priority: singlePriority,
  actionLabel: singleActionLabel,
  onAction: singleOnAction,
  actionTestID: singleActionTestID,
  onDismiss: singleOnDismiss,
  dismissLabel: singleDismissLabel,
  icon: singleIcon,
  testID,
}: MobileBannerProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const candidates: readonly MobileBannerItem[] =
    banners ??
    (singleMessage
      ? [
          {
            message: singleMessage,
            title: singleTitle,
            tone: singleTone,
            priority: singlePriority,
            actionLabel: singleActionLabel,
            onAction: singleOnAction,
            actionTestID: singleActionTestID,
            onDismiss: singleOnDismiss,
            dismissLabel: singleDismissLabel,
            icon: singleIcon,
          },
        ]
      : []);
  const active = visible ? selectHighestPriorityBanner(candidates) : null;
  if (!active) return null;

  const tone = active.tone ?? "info";
  const palette = resolveBannerPalette(theme, tone);
  const minTouch = resolveMobileTouchTarget(theme);
  const actionHitSlop = resolveCompactHitSlop(BANNER_ACTION_HEIGHT, minTouch, 8);
  const dismissHitSlop = resolveCompactHitSlop(
    BANNER_DISMISS_VISUAL_SIZE,
    minTouch,
    Math.max(8, Math.ceil((minTouch - BANNER_DISMISS_VISUAL_SIZE) / 2)),
  );
  const rootTestID = active.testID ?? testID ?? "mobile-banner";

  return (
    <View
      testID={rootTestID}
      accessibilityRole="alert"
      style={[
        styles.banner,
        {
          backgroundColor: palette.backgroundColor,
          borderRadius: theme.radii.control,
          borderColor: theme.colors.surfaceRim,
        },
      ]}
    >
      <View
        style={[
          styles.dot,
          { backgroundColor: palette.accentColor, borderRadius: theme.radii.pill },
        ]}
      />
      {active.icon}
      <View style={styles.textBlock}>
        {active.title ? (
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.title, { color: theme.colors.foreground }]}
          >
            {active.title}
          </Text>
        ) : null}
        <Text
          maxFontSizeMultiplier={1.25}
          style={[styles.message, { color: theme.colors.foreground }]}
        >
          {active.message}
        </Text>
      </View>
      {active.actionLabel && active.onAction ? (
        <Pressable
          testID={active.actionTestID ?? `${rootTestID}-action`}
          accessibilityRole="button"
          accessibilityLabel={active.actionLabel}
          hitSlop={actionHitSlop}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            active.onAction?.();
          }}
          style={({ pressed }) => [
            styles.action,
            {
              minHeight: BANNER_ACTION_HEIGHT,
              borderRadius: theme.radii.control,
              transform: [{ scale: resolveMobilePressScale(theme, pressed) }],
            },
          ]}
        >
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[styles.actionLabel, { color: palette.accentColor }]}
          >
            {active.actionLabel}
          </Text>
        </Pressable>
      ) : null}
      {active.onDismiss ? (
        <Pressable
          testID={`${rootTestID}-dismiss`}
          accessibilityRole="button"
          accessibilityLabel={active.dismissLabel ?? t("mobile.common.close")}
          hitSlop={dismissHitSlop}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            active.onDismiss?.();
          }}
          style={({ pressed }) => [
            styles.dismiss,
            { transform: [{ scale: resolveMobilePressScale(theme, pressed) }] },
          ]}
        >
          <CloseCircleIcon size={17} color={theme.colors.mutedForeground} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderWidth: StyleSheet.hairlineWidth,
  },
  dot: { width: 7, height: 7, flexShrink: 0 },
  textBlock: { flex: 1, gap: 1 },
  title: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  message: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
  action: { paddingHorizontal: 8, alignItems: "center", justifyContent: "center" },
  actionLabel: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  dismiss: { alignItems: "center", justifyContent: "center", padding: 4 },
});
