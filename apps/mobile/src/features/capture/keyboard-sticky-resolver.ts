import type React from "react";
import type { StyleProp, ViewStyle } from "react-native";

export interface KeyboardStickyOffset {
  readonly closed?: number | undefined;
  readonly opened?: number | undefined;
}

export interface NativeKeyboardStickyViewProps {
  readonly offset?: {
    readonly closed?: number;
    readonly opened?: number;
  };
  readonly enabled?: boolean;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
  readonly children?: React.ReactNode;
}

export type NativeKeyboardStickyViewComponent =
  React.ComponentType<NativeKeyboardStickyViewProps>;

let cachedStickyView: NativeKeyboardStickyViewComponent | null | undefined;

function isBunRuntime(): boolean {
  return typeof (globalThis as { readonly Bun?: unknown }).Bun !== "undefined";
}

/**
 * Lazily resolves `react-native-keyboard-controller`'s `KeyboardStickyView` so native
 * builds get 60fps synchronized keyboard tracking while Bun tests degrade cleanly to `null`.
 */
export function resolveKeyboardStickyView(): NativeKeyboardStickyViewComponent | null {
  if (cachedStickyView !== undefined) {
    return cachedStickyView;
  }
  if (isBunRuntime()) {
    cachedStickyView = null;
    return null;
  }
  try {
    // Literal synchronous require() keeps Metro bundling compatible + safe Bun fallback.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("react-native-keyboard-controller") as {
      readonly KeyboardStickyView?: NativeKeyboardStickyViewComponent;
    };
    if (typeof mod?.KeyboardStickyView === "function") {
      cachedStickyView = mod.KeyboardStickyView;
      return cachedStickyView;
    }
  } catch {
    /* Native keyboard controller unavailable in non-RN test runtime; use inset fallback. */
  }
  cachedStickyView = null;
  return null;
}
