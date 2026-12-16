import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";

export type MobileButtonVariant = "primary" | "secondary" | "ghost" | "destructive";
export type MobileButtonSize = "sm" | "md" | "lg";

export interface MobileButtonProps {
  readonly label: string;
  readonly variant?: MobileButtonVariant | undefined;
  readonly size?: MobileButtonSize | undefined;
  readonly minHeight?: number | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly trailingIcon?: React.ReactNode | undefined;
  readonly disabled?: boolean | undefined;
  readonly loading?: boolean | undefined;
  readonly fullWidth?: boolean | undefined;
  readonly haptic?: boolean | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly accessibilityHint?: string | undefined;
  readonly onPress: () => void;
}

export interface MobileButtonAppearance {
  readonly backgroundColor: string;
  readonly borderColor: string;
  readonly borderWidth: number;
  readonly textColor: string;
}

interface ButtonSizeMetrics {
  readonly minHeight: number;
  readonly paddingHorizontal: number;
  readonly fontSize: number;
  readonly lineHeight: number;
}

const SIZE_METRICS: Readonly<Record<MobileButtonSize, ButtonSizeMetrics>> = {
  sm: { minHeight: 34, paddingHorizontal: 12, fontSize: 13.5, lineHeight: 18 },
  md: { minHeight: 44, paddingHorizontal: 14, fontSize: 15, lineHeight: 20 },
  lg: { minHeight: 50, paddingHorizontal: 18, fontSize: 16, lineHeight: 22 },
};

/**
 * Maps a `MobileButton` variant to borderless semantic colors for the active theme.
 */
export function resolveMobileButtonAppearance(
  theme: Pick<MobileTheme, "colors">,
  variant: MobileButtonVariant,
): MobileButtonAppearance {
  switch (variant) {
    case "primary":
      return {
        backgroundColor: theme.colors.actionTint,
        borderColor: "transparent",
        borderWidth: 0,
        textColor: theme.colors.actionTintOnSolid,
      };
    case "secondary":
      return {
        backgroundColor: theme.colors.subtleSurface,
        borderColor: theme.colors.surfaceRim,
        borderWidth: StyleSheet.hairlineWidth,
        textColor: theme.colors.foreground,
      };
    case "ghost":
      return {
        backgroundColor: "transparent",
        borderColor: "transparent",
        borderWidth: 0,
        textColor: theme.colors.actionTint,
      };
    case "destructive":
      return {
        backgroundColor: theme.colors.destructiveSubtle,
        borderColor: theme.colors.destructive,
        borderWidth: StyleSheet.hairlineWidth,
        textColor: theme.colors.destructive,
      };
  }
}

function resolvePressedOpacity(pressed: boolean, isDisabled: boolean): number {
  if (isDisabled) return 0.45;
  return pressed ? 0.84 : 1;
}

/**
 * Shared mobile button primitive with tactile haptics, reduced-motion press scaling,
 * inline spinner support, and semantic borderless variants.
 */
export function MobileButton({
  label,
  variant = "secondary",
  size = "md",
  minHeight,
  icon,
  trailingIcon,
  disabled = false,
  loading = false,
  fullWidth = false,
  haptic = true,
  style,
  testID,
  accessibilityLabel,
  accessibilityHint,
  onPress,
}: MobileButtonProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const appearance = resolveMobileButtonAppearance(theme, variant);
  const metrics = SIZE_METRICS[size];
  const isDisabled = disabled || loading;
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      disabled={isDisabled}
      onPress={() => {
        if (haptic) void triggerSelectionHaptic(hapticsEnabled);
        onPress();
      }}
      style={({ pressed }) => [
        styles.button,
        fullWidth ? styles.fullWidth : undefined,
        {
          minHeight: minHeight ?? metrics.minHeight,
          paddingHorizontal: metrics.paddingHorizontal,
          backgroundColor:
            variant === "ghost" && pressed && !isDisabled
              ? theme.colors.subtleSurface
              : appearance.backgroundColor,
          borderColor: appearance.borderColor,
          borderWidth: appearance.borderWidth,
          borderRadius: theme.radii.control,
          opacity: resolvePressedOpacity(pressed, isDisabled),
          transform: [{ scale: pressed && !isDisabled ? pressScale : 1 }],
        },
        style,
      ]}
    >
      {loading ? <ActivityIndicator size="small" color={appearance.textColor} /> : icon}
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
        style={[
          styles.label,
          {
            color: appearance.textColor,
            fontSize: metrics.fontSize,
            lineHeight: metrics.lineHeight,
          },
        ]}
      >
        {label}
      </Text>
      {trailingIcon}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 10,
  },
  fullWidth: {
    width: "100%",
  },
  label: {
    flexShrink: 1,
    fontWeight: "600",
    letterSpacing: -0.1,
  },
});
