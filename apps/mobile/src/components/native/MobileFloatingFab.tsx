import { useInkadeTranslation } from "@inkade/i18n";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import React from "react";
import { Pressable, StyleSheet } from "react-native";
import { triggerImpactHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface MobileFloatingFabProps {
  readonly onPress: () => void;
  readonly onLongPress?: (() => void) | undefined;
  readonly bottomOffset?: number | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly accessibilityHint?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly testID?: string | undefined;
}

const FAB_SIZE = 56;

export function MobileFloatingFab({
  onPress,
  onLongPress,
  bottomOffset = 16,
  accessibilityLabel,
  accessibilityHint,
  disabled = false,
  testID,
}: MobileFloatingFabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const resolvedLabel = accessibilityLabel ?? t("mobile.capture.title");
  const resolvedHint = accessibilityHint ?? t("mobile.capture.quickHint");
  const fabRadius = theme.radii.pill === 0 ? 0 : FAB_SIZE / 2;

  const handlePress = () => {
    if (disabled) return;
    void triggerImpactHaptic(hapticsEnabled, "light");
    onPress();
  };

  const handleLongPress = () => {
    if (disabled || !onLongPress) return;
    void triggerImpactHaptic(hapticsEnabled, "medium");
    onLongPress();
  };

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={resolvedLabel}
      accessibilityHint={resolvedHint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      delayLongPress={380}
      onPress={handlePress}
      onLongPress={onLongPress ? handleLongPress : undefined}
      style={({ pressed }) => [
        styles.fab,
        {
          right: theme.spacing.screenX,
          bottom: bottomOffset,
          backgroundColor: theme.colors.primary,
          borderRadius: fabRadius,
          opacity: disabled ? 0.45 : 1,
          transform: [{ scale: pressed && !disabled ? 0.94 : 1 }],
        },
      ]}
    >
      <AddIcon size={26} color={theme.colors.onPrimary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: "absolute",
    width: FAB_SIZE,
    height: FAB_SIZE,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 60,
    shadowColor: "#000000",
    shadowOpacity: 0.24,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 5 },
    elevation: 8,
  },
});
