import type {
  MobileAccentPreset,
  MobilePaperMode,
  MobileReaderFontSize,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { PaletteIcon } from "@solar-icons/react-native/linear/palette";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileChip,
  MobileSegmentedControl,
  resolveChipDotStyle,
  resolveReaderProseMetrics,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { DARK_ACCENTS, LIGHT_ACCENTS } from "../../theme/tokens.ts";
import { SkinSwatchGraphic, SurfacePillSelector } from "./AppearanceSwatches.tsx";
import {
  ACCENT_OPTIONS,
  buildSkinSwatchPreviews,
  FONT_SIZE_OPTIONS,
  PAPER_OPTIONS,
  resolveAccentLabelKey,
  resolveFontSizeLabelKey,
  resolvePaperLabelKey,
  resolveSkinNameKey,
} from "./settings-helpers.ts";
import { SettingsSectionBlock } from "./SettingsSectionPrimitives.tsx";

export interface AppearanceSettingsSectionProps {
  readonly onOpenSkinSheet: () => void;
  readonly onLayoutY?: ((y: number) => void) | undefined;
}

function AccentChipGroup({
  selectedAccent,
  onSelectAccent,
}: {
  readonly selectedAccent: MobileAccentPreset;
  readonly onSelectAccent: (accent: MobileAccentPreset) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const accentPaletteMap = theme.isDark ? DARK_ACCENTS : LIGHT_ACCENTS;

  return (
    <View style={styles.chipWrap}>
      {ACCENT_OPTIONS.map((accent) => {
        const selected = selectedAccent === accent;
        const label = t(resolveAccentLabelKey(accent));
        const dotColor = accentPaletteMap[accent].primary;

        if (accent === "mono" && selected) {
          const monoBg = theme.isDark ? "rgba(255, 255, 255, 0.12)" : "rgba(15, 23, 42, 0.08)";
          const monoDotStyle = resolveChipDotStyle(
            dotColor,
            { backgroundColor: monoBg, borderColor: "transparent", textColor: theme.colors.foreground },
            true,
          );
          const monoPressScale = theme.effectiveReducedMotion ? 1 : 0.97;
          return (
            <Pressable
              key={accent}
              testID="settings-accent-chip-mono"
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: true }}
              hitSlop={6}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onSelectAccent(accent);
              }}
              style={({ pressed }) => [
                styles.monoSelectedChip,
                {
                  backgroundColor: monoBg,
                  borderRadius: theme.radii.pill,
                  transform: [{ scale: pressed ? monoPressScale : 1 }],
                },
              ]}
            >
              <View
                style={[
                  styles.monoSelectedChipDot,
                  {
                    backgroundColor: monoDotStyle.backgroundColor,
                    borderColor: monoDotStyle.borderColor,
                    borderWidth: monoDotStyle.borderWidth,
                  },
                ]}
              />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.25}
                style={[styles.monoSelectedChipLabel, { color: theme.colors.foreground }]}
              >
                {label}
              </Text>
            </Pressable>
          );
        }

        return (
          <MobileChip
            key={accent}
            testID={`settings-accent-chip-${accent}`}
            dotColor={dotColor}
            label={label}
            selected={selected}
            onPress={() => onSelectAccent(accent)}
          />
        );
      })}
    </View>
  );
}

function SkinSelectorLinkRow({
  skinName,
  activeSkinSwatch,
  onPress,
}: {
  readonly skinName: string;
  readonly activeSkinSwatch: ReturnType<typeof buildSkinSwatchPreviews>[number] | undefined;
  readonly onPress: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("mobile.settings.skin")}
      onPress={onPress}
      style={({ pressed }) => [styles.linkRow, pressed ? { opacity: 0.72 } : undefined]}
    >
      <View style={styles.linkRowLeft}>
        {activeSkinSwatch ? (
          <SkinSwatchGraphic swatch={activeSkinSwatch} compact />
        ) : (
          <PaletteIcon size={19} color={theme.colors.actionTint} />
        )}
        <View style={styles.skinLinkText}>
          <Text style={[styles.fieldTitle, { color: theme.colors.foreground }]}>
            {t("mobile.settings.skin")}
          </Text>
          <Text style={[styles.linkRowValue, { color: theme.colors.mutedForeground }]}>
            {skinName}
          </Text>
        </View>
      </View>
      <View style={styles.linkRowRight}>
        <AltArrowRightIcon size={18} color={theme.colors.statusIconForeground} />
      </View>
    </Pressable>
  );
}

/**
 * Appearance settings section (Surface, Accent, Control UI Skin, Font Size + specimen preview,
 * and Paper Mode). All mutations persist immediately to local KV and queue bidirectional server sync.
 */
