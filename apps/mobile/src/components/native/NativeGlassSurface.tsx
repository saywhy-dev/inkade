import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ComponentRef,
} from "react";
import {
  Platform,
  StyleSheet,
  View,
  findNodeHandle,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { resolveGlassOpticalParams } from "../../../modules/inkade-glass/index.ts";
import { MOBILE_GLASS_SURFACE_TOKENS } from "../../theme/tokens.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { useSystemReduceTransparency } from "../../theme/theme-native-effects.ts";
import {
  resolveNativeGlassAdapter,
  resolveNativeGlassBackend,
  type NativeBlurTargetRef,
  type NativeBlurTint,
} from "./glass-surface-adapter.ts";

interface NativeBlurTargetContextValue {
  readonly ref: NativeBlurTargetRef;
  readonly nodeHandle: number | null;
}

/**
 * Provides the mounted Android target ref (preferring the single-draw local
 * `<InkadeAndroidGlassTargetView>`, falling back to expo-blur `<BlurTargetView>`) plus its
 * native node handle for the local `InkadeAndroidGlassView` sibling-capture channel to
 * floating overlays rendered via `<NativeGlassCanvasHost overlay={...}>`. Always `null` inside
 * the target subtree itself so capture never recurses into its own backdrop.
 */
const BlurTargetContext = createContext<NativeBlurTargetContextValue | null>(null);

function useNativeBlurTarget(): NativeBlurTargetContextValue | null {
  return useContext(BlurTargetContext);
}

function resolveNodeHandleFromRef(ref: NativeBlurTargetRef | null): number | null {
  const node = ref?.current;
  if (!node) return null;
  if (typeof findNodeHandle !== "function") return null;
  try {
    return findNodeHandle(node) ?? null;
  } catch {
    /* intentional-fallback: native node handle not ready during early mount. */
    return null;
  }
}

export interface NativeGlassCanvasHostProps {
  readonly style?: StyleProp<ViewStyle> | undefined;
  /**
   * Floating glass overlays (capsule dock, reader chrome, bottom find bar, accessory toolbars)
   * rendered as a sibling above Android's host target (`InkadeAndroidGlassTargetView` on local
   * native glass builds, `BlurTargetView` otherwise) so every descendant `<NativeGlassSurface>`
   * samples the host display list / live GPU `RenderEffect` blur cleanly.
   */
  readonly overlay?: React.ReactNode | undefined;
  readonly children: React.ReactNode;
}

export function NativeGlassCanvasHost({
  style,
  overlay,
  children,
}: NativeGlassCanvasHostProps): React.ReactElement {
  const adapter = resolveNativeGlassAdapter();
  const AndroidGlassTargetView =
    Platform.OS === "android" && adapter.isAndroidNativeGlassAvailable()
      ? adapter.AndroidGlassTargetView
      : null;
  const BlurTargetView = Platform.OS === "android" ? adapter.BlurTargetView : null;
  const TargetView = AndroidGlassTargetView ?? BlurTargetView;
  const [targetNode, setTargetNode] = useState<ComponentRef<typeof View> | null>(null);

  const handleTargetRef = useCallback((node: ComponentRef<typeof View> | null) => {
    setTargetNode((prev) => (prev === node ? prev : node));
  }, []);

  const targetRef = useMemo<NativeBlurTargetRef | null>(
    () => (targetNode ? { current: targetNode } : null),
    [targetNode],
  );
  const targetNodeHandle = useMemo(
    () => resolveNodeHandleFromRef(targetRef),
    [targetRef],
  );
  const targetContextValue = useMemo<NativeBlurTargetContextValue | null>(
    () =>
      targetRef
        ? { ref: targetRef, nodeHandle: targetNodeHandle }
        : null,
    [targetNodeHandle, targetRef],
  );

  if (!TargetView) {
    return (
      <View style={[styles.hostContainer, style]}>
        <View style={styles.targetFill}>{children}</View>
        {overlay ?? null}
      </View>
    );
  }

  return (
    <View style={[styles.hostContainer, style]}>
      <TargetView ref={handleTargetRef} style={styles.targetFill}>
        <BlurTargetContext.Provider value={null}>{children}</BlurTargetContext.Provider>
      </TargetView>
      <BlurTargetContext.Provider value={targetContextValue}>
        {overlay ?? null}
      </BlurTargetContext.Provider>
    </View>
  );
}

export interface NativeGlassGroupProps {
  readonly spacing?: number | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly children: React.ReactNode;
}

export function NativeGlassGroup({
  spacing = 8,
  style,
  children,
}: NativeGlassGroupProps): React.ReactElement {
  const adapter = resolveNativeGlassAdapter();
  const GlassContainer =
    Platform.OS === "ios" && adapter.isLiquidGlassAvailable() ? adapter.GlassContainer : null;

  if (GlassContainer) {
    return (
      <GlassContainer spacing={spacing} style={style}>
        {children}
      </GlassContainer>
    );
  }

  return <View style={style}>{children}</View>;
}

export interface NativeGlassSurfaceProps {
  readonly borderRadius?: number | undefined;
  readonly interactive?: boolean | undefined;
  readonly intensity?: number | undefined;
  readonly strong?: boolean | undefined;
  readonly blurTarget?: NativeBlurTargetRef | null | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly contentStyle?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
  readonly children?: React.ReactNode | undefined;
}

export interface AndroidBlurSurfaceMetrics {
  readonly scrimColor: string;
  readonly borderWidth: number;
  readonly borderColor: string;
  readonly elevation: 0;
}

export function resolveAndroidBlurScrim(isDark: boolean, strong: boolean): string {
  const tokens = isDark ? MOBILE_GLASS_SURFACE_TOKENS.dark : MOBILE_GLASS_SURFACE_TOKENS.light;
  return strong ? tokens.scrimStrong : tokens.scrimRegular;
}

export function resolveAndroidBlurSurfaceMetrics(
  isDark: boolean,
  strong: boolean,
): AndroidBlurSurfaceMetrics {
  const tokens = isDark ? MOBILE_GLASS_SURFACE_TOKENS.dark : MOBILE_GLASS_SURFACE_TOKENS.light;
  return {
    scrimColor: resolveAndroidBlurScrim(isDark, strong),
    borderWidth: 1,
    borderColor: tokens.blurBorder,
    elevation: 0,
  };
}

export function resolveIosGlassBlurTint(isDark: boolean, strong: boolean): NativeBlurTint {
  if (strong) {
    return isDark ? "systemMaterialDark" : "systemMaterialLight";
  }
  return isDark ? "systemThinMaterialDark" : "systemThinMaterialLight";
}

export interface NativeGlassFallbackSurfaceStyle {
  readonly backgroundColor: string;
  readonly borderWidth: number;
  readonly borderColor: string;
  readonly elevation?: number;
  readonly overflow?: "hidden";
  readonly shadowColor?: string;
  readonly shadowOpacity?: number;
  readonly shadowRadius?: number;
  readonly shadowOffset?: { readonly width: number; readonly height: number };
}

export function resolveNativeGlassFallbackStyle(input: {
  readonly platformOs: string;
  readonly isDark: boolean;
  readonly strong: boolean;
  readonly glassTint: string;
  readonly glassTintStrong: string;
  readonly surfaceRim: string;
  readonly hairlineWidth: number;
}): NativeGlassFallbackSurfaceStyle {
  const tokens = input.isDark
    ? MOBILE_GLASS_SURFACE_TOKENS.dark
    : MOBILE_GLASS_SURFACE_TOKENS.light;
  if (input.platformOs === "android") {
    return {
      backgroundColor: tokens.androidFallbackBg,
      borderWidth: 1,
      borderColor: tokens.androidFallbackBorder,
      elevation: 0,
      overflow: "hidden",
    };
  }

  const fallbackBg = input.strong ? input.glassTintStrong : input.glassTint;
  if (input.platformOs === "ios") {
    return {
      backgroundColor: fallbackBg,
      borderWidth: input.hairlineWidth,
      borderColor: input.surfaceRim,
      shadowColor: MOBILE_GLASS_SURFACE_TOKENS.shadowColor,
      shadowOpacity: input.isDark ? 0.32 : 0.1,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
    };
  }

  return {
    backgroundColor: fallbackBg,
    borderWidth: input.hairlineWidth,
    borderColor: input.surfaceRim,
  };
}

interface GlassRenderCommon {
  readonly resolvedRadius: number;
  readonly isDark: boolean;
  readonly surfaceRim: string;
  readonly strong: boolean;
  readonly intensity: number;
  readonly interactive: boolean;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly contentStyle?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
  readonly children?: React.ReactNode | undefined;
}

function renderIosBlurSurface(
  BlurView: NonNullable<ReturnType<typeof resolveNativeGlassAdapter>["BlurView"]>,
  common: GlassRenderCommon,
): React.ReactElement {
  const iosTint = resolveIosGlassBlurTint(common.isDark, common.strong);
  return (
    <View
      testID={common.testID}
      style={[
        styles.iosShadow,
        {
          shadowColor: MOBILE_GLASS_SURFACE_TOKENS.shadowColor,
          shadowOpacity: common.isDark ? 0.34 : 0.12,
          borderRadius: common.resolvedRadius,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: common.surfaceRim,
        },
        common.style,
        common.contentStyle,
      ]}
    >
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { borderRadius: common.resolvedRadius, overflow: "hidden" },
        ]}
      >
        <BlurView tint={iosTint} intensity={100} style={StyleSheet.absoluteFill} />
        <View
          style={[
            StyleSheet.absoluteFill,
            {
              borderRadius: common.resolvedRadius,
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: common.isDark
                ? MOBILE_GLASS_SURFACE_TOKENS.dark.iosSpecularTopBorder
                : MOBILE_GLASS_SURFACE_TOKENS.light.iosSpecularTopBorder,
            },
          ]}
        />
      </View>
      {common.children}
    </View>
  );
}

