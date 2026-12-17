import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";

export type InsetGroupSurface = "canvas" | "groupedCanvas" | "trough" | "elevated";

export interface InsetGroupProps {
  readonly surface?: InsetGroupSurface | undefined;
  readonly inset?: "none" | "screen" | undefined;
  readonly padding?: number | undefined;
  readonly paddingVertical?: number | undefined;
  readonly children: React.ReactNode;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
  readonly accessibilityLabel?: string | undefined;
}

function resolveInsetGroupBackground(
  theme: Pick<MobileTheme, "colors">,
  surface: InsetGroupSurface,
): string {
  switch (surface) {
    case "groupedCanvas":
      return theme.colors.groupedCanvas;
    case "trough":
      return theme.colors.trough;
    case "elevated":
      return theme.colors.elevated;
    case "canvas":
      return theme.colors.canvas;
  }
}

/**
 * Rounded container that owns horizontal padding and radius so `MobileRow` children
 * never need negative margins. Supports the four locked Inkade Native surface domains.
 */
export function InsetGroup({
  surface = "canvas",
  inset = "none",
  padding = 16,
  paddingVertical = 0,
  children,
  style,
  testID,
  accessibilityLabel,
}: InsetGroupProps): React.ReactElement {
  const { theme } = useMobileTheme();

  return (
    <View
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.group,
        {
          backgroundColor: resolveInsetGroupBackground(theme, surface),
          borderRadius: theme.radii.group,
          borderColor: theme.colors.surfaceRim,
          paddingHorizontal: padding,
          paddingVertical,
          marginHorizontal: inset === "screen" ? theme.spacing.screenX : 0,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  group: {
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
});
