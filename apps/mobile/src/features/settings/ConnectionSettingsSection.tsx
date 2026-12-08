import { useInkadeTranslation } from "@inkade/i18n";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import { Tuning2Icon } from "@solar-icons/react-native/linear/tuning-2";
import { router } from "expo-router";
import React from "react";
import { StyleSheet, Switch, Text, View } from "react-native";
import { signOutMobileSession } from "../../api/client.ts";
import { HoldConfirmButton } from "../../components/HoldConfirmButton.tsx";
import { MobileActionButton } from "../../components/MobileShellPrimitives.tsx";
import { formatPrincipalDisplayName } from "../../lib/view-models.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  SettingsSectionBlock,
  SettingsTelemetryCard,
  TelemetryRow,
} from "./SettingsSectionPrimitives.tsx";

export function HapticsSettingsSection({
  onLayoutY,
}: {
  readonly onLayoutY?: ((y: number) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const setHapticsEnabled = useAppStore((s) => s.setHapticsEnabled);

  return (
    <SettingsSectionBlock
      icon={<Tuning2Icon size={15} color={theme.colors.statusIconForeground} />}
      title={t("mobile.settings.hapticsSection")}
      spaced
      onLayoutY={onLayoutY}
    >
      <View style={styles.switchRow}>
        <View style={styles.switchInfo}>
          <Text style={[styles.fieldTitle, { color: theme.colors.foreground }]}>
            {t("mobile.settings.hapticsLabel")}
          </Text>
          <Text style={[styles.switchDesc, { color: theme.colors.mutedForeground }]}>
            {t("mobile.settings.hapticsDesc")}
          </Text>
        </View>
        <Switch
          value={hapticsEnabled}
          onValueChange={setHapticsEnabled}
          thumbColor={theme.isDark ? "#f4f4f5" : "#ffffff"}
          ios_backgroundColor={theme.isDark ? "#2c2f36" : "#d4d7de"}
          trackColor={{
            true: theme.colors.actionTint,
            false: theme.isDark ? "#2c2f36" : "#d4d7de",
          }}
        />
      </View>
    </SettingsSectionBlock>
  );
}

export function ConnectionSettingsSection({
  onLayoutY,
}: {
  readonly onLayoutY?: ((y: number) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const connection = useAppStore((s) => s.connection);
  const connected = connection.status === "connected" ? connection : null;

  return (
    <SettingsSectionBlock
      icon={<ServerIcon size={15} color={theme.colors.statusIconForeground} />}
      title={t("mobile.settings.connection")}
      spaced
      onLayoutY={onLayoutY}
    >
      <SettingsTelemetryCard testID="settings-connection-telemetry-card">
        <TelemetryRow
          label={t("mobile.settings.serverUrlLabel")}
          value={connected?.baseUrl ?? t("common.none")}
          numberOfLines={1}
        />
        <TelemetryRow
          label={t("mobile.settings.principalLabel")}
          value={formatPrincipalDisplayName(connected?.whoami, t("common.none"))}
        />
        <TelemetryRow
          label={t("settings.workspaceIdLabel")}
          value={connected?.whoami.workspaceId ?? t("common.none")}
          numberOfLines={1}
        />
        <TelemetryRow
          label={t("mobile.settings.visibleSpacesLabel")}
          value={String(connected?.whoami.visibleSpaces.length ?? 0)}
          isLast
        />
      </SettingsTelemetryCard>

      <MobileActionButton
        icon={<Tuning2Icon size={16} color={theme.colors.statusIconForeground} />}
        label={t("mobile.shell.title")}
        onPress={() => router.push("/shell")}
      />

      <HoldConfirmButton
        icon={<ServerIcon size={16} color={theme.colors.destructive} />}
        label={t("mobile.settings.switchServerBtn")}
        holdingLabel={t("mobile.common.keepHolding")}
        onConfirm={() => void signOutMobileSession()}
      />
    </SettingsSectionBlock>
  );
}

const styles = StyleSheet.create({
  fieldTitle: { fontSize: 14.5, lineHeight: 20, fontWeight: "500" },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  switchInfo: { flex: 1, gap: 3 },
  switchDesc: { fontSize: 13, lineHeight: 18 },
});
