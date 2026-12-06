import {
  LocalToRemoteMigrationError,
  migrateLocalToRemote,
  type LocalToRemoteMigrationMode,
  type MigrateLocalToRemoteInput,
  type MigrateLocalToRemoteResult,
  type MigrationCheckpoint,
  type MigrationClientLike,
  type MigrationProgressEvent,
  type MigrationProgressPhase,
} from "@inkade/desktop/bridge";
import { useInkadeTranslation } from "@inkade/i18n";
import { InkadeClient } from "@inkade/sdk";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import {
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
  Spinner,
} from "@inkade/ui";
import {
  AlertCircleIcon,
  CheckCircleIcon,
  CloudUploadIcon,
  RefreshIcon,
  TransferHorizontalIcon,
} from "@inkade/ui/icons";
import { useState } from "react";

export interface LocalToRemoteMigrationWizardProps {
  readonly localClient?: MigrationClientLike | undefined;
  readonly createRemoteClient?:
    | ((params: { readonly serverUrl: string; readonly token: string }) => MigrationClientLike)
    | undefined;
  readonly runMigration?: ((input: MigrateLocalToRemoteInput) => Promise<MigrateLocalToRemoteResult>) | undefined;
  readonly initialMode?: LocalToRemoteMigrationMode | undefined;
  readonly initialRemoteUrl?: string | undefined;
  readonly initialToken?: string | undefined;
  readonly onCompleted?: ((result: MigrateLocalToRemoteResult) => void) | undefined;
}

function createDefaultRemoteClient(params: {
  readonly serverUrl: string;
  readonly token: string;
}): MigrationClientLike {
  return new InkadeClient({
    baseUrl: params.serverUrl,
    token: params.token,
  });
}

/**
 * Mode C migration wizard orchestrating Local Standalone -> Self-Hosted Server migration
 * across both Blank Remote and Merge Existing strategies with resumable checkpoints.
 */
