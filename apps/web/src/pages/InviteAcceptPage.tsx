import type { WorkspaceInvitationPreview, WorkspaceInvitationStatus } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError } from "@inkade/sdk";
import {
  useAcceptWorkspaceInvitationMutation,
  useInkadeBootstrap,
  useInkadeInvitationPreview,
  useInkadeWhoami,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
  Skeleton,
} from "@inkade/ui";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircleIcon,
  ClockIcon,
  CloseCircleIcon,
  MailIcon,
  UsersIcon,
} from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useState } from "react";
import { SignInView } from "../components/auth/SignInView.tsx";
import { formatTimestamp } from "../features/shell/dates.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { getWorkspaceRoleLabel } from "../features/shell/workspace-role-labels.ts";
import { setActiveWorkspaceId } from "../lib/api.ts";
import { WORKSPACE_INVITATION_STATUSES } from "@inkade/core";

export interface InviteAcceptPageProps {
  readonly token: string;
}

function resolveStatusBadge(
  status: WorkspaceInvitationStatus,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): {
  readonly label: string;
  readonly variant: "info" | "success" | "destructive" | "warning";
} {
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

function InviteLoadingCard(): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="flex min-h-svh items-center justify-center bg-background p-6"
      data-testid="invite-accept-loading"
    >
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{t("invite.pageTitle")}</CardTitle>
          <CardDescription>{t("invite.loading")}</CardDescription>
        </CardHeader>
        <CardPanel className="flex flex-col gap-3">
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-9 w-full" />
        </CardPanel>
      </Card>
    </div>
  );
}

function InviteInvalidCard({
  isTransient = false,
  onRetry,
  onGoWorkspace,
}: {
  readonly isTransient?: boolean | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onGoWorkspace: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="flex min-h-svh items-center justify-center bg-background p-6"
      data-testid="invite-accept-invalid"
    >
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertTriangleIcon className="size-4 text-destructive-text" />
            <span>{isTransient ? t("common.errorTitle") : t("invite.invalidTitle")}</span>
          </CardTitle>
          <CardDescription>
            {isTransient ? t("common.pleaseRetry") : t("invite.invalidDesc")}
          </CardDescription>
        </CardHeader>
        <CardPanel className="flex flex-wrap gap-2">
          {isTransient && onRetry ? (
            <Button data-testid="invite-retry-btn" onClick={onRetry} size="sm">
              {t("common.retry")}
            </Button>
          ) : null}
          <Button onClick={onGoWorkspace} size="sm" variant="outline">
            {t("invite.goToWorkspace")}
          </Button>
        </CardPanel>
      </Card>
    </div>
  );
}

interface InvitePreviewCardProps {
  readonly preview: WorkspaceInvitationPreview;
  readonly checkingAuth: boolean;
  readonly isSignedIn: boolean;
  readonly signedInLabel?: string | undefined;
  readonly accepting: boolean;
  readonly onAccept: () => void;
  readonly onSwitchAccount: () => void;
  readonly onGoWorkspace: () => void;
}

function InvitePreviewAction(props: InvitePreviewCardProps): React.ReactElement {
  const {
    preview,
    checkingAuth,
    isSignedIn,
    accepting,
    onAccept,
    onGoWorkspace,
  } = props;
  const { t } = useInkadeTranslation();
  if (preview.status !== WORKSPACE_INVITATION_STATUSES.byKey.Pending) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {preview.status === WORKSPACE_INVITATION_STATUSES.byKey.Accepted ? (
            <CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success" />
          ) : (
            <CloseCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive-text" />
          )}
          <span>{t("invite.unavailableHint")}</span>
        </div>
        <Button onClick={onGoWorkspace} size="sm" variant="outline">
          <span>{t("invite.goToWorkspace")}</span>
          <ArrowRightIcon className="size-3.5" />
        </Button>
      </div>
    );
  }
  if (checkingAuth) return <Skeleton className="h-9 w-full" />;
  if (isSignedIn) {
    return (
      <div className="flex flex-col gap-2">
        <Button
          data-testid="invite-accept-submit"
          disabled={accepting}
          loading={accepting}
          onClick={onAccept}
          type="button"
        >
          <span>{accepting ? t("invite.acceptingAction") : t("invite.acceptAction")}</span>
          <ArrowRightIcon className="size-4" />
        </Button>
        <Button
          data-testid="invite-switch-account"
          disabled={accepting}
          onClick={props.onSwitchAccount}
          size="xs"
          type="button"
          variant="ghost"
        >
          {t("invite.switchAccountAction")}
        </Button>
      </div>
    );
  }
  return (
    <p className="text-center text-xs text-muted-foreground" data-testid="invite-signin-prompt">
      {t("invite.signInPrompt")}
    </p>
  );
}

