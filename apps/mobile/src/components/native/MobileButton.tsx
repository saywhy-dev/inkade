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
import {
  resolveCompactHitSlop,
  resolveMobilePressScale,
  resolveMobileTouchTarget,
} from "./native-primitive-helpers.ts";

export type MobileButtonVariant =
  | "primary"
  | "ink"
  | "tonal"
  | "outline"
  | "secondary"
  | "ghost"
  | "destructive";
export type MobileButtonSize = "sm" | "compact" | "md" | "lg";

export interface MobileButtonProps {
  readonly label?: string | undefined;
  readonly variant?: MobileButtonVariant | undefined;
  readonly size?: MobileButtonSize | undefined;
  readonly compact?: boolean | undefined;
  readonly iconOnly?: boolean | undefined;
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
  readonly paddingVertical: number;
  readonly fontSize: number;
  readonly lineHeight: number;
}

const SIZE_METRICS: Readonly<Record<MobileButtonSize, ButtonSizeMetrics>> = {
  sm: { minHeight: 32, paddingHorizontal: 12, paddingVertical: 5, fontSize: 13.5, lineHeight: 18 },
  compact: { minHeight: 32, paddingHorizontal: 10, paddingVertical: 5, fontSize: 13, lineHeight: 17 },
  md: { minHeight: 42, paddingHorizontal: 14, paddingVertical: 9, fontSize: 15, lineHeight: 20 },
  lg: { minHeight: 48, paddingHorizontal: 18, paddingVertical: 11, fontSize: 16, lineHeight: 22 },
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
    case "ink":
      return {
        backgroundColor: theme.colors.foreground,
        borderColor: "transparent",
        borderWidth: 0,
        textColor: theme.colors.canvas,
      };
    case "tonal":
    case "secondary":
      return {
        backgroundColor: theme.colors.subtleSurface,
        borderColor: theme.colors.surfaceRim,
        borderWidth: StyleSheet.hairlineWidth,
        textColor: theme.colors.foreground,
      };
    case "outline":
      return {
        backgroundColor: "transparent",
        borderColor: theme.colors.surfaceRim,
        borderWidth: 1,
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
 * Shared mobile button primitive with tactile haptics, centralized reduced-motion press
 * scaling, icon-only/compact/loading modes, and locked touch-target sizing.
 */
export function MobileButton({
  label,
  variant = "secondary",
  size = "md",
  compact = false,
  iconOnly = false,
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
  const metrics = SIZE_METRICS[compact ? "compact" : size];
  const isDisabled = disabled || loading;
  const minTouch = resolveMobileTouchTarget(theme);
  const resolvedMinHeight = minHeight ?? metrics.minHeight;
  const horizontalHitSlop = iconOnly
    ? Math.max(0, Math.ceil((minTouch - resolvedMinHeight) / 2))
    : 4;
  const hitSlop = resolveCompactHitSlop(resolvedMinHeight, minTouch, horizontalHitSlop);
  const resolvedLabel = label ?? "";
  const accessibilityText = accessibilityLabel ?? (label ?? undefined);

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityText}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      disabled={isDisabled}
      hitSlop={hitSlop}
      onPress={() => {
        if (haptic) void triggerSelectionHaptic(hapticsEnabled);
        onPress();
      }}
      style={({ pressed }) => [
        styles.button,
        fullWidth && !iconOnly ? styles.fullWidth : undefined,
        {
          minHeight: resolvedMinHeight,
          minWidth: iconOnly ? resolvedMinHeight : undefined,
          width: iconOnly ? resolvedMinHeight : undefined,
          paddingHorizontal: iconOnly ? 0 : metrics.paddingHorizontal,
          paddingVertical: iconOnly ? 0 : metrics.paddingVertical,
          backgroundColor:
            variant === "ghost" && pressed && !isDisabled
              ? theme.colors.subtleSurface
              : appearance.backgroundColor,
          borderColor: appearance.borderColor,
          borderWidth: appearance.borderWidth,
          borderRadius: theme.radii.control,
          opacity: resolvePressedOpacity(pressed, isDisabled),
          transform: [{ scale: resolveMobilePressScale(theme, pressed && !isDisabled) }],
        },
        style,
      ]}
    >
      {loading ? <ActivityIndicator size="small" color={appearance.textColor} /> : icon}
      {!iconOnly && resolvedLabel.length > 0 ? (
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
          {resolvedLabel}
        </Text>
      ) : null}
      {!iconOnly ? trailingIcon : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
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
