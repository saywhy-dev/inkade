import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  formatMobileHeaderMetaText,
  resolveMobileHeaderBorderVisible,
  resolveMobileHeaderTopPadding,
} from "./native-primitive-helpers.ts";
import { useTopSafeAreaConsumed } from "./TopSafeAreaContext.tsx";

export type MobileHeaderVariant = "root" | "detail";
export type MobileHeaderSyncStatus = "synced" | "syncing" | "offline" | "conflicts";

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

function resolveSyncDotColor(theme: MobileTheme, status: MobileHeaderSyncStatus): string {
  switch (status) {
    case "synced":
      return theme.colors.success;
    case "syncing":
      return theme.colors.info;
    case "offline":
      return theme.colors.warning;
    case "conflicts":
      return theme.colors.destructive;
  }
}

function resolveSyncDefaultKey(status: MobileHeaderSyncStatus):
  | "mobile.common.synced"
  | "mobile.common.syncing"
  | "mobile.common.offline"
  | "mobile.common.conflicts" {
  switch (status) {
    case "synced":
      return "mobile.common.synced";
    case "syncing":
      return "mobile.common.syncing";
    case "offline":
      return "mobile.common.offline";
    case "conflicts":
      return "mobile.common.conflicts";
  }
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

  const isRoot = variant === "root";
  const showBorder = resolveMobileHeaderBorderVisible(bordered);
  const topPadding = resolveMobileHeaderTopPadding({
    includeTopInset,
    topSafeAreaConsumed,
    insetTop: insets.top,
  });
  const visibleActions = (actions ?? []).slice(0, 2);
  const actionSize = Math.max(44, theme.spacing.touchTarget);
  const resolvedSyncText = syncStatus ? (syncLabel ?? t(resolveSyncDefaultKey(syncStatus))) : null;
  const metaText = formatMobileHeaderMetaText(resolvedSyncText, subtitle);
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.94;

  return (
    <View
      testID={testID}
      style={[
        styles.container,
        {
          paddingTop: topPadding,
          paddingHorizontal: theme.spacing.screenX,
          backgroundColor: theme.colors.canvas,
          borderBottomColor: theme.colors.hairline,
          borderBottomWidth: showBorder ? StyleSheet.hairlineWidth : 0,
        },
      ]}
    >
      <View style={styles.row}>
        {onBack ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.common.back")}
            onPress={onBack}
            style={({ pressed }) => [
              styles.backBtn,
              {
                minWidth: actionSize,
                minHeight: actionSize,
                borderRadius: theme.radii.pill === 0 ? 0 : actionSize / 2,
              },
              pressed
                ? {
                    backgroundColor: theme.colors.subtleSurface,
                    transform: [{ scale: pressScale }],
                  }
                : undefined,
            ]}
          >
            <AltArrowLeftIcon size={22} color={theme.colors.foreground} />
          </Pressable>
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
                  : {
                      fontSize: 17,
                      lineHeight: 22,
                      fontWeight: "600" as const,
                    }),
              },
            ]}
          >
            {title}
          </Text>

          {metaText.length > 0 ? (
            <View style={styles.metaRow}>
              {syncStatus && resolvedSyncText ? (
                <View
                  style={[
                    styles.syncDot,
                    { backgroundColor: resolveSyncDotColor(theme, syncStatus) },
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
          <View style={styles.actions}>
            {visibleActions.map((action) => (
              <Pressable
                key={action.key}
                testID={action.testID}
                accessibilityRole="button"
                accessibilityLabel={action.accessibilityLabel}
                accessibilityState={{ disabled: Boolean(action.disabled) }}
                disabled={action.disabled}
                onPress={action.onPress}
                style={({ pressed }) => [
                  styles.actionBtn,
                  {
                    minWidth: actionSize,
                    minHeight: actionSize,
                    borderRadius: theme.radii.pill === 0 ? 0 : actionSize / 2,
                    opacity: action.disabled ? 0.45 : 1,
                  },
                  pressed && !action.disabled
                    ? {
                        backgroundColor: theme.colors.subtleSurface,
                        transform: [{ scale: pressScale }],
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
                        borderColor: theme.colors.canvas,
                      },
                    ]}
                  />
                ) : null}
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingBottom: 10,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  backBtn: {
    minWidth: 48,
    minHeight: 48,
    borderRadius: 24,
    marginLeft: -12,
    alignItems: "center",
    justifyContent: "center",
  },
  titleBlock: {
    flex: 1,
    gap: 2,
  },
  rootTitle: {
    letterSpacing: -0.5,
  },
  detailTitle: {
    letterSpacing: -0.2,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexWrap: "nowrap",
  },
  syncDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  metaText: {
    flexShrink: 1,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    marginRight: -6,
  },
  actionBtn: {
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  badgeDot: {
    position: "absolute",
    top: 10,
    right: 10,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5,
  },
});
