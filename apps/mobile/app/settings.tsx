import { useInkadeTranslation } from "@inkade/i18n";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ScrollView,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { MobileHeader } from "../src/components/native/index.ts";
import { AppearanceSettingsSection } from "../src/features/settings/AppearanceSettingsSection.tsx";
import { ConflictResolutionSheet } from "../src/features/settings/ConflictResolutionSheet.tsx";
import {
  ConnectionSettingsSection,
  HapticsSettingsSection,
} from "../src/features/settings/ConnectionSettingsSection.tsx";
import { SkinPickerSheet } from "../src/features/settings/SkinPickerSheet.tsx";
import { SyncSettingsSection } from "../src/features/settings/SyncSettingsSection.tsx";
import { WorkspaceSwitcherSection } from "../src/features/settings/WorkspaceSwitcherSection.tsx";
import { useRequireMobileConnection } from "../src/shell/useRequireMobileConnection.tsx";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

const SETTINGS_BOTTOM_FADE_HEIGHT = 28;

function SettingsBottomSafeShield({
  bottomInset,
  canvasColor,
}: {
  readonly bottomInset: number;
  readonly canvasColor: string;
}): React.ReactElement {
  const totalHeight = bottomInset + SETTINGS_BOTTOM_FADE_HEIGHT;
  const fadeEndPct = (SETTINGS_BOTTOM_FADE_HEIGHT / totalHeight) * 100;

  return (
    <View
      pointerEvents="none"
      testID="settings-bottom-safe-shield"
      style={[styles.bottomSafeShield, { height: totalHeight }]}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="inkade-settings-bottom-fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor={canvasColor} stopOpacity="0" />
            <Stop offset={`${(fadeEndPct * 0.42).toFixed(1)}%`} stopColor={canvasColor} stopOpacity="0.48" />
            <Stop offset={`${(fadeEndPct * 0.78).toFixed(1)}%`} stopColor={canvasColor} stopOpacity="0.92" />
            <Stop offset={`${fadeEndPct.toFixed(1)}%`} stopColor={canvasColor} stopOpacity="1" />
            <Stop offset="100%" stopColor={canvasColor} stopOpacity="1" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#inkade-settings-bottom-fade)" />
      </Svg>
    </View>
  );
}

function handleSettingsBack(): void {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace("/(tabs)/daily");
  }
}

export default function NativeSettingsScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme, prefs, setUiSkinId } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connectionGate = useRequireMobileConnection();
  const params = useLocalSearchParams<{
    readonly section?: string | string[];
    readonly page?: string | string[];
  }>();
  const targetSection = (firstParam(params.section) ?? firstParam(params.page) ?? "")
    .trim()
    .toLowerCase();
  const highlightConflicts = targetSection === "conflicts";

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const scrolledTargetRef = useRef<string | null>(null);
  const [sectionOffsets, setSectionOffsets] = useState<Readonly<Record<string, number>>>({});
  const [skinSheetOpen, setSkinSheetOpen] = useState(false);
  const [conflictSheetOpen, setConflictSheetOpen] = useState(false);
  const [conflictRowFocused, setConflictRowFocused] = useState(highlightConflicts);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    if (!highlightConflicts) {
      setConflictRowFocused(false);
      return;
    }
    setConflictRowFocused(true);
    const timer = setTimeout(() => setConflictRowFocused(false), 2200);
    return () => clearTimeout(timer);
  }, [highlightConflicts]);

  useEffect(() => {
    if (!targetSection) return;
    const anchorKey = targetSection === "conflicts" ? "sync" : targetSection;
    const targetY = sectionOffsets[anchorKey];
    if (targetY === undefined || scrolledTargetRef.current === targetSection) return;
    scrolledTargetRef.current = targetSection;
    scrollRef.current?.scrollTo({ y: Math.max(0, targetY - 10), animated: true });
  }, [sectionOffsets, targetSection]);

  const recordSectionY = useCallback((sectionKey: string, y: number): void => {
    setSectionOffsets((prev) => (prev[sectionKey] === y ? prev : { ...prev, [sectionKey]: y }));
  }, []);

  const handleScroll = useCallback((evt: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const nextScrolled = evt.nativeEvent.contentOffset.y > 4;
    setScrolled((prev) => (prev === nextScrolled ? prev : nextScrolled));
  }, []);

  if (connectionGate) return connectionGate;

  // Reserve space below the last card so scrolled-to-end content clears both the dissolve fade
  // and the solid gesture-navigation safe area shield.
  const scrollPaddingBottom = insets.bottom > 0 ? insets.bottom + SETTINGS_BOTTOM_FADE_HEIGHT + 16 : 48;

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      <MobileHeader
        variant="detail"
        title={t("mobile.settings.title")}
        onBack={handleSettingsBack}
        bordered={scrolled}
      />

      <ScrollView
        ref={scrollRef}
        style={styles.scrollView}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingHorizontal: theme.spacing.screenX,
            paddingBottom: scrollPaddingBottom,
          },
        ]}
      >
        <AppearanceSettingsSection
          onOpenSkinSheet={() => setSkinSheetOpen(true)}
          onLayoutY={(y) => recordSectionY("appearance", y)}
        />
        <WorkspaceSwitcherSection onLayoutY={(y) => recordSectionY("workspace", y)} />
        <HapticsSettingsSection onLayoutY={(y) => recordSectionY("haptics", y)} />
        <SyncSettingsSection
          conflictRowFocused={conflictRowFocused}
          onOpenConflictSheet={() => setConflictSheetOpen(true)}
          onLayoutY={(y) => recordSectionY("sync", y)}
        />
        <ConnectionSettingsSection onLayoutY={(y) => recordSectionY("connection", y)} />
      </ScrollView>

      {insets.bottom > 0 ? (
        <SettingsBottomSafeShield bottomInset={insets.bottom} canvasColor={theme.colors.canvas} />
      ) : null}

      <SkinPickerSheet
        visible={skinSheetOpen}
        selectedSkinId={prefs.uiSkinId}
        onSelectSkin={setUiSkinId}
        onClose={() => setSkinSheetOpen(false)}
      />

      <ConflictResolutionSheet
        visible={conflictSheetOpen}
        onClose={() => setConflictSheetOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollView: { flex: 1 },
  scrollContent: { paddingTop: 12 },
  bottomSafeShield: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
});
