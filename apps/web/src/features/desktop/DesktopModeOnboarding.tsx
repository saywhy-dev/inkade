import {
  checkDataDirCloudSync,
  getLocalSidecarStatus,
  resolveTauriRuntimeBridge,
  startLocalSidecar,
  stopLocalSidecar,
  type CloudSyncCheckResult,
  type LocalSidecarStatus,
  type StartLocalSidecarInput,
} from "@inkade/desktop/bridge";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
  InlineCallout,
  Input,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import {
  AlertCircleIcon,
  DatabaseIcon,
  FolderIcon,
  GlobeIcon,
  MonitorIcon,
  PlayIcon,
  ServerIcon,
  ShieldWarningIcon,
  StopIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useState } from "react";
import { setSidecarSecret } from "../../lib/api.ts";
import {
  applyLocalSidecarConnection,
  applyRemoteDesktopConnection,
  type DesktopWorkspaceMode,
} from "../../lib/desktop-runtime.ts";

export type { DesktopWorkspaceMode };

export interface DesktopModeOnboardingProps {
  readonly bare?: boolean | undefined;
  readonly initialMode?: DesktopWorkspaceMode | undefined;
  readonly initialDataDir?: string | undefined;
  readonly initialRemoteUrl?: string | undefined;
  readonly initialStatus?: LocalSidecarStatus | undefined;
  readonly initialCloudSyncResult?: CloudSyncCheckResult | null | undefined;
  readonly initialError?: string | null | undefined;
  readonly getSidecarStatus?: (() => Promise<LocalSidecarStatus>) | undefined;
  readonly startSidecar?: ((input: StartLocalSidecarInput) => Promise<LocalSidecarStatus>) | undefined;
  readonly stopSidecar?: (() => Promise<LocalSidecarStatus>) | undefined;
  readonly checkCloudSync?: ((dataDir: string) => Promise<CloudSyncCheckResult>) | undefined;
  readonly onLocalStarted?: ((status: LocalSidecarStatus) => void | Promise<void>) | undefined;
  readonly onLocalStopped?: ((status: LocalSidecarStatus) => void | Promise<void>) | undefined;
  readonly onConnectedRemote?: ((remoteUrl: string) => void | Promise<void>) | undefined;
  readonly onModeSelected?: ((mode: DesktopWorkspaceMode) => void) | undefined;
}

const DEFAULT_OFFLINE_STATUS: LocalSidecarStatus = {
  running: false, url: null, port: null, pid: null, secret: null,
  dataDir: null, serverInstanceId: null, cloudSyncWarning: null,
};

function defaultCheckCloudSync(dataDir: string): Promise<CloudSyncCheckResult> {
  if (!resolveTauriRuntimeBridge()) {
    return Promise.resolve({ isCloudSynced: false, provider: null, resolvedPath: dataDir });
  }
  return checkDataDirCloudSync(dataDir);
}

