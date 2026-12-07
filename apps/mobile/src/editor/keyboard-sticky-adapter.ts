import type React from "react";
import type { ViewProps } from "react-native";

export interface KeyboardStickyViewProps extends ViewProps {
  readonly offset?: {
    readonly closed?: number | undefined;
    readonly opened?: number | undefined;
  } | undefined;
  readonly enabled?: boolean | undefined;
  readonly children?: React.ReactNode | undefined;
}

export type NativeKeyboardStickyViewComponent = React.ComponentType<KeyboardStickyViewProps>;

let cachedStickyView: NativeKeyboardStickyViewComponent | null | undefined;

function isBunRuntime(): boolean {
  return typeof (globalThis as { readonly Bun?: unknown }).Bun !== "undefined";
}

/**
 * Lazily resolves `react-native-keyboard-controller`'s `KeyboardStickyView` so the edit toolbar
 * rides smoothly above the soft keyboard on Android 15 edge-to-edge & iOS while staying 100%
 * safe inside Bun unit tests.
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
    // Literal synchronous require() for Metro compatibility + safe Bun fallback.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("react-native-keyboard-controller") as {
      readonly KeyboardStickyView?: NativeKeyboardStickyViewComponent;
    };
    if (
      typeof mod?.KeyboardStickyView === "function" ||
      typeof mod?.KeyboardStickyView === "object"
    ) {
      cachedStickyView = mod.KeyboardStickyView ?? null;
      return cachedStickyView;
    }
  } catch {
    /* Keyboard controller unavailable in non-RN runtime; fallback to useKeyboardInset. */
  }
  cachedStickyView = null;
  return null;
}
