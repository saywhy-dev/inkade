import {
  formatHostDisplayName,
  type BridgeSessionRecord,
  type ConnectHostKind,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, CopyButton, cn } from "@inkade/ui";
import { DownloadIcon, RadioIcon, RefreshIcon, WrenchIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";

function renderCommandTokens(command: string): React.ReactNode {
  return command.split(" ").map((token, idx) => (
    <span className="whitespace-nowrap" key={`${idx}-${token}`}>
      {token}
    </span>
  ));
}

function formatCompactWorkspacePath(rawPath: string): string {
  return rawPath.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

export function BridgeCompanionSection({
  doctorCommand,
  companionInstallCommand,
  selectedHost,
  hostLabelMap,
  downloadingBundle,
  onDownloadBundle,
}: {
  readonly doctorCommand: string;
  readonly companionInstallCommand: string;
  readonly selectedHost: ConnectHostKind;
  readonly hostLabelMap: Readonly<Record<ConnectHostKind, string>>;
  readonly downloadingBundle: boolean;
  readonly onDownloadBundle: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <section className="flex flex-col gap-3.5 rounded-2xl border bg-card px-5 py-4 shadow-[var(--shadow-card)] sm:px-6 sm:py-5">
      <div className="flex flex-wrap items-start justify-between gap-3 sm:items-center">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <WrenchIcon className="size-4 shrink-0 text-muted-foreground" />
            <span>{t("connect.companionTitle")}</span>
          </h2>
          <p className="text-xs text-muted-foreground">{t("connect.companionDesc")}</p>
        </div>

        <Button
          className="shrink-0"
          loading={downloadingBundle}
          onClick={onDownloadBundle}
          size="sm"
          type="button"
          variant="outline"
        >
          <DownloadIcon className="size-3.5" />
          <span>{downloadingBundle ? t("connect.downloadingBundleBtn") : t("connect.downloadBundleBtn")}</span>
        </Button>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="flex flex-col justify-between gap-2 rounded-xl border border-border/80 bg-background/70 p-3.5">
          <div className="flex flex-col gap-0.5">
            <div className="text-xs font-semibold text-foreground">{t("connect.doctorTitle")}</div>
            <p className="text-xs leading-relaxed text-muted-foreground">{t("connect.doctorDesc")}</p>
          </div>
          <div className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/35 px-3 py-2">
            <code className="flex min-w-0 flex-1 flex-wrap gap-x-1.5 font-mono text-[11px] leading-relaxed text-foreground">
              {renderCommandTokens(doctorCommand)}
            </code>
            <CopyButton
              copiedLabel={t("connect.copiedDoctorCmdToast")}
              label={t("connect.copyDoctorCmdBtn")}
              size="xs"
              value={doctorCommand}
              variant="outline"
            />
          </div>
        </div>

        <div className="flex flex-col justify-between gap-2 rounded-xl border border-border/80 bg-background/70 p-3.5">
          <div className="flex flex-col gap-0.5">
            <div className="text-xs font-semibold text-foreground">
              {t("connect.bundleInstallTitle", { host: hostLabelMap[selectedHost] })}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{t("connect.bundleInstallDesc")}</p>
          </div>
          <div className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/35 px-3 py-2">
            <code className="flex min-w-0 flex-1 flex-wrap gap-x-1.5 font-mono text-[11px] leading-relaxed text-foreground">
              {renderCommandTokens(companionInstallCommand)}
            </code>
            <CopyButton
              copiedLabel={t("connect.copiedInstallCmdToast", { host: hostLabelMap[selectedHost] })}
              label={t("connect.copyInstallCmdBtn")}
              size="xs"
              value={companionInstallCommand}
              variant="outline"
            />
          </div>
        </div>
      </div>
    </section>
  );
}

export function BridgeSessionsSection({
  bridgeSessions,
  onlineBridgeCount,
  isFetching,
  onRefresh,
}: {
  readonly bridgeSessions: readonly BridgeSessionRecord[];
  readonly onlineBridgeCount: number;
  readonly isFetching: boolean;
  readonly onRefresh: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <section className="flex flex-col gap-3 rounded-2xl border bg-card px-5 py-4 shadow-[var(--shadow-card)] sm:px-6 sm:py-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <RadioIcon className="size-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold text-foreground">{t("connect.bridgeSessionsTitle")}</h2>
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {t("connect.bridgeSessionsCount", { online: onlineBridgeCount, total: bridgeSessions.length })}
          </span>
        </div>
        <Button loading={isFetching} onClick={onRefresh} size="sm" type="button" variant="outline">
          <RefreshIcon className={isFetching ? "size-3.5 animate-spin" : "size-3.5"} />
          <span>{t("connect.refreshSessionsBtn")}</span>
        </Button>
      </div>

      {bridgeSessions.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("connect.bridgeSessionsEmpty")}</p>
      ) : (
        <div className="divide-y divide-border/60 rounded-xl border border-border/80 bg-background/70">
          {bridgeSessions.map((session) => {
            const isOnline = session.status === "online";
            const statusLabel = isOnline
              ? t("connect.bridgeStatusOnline")
              : t("connect.bridgeStatusOffline");
            const wakesIdle = session.capabilities.wakesIdle === true;
            const hookDialect =
              typeof session.capabilities.hookDialect === "string"
                ? session.capabilities.hookDialect
                : null;
            const hasWatch = session.capabilities.watch === true;
            const workspaceLabel = session.workspacePath
              ? formatCompactWorkspacePath(session.workspacePath)
              : t("connect.bridgeNoWorkspace");
            return (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs" key={session.id}>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      aria-label={statusLabel}
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        isOnline ? "bg-success" : "bg-muted-foreground/40",
                      )}
                      role="img"
                      title={statusLabel}
                    />
                    <span className="font-semibold text-foreground">{formatHostDisplayName(session.harnessName)}</span>
                    {!isOnline ? (
                      <Badge size="sm" variant="secondary">
                        {statusLabel}
                      </Badge>
                    ) : null}
                    <code className="font-mono text-[11px] text-muted-foreground">{session.externalThreadId}</code>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 pl-4 text-[11px] text-muted-foreground">
                    <span className="min-w-0 truncate font-mono">{workspaceLabel}</span>
                    <span className="tabular-nums">{t("connect.bridgeLastSeen", { time: formatTimestamp(session.lastSeenAt) })}</span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {wakesIdle ? (
                    <Badge size="sm" variant="success">
                      {t("connect.bridgeCapWakesIdle")}
                    </Badge>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">{t("connect.bridgeCapHookOnly")}</span>
                  )}
                  {hookDialect ? <Badge size="sm" variant="secondary">{t("connect.bridgeCapHookDialect", { dialect: hookDialect })}</Badge> : null}
                  {hasWatch ? <Badge size="sm" variant="outline">{t("connect.bridgeCapWatch")}</Badge> : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
