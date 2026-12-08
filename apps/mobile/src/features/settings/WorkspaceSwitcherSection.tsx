import type { WorkspaceId, WorkspaceMembershipSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWorkspaces } from "@inkade/sdk/react";
import { AddCircleIcon } from "@solar-icons/react-native/linear/add-circle";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { LayersIcon } from "@solar-icons/react-native/linear/layers";
import React, { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { switchMobileWorkspace } from "../../api/client.ts";
import { MobileActionButton } from "../../components/MobileShellPrimitives.tsx";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import { CreateWorkspaceSheet } from "./CreateWorkspaceSheet.tsx";
import { resolveWorkspaceRoleLabelKey } from "./settings-helpers.ts";
import { SettingsSectionBlock, SettingsTelemetryCard } from "./SettingsSectionPrimitives.tsx";

export interface WorkspaceSwitcherSectionProps {
  readonly onLayoutY?: ((y: number) => void) | undefined;
}

function WorkspaceRow({
  workspace,
  isActive,
  isSwitching,
  disabled,
  isLast,
  theme,
  onSelect,
}: {
  readonly workspace: WorkspaceMembershipSummary;
  readonly isActive: boolean;
  readonly isSwitching: boolean;
  readonly disabled: boolean;
  readonly isLast: boolean;
  readonly theme: MobileTheme;
  readonly onSelect: (workspace: WorkspaceMembershipSummary) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const roleLabel = t(resolveWorkspaceRoleLabelKey(workspace.role));
  const memberLabel = t("nav.workspaceMemberCount", { count: workspace.memberCount });
  let trailingIndicator: React.ReactNode = null;
  if (isSwitching) {
    trailingIndicator = <ActivityIndicator size="small" color={theme.colors.actionTint} />;
  } else if (isActive) {
    trailingIndicator = <CheckCircleIcon size={20} color={theme.colors.actionTint} />;
  }

  return (
    <Pressable
      testID={`settings-workspace-row-${workspace.workspaceId}`}
      accessibilityRole="button"
      accessibilityLabel={workspace.name}
      accessibilityState={{ selected: isActive, disabled }}
      disabled={disabled}
      onPress={() => onSelect(workspace)}
      style={({ pressed }) => [
        styles.row,
        !isLast
          ? {
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: theme.colors.hairline,
            }
          : undefined,
        pressed && !disabled ? { opacity: 0.75 } : undefined,
      ]}
    >
      <View style={styles.rowText}>
        <View style={styles.titleRow}>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.25}
            style={[
              styles.name,
              { color: isActive ? theme.colors.actionTint : theme.colors.foreground },
            ]}
          >
            {workspace.name}
          </Text>
          {isActive ? (
            <View
              style={[
                styles.badge,
                {
                  backgroundColor: theme.colors.actionTintSubtle,
                  borderRadius: theme.radii.pill,
                },
              ]}
            >
              <Text style={[styles.badgeText, { color: theme.colors.actionTint }]}>
                {t("common.current")}
              </Text>
            </View>
          ) : null}
        </View>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.25}
          style={[styles.meta, { color: theme.colors.mutedForeground }]}
        >
          {`${roleLabel} · ${memberLabel}`}
        </Text>
      </View>

      <View style={styles.trailing}>{trailingIndicator}</View>
    </Pressable>
  );
}

/**
 * Settings section listing the user's workspaces with active badge, role metadata,
 * 1-tap workspace switching (`switchMobileWorkspace`), and new workspace creation.
 */
export function WorkspaceSwitcherSection({
  onLayoutY,
}: WorkspaceSwitcherSectionProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const connection = useAppStore((s) => s.connection);
  const storeActiveWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const isConnected = connection.status === "connected";
  const whoami = isConnected ? connection.whoami : null;
  const activeWorkspaceId = storeActiveWorkspaceId ?? whoami?.workspaceId ?? null;

  const workspacesQuery = useInkadeWorkspaces({
    enabled: isConnected && isOnline && whoami?.principalKind === "user",
    staleTime: 60_000,
  });

  const workspaces = useMemo<readonly WorkspaceMembershipSummary[]>(() => {
    const remote = workspacesQuery.data?.workspaces;
    if (remote && remote.length > 0) return remote;
    return whoami?.workspaces ?? [];
  }, [whoami?.workspaces, workspacesQuery.data?.workspaces]);

  const [switchingId, setSwitchingId] = useState<WorkspaceId | null>(null);
  const [createSheetOpen, setCreateSheetOpen] = useState(false);

  if (!isConnected || (workspaces.length === 0 && whoami?.principalKind !== "user")) {
    return null;
  }

  const handleSwitchWorkspace = async (workspace: WorkspaceMembershipSummary): Promise<void> => {
    if (workspace.workspaceId === activeWorkspaceId || switchingId !== null || !isOnline) return;
    void triggerSelectionHaptic(hapticsEnabled);
    setSwitchingId(workspace.workspaceId);
    try {
      const switched = await switchMobileWorkspace(workspace.workspaceId);
      if (switched) {
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({
          message: t("nav.workspaceSwitchedToast", { name: workspace.name }),
          tone: "success",
        });
      }
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setSwitchingId(null);
    }
  };

  const handleCreatedAndActivate = async (workspaceId: WorkspaceId): Promise<void> => {
    setSwitchingId(workspaceId);
    try {
      await switchMobileWorkspace(workspaceId);
    } finally {
      setSwitchingId(null);
    }
  };

  return (
    <>
      <SettingsSectionBlock
        icon={<LayersIcon size={15} color={theme.colors.statusIconForeground} />}
        title={t("nav.switchWorkspaceGroup")}
        spaced
        onLayoutY={onLayoutY}
      >
        {workspaces.length > 0 ? (
          <SettingsTelemetryCard testID="settings-workspace-card">
            {workspaces.map((ws, index) => (
              <WorkspaceRow
                key={ws.workspaceId}
                workspace={ws}
                isActive={ws.workspaceId === activeWorkspaceId}
                isSwitching={switchingId === ws.workspaceId}
                disabled={!isOnline || switchingId !== null}
                isLast={index === workspaces.length - 1}
                theme={theme}
                onSelect={(item) => void handleSwitchWorkspace(item)}
              />
            ))}
          </SettingsTelemetryCard>
        ) : null}

        {whoami?.principalKind === "user" ? (
          <MobileActionButton
            disabled={!isOnline || switchingId !== null}
            icon={<AddCircleIcon size={16} color={theme.colors.statusIconForeground} />}
            label={t("nav.createWorkspaceAction")}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              setCreateSheetOpen(true);
            }}
          />
        ) : null}
      </SettingsSectionBlock>

      <CreateWorkspaceSheet
        visible={createSheetOpen}
        onClose={() => setCreateSheetOpen(false)}
        onCreatedAndActivate={handleCreatedAndActivate}
      />
    </>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 10,
    gap: 12,
  },
  rowText: { flex: 1, gap: 3 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { fontSize: 15, lineHeight: 20, fontWeight: "600", flexShrink: 1 },
  badge: { paddingHorizontal: 8, paddingVertical: 2 },
  badgeText: { fontSize: 11.5, lineHeight: 15, fontWeight: "700" },
  meta: { fontSize: 13, lineHeight: 17 },
  trailing: { width: 24, alignItems: "center", justifyContent: "center" },
});
