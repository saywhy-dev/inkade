import React, { createContext, useContext } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";

export type MobileScreenSurface = "canvas" | "grouped" | "groupedCanvas" | "paper";

const MobileScreenSurfaceContext = createContext<MobileScreenSurface>("canvas");

export function useMobileScreenSurface(): MobileScreenSurface {
  return useContext(MobileScreenSurfaceContext);
}

export interface MobileScreenProps {
  readonly surface?: MobileScreenSurface | undefined;
  readonly padded?: boolean | undefined;
  readonly children: React.ReactNode;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
  readonly accessibilityLabel?: string | undefined;
}

export function resolveMobileScreenBackground(
  theme: Pick<MobileTheme, "colors">,
  surface: MobileScreenSurface,
): string {
  switch (surface) {
    case "grouped":
    case "groupedCanvas":
      return theme.colors.groupedCanvas;
    case "paper":
      return theme.colors.paper.background;
    case "canvas":
      return theme.colors.canvas;
  }
}

/**
 * Root layout primitive for mobile screens. Owns the four-domain surface background
 * (`canvas` / `grouped` / `paper`) and optional screen-edge horizontal padding.
 */
export function MobileScreen({
  surface = "canvas",
  padded = false,
  children,
  style,
  testID,
  accessibilityLabel,
}: MobileScreenProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const backgroundColor = resolveMobileScreenBackground(theme, surface);

  return (
    <MobileScreenSurfaceContext.Provider value={surface}>
      <View
        testID={testID}
        accessibilityLabel={accessibilityLabel}
        style={[
          styles.screen,
          {
            backgroundColor,
            paddingHorizontal: padded ? theme.spacing.screenX : 0,
          },
          style,
        ]}
      >
        {children}
      </View>
    </MobileScreenSurfaceContext.Provider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
});