function renderAndroidBlurSurface(
  BlurView: NonNullable<ReturnType<typeof resolveNativeGlassAdapter>["BlurView"]>,
  effectiveBlurTarget: NativeBlurTargetRef,
  common: GlassRenderCommon,
): React.ReactElement {
  const androidBlur = resolveAndroidBlurSurfaceMetrics(common.isDark, common.strong);
  return (
    <View
      testID={common.testID}
      style={[
        {
          borderRadius: common.resolvedRadius,
          borderWidth: androidBlur.borderWidth,
          borderColor: androidBlur.borderColor,
          elevation: androidBlur.elevation,
          overflow: "hidden",
        },
        common.style,
        common.contentStyle,
      ]}
    >
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { borderRadius: common.resolvedRadius, overflow: "hidden" },
        ]}
      >
        <BlurView
          blurTarget={effectiveBlurTarget}
          blurMethod="dimezisBlurViewSdk31Plus"
          tint="default"
          intensity={common.intensity}
          blurReductionFactor={3}
          style={[StyleSheet.absoluteFill, { borderRadius: common.resolvedRadius }]}
        />
        <View style={[StyleSheet.absoluteFill, { backgroundColor: androidBlur.scrimColor }]} />
      </View>
      {common.children}
    </View>
  );
}

