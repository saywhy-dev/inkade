import type React from "react";
import type { ComponentRef, Ref, RefObject } from "react";
import type { ColorValue, View, ViewProps } from "react-native";

export type NativeGlassBackend =
  | "ios-liquid-glass"
  | "ios-blur"
  | "android-blur"
  | "translucent-fallback";

export type NativeBlurTargetRef = RefObject<ComponentRef<typeof View> | null>;

export type NativeGlassStyle = "clear" | "regular" | "none";
export type NativeGlassColorScheme = "auto" | "light" | "dark";

export interface NativeGlassViewProps extends ViewProps {
  readonly glassEffectStyle?: NativeGlassStyle | undefined;
  readonly tintColor?: ColorValue | undefined;
  readonly isInteractive?: boolean | undefined;
  readonly colorScheme?: NativeGlassColorScheme | undefined;
  readonly children?: React.ReactNode | undefined;
}

export interface NativeGlassContainerProps extends ViewProps {
  readonly spacing?: number | undefined;
  readonly children?: React.ReactNode | undefined;
}

export type NativeBlurMethod = "none" | "dimezisBlurView" | "dimezisBlurViewSdk31Plus";
export type NativeBlurTint =
  | "light"
  | "dark"
  | "default"
  | "systemChromeMaterialLight"
  | "systemChromeMaterialDark";

export interface NativeBlurViewProps extends ViewProps {
  readonly blurTarget?: NativeBlurTargetRef | undefined;
  readonly tint?: NativeBlurTint | undefined;
  readonly intensity?: number | undefined;
  readonly blurReductionFactor?: number | undefined;
  readonly blurMethod?: NativeBlurMethod | undefined;
  readonly children?: React.ReactNode | undefined;
}

export interface NativeBlurTargetViewProps extends ViewProps {
  readonly ref?: Ref<ComponentRef<typeof View>> | undefined;
  readonly children?: React.ReactNode | undefined;
}

export interface NativeGlassAdapter {
  readonly GlassView: React.ComponentType<NativeGlassViewProps> | null;
  readonly GlassContainer: React.ComponentType<NativeGlassContainerProps> | null;
  readonly isLiquidGlassAvailable: () => boolean;
  readonly BlurView: React.ComponentType<NativeBlurViewProps> | null;
  readonly BlurTargetView: React.ComponentType<NativeBlurTargetViewProps> | null;
}

const EMPTY_ADAPTER: NativeGlassAdapter = {
  GlassView: null,
  GlassContainer: null,
  isLiquidGlassAvailable: () => false,
  BlurView: null,
  BlurTargetView: null,
};

let cachedAdapter: NativeGlassAdapter | undefined;

function isBunRuntime(): boolean {
  return typeof (globalThis as { readonly Bun?: unknown }).Bun !== "undefined";
}

/**
 * Pure platform/capability router for `<NativeGlassSurface>`.
 * - iOS 26+ with Liquid Glass -> official `expo-glass-effect` `GlassView` (`UIGlassEffect`)
 * - iOS < 26 -> official `expo-blur` `BlurView` (`systemChromeMaterial*`)
 * - Android 12+ (SDK 31+) with a mounted sibling `BlurTargetView` ref -> official `expo-blur`
 *   `BlurView` with `blurMethod="dimezisBlurViewSdk31Plus"` (native GPU `RenderEffect`)
 * - Modals, non-target views, or Bun test runtime -> translucent specular-rimmed native surface
 */
export function resolveNativeGlassBackend(input: {
  readonly platformOs: string;
  readonly liquidGlassAvailable: boolean;
  readonly hasBlurTarget: boolean;
  readonly hasGlassView?: boolean | undefined;
  readonly hasBlurView?: boolean | undefined;
}): NativeGlassBackend {
  const glassViewReady = input.hasGlassView ?? true;
  const blurViewReady = input.hasBlurView ?? true;

  if (input.platformOs === "ios") {
    if (input.liquidGlassAvailable && glassViewReady) {
      return "ios-liquid-glass";
    }
    if (blurViewReady) {
      return "ios-blur";
    }
    return "translucent-fallback";
  }

  if (input.platformOs === "android") {
    if (input.hasBlurTarget && blurViewReady) {
      return "android-blur";
    }
    return "translucent-fallback";
  }

  return "translucent-fallback";
}

/**
 * Lazily resolves `expo-glass-effect` and `expo-blur` so iOS/Android use genuine native glass
 * and GPU blur libraries while Bun unit tests in Node stay 100% crash-free.
 */
export function resolveNativeGlassAdapter(): NativeGlassAdapter {
  if (cachedAdapter !== undefined) {
    return cachedAdapter;
  }
  if (isBunRuntime()) {
    cachedAdapter = EMPTY_ADAPTER;
    return cachedAdapter;
  }

  let GlassView: React.ComponentType<NativeGlassViewProps> | null = null;
  let GlassContainer: React.ComponentType<NativeGlassContainerProps> | null = null;
  let rawIsLiquidGlassAvailable: (() => boolean) | null = null;
  let BlurView: React.ComponentType<NativeBlurViewProps> | null = null;
  let BlurTargetView: React.ComponentType<NativeBlurTargetViewProps> | null = null;

  try {
    // Literal synchronous require() for Metro static bundling + safe non-RN fallback.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const glassMod = require("expo-glass-effect") as {
      readonly GlassView?: React.ComponentType<NativeGlassViewProps>;
      readonly GlassContainer?: React.ComponentType<NativeGlassContainerProps>;
      readonly isLiquidGlassAvailable?: () => boolean;
    };
    if (typeof glassMod?.GlassView === "function") {
      GlassView = glassMod.GlassView;
    }
    if (typeof glassMod?.GlassContainer === "function") {
      GlassContainer = glassMod.GlassContainer;
    }
    if (typeof glassMod?.isLiquidGlassAvailable === "function") {
      rawIsLiquidGlassAvailable = glassMod.isLiquidGlassAvailable;
    }
  } catch {
    // expo-glass-effect unavailable in non-RN runtime; degrade cleanly to blur/translucent fallback.
  }

  try {
    // Literal synchronous require() for Metro static bundling + safe non-RN fallback.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const blurMod = require("expo-blur") as {
      readonly BlurView?: React.ComponentType<NativeBlurViewProps>;
      readonly BlurTargetView?: React.ComponentType<NativeBlurTargetViewProps>;
    };
    if (typeof blurMod?.BlurView === "function") {
      BlurView = blurMod.BlurView;
    }
    if (typeof blurMod?.BlurTargetView === "function") {
      BlurTargetView = blurMod.BlurTargetView;
    }
  } catch {
    // expo-blur unavailable in non-RN runtime; degrade cleanly to translucent fallback.
  }

  const isLiquidGlassAvailable = (): boolean => {
    if (!rawIsLiquidGlassAvailable) {
      return false;
    }
    try {
      return Boolean(rawIsLiquidGlassAvailable());
    } catch {
      // Guard against missing native ExpoGlassEffect bridge on unsupported platforms.
      return false;
    }
  };

  cachedAdapter = {
    GlassView,
    GlassContainer,
    isLiquidGlassAvailable,
    BlurView,
    BlurTargetView,
  };
  return cachedAdapter;
}
