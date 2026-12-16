import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { LayersIcon } from "@solar-icons/react-native/linear/layers";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  resolveServerHostLabel,
  resolveWorkspaceRoleLabelKey,
} from "./settings-helpers.ts";

const BOTTOM_FADE_HEIGHT = 28;

export function SettingsBottomSafeShield({
  bottomInset,
  canvasColor,
}: {
  readonly bottomInset: number;
  readonly canvasColor: string;
}): React.ReactElement {
  const totalHeight = bottomInset + BOTTOM_FADE_HEIGHT;
  const fadeEndPct = (BOTTOM_FADE_HEIGHT / totalHeight) * 100;

  return (
    <View
      pointerEvents="none"
      testID="settings-bottom-safe-shield"
      style={[styles.bottomSafeShield, { height: totalHeight }]}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="inkade-settings-bottom-fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor={canvasColor} stopOpacity="0" />
            <Stop
              offset={`${(fadeEndPct * 0.42).toFixed(1)}%`}
              stopColor={canvasColor}
              stopOpacity="0.48"
            />
            <Stop
              offset={`${(fadeEndPct * 0.78).toFixed(1)}%`}
              stopColor={canvasColor}
              stopOpacity="0.92"
            />
            <Stop offset={`${fadeEndPct.toFixed(1)}%`} stopColor={canvasColor} stopOpacity="1" />
            <Stop offset="100%" stopColor={canvasColor} stopOpacity="1" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#inkade-settings-bottom-fade)" />
      </Svg>
    </View>
  );
}

export function SettingsGroupHeading({
  title,
  testID,
}: {
  readonly title: string;
  readonly testID?: string | undefined;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <Text
      testID={testID}
      maxFontSizeMultiplier={1.3}
      style={[styles.groupHeading, { color: theme.colors.mutedForeground }]}
    >
      {title}
    </Text>
  );
}

export function SettingsGroupCard({
  testID,
  children,
}: {
  readonly testID?: string | undefined;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View
      testID={testID}
      style={[
        styles.groupCard,
        {
          backgroundColor: theme.colors.elevatedSurface,
          borderColor: theme.colors.surfaceRim,
          borderRadius: theme.radii.card,
        },
      ]}
    >
      {children}
    </View>
  );
}

export function SettingsNavRow({
  testID,
  title,
  summary,
  summaryDotColor,
  leading,
  accessibilityLabel,
  showDivider = false,
  onPress,
}: {
  readonly testID?: string | undefined;
  readonly title: string;
  readonly summary: string;
  readonly summaryDotColor?: string | undefined;
  readonly leading?: React.ReactNode | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly showDivider?: boolean | undefined;
  readonly onPress: () => void;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        onPress();
      }}
      style={({ pressed }) => [
        styles.navRow,
        showDivider
          ? {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: theme.colors.hairline,
            }
          : undefined,
        pressed ? { backgroundColor: theme.colors.subtleSurface } : undefined,
      ]}
    >
      {leading ? <View style={styles.rowLeading}>{leading}</View> : null}
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.3}
        style={[styles.rowTitle, { color: theme.colors.foreground }]}
      >
        {title}
      </Text>
      <View style={styles.navRight}>
        {summaryDotColor ? (
          <View style={[styles.summaryDot, { backgroundColor: summaryDotColor }]} />
        ) : null}
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.25}
          style={[styles.navSummary, { color: theme.colors.mutedForeground }]}
        >
          {summary}
        </Text>
        <AltArrowRightIcon size={18} color={theme.colors.statusIconForeground} />
      </View>
    </Pressable>
  );
}

export function SettingsInlineRow({
  testID,
  title,
  description,
  leading,
  trailing,
  showDivider = false,
}: {
  readonly testID?: string | undefined;
  readonly title: string;
  readonly description?: string | undefined;
  readonly leading?: React.ReactNode | undefined;
  readonly trailing: React.ReactNode;
  readonly showDivider?: boolean | undefined;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View
      testID={testID}
      style={[
        styles.inlineRow,
        showDivider
          ? {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: theme.colors.hairline,
            }
          : undefined,
      ]}
    >
      {leading ? <View style={styles.rowLeading}>{leading}</View> : null}
      <View style={styles.inlineText}>
        <Text
          maxFontSizeMultiplier={1.3}
          style={[styles.rowTitle, { color: theme.colors.foreground }]}
        >
          {title}
        </Text>
        {description ? (
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.rowDescription, { color: theme.colors.mutedForeground }]}
          >
            {description}
          </Text>
        ) : null}
      </View>
      <View style={styles.inlineTrailing}>{trailing}</View>
    </View>
  );
}

export function SettingsTelemetryCard({
  testID,
  children,
}: {
  readonly testID?: string | undefined;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View
      testID={testID}
      style={[
        styles.telemetryCard,
        {
          backgroundColor: theme.colors.subtleSurface,
          borderColor: theme.colors.surfaceRim,
          borderRadius: theme.radii.control,
        },
      ]}
    >
      {children}
    </View>
  );
}

