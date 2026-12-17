import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { InsetGroup, type InsetGroupSurface } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface SettingsTelemetryItem {
  readonly testID?: string | undefined;
  readonly label: string;
  readonly value: string;
  readonly valueColor?: string | undefined;
  readonly statusDotColor?: string | undefined;
  readonly numberOfLines?: number | undefined;
}

/**
 * Inset hairline telemetry list rendered as a single-level grouped surface.
 */
export function SettingsTelemetryList({
  testID,
  surface = "trough",
  items,
}: {
  readonly testID?: string | undefined;
  readonly surface?: InsetGroupSurface | undefined;
  readonly items: readonly SettingsTelemetryItem[];
}): React.ReactElement {
  const { theme } = useMobileTheme();

  return (
    <InsetGroup surface={surface} padding={14} testID={testID} style={styles.card}>
      {items.map((item, idx) => {
        const isLast = idx === items.length - 1;
        return (
          <View
            key={`${item.label}-${idx}`}
            testID={item.testID}
            style={[
              styles.row,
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
              style={[styles.label, { color: theme.colors.mutedForeground }]}
            >
              {item.label}
            </Text>
            <View style={styles.valueGroup}>
              {item.statusDotColor ? (
                <View style={[styles.dot, { backgroundColor: item.statusDotColor }]} />
              ) : null}
              <Text
                numberOfLines={item.numberOfLines}
                maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
                style={[
                  styles.value,
                  theme.typography.tabularNums,
                  { color: item.valueColor ?? theme.colors.foreground },
                ]}
              >
                {item.value}
              </Text>
            </View>
          </View>
        );
      })}
    </InsetGroup>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: "hidden",
  },
  row: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 10,
  },
  label: {
    fontSize: 13.5,
    lineHeight: 19,
  },
  valueGroup: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  value: {
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: "600",
    textAlign: "right",
    flexShrink: 1,
  },
});
