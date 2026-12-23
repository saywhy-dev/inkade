import {
  WORKSPACE_ROLES,
  type UserId,
  type WorkspaceId,
  type WorkspaceMember,
  type WorkspaceRole,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeWorkspaceMembers,
  useRemoveWorkspaceMemberMutation,
  useSessionCapabilities,
  useUpdateWorkspaceMemberRoleMutation,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SettingsGroup,
} from "@inkade/ui";
import { TrashIcon, UsersIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getWorkspaceRoleLabel } from "../../features/shell/workspace-role-labels.ts";
import { IdentityAvatar } from "./AccountSecurityCards.tsx";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "./SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";

export interface WorkspaceMembersCardProps {
  readonly workspaceId: WorkspaceId;
  readonly currentUserId: UserId | null;
  readonly currentRole: WorkspaceRole;
  readonly canManageMembers?: boolean | undefined;
  readonly isTokenPrincipal?: boolean | undefined;
  readonly highlighted?: boolean | undefined;
}

function canEditMemberRole(
  actorRole: WorkspaceRole,
  target: WorkspaceMember,
  currentUserId: UserId | null,
): boolean {
  if (actorRole !== WORKSPACE_ROLES.byKey.Owner && actorRole !== WORKSPACE_ROLES.byKey.Admin) return false;
  if (target.userId === currentUserId) return false;
  if (target.role === WORKSPACE_ROLES.byKey.Owner && actorRole !== WORKSPACE_ROLES.byKey.Owner) return false;
  return true;
}

function getAssignableRoles(actorRole: WorkspaceRole): readonly WorkspaceRole[] {
  return actorRole === WORKSPACE_ROLES.byKey.Owner
    ? WORKSPACE_ROLES.values
    : WORKSPACE_ROLES.values.filter((role) => role !== WORKSPACE_ROLES.byKey.Owner);
}

interface WorkspaceMemberRowProps {
  readonly member: WorkspaceMember;
  readonly isFirst: boolean;
  readonly isSelf: boolean;
  readonly editable: boolean;
  readonly highlighted: boolean;
  readonly assignableRoles: readonly WorkspaceRole[];
  readonly removePending: boolean;
  readonly onRoleChange: (userId: UserId, nextRole: WorkspaceRole) => void;
  readonly onRequestRemove: (member: WorkspaceMember) => void;
}

