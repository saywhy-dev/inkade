import type { WorkspaceRole } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useDeleteWorkspaceMutation,
  useInkadeWhoami,
  useInkadeWorkspaces,
  useUpdateWorkspaceMutation,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  DangerZone,
  Input,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { PlusIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useState } from "react";
import { CreateWorkspaceDialog } from "../../components/CreateWorkspaceDialog.tsx";
import { ViewLoadErrorCard } from "../../features/shell/ViewLoadErrorCard.tsx";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getWorkspaceRoleLabel } from "../../features/shell/workspace-role-labels.ts";
import { setActiveWorkspaceId } from "../../lib/api.ts";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";
import { WorkflowStatesPanel } from "./WorkflowStatesPanel.tsx";
import { WorkspaceInvitationsCard } from "./WorkspaceInvitationsCard.tsx";
import { WorkspaceMembersCard } from "./WorkspaceMembersCard.tsx";

interface WorkspaceGeneralCardProps {
  readonly workspaceId: string;
  readonly currentRole: WorkspaceRole;
  readonly canManage: boolean;
  readonly nameInput: string;
  readonly resolvedName: string;
  readonly highlighted: boolean;
  readonly isPending: boolean;
  readonly onNameChange: (value: string) => void;
  readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
}

function WorkspaceGeneralCard({
  workspaceId,
  currentRole,
  canManage,
  nameInput,
  resolvedName,
  highlighted,
  isPending,
  onNameChange,
  onSubmit,
}: WorkspaceGeneralCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingsGroup
      description={t("settings.workspaceGeneralDesc")}
      title={t("settings.workspaceGeneralTitle")}
    >
      <SettingRow
        badge={
          <div className="flex items-center gap-1.5">
            <Badge size="sm" variant="info">
              {getWorkspaceRoleLabel(currentRole, t)}
            </Badge>
            <Badge size="sm" variant="outline">
              <span className="font-mono">{workspaceId}</span>
            </Badge>
          </div>
        }
        description={t("settings.workspaceNameDesc")}
        highlighted={highlighted}
        layout="vertical"
        settingId="workspace-rename"
        title={t("settings.workspaceNameTitle")}
      >
        <form className="flex flex-wrap items-center gap-2" onSubmit={onSubmit}>
          <Input
            aria-label={t("settings.workspaceNameTitle")}
            className="min-w-0 flex-1"
            disabled={!canManage}
            onChange={(e) => onNameChange(e.target.value)}
            size="sm"
            value={nameInput}
          />
          {canManage ? (
            <Button
              disabled={!nameInput.trim() || nameInput.trim() === resolvedName}
              loading={isPending}
              size="sm"
              type="submit"
            >
              {t("common.save")}
            </Button>
          ) : null}
        </form>
        {!canManage ? (
          <p className="text-xs text-muted-foreground">{t("settings.workspaceAdminOnlyHint")}</p>
        ) : null}
      </SettingRow>
    </SettingsGroup>
  );
}

interface WorkspaceDeleteDialogProps {
  readonly open: boolean;
  readonly workspaceName: string;
  readonly isPending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}

function WorkspaceDeleteDialog({
  open,
  workspaceName,
  isPending,
  onOpenChange,
  onConfirm,
}: WorkspaceDeleteDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <ConfirmActionDialog
      confirmLabel={t("settings.workspaceDeleteAction")}
      confirmTextMatch={workspaceName}
      description={t("settings.workspaceDeleteConfirmDesc")}
      destructive
      onConfirm={onConfirm}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isPending) onOpenChange(false);
      }}
      open={open}
      pending={isPending}
      testId="workspace-delete-confirm"
      title={t("settings.workspaceDeleteConfirmTitle", { name: workspaceName })}
    />
  );
}

function WorkspaceDangerZoneCard({
  canDeleteWorkspace,
  onRequestDelete,
}: {
  readonly canDeleteWorkspace: boolean;
  readonly onRequestDelete: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <DangerZone description={t("settings.workspaceDangerDesc")}>
      <SettingRow
        description={
          canDeleteWorkspace ? t("settings.workspaceDeleteDesc") : t("settings.workspaceDeleteSingleBlocked")
        }
        title={t("settings.workspaceDeleteTitle")}
      >
        <Button
          className={!canDeleteWorkspace ? "cursor-not-allowed" : undefined}
          data-testid="workspace-delete-btn"
          disabled={!canDeleteWorkspace}
          onClick={() => {
            if (!canDeleteWorkspace) return;
            onRequestDelete();
          }}
          size="sm"
          title={!canDeleteWorkspace ? t("settings.workspaceDeleteSingleBlocked") : undefined}
          type="button"
          variant={canDeleteWorkspace ? "destructive-outline" : "outline"}
        >
          <TrashIcon className="size-3.5" />
          <span>{t("settings.workspaceDeleteAction")}</span>
        </Button>
      </SettingRow>
    </DangerZone>
  );
}

