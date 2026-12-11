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
import type React from "react";
import { useState } from "react";

export interface LocalToRemoteMigrationWizardProps {
  readonly bare?: boolean | undefined;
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

function createDefaultRemoteClient(params: { readonly serverUrl: string; readonly token: string }): MigrationClientLike {
  return new InkadeClient({ baseUrl: params.serverUrl, token: params.token });
}

function translateMigrationPhase(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  phase: MigrationProgressPhase,
): string {
  switch (phase) {
    case "pulling_local": return t("desktop.phasePullingLocal");
    case "inspecting_remote": return t("desktop.phaseInspectingRemote");
    case "remapping": return t("desktop.phaseRemapping");
    case "uploading_blobs": return t("desktop.phaseUploadingBlobs");
    case "pushing_entities": return t("desktop.phasePushingEntities");
    case "migrating_attachments": return t("desktop.phaseMigratingAttachments");
    case "complete": return t("desktop.phaseComplete");
  }
}

function MigrationOutcomeBanners({
  progress,
  errorMessage,
  checkpoint,
  result,
}: {
  readonly progress: MigrationProgressEvent | null;
  readonly errorMessage: string | null;
  readonly checkpoint: MigrationCheckpoint | null;
  readonly result: MigrateLocalToRemoteResult | null;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const progressPercent =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;

  return (
    <>
      {progress ? (
        <div className="space-y-1.5" data-testid="migration-progress">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{t("desktop.progressSummary", { phase: translateMigrationPhase(t, progress.phase), done: progress.done, total: progress.total })}</span>
          </div>
          <div aria-label={t("desktop.migrationTitle")} aria-valuemax={100} aria-valuemin={0} aria-valuenow={progressPercent} className="h-2 w-full overflow-hidden rounded-full bg-muted" role="progressbar">
            <div className="h-full bg-primary transition-[width] duration-[var(--duration-fast)] motion-reduce:transition-none" style={{ width: `${progressPercent}%` }} />
          </div>
        </div>
      ) : null}
      {errorMessage ? (
        <InlineCallout icon={<AlertCircleIcon className="size-4" />} testId="migration-error-callout" tone="danger">
          <div className="space-y-1">
            <p>{t("desktop.statusErrorPrefix", { message: errorMessage })}</p>
            {checkpoint ? (
              <p className="text-xs">{t("desktop.checkpointSavedHint", { attachments: checkpoint.completedAttachmentIds.length, mutations: checkpoint.completedMutationIds.length })}</p>
            ) : null}
          </div>
        </InlineCallout>
      ) : null}
      {result ? (
        <InlineCallout icon={<CheckCircleIcon className="size-4" />} testId="migration-complete-summary" title={t("desktop.migrationCompleteTitle")} tone="info">
          <ul className="space-y-1 text-xs">
            <li>{t("desktop.summaryMigratedEntities", { count: result.migratedEntities })}</li>
            <li>{t("desktop.summaryRemappedIds", { count: result.remappedIdsCount })}</li>
            <li>{t("desktop.summaryUploadedAttachments", { count: result.uploadedAttachments })}</li>
            <li>{t("desktop.summarySkippedAttachments", { count: result.skippedAttachments })}</li>
          </ul>
        </InlineCallout>
      ) : null}
    </>
  );
}

export function LocalToRemoteMigrationWizard(props: LocalToRemoteMigrationWizardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sdkContext = useOptionalInkadeSdkContext();
  const [state, setState] = useState<{
    readonly strategy: LocalToRemoteMigrationMode;
    readonly remoteUrl: string;
    readonly token: string;
    readonly running: boolean;
    readonly progress: MigrationProgressEvent | null;
    readonly checkpoint: MigrationCheckpoint | null;
    readonly result: MigrateLocalToRemoteResult | null;
    readonly errorMessage: string | null;
  }>({
    strategy: props.initialMode ?? "blank_remote",
    remoteUrl: props.initialRemoteUrl ?? "",
    token: props.initialToken ?? "",
    running: false, progress: null, checkpoint: null, result: null, errorMessage: null,
  });

  const resolvedLocalClient = props.localClient ?? sdkContext?.client ?? null;
  const runMigrationFn = props.runMigration ?? migrateLocalToRemote;
  const createRemoteClientFn = props.createRemoteClient ?? createDefaultRemoteClient;

  const executeMigration = async (resumeCheckpoint: MigrationCheckpoint | null): Promise<void> => {
    const trimmedUrl = state.remoteUrl.trim();
    const trimmedToken = state.token.trim();
    if (!resolvedLocalClient || !trimmedUrl || !trimmedToken) return;
    setState((prev) => ({ ...prev, running: true, errorMessage: null, result: null }));
    try {
      const remoteClient = createRemoteClientFn({ serverUrl: trimmedUrl, token: trimmedToken });
      const nextResult = await runMigrationFn({
        mode: state.strategy, localClient: resolvedLocalClient, remoteClient,
        ...(resumeCheckpoint ? { checkpoint: resumeCheckpoint } : {}),
        onProgress: (event) => setState((prev) => ({ ...prev, progress: event })),
      });
      setState((prev) => ({ ...prev, checkpoint: nextResult.checkpoint, result: nextResult }));
      props.onCompleted?.(nextResult);
    } catch (error) {
      setState((prev) => ({
        ...prev,
        checkpoint: error instanceof LocalToRemoteMigrationError ? error.checkpoint : prev.checkpoint,
        errorMessage: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      setState((prev) => ({ ...prev, running: false }));
    }
  };

  const canSubmit = Boolean(resolvedLocalClient && state.remoteUrl.trim() && state.token.trim() && !state.running);

  const controls = (
    <>
      <div className="space-y-2">
        <span className="text-xs font-medium text-muted-foreground">{t("desktop.migrationModeLabel")}</span>
        <SegmentedControl aria-label={t("desktop.migrationModeLabel")}>
          <SegmentedControlItem data-testid="migration-mode-blank-btn" onClick={() => setState((p) => ({ ...p, strategy: "blank_remote" }))} pressed={state.strategy === "blank_remote"}>{t("desktop.modeBlankRemote")}</SegmentedControlItem>
          <SegmentedControlItem data-testid="migration-mode-merge-btn" onClick={() => setState((p) => ({ ...p, strategy: "merge_existing" }))} pressed={state.strategy === "merge_existing"}>{t("desktop.modeMergeExisting")}</SegmentedControlItem>
        </SegmentedControl>
        <p className="text-xs text-muted-foreground">
          {state.strategy === "blank_remote" ? t("desktop.modeBlankRemoteHint") : t("desktop.modeMergeExistingHint")}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input aria-label={t("desktop.remoteServerUrlLabel")} onChange={(e) => setState((p) => ({ ...p, remoteUrl: e.target.value }))} placeholder={t("desktop.remoteServerUrlPlaceholder")} type="url" value={state.remoteUrl} />
        <Input aria-label={t("desktop.remoteTokenLabel")} onChange={(e) => setState((p) => ({ ...p, token: e.target.value }))} placeholder={t("desktop.remoteTokenPlaceholder")} type="password" value={state.token} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button data-testid="migration-start-btn" disabled={!canSubmit} onClick={() => void executeMigration(null)} size="sm">
          {state.running ? <Spinner className="size-3.5" /> : <CloudUploadIcon className="size-3.5" />}
          <span>{state.running ? t("desktop.migratingAction") : t("desktop.startMigrationAction")}</span>
        </Button>
        {state.checkpoint && !state.result ? (
          <Button data-testid="migration-resume-btn" disabled={!canSubmit} onClick={() => void executeMigration(state.checkpoint)} size="sm" variant="outline">
            <RefreshIcon className="size-3.5" /><span>{t("desktop.resumeMigrationAction")}</span>
          </Button>
        ) : null}
      </div>
      <MigrationOutcomeBanners checkpoint={state.checkpoint} errorMessage={state.errorMessage} progress={state.progress} result={state.result} />
    </>
  );

  if (props.bare) {
    return (
      <div className="flex flex-col gap-3.5 px-4 py-3.5 sm:px-5" data-testid="desktop-migration-wizard">
        {controls}
      </div>
    );
  }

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
        {controls}
      </CardPanel>
    </Card>
  );
}
