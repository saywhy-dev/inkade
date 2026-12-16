import type { MobileAccentPreset } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileBottomSheet } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { DARK_ACCENTS, LIGHT_ACCENTS } from "../../theme/tokens.ts";
import type { SurfacePreference } from "../../theme/tokens.ts";
import { SkinSwatchGraphic } from "./AppearanceSwatches.tsx";
import {
  ACCENT_OPTIONS,
  buildSkinSwatchPreviews,
  resolveAccentLabelKey,
  resolveSkinNameKey,
  resolveSurfaceLabelKey,
  resolveSurfacePreviewTokens,
  SURFACE_OPTIONS,
} from "./settings-helpers.ts";
import { SettingsGroupCard, SettingsGroupHeading } from "./SettingsHubPrimitives.tsx";

function SurfaceDeviceInk({
  foreground,
  accentColor,
}: {
  readonly foreground: string;
  readonly accentColor: string;
}): React.ReactElement {
  return (
    <>
      <View style={[styles.deviceAccentPill, { backgroundColor: accentColor }]} />
      <View style={[styles.deviceInkStrong, { backgroundColor: foreground }]} />
      <View style={[styles.deviceInkSoft, { backgroundColor: foreground, opacity: 0.35 }]} />
    </>
  );
}

function SurfacePreviewDevice({
  surface,
  selected,
  onPress,
}: {
  readonly surface: SurfacePreference;
  readonly selected: boolean;
  readonly onPress: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const tokens = resolveSurfacePreviewTokens(surface);
  const label = t(resolveSurfaceLabelKey(surface));
  const cardRadius = theme.radii.pill === 0 ? 0 : 14;

  return (
    <Pressable
      testID={`settings-surface-card-${surface}`}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        onPress();
      }}
      style={({ pressed }) => [
        styles.surfaceCard,
        {
          backgroundColor: selected
            ? theme.colors.actionTintSubtle
            : theme.colors.subtleSurface,
          borderColor: selected ? theme.colors.actionTint : theme.colors.surfaceRim,
          borderRadius: cardRadius,
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      <View
        style={[
          styles.deviceFrame,
          { backgroundColor: tokens.ground, borderColor: tokens.border },
        ]}
      >
        {tokens.split ? (
          <View style={styles.deviceSplitRow}>
            <View
              testID={`settings-surface-preview-${surface}-light`}
              style={[styles.deviceSplitColumn, { backgroundColor: tokens.card }]}
            >
              <SurfaceDeviceInk foreground={tokens.foreground} accentColor={theme.colors.actionTint} />
            </View>
            <View
              testID={`settings-surface-preview-${surface}-dark`}
              style={[styles.deviceSplitColumn, { backgroundColor: tokens.split.card }]}
            >
              <SurfaceDeviceInk
                foreground={tokens.split.foreground}
                accentColor={theme.colors.actionTint}
              />
            </View>
          </View>
        ) : (
          <View style={[styles.deviceCard, { backgroundColor: tokens.card }]}>
            <SurfaceDeviceInk foreground={tokens.foreground} accentColor={theme.colors.actionTint} />
          </View>
        )}
      </View>
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.2}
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
      {selected ? (
        <View
          testID={`settings-surface-selected-badge-${surface}`}
          style={styles.surfaceSelectedBadge}
        >
          <CheckCircleIcon size={15} color={theme.colors.actionTint} />
        </View>
      ) : null}
    </Pressable>
  );
}

function AccentDotOption({
  accent,
  selected,
  onPress,
}: {
  readonly accent: MobileAccentPreset;
  readonly selected: boolean;
  readonly onPress: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const palette = theme.isDark ? DARK_ACCENTS : LIGHT_ACCENTS;
  const label = t(resolveAccentLabelKey(accent));
  const cardRadius = theme.radii.pill === 0 ? 0 : 14;

  return (
    <Pressable
      testID={`settings-accent-chip-${accent}`}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        onPress();
      }}
      style={({ pressed }) => [
        styles.accentOption,
        {
          backgroundColor: selected
            ? theme.colors.actionTintSubtle
            : theme.colors.subtleSurface,
          borderColor: selected ? theme.colors.actionTint : theme.colors.surfaceRim,
          borderRadius: cardRadius,
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      <View
        style={[
          styles.accentDotRing,
          {
            borderColor: selected ? theme.colors.actionTint : theme.colors.surfaceRim,
            backgroundColor: selected ? theme.colors.actionTintSubtle : "transparent",
          },
        ]}
      >
        <View
          style={[styles.accentDot, { backgroundColor: palette[accent].primary }]}
        />
      </View>
      <Text
        numberOfLines={2}
        maxFontSizeMultiplier={1.2}
        style={[
          styles.accentLabel,
          {
            color: selected ? theme.colors.foreground : theme.colors.mutedForeground,
            fontWeight: selected ? "600" : "500",
          },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function AppearanceSettingsSheet({
  visible,
  onClose,
  onOpenSkinSheet,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onOpenSkinSheet: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme, prefs, setSurfacePreference, setAccentPreset } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const skinPreviews = useMemo(() => buildSkinSwatchPreviews(theme.isDark), [theme.isDark]);
  const activeSkinSwatch = useMemo(
    () => skinPreviews.find((item) => item.id === prefs.uiSkinId) ?? skinPreviews[0],
    [prefs.uiSkinId, skinPreviews],
  );
  const skinName = t(resolveSkinNameKey(prefs.uiSkinId));

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="tall"
      testID="settings-appearance-sheet"
      title={t("mobile.settings.appearanceTheme")}
      subtitle={t("mobile.settings.appearanceSheetSubtitle")}
    >
      <View style={styles.body}>
        <View style={styles.section}>
          <SettingsGroupHeading title={t("mobile.settings.surface")} />
          <View style={styles.surfaceGrid}>
            {SURFACE_OPTIONS.map((surface) => (
              <SurfacePreviewDevice
                key={surface}
                surface={surface}
                selected={prefs.surface === surface}
                onPress={() => setSurfacePreference(surface)}
              />
            ))}
          </View>
        </View>

        <View style={styles.section}>
          <SettingsGroupHeading title={t("mobile.settings.accent")} />
          <View style={styles.accentGrid}>
            {ACCENT_OPTIONS.map((accent) => (
              <AccentDotOption
                key={accent}
                accent={accent}
                selected={prefs.accent === accent}
                onPress={() => setAccentPreset(accent)}
              />
            ))}
          </View>
        </View>

        <View style={styles.section}>
          <SettingsGroupHeading title={t("mobile.settings.skin")} />
          <SettingsGroupCard>
            <Pressable
              testID="settings-skin-entry-row"
              accessibilityRole="button"
              accessibilityLabel={t("mobile.settings.skin")}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onOpenSkinSheet();
              }}
              style={({ pressed }) => [
                styles.skinRow,
                pressed ? { backgroundColor: theme.colors.subtleSurface } : undefined,
              ]}
            >
              {activeSkinSwatch ? (
                <SkinSwatchGraphic swatch={activeSkinSwatch} compact />
              ) : null}
              <View style={styles.skinRowText}>
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.25}
                  style={[styles.skinRowTitle, { color: theme.colors.foreground }]}
                >
                  {t("mobile.settings.skin")}
                </Text>
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.25}
                  style={[styles.skinRowValue, { color: theme.colors.mutedForeground }]}
                >
                  {skinName}
                </Text>
              </View>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.25}
                style={[styles.skinRowChange, { color: theme.colors.actionTint }]}
              >
                {t("common.edit")}
              </Text>
            </Pressable>
          </SettingsGroupCard>
        </View>
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 20, paddingBottom: 20 },
  section: { gap: 8 },
  surfaceGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  surfaceCard: {
    position: "relative",
    width: "31.4%",
    minHeight: 112,
    padding: 8,
    gap: 8,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
  },
  deviceFrame: {
    width: 54,
    height: 68,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 5,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  deviceSplitRow: {
    flexDirection: "row",
    width: "100%",
    height: "100%",
    borderRadius: 7,
    overflow: "hidden",
  },
  deviceSplitColumn: {
    flex: 1,
    paddingVertical: 6,
    paddingHorizontal: 4,
    gap: 4,
    justifyContent: "center",
  },
  deviceCard: {
    width: "100%",
    height: "100%",
    borderRadius: 7,
    padding: 6,
    gap: 4,
    justifyContent: "center",
  },
  deviceAccentPill: { width: "42%", height: 4, borderRadius: 2 },
  deviceInkStrong: { width: "82%", height: 3, borderRadius: 1.5, opacity: 0.85 },
  deviceInkSoft: { width: "58%", height: 2.5, borderRadius: 1.25 },
  surfaceSelectedBadge: { position: "absolute", top: 6, right: 6 },
  surfaceLabel: { fontSize: 12.5, lineHeight: 16, textAlign: "center" },
  accentGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  accentOption: {
    width: "48.5%",
    minHeight: 52,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1.5,
  },
  accentDotRing: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  accentDot: { width: 26, height: 26, borderRadius: 13 },
  accentLabel: { flex: 1, fontSize: 12.5, lineHeight: 16 },
  skinRow: {
    minHeight: 66,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 12,
  },
  skinRowText: { flex: 1, gap: 2 },
  skinRowTitle: { fontSize: 15.5, lineHeight: 20, fontWeight: "500" },
  skinRowValue: { fontSize: 13.5, lineHeight: 18 },
  skinRowChange: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
});
