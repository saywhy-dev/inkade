import { assertNever, SYNC_OP_NAMES, type SyncMutationOp } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { redactTechnicalDetail } from "@inkade/ui";
import {
  extractDocumentPatchConflictEntries,
  type DocumentPatchConflictField,
  type OutboxMutationRecord,
  type SyncDiagnosticEntry,
  type SyncEnginePhase,
  type SyncEngineState,
} from "@inkade/sync-engine";
import {
  BrowserSqliteExecutor,
  SyncNamespaceRegistry,
  type WorkerRpcPortLike,
} from "@inkade/sync-engine/browser";
import { SqliteReplicaStore } from "@inkade/sync-engine/sqlite-adapter";
import { createWebNamespaceStorage } from "../../lib/sync-runtime/env-and-namespace.ts";
import {
  resolveMainThreadVfsFallback,
  spawnSyncSqliteWorkerPort,
} from "../../lib/sync-runtime/sqlite-backend.ts";
import { getActiveWebSyncRuntimeForNamespace } from "../../lib/sync-runtime/web-session-lifecycle.ts";
import { formatTimestamp } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import type { BrowserStorageHealthSnapshot, SyncStatusPillTone } from "./types.ts";

const MAX_VISIBLE_DIAGNOSTICS = 50 as const;

export type SyncTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export interface SyncPillPresentation {
  readonly quiet: boolean;
  readonly tone: SyncStatusPillTone;
  readonly label: string;
  readonly ariaLabel: string;
}

const PHASE_LABEL_KEYS = {
  idle: "sync.phaseIdle",
  bootstrapping: "sync.phaseBootstrapping",
  syncing: "sync.phaseSyncing",
  offline: "sync.phaseOffline",
  paused_session_expired: "sync.phasePausedSessionExpired",
  revoked: "sync.phaseRevoked",
  degraded_quota: "sync.phaseDegradedQuota",
} as const satisfies Readonly<Record<SyncEnginePhase, string>>;

/**
 * Formats an engine phase into a localized status string without hardcoded literals.
 */
export function formatSyncPhaseLabel(phase: SyncEnginePhase, t: SyncTranslateFn): string {
  switch (phase) {
    case "idle":
      return t(PHASE_LABEL_KEYS.idle);
    case "bootstrapping":
      return t(PHASE_LABEL_KEYS.bootstrapping);
    case "syncing":
      return t(PHASE_LABEL_KEYS.syncing);
    case "offline":
      return t(PHASE_LABEL_KEYS.offline);
    case "paused_session_expired":
      return t(PHASE_LABEL_KEYS.paused_session_expired);
    case "revoked":
      return t(PHASE_LABEL_KEYS.revoked);
    case "degraded_quota":
      return t(PHASE_LABEL_KEYS.degraded_quota);
    default:
      return assertNever(phase, "SyncEnginePhase");
  }
}

/** Formats a Sync V3 discriminated mutation op into a compact readable label. */
export function formatSyncMutationLabel(op: SyncMutationOp): string {
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert || op.op === SYNC_OP_NAMES.byKey.ObjectPatch) {
    return `${op.op}:${op.entityType}`;
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
    return `${op.transition}:${op.entityType}`;
  }
  if (op.op === SYNC_OP_NAMES.byKey.RelationMutate) {
    return `${op.relation}.${op.action}`;
  }
  return op.op;
}

/**
 * Resolves the top-bar status pill presentation following Chrome Anti-Clutter rules:
 * quiet centered ready icon during healthy idle; expanded semantic pill for actionable or degraded states.
 */
