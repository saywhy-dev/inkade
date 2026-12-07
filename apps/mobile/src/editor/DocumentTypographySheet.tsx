import type {
  MobileCanvasThemePayload,
  MobilePaperMode,
  MobileReaderFontSize,
  UserPreferencesPatch,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import React, { useCallback, useMemo } from "react";
import { Pressable, StyleSheet, Text, View, useColorScheme } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileBottomSheet,
  MobileChip,
  MobileSegmentedControl,
} from "../components/native/index.ts";
import {
  buildFontSizePreferencesPatch,
  buildPaperPreferencesPatch,
  buildSkinSwatchPreviews,
  buildSurfacePreferencesPatch,
  buildUiSkinPreferencesPatch,
  FONT_SIZE_OPTIONS,
  PAPER_OPTIONS,
  resolveFontSizeLabelKey,
  resolvePaperLabelKey,
  resolveSkinNameKey,
  resolveSkinTagKey,
  resolveSurfaceLabelKey,
  SURFACE_OPTIONS,
} from "../features/settings/settings-helpers.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import {
  resolveEffectiveSurface,
  type SurfacePreference,
  type UiSkinId,
} from "../theme/tokens.ts";
import { buildThemePayloadFromMobileTheme } from "./editor-canvas-protocol.ts";

export interface DocumentTypographySheetProps {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onThemeChange?: ((theme: MobileCanvasThemePayload) => void) | undefined;
}

