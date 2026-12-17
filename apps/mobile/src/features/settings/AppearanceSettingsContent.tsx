import type { MobileAccentPreset } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  InsetGroup,
  MobileRow,
  MobileSectionHeader,
  MobileSwitch,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { DARK_ACCENTS, LIGHT_ACCENTS } from "../../theme/tokens.ts";
import type { SurfacePreference } from "../../theme/tokens.ts";
import {
  ACCENT_OPTIONS,
  resolveAccentLabelKey,
  resolveSurfaceLabelKey,
  resolveSurfacePreviewTokens,
  SETTINGS_SURFACE_PRESET_OPTIONS,
} from "./settings-helpers.ts";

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
  const cardRadius = theme.radii.card;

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
          backgroundColor: selected ? theme.colors.actionTintSubtle : theme.colors.elevated,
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
        <View style={[styles.deviceCard, { backgroundColor: tokens.card }]}>
          <SurfaceDeviceInk foreground={tokens.foreground} accentColor={theme.colors.actionTint} />
        </View>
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
  const cardRadius = theme.radii.card;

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
          backgroundColor: selected ? theme.colors.actionTintSubtle : theme.colors.elevated,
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
        <View style={[styles.accentDot, { backgroundColor: palette[accent].primary }]} />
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

/**
 * Stack sub-screen content for Appearance settings: Follow System switch,
 * balanced 2x2 Surface grid (Light, Dimmed, Dark, Dark Dimmed), and 2x2 Accent presets.
 */
export function AppearanceSettingsContent(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme, prefs, setSurfacePreference, setAccentPreset } = useMobileTheme();
  const followSystem = prefs.surface === "system";

  return (
    <View testID="settings-appearance-content" style={styles.body}>
      <InsetGroup surface="elevated" padding={16}>
        <MobileRow
          testID="settings-follow-system-row"
          surface="elevated"
          inset="none"
          title={t("mobile.settings.followSystem")}
          subtitle={t("mobile.settings.followSystemDesc")}
          trailing={
            <MobileSwitch
              testID="settings-follow-system-switch"
              accessibilityLabel={t("mobile.settings.followSystem")}
              value={followSystem}
              onValueChange={(next) => {
                setSurfacePreference(next ? "system" : theme.surface);
              }}
            />
          }
        />
      </InsetGroup>

      <View style={styles.section}>
        <MobileSectionHeader tone="eyebrow" title={t("mobile.settings.surface")} />
        <View testID="settings-surface-grid" style={styles.surfaceGrid}>
          {SETTINGS_SURFACE_PRESET_OPTIONS.map((surface) => (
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
        <MobileSectionHeader tone="eyebrow" title={t("mobile.settings.accent")} />
        <View testID="settings-accent-grid" style={styles.accentGrid}>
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
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 20 },
  section: { gap: 8 },
  surfaceGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 10 },
  surfaceCard: {
    position: "relative",
    width: "48.5%",
    minHeight: 118,
    padding: 12,
    gap: 8,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
  },
  deviceFrame: {
    width: 58,
    height: 70,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 5,
    overflow: "hidden",
    alignItems: "center",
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
  surfaceSelectedBadge: { position: "absolute", top: 8, right: 8 },
  surfaceLabel: { fontSize: 13, lineHeight: 17, textAlign: "center" },
  accentGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 10 },
  accentOption: {
    width: "48.5%",
    minHeight: 54,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1.5,
  },
  accentDotRing: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  accentDot: { width: 24, height: 24, borderRadius: 12 },
  accentLabel: { flex: 1, fontSize: 13, lineHeight: 17 },
});
