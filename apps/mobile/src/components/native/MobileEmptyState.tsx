import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveMobilePressScale, resolveMobileTouchTarget } from "./native-primitive-helpers.ts";

export type MobileEmptyStateVariant = "empty" | "loading" | "error";

export interface MobileEmptyStateProps {
  readonly variant?: MobileEmptyStateVariant | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly compact?: boolean | undefined;
  readonly testID?: string | undefined;
}

export function MobileEmptyState({
  variant = "empty",
  title,
  description,
  icon,
  actionLabel,
  onAction,
  compact = false,
  testID,
}: MobileEmptyStateProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const resolvedTitle =
    title ?? (variant === "loading" ? t("mobile.common.loading") : t("mobile.common.empty"));
  const resolvedActionLabel =
    actionLabel ?? (variant === "error" && onAction ? t("mobile.common.retry") : undefined);
  const badgeNode =
    variant === "loading" ? <ActivityIndicator color={theme.colors.actionTint} /> : icon;

  return (
    <View
      testID={testID}
      style={[
        styles.container,
        compact ? styles.compactPadding : styles.regularPadding,
      ]}
    >
      {badgeNode ? (
        <View
          style={[
            styles.iconWrap,
            {
              backgroundColor: theme.colors.subtleSurface,
              borderRadius: theme.radii.pill,
            },
          ]}
        >
          {badgeNode}
        </View>
      ) : null}

      <Text
        maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
        style={[
          styles.title,
          {
            fontSize: theme.typography.rowTitle.fontSize,
            lineHeight: theme.typography.rowTitle.lineHeight,
            fontWeight: theme.typography.rowTitle.fontWeight,
            color: theme.colors.foreground,
          },
        ]}
      >
        {resolvedTitle}
      </Text>

      {description ? (
        <Text
          maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
          style={[
            styles.description,
            {
              fontSize: theme.typography.bodySecondary.fontSize,
              lineHeight: theme.typography.bodySecondary.lineHeight,
              color: theme.colors.mutedForeground,
            },
          ]}
        >
          {description}
        </Text>
      ) : null}

      {resolvedActionLabel && onAction ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={resolvedActionLabel}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onAction();
          }}
          style={({ pressed }) => [
            styles.actionBtn,
            {
              minHeight: resolveMobileTouchTarget(theme),
              backgroundColor: theme.colors.actionTint,
              borderRadius: theme.radii.control,
              transform: [{ scale: resolveMobilePressScale(theme, pressed) }],
            },
          ]}
        >
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.actionLabel, { color: theme.colors.actionTintOnSolid }]}
          >
            {resolvedActionLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    gap: 10,
  },
  regularPadding: {
    paddingVertical: 48,
  },
  compactPadding: {
    paddingVertical: 24,
  },
  iconWrap: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  title: {
    textAlign: "center",
  },
  description: {
    textAlign: "center",
    maxWidth: 320,
  },
  actionBtn: {
    marginTop: 6,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  actionLabel: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
});
