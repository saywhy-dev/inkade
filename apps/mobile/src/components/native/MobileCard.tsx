import React from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import { resolveMobilePressScale } from "./native-primitive-helpers.ts";

export type MobileCardSurface = "elevated" | "trough" | "canvas";

export interface MobileCardProps {
  readonly surface?: MobileCardSurface | undefined;
  readonly padding?: number | undefined;
  readonly onPress?: (() => void) | undefined;
  readonly onLongPress?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly accessibilityHint?: string | undefined;
  readonly children: React.ReactNode;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
}

function resolveCardBackground(theme: Pick<MobileTheme, "colors">, surface: MobileCardSurface): string {
  switch (surface) {
    case "trough":
      return theme.colors.trough;
    case "canvas":
      return theme.colors.canvas;
    case "elevated":
      return theme.colors.elevated;
  }
}

/**
 * Tactile Inkade Native card with locked 14dp radius, hairline rim, and optional pressable state.
 */
export function MobileCard({
  surface = "elevated",
  padding = 14,
  onPress,
  onLongPress,
  disabled = false,
  accessibilityLabel,
  accessibilityHint,
  children,
  style,
  testID,
}: MobileCardProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const baseStyle = {
    backgroundColor: resolveCardBackground(theme, surface),
    borderColor: theme.colors.surfaceRim,
    borderRadius: theme.radii.card,
    padding,
  };
  const interactive = Boolean(onPress || onLongPress) && !disabled;

  if (!interactive) {
    return (
      <View testID={testID} accessibilityLabel={accessibilityLabel} style={[styles.card, baseStyle, style]}>
        {children}
      </View>
    );
  }

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={
        onPress
          ? () => {
              void triggerSelectionHaptic(hapticsEnabled);
              onPress();
            }
          : undefined
      }
      onLongPress={
        onLongPress
          ? () => {
              void triggerSelectionHaptic(hapticsEnabled);
              onLongPress();
            }
          : undefined
      }
      style={({ pressed }) => [
        styles.card,
        baseStyle,
        {
          opacity: pressed ? 0.9 : 1,
          transform: [{ scale: resolveMobilePressScale(theme, pressed) }],
        },
        style,
      ]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
  },
});
