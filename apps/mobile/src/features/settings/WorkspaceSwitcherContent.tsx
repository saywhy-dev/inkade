import type { WorkspaceId, WorkspaceMembershipSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWorkspaces } from "@inkade/sdk/react";
import { AddCircleIcon } from "@solar-icons/react-native/linear/add-circle";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { useRouter } from "expo-router";
import React, { useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { switchMobileWorkspace } from "../../api/client.ts";
import {
  InsetGroup,
  MobileButton,
  MobileEmptyState,
  MobileRow,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveWorkspaceRoleLabelKey } from "./settings-helpers.ts";
import { AUDIT_PRINCIPAL_KINDS } from "@inkade/core";

function useWorkspaceSwitcherController() {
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
    enabled: isConnected && isOnline && whoami?.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User,
    staleTime: 60_000,
  });

  const workspaces = useMemo<readonly WorkspaceMembershipSummary[]>(() => {
    const remote = workspacesQuery.data?.workspaces;
    if (remote && remote.length > 0) return remote;
    return whoami?.workspaces ?? [];
  }, [whoami?.workspaces, workspacesQuery.data?.workspaces]);

  const [switchingId, setSwitchingId] = useState<WorkspaceId | null>(null);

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
      } else {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({
          message: t("mobile.offline.errorLocalizedPrefix", { reason: t("common.unknownError") }),
          tone: "error",
        });
      }
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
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
    canCreate: whoami?.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User,
    handleSwitchWorkspace,
  };
}

/**
 * Stack sub-screen content for switching workspaces and pushing the create-workspace route.
 */
export function WorkspaceSwitcherContent(): React.ReactElement {
  const router = useRouter();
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
  } = useWorkspaceSwitcherController();

  let listContent: React.ReactNode;
  if (workspaces.length > 0) {
    listContent = (
      <InsetGroup surface="elevated" padding={0} testID="settings-workspace-card">
        {workspaces.map((workspace, index) => {
          const isActive = workspace.workspaceId === activeWorkspaceId;
          const isSwitching = switchingId === workspace.workspaceId;
          const roleLabel = t(resolveWorkspaceRoleLabelKey(workspace.role));
          const memberLabel = t("nav.workspaceMemberCount", { count: workspace.memberCount });
          let trailingIndicator: React.ReactNode = null;
          if (isSwitching) {
            trailingIndicator = <ActivityIndicator size="small" color={theme.colors.actionTint} />;
          } else if (isActive) {
            trailingIndicator = <CheckCircleIcon size={20} color={theme.colors.actionTint} />;
          }

          return (
            <MobileRow
              key={workspace.workspaceId}
              testID={`settings-workspace-row-${workspace.workspaceId}`}
              surface="elevated"
              inset="screen"
              selected={isActive}
              showDivider={index < workspaces.length - 1}
              disabled={!isOnline || switchingId !== null}
              title={workspace.name}
              subtitle={`${roleLabel} · ${memberLabel}`}
              trailing={trailingIndicator}
              onPress={() => void handleSwitchWorkspace(workspace)}
            />
          );
        })}
      </InsetGroup>
    );
  } else if (isLoading) {
    listContent = <MobileEmptyState variant="loading" compact />;
  } else {
    listContent = <MobileEmptyState compact title={t("mobile.common.empty")} />;
  }

  return (
    <View testID="settings-workspace-content" style={styles.body}>
      {listContent}

      {canCreate ? (
        <MobileButton
          testID="settings-workspace-create-btn"
          size="lg"
          disabled={!isOnline || switchingId !== null}
          icon={<AddCircleIcon size={16} color={theme.colors.actionTint} />}
          label={t("nav.createWorkspaceAction")}
          onPress={() => router.push("/settings/create-workspace")}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14 },
});
