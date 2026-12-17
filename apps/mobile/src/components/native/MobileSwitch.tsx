import React from "react";
import { Switch } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";

export interface MobileSwitchProps {
  readonly value: boolean;
  readonly onValueChange: (next: boolean) => void;
  readonly disabled?: boolean | undefined;
  readonly testID?: string | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly accessibilityHint?: string | undefined;
}

interface MobileSwitchColors {
  readonly onThumb: string;
  readonly offThumb: string;
  readonly onTrack: string;
  readonly offTrack: string;
}

function resolveSwitchColors(theme: Pick<MobileTheme, "colors" | "isDark">): MobileSwitchColors {
  return {
    onThumb: theme.colors.actionTintOnSolid,
    offThumb: theme.isDark ? "#E4E6EC" : "#FFFFFF",
    onTrack: theme.colors.actionTint,
    offTrack: theme.isDark ? "#4B5162" : "#D4D7DE",
  };
}

/**
 * Canonical mobile switch wrapping the native control with locked semantic track/thumb
 * colors and selection haptics.
 */
export function MobileSwitch({
  value,
  onValueChange,
  disabled = false,
  testID,
  accessibilityLabel,
  accessibilityHint,
}: MobileSwitchProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const colors = resolveSwitchColors(theme);

  return (
    <Switch
      testID={testID}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (disabled) return;
        void triggerSelectionHaptic(hapticsEnabled);
        onValueChange(next);
      }}
      thumbColor={value ? colors.onThumb : colors.offThumb}
      ios_backgroundColor={colors.offTrack}
      trackColor={{ false: colors.offTrack, true: colors.onTrack }}
    />
  );
}
