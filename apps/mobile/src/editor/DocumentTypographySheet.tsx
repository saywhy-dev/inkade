import type { UserPreferencesPatch } from "@inkade/core";
import {
  MOBILE_PAPER_MODES,
  type MobileCanvasThemePayload,
  type MobilePaperMode,
  type MobileReaderFont,
  type MobileReaderFontSize,
} from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import React, { useCallback, useMemo } from "react";
import { Platform, StyleSheet, Text, View, useColorScheme } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileBottomSheet,
  MobileSegmentedControl,
  resolveReaderProseMetrics,
  type MobileSegmentedOption,
} from "../components/native/index.ts";
import { SurfacePillSelector } from "../features/settings/AppearanceSwatches.tsx";
import {
  buildFontSizePreferencesPatch,
  buildPaperPreferencesPatch,
  buildReaderFontPreferencesPatch,
  FONT_SIZE_OPTIONS,
  PAPER_OPTIONS,
  READER_FONT_OPTIONS,
  resolveFontSizeLabelKey,
  resolvePaperLabelKey,
  resolveReaderFontLabelKey,
} from "../features/settings/settings-helpers.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { resolveEffectiveSurface, type SurfacePreference } from "../theme/tokens.ts";
import { buildThemePayloadFromMobileTheme } from "./editor-canvas-protocol.ts";

export interface DocumentTypographySheetProps {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onThemeChange?: ((theme: MobileCanvasThemePayload) => void) | undefined;
}

function usePersistRemotePreferences() {
  const connectionStatus = useAppStore((s) => s.connection.status);
  const isOnline = useAppStore((s) => s.isOnline);
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  return useCallback(
    (patch: UserPreferencesPatch): void => {
      if (connectionStatus !== "connected" || !isOnline || !sdkCtx?.client) return;
      void sdkCtx.client.preferences
        .update(patch)
        .then((record) => queryClient.setQueryData(inkadeQueryKeys.preferences(), record))
        .catch(() => {
          /* Local KV already saved; server preferences will reconcile on next online session. */
        });
    },
    [connectionStatus, isOnline, queryClient, sdkCtx],
  );
}

function TypographySampleBanner(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const proseMetrics = useMemo(
    () => resolveReaderProseMetrics(theme, { platformOs: Platform.OS }),
    [theme],
  );
  const sampleBg =
    theme.paperMode === MOBILE_PAPER_MODES.byKey.Sepia
      ? theme.colors.paper.background
      : theme.colors.subtleSurface;

  return (
    <View
      style={[
        styles.sampleBanner,
        { backgroundColor: sampleBg, borderRadius: theme.radii.card },
      ]}
    >
      <View
        style={[
          styles.glyphBadge,
          { backgroundColor: theme.colors.actionTintSubtle, borderRadius: theme.radii.control },
        ]}
      >
        <Text
          maxFontSizeMultiplier={1.25}
          style={[
            styles.glyphSample,
            { color: theme.colors.actionTint, fontSize: Math.round(proseMetrics.fontSize * 1.15) },
          ]}
        >
          {t("mobile.doc.typographyGlyph")}
        </Text>
      </View>
      <Text
        numberOfLines={2}
        testID="doc-typography-specimen"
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
  );
}

function TypographySection({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View style={styles.section}>
      <Text
        maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
        style={[styles.sectionLabel, { color: theme.colors.mutedForeground }]}
      >
        {label}
      </Text>
      {children}
    </View>
  );
}

export function DocumentTypographySheet({
  visible,
  onClose,
  onThemeChange,
}: DocumentTypographySheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme, prefs, setReaderFont, setFontSize, setPaperMode, setSurfacePreference } =
    useMobileTheme();
  const systemScheme = useColorScheme();
  const persistRemotePatch = usePersistRemotePreferences();

  const currentCanvasPayload = useMemo(() => buildThemePayloadFromMobileTheme(theme), [theme]);
  const readerFontOptions = useMemo<readonly MobileSegmentedOption<MobileReaderFont>[]>(
    () =>
      READER_FONT_OPTIONS.map((font) => ({
        value: font,
        label: t(resolveReaderFontLabelKey(font)),
        testID: `doc-typography-font-${font}`,
      })),
    [t],
  );
  const fontSizeOptions = useMemo<readonly MobileSegmentedOption<MobileReaderFontSize>[]>(
    () =>
      FONT_SIZE_OPTIONS.map((size) => ({
        value: size,
        label: t(resolveFontSizeLabelKey(size)),
        testID: `doc-typography-size-${size}`,
      })),
    [t],
  );
  const paperOptions = useMemo<readonly MobileSegmentedOption<MobilePaperMode>[]>(
    () =>
      PAPER_OPTIONS.map((paper) => ({
        value: paper,
        label: t(resolvePaperLabelKey(paper)),
        testID: `doc-typography-paper-${paper}`,
      })),
    [t],
  );

  const handleReaderFontChange = (nextFont: MobileReaderFont): void => {
    setReaderFont(nextFont);
    onThemeChange?.({ ...currentCanvasPayload, readerFont: nextFont });
    persistRemotePatch(buildReaderFontPreferencesPatch(nextFont));
  };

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
  };

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      title={t(MOBILE_NATIVE_I18N_KEYS.doc.typographyTitle)}
      detent="half"
      testID="doc-typography-sheet"
    >
      <View style={styles.sections}>
        <TypographySampleBanner />
        <TypographySection label={t("mobile.settings.readerFont")}>
          <MobileSegmentedControl
            variant="pill"
            options={readerFontOptions}
            value={prefs.readerFont}
            onChange={handleReaderFontChange}
            accessibilityLabel={t("mobile.settings.readerFont")}
            testID="doc-typography-font-control"
          />
        </TypographySection>
        <TypographySection label={t(MOBILE_NATIVE_I18N_KEYS.settings.fontSize)}>
          <MobileSegmentedControl
            variant="pill"
            options={fontSizeOptions}
            value={prefs.fontSize}
            onChange={handleFontSizeChange}
            accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.settings.fontSize)}
            testID="doc-typography-font-size-control"
          />
        </TypographySection>
        <TypographySection label={t(MOBILE_NATIVE_I18N_KEYS.settings.paper)}>
          <MobileSegmentedControl
            variant="pill"
            options={paperOptions}
            value={prefs.paper}
            onChange={handlePaperChange}
            accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.settings.paper)}
            testID="doc-typography-paper-control"
          />
        </TypographySection>
        <TypographySection label={t(MOBILE_NATIVE_I18N_KEYS.settings.surface)}>
          <SurfacePillSelector value={prefs.surface} onChange={handleSurfaceChange} />
        </TypographySection>
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  sections: { gap: 18, paddingBottom: 14 },
  sampleBanner: { flexDirection: "row", alignItems: "center", padding: 12, gap: 12 },
  glyphBadge: { width: 48, height: 48, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  glyphSample: { fontWeight: "700" },
  section: { gap: 8 },
  sectionLabel: { fontSize: 13.5, lineHeight: 18, fontWeight: "600", letterSpacing: 0.2 },
});