function renderAndroidNativeGlassSurface(
  AndroidGlassView: NonNullable<ReturnType<typeof resolveNativeGlassAdapter>["AndroidGlassView"]>,
  common: GlassRenderCommon,
  blurTargetNodeHandle: number | null,
  refractionEnabled: boolean,
): React.ReactElement {
  const optical = resolveGlassOpticalParams({ isDark: common.isDark, strong: common.strong });
  const shadowColor = common.isDark
    ? MOBILE_GLASS_SURFACE_TOKENS.dark.androidShadow
    : MOBILE_GLASS_SURFACE_TOKENS.light.androidShadow;
  return (
    <AndroidGlassView
      testID={common.testID}
      blurTargetId={blurTargetNodeHandle}
      blurRadius={optical.blurRadius}
      saturation={optical.saturation}
      tintColor={optical.tintArgb}
      isDark={common.isDark}
      cornerRadius={common.resolvedRadius}
      refractionEnabled={refractionEnabled}
      interactive={common.interactive}
      style={[
        {
          borderRadius: common.resolvedRadius,
          elevation: 0,
          boxShadow: [
            {
              offsetX: 0,
              offsetY: 4,
              blurRadius: 14,
              spreadDistance: 0,
              color: shadowColor,
            },
          ],
        },
        common.style,
        common.contentStyle,
      ]}
    >
      {common.children}
    </AndroidGlassView>
  );
}

