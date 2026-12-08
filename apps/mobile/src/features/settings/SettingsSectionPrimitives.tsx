import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface SettingsSectionProps {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly spaced?: boolean | undefined;
  readonly onLayoutY?: ((y: number) => void) | undefined;
  readonly children: React.ReactNode;
}

export function SettingsSectionHeader({
  icon,
  title,
}: {
  readonly icon: React.ReactNode;
  readonly title: string;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  const wellRadius = theme.radii.pill === 0 ? 0 : 8;

  return (
    <View style={styles.sectionHeaderRow}>
      <View
        style={[
          styles.sectionIconWell,
          {
            borderRadius: wellRadius,
            backgroundColor: theme.colors.subtleSurface,
            borderColor: theme.colors.surfaceRim,
          },
        ]}
      >
        {icon}
      </View>
      <Text style={[styles.sectionTitle, { color: theme.colors.mutedForeground }]}>{title}</Text>
    </View>
  );
}

export function SettingsSectionBlock({
  icon,
  title,
  spaced = false,
  onLayoutY,
  children,
}: SettingsSectionProps): React.ReactElement {
  const { theme } = useMobileTheme();

  return (
    <View
      style={[
        styles.section,
        spaced ? [styles.sectionSpaced, { borderTopColor: theme.colors.hairline }] : undefined,
      ]}
      onLayout={onLayoutY ? (evt) => onLayoutY(evt.nativeEvent.layout.y) : undefined}
    >
      <SettingsSectionHeader icon={icon} title={title} />
      <View style={styles.sectionBody}>{children}</View>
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
  const cardRadius = theme.radii.pill === 0 ? 0 : 18;

  return (
    <View
      testID={testID}
      style={[
        styles.telemetryCard,
        {
          backgroundColor: theme.colors.subtleSurface,
          borderRadius: cardRadius,
          borderColor: theme.colors.surfaceRim,
        },
      ]}
    >
      {children}
    </View>
  );
}

export function TelemetryRow({
  label,
  value,
  valueColor,
  statusDotColor,
  numberOfLines,
  isLast = false,
}: {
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

const styles = StyleSheet.create({
  section: {
    gap: 14,
  },
  sectionSpaced: {
    marginTop: 28,
    paddingTop: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  sectionIconWell: {
    width: 28,
    height: 28,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  sectionTitle: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "700",
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  sectionBody: {
    gap: 18,
  },
  telemetryCard: {
    paddingHorizontal: 14,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  telemetryRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  telemetryLabel: {
    fontSize: 14,
    lineHeight: 19,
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
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "600",
    flexShrink: 1,
    textAlign: "right",
  },
});