export function resolveSyncPillPresentation(
  state: SyncEngineState,
  t: SyncTranslateFn,
): SyncPillPresentation {
  const isHealthyIdle =
    state.phase === "idle" &&
    state.online &&
    state.lastError === null &&
    !state.protocolMismatchBlocked &&
    state.pendingCount === 0 &&
    state.conflictCount === 0 &&
    state.deadLetterCount === 0 &&
    state.pendingBlobCount === 0 &&
    state.quotaDegradedLevel === 0;

  if (isHealthyIdle) {
    const idleLabel = t("sync.statusIdle");
    return {
      quiet: true,
      tone: "quiet",
      label: idleLabel,
      ariaLabel: t("sync.statusSyncedAria"),
    };
  }

  if (state.phase === "revoked") {
    const label = t("sync.statusRevoked");
    return { quiet: false, tone: "destructive", label, ariaLabel: label };
  }
  if (state.protocolMismatchBlocked) {
    const label = t("sync.statusError");
    return {
      quiet: false,
      tone: "destructive",
      label,
      ariaLabel: t("sync.pillBlockedAria"),
    };
  }
  if (state.conflictCount > 0) {
    const label = t("sync.statusConflict", { count: state.conflictCount });
    return { quiet: false, tone: "destructive", label, ariaLabel: label };
  }
  if (state.deadLetterCount > 0) {
    const label = t("sync.statusDeadLetter", { count: state.deadLetterCount });
    return { quiet: false, tone: "destructive", label, ariaLabel: label };
  }

  if (state.phase === "paused_session_expired") {
    const label = t("sync.statusSessionExpired");
    return { quiet: false, tone: "warning", label, ariaLabel: label };
  }
  if (!state.online || state.phase === "offline") {
    const label =
      state.pendingCount > 0
        ? t("sync.statusOfflinePending", { count: state.pendingCount })
        : t("sync.statusOffline");
    return { quiet: false, tone: "warning", label, ariaLabel: label };
  }
  if (state.phase === "degraded_quota" || state.quotaDegradedLevel > 0) {
    const level = Math.max(1, state.quotaDegradedLevel);
    const label = t("sync.statusQuotaDegraded", { level });
    return { quiet: false, tone: "warning", label, ariaLabel: label };
  }
  if (state.pendingCount > 0 || state.pendingBlobCount > 0) {
    const totalPending = state.pendingCount + state.pendingBlobCount;
    const label = t("sync.statusPending", { count: totalPending });
    return { quiet: false, tone: "warning", label, ariaLabel: label };
  }

  if (state.phase === "bootstrapping") {
    const label = t("sync.statusBootstrapping");
    return { quiet: false, tone: "syncing", label, ariaLabel: label };
  }

  // A recorded sync error must never be presented as a healthy "Synced" quiet dot.
  if (state.lastError !== null) {
    const label = t("sync.statusError");
    return { quiet: false, tone: "warning", label, ariaLabel: label };
  }

  const label = t("sync.statusSyncing");
  return { quiet: false, tone: "syncing", label, ariaLabel: label };
}

/**
 * Maps machine conflict reason codes to localized human explanations while preserving custom reasons.
 */
export function formatConflictReason(reason: string, t: SyncTranslateFn): string {
  switch (reason) {
    case "frontmatter_both_modified":
      return t("sync.conflictReasonFrontmatter");
    case "typed_fence_both_modified":
      return t("sync.conflictReasonTypedFence");
    case "overlapping_changes":
      return t("sync.conflictReasonOverlapping");
    case "ast_integrity_failed":
      return t("sync.conflictReasonAstIntegrity");
    case "metadata_version_conflict":
      return t("sync.conflictReasonMetadataVersionConflict");
    default:
      return t("sync.conflictReasonUnknown");
  }
}

function formatMetadataConflictFieldLabel(field: DocumentPatchConflictField, t: SyncTranslateFn): string {
  switch (field) {
    case "title":
      return t("sync.conflictMetaFieldTitle");
    case "spaceId":
      return t("sync.conflictMetaFieldSpace");
    case "archived":
      return t("sync.conflictMetaFieldArchived");
    case "snoozedUntil":
      return t("sync.conflictMetaFieldSnoozedUntil");
    case "markedUnread":
      return t("sync.conflictMetaFieldUnread");
    case "pinned":
      return t("sync.conflictMetaFieldPinned");
  }
}

function formatMetadataConflictValue(
  value: string | boolean | null,
  t: SyncTranslateFn,
): string {
  if (value === true) return t("sync.conflictMetaBoolTrue");
  if (value === false) return t("sync.conflictMetaBoolFalse");
  if (value === null || value === "") return t("sync.conflictMetaUnset");
  return value;
}

/**
 * Formats a `document` `object.patch` conflict into localized local vs server comparison lines.
 */
