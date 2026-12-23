import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  formatMobileHeaderMetaText,
  resolveMobilePressScale,
  resolveMobileHeaderBorderVisible,
  resolveMobileHeaderTopPadding,
  resolveVisibleHeaderSyncStatus,
  type MobileHeaderSyncStatus,
  type MobileVisibleHeaderSyncStatus,
} from "./native-primitive-helpers.ts";
import { NativeGlassSurface } from "./NativeGlassSurface.tsx";
import { useTopSafeAreaConsumed } from "./TopSafeAreaContext.tsx";

export type MobileHeaderVariant = "root" | "detail";
export type { MobileHeaderSyncStatus };

export interface MobileHeaderAction {
  readonly key: string;
  readonly icon: React.ReactNode;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly disabled?: boolean | undefined;
  readonly badgeDot?: boolean | undefined;
  readonly testID?: string | undefined;
}

export interface MobileHeaderProps {
  readonly title: string;
  readonly variant?: MobileHeaderVariant | undefined;
  readonly subtitle?: string | undefined;
  readonly syncStatus?: MobileHeaderSyncStatus | undefined;
  readonly syncLabel?: string | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly actions?: readonly MobileHeaderAction[] | undefined;
  readonly includeTopInset?: boolean | undefined;
  readonly bordered?: boolean | undefined;
  readonly testID?: string | undefined;
}

function resolveSyncDotColor(theme: MobileTheme, status: MobileVisibleHeaderSyncStatus): string {
  switch (status) {
    case "syncing":
      return theme.colors.info;
    case "offline":
      return theme.colors.warning;
    case "conflicts":
      return theme.colors.destructive;
  }
}

function resolveSyncDefaultKey(status: MobileVisibleHeaderSyncStatus):
  | "mobile.common.syncing"
  | "mobile.common.offline"
  | "mobile.common.conflicts" {
  switch (status) {
    case "syncing":
      return "mobile.common.syncing";
    case "offline":
      return "mobile.common.offline";
    case "conflicts":
      return "mobile.common.conflicts";
  }
}

