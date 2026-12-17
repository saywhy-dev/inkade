import React, { useId } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  resolveMobileScreenBackground,
  useMobileScreenSurface,
  type MobileScreenSurface,
} from "./MobileScreen.tsx";

export const SCROLL_EDGE_MASK_HEIGHT = 28;

export type ScrollEdgeMaskEdge = "top" | "bottom";

export interface ScrollEdgeMaskProps {
  readonly edge?: ScrollEdgeMaskEdge | undefined;
  readonly height?: number | undefined;
  readonly surface?: MobileScreenSurface | undefined;
  readonly color?: string | undefined;
  readonly maxOpacity?: number | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
}

/**
 * 28px scroll-edge dissolve mask. Renders a deterministic surface-aware linear gradient
 * that masks scrolling content at the top or bottom edge of a floating chrome bar.
 */
export function ScrollEdgeMask({
  edge = "bottom",
  height = SCROLL_EDGE_MASK_HEIGHT,
  surface,
  color,
  maxOpacity = 1,
  style,
  testID = "scroll-edge-mask",
}: ScrollEdgeMaskProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const contextSurface = useMobileScreenSurface();
  const rawId = useId();
  const gradientId = `inkade-scroll-edge-mask-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const resolvedColor = color ?? resolveMobileScreenBackground(theme, surface ?? contextSurface);
  const clampedOpacity = Math.max(0, Math.min(1, Number.isFinite(maxOpacity) ? maxOpacity : 1));
  const isBottom = edge === "bottom";

  const stops = isBottom
    ? [
        { offset: "0%", opacity: 0 },
        { offset: "55%", opacity: clampedOpacity * 0.3 },
        { offset: "100%", opacity: clampedOpacity },
      ]
    : [
        { offset: "0%", opacity: clampedOpacity },
        { offset: "45%", opacity: clampedOpacity * 0.3 },
        { offset: "100%", opacity: 0 },
      ];

  return (
    <View
      pointerEvents="none"
      testID={testID}
      style={[styles.mask, { height }, style]}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            {stops.map((stop) => (
              <Stop
                key={stop.offset}
                offset={stop.offset}
                stopColor={resolvedColor}
                stopOpacity={stop.opacity}
              />
            ))}
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  mask: { overflow: "hidden" },
});
