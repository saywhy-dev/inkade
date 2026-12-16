import type { WorkspaceId, WorkspaceMembershipSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWorkspaces } from "@inkade/sdk/react";
import { AddCircleIcon } from "@solar-icons/react-native/linear/add-circle";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import React, { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { switchMobileWorkspace } from "../../api/client.ts";
import { MobileBottomSheet, MobileButton, MobileEmptyState } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import { resolveWorkspaceRoleLabelKey } from "./settings-helpers.ts";
import { SettingsTelemetryCard } from "./SettingsHubPrimitives.tsx";

export function useWorkspaceSwitcherController() {
  const { t } = useInkadeTranslation();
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

  const handleSwitchWorkspace = async (
    workspace: WorkspaceMembershipSummary,
  ): Promise<void> => {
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

  return {
    workspaces,
    activeWorkspaceId,
    switchingId,
    isLoading: workspacesQuery.isLoading,
    isOnline,
    canCreate: whoami?.principalKind === "user",
    handleSwitchWorkspace,
    handleCreatedAndActivate,
  };
}

type WorkspaceSwitcherController = ReturnType<typeof useWorkspaceSwitcherController>;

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

export function WorkspaceSwitcherSheet({
  visible,
  onClose,
  onOpenCreateWorkspace,
  controller,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onOpenCreateWorkspace: () => void;
  readonly controller: WorkspaceSwitcherController;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const {
    workspaces,
    activeWorkspaceId,
    switchingId,
    isLoading,
    isOnline,
    canCreate,
    handleSwitchWorkspace,
  } = controller;

  let listContent: React.ReactNode;
  if (workspaces.length > 0) {
    listContent = (
      <SettingsTelemetryCard testID="settings-workspace-card">
        {workspaces.map((workspace, index) => (
          <WorkspaceRow
            key={workspace.workspaceId}
            workspace={workspace}
            isActive={workspace.workspaceId === activeWorkspaceId}
            isSwitching={switchingId === workspace.workspaceId}
            disabled={!isOnline || switchingId !== null}
            isLast={index === workspaces.length - 1}
            theme={theme}
            onSelect={(item) => void handleSwitchWorkspace(item)}
          />
        ))}
      </SettingsTelemetryCard>
    );
  } else if (isLoading) {
    listContent = <MobileEmptyState variant="loading" compact />;
  } else {
    listContent = <MobileEmptyState compact title={t("mobile.common.empty")} />;
  }

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="tall"
      testID="settings-workspace-sheet"
      title={t("nav.switchWorkspaceGroup")}
    >
      <View style={styles.body}>
        {listContent}

        {canCreate ? (
          <MobileButton
            testID="settings-workspace-create-btn"
            size="lg"
            disabled={!isOnline || switchingId !== null}
            icon={<AddCircleIcon size={16} color={theme.colors.actionTint} />}
            label={t("nav.createWorkspaceAction")}
            onPress={onOpenCreateWorkspace}
          />
        ) : null}
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14, paddingBottom: 20 },
  row: {
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 10,
    gap: 12,
  },
  rowText: { flex: 1, gap: 3 },
  name: { fontSize: 15, lineHeight: 20, fontWeight: "600", flexShrink: 1 },
  meta: { fontSize: 13, lineHeight: 17 },
  trailing: { width: 24, alignItems: "center", justifyContent: "center" },
});