function HeaderBackControl({
  isRoot,
  theme,
  backLabel,
  onBack,
}: {
  readonly isRoot: boolean;
  readonly theme: MobileTheme;
  readonly backLabel: string;
  readonly onBack: () => void;
}): React.ReactElement {
  const actionSize = Math.max(44, theme.spacing.touchTarget);
  const pressedTint = theme.colors.pressWash;

  if (!isRoot) {
    return (
      <NativeGlassSurface borderRadius={20} interactive style={styles.backCapsule}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={backLabel}
          hitSlop={4}
          onPress={onBack}
          style={({ pressed }) => [
            styles.capsuleSingleBtn,
            pressed
              ? {
                  backgroundColor: pressedTint,
                  transform: [{ scale: resolveMobilePressScale(theme, true) }],
                }
              : undefined,
          ]}
        >
          <AltArrowLeftIcon size={20} color={theme.colors.foreground} />
        </Pressable>
      </NativeGlassSurface>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={backLabel}
      onPress={onBack}
      style={({ pressed }) => [
        styles.backBtn,
        {
          minWidth: actionSize,
          minHeight: actionSize,
          borderRadius: actionSize / 2,
        },
        pressed
          ? {
              backgroundColor: theme.colors.subtleSurface,
              transform: [{ scale: resolveMobilePressScale(theme, true) }],
            }
          : undefined,
      ]}
    >
      <AltArrowLeftIcon size={22} color={theme.colors.foreground} />
    </Pressable>
  );
}

function HeaderActionsCapsule({
  actions,
  theme,
}: {
  readonly actions: readonly MobileHeaderAction[];
  readonly theme: MobileTheme;
}): React.ReactElement {
  const pressedTint = theme.colors.pressWash;
  const badgeRingColor = theme.isDark ? theme.colors.elevatedSurface : theme.colors.canvas;

  return (
    <NativeGlassSurface
      borderRadius={20}
      interactive
      style={actions.length === 1 ? styles.singleActionCapsule : styles.dualActionsCapsule}
    >
      {actions.map((action, index) => (
        <React.Fragment key={action.key}>
          {index > 0 ? (
            <View
              pointerEvents="none"
              style={[styles.capsuleDivider, { backgroundColor: theme.colors.surfaceRim }]}
            />
          ) : null}
          <Pressable
            testID={action.testID}
            accessibilityRole="button"
            accessibilityLabel={action.accessibilityLabel}
            accessibilityState={{ disabled: Boolean(action.disabled) }}
            disabled={action.disabled}
            hitSlop={actions.length === 1 ? 4 : { top: 4, bottom: 4, left: 3, right: 3 }}
            onPress={action.onPress}
            style={({ pressed }) => [
              actions.length === 1 ? styles.capsuleSingleBtn : styles.capsuleDualBtn,
              { opacity: action.disabled ? 0.45 : 1 },
              pressed && !action.disabled
                ? {
                    backgroundColor: pressedTint,
                    transform: [{ scale: resolveMobilePressScale(theme, true) }],
                  }
                : undefined,
            ]}
          >
            {action.icon}
            {action.badgeDot ? (
              <View
                style={[
                  styles.badgeDot,
                  {
                    backgroundColor: theme.colors.actionTint,
                    borderColor: badgeRingColor,
                    borderRadius: theme.radii.pill,
                  },
                ]}
              />
            ) : null}
          </Pressable>
        </React.Fragment>
      ))}
    </NativeGlassSurface>
  );
}

export function MobileHeader({
  title,
  variant = "root",
  subtitle,
  syncStatus,
  syncLabel,
  onBack,
  actions,
  includeTopInset = true,
  bordered,
  testID,
}: MobileHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const topSafeAreaConsumed = useTopSafeAreaConsumed();

  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const isRoot = variant === "root";
  const showBorder = resolveMobileHeaderBorderVisible(bordered);
  const topPadding = resolveMobileHeaderTopPadding({
    includeTopInset,
    topSafeAreaConsumed,
    insetTop: insets.top,
  });
  const visibleActions = (actions ?? []).slice(0, 2);
  // TabsStatusBanners already owns the single top status banner when topSafeAreaConsumed is true.
  const visibleSyncStatus = topSafeAreaConsumed ? null : resolveVisibleHeaderSyncStatus(syncStatus);
  const resolvedSyncText = visibleSyncStatus
    ? (syncLabel ?? t(resolveSyncDefaultKey(visibleSyncStatus)))
    : null;
  const metaText = formatMobileHeaderMetaText(resolvedSyncText, subtitle);

  return (
    <View
      testID={testID}
      style={[
        styles.container,
        {
          paddingTop: topPadding,
          paddingLeft: Math.max(insets.left, theme.spacing.screenX),
          paddingRight: Math.max(insets.right, theme.spacing.screenX),
          backgroundColor: theme.colors.canvas,
          borderBottomColor: theme.colors.hairline,
          borderBottomWidth: showBorder ? StyleSheet.hairlineWidth : 0,
        },
      ]}
    >
      <View style={styles.row}>
        {onBack ? (
          <HeaderBackControl
            isRoot={isRoot}
            theme={theme}
            backLabel={t("mobile.common.back")}
            onBack={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onBack();
            }}
          />
        ) : null}

        <View style={styles.titleBlock}>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={isRoot ? theme.typography.pageTitle.maxFontSizeMultiplier : 1.3}
            style={[
              isRoot ? styles.rootTitle : styles.detailTitle,
              {
                color: theme.colors.foreground,
                ...(isRoot
                  ? {
                      fontSize: theme.typography.pageTitle.fontSize,
                      lineHeight: theme.typography.pageTitle.lineHeight,
                      fontWeight: theme.typography.pageTitle.fontWeight,
                    }
                  : { fontSize: 17, lineHeight: 22, fontWeight: "600" as const }),
              },
            ]}
          >
            {title}
          </Text>

          {metaText.length > 0 ? (
            <View style={styles.metaRow}>
              {visibleSyncStatus && resolvedSyncText ? (
                <View
                  style={[
                    styles.syncDot,
                    {
                      backgroundColor: resolveSyncDotColor(theme, visibleSyncStatus),
                      borderRadius: theme.radii.pill,
                    },
                  ]}
                />
              ) : null}
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                style={[
                  styles.metaText,
                  {
                    fontSize: theme.typography.caption.fontSize,
                    lineHeight: theme.typography.caption.lineHeight,
                    color: theme.colors.mutedForeground,
                  },
                ]}
              >
                {metaText}
              </Text>
            </View>
          ) : null}
        </View>

        {visibleActions.length > 0 ? (
          <HeaderActionsCapsule
            actions={visibleActions.map((action) => ({
              ...action,
              onPress: () => {
                void triggerSelectionHaptic(hapticsEnabled);
                action.onPress();
              },
            }))}
            theme={theme}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { paddingBottom: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  backCapsule: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  backBtn: {
    minWidth: 48,
    minHeight: 48,
    marginLeft: -12,
    alignItems: "center",
    justifyContent: "center",
  },
  titleBlock: { flex: 1, gap: 2 },
  rootTitle: { letterSpacing: -0.5 },
  detailTitle: { letterSpacing: -0.2 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "nowrap" },
  syncDot: { width: 7, height: 7 },
  metaText: { flexShrink: 1 },
  singleActionCapsule: {
    width: 40,
    height: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  dualActionsCapsule: {
    height: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  capsuleDivider: { width: StyleSheet.hairlineWidth, height: 16 },
  capsuleSingleBtn: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  capsuleDualBtn: {
    width: 42,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  badgeDot: {
    position: "absolute",
    top: 8,
    right: 8,
    width: 8,
    height: 8,
    borderWidth: 1.5,
  },
});
