import {
  AUDIT_DECISIONS,
  BRIDGE_SESSION_STATUSES,
  connectHostToHarnessName,
  normalizeBaseUrl,
  type AuditDecision,
  type ConnectHostKind,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { isInkadeApiError } from "@inkade/sdk";
import { useInkadeBridgeSessions, useInkadeConnectStatus } from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { Badge, Button, SettingRow, saveBlob } from "@inkade/ui";
import { PulseIcon, RefreshIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { BridgeCompanionSection, BridgeSessionsSection } from "./BridgeCompanionCards.tsx";

export interface BridgeDiagnosticsSectionProps {
  readonly baseUrl: string;
  readonly selectedHost: ConnectHostKind;
  readonly hostLabelMap: Readonly<Record<ConnectHostKind, string>>;
}

const AUDIT_DECISION_LABEL_KEYS: Readonly<
  Record<
    AuditDecision,
    "settings.decisionAllowed" | "settings.decisionDenied" | "settings.decisionFailed"
  >
> = {
  [AUDIT_DECISIONS.byKey.Allowed]: "settings.decisionAllowed",
  [AUDIT_DECISIONS.byKey.Denied]: "settings.decisionDenied",
  [AUDIT_DECISIONS.byKey.Failed]: "settings.decisionFailed",
};

function BridgeTelemetryRows({
  isLoopbackOrigin,
  isFetching,
  status,
  onPing,
}: {
  readonly isLoopbackOrigin: boolean;
  readonly isFetching: boolean;
  readonly status: ReturnType<typeof useInkadeConnectStatus>["data"];
  readonly onPing: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const recentCalls = status?.recentMcpCalls ?? [];

  return (
    <SettingRow
      badge={
        <Badge size="sm" variant={isLoopbackOrigin ? "secondary" : "warning"}>
          {isLoopbackOrigin ? t("connect.sandboxPostureLoopback") : t("connect.sandboxPostureRemote")}
        </Badge>
      }
      layout="vertical"
      title={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2">
            <PulseIcon className="size-4 text-muted-foreground" />
            <span>{t("connect.telemetryTitle")}</span>
          </span>
          <Button loading={isFetching} onClick={onPing} size="xs" variant="outline">
            <RefreshIcon className="size-3.5" />
            <span>{isFetching ? t("connect.pingingAction") : t("connect.pingAction")}</span>
          </Button>
        </div>
      }
    >
      {status?.mcpEndpoint ? (
        <div className="grid divide-y divide-border/70 overflow-hidden rounded-lg border border-border/70 bg-background/70 sm:grid-cols-6 sm:divide-x sm:divide-y-0">
          <div className="flex flex-col gap-0.5 px-3 py-2 sm:col-span-3">
            <div className="text-[11px] text-muted-foreground">{t("connect.statEndpoint")}</div>
            <div className="truncate font-mono text-xs font-medium text-foreground">{status.mcpEndpoint}</div>
          </div>
          <div className="flex flex-col gap-0.5 px-3 py-2 sm:col-span-1">
            <div className="text-[11px] text-muted-foreground">{t("connect.statTools")}</div>
            <div className="font-heading text-sm font-semibold tabular-nums text-foreground">{status.totalTools ?? 0}</div>
          </div>
          <div className="flex flex-col gap-0.5 px-3 py-2 sm:col-span-1">
            <div className="text-[11px] text-muted-foreground">{t("connect.statTokens")}</div>
            <div className="font-heading text-sm font-semibold tabular-nums text-foreground">{status.activeTokensCount ?? 0}</div>
          </div>
          <div className="flex flex-col gap-0.5 px-3 py-2 sm:col-span-1">
            <div className="text-[11px] text-muted-foreground">{t("connect.statPacks")}</div>
            <div className="font-heading text-sm font-semibold tabular-nums text-foreground">{status.contextPacksCount ?? 0}</div>
          </div>
        </div>
      ) : null}

      {recentCalls.length > 0 ? (
        <div className="flex flex-col gap-2 pt-1">
          <span className="text-xs font-medium text-muted-foreground">{t("connect.recentCallsTitle")}</span>
          <div className="divide-y divide-border/60 rounded-lg border border-border/70 bg-background/70">
            {recentCalls.map((call) => (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs" key={call.id}>
                <div className="flex min-w-0 items-center gap-2">
                  <Badge
                    size="sm"
                    variant={
                      call.decision === AUDIT_DECISIONS.byKey.Allowed
                        ? "success"
                        : call.decision === AUDIT_DECISIONS.byKey.Denied
                          ? "destructive"
                          : "warning"
                    }
                  >
                    {t(AUDIT_DECISION_LABEL_KEYS[call.decision])}
                  </Badge>
                  <span className="font-mono font-medium text-foreground">{call.action}</span>
                  <span className="truncate text-muted-foreground">{call.resource}</span>
                </div>
                <div className="flex items-center gap-2 text-[11px] tabular-nums text-muted-foreground">
                  {call.tokenName ? <span>{call.tokenName}</span> : null}
                  <span>{formatTimestamp(call.createdAt)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t("connect.recentCallsTitle")}: {t("connect.recentCallsEmpty")}
        </p>
      )}
    </SettingRow>
  );
}

export function BridgeDiagnosticsSection({
  baseUrl,
  selectedHost,
  hostLabelMap,
}: BridgeDiagnosticsSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const statusQuery = useInkadeConnectStatus();
  const bridgeSessionsQuery = useInkadeBridgeSessions(
    { includeOffline: true },
    { refetchInterval: 10_000 },
  );
  const [downloadingBundle, setDownloadingBundle] = useState(false);

  const selectedHarnessName = useMemo(() => connectHostToHarnessName(selectedHost), [selectedHost]);
  const cleanBase = useMemo(() => normalizeBaseUrl(baseUrl), [baseUrl]);
  const companionInstallCommand = useMemo(
    () => `inkade mcp --harness ${selectedHarnessName} --url ${cleanBase}`,
    [cleanBase, selectedHarnessName],
  );
  const doctorCommand = useMemo(() => {
    const harnessFlag = selectedHarnessName === "any" ? "" : ` --harness ${selectedHarnessName}`;
    return `inkade doctor${harnessFlag} --url ${cleanBase} --json`;
  }, [cleanBase, selectedHarnessName]);

  const isLoopbackOrigin = useMemo(() => {
    if (typeof window === "undefined") return true;
    const host = window.location.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
  }, []);

  const bridgeSessions = useMemo(() => bridgeSessionsQuery.data ?? [], [bridgeSessionsQuery.data]);
  const onlineBridgeCount = useMemo(
    () => bridgeSessions.filter((s) => s.status === BRIDGE_SESSION_STATUSES.byKey.Online).length,
    [bridgeSessions],
  );

  const handleDownloadBundle = async () => {
    setDownloadingBundle(true);
    try {
      const bytes = await client.connect.downloadPluginsArchive();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      saveBlob(new Blob([copy], { type: "application/zip" }), "inkade-ade-plugins.zip");
      inkadeNotifier.success(t("connect.bundleDownloadedToast"));
    } catch (err) {
      const isNotBuilt = isInkadeApiError(err) && err.status === 404;
      inkadeNotifier.error(
        t(isNotBuilt ? "connect.bundleNotBuiltToast" : "connect.bundleDownloadFailedToast"),
        err,
      );
    } finally {
      setDownloadingBundle(false);
    }
  };

  const pingEndpoint = async () => {
    try {
      const res = await statusQuery.refetch();
      if (res.data) {
        inkadeNotifier.success(t("connect.pingSuccessToast", { tools: res.data.totalTools }));
      } else if (res.error) {
        inkadeNotifier.error(t("connect.pingFailedToast"), res.error);
      }
    } catch (err) {
      inkadeNotifier.error(t("connect.pingFailedToast"), err);
    }
  };

  return (
    <>
      <BridgeTelemetryRows
        isFetching={statusQuery.isFetching}
        isLoopbackOrigin={isLoopbackOrigin}
        onPing={() => void pingEndpoint()}
        status={statusQuery.data}
      />
      <BridgeSessionsSection
        bridgeSessions={bridgeSessions}
        isFetching={bridgeSessionsQuery.isFetching}
        onRefresh={() => void bridgeSessionsQuery.refetch()}
        onlineBridgeCount={onlineBridgeCount}
      />
      <BridgeCompanionSection
        companionInstallCommand={companionInstallCommand}
        doctorCommand={doctorCommand}
        downloadingBundle={downloadingBundle}
        hostLabelMap={hostLabelMap}
        onDownloadBundle={() => void handleDownloadBundle()}
        selectedHost={selectedHost}
      />
    </>
  );
}
