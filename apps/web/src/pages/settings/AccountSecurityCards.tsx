import { useInkadeTranslation } from "@inkade/i18n";
import {
  useChangePasswordMutation,
  useInkadeAccountSessions,
  useRevokeAccountSessionMutation,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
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
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";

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
        <form className="flex flex-col gap-3" onSubmit={handleSubmit}>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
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
            <p className="text-xs text-destructive-text" role="alert">
              {validationError}
            </p>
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
  const sessionsQuery = useInkadeAccountSessions();
  const revokeMutation = useRevokeAccountSessionMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("settings.accountSessionRevokedToast"));
    },
    onError: (err) => {
      inkadeNotifier.error(t("settings.accountSessionRevokeFailed"), err);
    },
  });

  if (sessionsQuery.isPending) {
    return <SettingsGroupSkeleton rows={2} showGroupHeader variant="account" />;
  }

  const sessions = sessionsQuery.data?.sessions ?? [];

  return (
    <SettingsGroup
      description={t("settings.accountSessionsDesc")}
      title={t("settings.accountSessionsTitle")}
    >
      {sessions.length === 0 ? (
        <div className="flex items-center gap-2.5 px-4 py-3 text-xs text-muted-foreground sm:px-5">
          <MonitorIcon className="size-4 shrink-0 text-muted-foreground/70" />
          <span>{t("settings.accountSessionsEmpty")}</span>
        </div>
      ) : (
        sessions.map((session, index) => (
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
            highlighted={highlighted && index === 0}
            key={session.id}
            settingId={index === 0 ? "account-sessions" : undefined}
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
                onClick={() => revokeMutation.mutate(session.id)}
                size="xs"
                type="button"
                variant="destructive-outline"
              >
                <LogoutIcon className="size-3.5" />
                <span>{t("settings.accountSessionRevokeAction")}</span>
              </Button>
            ) : null}
          </SettingRow>
        ))
      )}
    </SettingsGroup>
  );
}
