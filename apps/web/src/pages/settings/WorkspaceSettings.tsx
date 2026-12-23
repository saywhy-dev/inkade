import { resolveSessionCapabilities, type WorkspaceRole } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useDeleteWorkspaceMutation,
  useInkadeWorkspaceMembers,
  useInkadeWorkspaces,
  useSessionCapabilities,
  useUpdateWorkspaceMutation,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  DangerZone,
  Input,
  SettingRow,
  SettingsDisclosure,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { PlusIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useState } from "react";
import { CreateWorkspaceDialog } from "../../components/CreateWorkspaceDialog.tsx";
import { ViewLoadErrorCard } from "../../features/shell/ViewLoadErrorCard.tsx";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getWorkspaceRoleLabel } from "../../features/shell/workspace-role-labels.ts";
import { setActiveWorkspaceId } from "../../lib/api.ts";
import {
  useHighlightedSettingId,
  useSettingsDisclosureAutoExpand,
} from "./settings-search-context.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";
import { WorkflowStatesPanel } from "./WorkflowStatesPanel.tsx";
import { WorkspaceInvitationsCard } from "./WorkspaceInvitationsCard.tsx";
import { WorkspaceMembersCard } from "./WorkspaceMembersCard.tsx";

const TEAM_SETTING_IDS = ["workspace-members", "workspace-invitations"] as const;

interface WorkspaceGeneralCardProps {
  readonly workspaceId: string;
  readonly currentRole: WorkspaceRole;
  readonly canManage: boolean;
  readonly isTokenPrincipal?: boolean | undefined;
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
  isTokenPrincipal = false,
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
            {isTokenPrincipal ? (
              <Badge data-testid="workspace-token-principal-badge" size="sm" variant="outline">
                {t("settings.principalToken")}
              </Badge>
            ) : null}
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
  const sessionCaps = useSessionCapabilities();
  const whoamiQuery = sessionCaps.whoamiQuery;
  const whoami = sessionCaps.whoami;
  const workspacesQuery = useInkadeWorkspaces({
    enabled: sessionCaps.isUserPrincipal,
  });

