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

function resolveAndroidBlurScrim(isDark: boolean, strong: boolean): string {
  if (isDark) {
    return strong ? "rgba(20, 22, 27, 0.64)" : "rgba(20, 22, 27, 0.48)";
  }
  return strong ? "rgba(255, 255, 255, 0.72)" : "rgba(255, 255, 255, 0.58)";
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
  const hasLiveBlurTarget = Boolean(effectiveBlurTarget?.current);

  const backend = resolveNativeGlassBackend({
    platformOs: Platform.OS,
    liquidGlassAvailable: adapter.isLiquidGlassAvailable(),
    hasBlurTarget: hasLiveBlurTarget,
    hasGlassView: Boolean(adapter.GlassView),
    hasBlurView: Boolean(adapter.BlurView),
  });

  if (backend === "ios-liquid-glass" && adapter.GlassView) {
    const GlassView = adapter.GlassView;
    return (
      <GlassView
        testID={testID}
        glassEffectStyle="regular"
        isInteractive={interactive}
        colorScheme={theme.isDark ? "dark" : "light"}
        style={[
          {
            borderRadius: resolvedRadius,
            overflow: "hidden",
          },
          style,
          contentStyle,
        ]}
      >
        {children}
      </GlassView>
    );
  }

  if (backend === "ios-blur" && adapter.BlurView) {
    const BlurView = adapter.BlurView;
    const iosTint = theme.isDark ? "systemChromeMaterialDark" : "systemChromeMaterialLight";
    return (
      <View
        testID={testID}
        style={[
          styles.iosShadow,
          {
            shadowOpacity: theme.isDark ? 0.34 : 0.12,
            borderRadius: resolvedRadius,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: theme.colors.surfaceRim,
          },
          style,
          contentStyle,
        ]}
      >
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              borderRadius: resolvedRadius,
              overflow: "hidden",
            },
          ]}
        >
          <BlurView
            tint={iosTint}
            intensity={strong ? 80 : 68}
            style={StyleSheet.absoluteFill}
          />
        </View>
        {children}
      </View>
    );
  }

  if (backend === "android-blur" && adapter.BlurView && effectiveBlurTarget) {
    const BlurView = adapter.BlurView;
    const androidScrim = resolveAndroidBlurScrim(theme.isDark, strong);
    return (
      <View
        testID={testID}
        style={[
          {
            borderRadius: resolvedRadius,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: theme.colors.surfaceRim,
            overflow: "hidden",
          },
          style,
          contentStyle,
        ]}
      >
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              borderRadius: resolvedRadius,
              overflow: "hidden",
            },
          ]}
        >
          <BlurView
            blurTarget={effectiveBlurTarget}
            blurMethod="dimezisBlurViewSdk31Plus"
            tint={theme.isDark ? "dark" : "light"}
            intensity={intensity}
            blurReductionFactor={3}
            style={[StyleSheet.absoluteFill, { borderRadius: resolvedRadius }]}
          />
          <View style={[StyleSheet.absoluteFill, { backgroundColor: androidScrim }]} />
        </View>
        {children}
      </View>
    );
  }

  const fallbackBg = strong ? theme.colors.glassTintStrong : theme.colors.glassTint;
  const fallbackShadow =
    Platform.OS === "android"
      ? {
          elevation: theme.isDark ? 4 : 3,
          overflow: "hidden" as const,
        }
      : {
          shadowColor: "#000000",
          shadowOpacity: theme.isDark ? 0.32 : 0.1,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 4 },
        };

  return (
    <View
      testID={testID}
      style={[
        fallbackShadow,
        {
          backgroundColor: fallbackBg,
          borderRadius: resolvedRadius,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.surfaceRim,
        },
        style,
        contentStyle,
      ]}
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
