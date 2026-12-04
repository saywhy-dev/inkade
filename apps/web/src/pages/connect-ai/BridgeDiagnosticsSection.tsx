import {
  type ConnectHostKind,
  connectHostToHarnessName,
  formatHostDisplayName,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeBridgeSessions,
  useInkadeConnectStatus,
} from "@inkade/sdk/react";
import { Badge, Button, CopyButton, cn } from "@inkade/ui";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { DownloadIcon } from "@solar-icons/react/linear/download";
import { Pulse2Icon } from "@solar-icons/react/linear/pulse-2";
import { RadioIcon } from "@solar-icons/react/linear/radio";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { StethoscopeIcon } from "@solar-icons/react/linear/stethoscope";
import { WrenchIcon } from "@solar-icons/react/linear/wrench";
import type React from "react";
import { useMemo, useState } from "react";
import { getStoredBearerToken } from "../../lib/api.ts";
import { showErrorToast, showSuccessToast } from "../../lib/undo.ts";

function renderCommandTokens(command: string): React.ReactNode {
  return command.split(" ").map((token, idx) => (
    <span className="whitespace-nowrap" key={`${idx}-${token}`}>
      {token}
    </span>
  ));
}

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
  const buildPluginsCommand = "bun run build:plugins";
  const companionInstallCommand = useMemo(() => {
    const cleanBase = baseUrl.replace(/\/+$/, "");
    const bundlePath =
      selectedHarnessName === "any"
        ? "packages/cli/dist/inkade-bridge.mjs"
        : `dist/ade-plugins/${selectedHarnessName}/skills/inkade/bin/inkade-bridge.mjs`;
    return `node ${bundlePath} mcp --harness ${selectedHarnessName} --url ${cleanBase}`;
  }, [baseUrl, selectedHarnessName]);
  const doctorCommand = useMemo(() => {
    const cleanBase = baseUrl.replace(/\/+$/, "");
    const harnessFlag =
      selectedHarnessName === "any" ? "" : ` --harness ${selectedHarnessName}`;
    return `node packages/cli/dist/inkade-bridge.mjs doctor${harnessFlag} --url ${cleanBase} --json`;
  }, [baseUrl, selectedHarnessName]);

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

  const bridgeSessions = useMemo(
    () => bridgeSessionsQuery.data ?? [],
    [bridgeSessionsQuery.data],
  );
  const onlineBridgeCount = useMemo(
    () => bridgeSessions.filter((s) => s.status === "online").length,
    [bridgeSessions],
  );

  const handleDownloadBundle = async () => {
    setDownloadingBundle(true);
    try {
      const cleanBase = baseUrl.replace(/\/+$/, "");
      const bearer = getStoredBearerToken();
      const res = await fetch(`${cleanBase}/api/v1/connect/plugins/archive`, {
        credentials: "include",
        ...(bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {}),
      });
      if (!res.ok) {
        showErrorToast(t("connect.bundleNotBuiltToast"));
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "inkade-ade-plugins.zip";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      showSuccessToast(t("connect.bundleDownloadedToast"));
    } catch (err) {
      showErrorToast(t("connect.bundleNotBuiltToast"), err);
    } finally {
      setDownloadingBundle(false);
    }
  };

  const pingEndpoint = async () => {
    const res = await statusQuery.refetch();
    if (res.data) {
      showSuccessToast(t("connect.pingSuccessToast", { tools: res.data.totalTools }));
    } else if (res.error) {
      showErrorToast(t("connect.pingFailedToast"), res.error);
    }
  };

  return (
    <>
      <section className="flex flex-col gap-1.5 rounded-xl border bg-card p-2 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <WrenchIcon className="size-4 text-primary" />
              <span>{t("connect.companionTitle")}</span>
            </h2>
            <p className="text-xs text-muted-foreground">{t("connect.companionDesc")}</p>
          </div>
          <Badge size="sm" variant={isLoopbackOrigin ? "success" : "warning"}>
            {isLoopbackOrigin
              ? t("connect.sandboxPostureLoopback")
              : t("connect.sandboxPostureRemote")}
          </Badge>
        </div>

        <div className="grid gap-1.5 lg:grid-cols-2">
          <div className="flex flex-col justify-between gap-1 rounded-lg border bg-background p-2">
            <div className="flex flex-col gap-0.5">
              <div className="text-xs font-semibold text-foreground">
                {t("connect.buildPluginsLabel")}
              </div>
              <p className="text-[11px] leading-snug text-muted-foreground">
                {t("connect.buildPluginsDesc")}
              </p>
            </div>
            <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-2.5 py-1">
              <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">
                {buildPluginsCommand}
              </code>
              <CopyButton
                copiedLabel={t("connect.copiedBuildCmdToast")}
                label={t("connect.copyBuildCmdBtn")}
                showLabel
                size="xs"
                value={buildPluginsCommand}
                variant="outline"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                loading={downloadingBundle}
                onClick={() => void handleDownloadBundle()}
                size="xs"
                type="button"
                variant="outline"
              >
                <DownloadIcon className="size-3.5" />
                <span>
                  {downloadingBundle
                    ? t("connect.downloadingBundleBtn")
                    : t("connect.downloadBundleBtn")}
                </span>
              </Button>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-1 rounded-lg border bg-background p-2">
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <StethoscopeIcon className="size-3.5 text-primary" />
                <span>{t("connect.doctorTitle")}</span>
              </div>
              <p className="text-[11px] leading-snug text-muted-foreground">
                {t("connect.doctorDesc")}
              </p>
            </div>
            <div className="flex items-start gap-2 rounded-md border bg-muted/40 px-2.5 py-1">
              <code className="flex min-w-0 flex-1 flex-wrap gap-x-1.5 font-mono text-[11px] leading-snug text-foreground">
                {renderCommandTokens(doctorCommand)}
              </code>
              <CopyButton
                copiedLabel={t("connect.copiedDoctorCmdToast")}
                label={t("connect.copyDoctorCmdBtn")}
                showLabel
                size="xs"
                value={doctorCommand}
                variant="outline"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-1 rounded-lg border bg-background p-2">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-xs font-semibold text-foreground">
              {t("connect.bundleInstallTitle", { host: hostLabelMap[selectedHost] })}
            </span>
            <span className="text-[11px] text-muted-foreground">{t("connect.bundleInstallDesc")}</span>
          </div>
          <div className="flex items-start gap-2 rounded-md border bg-muted/40 px-2.5 py-1">
            <code className="flex min-w-0 flex-1 flex-wrap gap-x-1.5 font-mono text-[11px] leading-snug text-foreground">
              {renderCommandTokens(companionInstallCommand)}
            </code>
            <CopyButton
              copiedLabel={t("connect.copiedInstallCmdToast", {
                host: hostLabelMap[selectedHost],
              })}
              label={t("connect.copyInstallCmdBtn")}
              showLabel
              size="xs"
              value={companionInstallCommand}
              variant="outline"
            />
          </div>
        </div>
      </section>

      <section className="mt-4 rounded-xl border bg-card p-3 shadow-[var(--shadow-card)]">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <RadioIcon className="size-3.5 text-primary" />
              <h3 className="text-xs font-semibold text-foreground">
                {t("connect.bridgeSessionsTitle")}
              </h3>
              <Badge size="sm" variant={onlineBridgeCount > 0 ? "success" : "secondary"}>
                {t("connect.bridgeSessionsCount", {
                  online: onlineBridgeCount,
                  total: bridgeSessions.length,
                })}
              </Badge>
            </div>
            <Button
              loading={bridgeSessionsQuery.isFetching}
              onClick={() => void bridgeSessionsQuery.refetch()}
              size="xs"
              type="button"
              variant="outline"
            >
              <RefreshIcon
                className={bridgeSessionsQuery.isFetching ? "animate-spin" : undefined}
              />
              <span>{t("connect.refreshSessionsBtn")}</span>
            </Button>
          </div>

          {bridgeSessions.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("connect.bridgeSessionsEmpty")}</p>
          ) : (
            <div className="divide-y rounded-lg border bg-background">
              {bridgeSessions.map((session) => {
                const isOnline = session.status === "online";
                const wakesIdle = session.capabilities.wakesIdle === true;
                const hookDialect =
                  typeof session.capabilities.hookDialect === "string"
                    ? session.capabilities.hookDialect
                    : null;
                const hasWatch = session.capabilities.watch === true;
                return (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
                    key={session.id}
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          aria-label={
                            isOnline
                              ? t("connect.bridgeStatusOnline")
                              : t("connect.bridgeStatusOffline")
                          }
                          className={cn(
                            "size-2 shrink-0 rounded-full",
                            isOnline ? "bg-success" : "bg-muted-foreground/40",
                          )}
                        />
                        <span className="font-semibold text-foreground">
                          {formatHostDisplayName(session.harnessName)}
                        </span>
                        <Badge size="sm" variant={isOnline ? "success" : "secondary"}>
                          {isOnline
                            ? t("connect.bridgeStatusOnline")
                            : t("connect.bridgeStatusOffline")}
                        </Badge>
                        <code className="font-mono text-[11px] text-muted-foreground">
                          {session.externalThreadId}
                        </code>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                        <span className="min-w-0 truncate font-mono">
                          {session.workspacePath ?? t("connect.bridgeNoWorkspace")}
                        </span>
                        <span className="tabular-nums">
                          {t("connect.bridgeLastSeen", {
                            time: new Date(session.lastSeenAt).toLocaleString(),
                          })}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge size="sm" variant={wakesIdle ? "success" : "outline"}>
                        {wakesIdle
                          ? t("connect.bridgeCapWakesIdle")
                          : t("connect.bridgeCapHookOnly")}
                      </Badge>
                      {hookDialect ? (
                        <Badge size="sm" variant="secondary">
                          {t("connect.bridgeCapHookDialect", { dialect: hookDialect })}
                        </Badge>
                      ) : null}
                      {hasWatch ? (
                        <Badge size="sm" variant="outline">
                          {t("connect.bridgeCapWatch")}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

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
          <Button
            loading={statusQuery.isFetching}
            onClick={() => void pingEndpoint()}
            size="sm"
            variant="outline"
          >
            <RefreshIcon className={statusQuery.isFetching ? "animate-spin" : undefined} />
            <span>
              {statusQuery.isFetching ? t("connect.pingingAction") : t("connect.pingAction")}
            </span>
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
          <h3 className="text-xs font-medium text-muted-foreground">
            {t("connect.recentCallsTitle")}
          </h3>
          {statusQuery.data && statusQuery.data.recentMcpCalls.length > 0 ? (
            <div className="divide-y rounded-lg border bg-background">
              {statusQuery.data.recentMcpCalls.map((call) => (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  key={call.id}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge
                      size="sm"
                      variant={call.decision === "allowed" ? "success" : "destructive"}
                    >
                      {call.decision}
                    </Badge>
                    <span className="font-mono font-medium text-foreground">{call.action}</span>
                    <span className="truncate text-muted-foreground">{call.resource}</span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                    {call.tokenName ? <span>{call.tokenName}</span> : null}
                    <span>{new Date(call.createdAt).toLocaleString()}</span>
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
