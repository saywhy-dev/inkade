import { useInkadeTranslation } from "@inkade/i18n";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileHeader, useSerialSheetTransition } from "../src/components/native/index.ts";
import { AppearanceSettingsSheet } from "../src/features/settings/AppearanceSettingsSheet.tsx";
import { ConflictResolutionSheet } from "../src/features/settings/ConflictResolutionSheet.tsx";
import { CreateWorkspaceSheet } from "../src/features/settings/CreateWorkspaceSheet.tsx";
import { ReadingTypographySettingsSheet } from "../src/features/settings/ReadingTypographySettingsSheet.tsx";
import { SettingsHubContent } from "../src/features/settings/SettingsHubContent.tsx";
import { SettingsBottomSafeShield } from "../src/features/settings/SettingsHubPrimitives.tsx";
import {
  resolveSettingsSheetFromSection,
  type SettingsHubSheetTarget,
  type SettingsSheetKey,
} from "../src/features/settings/settings-helpers.ts";
import { SkinPickerSheet } from "../src/features/settings/SkinPickerSheet.tsx";
import { SyncHealthSheet } from "../src/features/settings/SyncHealthSheet.tsx";
import {
  useWorkspaceSwitcherController,
  WorkspaceSwitcherSheet,
} from "../src/features/settings/WorkspaceSwitcherSheet.tsx";
import { useRequireMobileConnection } from "../src/shell/useRequireMobileConnection.tsx";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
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
  const workspaceController = useWorkspaceSwitcherController();
  const params = useLocalSearchParams<{
    readonly section?: string | string[];
    readonly page?: string | string[];
  }>();
  const initialSection = firstParam(params.section) ?? firstParam(params.page);
  const [desiredSheet, setDesiredSheet] = useState<SettingsSheetKey | null>(() =>
    resolveSettingsSheetFromSection(initialSection),
  );
  const lastSectionParamRef = useRef<string | undefined>(initialSection);

  // Deep links can retarget an already-mounted /settings route (e.g. `inkade://shell` -> sync).
  // Track the last handled param so closing a sheet does not immediately re-open it.
  useEffect(() => {
    if (initialSection === lastSectionParamRef.current) return;
    lastSectionParamRef.current = initialSection;
    const nextSheet = resolveSettingsSheetFromSection(initialSection);
    if (nextSheet) setDesiredSheet(nextSheet);
  }, [initialSection]);
  const activeSheet = useSerialSheetTransition(desiredSheet);
  const [scrolled, setScrolled] = useState(false);

  const closeSheet = useCallback((): void => {
    setDesiredSheet(null);
  }, []);
  const openSheet = useCallback((target: SettingsHubSheetTarget): void => {
    setDesiredSheet(target);
  }, []);

  if (connectionGate) return connectionGate;

  return (
    <View
      testID="settings-hub-screen"
      style={[styles.container, { backgroundColor: theme.colors.groupedCanvas }]}
    >
      <MobileHeader
        variant="detail"
        title={t("mobile.settings.title")}
        onBack={handleSettingsBack}
        bordered={scrolled}
      />

      <SettingsHubContent onOpenSheet={openSheet} onScrolledChange={setScrolled} />

      {insets.bottom > 0 ? (
        <SettingsBottomSafeShield
          bottomInset={insets.bottom}
          canvasColor={theme.colors.groupedCanvas}
        />
      ) : null}

      <AppearanceSettingsSheet
        visible={activeSheet === "appearance"}
        onClose={closeSheet}
        onOpenSkinSheet={() => setDesiredSheet("skin")}
      />

      <ReadingTypographySettingsSheet
        visible={activeSheet === "reading"}
        onClose={closeSheet}
      />

      <WorkspaceSwitcherSheet
        visible={activeSheet === "workspace"}
        controller={workspaceController}
        onClose={closeSheet}
        onOpenCreateWorkspace={() => setDesiredSheet("createWorkspace")}
      />

      <SyncHealthSheet
        visible={activeSheet === "sync"}
        onClose={closeSheet}
        onOpenConflictSheet={() => setDesiredSheet("conflicts")}
      />

      <SkinPickerSheet
        visible={activeSheet === "skin"}
        selectedSkinId={prefs.uiSkinId}
        onSelectSkin={setUiSkinId}
        onClose={closeSheet}
      />

      <CreateWorkspaceSheet
        visible={activeSheet === "createWorkspace"}
        onClose={closeSheet}
        onCreatedAndActivate={workspaceController.handleCreatedAndActivate}
      />

      <ConflictResolutionSheet visible={activeSheet === "conflicts"} onClose={closeSheet} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
});