function useWorkspaceSettingsController() {
  const { t } = useInkadeTranslation();
  const whoamiQuery = useInkadeWhoami();
  const workspacesQuery = useInkadeWorkspaces({
    enabled: whoamiQuery.data?.principalKind === "user",
  });

  const [nameInput, setNameInput] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const whoami = whoamiQuery.data;
  const workspaces = workspacesQuery.data?.workspaces ?? whoami?.workspaces ?? [];
  const activeWorkspace = workspaces.find((ws) => ws.workspaceId === whoami?.workspaceId);
  const resolvedName = activeWorkspace?.name ?? "";
  const currentRole: WorkspaceRole =
    whoami?.workspaceRole ?? activeWorkspace?.role ?? (whoami?.scope.permission === "admin" ? "owner" : "viewer");
  const canManage = currentRole === "owner" || currentRole === "admin";
  const isOwner = currentRole === "owner";
  const canDeleteWorkspace = isOwner && workspaces.length > 1;

  useEffect(() => {
    setNameInput(resolvedName);
  }, [resolvedName, whoami?.workspaceId]);

  const updateMutation = useUpdateWorkspaceMutation({
    onSuccess: () => inkadeNotifier.success(t("settings.workspaceRenamedToast")),
    onError: (err) => inkadeNotifier.error(t("settings.workspaceRenameFailed"), err),
  });

  const deleteMutation = useDeleteWorkspaceMutation({
    onSuccess: (res) => {
      setDeleteDialogOpen(false);
      const fallback = workspaces.find((ws) => ws.workspaceId !== res.workspaceId);
      setActiveWorkspaceId(fallback?.workspaceId ?? null);
      inkadeNotifier.success(t("settings.workspaceDeletedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("settings.workspaceDeleteFailed"), err),
  });

  const handleRenameSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!whoami) return;
    const trimmed = nameInput.trim();
    if (!trimmed || trimmed === resolvedName) return;
    updateMutation.mutate({ workspaceId: whoami.workspaceId, input: { name: trimmed } });
  };

  return {
    whoamiQuery,
    whoami,
    nameInput,
    setNameInput,
    createOpen,
    setCreateOpen,
    deleteDialogOpen,
    setDeleteDialogOpen,
    resolvedName,
    currentRole,
    canManage,
    isOwner,
    canDeleteWorkspace,
    updateMutation,
    deleteMutation,
    handleRenameSubmit,
  };
}

export function WorkspaceSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const {
    whoamiQuery,
    whoami,
    nameInput,
    setNameInput,
    createOpen,
    setCreateOpen,
    deleteDialogOpen,
    setDeleteDialogOpen,
    resolvedName,
    currentRole,
    canManage,
    isOwner,
    canDeleteWorkspace,
    updateMutation,
    deleteMutation,
    handleRenameSubmit,
  } = useWorkspaceSettingsController();

  if (whoamiQuery.isPending) {
    return (
      <div className="flex flex-col gap-6">
        <SettingsSectionHeader
          description={t("settings.sectionWorkspaceDesc")}
          title={t("settings.sectionWorkspaceLabel")}
        />
        <SettingsGroupSkeleton rows={2} showGroupHeader variant="account" />
      </div>
    );
  }

  if (whoamiQuery.isError || !whoami) {
    return (
      <div className="flex flex-col gap-6">
        <SettingsSectionHeader
          description={t("settings.sectionWorkspaceDesc")}
          title={t("settings.sectionWorkspaceLabel")}
        />
        <ViewLoadErrorCard
          description={t("settings.workspaceLoadFailedDesc")}
          onRetry={() => {
            void whoamiQuery.refetch();
          }}
          testId="workspace-settings-error"
          title={t("settings.workspaceLoadFailedTitle")}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        actions={
          whoami.principalKind === "user" ? (
            <Button onClick={() => setCreateOpen(true)} size="sm" type="button" variant="outline">
              <PlusIcon className="size-3.5" />
              <span>{t("settings.workspaceCreateNewAction")}</span>
            </Button>
          ) : undefined
        }
        description={t("settings.sectionWorkspaceDesc")}
        title={t("settings.sectionWorkspaceLabel")}
      />

      <WorkspaceGeneralCard
        canManage={canManage}
        currentRole={currentRole}
        highlighted={highlightedSettingId === "workspace-rename"}
        isPending={updateMutation.isPending}
        nameInput={nameInput}
        onNameChange={setNameInput}
        onSubmit={handleRenameSubmit}
        resolvedName={resolvedName}
        workspaceId={whoami.workspaceId}
      />

      <WorkspaceMembersCard
        currentRole={currentRole}
        currentUserId={whoami.userId}
        highlighted={highlightedSettingId === "workspace-members"}
        workspaceId={whoami.workspaceId}
      />

      <WorkspaceInvitationsCard
        currentRole={currentRole}
        highlighted={highlightedSettingId === "workspace-invitations"}
        workspaceId={whoami.workspaceId}
      />

      <WorkflowStatesPanel />

      {isOwner ? (
        <WorkspaceDangerZoneCard
          canDeleteWorkspace={canDeleteWorkspace}
          onRequestDelete={() => {
            if (canDeleteWorkspace) setDeleteDialogOpen(true);
          }}
        />
      ) : null}

      <CreateWorkspaceDialog onOpenChange={setCreateOpen} open={createOpen} />
      <WorkspaceDeleteDialog
        isPending={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate(whoami.workspaceId)}
        onOpenChange={setDeleteDialogOpen}
        open={deleteDialogOpen}
        workspaceName={resolvedName}
      />
    </div>
  );
}
