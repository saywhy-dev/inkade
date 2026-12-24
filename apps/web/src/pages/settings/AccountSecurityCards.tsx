import { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError } from "@inkade/sdk";
import {
  useChangePasswordMutation,
  useInkadeAccountSessions,
  useRevokeAccountSessionMutation,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  InlineCallout,
  Input,
  SettingRow,
  SettingsGroup,
  Switch,
} from "@inkade/ui";
import { LockIcon, LogoutIcon, MonitorIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useSessionConnectivity } from "../../lib/session-connectivity-store.ts";
import { useSettingsSearchRegistry } from "./settings-search-context.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";

const CJK_CHAR_RE = /[\u3040-\u30FF\u3400-\u9FFF]/;

function getIdentityInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "I";
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const firstWordChar = Array.from(words[0] ?? "")[0] ?? "";
    const secondWordChar = Array.from(words[1] ?? "")[0] ?? "";
    return `${firstWordChar}${secondWordChar}`.toUpperCase();
  }
  const chars = Array.from(trimmed);
  const first = chars[0] ?? "I";
  if (CJK_CHAR_RE.test(first)) return first;
  return chars.slice(0, 2).join("").toUpperCase();
}

export function IdentityAvatar({ name }: { readonly name: string }): React.ReactElement {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-border/80 bg-muted text-[11px] font-semibold text-foreground"
      data-slot="identity-avatar"
    >
      {getIdentityInitials(name)}
    </span>
  );
}

export interface AccountChangePasswordCardProps {
  readonly highlighted?: boolean | undefined;
}

export function AccountChangePasswordCard({
  highlighted = false,
}: AccountChangePasswordCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [revokeOtherSessions, setRevokeOtherSessions] = useState(true);
  const [validationError, setValidationError] = useState<string | null>(null);

  const changePasswordMutation = useChangePasswordMutation({
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setValidationError(null);
      inkadeNotifier.success(t("settings.accountPasswordUpdatedToast"));
    },
    onError: (err) => {
      inkadeNotifier.error(t("settings.accountPasswordUpdateFailed"), err);
    },
  });

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!currentPassword) {
      setValidationError(t("validation.required"));
      return;
    }
    if (newPassword.length < 8) {
      setValidationError(t("validation.passwordMinLength", { min: 8 }));
      return;
    }
    if (newPassword !== confirmPassword) {
      setValidationError(t("settings.accountPasswordMismatch"));
      return;
    }
    setValidationError(null);
    changePasswordMutation.mutate({
      currentPassword,
      newPassword,
      revokeOtherSessions,
    });
  };

  return (
    <SettingsGroup
      description={t("settings.accountPasswordDesc")}
      title={t("settings.accountPasswordTitle")}
    >
      <SettingRow
        highlighted={highlighted}
        layout="vertical"
        settingId="account-password"
        title={
          <span className="inline-flex items-center gap-2">
            <LockIcon className="size-4 text-muted-foreground" />
            <span>{t("settings.accountPasswordTitle")}</span>
          </span>
        }
      >
        <form className="@container flex flex-col gap-3" onSubmit={handleSubmit}>
          <div className="grid grid-cols-1 gap-2.5 @[34rem]:grid-cols-3">
            <Input
              aria-label={t("settings.accountCurrentPasswordLabel")}
              autoComplete="current-password"
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder={t("settings.accountCurrentPasswordLabel")}
              size="sm"
              type="password"
              value={currentPassword}
            />
            <Input
              aria-label={t("settings.accountNewPasswordLabel")}
              autoComplete="new-password"
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t("settings.accountNewPasswordLabel")}
              size="sm"
              type="password"
              value={newPassword}
            />
            <Input
              aria-label={t("settings.accountConfirmPasswordLabel")}
              autoComplete="new-password"
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={t("settings.accountConfirmPasswordLabel")}
              size="sm"
              type="password"
              value={confirmPassword}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <Switch
                checked={revokeOtherSessions}
                onCheckedChange={setRevokeOtherSessions}
              />
              <span>{t("settings.accountRevokeOthersLabel")}</span>
            </label>

            <Button loading={changePasswordMutation.isPending} size="sm" type="submit">
              {t("settings.accountPasswordSubmit")}
            </Button>
          </div>

          {validationError ? (
            <InlineCallout role="alert" tone="danger">
              {validationError}
            </InlineCallout>
          ) : null}
        </form>
      </SettingRow>
    </SettingsGroup>
  );
}

export interface AccountSessionsCardProps {
  readonly highlighted?: boolean | undefined;
}

