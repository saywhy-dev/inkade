import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ComponentRef,
} from "react";
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  resolveNativeGlassAdapter,
  resolveNativeGlassBackend,
  type NativeBlurTargetRef,
} from "./glass-surface-adapter.ts";

/**
 * Provides the mounted Android `<BlurTargetView>` ref to sibling floating overlays rendered via
 * `<NativeGlassCanvasHost overlay={...}>`. Always `null` inside the target subtree itself so
 * Dimezis BlurView v3 never enters self-containment recursion.
 */
export const BlurTargetContext = createContext<NativeBlurTargetRef | null>(null);

export function useNativeBlurTarget(): NativeBlurTargetRef | null {
  return useContext(BlurTargetContext);
}

export interface NativeGlassCanvasHostProps {
  readonly style?: StyleProp<ViewStyle> | undefined;
  /**
   * Floating glass overlays (capsule dock, reader chrome, bottom find bar, accessory toolbars)
   * rendered as a sibling above Android's `<BlurTargetView>` so every descendant
   * `<NativeGlassSurface>` samples live GPU `RenderEffect` blur cleanly.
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
  const BlurTargetView = Platform.OS === "android" ? adapter.BlurTargetView : null;
  const [targetNode, setTargetNode] = useState<ComponentRef<typeof View> | null>(null);

  const handleTargetRef = useCallback((node: ComponentRef<typeof View> | null) => {
    setTargetNode((prev) => (prev === node ? prev : node));
  }, []);

  const targetRef = useMemo<NativeBlurTargetRef | null>(
    () => (targetNode ? { current: targetNode } : null),
    [targetNode],
  );

  if (!BlurTargetView) {
    return (
      <View style={[styles.hostContainer, style]}>
        <View style={styles.targetFill}>{children}</View>
        {overlay ?? null}
      </View>
    );
  }

  return (
    <View style={[styles.hostContainer, style]}>
      <BlurTargetView ref={handleTargetRef} style={styles.targetFill}>
        <BlurTargetContext.Provider value={null}>{children}</BlurTargetContext.Provider>
      </BlurTargetView>
      <BlurTargetContext.Provider value={targetRef}>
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
  if (isDark) {
    return strong ? "rgba(18, 20, 26, 0.48)" : "rgba(18, 20, 26, 0.36)";
  }
  return strong ? "rgba(244, 246, 250, 0.56)" : "rgba(244, 246, 250, 0.44)";
}

export function resolveAndroidBlurSurfaceMetrics(
  isDark: boolean,
  strong: boolean,
): AndroidBlurSurfaceMetrics {
  return {
    scrimColor: resolveAndroidBlurScrim(isDark, strong),
    borderWidth: 1,
    borderColor: isDark ? "rgba(255, 255, 255, 0.12)" : "rgba(15, 23, 42, 0.11)",
    elevation: 0,
  };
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
  if (input.platformOs === "android") {
    return {
      backgroundColor: input.isDark ? "#181A20" : "#F6F7FA",
      borderWidth: 1,
      borderColor: input.isDark ? "rgba(255, 255, 255, 0.12)" : "rgba(15, 23, 42, 0.10)",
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
      shadowColor: "#000000",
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
  const iosTint = common.isDark ? "systemChromeMaterialDark" : "systemChromeMaterialLight";
  return (
    <View
      testID={common.testID}
      style={[
        styles.iosShadow,
        {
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
        <BlurView
          tint={iosTint}
          intensity={common.strong ? 80 : 68}
          style={StyleSheet.absoluteFill}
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
          tint={common.isDark ? "dark" : "light"}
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
  const contextBlurTarget = useContext(BlurTargetContext);
  const adapter = resolveNativeGlassAdapter();

  const resolvedRadius = theme.radii.pill === 0 ? 0 : (borderRadius ?? theme.radii.control);
  const effectiveBlurTarget = blurTarget !== undefined ? blurTarget : contextBlurTarget;
  const backend = resolveNativeGlassBackend({
    platformOs: Platform.OS,
    liquidGlassAvailable: adapter.isLiquidGlassAvailable(),
    hasBlurTarget: Boolean(effectiveBlurTarget?.current),
    hasGlassView: Boolean(adapter.GlassView),
    hasBlurView: Boolean(adapter.BlurView),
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

  if (backend === "ios-liquid-glass" && adapter.GlassView) {
    const GlassView = adapter.GlassView;
    return (
      <GlassView
        testID={testID}
        glassEffectStyle="regular"
        isInteractive={interactive}
        colorScheme={theme.isDark ? "dark" : "light"}
        style={[{ borderRadius: resolvedRadius, overflow: "hidden" }, style, contentStyle]}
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
    shadowColor: "#000000",
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
  },
});
