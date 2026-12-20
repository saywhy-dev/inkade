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
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
  CopyButton,
  InlineCallout,
  resolveUserFacingError,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { AlertCircleIcon, DatabaseIcon, MonitorIcon, ServerIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useState } from "react";
import { setSidecarSecret } from "../../lib/api.ts";
import {
  applyLocalSidecarConnection,
  applyRemoteDesktopConnection,
  type DesktopWorkspaceMode,
} from "../../lib/desktop-runtime.ts";
import { LocalModePanel, RemoteModePanel } from "./DesktopModePanels.tsx";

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

function useDesktopModeController(props: DesktopModeOnboardingProps) {
  const initialMode: DesktopWorkspaceMode = props.initialMode ?? "local";
  const resolvedInitialError = props.initialError
    ? resolveUserFacingError(props.initialError)
    : null;
  const [state, setState] = useState({
    mode: initialMode,
    dataDir: props.initialDataDir ?? "",
    remoteUrl: props.initialRemoteUrl ?? "",
    status: props.initialStatus ?? DEFAULT_OFFLINE_STATUS,
    cloudSyncResult: props.initialCloudSyncResult ?? null,
    busy: false,
    errorMessage: resolvedInitialError?.description ?? null,
    errorDetail: resolvedInitialError?.technicalDetail ?? null,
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
        const resolved = resolveUserFacingError(error);
        setState((prev) => ({
          ...prev,
          errorMessage: resolved.description,
          errorDetail: resolved.technicalDetail ?? null,
        }));
      });
    return () => { cancelled = true; };
  }, [props.initialStatus, loadStatusFn]);

  const runAction = async (work: () => Promise<void>): Promise<void> => {
    setState((prev) => ({ ...prev, errorMessage: null, errorDetail: null, busy: true }));
    try {
      await work();
    } catch (error) {
      const resolved = resolveUserFacingError(error);
      setState((prev) => ({
        ...prev,
        errorMessage: resolved.description,
        errorDetail: resolved.technicalDetail ?? null,
      }));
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

function DesktopModeStatusBadge({
  status,
  advancedOpen,
}: {
  readonly status: LocalSidecarStatus;
  readonly advancedOpen: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  let label: string;
  if (!status.running) {
    label = t("desktop.localEngineStopped");
  } else if (advancedOpen && status.port !== null) {
    label = t("desktop.localEngineRunning", { port: status.port });
  } else {
    label = t("desktop.localEngineRunningCompact");
  }
  return (
    <Badge data-testid="desktop-sidecar-status-badge" variant={status.running ? "success" : "secondary"}>
      {label}
    </Badge>
  );
}

/**
 * First-run desktop entry point: local usage starts with a single click, and every storage /
 * cloud-drive concern lives behind one explicit disclosure instead of walling the first screen
 * with operational jargon.
 */
export function DesktopModeOnboarding(props: DesktopModeOnboardingProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { state, setState, handleCheckDataDir, handleStartLocal, handleStopLocal, handleConnectRemote } =
    useDesktopModeController(props);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const handleSelectMode = (nextMode: DesktopWorkspaceMode): void => {
    setState((prev) => ({ ...prev, mode: nextMode, errorMessage: null, errorDetail: null }));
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
          advancedOpen={advancedOpen}
          busy={state.busy}
          cloudSyncResult={state.cloudSyncResult}
          dataDir={state.dataDir}
          onCheckDataDir={() => void handleCheckDataDir()}
          onDataDirChange={(value) => setState((prev) => ({ ...prev, dataDir: value, cloudSyncResult: null }))}
          onOpenAdvanced={() => setAdvancedOpen((prev) => !prev)}
          onStartLocal={() => void handleStartLocal()}
          onStopLocal={() => void handleStopLocal()}
          status={state.status}
        />
      ) : (
        <RemoteModePanel
          busy={state.busy}
          onConnectRemote={() => void handleConnectRemote()}
          onRemoteUrlChange={(value) => setState((prev) => ({ ...prev, remoteUrl: value }))}
          remoteUrl={state.remoteUrl}
        />
      )}
      {state.errorMessage ? (
        <InlineCallout icon={<AlertCircleIcon className="size-4" />} testId="desktop-onboarding-error" tone="danger">
          <div className="flex flex-col gap-1">
            <p>{t("desktop.statusErrorPrefix", { message: state.errorMessage })}</p>
            {state.errorDetail ? (
              <details className="text-[11px] opacity-90">
                <summary className="cursor-pointer select-none">{t("common.errorTechnicalDetails")}</summary>
                <div className="mt-1 flex flex-col gap-1.5">
                  <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono">
                    {state.errorDetail}
                  </pre>
                  <div className="flex justify-end">
                    <CopyButton
                      copiedLabel={t("errors.technicalDetailsCopied")}
                      label={t("errors.copyTechnicalDetails")}
                      showLabel
                      size="xs"
                      value={state.errorDetail}
                      variant="outline"
                    />
                  </div>
                </div>
              </details>
            ) : null}
          </div>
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
          <DesktopModeStatusBadge advancedOpen={advancedOpen} status={state.status} />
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
          <DesktopModeStatusBadge advancedOpen={advancedOpen} status={state.status} />
        </div>
        <CardDescription>{t("desktop.onboardingSubtitle")}</CardDescription>
      </CardHeader>
      <CardPanel className="space-y-4">{body}</CardPanel>
    </Card>
  );
}
