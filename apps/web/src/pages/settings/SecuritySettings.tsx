import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeArtifactRuntimeConfig } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  InlineCallout,
  KeyValueGrid,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
  Skeleton,
} from "@inkade/ui";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { LockIcon } from "@solar-icons/react/linear/lock";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { ShieldCheckIcon } from "@solar-icons/react/linear/shield-check";
import { ShieldWarningIcon } from "@solar-icons/react/linear/shield-warning";
import type React from "react";
import { useHighlightedSettingId } from "./settings-search-context.tsx";

export function SecuritySettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const runtimeQuery = useInkadeArtifactRuntimeConfig();
  const status = runtimeQuery.data;

  const isSameSite = status?.sameSite === true || status?.mode === "same_site";

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        actions={
          <Button
            disabled={runtimeQuery.isFetching}
            onClick={() => void runtimeQuery.refetch()}
            size="xs"
            type="button"
            variant="outline"
          >
            <RefreshIcon className={runtimeQuery.isFetching ? "animate-spin" : undefined} />
            {t("inkadeArtifact.refreshAction")}
          </Button>
        }
        description={t("settings.securityPageSubtitle")}
        title={t("settings.securityPageTitle")}
      />

      {runtimeQuery.isPending ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-28 w-full rounded-[var(--radius-panel)]" />
          <Skeleton className="h-36 w-full rounded-[var(--radius-panel)]" />
        </div>
      ) : runtimeQuery.isError || !status ? (
        <InlineCallout tone="danger">
          <span>{t("settings.securityLoadFailed")}</span>
        </InlineCallout>
      ) : (
        <>
          {isSameSite ? (
            <InlineCallout
              icon={<ShieldWarningIcon />}
              testId="same-site-security-warning"
              title={t("settings.securitySameSiteWarningTitle")}
              tone="warning"
            >
              {t("settings.securitySameSiteWarningBody")}
            </InlineCallout>
          ) : null}

          <SettingsGroup>
            <SettingRow
              badge={
                <Badge size="sm" variant={isSameSite ? "warning" : "success"}>
                  {isSameSite
                    ? t("settings.securityModeSameSiteLabel")
                    : t("settings.securityModeIsolatedLabel")}
                </Badge>
              }
              description={t("settings.securityModeIsolatedSummary")}
              layout="vertical"
              title={
                <span className="inline-flex items-center gap-2">
                  {isSameSite ? (
                    <ShieldWarningIcon className="size-4 text-warning-text" />
                  ) : (
                    <ShieldCheckIcon className="size-4 text-success-text" />
                  )}
                  <span>{t("settings.securityStatusHeading")}</span>
                </span>
              }
            >
              <KeyValueGrid
                rows={[
                  {
                    label: t("settings.securityAppOriginLabel"),
                    value: status.appOrigin,
                    mono: true,
                  },
                  {
                    label: t("settings.securitySandboxPatternLabel"),
                    value: status.sandboxOriginPattern,
                    mono: true,
                  },
                  {
                    label: t("settings.securityHostCookieLabel"),
                    value: status.hostCookiePrefixEnabled
                      ? t("settings.securityEnabledValue")
                      : t("settings.securityDisabledValue"),
                  },
                  {
                    label: t("settings.securityNetworkAllowlistLabel"),
                    value:
                      status.allowedNetworkOrigins.length > 0
                        ? status.allowedNetworkOrigins.join(", ")
                        : t("settings.securityNetworkNoneValue"),
                    mono: true,
                  },
                ]}
                variant="card"
              />
            </SettingRow>

            <SettingRow
              highlighted={highlightedSettingId === "security-mode"}
              layout="vertical"
              settingId="security-mode"
              title={
                <span className="inline-flex items-center gap-2">
                  <LockIcon className="size-4 text-primary" />
                  <span>{t("settings.securityChecklistHeading")}</span>
                </span>
              }
            >
              <ul className="flex flex-col gap-2.5 text-sm text-foreground">
                <li className="flex items-start gap-2">
                  <CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success-text" />
                  <span>{t("settings.securityCheckCookieStrip")}</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success-text" />
                  <span>{t("settings.securityCheckHostMatch")}</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success-text" />
                  <span>{t("settings.securityCheckCsp")}</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success-text" />
                  <span>{t("settings.securityCheckCapabilities")}</span>
                </li>
              </ul>
            </SettingRow>
          </SettingsGroup>
        </>
      )}
    </div>
  );
}