export function AppearanceSettingsSection({
  onOpenSkinSheet,
  onLayoutY,
}: AppearanceSettingsSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const {
    theme,
    prefs,
    setSurfacePreference,
    setAccentPreset,
    setFontSize,
    setPaperMode,
  } = useMobileTheme();

  const fontSizeOptions = useMemo<readonly MobileSegmentedOption<MobileReaderFontSize>[]>(
    () => FONT_SIZE_OPTIONS.map((size) => ({ value: size, label: t(resolveFontSizeLabelKey(size)) })),
    [t],
  );
  const paperOptions = useMemo<readonly MobileSegmentedOption<MobilePaperMode>[]>(
    () => PAPER_OPTIONS.map((mode) => ({ value: mode, label: t(resolvePaperLabelKey(mode)) })),
    [t],
  );
  const skinPreviews = useMemo(() => buildSkinSwatchPreviews(theme.isDark), [theme.isDark]);
  const activeSkinSwatch = useMemo(
    () => skinPreviews.find((s) => s.id === prefs.uiSkinId) ?? skinPreviews[0],
    [prefs.uiSkinId, skinPreviews],
  );
  const proseMetrics = resolveReaderProseMetrics(theme);
  const specimenRadius = theme.radii.pill === 0 ? 0 : 14;

  return (
    <SettingsSectionBlock
      icon={<PaletteIcon size={15} color={theme.colors.statusIconForeground} />}
      title={t("mobile.settings.appearance")}
      onLayoutY={onLayoutY}
    >
      <View style={styles.fieldGroup}>
        <Text style={[styles.fieldTitle, { color: theme.colors.foreground }]}>
          {t("mobile.settings.surface")}
        </Text>
        <SurfacePillSelector value={prefs.surface} onChange={setSurfacePreference} />
      </View>

      <View style={styles.fieldGroup}>
        <Text style={[styles.fieldTitle, { color: theme.colors.foreground }]}>
          {t("mobile.settings.accent")}
        </Text>
        <AccentChipGroup selectedAccent={prefs.accent} onSelectAccent={setAccentPreset} />
      </View>

      <SkinSelectorLinkRow
        skinName={t(resolveSkinNameKey(prefs.uiSkinId))}
        activeSkinSwatch={activeSkinSwatch}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onOpenSkinSheet();
        }}
      />

      <View style={styles.fieldGroup}>
        <Text style={[styles.fieldTitle, { color: theme.colors.foreground }]}>
          {t("mobile.settings.fontSize")}
        </Text>
        <MobileSegmentedControl
          variant="pill"
          options={fontSizeOptions}
          value={prefs.fontSize}
          onChange={setFontSize}
          accessibilityLabel={t("mobile.settings.fontSize")}
        />
        <View
          testID="settings-font-specimen-card"
          style={[
            styles.previewBox,
            {
              backgroundColor:
                theme.paperMode === "sepia" ? theme.colors.paper.background : theme.colors.canvas,
              borderRadius: specimenRadius,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: theme.colors.surfaceRim,
            },
          ]}
        >
          <Text
            style={{
              fontSize: proseMetrics.fontSize,
              lineHeight: proseMetrics.lineHeight,
              color: theme.colors.paper.foreground,
              ...(proseMetrics.fontFamily ? { fontFamily: proseMetrics.fontFamily } : {}),
            }}
          >
            {t("settings.paperPreviewSample")}
          </Text>
        </View>
      </View>

      <View style={styles.fieldGroup}>
        <Text style={[styles.fieldTitle, { color: theme.colors.foreground }]}>
          {t("mobile.settings.paper")}
        </Text>
        <MobileSegmentedControl
          variant="pill"
          options={paperOptions}
          value={prefs.paper}
          onChange={setPaperMode}
          accessibilityLabel={t("mobile.settings.paper")}
        />
      </View>
    </SettingsSectionBlock>
  );
}

const styles = StyleSheet.create({
  fieldGroup: { gap: 10 },
  fieldTitle: { fontSize: 14.5, lineHeight: 20, fontWeight: "500" },
  chipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  monoSelectedChip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 33,
    paddingHorizontal: 12,
    paddingVertical: 5,
    gap: 6,
  },
  monoSelectedChipDot: { width: 7, height: 7, borderRadius: 3.5 },
  monoSelectedChipLabel: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  linkRow: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  linkRowLeft: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12 },
  skinLinkText: { flex: 1, gap: 2 },
  linkRowRight: { flexDirection: "row", alignItems: "center", gap: 6 },
  linkRowValue: { fontSize: 14.5, lineHeight: 19, fontWeight: "500" },
  previewBox: { padding: 14 },
});
