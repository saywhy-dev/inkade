import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeArtifactRuntimeConfig } from "@inkade/client-runtime";
import {
  Badge,
  Button,
  InlineCallout,
  KeyValueGrid,
  SettingRow,
  SettingsDisclosure,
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
import { useCallback, useState } from "react";
import {
  useHighlightedSettingId,
  useSettingsDisclosureAutoExpand,
  useSettingsSearchRegistry,
} from "./settings-search-context.tsx";
import type { SettingsTranslationKey } from "./types.ts";
import { SANDBOX_ISOLATION_MODES } from "@inkade/core";

const SECURITY_CHECKLIST_KEYS: readonly SettingsTranslationKey[] = [
  "settings.securityCheckCookieStrip",
  "settings.securityCheckHostMatch",
  "settings.securityCheckCsp",
  "settings.securityCheckCapabilities",
];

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

function SecuritySandboxDetailsDisclosure({
  status,
  highlightedSettingId,
  open,
  onOpenChange,
}: {
  readonly status: NonNullable<ReturnType<typeof useInkadeArtifactRuntimeConfig>["data"]>;
  readonly highlightedSettingId: string | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const registry = useSettingsSearchRegistry();
  const displayedOrigins = resolveDisplayedSecurityOrigins(
    status.appOrigin,
    status.sandboxOriginPattern,
  );

  return (
    <SettingsDisclosure
      onOpenChange={onOpenChange}
      open={open}
      settingId="security-sandbox"
      title={t("settings.sandboxDetailsTitle")}
    >
      <SettingRow layout="vertical" title={t("settings.securityAppOriginLabel")}>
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
                (status.allowedNetworkOrigins?.length ?? 0) > 0
                  ? status.allowedNetworkOrigins.join(", ")
                  : t("settings.securityNetworkNoneValue"),
              mono: true,
            },
          ]}
        />
      </SettingRow>

      <div ref={(el) => registry?.registerSettingAnchor("security-mode", el)}>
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
          <ul className="flex flex-col gap-2 text-xs text-foreground">
            {SECURITY_CHECKLIST_KEYS.map((key) => (
              <li className="flex items-start gap-2" key={key}>
                <CheckCircleIcon className="mt-0.5 size-3.5 shrink-0 text-success-text" />
                <span>{t(key)}</span>
              </li>
            ))}
          </ul>
        </SettingRow>
      </div>
    </SettingsDisclosure>
  );
}

const SECURITY_DISCLOSURE_SETTING_IDS = ["security-mode", "security-sandbox"] as const;

export function SecurityRuntimeSection(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const runtimeQuery = useInkadeArtifactRuntimeConfig();
  const [detailsOpen, setDetailsOpen] = useState(
    highlightedSettingId === "security-mode" || highlightedSettingId === "security-sandbox",
  );
  const expandSecurityDetails = useCallback(() => setDetailsOpen(true), []);

  useSettingsDisclosureAutoExpand(SECURITY_DISCLOSURE_SETTING_IDS, expandSecurityDetails);

  const status = runtimeQuery.data;
  const isSameSite = status?.sameSite === true || status?.mode === SANDBOX_ISOLATION_MODES.byKey.SameSite;

  const refreshAction = (
    <Button
      aria-label={t("inkadeArtifact.refreshAction")}
      loading={runtimeQuery.isFetching}
      onClick={() => void runtimeQuery.refetch()}
      size="icon-xs"
      title={t("inkadeArtifact.refreshAction")}
      type="button"
      variant="ghost"
    >
      <RefreshIcon className="size-3.5" />
    </Button>
  );

  if (runtimeQuery.isPending) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-24 w-full rounded-[var(--radius-panel)]" />
        <Skeleton className="h-12 w-full rounded-[var(--radius-panel)]" />
      </div>
    );
  }

  if (runtimeQuery.isError || !status) {
    return (
      <SettingsGroup action={refreshAction} title={t("settings.securityPageTitle")}>
        <div className="p-4 sm:px-5">
          <InlineCallout tone="danger">
            <span>{t("settings.securityLoadFailed")}</span>
          </InlineCallout>
        </div>
      </SettingsGroup>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <SettingsGroup
        action={refreshAction}
        description={t("settings.securityPageSubtitle")}
        title={t("settings.securityPageTitle")}
      >
        {isSameSite ? (
          <div className="px-4 py-3 sm:px-5">
            <InlineCallout
              icon={<ShieldWarningIcon />}
              testId="same-site-security-warning"
              title={t("settings.securitySameSiteWarningTitle")}
              tone="warning"
            >
              {t("settings.securitySameSiteWarningBody")}
            </InlineCallout>
          </div>
        ) : null}

        <SettingRow
          badge={
            <Badge size="sm" variant={isSameSite ? "warning" : "success"}>
              {isSameSite
                ? t("settings.securityModeSameSiteLabel")
                : t("settings.securityModeIsolatedLabel")}
            </Badge>
          }
          description={t("settings.securityModeIsolatedSummary")}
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
        />
      </SettingsGroup>

      <SecuritySandboxDetailsDisclosure
        highlightedSettingId={highlightedSettingId}
        onOpenChange={setDetailsOpen}
        open={detailsOpen}
        status={status}
      />
    </div>
  );
}

export interface SecuritySettingsProps {
  /** Rendered inside a merged settings page that already owns the single page header. */
  readonly embedded?: boolean | undefined;
}

export function SecuritySettings({ embedded = false }: SecuritySettingsProps = {}): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (embedded) {
    return <SecurityRuntimeSection />;
  }

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.securityPageSubtitle")}
        title={t("settings.securityPageTitle")}
      />
      <SecurityRuntimeSection />
    </div>
  );
}
