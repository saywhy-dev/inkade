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
  MobileSegmentedControl,
  resolveReaderProseMetrics,
} from "../components/native/index.ts";
import {
  SkinSwatchGraphic,
  SurfacePillSelector,
} from "../features/settings/AppearanceSwatches.tsx";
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
  const proseMetrics = useMemo(() => resolveReaderProseMetrics(theme), [theme]);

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

  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const sampleBg =
    theme.paperMode === "sepia" ? theme.colors.paper.background : theme.colors.subtleSurface;

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      title={t(MOBILE_NATIVE_I18N_KEYS.doc.typographyTitle)}
      detent="tall"
      testID="doc-typography-sheet"
    >
      <View style={styles.sections}>
        <View
          style={[
            styles.sampleBanner,
            {
              backgroundColor: sampleBg,
              borderRadius: theme.radii.card,
            },
          ]}
        >
          <View
            style={[
              styles.glyphBadge,
              {
                backgroundColor: theme.colors.actionTintSubtle,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <Text
              maxFontSizeMultiplier={1.25}
              style={[
                styles.glyphSample,
                {
                  color: theme.colors.actionTint,
                  fontSize: Math.round(proseMetrics.fontSize * 1.15),
                },
              ]}
            >
              {t("mobile.doc.typographyGlyph")}
            </Text>
          </View>
          <Text
            numberOfLines={2}
            style={{
              flex: 1,
              fontSize: proseMetrics.fontSize,
              lineHeight: proseMetrics.lineHeight,
              color: theme.colors.paper.foreground,
              ...(proseMetrics.fontFamily ? { fontFamily: proseMetrics.fontFamily } : {}),
            }}
          >
            {t("settings.paperPreviewSample")}
          </Text>
        </View>

        <View style={styles.section}>
          <Text
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[styles.sectionLabel, { color: theme.colors.mutedForeground }]}
          >
            {t(MOBILE_NATIVE_I18N_KEYS.settings.fontSize)}
          </Text>
          <MobileSegmentedControl
            variant="pill"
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
            variant="pill"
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
          <SurfacePillSelector value={prefs.surface} onChange={handleSurfaceChange} />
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
                      backgroundColor: selected
                        ? theme.colors.actionTintSubtle
                        : theme.colors.subtleSurface,
                      borderColor: selected ? theme.colors.actionTint : "transparent",
                      borderWidth: selected ? 1.5 : 0,
                      borderRadius: theme.radii.card,
                      opacity: pressed ? 0.84 : 1,
                      transform: [{ scale: pressed ? pressScale : 1 }],
                    },
                  ]}
                >
                  <SkinSwatchGraphic swatch={swatch} />

                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={1.2}
                    style={[
                      styles.skinName,
                      {
                        color: selected ? theme.colors.actionTint : theme.colors.foreground,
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
    paddingBottom: 14,
  },
  sampleBanner: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    gap: 12,
  },
  glyphBadge: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  glyphSample: {
    fontWeight: "700",
  },
  section: {
    gap: 8,
  },
  sectionLabel: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
    letterSpacing: 0.2,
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
    minHeight: 104,
  },
  skinName: {
    fontSize: 14.5,
    lineHeight: 19,
  },
  skinTag: {
    fontSize: 13,
    lineHeight: 17,
  },
});
