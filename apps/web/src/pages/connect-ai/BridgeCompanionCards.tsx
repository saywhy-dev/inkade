import {
  formatHostDisplayName,
  type BridgeSessionRecord,
  type ConnectHostKind,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, CopyButton, cn } from "@inkade/ui";
import {
  DownloadIcon,
  RadioIcon,
  RefreshIcon,
  StethoscopeIcon,
  WrenchIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";

function renderCommandTokens(command: string): React.ReactNode {
  return command.split(" ").map((token, idx) => (
    <span className="whitespace-nowrap" key={`${idx}-${token}`}>
      {token}
    </span>
  ));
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
    <section className="flex flex-col gap-4 rounded-2xl border bg-card p-5 shadow-[var(--shadow-card)]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <WrenchIcon className="size-4 text-primary" />
            <span>{t("connect.companionTitle")}</span>
          </h2>
          <p className="text-xs text-muted-foreground">{t("connect.companionDesc")}</p>
        </div>

        <Button loading={downloadingBundle} onClick={onDownloadBundle} size="sm" type="button" variant="outline">
          <DownloadIcon className="size-3.5" />
          <span>{downloadingBundle ? t("connect.downloadingBundleBtn") : t("connect.downloadBundleBtn")}</span>
        </Button>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="flex flex-col justify-between gap-2.5 rounded-xl border bg-background p-3.5">
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <StethoscopeIcon className="size-3.5 text-primary" />
              <span>{t("connect.doctorTitle")}</span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{t("connect.doctorDesc")}</p>
          </div>
          <div className="flex items-start gap-2 rounded-lg border bg-muted/35 px-3 py-2">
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

        <div className="flex flex-col justify-between gap-2.5 rounded-xl border bg-background p-3.5">
          <div className="flex flex-col gap-0.5">
            <div className="text-xs font-semibold text-foreground">
              {t("connect.bundleInstallTitle", { host: hostLabelMap[selectedHost] })}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{t("connect.bundleInstallDesc")}</p>
          </div>
          <div className="flex items-start gap-2 rounded-lg border bg-muted/35 px-3 py-2">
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
    <section className="flex flex-col gap-3 rounded-2xl border bg-card p-5 shadow-[var(--shadow-card)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <RadioIcon className="size-4 text-primary" />
          <h2 className="text-sm font-semibold text-foreground">{t("connect.bridgeSessionsTitle")}</h2>
          <Badge size="sm" variant={onlineBridgeCount > 0 ? "success" : "secondary"}>
            {t("connect.bridgeSessionsCount", { online: onlineBridgeCount, total: bridgeSessions.length })}
          </Badge>
        </div>
        <Button loading={isFetching} onClick={onRefresh} size="sm" type="button" variant="outline">
          <RefreshIcon className={isFetching ? "animate-spin" : undefined} />
          <span>{t("connect.refreshSessionsBtn")}</span>
        </Button>
      </div>

      {bridgeSessions.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("connect.bridgeSessionsEmpty")}</p>
      ) : (
        <div className="divide-y rounded-xl border bg-background">
          {bridgeSessions.map((session) => {
            const isOnline = session.status === "online";
            const wakesIdle = session.capabilities.wakesIdle === true;
            const hookDialect =
              typeof session.capabilities.hookDialect === "string"
                ? session.capabilities.hookDialect
                : null;
            const hasWatch = session.capabilities.watch === true;
            return (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs" key={session.id}>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        isOnline ? "bg-success" : "bg-muted-foreground/40",
                      )}
                    />
                    <span className="font-semibold text-foreground">{formatHostDisplayName(session.harnessName)}</span>
                    <Badge size="sm" variant={isOnline ? "success" : "secondary"}>
                      {isOnline ? t("connect.bridgeStatusOnline") : t("connect.bridgeStatusOffline")}
                    </Badge>
                    <code className="font-mono text-[11px] text-muted-foreground">{session.externalThreadId}</code>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                    <span className="min-w-0 truncate font-mono">{session.workspacePath ?? t("connect.bridgeNoWorkspace")}</span>
                    <span className="tabular-nums">{t("connect.bridgeLastSeen", { time: formatTimestamp(session.lastSeenAt) })}</span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge size="sm" variant={wakesIdle ? "success" : "outline"}>
                    {wakesIdle ? t("connect.bridgeCapWakesIdle") : t("connect.bridgeCapHookOnly")}
                  </Badge>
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
