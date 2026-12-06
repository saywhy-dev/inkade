import {
  type ConnectHostKind,
  connectHostToHarnessName,
  normalizeBaseUrl,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeBridgeSessions, useInkadeConnectStatus } from "@inkade/sdk/react";
import { Badge, Button } from "@inkade/ui";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { Pulse2Icon } from "@solar-icons/react/linear/pulse-2";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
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
  const buildPluginsCommand = "bun run build:plugins";
  const companionInstallCommand = useMemo(() => {
    const bundlePath =
      selectedHarnessName === "any"
        ? "packages/cli/dist/inkade-bridge.mjs"
        : `dist/ade-plugins/${selectedHarnessName}/skills/inkade/bin/inkade-bridge.mjs`;
    return `node ${bundlePath} mcp --harness ${selectedHarnessName} --url ${cleanBase}`;
  }, [cleanBase, selectedHarnessName]);
  const doctorCommand = useMemo(() => {
    const harnessFlag =
      selectedHarnessName === "any" ? "" : ` --harness ${selectedHarnessName}`;
    return `node packages/cli/dist/inkade-bridge.mjs doctor${harnessFlag} --url ${cleanBase} --json`;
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
    <>
      <BridgeCompanionSection
        buildPluginsCommand={buildPluginsCommand}
        companionInstallCommand={companionInstallCommand}
        doctorCommand={doctorCommand}
        downloadingBundle={downloadingBundle}
        hostLabelMap={hostLabelMap}
        isLoopbackOrigin={isLoopbackOrigin}
        onDownloadBundle={() => void handleDownloadBundle()}
        selectedHost={selectedHost}
      />

      <BridgeSessionsSection
        bridgeSessions={bridgeSessions}
        isFetching={bridgeSessionsQuery.isFetching}
        onRefresh={() => void bridgeSessionsQuery.refetch()}
        onlineBridgeCount={onlineBridgeCount}
      />

      <section className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Pulse2Icon className="size-4 text-primary" />
            <h2 className="text-sm font-semibold text-foreground">{t("connect.step3Title")}</h2>
            {statusQuery.data?.ok ? (
              <Badge size="sm" variant="success">
                <CheckCircleIcon className="size-3" />
                {t("connect.statusHealthy")}
              </Badge>
            ) : null}
          </div>
          <Button loading={statusQuery.isFetching} onClick={() => void pingEndpoint()} size="sm" variant="outline">
            <RefreshIcon className={statusQuery.isFetching ? "animate-spin" : undefined} />
            <span>{statusQuery.isFetching ? t("connect.pingingAction") : t("connect.pingAction")}</span>
          </Button>
        </div>

        {statusQuery.data ? (
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="rounded-lg border bg-background p-2.5">
              <div className="text-[11px] text-muted-foreground">{t("connect.statEndpoint")}</div>
              <div className="truncate font-mono text-xs font-medium text-foreground">
                {statusQuery.data.mcpEndpoint}
              </div>
            </div>
            <div className="rounded-lg border bg-background p-2.5">
              <div className="text-[11px] text-muted-foreground">{t("connect.statTools")}</div>
              <div className="font-heading text-base font-semibold tabular-nums text-foreground">
                {statusQuery.data.totalTools}
              </div>
            </div>
            <div className="rounded-lg border bg-background p-2.5">
              <div className="text-[11px] text-muted-foreground">{t("connect.statTokens")}</div>
              <div className="font-heading text-base font-semibold tabular-nums text-foreground">
                {statusQuery.data.activeTokensCount}
              </div>
            </div>
            <div className="rounded-lg border bg-background p-2.5">
              <div className="text-[11px] text-muted-foreground">{t("connect.statPacks")}</div>
              <div className="font-heading text-base font-semibold tabular-nums text-foreground">
                {statusQuery.data.contextPacksCount}
              </div>
            </div>
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <h3 className="text-xs font-medium text-muted-foreground">{t("connect.recentCallsTitle")}</h3>
          {statusQuery.data && statusQuery.data.recentMcpCalls.length > 0 ? (
            <div className="divide-y rounded-lg border bg-background">
              {statusQuery.data.recentMcpCalls.map((call) => (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs" key={call.id}>
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge size="sm" variant={call.decision === "allowed" ? "success" : "destructive"}>
                      {call.decision}
                    </Badge>
                    <span className="font-mono font-medium text-foreground">{call.action}</span>
                    <span className="truncate text-muted-foreground">{call.resource}</span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                    {call.tokenName ? <span>{call.tokenName}</span> : null}
                    <span>{formatTimestamp(call.createdAt)}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{t("connect.recentCallsEmpty")}</p>
          )}
        </div>
      </section>
    </>
  );
}
