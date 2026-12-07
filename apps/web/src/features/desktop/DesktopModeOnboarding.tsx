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
import { useEffect, useState } from "react";
import { setSidecarSecret } from "../../lib/api.ts";
import {
  applyLocalSidecarConnection,
  applyRemoteDesktopConnection,
  type DesktopWorkspaceMode,
} from "../../lib/desktop-runtime.ts";

export type { DesktopWorkspaceMode };

export interface DesktopModeOnboardingProps {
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
  running: false,
  url: null,
  port: null,
  pid: null,
  secret: null,
  dataDir: null,
  serverInstanceId: null,
  cloudSyncWarning: null,
};

function defaultCheckCloudSync(dataDir: string): Promise<CloudSyncCheckResult> {
  if (!resolveTauriRuntimeBridge()) {
    return Promise.resolve({
      isCloudSynced: false,
      provider: null,
      resolvedPath: dataDir,
    });
  }
  return checkDataDirCloudSync(dataDir);
}

/**
 * First-run Desktop mode selector letting users choose between zero-setup Local Standalone mode
 * (with hard cloud-drive directory blocking) and connecting a Self-Hosted Inkade Server.
 */
export function DesktopModeOnboarding(props: DesktopModeOnboardingProps) {
  const { t } = useInkadeTranslation();
  const [mode, setMode] = useState<DesktopWorkspaceMode>(props.initialMode ?? "local");
  const [dataDir, setDataDir] = useState(props.initialDataDir ?? "");
  const [remoteUrl, setRemoteUrl] = useState(props.initialRemoteUrl ?? "");
  const [status, setStatus] = useState<LocalSidecarStatus>(
    props.initialStatus ?? DEFAULT_OFFLINE_STATUS,
  );
  const [cloudSyncResult, setCloudSyncResult] = useState<CloudSyncCheckResult | null>(
    props.initialCloudSyncResult ?? null,
  );
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(props.initialError ?? null);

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
        setStatus(nextStatus);
        if (nextStatus.dataDir) {
          const fallbackDir = nextStatus.dataDir;
          setDataDir((prev) => prev || fallbackDir);
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setErrorMessage(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [props.initialStatus, loadStatusFn]);

  const handleSelectMode = (nextMode: DesktopWorkspaceMode): void => {
    setMode(nextMode);
    setErrorMessage(null);
    props.onModeSelected?.(nextMode);
  };

  const handleCheckDataDir = async (): Promise<CloudSyncCheckResult | null> => {
    const trimmed = dataDir.trim();
    if (!trimmed) return null;
    setErrorMessage(null);
    setBusy(true);
    try {
      const checkResult = await checkCloudSyncFn(trimmed);
      setCloudSyncResult(checkResult);
      return checkResult;
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleStartLocal = async (): Promise<void> => {
    setErrorMessage(null);
    const trimmed = dataDir.trim();
    setBusy(true);
    try {
      if (trimmed) {
        const checkResult = await checkCloudSyncFn(trimmed);
        setCloudSyncResult(checkResult);
        if (checkResult.isCloudSynced) {
          return;
        }
      }
      const started = await startSidecarFn({
        ...(trimmed ? { dataDir: trimmed } : {}),
        allowCloudSync: false,
      });
      setStatus(started);
      if (started.running && started.url) {
        applyLocalSidecarConnection(started);
        await props.onLocalStarted?.(started);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleStopLocal = async (): Promise<void> => {
    setErrorMessage(null);
    setBusy(true);
    try {
      const stopped = await stopSidecarFn();
      setStatus(stopped);
      setSidecarSecret(null);
      await props.onLocalStopped?.(stopped);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleConnectRemote = async (): Promise<void> => {
    const trimmedUrl = remoteUrl.trim();
    if (!trimmedUrl) return;
    setErrorMessage(null);
    setBusy(true);
    try {
      if (props.onConnectedRemote) {
        await props.onConnectedRemote(trimmedUrl);
      } else {
        applyRemoteDesktopConnection(trimmedUrl);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const isCloudSyncBlocked = cloudSyncResult?.isCloudSynced === true;

  return (
    <Card data-testid="desktop-mode-onboarding">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MonitorIcon className="size-4 text-muted-foreground" />
            <CardTitle>{t("desktop.onboardingTitle")}</CardTitle>
          </div>
          <Badge
            data-testid="desktop-sidecar-status-badge"
            variant={status.running ? "success" : "secondary"}
          >
            {status.running
              ? t("desktop.sidecarStatusRunning", { port: status.port ?? 0 })
              : t("desktop.sidecarStatusStopped")}
          </Badge>
        </div>
        <CardDescription>{t("desktop.onboardingSubtitle")}</CardDescription>
      </CardHeader>

      <CardPanel className="space-y-4">
        <SegmentedControl aria-label={t("desktop.onboardingTitle")}>
          <SegmentedControlItem
            data-testid="desktop-mode-local-btn"
            onClick={() => handleSelectMode("local")}
            pressed={mode === "local"}
          >
            <DatabaseIcon className="size-3.5" />
            <span>{t("desktop.localModeTitle")}</span>
          </SegmentedControlItem>
          <SegmentedControlItem
            data-testid="desktop-mode-remote-btn"
            onClick={() => handleSelectMode("remote")}
            pressed={mode === "remote"}
          >
            <ServerIcon className="size-3.5" />
            <span>{t("desktop.remoteModeTitle")}</span>
          </SegmentedControlItem>
        </SegmentedControl>

        {mode === "local" ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{t("desktop.localModeDescription")}</p>

            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-64 flex-1">
                <Input
                  aria-label={t("desktop.dataDirLabel")}
                  onChange={(event) => {
                    setDataDir(event.target.value);
                    setCloudSyncResult(null);
                  }}
                  placeholder={t("desktop.dataDirPlaceholder")}
                  value={dataDir}
                />
              </div>
              <Button
                data-testid="desktop-check-cloud-sync-btn"
                disabled={busy || !dataDir.trim()}
                onClick={() => void handleCheckDataDir()}
                size="sm"
                variant="outline"
              >
                <FolderIcon className="size-3.5" />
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

            <div className="flex flex-wrap items-center gap-2">
              <Button
                data-testid="desktop-start-sidecar-btn"
                disabled={busy || isCloudSyncBlocked}
                onClick={() => void handleStartLocal()}
                size="sm"
              >
                <PlayIcon className="size-3.5" />
                <span>{t("desktop.sidecarStartAction")}</span>
              </Button>
              {status.running ? (
                <Button
                  data-testid="desktop-stop-sidecar-btn"
                  disabled={busy}
                  onClick={() => void handleStopLocal()}
                  size="sm"
                  variant="outline"
                >
                  <StopIcon className="size-3.5" />
                  <span>{t("desktop.sidecarStopAction")}</span>
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{t("desktop.remoteModeDescription")}</p>

            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-64 flex-1">
                <Input
                  aria-label={t("desktop.remoteUrlLabel")}
                  onChange={(event) => setRemoteUrl(event.target.value)}
                  placeholder={t("desktop.remoteUrlPlaceholder")}
                  type="url"
                  value={remoteUrl}
                />
              </div>
              <Button
                data-testid="desktop-connect-remote-btn"
                disabled={busy || !remoteUrl.trim()}
                onClick={() => void handleConnectRemote()}
                size="sm"
              >
                <GlobeIcon className="size-3.5" />
                <span>{t("desktop.remoteConnectAction")}</span>
              </Button>
            </div>
          </div>
        )}

        {errorMessage ? (
          <InlineCallout
            icon={<AlertCircleIcon className="size-4" />}
            testId="desktop-onboarding-error"
            tone="danger"
          >
            {t("desktop.statusErrorPrefix", { message: errorMessage })}
          </InlineCallout>
        ) : null}
      </CardPanel>
    </Card>
  );
}
