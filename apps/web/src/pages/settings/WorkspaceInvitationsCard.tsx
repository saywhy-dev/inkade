import {
  WORKSPACE_INVITATION_STATUSES,
  WORKSPACE_ROLES,
  type WorkspaceId,
  type WorkspaceInvitation,
  type WorkspaceInvitationStatus,
  type WorkspaceRole,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCreateWorkspaceInvitationMutation,
  useInkadeWorkspaceInvitations,
  useRevokeWorkspaceInvitationMutation,
  useSessionCapabilities,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  CopyButton,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SettingsGroup,
} from "@inkade/ui";
import { Link2Icon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { usePendingConfirm } from "../../lib/use-pending-confirm.ts";
import {
  buildWorkspaceInviteUrl,
  getWorkspaceRoleLabel,
} from "../../features/shell/workspace-role-labels.ts";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "./SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";

const EXPIRY_DAY_OPTIONS = [1, 3, 7, 14, 30] as const;

export interface WorkspaceInvitationsCardProps {
  readonly workspaceId: WorkspaceId;
  readonly currentRole: WorkspaceRole;
  readonly canManageInvitations?: boolean | undefined;
  readonly isTokenPrincipal?: boolean | undefined;
  readonly highlighted?: boolean | undefined;
}

function resolveInvitationStatus(inv: WorkspaceInvitation): WorkspaceInvitationStatus {
  if (inv.revokedAt) return WORKSPACE_INVITATION_STATUSES.byKey.Revoked;
  if (inv.acceptedAt) return WORKSPACE_INVITATION_STATUSES.byKey.Accepted;
  if (Date.parse(inv.expiresAt) <= Date.now()) return WORKSPACE_INVITATION_STATUSES.byKey.Expired;
  return WORKSPACE_INVITATION_STATUSES.byKey.Pending;
}

function getStatusBadgeProps(
  status: WorkspaceInvitationStatus,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): { readonly label: string; readonly variant: "info" | "success" | "destructive" | "warning" } {
  switch (status) {
    case WORKSPACE_INVITATION_STATUSES.byKey.Pending:
      return { label: t("invite.statusPending"), variant: "info" };
    case WORKSPACE_INVITATION_STATUSES.byKey.Accepted:
      return { label: t("invite.statusAccepted"), variant: "success" };
    case WORKSPACE_INVITATION_STATUSES.byKey.Revoked:
      return { label: t("invite.statusRevoked"), variant: "destructive" };
    case WORKSPACE_INVITATION_STATUSES.byKey.Expired:
      return { label: t("invite.statusExpired"), variant: "warning" };
  }
}

interface InvitationCreateRowProps {
  readonly email: string;
  readonly role: WorkspaceRole;
  readonly expiresInDays: number;
  readonly selectableRoles: readonly WorkspaceRole[];
  readonly latestInviteUrl: string | null;
  readonly highlighted: boolean;
  readonly isPending: boolean;
  readonly onEmailChange: (value: string) => void;
  readonly onRoleChange: (value: WorkspaceRole) => void;
  readonly onExpiryChange: (days: number) => void;
  readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
}

function InvitationCreateRow({
  email,
  role,
  expiresInDays,
  selectableRoles,
  latestInviteUrl,
  highlighted,
  isPending,
  onEmailChange,
  onRoleChange,
  onExpiryChange,
  onSubmit,
}: InvitationCreateRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingRow
      highlighted={highlighted}
      layout="vertical"
      settingId="workspace-invitations"
      title={t("settings.workspaceInviteCreateAction")}
    >
      <form className="grid grid-cols-1 gap-2.5 sm:grid-cols-12" onSubmit={onSubmit}>
        <div className="sm:col-span-12">
          <Input
            aria-label={t("settings.workspaceInviteEmailLabel")}
            onChange={(e) => onEmailChange(e.target.value)}
            placeholder={t("settings.workspaceInviteEmailPlaceholder")}
            size="sm"
            type="email"
            value={email}
          />
        </div>
        <div className="sm:col-span-4">
          <Select
            onValueChange={(val) => {
              if (val) onRoleChange(val);
            }}
            value={role}
          >
            <SelectTrigger aria-label={t("settings.workspaceInviteRoleLabel")} className="w-full text-xs" size="sm">
              <SelectValue>{getWorkspaceRoleLabel(role, t)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {selectableRoles.map((item) => (
                <SelectItem key={item} value={item}>
                  {getWorkspaceRoleLabel(item, t)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <div className="sm:col-span-3">
          <Select
            onValueChange={(val) => {
              if (val) onExpiryChange(Number(val));
            }}
            value={String(expiresInDays)}
          >
            <SelectTrigger aria-label={t("settings.workspaceInviteExpiryLabel")} className="w-full text-xs" size="sm">
              <SelectValue>{t("common.daysShort", { count: expiresInDays })}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {EXPIRY_DAY_OPTIONS.map((days) => (
                <SelectItem key={days} value={String(days)}>
                  {t("common.daysShort", { count: days })}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <div className="flex justify-end sm:col-span-5">
          <Button loading={isPending} size="sm" type="submit">
            <Link2Icon className="size-3.5" />
            <span>{t("settings.workspaceInviteCreateAction")}</span>
          </Button>
        </div>
      </form>
      {latestInviteUrl ? (
        <div
          className="flex flex-col gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3"
          data-testid="workspace-latest-invite-link"
        >
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
            <span>{t("settings.workspaceInviteLatestLink")}</span>
            <CopyButton
              copiedLabel={t("settings.workspaceInviteCopied")}
              label={t("settings.workspaceInviteCopyLink")}
              showLabel
              size="xs"
              value={latestInviteUrl}
              variant="outline"
            />
          </div>
          <code className="break-all rounded bg-background/80 px-2 py-1 font-mono text-[11px] text-foreground">
            {latestInviteUrl}
          </code>
        </div>
      ) : null}
    </SettingRow>
  );
}

function InvitationListItem({
  invitation,
  revokePending,
  onRevoke,
}: {
  readonly invitation: WorkspaceInvitation;
  readonly revokePending: boolean;
  readonly onRevoke: (invitationId: WorkspaceInvitation["id"]) => Promise<unknown> | void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const revokeConfirm = usePendingConfirm<WorkspaceInvitation["id"]>(onRevoke, {
    externalPending: revokePending,
  });
  const status = resolveInvitationStatus(invitation);
  const badge = getStatusBadgeProps(status, t);
  return (
    <>
    <SettingRow
      badge={
        <Badge size="sm" variant={badge.variant}>
          {badge.label}
        </Badge>
      }
      description={t("settings.workspaceInviteMeta", {
        role: getWorkspaceRoleLabel(invitation.role, t),
        expires: formatTimestamp(invitation.expiresAt, { variant: "short" }),
      })}
      title={invitation.email || t("settings.workspaceInviteAnyEmail")}
    >
      {status === WORKSPACE_INVITATION_STATUSES.byKey.Pending ? (
        <Button
          disabled={revokeConfirm.pending}
          onClick={() => revokeConfirm.requestOpen(invitation.id)}
          size="xs"
          type="button"
          variant="destructive-outline"
        >
          <TrashIcon className="size-3.5" />
          <span>{t("settings.workspaceInviteRevokeAction")}</span>
        </Button>
      ) : null}
    </SettingRow>
    <ConfirmActionDialog
      confirmLabel={t("settings.workspaceInviteRevokeAction")}
      description={t("settings.workspaceInviteRevokeConfirmDesc")}
      destructive
      onConfirm={revokeConfirm.confirm}
      onOpenChange={revokeConfirm.handleOpenChange}
      open={revokeConfirm.open}
      pending={revokeConfirm.pending}
      testId="workspace-invite-revoke-confirm"
      title={t("settings.workspaceInviteRevokeConfirmTitle")}
    />
    </>
  );
}

export function WorkspaceInvitationsCard({
  workspaceId,
  currentRole,
  canManageInvitations,
  isTokenPrincipal = false,
  highlighted = false,
}: WorkspaceInvitationsCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sessionCaps = useSessionCapabilities();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("editor");
  const [expiresInDays, setExpiresInDays] = useState<number>(7);
  const [latestInviteUrl, setLatestInviteUrl] = useState<string | null>(null);

  const effectiveIsTokenPrincipal = isTokenPrincipal || sessionCaps.isTokenPrincipal;
  const canManage =
    !effectiveIsTokenPrincipal &&
    sessionCaps.canManageWorkspaceAsUser &&
    (canManageInvitations ?? true);
  const invitationsQuery = useInkadeWorkspaceInvitations(workspaceId, { enabled: canManage });

  const createMutation = useCreateWorkspaceInvitationMutation({
    onSuccess: (res) => {
      setLatestInviteUrl(buildWorkspaceInviteUrl(res.inviteToken));
      setEmail("");
      inkadeNotifier.success(t("settings.workspaceInviteCreatedToast"));
    },
    onError: (err) => {
      inkadeNotifier.error(t("settings.workspaceInviteCreateFailed"), err);
    },
  });

  const revokeMutation = useRevokeWorkspaceInvitationMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("settings.workspaceInviteRevokedToast"));
    },
    onError: (err) => {
      inkadeNotifier.error(t("settings.workspaceInviteRevokeFailed"), err);
    },
  });

  if (!canManage) {
    return (
      <SettingsGroup
        description={t("settings.workspaceInvitationsDesc")}
        title={t("settings.workspaceInvitationsTitle")}
      >
        <SettingsReadOnlyNotice
          isTokenPrincipal={effectiveIsTokenPrincipal}
          message={t("settings.workspaceAdminOnlyHint")}
          testId="workspace-invitations-readonly-hint"
        />
      </SettingsGroup>
    );
  }

  const invitations = invitationsQuery.data?.invitations ?? [];
  const selectableRoles =
    currentRole === WORKSPACE_ROLES.byKey.Owner
      ? WORKSPACE_ROLES.values
      : WORKSPACE_ROLES.values.filter((item) => item !== WORKSPACE_ROLES.byKey.Owner);

  const handleCreate = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const cleanEmail = email.trim();
    createMutation.mutate({
      workspaceId,
      input: {
        ...(cleanEmail ? { email: cleanEmail } : {}),
        role,
        expiresInDays,
      },
    });
  };

  return (
    <SettingsGroup
      description={t("settings.workspaceInvitationsDesc")}
      title={t("settings.workspaceInvitationsTitle")}
    >
      <SettingsPanelStateShell
        emptyContent={
          <>
            <InvitationCreateRow
              email={email}
              expiresInDays={expiresInDays}
              highlighted={highlighted}
              isPending={createMutation.isPending}
              latestInviteUrl={latestInviteUrl}
              onEmailChange={setEmail}
              onExpiryChange={setExpiresInDays}
              onRoleChange={setRole}
              onSubmit={handleCreate}
              role={role}
              selectableRoles={selectableRoles}
            />
            <div
              className="flex items-center gap-2.5 px-4 py-3 text-xs text-muted-foreground sm:px-5"
              data-testid="workspace-invites-empty"
            >
              <Link2Icon className="size-3.5 shrink-0 text-muted-foreground/70" />
              <span>{t("settings.workspaceInvitesEmpty")}</span>
            </div>
          </>
        }
        error={invitationsQuery.error}
        errorDescription={t("settings.workspaceLoadFailedDesc")}
        errorTestId="workspace-invitations-error"
        errorTitle={t("settings.workspaceLoadFailedTitle")}
        isEmpty={invitations.length === 0}
        isError={invitationsQuery.isError}
        isPending={invitationsQuery.isPending}
        onRetry={() => {
          void invitationsQuery.refetch();
        }}
        skeleton={<SettingsGroupSkeleton rows={2} variant="account" />}
      >
        <InvitationCreateRow
          email={email}
          expiresInDays={expiresInDays}
          highlighted={highlighted}
          isPending={createMutation.isPending}
          latestInviteUrl={latestInviteUrl}
          onEmailChange={setEmail}
          onExpiryChange={setExpiresInDays}
          onRoleChange={setRole}
          onSubmit={handleCreate}
          role={role}
          selectableRoles={selectableRoles}
        />
        {invitations.map((inv) => (
          <InvitationListItem
            invitation={inv}
            key={inv.id}
            onRevoke={(invitationId) => revokeMutation.mutateAsync({ workspaceId, invitationId })}
            revokePending={revokeMutation.isPending}
          />
        ))}
      </SettingsPanelStateShell>
    </SettingsGroup>
  );
}