function InvitePreviewCard(props: InvitePreviewCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { preview } = props;
  const statusBadge = resolveStatusBadge(preview.status, t);

  return (
    <Card className="w-full max-w-md">
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <UsersIcon className="size-3.5 text-primary" />
            <span>{t("invite.invitedToWorkspace")}</span>
          </span>
          <Badge size="sm" variant={statusBadge.variant}>
            {statusBadge.label}
          </Badge>
        </div>
        <CardTitle className="text-xl">{preview.workspaceName}</CardTitle>
        <CardDescription className="font-mono text-xs">{preview.workspaceSlug}</CardDescription>
      </CardHeader>
      <CardPanel className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-2 rounded-lg border border-border/70 bg-muted/30 p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">{t("invite.roleLabel")}</span>
            <Badge size="sm" variant="secondary">
              {getWorkspaceRoleLabel(preview.role, t)}
            </Badge>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <MailIcon className="size-3" />
              <span>{t("invite.emailLabel")}</span>
            </span>
            <span className="truncate font-medium text-foreground">
              {preview.email || t("invite.anyEmail")}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <ClockIcon className="size-3" />
              <span>{t("invite.expiresLabel")}</span>
            </span>
            <span className="tabular-nums text-foreground">
              {formatTimestamp(preview.expiresAt, { variant: "local-full" })}
            </span>
          </div>
          {props.isSignedIn && props.signedInLabel ? (
            <div className="flex items-center justify-between gap-2 border-t border-[var(--inkade-divider)] pt-2">
              <span className="text-muted-foreground">{t("invite.currentAccountLabel")}</span>
              <span className="truncate font-medium text-foreground" data-testid="invite-current-account">
                {props.signedInLabel}
              </span>
            </div>
          ) : null}
        </div>
        <InvitePreviewAction {...props} />
      </CardPanel>
    </Card>
  );
}

export function InviteAcceptPage({ token }: InviteAcceptPageProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [switchingAccount, setSwitchingAccount] = useState(false);

  const previewQuery = useInkadeInvitationPreview(token);
  const bootstrapQuery = useInkadeBootstrap();
  const whoamiQuery = useInkadeWhoami();

  const acceptMutation = useAcceptWorkspaceInvitationMutation({
    onSuccess: (res) => {
      setActiveWorkspaceId(res.workspace.workspaceId, { forceReset: true });
      queryClient.clear();
      inkadeNotifier.success(t("invite.acceptedToast", { name: res.workspace.name }));
      void navigate({ to: "/daily" });
    },
    onError: (err) => {
      inkadeNotifier.error(t("invite.acceptFailed"), err);
    },
  });

  const goWorkspace = (): void => {
    void navigate({ to: "/daily" });
  };

  if (previewQuery.isPending) return <InviteLoadingCard />;
  const preview = previewQuery.data?.invitation;
  if (previewQuery.isError || !preview) {
    const isPermanentInvalid =
      previewQuery.error instanceof InkadeApiError &&
      (previewQuery.error.status === 404 || previewQuery.error.status === 410);
    return (
      <InviteInvalidCard
        isTransient={previewQuery.isError && !isPermanentInvalid}
        onGoWorkspace={goWorkspace}
        onRetry={() => void previewQuery.refetch()}
      />
    );
  }

  const isPending = preview.status === WORKSPACE_INVITATION_STATUSES.byKey.Pending;
  const isSignedIn = Boolean(whoamiQuery.data);
  const checkingAuth = whoamiQuery.isPending;
  const signedInLabel = whoamiQuery.data?.tokenName?.trim() || undefined;

  return (
    <div
      className="flex min-h-svh flex-col items-center justify-center gap-6 bg-background px-4 py-10 text-foreground"
      data-testid="invite-accept-page"
    >
      <InvitePreviewCard
        accepting={acceptMutation.isPending}
        checkingAuth={checkingAuth}
        isSignedIn={isSignedIn}
        onAccept={() => acceptMutation.mutate(token)}
        onGoWorkspace={goWorkspace}
        onSwitchAccount={() => setSwitchingAccount(true)}
        preview={preview}
        signedInLabel={signedInLabel}
      />

      {isPending && !checkingAuth && (!isSignedIn || switchingAccount) ? (
        <SignInView
          allowSignup={bootstrapQuery.data?.allowSignup ?? true}
          embedded
          onAuthenticated={() => {
            setSwitchingAccount(false);
            void whoamiQuery.refetch();
          }}
          preserveSessionOnRelogin={isSignedIn}
        />
      ) : null}
    </div>
  );
}
