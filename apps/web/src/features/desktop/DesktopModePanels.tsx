import type { CloudSyncCheckResult, LocalSidecarStatus } from "@inkade/desktop/bridge";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, InlineCallout, Input } from "@inkade/ui";
import { ChevronRightIcon, FolderIcon, ShieldWarningIcon } from "@inkade/ui/icons";
import type React from "react";

interface LocalAdvancedStoragePanelProps {
  readonly dataDir: string;
  readonly status: LocalSidecarStatus;
  readonly cloudSyncResult: CloudSyncCheckResult | null;
  readonly busy: boolean;
  readonly onDataDirChange: (value: string) => void;
  readonly onCheckDataDir: () => void;
}

/** Folded-away storage concern: the machine-local note folder plus its cloud-drive risk check. */
function LocalAdvancedStoragePanel({
  dataDir,
  status,
  cloudSyncResult,
  busy,
  onDataDirChange,
  onCheckDataDir,
}: LocalAdvancedStoragePanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isCloudSyncBlocked = cloudSyncResult?.isCloudSynced === true;
  return (
    <div className="flex flex-col gap-2.5" data-testid="desktop-local-advanced-panel">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-64 flex-1">
          <Input
            aria-label={t("desktop.dataDirLabel")}
            onChange={(event) => onDataDirChange(event.target.value)}
            placeholder={t("desktop.dataDirPlaceholder")}
            value={dataDir}
          />
        </div>
        <Button
          data-testid="desktop-check-cloud-sync-btn"
          disabled={busy || !dataDir.trim()}
          onClick={onCheckDataDir}
          size="sm"
          variant="outline"
        >
          <ShieldWarningIcon className="size-3.5" />
          <span>{t("desktop.checkDirAction")}</span>
        </Button>
      </div>
      {isCloudSyncBlocked && cloudSyncResult ? (
        <InlineCallout
          icon={<ShieldWarningIcon className="size-4" />}
          testId="desktop-cloud-sync-blocker"
          title={t("desktop.cloudSyncBlockTitle")}
          tone="danger"
        >
          {t("desktop.cloudSyncBlockDescription", {
            path: cloudSyncResult.resolvedPath,
            provider: cloudSyncResult.provider ?? "",
          })}
        </InlineCallout>
      ) : null}
      {status.running && status.port !== null ? (
        <p className="font-mono text-[11px] text-muted-foreground" data-testid="desktop-active-port">
          {t("desktop.localEngineRunning", { port: status.port })}
        </p>
      ) : null}
      {status.dataDir ? (
        <p className="truncate font-mono text-[11px] text-muted-foreground" data-testid="desktop-active-data-dir">
          {status.dataDir}
        </p>
      ) : null}
    </div>
  );
}

export interface LocalModePanelProps extends LocalAdvancedStoragePanelProps {
  readonly advancedOpen: boolean;
  readonly onOpenAdvanced: () => void;
  readonly onStartLocal: () => void;
  readonly onStopLocal: () => void;
}

/** The recommended first-run path: one click starts local usage; storage stays behind a disclosure. */
export function LocalModePanel(props: LocalModePanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isCloudSyncBlocked = props.cloudSyncResult?.isCloudSynced === true;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{t("desktop.localModeDescription")}</p>
      <div className="flex flex-wrap items-center gap-2">
        {props.status.running ? (
          <Button data-testid="desktop-stop-sidecar-btn" disabled={props.busy} onClick={props.onStopLocal} size="sm" variant="outline">
            <span>{t("desktop.localStopAction")}</span>
          </Button>
        ) : (
          <Button data-testid="desktop-start-sidecar-btn" disabled={props.busy || isCloudSyncBlocked} onClick={props.onStartLocal} size="sm">
            <span>{t("desktop.localStartAction")}</span>
          </Button>
        )}
        <span className="text-xs text-muted-foreground">{t("desktop.localModeHint")}</span>
      </div>
      <div className="rounded-md border border-border/70">
        <button
          aria-expanded={props.advancedOpen}
          className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          data-testid="desktop-advanced-toggle"
          onClick={props.onOpenAdvanced}
          type="button"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <FolderIcon className="size-3.5 shrink-0" />
            <span className="truncate">{t("desktop.advancedDataTitle")}</span>
          </span>
          <ChevronRightIcon className={props.advancedOpen ? "size-3.5 rotate-90 transition-transform" : "size-3.5 transition-transform"} />
        </button>
        {props.advancedOpen ? (
          <div className="flex flex-col gap-2.5 border-t border-border/70 px-3 py-2.5">
            <p className="text-[11px] text-muted-foreground">{t("desktop.advancedDataHint")}</p>
            <LocalAdvancedStoragePanel
              busy={props.busy}
              cloudSyncResult={props.cloudSyncResult}
              dataDir={props.dataDir}
              onCheckDataDir={props.onCheckDataDir}
              onDataDirChange={props.onDataDirChange}
              status={props.status}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface RemoteModePanelProps {
  readonly remoteUrl: string;
  readonly busy: boolean;
  readonly onRemoteUrlChange: (value: string) => void;
  readonly onConnectRemote: () => void;
}

export function RemoteModePanel({
  remoteUrl,
  busy,
  onRemoteUrlChange,
  onConnectRemote,
}: RemoteModePanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{t("desktop.remoteModeDescription")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-64 flex-1">
          <Input
            aria-label={t("desktop.remoteUrlLabel")}
            onChange={(event) => onRemoteUrlChange(event.target.value)}
            placeholder={t("desktop.remoteUrlPlaceholder")}
            type="url"
            value={remoteUrl}
          />
        </div>
        <Button data-testid="desktop-connect-remote-btn" disabled={busy || !remoteUrl.trim()} onClick={onConnectRemote} size="sm">
          <span>{t("desktop.remoteConnectAction")}</span>
        </Button>
      </div>
    </div>
  );
}