export function TelemetryRow({
  testID,
  label,
  value,
  valueColor,
  statusDotColor,
  numberOfLines,
  isLast = false,
}: {
  readonly testID?: string | undefined;
  readonly label: string;
  readonly value: string;
  readonly valueColor?: string | undefined;
  readonly statusDotColor?: string | undefined;
  readonly numberOfLines?: number | undefined;
  readonly isLast?: boolean | undefined;
}): React.ReactElement {
  const { theme } = useMobileTheme();

  return (
    <View
      testID={testID}
      style={[
        styles.telemetryRow,
        !isLast
          ? {
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: theme.colors.hairline,
            }
          : undefined,
      ]}
    >
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
        style={[styles.telemetryLabel, { color: theme.colors.mutedForeground }]}
      >
        {label}
      </Text>
      <View style={styles.telemetryValueGroup}>
        {statusDotColor ? (
          <View style={[styles.telemetryStatusDot, { backgroundColor: statusDotColor }]} />
        ) : null}
        <Text
          numberOfLines={numberOfLines}
          maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
          style={[
            styles.telemetryValue,
            theme.typography.tabularNums,
            { color: valueColor ?? theme.colors.foreground },
          ]}
        >
          {value}
        </Text>
      </View>
    </View>
  );
}

export function SettingsWorkspaceHeaderCard({
  onPress,
}: {
  readonly onPress: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const connection = useAppStore((s) => s.connection);
  const storeActiveWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const connected = connection.status === "connected" ? connection : null;
  const whoami = connected?.whoami ?? null;
  const workspaces = whoami?.workspaces ?? [];
  const activeWorkspaceId = storeActiveWorkspaceId ?? whoami?.workspaceId ?? null;
  const activeWorkspace =
    workspaces.find((item) => item.workspaceId === activeWorkspaceId) ?? workspaces[0] ?? null;
  const workspaceName = activeWorkspace?.name ?? t("nav.switchWorkspaceGroup");
  const roleLabel = activeWorkspace ? t(resolveWorkspaceRoleLabelKey(activeWorkspace.role)) : null;
  const statusLabel = t(
    isOnline ? "mobile.settings.networkOnline" : "mobile.settings.networkOffline",
  );
  const hostLabel = resolveServerHostLabel(connected?.baseUrl) || t("common.none");

  return (
    <Pressable
      testID="settings-workspace-header-card"
      accessibilityRole="button"
      accessibilityLabel={workspaceName}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        onPress();
      }}
      style={({ pressed }) => [
        styles.workspaceCard,
        {
          backgroundColor: theme.colors.elevatedSurface,
          borderColor: theme.colors.surfaceRim,
          borderRadius: theme.radii.card,
          opacity: pressed ? 0.86 : 1,
        },
      ]}
    >
      <View
        style={[
          styles.workspaceBadge,
          {
            backgroundColor: theme.colors.actionTintSubtle,
            borderRadius: theme.radii.control,
          },
        ]}
      >
        <LayersIcon size={20} color={theme.colors.actionTint} />
      </View>

      <View style={styles.workspaceText}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.25}
          style={[styles.workspaceEyebrow, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.settings.currentWorkspace")}
        </Text>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.3}
          style={[styles.workspaceName, { color: theme.colors.foreground }]}
        >
          {workspaceName}
        </Text>
        <View style={styles.workspaceMetaRow}>
          <View
            style={[
              styles.summaryDot,
              { backgroundColor: isOnline ? theme.colors.success : theme.colors.warning },
            ]}
          />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[styles.workspaceMeta, { color: theme.colors.mutedForeground }]}
          >
            {roleLabel ? `${roleLabel} · ${statusLabel}` : statusLabel}
          </Text>
        </View>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.workspaceHost, { color: theme.colors.mutedForeground }]}
        >
          {hostLabel}
        </Text>
      </View>

      <AltArrowRightIcon size={18} color={theme.colors.statusIconForeground} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bottomSafeShield: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
  groupHeading: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: "600",
    letterSpacing: 0.4,
    textTransform: "uppercase",
    paddingHorizontal: 4,
  },
  groupCard: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  navRow: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 10,
  },
  rowLeading: {
    width: 30,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  rowTitle: {
    flex: 1,
    fontSize: 15.5,
    lineHeight: 20,
    fontWeight: "500",
  },
  navRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
    maxWidth: "54%",
  },
  navSummary: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "500",
    flexShrink: 1,
  },
  summaryDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    flexShrink: 0,
  },
  inlineRow: {
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 10,
  },
  inlineText: { flex: 1, gap: 3 },
  rowDescription: { fontSize: 13, lineHeight: 18 },
  inlineTrailing: { flexShrink: 0, alignItems: "flex-end" },
  telemetryCard: {
    paddingHorizontal: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  telemetryRow: {
    minHeight: 42,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  telemetryLabel: {
    fontSize: 13.5,
    lineHeight: 18,
    flexShrink: 0,
  },
  telemetryValueGroup: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 7,
  },
  telemetryStatusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
  },
  telemetryValue: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
    flexShrink: 1,
    textAlign: "right",
  },
  workspaceCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  workspaceBadge: {
    width: 42,
    height: 42,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  workspaceText: { flex: 1, gap: 2 },
  workspaceEyebrow: { fontSize: 12, lineHeight: 16, fontWeight: "500" },
  workspaceName: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  workspaceMetaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  workspaceMeta: { fontSize: 13, lineHeight: 18, fontWeight: "500", flexShrink: 1 },
  workspaceHost: { fontSize: 12.5, lineHeight: 17 },
});