function WorkspaceMemberRow({
  member,
  isFirst,
  isSelf,
  editable,
  highlighted,
  assignableRoles,
  removePending,
  onRoleChange,
  onRequestRemove,
}: WorkspaceMemberRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const displayName =
    member.name?.trim() || member.email?.trim() || t("settings.localOwnerFallbackName");
  const displayEmail = member.email?.trim() || undefined;
  return (
    <SettingRow
      badge={
        isSelf ? (
          <Badge size="sm" variant="info">
            {t("settings.workspaceCurrentUserBadge")}
          </Badge>
        ) : undefined
      }
      description={displayEmail}
      highlighted={highlighted && isFirst}
      settingId={isFirst ? "workspace-members" : undefined}
      title={
        <span className="inline-flex min-w-0 items-center gap-2.5">
          <IdentityAvatar name={displayName} />
          <span className="truncate">{displayName}</span>
        </span>
      }
    >
      <div className="flex shrink-0 items-center gap-2">
        {editable ? (
          <Select
            onValueChange={(nextRole) => {
              if (!nextRole || nextRole === member.role) return;
              onRoleChange(member.userId, nextRole);
            }}
            value={member.role}
          >
            <SelectTrigger className="w-28 text-xs" size="sm">
              <SelectValue>{getWorkspaceRoleLabel(member.role, t)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {assignableRoles.map((role) => (
                <SelectItem key={role} value={role}>
                  {getWorkspaceRoleLabel(role, t)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : (
          <Badge size="sm" variant="secondary">
            {getWorkspaceRoleLabel(member.role, t)}
          </Badge>
        )}
        {editable ? (
          <Button
            aria-label={t("settings.workspaceRemoveMemberTitle")}
            disabled={removePending}
            onClick={() => onRequestRemove(member)}
            size="icon-sm"
            title={t("common.remove")}
            variant="ghost"
          >
            <TrashIcon className="size-3.5 text-destructive-text" />
          </Button>
        ) : null}
      </div>
    </SettingRow>
  );
}

export function WorkspaceMembersCard({
  workspaceId,
  currentUserId,
  currentRole,
  canManageMembers,
  isTokenPrincipal = false,
  highlighted = false,
}: WorkspaceMembersCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sessionCaps = useSessionCapabilities();
  const [pendingRemove, setPendingRemove] = useState<WorkspaceMember | null>(null);

  const effectiveIsTokenPrincipal = isTokenPrincipal || sessionCaps.isTokenPrincipal;
  const canReadMembers = !effectiveIsTokenPrincipal;
  const allowManage =
    !effectiveIsTokenPrincipal &&
    sessionCaps.canManageWorkspaceAsUser &&
    (canManageMembers ?? true);
  const membersQuery = useInkadeWorkspaceMembers(workspaceId, { enabled: canReadMembers });
  const updateRoleMutation = useUpdateWorkspaceMemberRoleMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("settings.workspaceMemberRoleUpdated"));
    },
    onError: (err) => {
      inkadeNotifier.error(t("settings.workspaceMemberRoleFailed"), err);
    },
  });
  const removeMutation = useRemoveWorkspaceMemberMutation({
    onSuccess: () => {
      setPendingRemove(null);
      inkadeNotifier.success(t("settings.workspaceMemberRemoved"));
    },
    onError: (err) => {
      inkadeNotifier.error(t("settings.workspaceMemberRemoveFailed"), err);
    },
  });

  const members = membersQuery.data?.members ?? [];
  const assignableRoles = getAssignableRoles(currentRole);

  if (effectiveIsTokenPrincipal) {
    return (
      <SettingsGroup
        description={t("settings.workspaceMembersDesc")}
        title={t("settings.workspaceMembersTitle")}
      >
        <SettingsReadOnlyNotice
          isTokenPrincipal
          message={t("settings.workspaceAdminOnlyHint")}
          testId="workspace-members-token-hint"
        />
      </SettingsGroup>
    );
  }

  return (
    <>
      <SettingsGroup
        description={t("settings.workspaceMembersDesc")}
        title={t("settings.workspaceMembersTitle")}
      >
        {!allowManage && !membersQuery.isPending && !membersQuery.isError ? (
          <SettingsReadOnlyNotice
            message={t("settings.workspaceAdminOnlyHint")}
            testId="workspace-members-readonly-hint"
          />
        ) : null}
        <SettingsPanelStateShell
          emptyIcon={<UsersIcon className="size-4 shrink-0 text-muted-foreground/70" />}
          emptyLabel={t("settings.workspaceMembersEmpty")}
          emptyTestId="workspace-members-empty"
          error={membersQuery.error}
          errorDescription={t("settings.workspaceLoadFailedDesc")}
          errorTestId="workspace-members-error"
          errorTitle={t("settings.workspaceLoadFailedTitle")}
          isEmpty={members.length === 0}
          isError={membersQuery.isError}
          isPending={membersQuery.isPending}
          onRetry={() => {
            void membersQuery.refetch();
          }}
          skeleton={<SettingsGroupSkeleton rows={2} variant="account" />}
        >
          {members.map((member, index) => (
            <WorkspaceMemberRow
              assignableRoles={assignableRoles}
              editable={allowManage && canEditMemberRole(currentRole, member, currentUserId)}
              highlighted={highlighted}
              isFirst={index === 0}
              isSelf={member.userId === currentUserId}
              key={member.userId}
              member={member}
              onRequestRemove={setPendingRemove}
              onRoleChange={(userId, role) =>
                updateRoleMutation.mutate({ workspaceId, userId, role })
              }
              removePending={removeMutation.isPending}
            />
          ))}
        </SettingsPanelStateShell>
      </SettingsGroup>

      <ConfirmActionDialog
        confirmLabel={t("common.remove")}
        description={t("settings.workspaceRemoveMemberDesc", {
          name:
            pendingRemove?.name?.trim() ||
            pendingRemove?.email?.trim() ||
            t("settings.localOwnerFallbackName"),
        })}
        destructive
        onConfirm={() => {
          if (!pendingRemove) return;
          removeMutation.mutate({ workspaceId, userId: pendingRemove.userId });
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !removeMutation.isPending) {
            setPendingRemove(null);
          }
        }}
        open={pendingRemove !== null}
        pending={removeMutation.isPending}
        testId="workspace-member-remove-confirm"
        title={t("settings.workspaceRemoveMemberTitle")}
      />
    </>
  );
}
