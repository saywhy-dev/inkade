import { CheckIcon } from "@solar-icons/react-native/bold/check";
import React, { useEffect, useRef } from "react";
import {
  Animated,
  Pressable,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveMobileTouchTarget } from "./native-primitive-helpers.ts";

export interface MobileTaskCheckboxProps {
  readonly checked: boolean;
  readonly onPress: () => void;
  readonly accessibilityLabel: string;
  readonly overdue?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly hitAreaSize?: number | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
}

const BOX_SIZE = 20;
const BOX_BORDER_WIDTH = 1.6;
const CHECK_ICON_SIZE = 12;

export function MobileTaskCheckbox({
  checked,
  onPress,
  accessibilityLabel,
  overdue = false,
  disabled = false,
  hitAreaSize,
  style,
  testID,
}: MobileTaskCheckboxProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const boxScale = useRef(new Animated.Value(1)).current;
  const checkScale = useRef(new Animated.Value(checked ? 1 : 0)).current;
  const prevCheckedRef = useRef(checked);

  useEffect(() => {
    if (prevCheckedRef.current === checked) {
      return;
    }
    prevCheckedRef.current = checked;

    if (theme.effectiveReducedMotion) {
      boxScale.setValue(1);
      checkScale.setValue(checked ? 1 : 0);
      return;
    }

    boxScale.setValue(0.84);
    const animations: Animated.CompositeAnimation[] = [
      Animated.spring(boxScale, {
        toValue: 1,
        damping: 14,
        stiffness: 380,
        mass: 0.6,
        useNativeDriver: true,
      }),
    ];

    if (checked) {
      checkScale.setValue(0.55);
      animations.push(
        Animated.spring(checkScale, {
          toValue: 1,
          damping: 14,
          stiffness: 380,
          mass: 0.6,
          useNativeDriver: true,
        }),
      );
    } else {
      checkScale.setValue(0);
    }

    Animated.parallel(animations).start();
  }, [boxScale, checkScale, checked, theme.effectiveReducedMotion]);

  const resolvedHitSize = hitAreaSize ?? resolveMobileTouchTarget(theme);
  const boxRadius = Math.max(4, theme.radii.control - 4);
  const uncheckedBorder = overdue ? theme.colors.todayFlag : theme.colors.checkboxBorder;
  const boxBorderColor = checked ? theme.colors.actionTint : uncheckedBorder;
  const boxBg = checked ? theme.colors.actionTint : "transparent";

  const handlePress = () => {
    if (disabled) return;
    void triggerSelectionHaptic(hapticsEnabled);
    onPress();
  };

  return (
    <Pressable
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      hitSlop={4}
      onPress={handlePress}
      style={({ pressed }) => {
        let opacity = 1;
        if (disabled) {
          opacity = 0.45;
        } else if (pressed) {
          opacity = 0.78;
        }
        return [
          styles.hitTarget,
          {
            minWidth: resolvedHitSize,
            minHeight: resolvedHitSize,
            opacity,
          },
          style,
        ];
      }}
    >
      <Animated.View
        style={[
          styles.box,
          {
            borderRadius: boxRadius,
            borderColor: boxBorderColor,
            backgroundColor: boxBg,
            transform: [{ scale: boxScale }],
          },
        ]}
      >
        {checked ? (
          <Animated.View style={{ transform: [{ scale: checkScale }] }}>
            <CheckIcon size={CHECK_ICON_SIZE} color={theme.colors.actionTintOnSolid} />
          </Animated.View>
        ) : null}
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hitTarget: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  box: {
    width: BOX_SIZE,
    height: BOX_SIZE,
    borderWidth: BOX_BORDER_WIDTH,
    alignItems: "center",
    justifyContent: "center",
  },
});