function LocalModePanel({
  dataDir,
  status,
  cloudSyncResult,
  busy,
  onDataDirChange,
  onCheckDataDir,
  onStartLocal,
  onStopLocal,
}: {
  readonly dataDir: string;
  readonly status: LocalSidecarStatus;
  readonly cloudSyncResult: CloudSyncCheckResult | null;
  readonly busy: boolean;
  readonly onDataDirChange: (value: string) => void;
  readonly onCheckDataDir: () => void;
  readonly onStartLocal: () => void;
  readonly onStopLocal: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isCloudSyncBlocked = cloudSyncResult?.isCloudSynced === true;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t("desktop.localModeDescription")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-64 flex-1">
          <Input
            aria-label={t("desktop.dataDirLabel")}
            onChange={(event) => onDataDirChange(event.target.value)}
            placeholder={t("desktop.dataDirPlaceholder")}
            value={dataDir}
          />
        </div>
        <Button data-testid="desktop-check-cloud-sync-btn" disabled={busy || !dataDir.trim()} onClick={onCheckDataDir} size="sm" variant="outline">
          <FolderIcon className="size-3.5" /><span>{t("desktop.checkDirAction")}</span>
        </Button>
      </div>
      {isCloudSyncBlocked && cloudSyncResult ? (
        <InlineCallout icon={<ShieldWarningIcon className="size-4" />} testId="desktop-cloud-sync-blocker" title={t("desktop.cloudSyncBlockTitle")} tone="danger">
          {t("desktop.cloudSyncBlockDescription", { path: cloudSyncResult.resolvedPath, provider: cloudSyncResult.provider ?? "" })}
        </InlineCallout>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button data-testid="desktop-start-sidecar-btn" disabled={busy || isCloudSyncBlocked} onClick={onStartLocal} size="sm">
          <PlayIcon className="size-3.5" /><span>{t("desktop.sidecarStartAction")}</span>
        </Button>
        {status.running ? (
          <Button data-testid="desktop-stop-sidecar-btn" disabled={busy} onClick={onStopLocal} size="sm" variant="outline">
            <StopIcon className="size-3.5" /><span>{t("desktop.sidecarStopAction")}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function useDesktopModeController(props: DesktopModeOnboardingProps) {
  const initialMode: DesktopWorkspaceMode = props.initialMode ?? "local";
  const [state, setState] = useState({
    mode: initialMode,
    dataDir: props.initialDataDir ?? "",
    remoteUrl: props.initialRemoteUrl ?? "",
    status: props.initialStatus ?? DEFAULT_OFFLINE_STATUS,
    cloudSyncResult: props.initialCloudSyncResult ?? null,
    busy: false,
    errorMessage: props.initialError ?? null,
  });

  const loadStatusFn = props.getSidecarStatus ?? getLocalSidecarStatus;
  const startSidecarFn = props.startSidecar ?? ((input: StartLocalSidecarInput) => startLocalSidecar(input));
  const stopSidecarFn = props.stopSidecar ?? (() => stopLocalSidecar());
  const checkCloudSyncFn = props.checkCloudSync ?? defaultCheckCloudSync;

  useEffect(() => {
    if (props.initialStatus) return;
    let cancelled = false;
    void loadStatusFn()
      .then((nextStatus) => {
        if (cancelled) return;
        setState((prev) => ({ ...prev, status: nextStatus, dataDir: prev.dataDir || nextStatus.dataDir || "" }));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState((prev) => ({ ...prev, errorMessage: error instanceof Error ? error.message : String(error) }));
      });
    return () => { cancelled = true; };
  }, [props.initialStatus, loadStatusFn]);

  const runAction = async (work: () => Promise<void>): Promise<void> => {
    setState((prev) => ({ ...prev, errorMessage: null, busy: true }));
    try {
      await work();
    } catch (error) {
      setState((prev) => ({ ...prev, errorMessage: error instanceof Error ? error.message : String(error) }));
    } finally {
      setState((prev) => ({ ...prev, busy: false }));
    }
  };

  const handleCheckDataDir = () => runAction(async () => {
    const trimmed = state.dataDir.trim();
    if (!trimmed) return;
    const checkResult = await checkCloudSyncFn(trimmed);
    setState((prev) => ({ ...prev, cloudSyncResult: checkResult }));
  });

  const handleStartLocal = () => runAction(async () => {
    const trimmed = state.dataDir.trim();
    if (trimmed) {
      const checkResult = await checkCloudSyncFn(trimmed);
      setState((prev) => ({ ...prev, cloudSyncResult: checkResult }));
      if (checkResult.isCloudSynced) return;
    }
    const started = await startSidecarFn({ ...(trimmed ? { dataDir: trimmed } : {}), allowCloudSync: false });
    setState((prev) => ({ ...prev, status: started }));
    if (started.running && started.url) {
      applyLocalSidecarConnection(started);
      await props.onLocalStarted?.(started);
    }
  });

  const handleStopLocal = () => runAction(async () => {
    const stopped = await stopSidecarFn();
    setState((prev) => ({ ...prev, status: stopped }));
    setSidecarSecret(null);
    await props.onLocalStopped?.(stopped);
  });

  const handleConnectRemote = () => runAction(async () => {
    const trimmedUrl = state.remoteUrl.trim();
    if (!trimmedUrl) return;
    if (props.onConnectedRemote) await props.onConnectedRemote(trimmedUrl);
    else applyRemoteDesktopConnection(trimmedUrl);
  });

  return { state, setState, handleCheckDataDir, handleStartLocal, handleStopLocal, handleConnectRemote };
}

export function DesktopModeOnboarding(props: DesktopModeOnboardingProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { state, setState, handleCheckDataDir, handleStartLocal, handleStopLocal, handleConnectRemote } =
    useDesktopModeController(props);

  const handleSelectMode = (nextMode: DesktopWorkspaceMode): void => {
    setState((prev) => ({ ...prev, mode: nextMode, errorMessage: null }));
    props.onModeSelected?.(nextMode);
  };

  const body = (
    <>
      <SegmentedControl aria-label={t("desktop.onboardingTitle")}>
        <SegmentedControlItem data-testid="desktop-mode-local-btn" onClick={() => handleSelectMode("local")} pressed={state.mode === "local"}>
          <DatabaseIcon className="size-3.5" /><span>{t("desktop.localModeTitle")}</span>
        </SegmentedControlItem>
        <SegmentedControlItem data-testid="desktop-mode-remote-btn" onClick={() => handleSelectMode("remote")} pressed={state.mode === "remote"}>
          <ServerIcon className="size-3.5" /><span>{t("desktop.remoteModeTitle")}</span>
        </SegmentedControlItem>
      </SegmentedControl>
      {state.mode === "local" ? (
        <LocalModePanel
          busy={state.busy} cloudSyncResult={state.cloudSyncResult} dataDir={state.dataDir}
          onCheckDataDir={() => void handleCheckDataDir()}
          onDataDirChange={(value) => setState((prev) => ({ ...prev, dataDir: value, cloudSyncResult: null }))}
          onStartLocal={() => void handleStartLocal()} onStopLocal={() => void handleStopLocal()} status={state.status}
        />
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("desktop.remoteModeDescription")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-64 flex-1">
              <Input
                aria-label={t("desktop.remoteUrlLabel")}
                onChange={(event) => setState((prev) => ({ ...prev, remoteUrl: event.target.value }))}
                placeholder={t("desktop.remoteUrlPlaceholder")} type="url" value={state.remoteUrl}
              />
            </div>
            <Button data-testid="desktop-connect-remote-btn" disabled={state.busy || !state.remoteUrl.trim()} onClick={() => void handleConnectRemote()} size="sm">
              <GlobeIcon className="size-3.5" /><span>{t("desktop.remoteConnectAction")}</span>
            </Button>
          </div>
        </div>
      )}
      {state.errorMessage ? (
        <InlineCallout icon={<AlertCircleIcon className="size-4" />} testId="desktop-onboarding-error" tone="danger">
          {t("desktop.statusErrorPrefix", { message: state.errorMessage })}
        </InlineCallout>
      ) : null}
    </>
  );

  if (props.bare) {
    return (
      <div className="flex flex-col gap-3.5 px-4 py-3.5 sm:px-5" data-testid="desktop-mode-onboarding">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MonitorIcon className="size-4 text-muted-foreground" />
            <span className="text-sm font-medium text-foreground">{t("desktop.onboardingTitle")}</span>
          </div>
          <Badge data-testid="desktop-sidecar-status-badge" variant={state.status.running ? "success" : "secondary"}>
            {state.status.running ? t("desktop.sidecarStatusRunning", { port: state.status.port ?? 0 }) : t("desktop.sidecarStatusStopped")}
          </Badge>
        </div>
        {body}
      </div>
    );
  }

  return (
    <Card data-testid="desktop-mode-onboarding">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MonitorIcon className="size-4 text-muted-foreground" />
            <CardTitle>{t("desktop.onboardingTitle")}</CardTitle>
          </div>
          <Badge data-testid="desktop-sidecar-status-badge" variant={state.status.running ? "success" : "secondary"}>
            {state.status.running ? t("desktop.sidecarStatusRunning", { port: state.status.port ?? 0 }) : t("desktop.sidecarStatusStopped")}
          </Badge>
        </div>
        <CardDescription>{t("desktop.onboardingSubtitle")}</CardDescription>
      </CardHeader>
      <CardPanel className="space-y-4">{body}</CardPanel>
    </Card>
  );
}
