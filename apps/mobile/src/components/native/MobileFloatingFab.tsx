import { useInkadeTranslation } from "@inkade/i18n";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import React, { useRef } from "react";
import { Animated, Pressable, StyleSheet } from "react-native";
import { triggerImpactHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveFloatingFabShadow } from "./native-primitive-helpers.ts";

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
  const pressScale = useRef(new Animated.Value(1)).current;

  const resolvedLabel = accessibilityLabel ?? t("mobile.capture.title");
  const resolvedHint = accessibilityHint ?? t("mobile.capture.quickHint");
  const fabRadius = theme.radii.pill === 0 ? 0 : FAB_SIZE / 2;
  const fabShadow = resolveFloatingFabShadow(theme);

  const animateScale = (toValue: number) => {
    if (disabled || theme.effectiveReducedMotion) {
      pressScale.setValue(1);
      return;
    }
    Animated.spring(pressScale, {
      toValue,
      damping: 16,
      stiffness: 340,
      mass: 0.65,
      useNativeDriver: true,
    }).start();
  };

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
    <Animated.View
      style={[
        styles.fabShell,
        {
          right: theme.spacing.screenX,
          bottom: bottomOffset,
          borderRadius: fabRadius,
          backgroundColor: theme.colors.actionTint,
          shadowColor: fabShadow.shadowColor,
          shadowOpacity: fabShadow.shadowOpacity,
          shadowRadius: fabShadow.shadowRadius,
          elevation: fabShadow.elevation,
          opacity: disabled ? 0.45 : 1,
          transform: [{ scale: pressScale }],
        },
      ]}
    >
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={resolvedLabel}
        accessibilityHint={resolvedHint}
        accessibilityState={{ disabled }}
        disabled={disabled}
        delayLongPress={380}
        onPressIn={() => animateScale(0.93)}
        onPressOut={() => animateScale(1)}
        onPress={handlePress}
        onLongPress={onLongPress ? handleLongPress : undefined}
        style={[styles.fabPressable, { borderRadius: fabRadius }]}
      >
        <AddIcon size={26} color={theme.colors.actionTintOnSolid} />
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fabShell: {
    position: "absolute",
    width: FAB_SIZE,
    height: FAB_SIZE,
    zIndex: 60,
    shadowOffset: { width: 0, height: 6 },
  },
  fabPressable: {
    width: FAB_SIZE,
    height: FAB_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
});