  const [nameDraft, setNameDraft] = useState<{
    readonly workspaceId: string;
    readonly baseName: string;
    readonly value: string;
  } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const workspaces = workspacesQuery.data?.workspaces ?? whoami?.workspaces ?? [];
  const capabilities = whoami
    ? resolveSessionCapabilities({
        ...whoami,
        workspaces,
      })
    : sessionCaps.capabilities;
  const activeWorkspace = workspaces.find((ws) => ws.workspaceId === whoami?.workspaceId);
  const resolvedName = activeWorkspace?.name ?? "";
  const activeWorkspaceId = whoami?.workspaceId ?? "";
  const nameInput =
    nameDraft &&
    nameDraft.workspaceId === activeWorkspaceId &&
    nameDraft.baseName === resolvedName
      ? nameDraft.value
      : resolvedName;
  const setNameInput = (value: string): void => {
    setNameDraft({ workspaceId: activeWorkspaceId, baseName: resolvedName, value });
  };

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
    if (!whoami || !capabilities.canRenameWorkspace) return;
    const trimmed = nameInput.trim();
    if (!trimmed || trimmed === resolvedName) return;
    updateMutation.mutate({ workspaceId: whoami.workspaceId, input: { name: trimmed } });
  };

  return {
    whoamiQuery,
    whoami,
    capabilities,
    nameInput,
    setNameInput,
    createOpen,
    setCreateOpen,
    deleteDialogOpen,
    setDeleteDialogOpen,
    resolvedName,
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
    capabilities,
    nameInput,
    setNameInput,
    createOpen,
    setCreateOpen,
    deleteDialogOpen,
    setDeleteDialogOpen,
    resolvedName,
    updateMutation,
    deleteMutation,
    handleRenameSubmit,
  } = useWorkspaceSettingsController();

  const workspaceIdForMembers = whoami ? whoami.workspaceId : undefined;
  const membersQuery = useInkadeWorkspaceMembers(workspaceIdForMembers, {
    enabled: Boolean(whoami?.workspaceId) && !capabilities.isTokenPrincipal,
  });
  const membersList = membersQuery.data?.members;
  const memberCount = membersList ? membersList.length : 0;
  const membersPending = !capabilities.isTokenPrincipal && membersQuery.isPending;
  const membersError = !capabilities.isTokenPrincipal && membersQuery.isError;
  let membersDisclosureBadge = t("settings.workspaceMembersTitle");
  if (membersPending) {
    membersDisclosureBadge = t("common.loading");
  } else if (membersQuery.isSuccess && memberCount > 0) {
    membersDisclosureBadge = t("settings.workspaceMembersCountBadge", { count: memberCount });
  }
  let membersDisclosureDescription = t("settings.workspaceMembersDesc");
  if (membersPending) {
    membersDisclosureDescription = t("settings.workspaceMembersLoadingHint");
  } else if (membersError) {
    membersDisclosureDescription = t("settings.workspaceMembersLoadFailedHint");
  } else if (!capabilities.isTokenPrincipal && membersQuery.isSuccess && memberCount <= 1) {
    membersDisclosureDescription = t("settings.workspaceMembersSoloHint");
  }
  const [teamOpenOverride, setTeamOpenOverride] = useState<boolean | null>(null);
  const handleAutoExpandTeam = useCallback(() => setTeamOpenOverride(true), []);
  useSettingsDisclosureAutoExpand(TEAM_SETTING_IDS, handleAutoExpandTeam);
  const teamOpen = teamOpenOverride !== null ? teamOpenOverride : memberCount > 1;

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
          capabilities.canCreateWorkspace ? (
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
        canManage={capabilities.canRenameWorkspace}
        currentRole={capabilities.effectiveWorkspaceRole}
        highlighted={highlightedSettingId === "workspace-rename"}
        isPending={updateMutation.isPending}
        isTokenPrincipal={capabilities.isTokenPrincipal}
        nameInput={nameInput}
        onNameChange={setNameInput}
        onSubmit={handleRenameSubmit}
        resolvedName={resolvedName}
        workspaceId={whoami.workspaceId}
      />

      <p className="-mt-3 text-xs text-muted-foreground" data-testid="workspace-workflow-first-hint">
        {t("settings.workspaceWorkflowFirstHint")}
      </p>

      <WorkflowStatesPanel />

      <SettingsDisclosure
        badge={
          <Badge className="tabular-nums" size="sm" variant="secondary">
            {membersDisclosureBadge}
          </Badge>
        }
        description={membersDisclosureDescription}
        onOpenChange={setTeamOpenOverride}
        open={teamOpen}
        settingId="workspace-team-disclosure"
        title={t("settings.workspaceMembersToggleTitle")}
      >
        <div className="flex flex-col gap-4 p-3 sm:p-4">
          <WorkspaceMembersCard
            canManageMembers={capabilities.canManageMembers}
            currentRole={capabilities.effectiveWorkspaceRole}
            currentUserId={whoami.userId}
            highlighted={highlightedSettingId === "workspace-members"}
            isTokenPrincipal={capabilities.isTokenPrincipal}
            workspaceId={whoami.workspaceId}
          />

          <WorkspaceInvitationsCard
            canManageInvitations={capabilities.canManageInvitations}
            currentRole={capabilities.effectiveWorkspaceRole}
            highlighted={highlightedSettingId === "workspace-invitations"}
            isTokenPrincipal={capabilities.isTokenPrincipal}
            workspaceId={whoami.workspaceId}
          />
        </div>
      </SettingsDisclosure>

      {capabilities.isWorkspaceOwner ? (
        <WorkspaceDangerZoneCard
          canDeleteWorkspace={capabilities.canDeleteWorkspace}
          onRequestDelete={() => {
            if (capabilities.canDeleteWorkspace) setDeleteDialogOpen(true);
          }}
        />
      ) : null}

      <CreateWorkspaceDialog onOpenChange={setCreateOpen} open={createOpen} />
      <WorkspaceDeleteDialog
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          if (capabilities.canDeleteWorkspace) {
            deleteMutation.mutate(whoami.workspaceId);
          }
        }}
        onOpenChange={setDeleteDialogOpen}
        open={deleteDialogOpen}
        workspaceName={resolvedName}
      />
    </div>
  );
}