export function AccountSessionsCard({
  highlighted = false,
}: AccountSessionsCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const registry = useSettingsSearchRegistry();
  const connectivity = useSessionConnectivity();
  const [pendingRevokeSessionId, setPendingRevokeSessionId] = useState<string | null>(null);
  const sessionsQuery = useInkadeAccountSessions();
  const revokeMutation = useRevokeAccountSessionMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("settings.accountSessionRevokedToast"));
    },
    onError: (err) => {
      inkadeNotifier.error(t("settings.accountSessionRevokeFailed"), err);
    },
  });

  const isAuthUnavailable =
    connectivity.phase === "auth_expired" ||
    connectivity.phase === "auth_revoked" ||
    connectivity.phase === "offline_local";
  const isSessionsUnauthorized =
    sessionsQuery.error instanceof InkadeApiError && sessionsQuery.error.status === 401;
  const requireRelogin = isAuthUnavailable || isSessionsUnauthorized;
  const isSessionsError = sessionsQuery.isError && !requireRelogin;

  if (sessionsQuery.isPending && !requireRelogin) {
    return (
      <div
        className="rounded-[var(--radius-panel)]"
        data-highlighted={highlighted ? "true" : undefined}
        data-setting-id="account-sessions"
        ref={(el) => registry?.registerSettingAnchor("account-sessions", el)}
      >
        <SettingsGroupSkeleton rows={2} showGroupHeader variant="account" />
      </div>
    );
  }

  const sessions = sessionsQuery.data?.sessions ?? [];
  const pendingRevokeSession = pendingRevokeSessionId
    ? sessions.find((s) => s.id === pendingRevokeSessionId)
    : undefined;
  let pendingRevokeDescription = t("settings.accountSessionRevokeConfirmDesc");
  if (pendingRevokeSession) {
    const trimmedAgent = pendingRevokeSession.userAgent?.trim();
    pendingRevokeDescription = t("settings.accountSessionRevokeImpact", {
      device: trimmedAgent ? trimmedAgent : t("settings.accountSessionUnknownDevice"),
      ip: pendingRevokeSession.ipAddress ? pendingRevokeSession.ipAddress : "—",
    });
  }

  let sessionsContent: React.ReactNode;
  if (requireRelogin) {
    sessionsContent = (
      <div
        className="flex items-center gap-2.5 px-4 py-3 text-xs text-muted-foreground sm:px-5"
        data-testid="account-sessions-relogin-hint"
      >
        <MonitorIcon className="size-3.5 shrink-0 text-muted-foreground/70" />
        <span>{t("settings.sessionsRequireRelogin")}</span>
      </div>
    );
  } else if (isSessionsError) {
    sessionsContent = (
      <div
        className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 text-xs text-destructive-text sm:px-5"
        data-testid="account-sessions-error"
        role="alert"
      >
        <span>{t("common.errorTitle")}</span>
        <Button onClick={() => void sessionsQuery.refetch()} size="xs" type="button" variant="outline">
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (sessions.length === 0) {
    sessionsContent = (
      <div className="flex items-center gap-2.5 px-4 py-3 text-xs text-muted-foreground sm:px-5">
        <MonitorIcon className="size-3.5 shrink-0 text-muted-foreground/70" />
        <span>{t("settings.accountSessionsEmpty")}</span>
      </div>
    );
  } else {
    sessionsContent = sessions.map((session) => (
      <SettingRow
        badge={
          session.isCurrent ? (
            <Badge size="sm" variant="success">
              {t("settings.accountSessionCurrentBadge")}
            </Badge>
          ) : undefined
        }
        description={t("settings.accountSessionMeta", {
          ip: session.ipAddress ?? "—",
          created: formatTimestamp(session.createdAt, { variant: "short" }),
          expires: formatTimestamp(session.expiresAt, { variant: "short" }),
        })}
        key={session.id}
        title={
          <span className="inline-flex items-center gap-2">
            <MonitorIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">
              {session.userAgent?.trim() || t("settings.accountSessionUnknownDevice")}
            </span>
          </span>
        }
      >
        {!session.isCurrent ? (
          <Button
            disabled={revokeMutation.isPending}
            onClick={() => setPendingRevokeSessionId(session.id)}
            size="xs"
            type="button"
            variant="destructive-outline"
          >
            <LogoutIcon className="size-3.5" />
            <span>{t("settings.accountSessionRevokeAction")}</span>
          </Button>
        ) : null}
      </SettingRow>
    ));
  }

  return (
    <>
    <div
      className="rounded-[var(--radius-panel)]"
      data-highlighted={highlighted ? "true" : undefined}
      data-setting-id="account-sessions"
      ref={(el) => registry?.registerSettingAnchor("account-sessions", el)}
    >
      <SettingsGroup
        description={t("settings.accountSessionsDesc")}
        title={t("settings.accountSessionsTitle")}
      >
        {sessionsContent}
      </SettingsGroup>
    </div>
    <ConfirmActionDialog
      confirmLabel={t("settings.accountSessionRevokeAction")}
      description={pendingRevokeDescription}
      destructive
      onConfirm={() => {
        if (!pendingRevokeSessionId || revokeMutation.isPending) return;
        void revokeMutation
          .mutateAsync(pendingRevokeSessionId)
          .then(() => setPendingRevokeSessionId(null))
          .catch(() => undefined);
      }}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !revokeMutation.isPending) setPendingRevokeSessionId(null);
      }}
      open={pendingRevokeSessionId !== null}
      pending={revokeMutation.isPending}
      testId="account-session-revoke-confirm"
      title={t("settings.accountSessionRevokeConfirmTitle")}
    />
    </>
  );
}
