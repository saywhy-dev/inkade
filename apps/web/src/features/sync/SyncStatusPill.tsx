import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  CopyButton,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  resolveUserFacingError,
  Separator,
  Spinner,
} from "@inkade/ui";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CheckCircleIcon,
  DownloadIcon,
  RefreshIcon,
  SettingsIcon,
  WifiOffIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { useSessionConnectivity } from "../../lib/session-connectivity-store.ts";
import { formatTimestamp } from "../shell/dates.ts";
import { SYNC_PILL_TRIGGER_PROPS } from "./sync-overlay-focus.ts";
import { resolveSyncPillPresentation, runSyncCallback, type SyncPillPresentation } from "./sync-presenters.ts";
import type { SyncStatusPillProps, SyncStatusPillTone } from "./types.ts";

export interface SyncStatusPillExtendedProps extends SyncStatusPillProps {
  readonly onRetryConnection?: (() => void | Promise<void>) | undefined;
}

const PILL_TONE_CLASS: Readonly<Record<SyncStatusPillTone, string>> = {
  quiet:
    "size-7 justify-center border-transparent bg-transparent px-0 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground",
  syncing:
    "size-7 justify-center border-info-border bg-info-subtle px-0 text-info-text hover:bg-info/15",
  warning:
    "border-warning-border bg-warning-subtle px-2.5 text-warning-text hover:bg-warning/15",
  destructive:
    "border-destructive-border bg-destructive-subtle px-2.5 text-destructive-text hover:bg-destructive/15",
};

function renderStatusIcon(
  tone: SyncStatusPillTone,
  online: boolean,
  phase: SyncStatusPillProps["state"]["phase"],
): React.ReactElement {
  if (tone === "quiet") {
    return <CheckCircleIcon aria-hidden="true" className="size-3.5 shrink-0" />;
  }
  if (tone === "syncing") return <Spinner className="size-3.5 shrink-0" />;
  if (!online || phase === "offline") return <WifiOffIcon className="size-3.5 shrink-0" />;
  if (tone === "destructive") return <AlertCircleIcon className="size-3.5 shrink-0" />;
  return <AlertTriangleIcon className="size-3.5 shrink-0" />;
}

function resolveOutcomeLines(
  state: SyncStatusPillProps["state"],
  t: ReturnType<typeof useInkadeTranslation>["t"],
  connectivityPhase: ReturnType<typeof useSessionConnectivity>["phase"],
  realtimeAttempt: number,
): readonly string[] {
  const lines: string[] = [];
  if (state.conflictCount > 0) {
    lines.push(t("sync.pillOutcomeConflicts", { count: state.conflictCount }));
  }
  if (state.deadLetterCount > 0) {
    lines.push(t("sync.pillOutcomeDeadLetters", { count: state.deadLetterCount }));
  }
  if (!state.online || state.phase === "offline" || connectivityPhase === "offline_local") {
    lines.push(t("connectivity.offlineLocalBanner"));
  } else if (connectivityPhase === "server_unreachable") {
    lines.push(t("connectivity.serverUnreachableBanner"));
  } else if (connectivityPhase === "reconnecting") {
    lines.push(t("connectivity.reconnectingBanner", { attempt: realtimeAttempt }));
  }
  if (state.pendingCount > 0) {
    lines.push(t("sync.pillOutcomePending", { count: state.pendingCount }));
  }
  if (state.pendingBlobCount > 0) {
    lines.push(t("sync.pillOutcomeBlobs", { count: state.pendingBlobCount }));
  }
  if (lines.length === 0 && !state.lastError && !state.protocolMismatchBlocked) {
    lines.push(t("sync.pillOutcomeHealthy"));
  } else if (lines.length === 0) {
    lines.push(t("sync.pillOutcomeError"));
  }
  return lines;
}

