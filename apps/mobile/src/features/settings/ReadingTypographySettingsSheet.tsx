import type { MobilePaperMode, MobileReaderFont, MobileReaderFontSize } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useMemo } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import {
  MobileBottomSheet,
  MobileSegmentedControl,
  resolveReaderProseMetrics,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  FONT_SIZE_OPTIONS,
  PAPER_OPTIONS,
  READER_FONT_OPTIONS,
  resolveFontSizeLabelKey,
  resolvePaperLabelKey,
  resolveReaderFontLabelKey,
} from "./settings-helpers.ts";
import { SettingsGroupCard, SettingsGroupHeading } from "./SettingsHubPrimitives.tsx";

export function ReadingTypographySettingsSheet({
  visible,
  onClose,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme, prefs, setReaderFont, setFontSize, setPaperMode } = useMobileTheme();
  const proseMetrics = resolveReaderProseMetrics(theme, { platformOs: Platform.OS });

  const readerFontOptions = useMemo<readonly MobileSegmentedOption<MobileReaderFont>[]>(
    () =>
      READER_FONT_OPTIONS.map((font) => ({
        value: font,
        label: t(resolveReaderFontLabelKey(font)),
        testID: `settings-reader-font-${font}`,
      })),
    [t],
  );
  const fontSizeOptions = useMemo<readonly MobileSegmentedOption<MobileReaderFontSize>[]>(
    () =>
      FONT_SIZE_OPTIONS.map((size) => ({
        value: size,
        label: t(resolveFontSizeLabelKey(size)),
        testID: `settings-font-size-${size}`,
      })),
    [t],
  );
  const paperOptions = useMemo<readonly MobileSegmentedOption<MobilePaperMode>[]>(
    () =>
      PAPER_OPTIONS.map((paper) => ({
        value: paper,
        label: t(resolvePaperLabelKey(paper)),
        testID: `settings-paper-${paper}`,
      })),
    [t],
  );

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="tall"
      testID="settings-reading-sheet"
      title={t("mobile.settings.readingTypography")}
      subtitle={t("mobile.settings.readingTypographySheetSubtitle")}
    >
      <View style={styles.body}>
        <View
          testID="settings-font-specimen-card"
          style={[
            styles.specimenCard,
            {
              backgroundColor: theme.colors.paper.background,
              borderColor: theme.colors.surfaceRim,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <View style={styles.specimenHeader}>
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.specimenLabel, { color: theme.colors.mutedForeground }]}
            >
              {t("mobile.settings.specimenPreviewTitle")}
            </Text>
          </View>
          <Text
            testID="settings-font-specimen-text"
            style={[
              styles.specimenText,
              {
                fontSize: proseMetrics.fontSize,
                lineHeight: proseMetrics.lineHeight,
                color: theme.colors.paper.foreground,
                ...(proseMetrics.fontFamily ? { fontFamily: proseMetrics.fontFamily } : {}),
              },
            ]}
          >
            {t("mobile.settings.typographySample")}
          </Text>
        </View>

        <View style={styles.section}>
          <SettingsGroupHeading title={t("mobile.settings.readerFont")} />
          <SettingsGroupCard>
            <View style={styles.controlPad}>
              <MobileSegmentedControl
                variant="pill"
                options={readerFontOptions}
                value={prefs.readerFont}
                onChange={setReaderFont}
                accessibilityLabel={t("mobile.settings.readerFont")}
                testID="settings-reader-font-control"
              />
            </View>
          </SettingsGroupCard>
        </View>

        <View style={styles.section}>
          <SettingsGroupHeading title={t("mobile.settings.fontSize")} />
          <SettingsGroupCard>
            <View style={styles.controlPad}>
              <MobileSegmentedControl
                variant="pill"
                options={fontSizeOptions}
                value={prefs.fontSize}
                onChange={setFontSize}
                accessibilityLabel={t("mobile.settings.fontSize")}
                testID="settings-font-size-control"
              />
            </View>
          </SettingsGroupCard>
        </View>

        <View style={styles.section}>
          <SettingsGroupHeading title={t("mobile.settings.paper")} />
          <SettingsGroupCard>
            <View style={styles.controlPad}>
              <MobileSegmentedControl
                variant="pill"
                options={paperOptions}
                value={prefs.paper}
                onChange={setPaperMode}
                accessibilityLabel={t("mobile.settings.paper")}
                testID="settings-paper-control"
              />
            </View>
          </SettingsGroupCard>
        </View>
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 18, paddingBottom: 20 },
  specimenCard: { paddingHorizontal: 14, borderWidth: StyleSheet.hairlineWidth },
  specimenHeader: { flexDirection: "row", alignItems: "center", paddingTop: 10, paddingBottom: 4 },
  specimenLabel: { fontSize: 12.5, lineHeight: 17, fontWeight: "600", letterSpacing: 0.3 },
  specimenText: { paddingBottom: 12 },
  section: { gap: 8 },
  controlPad: { paddingHorizontal: 10, paddingVertical: 8 },
});
