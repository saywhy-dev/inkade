import React from "react";
import { StyleSheet, View, type DimensionValue, type StyleProp, type ViewStyle } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";

export type MobileSkeletonRadius = "control" | "card" | "group" | "pill" | number;

export interface MobileSkeletonProps {
  readonly width?: DimensionValue | undefined;
  readonly height?: number | undefined;
  readonly radius?: MobileSkeletonRadius | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
}

function resolveSkeletonRadius(theme: Pick<MobileTheme, "radii">, radius: MobileSkeletonRadius): number {
  if (typeof radius === "number") return radius;
  return theme.radii[radius];
}

/**
 * Quiet surface placeholder used while local/remote queries hydrate. Locked to the theme
 * trough surface so it matches every four-domain screen without extra borders.
 */
export function MobileSkeleton({
  width = "100%",
  height = 16,
  radius = "control",
  style,
  testID = "mobile-skeleton",
}: MobileSkeletonProps): React.ReactElement {
  const { theme } = useMobileTheme();

  return (
    <View
      testID={testID}
      accessibilityState={{ busy: true }}
      style={[
        styles.skeleton,
        {
          width,
          height,
          borderRadius: resolveSkeletonRadius(theme, radius),
          backgroundColor: theme.colors.trough,
        },
        style,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  skeleton: { opacity: 0.72 },
});
