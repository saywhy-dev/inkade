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
import {
  CheckCircleIcon,
  LockIcon,
  RefreshIcon,
  ShieldCheckIcon,
  ShieldWarningIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import type { SettingsTranslationKey } from "./types.ts";

const SECURITY_CHECKLIST_KEYS: readonly SettingsTranslationKey[] = [
  "settings.securityCheckCookieStrip",
  "settings.securityCheckHostMatch",
  "settings.securityCheckCsp",
  "settings.securityCheckCapabilities",
];

interface SecurityStatusGroupProps {
  readonly status: NonNullable<ReturnType<typeof useInkadeArtifactRuntimeConfig>["data"]>;
  readonly isSameSite: boolean;
  readonly highlightedSettingId: string | null;
}

function resolveDisplayedSecurityOrigins(
  statusAppOrigin: string,
  sandboxOriginPattern: string,
): {
  readonly appOrigin: string;
  readonly sandboxOriginPattern: string;
} {
  if (typeof window === "undefined" || !window.location?.origin || window.location.origin === "null") {
    return { appOrigin: statusAppOrigin, sandboxOriginPattern };
  }
  const runtimeOrigin = window.location.origin;
  const runtimePort = window.location.port;
  const isUnconfiguredDefaultFallback =
    statusAppOrigin === "http://localhost:3456" &&
    Boolean(runtimePort) &&
    /^https?:\/\/(?:\{id\}\.)?(?:sandbox\.)?localhost:3456$/u.test(sandboxOriginPattern);
  return {
    appOrigin: runtimeOrigin,
    sandboxOriginPattern: isUnconfiguredDefaultFallback
      ? sandboxOriginPattern.replace(/:3456$/u, `:${runtimePort}`)
      : sandboxOriginPattern,
  };
}

function SecurityStatusGroup({
  status,
  isSameSite,
  highlightedSettingId,
}: SecurityStatusGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const displayedOrigins = resolveDisplayedSecurityOrigins(
    status.appOrigin,
    status.sandboxOriginPattern,
  );
  return (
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
            { label: t("settings.securityAppOriginLabel"), value: displayedOrigins.appOrigin, mono: true },
            { label: t("settings.securitySandboxPatternLabel"), value: displayedOrigins.sandboxOriginPattern, mono: true },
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
          {SECURITY_CHECKLIST_KEYS.map((key) => (
            <li className="flex items-start gap-2" key={key}>
              <CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success-text" />
              <span>{t(key)}</span>
            </li>
          ))}
        </ul>
      </SettingRow>
    </SettingsGroup>
  );
}

export interface SecuritySettingsProps {
  /** Rendered inside a merged settings page that already owns the single page header. */
  readonly embedded?: boolean | undefined;
}

export function SecuritySettings({ embedded = false }: SecuritySettingsProps = {}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const runtimeQuery = useInkadeArtifactRuntimeConfig();
  const status = runtimeQuery.data;
  const isSameSite = status?.sameSite === true || status?.mode === "same_site";

  let body: React.ReactElement;
  if (runtimeQuery.isPending) {
    body = (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-28 w-full rounded-[var(--radius-panel)]" />
        <Skeleton className="h-36 w-full rounded-[var(--radius-panel)]" />
      </div>
    );
  } else if (runtimeQuery.isError || !status) {
    body = (
      <InlineCallout tone="danger">
        <span>{t("settings.securityLoadFailed")}</span>
      </InlineCallout>
    );
  } else {
    body = (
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
        <SecurityStatusGroup
          highlightedSettingId={highlightedSettingId}
          isSameSite={isSameSite}
          status={status}
        />
      </>
    );
  }

  const refreshAction = (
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
  );

  if (embedded) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex justify-end">{refreshAction}</div>
        {body}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        actions={refreshAction}
        description={t("settings.securityPageSubtitle")}
        title={t("settings.securityPageTitle")}
      />
      {body}
    </div>
  );
}
