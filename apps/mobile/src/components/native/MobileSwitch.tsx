import React from "react";
import { StyleSheet, Switch, View } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  resolveCompactHitSlop,
  resolveMobileTouchTarget,
} from "./native-primitive-helpers.ts";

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

const SWITCH_VISUAL_HEIGHT = 30;

function resolveSwitchColors(theme: Pick<MobileTheme, "colors">): MobileSwitchColors {
  return {
    onThumb: theme.colors.actionTintOnSolid,
    offThumb: theme.colors.switchOffThumb,
    onTrack: theme.colors.actionTint,
    offTrack: theme.colors.switchOffTrack,
  };
}

/**
 * Canonical mobile switch wrapping the native control with locked semantic track/thumb
 * colors, >= 44pt/48dp ergonomic touch target clearance, and selection haptics.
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
  const minTouch = resolveMobileTouchTarget(theme);
  const hitSlop = resolveCompactHitSlop(SWITCH_VISUAL_HEIGHT, minTouch, 4);

  return (
    <View style={[styles.touchTarget, { minWidth: minTouch, minHeight: minTouch }]}>
      <Switch
        testID={testID}
        accessibilityRole="switch"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        hitSlop={hitSlop}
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
    </View>
  );
}

const styles = StyleSheet.create({
  touchTarget: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
});
