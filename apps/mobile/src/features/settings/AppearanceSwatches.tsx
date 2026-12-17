import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { SurfacePreference } from "../../theme/tokens.ts";
import {
  resolveSurfaceLabelKey,
  resolveSurfaceSwatchDot,
  SURFACE_OPTIONS,
} from "./settings-helpers.ts";

export interface SurfacePillSelectorProps {
  readonly value: SurfacePreference;
  readonly onChange: (surface: SurfacePreference) => void;
}

/**
 * Multi-row wrapping surface theme selector with miniature color swatch dots
 * (split light/dark circle for System, bordered circles for Light/Dimmed/Dark variants)
 * so all 5 surfaces remain simultaneously visible without horizontal clipping.
 */
export function SurfacePillSelector({
  value,
  onChange,
}: SurfacePillSelectorProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <View style={styles.surfaceRow}>
      {SURFACE_OPTIONS.map((surfaceOpt) => {
        const selected = value === surfaceOpt;
        const dot = resolveSurfaceSwatchDot(surfaceOpt);
        const label = t(resolveSurfaceLabelKey(surfaceOpt));
        return (
          <Pressable
            key={surfaceOpt}
            testID={`settings-surface-${surfaceOpt}`}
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
                backgroundColor: selected
                  ? theme.colors.actionTintSubtle
                  : theme.colors.subtleSurface,
                borderRadius: theme.radii.pill,
                transform: [{ scale: pressed ? pressScale : 1 }],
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
                  color: selected ? theme.colors.actionTint : theme.colors.mutedForeground,
                  fontWeight: selected ? "600" : "500",
                },
              ]}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  surfaceRow: {
    flexDirection: "row",
    flexWrap: "wrap",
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
});