export function NativeGlassSurface({
  borderRadius,
  interactive = false,
  intensity = 52,
  strong = false,
  blurTarget,
  style,
  contentStyle,
  testID,
  children,
}: NativeGlassSurfaceProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const contextBlurTarget = useNativeBlurTarget();
  const reduceTransparency = useSystemReduceTransparency();
  const adapter = resolveNativeGlassAdapter();

  const resolvedRadius = borderRadius ?? theme.radii.control;
  const effectiveBlurTarget =
    blurTarget !== undefined ? blurTarget : (contextBlurTarget?.ref ?? null);
  const effectiveBlurTargetNodeHandle =
    blurTarget !== undefined
      ? resolveNodeHandleFromRef(blurTarget)
      : (contextBlurTarget?.nodeHandle ?? null);
  const androidNativeGlassAvailable =
    Platform.OS === "android" &&
    Boolean(adapter.AndroidGlassView) &&
    adapter.isAndroidNativeGlassAvailable();
  const backend = resolveNativeGlassBackend({
    platformOs: Platform.OS,
    liquidGlassAvailable: adapter.isLiquidGlassAvailable(),
    hasBlurTarget: Boolean(effectiveBlurTarget?.current),
    hasGlassView: Boolean(adapter.GlassView),
    hasBlurView: Boolean(adapter.BlurView),
    hasAndroidNativeGlass: androidNativeGlassAvailable,
    reduceTransparency,
  });

  const common: GlassRenderCommon = {
    resolvedRadius,
    isDark: theme.isDark,
    surfaceRim: theme.colors.surfaceRim,
    strong,
    intensity,
    interactive,
    style,
    contentStyle,
    testID,
    children,
  };

  if (backend === "android-native-glass" && adapter.AndroidGlassView) {
    return renderAndroidNativeGlassSurface(
      adapter.AndroidGlassView,
      common,
      effectiveBlurTargetNodeHandle,
      adapter.isAndroidAgslRefractionAvailable(),
    );
  }

  if (backend === "ios-liquid-glass" && adapter.GlassView) {
    const GlassView = adapter.GlassView;
    return (
      <GlassView
        testID={testID}
        glassEffectStyle="regular"
        isInteractive={interactive}
        colorScheme={theme.isDark ? "dark" : "light"}
        style={[{ borderRadius: resolvedRadius }, style, contentStyle]}
      >
        {children}
      </GlassView>
    );
  }

  if (backend === "ios-blur" && adapter.BlurView) {
    return renderIosBlurSurface(adapter.BlurView, common);
  }

  if (backend === "android-blur" && adapter.BlurView && effectiveBlurTarget) {
    return renderAndroidBlurSurface(adapter.BlurView, effectiveBlurTarget, common);
  }

  const fallbackStyle = resolveNativeGlassFallbackStyle({
    platformOs: Platform.OS,
    isDark: theme.isDark,
    strong,
    glassTint: theme.colors.glassTint,
    glassTintStrong: theme.colors.glassTintStrong,
    surfaceRim: theme.colors.surfaceRim,
    hairlineWidth: StyleSheet.hairlineWidth,
  });

  return (
    <View
      testID={testID}
      style={[fallbackStyle, { borderRadius: resolvedRadius }, style, contentStyle]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  hostContainer: {
    flex: 1,
    position: "relative",
  },
  targetFill: {
    flex: 1,
  },
  iosShadow: {
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
  },
});
