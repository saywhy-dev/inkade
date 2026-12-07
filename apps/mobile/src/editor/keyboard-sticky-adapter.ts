import type React from "react";
import type { StyleProp, ViewProps, ViewStyle } from "react-native";

export interface KeyboardStickyOffset {
  readonly closed?: number | undefined;
  readonly opened?: number | undefined;
}

export interface KeyboardStickyViewProps extends Omit<ViewProps, "style"> {
  readonly offset?: KeyboardStickyOffset | undefined;
  readonly enabled?: boolean | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly children?: React.ReactNode | undefined;
}

export type NativeKeyboardStickyViewComponent = React.ComponentType<KeyboardStickyViewProps>;

let cachedStickyView: NativeKeyboardStickyViewComponent | null | undefined;

function isBunRuntime(): boolean {
  return typeof (globalThis as { readonly Bun?: unknown }).Bun !== "undefined";
}

/**
 * Accepts both function/class React components and `React.forwardRef` / `React.memo` exotic
 * component objects (`typeof === "object" && "$$typeof" in candidate`), rejecting plain objects
 * and non-component values.
 */
export function isValidKeyboardStickyComponent(
  candidate: unknown,
): candidate is NativeKeyboardStickyViewComponent {
  return (
    typeof candidate === "function" ||
    (typeof candidate === "object" && candidate !== null && "$$typeof" in candidate)
  );
}

/**
 * Lazily resolves `react-native-keyboard-controller`'s `KeyboardStickyView` (which is a
 * `React.forwardRef` exotic object) so native builds ride smoothly above the soft keyboard on
 * Android 15 edge-to-edge & iOS while staying 100% safe inside Bun unit tests.
 */
export function resolveKeyboardStickyView(
  loader?: () => { readonly KeyboardStickyView?: unknown } | null | undefined,
): NativeKeyboardStickyViewComponent | null {
  if (!loader && cachedStickyView !== undefined) {
    return cachedStickyView;
  }
  if (!loader && isBunRuntime()) {
    cachedStickyView = null;
    return null;
  }
  try {
    const mod = loader
      ? loader()
      : // Literal synchronous require() keeps Metro bundling compatible + safe Bun fallback.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        (require("react-native-keyboard-controller") as {
          readonly KeyboardStickyView?: unknown;
        });
    const candidate = mod?.KeyboardStickyView;
    if (isValidKeyboardStickyComponent(candidate)) {
      if (!loader) {
        cachedStickyView = candidate;
      }
      return candidate;
    }
  } catch {
    /* Keyboard controller unavailable in non-RN runtime; fallback to keyboard inset. */
  }
  if (!loader) {
    cachedStickyView = null;
  }
  return null;
}
