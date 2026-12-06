import {
  type ConnectHostKind,
  connectHostToHarnessName,
  normalizeBaseUrl,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeBridgeSessions, useInkadeConnectStatus } from "@inkade/sdk/react";
import { Badge, Button } from "@inkade/ui";
import { PulseIcon, RefreshIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getStoredBearerToken } from "../../lib/api.ts";
import { downloadBinaryFile } from "../../lib/download.ts";
import { BridgeCompanionSection, BridgeSessionsSection } from "./BridgeCompanionCards.tsx";

export interface BridgeDiagnosticsSectionProps {
  readonly baseUrl: string;
  readonly selectedHost: ConnectHostKind;
  readonly hostLabelMap: Readonly<Record<ConnectHostKind, string>>;
}

export function BridgeDiagnosticsSection({
  baseUrl,
  selectedHost,
  hostLabelMap,
}: BridgeDiagnosticsSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const statusQuery = useInkadeConnectStatus();
  const bridgeSessionsQuery = useInkadeBridgeSessions(
    { includeOffline: true },
    { refetchInterval: 10_000 },
  );
  const [downloadingBundle, setDownloadingBundle] = useState(false);

  const selectedHarnessName = useMemo(
    () => connectHostToHarnessName(selectedHost),
    [selectedHost],
  );
  const cleanBase = useMemo(() => normalizeBaseUrl(baseUrl), [baseUrl]);
  const companionInstallCommand = useMemo(
    () => `inkade mcp --harness ${selectedHarnessName} --url ${cleanBase}`,
    [cleanBase, selectedHarnessName],
  );
  const doctorCommand = useMemo(() => {
    const harnessFlag =
      selectedHarnessName === "any" ? "" : ` --harness ${selectedHarnessName}`;
    return `inkade doctor${harnessFlag} --url ${cleanBase} --json`;
  }, [cleanBase, selectedHarnessName]);

  const isLoopbackOrigin = useMemo(() => {
    if (typeof window === "undefined") return true;
    const host = window.location.hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.endsWith(".localhost")
    );
  }, []);

  const bridgeSessions = useMemo(() => bridgeSessionsQuery.data ?? [], [bridgeSessionsQuery.data]);
  const onlineBridgeCount = useMemo(
    () => bridgeSessions.filter((s) => s.status === "online").length,
    [bridgeSessions],
  );

  const handleDownloadBundle = async () => {
    setDownloadingBundle(true);
    try {
      const bearer = getStoredBearerToken();
      const res = await fetch(`${cleanBase}/api/v1/connect/plugins/archive`, {
        credentials: "include",
        ...(bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {}),
      });
      if (!res.ok) {
        inkadeNotifier.error(t("connect.bundleNotBuiltToast"));
        return;
      }
      const bytes = await res.arrayBuffer();
      downloadBinaryFile(bytes, "inkade-ade-plugins.zip", "application/zip");
      inkadeNotifier.success(t("connect.bundleDownloadedToast"));
    } catch (err) {
      inkadeNotifier.error(t("connect.bundleNotBuiltToast"), err);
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
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-3.5 rounded-2xl border bg-card px-5 py-4 shadow-[var(--shadow-card)] sm:px-6 sm:py-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <PulseIcon className="size-4 text-muted-foreground" />
            <h2 className="text-sm font-semibold text-foreground">{t("connect.telemetryTitle")}</h2>
            <Badge size="sm" variant={isLoopbackOrigin ? "secondary" : "warning"}>
              {isLoopbackOrigin ? t("connect.sandboxPostureLoopback") : t("connect.sandboxPostureRemote")}
            </Badge>
          </div>
          <Button loading={statusQuery.isFetching} onClick={() => void pingEndpoint()} size="sm" variant="outline">
            <RefreshIcon className={statusQuery.isFetching ? "size-3.5 animate-spin" : "size-3.5"} />
            <span>{statusQuery.isFetching ? t("connect.pingingAction") : t("connect.pingAction")}</span>
          </Button>
        </div>

        {statusQuery.data ? (
          <div className="grid divide-y divide-border/70 overflow-hidden rounded-xl border border-border/80 bg-background/70 sm:grid-cols-6 sm:divide-x sm:divide-y-0">
            <div className="flex flex-col gap-0.5 px-3.5 py-2.5 sm:col-span-3">
              <div className="text-[11px] text-muted-foreground">{t("connect.statEndpoint")}</div>
              <div className="truncate font-mono text-xs font-medium text-foreground">
                {statusQuery.data.mcpEndpoint}
              </div>
            </div>
            <div className="flex flex-col gap-0.5 px-3.5 py-2.5 sm:col-span-1">
              <div className="text-[11px] text-muted-foreground">{t("connect.statTools")}</div>
              <div className="font-heading text-sm font-semibold tabular-nums text-foreground">
                {statusQuery.data.totalTools}
              </div>
            </div>
            <div className="flex flex-col gap-0.5 px-3.5 py-2.5 sm:col-span-1">
              <div className="text-[11px] text-muted-foreground">{t("connect.statTokens")}</div>
              <div className="font-heading text-sm font-semibold tabular-nums text-foreground">
                {statusQuery.data.activeTokensCount}
              </div>
            </div>
            <div className="flex flex-col gap-0.5 px-3.5 py-2.5 sm:col-span-1">
              <div className="text-[11px] text-muted-foreground">{t("connect.statPacks")}</div>
              <div className="font-heading text-sm font-semibold tabular-nums text-foreground">
                {statusQuery.data.contextPacksCount}
              </div>
            </div>
          </div>
        ) : null}

        {statusQuery.data && statusQuery.data.recentMcpCalls.length > 0 ? (
          <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
            <h3 className="text-xs font-medium text-muted-foreground">{t("connect.recentCallsTitle")}</h3>
            <div className="divide-y divide-border/60 rounded-xl border border-border/80 bg-background/70">
              {statusQuery.data.recentMcpCalls.map((call) => (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs" key={call.id}>
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge size="sm" variant={call.decision === "allowed" ? "success" : "destructive"}>
                      {call.decision}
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
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs">
            <h3 className="font-medium text-muted-foreground">{t("connect.recentCallsTitle")}</h3>
            <p className="text-muted-foreground">{t("connect.recentCallsEmpty")}</p>
          </div>
        )}
      </section>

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
    </div>
  );
}