export function DocumentTypographySheet({
  visible,
  onClose,
  onThemeChange,
}: DocumentTypographySheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    theme,
    prefs,
    setFontSize,
    setPaperMode,
    setSurfacePreference,
    setUiSkinId,
  } = useMobileTheme();
  const systemScheme = useColorScheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const connectionStatus = useAppStore((s) => s.connection.status);
  const isOnline = useAppStore((s) => s.isOnline);
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  const persistRemotePatch = useCallback(
    (patch: UserPreferencesPatch): void => {
      if (connectionStatus !== "connected" || !isOnline || !sdkCtx?.client) {
        return;
      }
      void sdkCtx.client.preferences
        .update(patch)
        .then((record) => {
          queryClient.setQueryData(inkadeQueryKeys.preferences(), record);
        })
        .catch(() => {
          /* Local KV already saved; server preferences will reconcile on next online session. */
        });
    },
    [connectionStatus, isOnline, queryClient, sdkCtx],
  );

  const currentCanvasPayload = useMemo(() => buildThemePayloadFromMobileTheme(theme), [theme]);
  const skinPreviews = useMemo(() => buildSkinSwatchPreviews(theme.isDark), [theme.isDark]);

  const fontSizeOptions = useMemo(
    () =>
      FONT_SIZE_OPTIONS.map((size) => ({
        value: size,
        label: t(resolveFontSizeLabelKey(size)),
      })),
    [t],
  );

  const paperOptions = useMemo(
    () =>
      PAPER_OPTIONS.map((paper) => ({
        value: paper,
        label: t(resolvePaperLabelKey(paper)),
      })),
    [t],
  );

  const handleFontSizeChange = (nextSize: MobileReaderFontSize): void => {
    setFontSize(nextSize);
    onThemeChange?.({ ...currentCanvasPayload, fontSize: nextSize });
    persistRemotePatch(buildFontSizePreferencesPatch(nextSize));
  };

  const handlePaperChange = (nextPaper: MobilePaperMode): void => {
    setPaperMode(nextPaper);
    onThemeChange?.({ ...currentCanvasPayload, paperMode: nextPaper });
    persistRemotePatch(buildPaperPreferencesPatch(nextPaper));
  };

  const handleSurfaceChange = (nextSurface: SurfacePreference): void => {
    setSurfacePreference(nextSurface);
    const resolvedSurface = resolveEffectiveSurface(nextSurface, systemScheme);
    onThemeChange?.({ ...currentCanvasPayload, surface: resolvedSurface });
    persistRemotePatch(buildSurfacePreferencesPatch(nextSurface));
  };

  const handleSkinChange = (nextSkin: UiSkinId): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    setUiSkinId(nextSkin);
    onThemeChange?.({ ...currentCanvasPayload, uiSkinId: nextSkin });
    persistRemotePatch(buildUiSkinPreferencesPatch(nextSkin));
  };

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      title={t(MOBILE_NATIVE_I18N_KEYS.doc.typographyTitle)}
      detent="tall"
      testID="doc-typography-sheet"
    >
      <View style={styles.sections}>
        <View style={styles.section}>
          <Text
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[styles.sectionLabel, { color: theme.colors.mutedForeground }]}
          >
            {t(MOBILE_NATIVE_I18N_KEYS.settings.fontSize)}
          </Text>
          <MobileSegmentedControl
            options={fontSizeOptions}
            value={prefs.fontSize}
            onChange={handleFontSizeChange}
            accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.settings.fontSize)}
          />
        </View>

        <View style={styles.section}>
          <Text
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[styles.sectionLabel, { color: theme.colors.mutedForeground }]}
          >
            {t(MOBILE_NATIVE_I18N_KEYS.settings.paper)}
          </Text>
          <MobileSegmentedControl
            options={paperOptions}
            value={prefs.paper}
            onChange={handlePaperChange}
            accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.settings.paper)}
          />
        </View>

        <View style={styles.section}>
          <Text
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[styles.sectionLabel, { color: theme.colors.mutedForeground }]}
          >
            {t(MOBILE_NATIVE_I18N_KEYS.settings.surface)}
          </Text>
          <View style={styles.chipsWrap}>
            {SURFACE_OPTIONS.map((surfaceOpt) => (
              <MobileChip
                key={surfaceOpt}
                label={t(resolveSurfaceLabelKey(surfaceOpt))}
                selected={prefs.surface === surfaceOpt}
                onPress={() => handleSurfaceChange(surfaceOpt)}
              />
            ))}
          </View>
        </View>

        <View style={styles.section}>
          <Text
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[styles.sectionLabel, { color: theme.colors.mutedForeground }]}
          >
            {t(MOBILE_NATIVE_I18N_KEYS.settings.skin)}
          </Text>
          <View style={styles.skinGrid}>
            {skinPreviews.map((swatch) => {
              const selected = prefs.uiSkinId === swatch.id;
              return (
                <Pressable
                  key={swatch.id}
                  accessibilityRole="button"
                  accessibilityLabel={t(resolveSkinNameKey(swatch.id))}
                  accessibilityState={{ selected }}
                  onPress={() => handleSkinChange(swatch.id)}
                  style={({ pressed }) => [
                    styles.skinCard,
                    {
                      backgroundColor: selected ? theme.colors.subtle : theme.colors.card,
                      borderColor: selected ? theme.colors.primary : theme.colors.border,
                      borderWidth: selected ? Math.max(1.5, theme.borderWidth) : theme.borderWidth,
                      borderRadius: theme.radii.card,
                      opacity: pressed ? 0.84 : 1,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.swatchPreview,
                      {
                        backgroundColor: swatch.ground,
                        borderColor: swatch.border,
                        borderRadius: Math.round(6 * swatch.radiusScale),
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.swatchCardBar,
                        {
                          backgroundColor: swatch.card,
                          borderColor: swatch.border,
                          borderRadius: Math.round(4 * swatch.radiusScale),
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.swatchInkLine,
                          { backgroundColor: swatch.foreground },
                        ]}
                      />
                    </View>
                  </View>

                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={1.2}
                    style={[
                      styles.skinName,
                      {
                        color: selected ? theme.colors.subtleText : theme.colors.foreground,
                        fontWeight: selected ? "700" : "600",
                      },
                    ]}
                  >
                    {t(resolveSkinNameKey(swatch.id))}
                  </Text>
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={1.2}
                    style={[styles.skinTag, { color: theme.colors.mutedForeground }]}
                  >
                    {t(resolveSkinTagKey(swatch.id))}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  sections: {
    gap: 18,
    paddingBottom: 12,
  },
  section: {
    gap: 8,
  },
  sectionLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    letterSpacing: 0.2,
  },
  chipsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  skinGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  skinCard: {
    width: "48%",
    padding: 10,
    gap: 6,
    minHeight: 84,
  },
  swatchPreview: {
    height: 30,
    padding: 5,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: "center",
  },
  swatchCardBar: {
    height: 18,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 6,
    justifyContent: "center",
  },
  swatchInkLine: {
    height: 4,
    width: "58%",
    borderRadius: 2,
    opacity: 0.72,
  },
  skinName: {
    fontSize: 14,
    lineHeight: 18,
  },
  skinTag: {
    fontSize: 12,
    lineHeight: 16,
  },
});