export function formatDocumentMetadataConflictSides(
  conflict: OutboxMutationRecord,
  t: SyncTranslateFn,
): { readonly localText: string; readonly serverText: string } | null {
  const entries = extractDocumentPatchConflictEntries(conflict);
  if (entries.length === 0) return null;
  const localLines = entries.map((entry) =>
    t("sync.conflictMetaLine", {
      field: formatMetadataConflictFieldLabel(entry.field, t),
      value: formatMetadataConflictValue(entry.localValue, t),
    }),
  );
  const serverLines = entries.map((entry) =>
    t("sync.conflictMetaLine", {
      field: formatMetadataConflictFieldLabel(entry.field, t),
      value: formatMetadataConflictValue(entry.serverValue, t),
    }),
  );
  return { localText: localLines.join("\n"), serverText: serverLines.join("\n") };
}

/**
 * Formats an editable Markdown scaffold combining local offline draft and server latest version.
 */
export function buildManualMergeTemplate(
  localMarkdown: string,
  serverMarkdown: string,
  t: SyncTranslateFn,
): string {
  const localHeading = t("sync.conflictManualHeadingLocal");
  const serverHeading = t("sync.conflictManualHeadingServer");
  return `## ${localHeading}\n\n${localMarkdown}\n\n---\n\n## ${serverHeading}\n\n${serverMarkdown}`;
}

/**
 * Returns the latest 50 diagnostic entries formatted as readable plain-text log lines.
 */
export function sliceLatestDiagnostics(
  diagnostics: readonly SyncDiagnosticEntry[],
): readonly SyncDiagnosticEntry[] {
  if (diagnostics.length <= MAX_VISIBLE_DIAGNOSTICS) {
    return diagnostics;
  }
  return diagnostics.slice(-MAX_VISIBLE_DIAGNOSTICS);
}

export function formatDiagnosticsPlainText(
  diagnostics: readonly SyncDiagnosticEntry[],
): string {
  return sliceLatestDiagnostics(diagnostics)
    .map((entry) => {
      const ts = formatTimestamp(entry.timestamp, { variant: "local-seconds" });
      return `[${ts}] [${entry.level.toUpperCase()}] [${entry.phase}] ${redactTechnicalDetail(entry.message)}`;
    })
    .join("\n");
}

/**
 * Executes an optional sync callback safely and reports rejections via inkadeNotifier instead of leaking unhandled promises.
 */
export function runSyncCallback(
  callback: (() => void | Promise<void>) | undefined,
  errorTitle: string,
): void {
  if (!callback) return;
  try {
    const result = callback();
    if (result && typeof result === "object" && typeof result.then === "function") {
      void result.catch((err: unknown) => {
        inkadeNotifier.error(errorTitle, err);
      });
    }
  } catch (err) {
    inkadeNotifier.error(errorTitle, err);
  }
}

export const EMPTY_BROWSER_STORAGE_HEALTH: BrowserStorageHealthSnapshot = {
  supported: false,
  usage: 0,
  quota: 0,
  persisted: null,
  storageEngine: "unavailable",
  sqliteVfsKind: null,
  sqliteJournalMode: null,
  replicaEntityCount: null,
  outboxMutationCount: null,
};

/**
 * Probes StorageManager quota/persistence and controlled SQLite dual-zone Worker diagnostics
 * (without opening OPFS SQLite files from the main thread).
 */
