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

  return (
    <View
      style={[
        styles.header,
        {
          paddingTop: Math.max(insets.top + 10, 18),
          backgroundColor: theme.colors.card,
          borderBottomColor: theme.colors.border,
        },
      ]}
    >
      <View style={styles.headerText}>
        <Text style={[styles.headerTitle, { color: theme.colors.foreground }]}>{title}</Text>
        <Text style={[styles.headerSubtitle, { color: theme.colors.mutedForeground }]}>
          {subtitle}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("common.close")}
        onPress={onClose}
        style={styles.closeBtn}
      >
        <CloseIcon size={20} color={theme.colors.foreground} />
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
    <View style={[styles.row, !isLast && { ...styles.rowBorder, borderBottomColor: theme.colors.border }]}>
      <Text style={[styles.rowLabel, { color: theme.colors.mutedForeground }]}>{label}</Text>
      <Text
        numberOfLines={numberOfLines}
        style={[styles.rowValue, { color: valueColor ?? theme.colors.foreground }]}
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

function resolveActionButtonOpacity(disabled: boolean, pressed: boolean): number {
  if (disabled) return 0.5;
  if (pressed) return 0.8;
  return 1;
}

export function MobileActionButton({
  label,
  variant = "secondary",
  icon,
  disabled = false,
  loading = false,
  minHeight = 46,
  onPress,
}: MobileActionButtonProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const isPrimary = variant === "primary";
  const textColor = isPrimary ? theme.colors.onPrimary : theme.colors.foreground;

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
          backgroundColor: isPrimary ? theme.colors.primary : theme.colors.ground,
          borderColor: theme.colors.input,
          borderWidth: isPrimary ? 0 : 1,
          opacity: resolveActionButtonOpacity(disabled, pressed),
        },
      ]}
    >
      {loading ? <ActivityIndicator color={textColor} /> : icon}
      <Text style={[styles.actionBtnText, { color: textColor }]}>{label}</Text>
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
  headerTitle: { fontSize: 18, fontWeight: "700" },
  headerSubtitle: { fontSize: 12.5 },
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
  },
  rowBorder: {
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowLabel: { fontSize: 13.5 },
  rowValue: { fontSize: 13.5, fontWeight: "600", flexShrink: 1, textAlign: "right" },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 8,
  },
  actionBtnText: { fontSize: 13.5, fontWeight: "600" },
});
