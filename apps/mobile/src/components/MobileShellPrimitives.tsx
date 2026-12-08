import { useInkadeTranslation } from "@inkade/i18n";
import { CloseIcon } from "@solar-icons/react-native/linear/close";
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export interface MobileModalHeaderProps {
  readonly title: string;
  readonly subtitle: string;
  readonly onClose: () => void;
}

export function MobileModalHeader({
  title,
  subtitle,
  onClose,
}: MobileModalHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.94;

  return (
    <View
      style={[
        styles.header,
        {
          paddingTop: Math.max(insets.top + 10, 18),
          backgroundColor: theme.colors.canvas,
          borderBottomColor: theme.colors.hairline,
        },
      ]}
    >
      <View style={styles.headerText}>
        <Text
          maxFontSizeMultiplier={theme.typography.sectionTitle.maxFontSizeMultiplier}
          style={[
            styles.headerTitle,
            {
              color: theme.colors.foreground,
              fontSize: theme.typography.sectionTitle.fontSize,
              lineHeight: theme.typography.sectionTitle.lineHeight,
            },
          ]}
        >
          {title}
        </Text>
        <Text
          maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
          style={[
            styles.headerSubtitle,
            {
              color: theme.colors.mutedForeground,
              fontSize: theme.typography.bodySecondary.fontSize,
              lineHeight: theme.typography.bodySecondary.lineHeight,
            },
          ]}
        >
          {subtitle}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("common.close")}
        onPress={onClose}
        style={({ pressed }) => [
          styles.closeBtn,
          pressed
            ? {
                backgroundColor: theme.colors.subtleSurface,
                transform: [{ scale: pressScale }],
              }
            : undefined,
        ]}
      >
        <CloseIcon size={20} color={theme.colors.statusIconForeground} />
      </Pressable>
    </View>
  );
}

export interface InfoRowItem {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly valueColor?: string | undefined;
  readonly numberOfLines?: number | undefined;
}

export function InfoRow({
  label,
  value,
  valueColor,
  numberOfLines,
  isLast = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly valueColor?: string | undefined;
  readonly numberOfLines?: number | undefined;
  readonly isLast?: boolean | undefined;
}): React.ReactElement {
  const { theme } = useMobileTheme();

  return (
    <View
      style={[
        styles.row,
        !isLast && { ...styles.rowBorder, borderBottomColor: theme.colors.hairline },
      ]}
    >
      <Text style={[styles.rowLabel, { color: theme.colors.mutedForeground }]}>{label}</Text>
      <Text
        numberOfLines={numberOfLines}
        style={[
          styles.rowValue,
          theme.typography.tabularNums,
          { color: valueColor ?? theme.colors.foreground },
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

export interface MobileActionButtonProps {
  readonly label: string;
  readonly variant?: "primary" | "secondary" | undefined;
  readonly icon?: React.ReactNode;
  readonly disabled?: boolean | undefined;
  readonly loading?: boolean | undefined;
  readonly minHeight?: number | undefined;
  readonly onPress: () => void;
}

export function MobileActionButton({
  label,
  variant = "secondary",
  icon,
  disabled = false,
  loading = false,
  minHeight = 48,
  onPress,
}: MobileActionButtonProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const isPrimary = variant === "primary";
  const textColor = isPrimary ? theme.colors.actionTintOnSolid : theme.colors.foreground;
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionBtn,
        {
          minHeight,
          backgroundColor: isPrimary ? theme.colors.actionTint : theme.colors.subtleSurface,
          borderRadius: theme.radii.control,
          borderWidth: 0,
          opacity: disabled ? 0.45 : 1,
          transform: [{ scale: pressed && !disabled ? pressScale : 1 }],
        },
      ]}
    >
      {loading ? <ActivityIndicator color={textColor} /> : icon}
      <Text
        maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
        style={[
          styles.actionBtnText,
          {
            color: textColor,
            fontSize: theme.typography.rowTitle.fontSize,
            lineHeight: theme.typography.rowTitle.lineHeight,
          },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerText: { flex: 1, gap: 2 },
  headerTitle: { fontSize: 20, lineHeight: 26, fontWeight: "700" },
  headerSubtitle: { fontSize: 14.5, lineHeight: 20 },
  closeBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    marginRight: -12,
    borderRadius: 24,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 36,
  },
  rowBorder: {
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowLabel: { fontSize: 14.5, lineHeight: 20 },
  rowValue: { fontSize: 14.5, lineHeight: 20, fontWeight: "600", flexShrink: 1, textAlign: "right" },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderRadius: 10,
  },
  actionBtnText: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
});
