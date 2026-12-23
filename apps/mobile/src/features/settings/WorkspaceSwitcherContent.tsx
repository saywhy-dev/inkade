import {
  AUDIT_PRINCIPAL_KINDS,
  ignoreExpectedError,
  type WorkspaceId,
  type WorkspaceMembershipSummary,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWorkspaces, useSyncEngineState } from "@inkade/sdk/react";
import { AddCircleIcon } from "@solar-icons/react-native/linear/add-circle";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { useRouter } from "expo-router";
import React, { useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { hasMobileUnsyncedLocalWork, switchMobileWorkspace } from "../../api/client.ts";
import {
  ConfirmActionSheet,
  InsetGroup,
  MobileButton,
  MobileEmptyState,
  MobileRow,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { formatPrincipalDisplayName } from "../../lib/view-models.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { guardLocalOnlyCapability } from "../../shell/local-only-capability-ui.ts";
import { clearRecentSearches } from "../search/recent-searches.ts";
import { resolveServerHostLabel, resolveWorkspaceRoleLabelKey } from "./settings-helpers.ts";

type WorkspaceSwitchConfirmState = {
  readonly workspace: WorkspaceMembershipSummary;
  readonly reason: "unsynced" | "storage_unavailable";
};

function useWorkspaceSwitcherController() {
  const { t } = useInkadeTranslation();
  const connection = useAppStore((s) => s.connection);
  const sessionMode = useAppStore((s) => s.sessionMode);
  const storeActiveWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const showToast = useAppStore((s) => s.showToast);
  const syncState = useSyncEngineState();

  const isLocalOnly = sessionMode === "local_only";
  const isConnected = !isLocalOnly && connection.status === "connected";
  const whoami = isConnected ? connection.whoami : null;
  const hostLabel = isConnected ? resolveServerHostLabel(connection.baseUrl) : "";
  const principalName = whoami ? formatPrincipalDisplayName(whoami) : "";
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

  const duplicateNameSet = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ws of workspaces) {
      const key = ws.name.trim().toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [name, count] of counts.entries()) {
      if (count > 1) dups.add(name);
    }
    return dups;
  }, [workspaces]);

  const [switchingId, setSwitchingId] = useState<WorkspaceId | null>(null);
  const [confirmState, setConfirmState] = useState<WorkspaceSwitchConfirmState | null>(null);

  const effectivePending = Math.max(syncState?.pendingCount ?? 0, pendingMutationCount);
  const effectiveConflicts = syncState?.conflictCount ?? 0;
  const effectiveDeadLetters = Math.max(deadLetterMutationCount, syncState?.deadLetterCount ?? 0);

  const performSwitch = async (workspace: WorkspaceMembershipSummary): Promise<void> => {
    setConfirmState(null);
    setSwitchingId(workspace.workspaceId);
    try {
      const switched = await switchMobileWorkspace(workspace.workspaceId);
      if (switched) {
        clearRecentSearches();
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

  const handleSwitchWorkspace = async (workspace: WorkspaceMembershipSummary): Promise<void> => {
    if (!guardLocalOnlyCapability("workspace_switch", { t })) return;
    if (workspace.workspaceId === activeWorkspaceId || switchingId !== null || !isOnline) return;
    void triggerSelectionHaptic(hapticsEnabled);
    const hasQuickUnsynced =
      effectivePending > 0 || effectiveConflicts > 0 || effectiveDeadLetters > 0;
    if (hasQuickUnsynced) {
      setConfirmState({ workspace, reason: "unsynced" });
      return;
    }
    let hasStoredUnsynced = false;
    try {
      hasStoredUnsynced = await hasMobileUnsyncedLocalWork();
    } catch (err) {
      ignoreExpectedError(err, "storage_unavailable");
      setConfirmState({ workspace, reason: "storage_unavailable" });
      return;
    }
    if (hasStoredUnsynced) {
      setConfirmState({ workspace, reason: "unsynced" });
      return;
    }
    await performSwitch(workspace);
  };

  return {
    isLocalOnly,
    workspaces,
    duplicateNameSet,
    hostLabel,
    principalName,
    activeWorkspaceId,
    switchingId,
    isLoading: workspacesQuery.isLoading,
    isOnline,
    canCreate: whoami?.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User,
    confirmState,
    effectivePending,
    effectiveConflicts,
    effectiveDeadLetters,
    setConfirmState,
    performSwitch,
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
    isLocalOnly,
    workspaces,
    duplicateNameSet,
    hostLabel,
    principalName,
    activeWorkspaceId,
    switchingId,
    isLoading,
    isOnline,
    canCreate,
    confirmState,
    effectivePending,
    effectiveConflicts,
    effectiveDeadLetters,
    setConfirmState,
    performSwitch,
    handleSwitchWorkspace,
  } = useWorkspaceSwitcherController();
  const isStorageUnavailableConfirm = confirmState?.reason === "storage_unavailable";

  if (isLocalOnly) {
    return (
      <View testID="settings-workspace-local-only" style={styles.body}>
        <MobileEmptyState
          compact
          title={t("mobile.settings.workspaceLocalOnlyTitle")}
          description={t("mobile.settings.workspaceLocalOnlyDesc")}
          actionLabel={t("mobile.settings.connectSyncBtn")}
          onAction={() => router.push("/connect")}
        />
      </View>
    );
  }

  let listContent: React.ReactNode;
  if (workspaces.length > 0) {
    listContent = (
      <InsetGroup surface="elevated" padding={0} testID="settings-workspace-card">
        {workspaces.map((workspace, index) => {
          const isActive = workspace.workspaceId === activeWorkspaceId;
          const isSwitching = switchingId === workspace.workspaceId;
          const roleLabel = t(resolveWorkspaceRoleLabelKey(workspace.role));
          const memberLabel = t("nav.workspaceMemberCount", { count: workspace.memberCount });
          const isDuplicateName = duplicateNameSet.has(workspace.name.trim().toLowerCase());
          const contextParts = [
            isActive ? t("mobile.settings.workspaceCurrentBadge") : null,
            isActive && principalName ? principalName : null,
            roleLabel,
            memberLabel,
            isDuplicateName ? workspace.slug : null,
            isDuplicateName && hostLabel ? hostLabel : null,
          ].filter(Boolean);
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
              subtitle={contextParts.join(" · ")}
              trailing={trailingIndicator}
              onPress={() => {
                void handleSwitchWorkspace(workspace).catch((err) => {
                  useAppStore.getState().showToast({ message: formatErrorMessage(err, t), tone: "error" });
                });
              }}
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

      <ConfirmActionSheet
        visible={confirmState !== null}
        title={
          isStorageUnavailableConfirm
            ? t("mobile.settings.workspaceStorageUnavailableSwitchTitle")
            : t("mobile.settings.workspaceUnsyncedSwitchTitle")
        }
        description={
          isStorageUnavailableConfirm
            ? t("mobile.settings.workspaceStorageUnavailableSwitchDesc")
            : t("mobile.settings.workspaceUnsyncedSwitchDesc", {
                pending: effectivePending,
                conflicts: effectiveConflicts,
                deadLetters: effectiveDeadLetters,
              })
        }
        confirmLabel={t("mobile.settings.workspaceUnsyncedSwitchConfirm")}
        cancelLabel={t("mobile.common.cancel")}
        tone="destructive"
        testID={
          isStorageUnavailableConfirm
            ? "settings-workspace-storage-unavailable-confirm"
            : "settings-workspace-unsynced-confirm"
        }
        onConfirm={() => {
          if (confirmState) {
            void performSwitch(confirmState.workspace);
          }
        }}
        onClose={() => setConfirmState(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14 },
});
