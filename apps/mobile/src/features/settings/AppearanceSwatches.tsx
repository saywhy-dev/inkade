import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { SurfacePreference } from "../../theme/tokens.ts";
import {
  resolveSurfaceLabelKey,
  resolveSurfaceSwatchDot,
  SURFACE_OPTIONS,
  type SkinSwatchPreview,
} from "./settings-helpers.ts";

export interface SurfacePillSelectorProps {
  readonly value: SurfacePreference;
  readonly onChange: (surface: SurfacePreference) => void;
}

/**
 * Horizontal scrollable surface theme selector with miniature color swatch dots
 * (split light/dark circle for System, bordered circles for Light/Dimmed/Dark variants)
 * and >= 48dp touch targets.
 */
export function SurfacePillSelector({
  value,
  onChange,
}: SurfacePillSelectorProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.surfaceRow}
    >
      {SURFACE_OPTIONS.map((surfaceOpt) => {
        const selected = value === surfaceOpt;
        const dot = resolveSurfaceSwatchDot(surfaceOpt);
        const label = t(resolveSurfaceLabelKey(surfaceOpt));
        return (
          <Pressable
            key={surfaceOpt}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected }}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onChange(surfaceOpt);
            }}
            style={({ pressed }) => [
              styles.surfacePill,
              {
                backgroundColor: selected ? theme.colors.subtle : theme.colors.background,
                borderColor: selected ? theme.colors.primary : theme.colors.border,
                borderWidth: selected ? Math.max(1.5, theme.borderWidth) : theme.borderWidth,
                borderRadius: theme.radii.pill,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.dotOuter,
                {
                  borderColor: dot.border,
                  backgroundColor: dot.primary,
                },
              ]}
            >
              {dot.isSplit && dot.secondary ? (
                <View style={[styles.dotSplitRight, { backgroundColor: dot.secondary }]} />
              ) : null}
            </View>
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.25}
              style={[
                styles.surfaceLabel,
                {
                  color: selected ? theme.colors.subtleText : theme.colors.foreground,
                  fontWeight: selected ? "700" : "500",
                },
              ]}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export interface SkinSwatchGraphicProps {
  readonly swatch: SkinSwatchPreview;
  readonly compact?: boolean | undefined;
}

/**
 * Multi-element visual miniature reflecting a Control UI skin's signature border radius,
 * border weight, chrome titlebar, accent bar, and surface palette.
 */
export function SkinSwatchGraphic({
  swatch,
  compact = false,
}: SkinSwatchGraphicProps): React.ReactElement {
  const scale = Math.max(0, swatch.radiusScale);
  const outerRadius = Math.round(7 * scale);
  const innerRadius = Math.round(4 * scale);
  const strokeWidth = Math.max(1, swatch.borderWidth);

  return (
    <View
      style={[
        compact ? styles.swatchOuterCompact : styles.swatchOuterWide,
        {
          backgroundColor: swatch.ground,
          borderColor: swatch.border,
          borderWidth: strokeWidth,
          borderRadius: outerRadius,
        },
      ]}
    >
      <View
        style={[
          styles.swatchCard,
          {
            backgroundColor: swatch.card,
            borderColor: swatch.border,
            borderWidth: strokeWidth,
            borderRadius: innerRadius,
          },
        ]}
      >
        {swatch.chromeHeaderBg ? (
          <View
            style={[
              styles.chromeBar,
              {
                backgroundColor: swatch.chromeHeaderBg,
                borderTopLeftRadius: Math.max(0, innerRadius - 1),
                borderTopRightRadius: Math.max(0, innerRadius - 1),
              },
            ]}
          >
            <View style={[styles.chromeDot, { backgroundColor: swatch.accentDot }]} />
            <View style={[styles.chromeTitleLine, { backgroundColor: swatch.card }]} />
          </View>
        ) : null}

        <View style={styles.cardBody}>
          <View style={styles.accentRow}>
            <View
              style={[
                styles.accentPill,
                {
                  backgroundColor: swatch.accentBar,
                  borderRadius: scale === 0 ? 0 : 999,
                },
              ]}
            />
            <View
              style={[
                styles.accentMiniDot,
                {
                  backgroundColor: swatch.accentDot,
                  borderRadius: scale === 0 ? 0 : 999,
                },
              ]}
            />
          </View>
          <View
            style={[
              styles.inkLinePrimary,
              {
                backgroundColor: swatch.foreground,
                borderRadius: scale === 0 ? 0 : 2,
              },
            ]}
          />
          {!compact ? (
            <View
              style={[
                styles.inkLineSecondary,
                {
                  backgroundColor: swatch.foreground,
                  borderRadius: scale === 0 ? 0 : 2,
                },
              ]}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  surfaceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 2,
  },
  surfacePill: {
    minHeight: 48,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  dotOuter: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1,
    overflow: "hidden",
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  dotSplitRight: {
    width: 7,
    height: 14,
  },
  surfaceLabel: {
    fontSize: 13.5,
    lineHeight: 18,
  },
  swatchOuterWide: {
    height: 44,
    padding: 4,
    justifyContent: "center",
  },
  swatchOuterCompact: {
    width: 52,
    height: 40,
    padding: 3,
    justifyContent: "center",
  },
  swatchCard: {
    flex: 1,
    overflow: "hidden",
  },
  chromeBar: {
    height: 9,
    paddingHorizontal: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  chromeDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },
  chromeTitleLine: {
    width: "42%",
    height: 2.5,
    borderRadius: 1,
    opacity: 0.72,
  },
  cardBody: {
    flex: 1,
    paddingHorizontal: 5,
    paddingVertical: 3,
    justifyContent: "center",
    gap: 3,
  },
  accentRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4,
  },
  accentPill: {
    height: 4,
    width: "48%",
  },
  accentMiniDot: {
    width: 5,
    height: 5,
  },
  inkLinePrimary: {
    height: 3,
    width: "78%",
    opacity: 0.78,
  },
  inkLineSecondary: {
    height: 2.5,
    width: "52%",
    opacity: 0.38,
  },
});