export function LocalToRemoteMigrationWizard(props: LocalToRemoteMigrationWizardProps) {
  const { t } = useInkadeTranslation();
  const sdkContext = useOptionalInkadeSdkContext();
  const [strategy, setStrategy] = useState<LocalToRemoteMigrationMode>(
    props.initialMode ?? "blank_remote",
  );
  const [remoteUrl, setRemoteUrl] = useState(props.initialRemoteUrl ?? "");
  const [token, setToken] = useState(props.initialToken ?? "");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<MigrationProgressEvent | null>(null);
  const [checkpoint, setCheckpoint] = useState<MigrationCheckpoint | null>(null);
  const [result, setResult] = useState<MigrateLocalToRemoteResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const resolvedLocalClient = props.localClient ?? sdkContext?.client ?? null;
  const runMigrationFn = props.runMigration ?? migrateLocalToRemote;
  const createRemoteClientFn = props.createRemoteClient ?? createDefaultRemoteClient;

  const translatePhase = (phase: MigrationProgressPhase): string => {
    switch (phase) {
      case "pulling_local":
        return t("desktop.phasePullingLocal");
      case "inspecting_remote":
        return t("desktop.phaseInspectingRemote");
      case "remapping":
        return t("desktop.phaseRemapping");
      case "uploading_blobs":
        return t("desktop.phaseUploadingBlobs");
      case "pushing_entities":
        return t("desktop.phasePushingEntities");
      case "migrating_attachments":
        return t("desktop.phaseMigratingAttachments");
      case "complete":
        return t("desktop.phaseComplete");
    }
  };

  const executeMigration = async (resumeCheckpoint: MigrationCheckpoint | null): Promise<void> => {
    const trimmedUrl = remoteUrl.trim();
    const trimmedToken = token.trim();
    if (!resolvedLocalClient || !trimmedUrl || !trimmedToken) return;

    setRunning(true);
    setErrorMessage(null);
    setResult(null);

    try {
      const remoteClient = createRemoteClientFn({
        serverUrl: trimmedUrl,
        token: trimmedToken,
      });
      const nextResult = await runMigrationFn({
        mode: strategy,
        localClient: resolvedLocalClient,
        remoteClient,
        ...(resumeCheckpoint ? { checkpoint: resumeCheckpoint } : {}),
        onProgress: (event) => setProgress(event),
      });
      setCheckpoint(nextResult.checkpoint);
      setResult(nextResult);
      props.onCompleted?.(nextResult);
    } catch (error) {
      if (error instanceof LocalToRemoteMigrationError) {
        setCheckpoint(error.checkpoint);
      }
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setRunning(false);
    }
  };

  const canSubmit = Boolean(resolvedLocalClient && remoteUrl.trim() && token.trim() && !running);
  const progressPercent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : 0;

  return (
    <Card data-testid="desktop-migration-wizard">
      <CardHeader>
        <div className="flex items-center gap-2">
          <TransferHorizontalIcon className="size-4 text-muted-foreground" />
          <CardTitle>{t("desktop.migrationTitle")}</CardTitle>
        </div>
        <CardDescription>{t("desktop.migrationSubtitle")}</CardDescription>
      </CardHeader>

      <CardPanel className="space-y-4">
        <div className="space-y-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("desktop.migrationModeLabel")}
          </span>
          <SegmentedControl aria-label={t("desktop.migrationModeLabel")}>
            <SegmentedControlItem
              data-testid="migration-mode-blank-btn"
              onClick={() => setStrategy("blank_remote")}
              pressed={strategy === "blank_remote"}
            >
              {t("desktop.modeBlankRemote")}
            </SegmentedControlItem>
            <SegmentedControlItem
              data-testid="migration-mode-merge-btn"
              onClick={() => setStrategy("merge_existing")}
              pressed={strategy === "merge_existing"}
            >
              {t("desktop.modeMergeExisting")}
            </SegmentedControlItem>
          </SegmentedControl>
          <p className="text-xs text-muted-foreground">
            {strategy === "blank_remote"
              ? t("desktop.modeBlankRemoteHint")
              : t("desktop.modeMergeExistingHint")}
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            aria-label={t("desktop.remoteServerUrlLabel")}
            onChange={(event) => setRemoteUrl(event.target.value)}
            placeholder={t("desktop.remoteServerUrlPlaceholder")}
            type="url"
            value={remoteUrl}
          />
          <Input
            aria-label={t("desktop.remoteTokenLabel")}
            onChange={(event) => setToken(event.target.value)}
            placeholder={t("desktop.remoteTokenPlaceholder")}
            type="password"
            value={token}
          />
        </div>

        {progress ? (
          <div className="space-y-1.5" data-testid="migration-progress">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                {t("desktop.progressSummary", {
                  phase: translatePhase(progress.phase),
                  done: progress.done,
                  total: progress.total,
                })}
              </span>
            </div>
            <div
              aria-label={t("desktop.migrationTitle")}
              aria-valuemax={100}
              aria-valuemin={0}
              aria-valuenow={progressPercent}
              className="h-2 w-full overflow-hidden rounded-full bg-muted"
              role="progressbar"
            >
              <div
                className="h-full bg-primary transition-[width] duration-[var(--duration-fast)] motion-reduce:transition-none"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            data-testid="migration-start-btn"
            disabled={!canSubmit}
            onClick={() => void executeMigration(null)}
            size="sm"
          >
            {running ? (
              <Spinner className="size-3.5" />
            ) : (
              <CloudUploadIcon className="size-3.5" />
            )}
            <span>{running ? t("desktop.migratingAction") : t("desktop.startMigrationAction")}</span>
          </Button>

          {checkpoint && !result ? (
            <Button
              data-testid="migration-resume-btn"
              disabled={!canSubmit}
              onClick={() => void executeMigration(checkpoint)}
              size="sm"
              variant="outline"
            >
              <RefreshIcon className="size-3.5" />
              <span>{t("desktop.resumeMigrationAction")}</span>
            </Button>
          ) : null}
        </div>

        {errorMessage ? (
          <InlineCallout
            icon={<AlertCircleIcon className="size-4" />}
            testId="migration-error-callout"
            tone="danger"
          >
            <div className="space-y-1">
              <p>{t("desktop.statusErrorPrefix", { message: errorMessage })}</p>
              {checkpoint ? (
                <p className="text-xs">
                  {t("desktop.checkpointSavedHint", {
                    attachments: checkpoint.completedAttachmentIds.length,
                    mutations: checkpoint.completedMutationIds.length,
                  })}
                </p>
              ) : null}
            </div>
          </InlineCallout>
        ) : null}

        {result ? (
          <InlineCallout
            icon={<CheckCircleIcon className="size-4" />}
            testId="migration-complete-summary"
            title={t("desktop.migrationCompleteTitle")}
            tone="info"
          >
            <ul className="space-y-1 text-xs">
              <li>{t("desktop.summaryMigratedEntities", { count: result.migratedEntities })}</li>
              <li>{t("desktop.summaryRemappedIds", { count: result.remappedIdsCount })}</li>
              <li>{t("desktop.summaryUploadedAttachments", { count: result.uploadedAttachments })}</li>
              <li>{t("desktop.summarySkippedAttachments", { count: result.skippedAttachments })}</li>
            </ul>
          </InlineCallout>
        ) : null}
      </CardPanel>
    </Card>
  );
}