function SyncStatusOutcomeSummary({
  state,
  connectivityPhase,
  realtimeAttempt,
}: {
  readonly state: SyncStatusPillProps["state"];
  readonly connectivityPhase: ReturnType<typeof useSessionConnectivity>["phase"];
  readonly realtimeAttempt: number;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const outcomeLines = resolveOutcomeLines(state, t, connectivityPhase, realtimeAttempt);

  return (
    <div className="flex flex-col gap-1.5 text-xs">
      <div className="flex flex-col gap-1 text-foreground">
        {outcomeLines.map((line) => (
          <p className="leading-snug" key={line}>
            {line}
          </p>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>{t("sync.metricLastSync")}</span>
        <span>
          {state.lastSyncAt
            ? formatTimestamp(state.lastSyncAt, { variant: "short" })
            : t("sync.neverSynced")}
        </span>
      </div>
    </div>
  );
}

function SyncStatusMetricsGrid({
  state,
}: {
  readonly state: SyncStatusPillProps["state"];
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
      <span className="text-muted-foreground">{t("sync.metricPendingOutbox")}</span>
      <span className="text-right font-medium tabular-nums text-foreground">
        {state.pendingCount}
      </span>

      <span className="text-muted-foreground">{t("sync.metricConflicts")}</span>
      <span
        className={cn(
          "text-right font-medium tabular-nums",
          state.conflictCount > 0 ? "text-destructive-text" : "text-foreground",
        )}
      >
        {state.conflictCount}
      </span>

      <span className="text-muted-foreground">{t("sync.metricDeadLetters")}</span>
      <span
        className={cn(
          "text-right font-medium tabular-nums",
          state.deadLetterCount > 0 ? "text-destructive-text" : "text-foreground",
        )}
      >
        {state.deadLetterCount}
      </span>

      <span className="text-muted-foreground">{t("sync.metricPendingBlobs")}</span>
      <span className="text-right font-medium tabular-nums text-foreground">
        {state.pendingBlobCount}
      </span>

      <span className="text-muted-foreground">{t("sync.metricLastSync")}</span>
      <span className="text-right text-[11px] text-muted-foreground">
        {state.lastSyncAt
          ? formatTimestamp(state.lastSyncAt, { variant: "short" })
          : t("sync.neverSynced")}
      </span>
    </div>
  );
}

interface SyncStatusPopoverActionsProps {
  readonly state: SyncStatusPillProps["state"];
  readonly degraded?: SyncStatusPillProps["degraded"];
  readonly isConnectionIssue: boolean;
  readonly syncingBusy: boolean;
  readonly exportingEscape: boolean;
  readonly onSyncNow?: (() => void | Promise<void>) | undefined;
  readonly onRetryConnection?: (() => void | Promise<void>) | undefined;
  readonly onRetryStart?: (() => void | Promise<void>) | undefined;
  readonly onOpenConflicts?: (() => void) | undefined;
  readonly onExportEscapeZip?: (() => void | Promise<void>) | undefined;
  readonly onOpenSyncSettings?: (() => void) | undefined;
}

function SyncStatusPopoverActions({
  state,
  degraded,
  isConnectionIssue,
  syncingBusy,
  exportingEscape,
  onSyncNow,
  onRetryConnection,
  onRetryStart,
  onOpenConflicts,
  onExportEscapeZip,
  onOpenSyncSettings,
}: SyncStatusPopoverActionsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hasUnsyncedWork =
    state.pendingCount > 0 ||
    state.conflictCount > 0 ||
    state.deadLetterCount > 0 ||
    state.pendingBlobCount > 0;
  const canExportEscape =
    hasUnsyncedWork || Boolean(state.protocolMismatchBlocked);
  const syncNowDisabled =
    syncingBusy ||
    !state.online ||
    Boolean(state.protocolMismatchBlocked) ||
    state.phase === "revoked" ||
    state.phase === "paused_session_expired";
  const showRetryConnection = Boolean(
    onRetryConnection && isConnectionIssue && !(degraded?.degraded && onRetryStart),
  );

  return (
    <div className="flex flex-col gap-1.5">
      {showRetryConnection && onRetryConnection ? (
        <Button
          className="w-full justify-start"
          data-testid="sync-pill-retry-connection"
          disabled={syncingBusy}
          loading={syncingBusy}
          onClick={() => runSyncCallback(onRetryConnection, t("common.unknownError"))}
          size="xs"
          variant="outline"
        >
          <RefreshIcon className="size-3.5" />
          <span>{t("connectivity.retryNowBtn")}</span>
        </Button>
      ) : null}

      {degraded?.degraded && onRetryStart ? (
        <Button
          className="w-full justify-start"
          disabled={syncingBusy}
          loading={syncingBusy}
          onClick={() => runSyncCallback(onRetryStart, t("common.unknownError"))}
          size="xs"
          variant="outline"
        >
          <RefreshIcon className="size-3.5" />
          <span>{t("sync.actionRetryLocalStorage")}</span>
        </Button>
      ) : null}

      {onSyncNow && !degraded?.degraded ? (
        <Button
          className="w-full justify-start"
          disabled={syncNowDisabled}
          loading={syncingBusy}
          onClick={() => runSyncCallback(onSyncNow, t("common.unknownError"))}
          size="xs"
          variant="outline"
        >
          <RefreshIcon className="size-3.5" />
          <span>{t("sync.actionSyncNow")}</span>
        </Button>
      ) : null}

      {state.conflictCount > 0 && onOpenConflicts ? (
        <Button
          className="w-full justify-start"
          onClick={onOpenConflicts}
          size="xs"
          variant="destructive-outline"
        >
          <AlertCircleIcon className="size-3.5" />
          <span>{t("sync.actionResolveConflicts", { count: state.conflictCount })}</span>
        </Button>
      ) : null}

      {canExportEscape && onExportEscapeZip ? (
        <Button
          className="w-full justify-start"
          disabled={exportingEscape}
          loading={exportingEscape}
          onClick={() => runSyncCallback(onExportEscapeZip, t("common.unknownError"))}
          size="xs"
          variant="outline"
        >
          <DownloadIcon className="size-3.5" />
          <span>{t("sync.actionExportEscapeZip")}</span>
        </Button>
      ) : null}

      {onOpenSyncSettings ? (
        <Button
          className="w-full justify-start"
          onClick={onOpenSyncSettings}
          size="xs"
          variant="ghost"
        >
          <SettingsIcon className="size-3.5" />
          <span>{t("sync.actionOpenSettings")}</span>
        </Button>
      ) : null}
    </div>
  );
}

function resolveEffectiveSyncPillState(
  state: SyncStatusPillProps["state"],
  connectivityPhase: ReturnType<typeof useSessionConnectivity>["phase"],
  realtimeAttempt: number,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): {
  readonly presentation: SyncPillPresentation;
  readonly isOffline: boolean;
  readonly isConnectionIssue: boolean;
  readonly effectiveOnline: boolean;
} {
  const basePresentation = resolveSyncPillPresentation(state, t);
  const isOffline = !state.online || state.phase === "offline" || connectivityPhase === "offline_local";
  const isServerUnreachable = connectivityPhase === "server_unreachable" && state.online;
  const isReconnecting = connectivityPhase === "reconnecting" && state.online;
  const isConnectionIssue = isOffline || isServerUnreachable || isReconnecting;
  let presentation: SyncPillPresentation = basePresentation;
  if (basePresentation.quiet && isConnectionIssue) {
    if (isReconnecting) {
      const label = t("connectivity.reconnectingBanner", { attempt: realtimeAttempt });
      presentation = { quiet: false, tone: "warning", label, ariaLabel: label };
    } else {
      const label =
        state.pendingCount > 0
          ? t("sync.statusOfflinePending", { count: state.pendingCount })
          : t("sync.statusOffline");
      presentation = {
        quiet: false,
        tone: "warning",
        label,
        ariaLabel: isServerUnreachable ? t("connectivity.serverUnreachableBanner") : label,
      };
    }
  }
  return {
    presentation,
    isOffline,
    isConnectionIssue,
    effectiveOnline: state.online && !isOffline && !isServerUnreachable,
  };
}

/**
 * Chrome-minimal top-header Sync status pill:
 * renders as a quiet centered ready icon when healthy & idle, and expands smoothly into a semantic pill
 * whenever syncing, offline, pending, conflicted, dead-lettered, auth-paused, or quota-degraded.
 */
export function SyncStatusPill({
  state,
  degraded,
  syncingBusy = false,
  exportingEscape = false,
  onSyncNow,
  onRetryConnection,
  onRetryStart,
  onOpenConflicts,
  onExportEscapeZip,
  onOpenSyncSettings,
  suppressMenu = false,
  className,
}: SyncStatusPillExtendedProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const connectivity = useSessionConnectivity();
  const { presentation, isOffline, isConnectionIssue, effectiveOnline } =
    resolveEffectiveSyncPillState(state, connectivity.phase, connectivity.realtimeAttempt, t);
  const iconOnlyPill = presentation.quiet || presentation.tone === "syncing";
  const [menuOpen, setMenuOpen] = useState(false);
  const rawErr = state.lastError ?? (state.protocolMismatchBlocked ? state.blockedReason : null);
  const resolvedError = rawErr ? resolveUserFacingError(rawErr) : null;

  // A modal conflict layer owns the page: the sync menu must never stay stacked above it,
  // whichever surface (pill action, document badge, banner) opened the layer.
  useEffect(() => {
    if (suppressMenu) setMenuOpen(false);
  }, [suppressMenu]);

  const handleOpenConflicts = useCallback((): void => {
    setMenuOpen(false);
    onOpenConflicts?.();
  }, [onOpenConflicts]);

  return (
    <Popover
      onOpenChange={(open: boolean) => {
        setMenuOpen(open);
      }}
      open={menuOpen && !suppressMenu}
    >
      <PopoverTrigger
        render={
          <button
            aria-label={presentation.ariaLabel}
            className={cn(
              "inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full border text-[11px] font-medium transition-[background-color,border-color,color,padding] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]",
              iconOnlyPill ? "gap-0" : "gap-1.5",
              PILL_TONE_CLASS[presentation.tone],
              className,
            )}
            {...SYNC_PILL_TRIGGER_PROPS}
            data-sync-bootstrapped={state.bootstrapComplete ? "true" : "false"}
            data-sync-quiet={presentation.quiet ? "true" : "false"}
            data-sync-tone={presentation.tone}
            data-testid="sync-status-pill"
            data-touch-expand="true"
            title={presentation.ariaLabel}
            type="button"
          />
        }
      >
        {renderStatusIcon(presentation.tone, effectiveOnline, isOffline ? "offline" : state.phase)}
        {presentation.quiet ? null : (
          <span className={presentation.tone === "syncing" ? "sr-only" : "max-w-44 truncate"}>
            {presentation.label}
          </span>
        )}
      </PopoverTrigger>

      <PopoverPopup align="end" className="w-76" density="default">
        <div className="flex flex-col gap-3" data-testid="sync-status-popover">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">{t("sync.popoverTitle")}</span>
            <div className="flex items-center gap-1">
              {degraded?.degraded ? (
                <Badge size="sm" variant="warning">
                  {t("sync.degradedDirectOnlineBadge")}
                </Badge>
              ) : null}
              <Badge size="sm" variant={effectiveOnline ? "success" : "warning"}>
                {effectiveOnline ? t("sync.connectionOnline") : t("sync.connectionOffline")}
              </Badge>
              {!degraded?.degraded ? (
                <Badge size="sm" variant="outline">
                  {state.isLeader ? t("sync.roleLeader") : t("sync.roleFollower")}
                </Badge>
              ) : null}
            </div>
          </div>

          <SyncStatusOutcomeSummary
            connectivityPhase={connectivity.phase}
            realtimeAttempt={connectivity.realtimeAttempt}
            state={state}
          />

          {degraded?.degraded ? (
            <p
              className="break-words rounded-md border border-warning-border bg-warning-subtle px-2.5 py-2 text-[11px] leading-relaxed text-warning-text"
              data-testid="sync-degraded-recovery-hint"
            >
              {degraded.kind === "opfs_locked"
                ? t("sync.opfsLockedRecoveryHint")
                : t("sync.storageInitFailedRecoveryHint")}
            </p>
          ) : null}

          {resolvedError ? (
            <div
              className="flex flex-col gap-1.5 rounded-md border border-destructive-border bg-destructive-subtle px-2.5 py-2 text-[11px] leading-relaxed text-destructive-text"
              data-testid="sync-pill-error-summary"
              data-unknown-write-outcome={resolvedError.isUnknownWriteOutcome ? "true" : "false"}
            >
              <p className="break-words">{resolvedError.description}</p>
              {resolvedError.technicalDetail ? (
                <details className="text-[11px] text-destructive-text/80">
                  <summary className="cursor-pointer select-none font-medium">
                    {t("common.errorTechnicalDetails")}
                  </summary>
                  <div className="mt-1 flex flex-col gap-1.5">
                    <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono">
                      {resolvedError.technicalDetail}
                    </pre>
                    <div className="flex justify-end">
                      <CopyButton
                        copiedLabel={t("errors.technicalDetailsCopied")}
                        label={t("errors.copyTechnicalDetails")}
                        showLabel
                        size="xs"
                        value={resolvedError.technicalDetail}
                        variant="outline"
                      />
                    </div>
                  </div>
                </details>
              ) : null}
            </div>
          ) : null}

          <details className="rounded-md border border-border/60 bg-muted/25 px-2.5 py-2 text-xs" data-testid="sync-pill-diagnostics">
            <summary className="cursor-pointer select-none text-[11px] font-medium text-muted-foreground hover:text-foreground">
              {t("sync.pillDiagnosticsToggle")}
            </summary>
            <div className="mt-2 border-t border-border/50 pt-2">
              <SyncStatusMetricsGrid state={state} />
            </div>
          </details>

          <Separator />

          <SyncStatusPopoverActions
            degraded={degraded}
            exportingEscape={exportingEscape}
            isConnectionIssue={isConnectionIssue}
            onExportEscapeZip={onExportEscapeZip}
            onOpenConflicts={onOpenConflicts ? handleOpenConflicts : undefined}
            onOpenSyncSettings={onOpenSyncSettings}
            onRetryConnection={onRetryConnection}
            onRetryStart={onRetryStart}
            onSyncNow={onSyncNow}
            state={state}
            syncingBusy={syncingBusy}
          />
        </div>
      </PopoverPopup>
    </Popover>
  );
}
