import type { ComponentRef, ComponentType, ReactNode, Ref } from "react";
import type { View, ViewProps } from "react-native";

export interface InkadeAndroidGlassTargetViewProps extends ViewProps {
  readonly ref?: Ref<ComponentRef<typeof View>> | undefined;
  readonly children?: ReactNode | undefined;
}

export interface InkadeAndroidGlassViewProps extends ViewProps {
  readonly blurTargetId?: number | null | undefined;
  readonly blurRadius?: number | undefined;
  readonly saturation?: number | undefined;
  readonly tintColor?: number | null | undefined;
  readonly isDark?: boolean | undefined;
  readonly cornerRadius?: number | undefined;
  readonly refractionEnabled?: boolean | undefined;
  readonly interactive?: boolean | undefined;
  readonly children?: ReactNode | undefined;
}

export interface InkadeScrollEdgeBlurViewProps extends ViewProps {
  readonly edge?: "top" | "bottom" | undefined;
  readonly isDark?: boolean | undefined;
  readonly falloff?: number | undefined;
  readonly enabled?: boolean | undefined;
}

interface InkadeGlassNativeModule {
  readonly isNativeGlassSupported?: boolean | undefined;
  readonly isAgslRefractionSupported?: boolean | undefined;
}

interface ExpoGlassRuntime {
  readonly Platform?: { readonly OS?: string | undefined } | undefined;
  readonly requireOptionalNativeModule?: <T>(name: string) => T | null;
  readonly requireNativeView?: <P extends object>(
    moduleName: string,
    viewName?: string,
  ) => ComponentType<P>;
  readonly requireNativeViewManager?: <P extends object>(
    moduleName: string,
    viewName?: string,
  ) => ComponentType<P>;
}

export interface GlassOpticalParamsInput {
  readonly isDark: boolean;
  readonly strong: boolean;
}

export interface GlassOpticalParams {
  readonly blurRadius: number;
  readonly saturation: number;
  readonly tintColor: string;
  readonly tintArgb: number;
}

interface RgbaTint {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

const GLASS_TINT_PALETTE = {
  light: {
    regular: { r: 255, g: 255, b: 255, a: 0.24 },
    strong: { r: 255, g: 255, b: 255, a: 0.32 },
  },
  dark: {
    regular: { r: 26, g: 28, b: 36, a: 0.30 },
    strong: { r: 26, g: 28, b: 36, a: 0.40 },
  },
} as const;

let cachedNativeModule: InkadeGlassNativeModule | null | undefined;

function isBunRuntime(): boolean {
  return typeof (globalThis as { readonly Bun?: unknown }).Bun !== "undefined";
}

function resolveExpoRuntimeSync(): ExpoGlassRuntime | null {
  if (isBunRuntime()) {
    return null;
  }
  try {
    // Metro requires a literal synchronous require() so Bun/Node tests stay free of RN Flow syntax.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const expo = require("expo") as ExpoGlassRuntime;
    return expo ?? null;
  } catch {
    // intentional-fallback: non-native runtime lacks Expo modules; glass availability reports false.
    return null;
  }
}

function resolvePlatformOs(platformOsOverride?: string): string | null {
  if (platformOsOverride !== undefined) {
    return platformOsOverride;
  }
  return resolveExpoRuntimeSync()?.Platform?.OS ?? null;
}

function resolveNativeModuleSync(
  nativeModuleOverride?: InkadeGlassNativeModule | null,
): InkadeGlassNativeModule | null {
  if (nativeModuleOverride !== undefined) {
    return nativeModuleOverride;
  }
  if (cachedNativeModule !== undefined) {
    return cachedNativeModule;
  }
  const expo = resolveExpoRuntimeSync();
  if (!expo || typeof expo.requireOptionalNativeModule !== "function") {
    cachedNativeModule = null;
    return null;
  }
  try {
    cachedNativeModule =
      expo.requireOptionalNativeModule<InkadeGlassNativeModule>("InkadeGlassModule") ?? null;
    return cachedNativeModule;
  } catch {
    // intentional-fallback: Expo glass module missing from an older native build.
    cachedNativeModule = null;
    return null;
  }
}

export function isAndroidNativeGlassAvailable(
  nativeModuleOverride?: InkadeGlassNativeModule | null,
  platformOsOverride?: string,
): boolean {
  if (resolvePlatformOs(platformOsOverride) !== "android") {
    return false;
  }
  return resolveNativeModuleSync(nativeModuleOverride)?.isNativeGlassSupported === true;
}

export function isAndroidAgslRefractionAvailable(
  nativeModuleOverride?: InkadeGlassNativeModule | null,
  platformOsOverride?: string,
): boolean {
  if (resolvePlatformOs(platformOsOverride) !== "android") {
    return false;
  }
  return resolveNativeModuleSync(nativeModuleOverride)?.isAgslRefractionSupported === true;
}

function resolveNativeViewSync<P extends object>(viewName: string): ComponentType<P> | null {
  const expo = resolveExpoRuntimeSync();
  if (!expo) return null;
  const requireNativeView = expo.requireNativeView ?? expo.requireNativeViewManager;
  if (typeof requireNativeView !== "function") return null;
  try {
    return requireNativeView<P>("InkadeGlassModule", viewName);
  } catch {
    // intentional-fallback: native view manager unavailable during JS-only tooling.
    return null;
  }
}

const currentPlatformOs = resolvePlatformOs();

export const InkadeAndroidGlassTargetView: ComponentType<InkadeAndroidGlassTargetViewProps> | null =
  currentPlatformOs === "android"
    ? resolveNativeViewSync<InkadeAndroidGlassTargetViewProps>("InkadeAndroidGlassTargetView")
    : null;

export const InkadeAndroidGlassView: ComponentType<InkadeAndroidGlassViewProps> | null =
  currentPlatformOs === "android"
    ? resolveNativeViewSync<InkadeAndroidGlassViewProps>("InkadeAndroidGlassView")
    : null;

export const InkadeScrollEdgeBlurView: ComponentType<InkadeScrollEdgeBlurViewProps> | null =
  currentPlatformOs === "ios"
    ? resolveNativeViewSync<InkadeScrollEdgeBlurViewProps>("InkadeScrollEdgeBlurView")
    : null;

function formatRgbaTint(tint: RgbaTint): string {
  return `rgba(${tint.r}, ${tint.g}, ${tint.b}, ${tint.a})`;
}

function toSignedArgb(tint: RgbaTint): number {
  const alpha = Math.round(tint.a * 255) & 0xff;
  return ((alpha << 24) | (tint.r << 16) | (tint.g << 8) | tint.b) | 0;
}

/**
 * Calibrated Android 12+ native glass optics: thin luminous tint, iOS-like saturation lift,
 * and restrained blur radii shared by `<NativeGlassSurface>` and the native view defaults.
 */
export function resolveGlassOpticalParams(input: GlassOpticalParamsInput): GlassOpticalParams {
  const palette = input.isDark ? GLASS_TINT_PALETTE.dark : GLASS_TINT_PALETTE.light;
  const tint = input.strong ? palette.strong : palette.regular;
  return {
    blurRadius: input.strong ? 15 : 12,
    saturation: input.isDark ? 1.55 : 1.65,
    tintColor: formatRgbaTint(tint),
    tintArgb: toSignedArgb(tint),
  };
}
