import { useEffect, useRef, useState } from "react";
import { Animated } from "react-native";
import type { MobileTabKey } from "./tab-fab-visibility.ts";

export const TAB_ICON_SIZE = 22;
export const CAPTURE_BUTTON_SIZE = 56;
export const FADE_ABOVE_DOCK_HEIGHT = 52;

export interface FloatingCapsuleTabBarProps {
  readonly activeTab: MobileTabKey;
  readonly visible: boolean;
  readonly showCaptureButton: boolean;
  readonly inboxBadge?: string | number | undefined;
  readonly threadsBadge?: string | number | undefined;
  readonly onSelectTab: (tab: MobileTabKey) => void;
  readonly onPressCapture: () => void;
  readonly onLongPressCapture?: (() => void) | undefined;
}

export interface TabItemSpec {
  readonly key: MobileTabKey;
  readonly label: string;
  readonly badge?: string | number | undefined;
}

export function resolveActiveTabPillBg(isDark: boolean): string {
  return isDark ? "rgba(255, 255, 255, 0.12)" : "rgba(15, 23, 42, 0.07)";
}

export function animateDockSpringScale(
  scaleValue: Animated.Value,
  toValue: number,
  reducedMotion: boolean,
  config: { readonly damping: number; readonly stiffness: number; readonly mass: number },
): void {
  if (reducedMotion) {
    scaleValue.setValue(1);
    return;
  }
  Animated.spring(scaleValue, {
    toValue,
    damping: config.damping,
    stiffness: config.stiffness,
    mass: config.mass,
    useNativeDriver: true,
  }).start();
}

export function useFloatingDockVisibility(args: {
  readonly visible: boolean;
  readonly reducedMotion: boolean;
  readonly quickDurationMs: number;
}): {
  readonly rendered: boolean;
  readonly visibilityOpacity: Animated.Value;
  readonly visibilityOffset: Animated.Value;
} {
  const { visible, reducedMotion, quickDurationMs } = args;
  const [rendered, setRendered] = useState(visible);
  const visibilityOpacity = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const visibilityOffset = useRef(new Animated.Value(visible ? 0 : 18)).current;

  useEffect(() => {
    if (visible) {
      setRendered(true);
      if (reducedMotion) {
        visibilityOpacity.setValue(1);
        visibilityOffset.setValue(0);
        return;
      }
      Animated.parallel([
        Animated.timing(visibilityOpacity, {
          toValue: 1,
          duration: quickDurationMs,
          useNativeDriver: true,
        }),
        Animated.spring(visibilityOffset, {
          toValue: 0,
          damping: 20,
          stiffness: 340,
          mass: 0.7,
          useNativeDriver: true,
        }),
      ]).start();
      return;
    }

    if (reducedMotion) {
      visibilityOpacity.setValue(0);
      visibilityOffset.setValue(18);
      setRendered(false);
      return;
    }

    Animated.parallel([
      Animated.timing(visibilityOpacity, { toValue: 0, duration: 130, useNativeDriver: true }),
      Animated.timing(visibilityOffset, { toValue: 18, duration: 130, useNativeDriver: true }),
    ]).start(({ finished }) => {
      if (finished) setRendered(false);
    });
  }, [quickDurationMs, reducedMotion, visibilityOffset, visibilityOpacity, visible]);

  return { rendered, visibilityOpacity, visibilityOffset };
}
