import {
  LocalToRemoteMigrationError,
  migrateLocalToRemote,
  type LocalToRemoteMigrationMode,
  type MigrateLocalToRemoteInput,
  type MigrateLocalToRemoteResult,
  type MigrationCheckpoint,
  type MigrationClientLike,
  type MigrationTargetPreflight,
  type MigrationProgressEvent,
  type MigrationProgressPhase,
} from "@inkade/desktop/bridge";
import { useInkadeTranslation } from "@inkade/i18n";
import { InkadeClient, isLikelyNetworkError } from "@inkade/sdk";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import {
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
  Checkbox,
  CopyButton,
  InlineCallout,
  Input,
  resolveUserFacingError,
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
import { useEffect, useRef, useState } from "react";
import {
  CORE_ENTITY_TYPES,
  MIGRATION_TARGET_STATES,
  SYNC_CHANGELOG_OPS,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_PULL_MODES,
} from "@inkade/core";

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

interface PreflightTargetSnapshot {
  readonly serverUrl: string;
  readonly token: string;
  readonly strategy: LocalToRemoteMigrationMode;
}

interface LocalSourceCountsDiagnostic {
  readonly kind: "offline" | "error";
  readonly message: string;
  readonly detail: string | null;
}

interface LocalSourceCountsResult {
  readonly counts: { readonly docs: number; readonly tasks: number; readonly attachments: number } | null;
  readonly diagnostic: LocalSourceCountsDiagnostic | null;
}

interface MigrationWizardState {
  readonly strategy: LocalToRemoteMigrationMode;
  readonly remoteUrl: string;
  readonly token: string;
  readonly running: boolean;
  readonly progress: MigrationProgressEvent | null;
  readonly checkpoint: MigrationCheckpoint | null;
  readonly result: MigrateLocalToRemoteResult | null;
  readonly errorMessage: string | null;
  readonly errorDetail: string | null;
  readonly errorCode: string | null;
  readonly preflight: MigrationTargetPreflight | null;
  readonly preflightFor: PreflightTargetSnapshot | null;
  readonly preflightLoading: boolean;
  readonly allowClearPristineSeeds: boolean;
  readonly localSourceCounts: { readonly docs: number; readonly tasks: number; readonly attachments: number } | null;
  readonly localSourceDiagnostic: LocalSourceCountsDiagnostic | null;
}

function toPreflightSnapshot(state: Pick<MigrationWizardState, "remoteUrl" | "token" | "strategy">): PreflightTargetSnapshot {
  return {
    serverUrl: state.remoteUrl.trim(),
    token: state.token.trim(),
    strategy: state.strategy,
  };
}

function samePreflightSnapshot(
  left: PreflightTargetSnapshot | null,
  right: PreflightTargetSnapshot | null,
): boolean {
  if (!left || !right) return false;
  return (
    left.serverUrl === right.serverUrl &&
    left.token === right.token &&
    left.strategy === right.strategy
  );
}

function isPreflightCurrent(
  state: MigrationWizardState,
  snapshot: PreflightTargetSnapshot,
): boolean {
  if (state.preflightLoading || !state.preflight || !state.preflightFor) return false;
  return samePreflightSnapshot(state.preflightFor, snapshot);
}

type LocalPullWithSignal = (
  input: Parameters<MigrationClientLike["sync"]["pull"]>[0],
  options?: { readonly signal?: AbortSignal | undefined },
) => ReturnType<MigrationClientLike["sync"]["pull"]>;

type PreflightWithSignal = (options?: {
  readonly signal?: AbortSignal | undefined;
}) => Promise<MigrationTargetPreflight>;

async function readLocalSourceCounts(
  localClient: MigrationClientLike | null,
  signal: AbortSignal | undefined,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): Promise<LocalSourceCountsResult> {
  if (!localClient?.sync?.pull) return { counts: null, diagnostic: null };
  try {
    const pullWithSignal: LocalPullWithSignal = localClient.sync.pull.bind(localClient);
    const pull = await pullWithSignal(
      {
        clientId: "preflight-preview",
        minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        mode: SYNC_PULL_MODES.byKey.BootstrapFull,
        lastSyncSeq: 0,
      },
      signal ? { signal } : undefined,
    );
    let docs = 0;
    let tasks = 0;
    let attachments = 0;
    for (const entry of pull.entries) {
      if (entry.op !== SYNC_CHANGELOG_OPS.byKey.Put) continue;
      if (entry.entityType === CORE_ENTITY_TYPES.byKey.Document) docs += 1;
      else if (entry.entityType === CORE_ENTITY_TYPES.byKey.Task) tasks += 1;
      else if (entry.entityType === CORE_ENTITY_TYPES.byKey.AttachmentMeta) attachments += 1;
    }
    return { counts: { docs, tasks, attachments }, diagnostic: null };
  } catch (err) {
    if (signal?.aborted) return { counts: null, diagnostic: null };
    if (isLikelyNetworkError(err)) {
      return {
        counts: null,
        diagnostic: {
          kind: "offline",
          message: t("settings.migrationSourceCountOffline"),
          detail: null,
        },
      };
    }
    const resolved = resolveUserFacingError(err);
    return {
      counts: null,
      diagnostic: {
        kind: "error",
        message: t("settings.migrationSourceCountFailed", { message: resolved.description }),
        detail: resolved.technicalDetail ?? null,
      },
    };
  }
}

function createPreflightRunner(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  state: MigrationWizardState,
  localClient: MigrationClientLike | null,
  createRemoteClient: (params: { readonly serverUrl: string; readonly token: string }) => MigrationClientLike,
  setState: React.Dispatch<React.SetStateAction<MigrationWizardState>>,
  requestSeqRef: React.MutableRefObject<number>,
  abortRef: React.MutableRefObject<AbortController | null>,
): () => Promise<void> {
  return async () => {
    const snapshot = toPreflightSnapshot(state);
    const { serverUrl, token } = snapshot;
    if (!serverUrl || !token) return;
    abortRef.current?.abort();
    const requestId = requestSeqRef.current + 1;
    requestSeqRef.current = requestId;
    const controller = new AbortController();
    abortRef.current = controller;
    setState((prev) => ({
      ...prev,
      preflightLoading: true,
      errorMessage: null,
      errorDetail: null,
      errorCode: null,
      preflight: null,
      preflightFor: null,
      localSourceCounts: null,
      localSourceDiagnostic: null,
      allowClearPristineSeeds: false,
    }));
    const isLatest = (): boolean =>
      requestSeqRef.current === requestId && !controller.signal.aborted;
    try {
      const remoteClient = createRemoteClient({ serverUrl, token });
      if (!remoteClient.migration) {
        if (!isLatest()) return;
        setState((prev) => {
          if (!samePreflightSnapshot(toPreflightSnapshot(prev), snapshot)) return prev;
          return {
            ...prev,
            preflightLoading: false,
            errorMessage: t("desktop.preflightUnavailable"),
            errorDetail: null,
            errorCode: null,
          };
        });
        return;
      }
      const preflightWithSignal: PreflightWithSignal = remoteClient.migration.preflight.bind(remoteClient.migration);
      const [result, localCounts] = await Promise.all([
        preflightWithSignal({ signal: controller.signal }),
        readLocalSourceCounts(localClient, controller.signal, t),
      ]);
      if (!isLatest()) return;
      setState((prev) => {
        if (!samePreflightSnapshot(toPreflightSnapshot(prev), snapshot)) return prev;
        return {
          ...prev,
          preflight: result,
          preflightFor: snapshot,
          localSourceCounts: localCounts.counts,
          localSourceDiagnostic: localCounts.diagnostic,
          preflightLoading: false,
          allowClearPristineSeeds: false,
        };
      });
    } catch (error) {
      if (!isLatest()) return;
      const resolved = resolveUserFacingError(error);
      setState((prev) => {
        if (!samePreflightSnapshot(toPreflightSnapshot(prev), snapshot)) return prev;
        return {
          ...prev,
          preflightLoading: false,
          preflight: null,
          preflightFor: null,
          errorMessage: resolved.description,
          errorDetail: resolved.technicalDetail ?? null,
        };
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };
}

async function executeWizardMigration(
  state: MigrationWizardState,
  resolvedLocalClient: MigrationClientLike,
  createRemoteClient: (params: { readonly serverUrl: string; readonly token: string }) => MigrationClientLike,
  runMigration: (input: MigrateLocalToRemoteInput) => Promise<MigrateLocalToRemoteResult>,
  resumeCheckpoint: MigrationCheckpoint | null,
  setState: React.Dispatch<React.SetStateAction<MigrationWizardState>>,
  onCompleted: ((result: MigrateLocalToRemoteResult) => void) | undefined,
): Promise<void> {
  const snapshot = toPreflightSnapshot(state);
  if (!snapshot.serverUrl || !snapshot.token) return;
  if (!isPreflightCurrent(state, snapshot)) return;
  const allowClearPristineSeeds =
    state.strategy === "blank_remote" &&
    state.preflight?.state === MIGRATION_TARGET_STATES.byKey.PristineSeededOnly &&
    state.allowClearPristineSeeds;
  if (state.allowClearPristineSeeds && !allowClearPristineSeeds) {
    setState((prev) => ({ ...prev, allowClearPristineSeeds: false }));
  }
  setState((prev) => ({ ...prev, running: true, errorMessage: null, errorDetail: null, errorCode: null, result: null }));
  try {
    const remoteClient = createRemoteClient({ serverUrl: snapshot.serverUrl, token: snapshot.token });
    const nextResult = await runMigration({
      mode: state.strategy, localClient: resolvedLocalClient, remoteClient,
      ...(allowClearPristineSeeds ? { blankRemoteSeedPolicy: "clear_pristine_seeds" as const } : {}),
      ...(resumeCheckpoint ? { checkpoint: resumeCheckpoint } : {}),
      onProgress: (event) => setState((prev) => ({ ...prev, progress: event })),
    });
    setState((prev) => ({ ...prev, checkpoint: nextResult.checkpoint, result: nextResult }));
    onCompleted?.(nextResult);
  } catch (error) {
    const resolved = resolveUserFacingError(error, { isWriteOperation: true });
    setState((prev) => ({
      ...prev,
      checkpoint: error instanceof LocalToRemoteMigrationError ? error.checkpoint : prev.checkpoint,
      errorMessage: resolved.description,
      errorDetail: resolved.technicalDetail ?? null,
      errorCode: error instanceof LocalToRemoteMigrationError ? error.code : null,
    }));
  } finally {
    setState((prev) => ({ ...prev, running: false }));
  }
}

function MigrationPreflightCallout({
  allowClearPristineSeeds,
  onToggleClear,
  preflight,
  t,
}: {
  readonly allowClearPristineSeeds: boolean;
  readonly onToggleClear: (checked: boolean) => void;
  readonly preflight: MigrationTargetPreflight;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): React.ReactElement {
  return (
    <InlineCallout
      icon={<AlertCircleIcon className="size-4" />}
      testId="migration-preflight-callout"
      tone={preflight.state === MIGRATION_TARGET_STATES.byKey.HasUserContent ? "danger" : "info"}
    >
      <div className="space-y-1.5">
        {preflight.state === MIGRATION_TARGET_STATES.byKey.TrulyEmpty ? <p>{t("desktop.preflightTrulyEmpty")}</p> : null}
        {preflight.state === MIGRATION_TARGET_STATES.byKey.PristineSeededOnly ? (
          <>
            <p>{t("desktop.preflightPristineSeeds", { count: preflight.pristineSeedDocuments.length, titles: preflight.pristineSeedDocuments.map((seed) => seed.title).join(", ") })}</p>
            <div className="flex items-center gap-2 text-xs">
              <Checkbox
                checked={allowClearPristineSeeds}
                data-testid="migration-clear-seeds-checkbox"
                onCheckedChange={onToggleClear}
              />
              <span>{t("desktop.clearPristineSeedsLabel")}</span>
            </div>
          </>
        ) : null}
        {preflight.state === MIGRATION_TARGET_STATES.byKey.HasUserContent ? (
          <p>{t("desktop.preflightHasUserContent", { documents: preflight.userDocumentCount, tasks: preflight.userTaskCount, projects: preflight.userProjectCount })}</p>
        ) : null}
      </div>
    </InlineCallout>
  );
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
  errorDetail,
  checkpoint,
  result,
}: {
  readonly progress: MigrationProgressEvent | null;
  readonly errorMessage: string | null;
  readonly errorDetail: string | null;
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
            {errorDetail ? (
              <details className="text-[11px] opacity-90">
                <summary className="cursor-pointer select-none">{t("common.errorTechnicalDetails")}</summary>
                <div className="mt-1 flex flex-col gap-1.5">
                  <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono">
                    {errorDetail}
                  </pre>
                  <div className="flex justify-end">
                    <CopyButton
                      copiedLabel={t("errors.technicalDetailsCopied")}
                      label={t("errors.copyTechnicalDetails")}
                      showLabel
                      size="xs"
                      value={errorDetail}
                      variant="outline"
                    />
                  </div>
                </div>
              </details>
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
  const [state, setState] = useState<MigrationWizardState>({
    strategy: props.initialMode ?? "blank_remote",
    remoteUrl: props.initialRemoteUrl ?? "",
    token: props.initialToken ?? "",
    running: false, progress: null, checkpoint: null, result: null, errorMessage: null, errorDetail: null, errorCode: null,
    preflight: null, preflightFor: null, preflightLoading: false, allowClearPristineSeeds: false, localSourceCounts: null, localSourceDiagnostic: null,
  });
  const preflightRequestSeqRef = useRef(0);
  const preflightAbortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      preflightRequestSeqRef.current += 1;
      preflightAbortRef.current?.abort();
      preflightAbortRef.current = null;
    },
    [],
  );

  const resolvedLocalClient = props.localClient ?? sdkContext?.client ?? null;
  const runMigrationFn = props.runMigration ?? migrateLocalToRemote;
  const createRemoteClientFn = props.createRemoteClient ?? createDefaultRemoteClient;

  const executeMigration = (resumeCheckpoint: MigrationCheckpoint | null): Promise<void> => {
    if (!resolvedLocalClient) return Promise.resolve();
    return executeWizardMigration(
      state, resolvedLocalClient, createRemoteClientFn, runMigrationFn,
      resumeCheckpoint, setState, props.onCompleted,
    );
  };

  const currentSnapshot = toPreflightSnapshot(state);
  const preflightMatchesCurrentInput = isPreflightCurrent(state, currentSnapshot);
  const canSubmit = Boolean(
    resolvedLocalClient &&
      currentSnapshot.serverUrl &&
      currentSnapshot.token &&
      !state.running &&
      preflightMatchesCurrentInput,
  );

  const invalidatePreflight = (patch: Partial<Pick<typeof state, "strategy" | "remoteUrl" | "token">>): void => {
    preflightRequestSeqRef.current += 1;
    preflightAbortRef.current?.abort();
    preflightAbortRef.current = null;
    setState((prev) => ({
      ...prev,
      ...patch,
      preflight: null,
      preflightFor: null,
      preflightLoading: false,
      localSourceCounts: null,
      localSourceDiagnostic: null,
      allowClearPristineSeeds: false,
    }));
  };

  const runPreflight = createPreflightRunner(
    t,
    state,
    resolvedLocalClient,
    createRemoteClientFn,
    setState,
    preflightRequestSeqRef,
    preflightAbortRef,
  );

  const preflightCallout = state.preflight ? (
    <MigrationPreflightCallout
      allowClearPristineSeeds={state.allowClearPristineSeeds}
      onToggleClear={(checked) => setState((prev) => ({ ...prev, allowClearPristineSeeds: checked }))}
      preflight={state.preflight}
      t={t}
    />
  ) : null;

  const controls = (
    <>
      <div className="space-y-2">
        <span className="text-xs font-medium text-muted-foreground">{t("desktop.migrationModeLabel")}</span>
        <SegmentedControl aria-label={t("desktop.migrationModeLabel")}>
          <SegmentedControlItem data-testid="migration-mode-blank-btn" onClick={() => invalidatePreflight({ strategy: "blank_remote" })} pressed={state.strategy === "blank_remote"}>{t("desktop.modeBlankRemote")}</SegmentedControlItem>
          <SegmentedControlItem data-testid="migration-mode-merge-btn" onClick={() => invalidatePreflight({ strategy: "merge_existing" })} pressed={state.strategy === "merge_existing"}>{t("desktop.modeMergeExisting")}</SegmentedControlItem>
        </SegmentedControl>
        <p className="text-xs text-muted-foreground">
          {state.strategy === "blank_remote" ? t("desktop.modeBlankRemoteHint") : t("desktop.modeMergeExistingHint")}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input aria-label={t("desktop.remoteServerUrlLabel")} autoComplete="off" name="migration-remote-url" onChange={(e) => invalidatePreflight({ remoteUrl: e.target.value })} placeholder={t("desktop.remoteServerUrlPlaceholder")} type="url" value={state.remoteUrl} />
        <Input aria-label={t("desktop.remoteTokenLabel")} autoComplete="new-password" name="migration-remote-token" onChange={(e) => invalidatePreflight({ token: e.target.value })} placeholder={t("desktop.remoteTokenPlaceholder")} type="password" value={state.token} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button data-testid="migration-preflight-btn" disabled={!resolvedLocalClient || !state.remoteUrl.trim() || !state.token.trim() || state.running || state.preflightLoading} onClick={() => void runPreflight()} size="sm" variant="outline">
          <span>{state.preflightLoading ? t("desktop.preflightChecking") : t("desktop.preflightAction")}</span>
        </Button>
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
      <p className="text-xs text-muted-foreground" data-testid="migration-source-preserved-notice">
        {t("settings.migrationSourcePreservedNotice")}
      </p>
      {state.localSourceCounts ? (
        <p className="text-xs text-foreground" data-testid="migration-local-source-summary">
          {t("settings.migrationSourceSummary", state.localSourceCounts)}
        </p>
      ) : null}
      {state.localSourceDiagnostic ? (
        <div
          className={state.localSourceDiagnostic.kind === "error" ? "text-xs text-destructive-text" : "text-xs text-warning-text"}
          data-testid="migration-local-source-diagnostic"
          role={state.localSourceDiagnostic.kind === "error" ? "alert" : "status"}
        >
          <p>{state.localSourceDiagnostic.message}</p>
          {state.localSourceDiagnostic.detail ? (
            <p className="mt-0.5 break-words font-mono text-[11px] opacity-90">{state.localSourceDiagnostic.detail}</p>
          ) : null}
        </div>
      ) : null}
      {preflightCallout}
      {state.errorCode === "REMOTE_WORKSPACE_PRISTINE_SEEDS" ||
      (state.preflight?.state === MIGRATION_TARGET_STATES.byKey.PristineSeededOnly && !state.allowClearPristineSeeds) ? (
        <p className="text-xs text-muted-foreground" data-testid="migration-pristine-seeds-hint">{t("desktop.pristineSeedsBlockedHint")}</p>
      ) : null}
      <MigrationOutcomeBanners checkpoint={state.checkpoint} errorDetail={state.errorDetail} errorMessage={state.errorMessage} progress={state.progress} result={state.result} />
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
