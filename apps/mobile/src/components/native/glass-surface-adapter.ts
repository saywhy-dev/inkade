import {
  InkadeAndroidGlassTargetView,
  InkadeAndroidGlassView,
  InkadeScrollEdgeBlurView,
  isAndroidAgslRefractionAvailable as checkAndroidAgslRefractionAvailable,
  isAndroidNativeGlassAvailable as checkAndroidNativeGlassAvailable,
  type InkadeAndroidGlassTargetViewProps,
  type InkadeAndroidGlassViewProps,
  type InkadeScrollEdgeBlurViewProps,
} from "../../../modules/inkade-glass/index.ts";
import type React from "react";
import type { ComponentRef, Ref, RefObject } from "react";
import type { ColorValue, View, ViewProps } from "react-native";

export type NativeGlassBackend =
  | "ios-liquid-glass"
  | "ios-blur"
  | "android-native-glass"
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
  | "systemChromeMaterialDark"
  | "systemThinMaterialLight"
  | "systemThinMaterialDark"
  | "systemMaterialLight"
  | "systemMaterialDark";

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
  readonly AndroidGlassTargetView: React.ComponentType<InkadeAndroidGlassTargetViewProps> | null;
  readonly AndroidGlassView: React.ComponentType<InkadeAndroidGlassViewProps> | null;
  readonly ScrollEdgeBlurView: React.ComponentType<InkadeScrollEdgeBlurViewProps> | null;
  readonly isAndroidNativeGlassAvailable: () => boolean;
  readonly isAndroidAgslRefractionAvailable: () => boolean;
}

const EMPTY_ADAPTER: NativeGlassAdapter = {
  GlassView: null,
  GlassContainer: null,
  isLiquidGlassAvailable: () => false,
  BlurView: null,
  BlurTargetView: null,
  AndroidGlassTargetView: null,
  AndroidGlassView: null,
  ScrollEdgeBlurView: null,
  isAndroidNativeGlassAvailable: () => false,
  isAndroidAgslRefractionAvailable: () => false,
};

let cachedAdapter: NativeGlassAdapter | undefined;

function isBunRuntime(): boolean {
  return typeof (globalThis as { readonly Bun?: unknown }).Bun !== "undefined";
}

/**
 * Pure platform/capability router for `<NativeGlassSurface>`.
 * - Reduce Transparency enabled -> crisp `translucent-fallback` everywhere.
 * - iOS 26+ with Liquid Glass -> official `expo-glass-effect` `GlassView` (`UIGlassEffect`)
 * - iOS < 26 -> official `expo-blur` `BlurView` (`systemThinMaterial*` full-intensity)
 * - Android 12+ (SDK 31+) with the local Expo `InkadeAndroidGlassView` -> GPU `RenderEffect`
 *   glass sampling a sibling `InkadeAndroidGlassTargetView` host node (single-draw replay via
 *   `blurTargetId` when available, auto backdrop capture otherwise)
 * - Android with a mounted sibling `BlurTargetView` ref -> official `expo-blur` `BlurView`
 *   (`dimezisBlurViewSdk31Plus`) fallback
 * - Modals, older OS versions, or Bun test runtime -> translucent specular-rimmed surface
 */
export function resolveNativeGlassBackend(input: {
  readonly platformOs: string;
  readonly liquidGlassAvailable: boolean;
  readonly hasBlurTarget: boolean;
  readonly hasGlassView?: boolean | undefined;
  readonly hasBlurView?: boolean | undefined;
  readonly hasAndroidNativeGlass?: boolean | undefined;
  readonly reduceTransparency?: boolean | undefined;
}): NativeGlassBackend {
  if (input.reduceTransparency === true) {
    return "translucent-fallback";
  }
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
    if (input.hasAndroidNativeGlass === true) {
      return "android-native-glass";
    }
    if (input.hasBlurTarget && blurViewReady) {
      return "android-blur";
    }
    return "translucent-fallback";
  }

  return "translucent-fallback";
}

/**
 * Lazily resolves `expo-glass-effect`, `expo-blur`, and the local `inkade-glass` native module
 * so iOS/Android use genuine native glass while Bun unit tests in Node stay 100% crash-free.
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

  const androidNativeGlassAvailable = checkAndroidNativeGlassAvailable();

  cachedAdapter = {
    GlassView,
    GlassContainer,
    isLiquidGlassAvailable,
    BlurView,
    BlurTargetView,
    AndroidGlassTargetView: androidNativeGlassAvailable ? InkadeAndroidGlassTargetView : null,
    AndroidGlassView: androidNativeGlassAvailable ? InkadeAndroidGlassView : null,
    ScrollEdgeBlurView: InkadeScrollEdgeBlurView,
    isAndroidNativeGlassAvailable: () => checkAndroidNativeGlassAvailable(),
    isAndroidAgslRefractionAvailable: () => checkAndroidAgslRefractionAvailable(),
  };
  return cachedAdapter;
}