export async function readBrowserStorageHealth(): Promise<BrowserStorageHealthSnapshot> {
  let supported = false;
  let usage = 0;
  let quota = 0;
  let persisted: boolean | null = null;

  if (typeof navigator !== "undefined" && navigator.storage) {
    if (typeof navigator.storage.estimate === "function") {
      try {
        const estimate = await navigator.storage.estimate();
        supported = true;
        usage = estimate.usage ?? 0;
        quota = estimate.quota ?? 0;
      } catch (err) {
        console.warn("[sync-presenters] storage.estimate unavailable", err);
        supported = false;
      }
    }
    if (typeof navigator.storage.persisted === "function") {
      try {
        persisted = await navigator.storage.persisted();
      } catch (err) {
        console.warn("[sync-presenters] storage.persisted unavailable", err);
        persisted = null;
      }
    }
  }

  let storageEngine: BrowserStorageHealthSnapshot["storageEngine"] = "unavailable";
  let sqliteVfsKind: BrowserStorageHealthSnapshot["sqliteVfsKind"] = null;
  let sqliteJournalMode: string | null = null;
  let replicaEntityCount: number | null = null;
  let outboxMutationCount: number | null = null;

  const diagHandle = typeof window !== "undefined" ? window.__INKADE_SYNC_DIAGNOSTICS__ : undefined;
  if (diagHandle) {
    try {
      const diag = await diagHandle.inspect();
      if (diag?.sqlite) {
        sqliteVfsKind = diag.sqlite.vfsKind;
        sqliteJournalMode = diag.sqlite.journalMode;
        replicaEntityCount = diag.sqlite.counts.entities;
        outboxMutationCount = diag.sqlite.counts.outboxMutations;
        if (diag.sqlite.vfsKind === "opfs") storageEngine = "sqlite-opfs";
        else if (diag.sqlite.vfsKind === "idb") storageEngine = "sqlite-idb";
        else storageEngine = "sqlite-memory";
      } else if (diag?.storageBackend === "memory") {
        storageEngine = "memory";
      }
    } catch (err) {
      console.warn("[sync-presenters] runtime diagnostics inspection unavailable", err);
    }
  }

  return {
    supported,
    usage,
    quota,
    persisted,
    storageEngine,
    sqliteVfsKind,
    sqliteJournalMode,
    replicaEntityCount,
    outboxMutationCount,
  };
}

let testWorkerPortFactory: (() => WorkerRpcPortLike) | null = null;

export function registerStorageHealthWorkerPortFactoryForTests(
  factory: (() => WorkerRpcPortLike) | null,
): void {
  testWorkerPortFactory = factory;
}

async function resetSingleNamespaceSqliteReplica(namespace: string): Promise<boolean> {
  let executor: BrowserSqliteExecutor | null = null;
  let terminateWorker: (() => void) | undefined;
  try {
    let port: WorkerRpcPortLike;
    if (testWorkerPortFactory) {
      port = testWorkerPortFactory();
    } else if (typeof window !== "undefined" && typeof window.Worker === "function") {
      const spawned = spawnSyncSqliteWorkerPort(namespace, "inkade-sqlite-reset");
      port = spawned.port;
      terminateWorker = spawned.terminate;
    } else {
      return false;
    }

    const resolvedVfs = await resolveMainThreadVfsFallback(undefined);
    executor = new BrowserSqliteExecutor({
      port,
      openOptions: { namespace, ...resolvedVfs },
      onDispose: terminateWorker,
    });
    await executor.open();
    const replica = new SqliteReplicaStore(executor, namespace);
    await replica.selfHealReset();
    await replica.close();
    return true;
  } finally {
    if (executor) {
      try {
        await executor.close();
      } catch (err) {
        console.warn("[sync-presenters] failed closing standalone reset SQLite executor", err);
      } finally {
        executor.dispose();
      }
    }
  }
}

/**
 * Fallback replica-only reset for standalone Settings views: opens each known namespace via the
 * SQLite Worker and calls `SqliteReplicaStore.selfHealReset()`, resetting ONLY `local_replica_*`
 * tables while leaving `outbox_mutations`, `local_dead_letters`, and `local_pending_blobs` intact.
 */
export async function rebuildReplicaZoneOnly(): Promise<number> {
  const registry = new SyncNamespaceRegistry({ storage: createWebNamespaceStorage() });
  const namespaces = new Set<string>();
  for (const meta of registry.listKnownNamespaces()) {
    namespaces.add(meta.namespace);
  }
  const active = typeof window !== "undefined" ? window.__INKADE_SYNC_DIAGNOSTICS__?.getActiveNamespaces() : undefined;
  for (const ns of active ?? []) {
    namespaces.add(ns);
  }
  let resetCount = 0;
  for (const ns of namespaces) {
    const activeRuntime = getActiveWebSyncRuntimeForNamespace(ns);
    if (activeRuntime) {
      await activeRuntime.rebuildReplicaOnly();
      resetCount += 1;
    } else if (await resetSingleNamespaceSqliteReplica(ns)) {
      resetCount += 1;
    }
  }
  return resetCount;
}
