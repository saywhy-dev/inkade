import { useInkadeTranslation } from "@inkade/i18n";
import { isInkadeApiError } from "@inkade/sdk";
import { Badge, Button, InlineCallout } from "@inkade/ui";
import { LockIcon } from "@inkade/ui/icons";
import type React from "react";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";

export interface SettingsPanelStateShellProps {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly error?: unknown;
  readonly onRetry: () => void;
  readonly isEmpty?: boolean | undefined;
  readonly skeleton?: React.ReactNode | undefined;
  readonly emptyContent?: React.ReactNode | undefined;
  readonly emptyLabel?: string | undefined;
  readonly emptyIcon?: React.ReactNode | undefined;
  readonly emptyTestId?: string | undefined;
  readonly errorTitle?: string | undefined;
  readonly errorDescription?: string | undefined;
  readonly errorTestId?: string | undefined;
  /** Wrap error/empty notices with standard SettingsGroup horizontal row padding. Defaults to `true`. */
  readonly embedded?: boolean | undefined;
  readonly children: React.ReactNode;
}

export function SettingsPanelStateShell({
  isPending,
  isError,
  error,
  onRetry,
  isEmpty = false,
  skeleton,
  emptyContent,
  emptyLabel,
  emptyIcon,
  emptyTestId,
  errorTitle,
  errorDescription,
  errorTestId,
  embedded = true,
  children,
}: SettingsPanelStateShellProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (isPending) {
    return <>{skeleton ?? <SettingsGroupSkeleton rows={3} variant="account" />}</>;
  }

  if (isError) {
    const isForbidden = isInkadeApiError(error) && error.status === 403;
    const resolvedDesc =
      errorDescription ??
      (isForbidden ? t("settings.panelForbiddenDesc") : t("settings.panelLoadFailedDesc"));
    const callout = (
      <InlineCallout
        actions={
          <Button onClick={onRetry} size="sm" type="button" variant="outline">
            {t("common.retry")}
          </Button>
        }
        role="alert"
        surface="embedded"
        testId={errorTestId}
        title={errorTitle ?? t("settings.panelLoadFailedTitle")}
        tone="danger"
      >
        {resolvedDesc}
      </InlineCallout>
    );
    return embedded ? <div className="px-4 py-3 sm:px-5">{callout}</div> : callout;
  }

  if (isEmpty) {
    if (emptyContent) return <>{emptyContent}</>;
    return (
      <div
        className="flex items-center gap-2.5 px-4 py-3 text-xs text-muted-foreground sm:px-5"
        data-testid={emptyTestId}
      >
        {emptyIcon}
        <span>{emptyLabel ?? t("common.none")}</span>
      </div>
    );
  }

  return <>{children}</>;
}

export function SettingsReadOnlyNotice({
  message,
  isTokenPrincipal = false,
  testId,
}: {
  readonly message?: string | undefined;
  readonly isTokenPrincipal?: boolean | undefined;
  readonly testId?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="flex items-center gap-2.5 px-4 py-3 text-xs text-muted-foreground sm:px-5"
      data-testid={testId}
    >
      {isTokenPrincipal ? (
        <Badge size="sm" variant="outline">
          {t("settings.principalToken")}
        </Badge>
      ) : (
        <LockIcon className="size-3.5 shrink-0 text-muted-foreground/75" />
      )}
      <span>{message ?? t("settings.panelReadOnlyHint")}</span>
    </div>
  );
}
