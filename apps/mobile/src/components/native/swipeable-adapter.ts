import type React from "react";

export type MobileSwipeActionTone = "default" | "primary" | "success" | "warning" | "destructive";

export interface MobileSwipeAction {
  readonly key: string;
  readonly label: string;
  readonly icon?: React.ReactNode | undefined;
  readonly tone?: MobileSwipeActionTone | undefined;
  readonly onPress: () => void;
  readonly testID?: string | undefined;
}

export interface SwipeableCloseHandle {
  close: () => void;
}

export interface NativeSwipeableProps {
  readonly friction?: number | undefined;
  readonly overshootLeft?: boolean | undefined;
  readonly overshootRight?: boolean | undefined;
  readonly renderLeftActions?:
    | ((
        progress: unknown,
        translation: unknown,
        swipeableMethods: SwipeableCloseHandle,
      ) => React.ReactNode)
    | undefined;
  readonly renderRightActions?:
    | ((
        progress: unknown,
        translation: unknown,
        swipeableMethods: SwipeableCloseHandle,
      ) => React.ReactNode)
    | undefined;
  readonly children: React.ReactNode;
}

export type NativeSwipeableComponent = React.ComponentType<NativeSwipeableProps>;

let cachedSwipeable: NativeSwipeableComponent | null | undefined;

function isBunRuntime(): boolean {
  return typeof (globalThis as { readonly Bun?: unknown }).Bun !== "undefined";
}

/**
 * Lazily resolves `react-native-gesture-handler/ReanimatedSwipeable` so `MobileRow` supports
 * 60fps native swipe actions on iOS/Android while remaining 100% safe inside Bun unit tests.
 */
export function resolveReanimatedSwipeable(): NativeSwipeableComponent | null {
  if (cachedSwipeable !== undefined) {
    return cachedSwipeable;
  }
  if (isBunRuntime()) {
    cachedSwipeable = null;
    return null;
  }
  try {
    // Literal synchronous require() for Metro compatibility + safe Bun fallback.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("react-native-gesture-handler/ReanimatedSwipeable") as {
      readonly default?: NativeSwipeableComponent;
    };
    if (typeof mod?.default === "function") {
      cachedSwipeable = mod.default;
      return cachedSwipeable;
    }
  } catch {
    // Gesture handler unavailable in non-RN test runtime; render row directly.
  }
  cachedSwipeable = null;
  return null;
}
