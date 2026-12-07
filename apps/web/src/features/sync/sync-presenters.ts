import type { useInkadeTranslation } from "@inkade/i18n";
import type {
  SyncDiagnosticEntry,
  SyncEnginePhase,
  SyncEngineState,
} from "@inkade/sync-engine";
import { formatTimestamp } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import type { BrowserStorageHealthSnapshot, SyncStatusPillTone } from "./types.ts";

export const SYNC_REPLICA_DB_PREFIX = "inkade_replica_" as const;
export const SYNC_OUTBOX_DB_PREFIX = "inkade_outbox_" as const;
export const MAX_VISIBLE_DIAGNOSTICS = 50 as const;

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
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
}

/**
 * Resolves the top-bar status pill presentation following Chrome Anti-Clutter rules:
 * quiet subtle dot during healthy idle; expanded semantic pill for actionable or degraded states.
 */
export function resolveSyncPillPresentation(
  state: SyncEngineState,
  t: SyncTranslateFn,
): SyncPillPresentation {
  const isHealthyIdle =
    state.phase === "idle" &&
    state.online &&
    state.lastError === null &&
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
    default:
      return reason;
  }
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
      const ts = formatTimestamp(entry.timestamp, { variant: "iso-seconds" });
      return `[${ts}] [${entry.level.toUpperCase()}] [${entry.phase}] ${entry.message}`;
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
  replicaDbNames: null,
  outboxDbNames: null,
};

/**
 * Probes real browser StorageManager quota, persistence flag, and dual-store IndexedDB lists (`inkade_replica_*` vs `inkade_outbox_*`).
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
      } catch {
        supported = false;
      }
    }
    if (typeof navigator.storage.persisted === "function") {
      try {
        persisted = await navigator.storage.persisted();
      } catch {
        persisted = null;
      }
    }
  }

  let replicaDbNames: readonly string[] | null = null;
  let outboxDbNames: readonly string[] | null = null;
  if (typeof globalThis.indexedDB !== "undefined") {
    const idb = globalThis.indexedDB as IDBFactory & {
      databases?: () => Promise<Array<{ name?: string }>>;
    };
    if (typeof idb.databases === "function") {
      try {
        const list = await idb.databases();
        const names = list
          .map((item) => item.name ?? "")
          .filter((name) => name.length > 0);
        replicaDbNames = names.filter((name) => name.startsWith(SYNC_REPLICA_DB_PREFIX));
        outboxDbNames = names.filter((name) => name.startsWith(SYNC_OUTBOX_DB_PREFIX));
      } catch {
        replicaDbNames = null;
        outboxDbNames = null;
      }
    }
  }

  return {
    supported,
    usage,
    quota,
    persisted,
    replicaDbNames,
    outboxDbNames,
  };
}

function deleteIndexedDbByName(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof globalThis.indexedDB === "undefined") {
      resolve();
      return;
    }
    const req = globalThis.indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error("Failed to delete replica IndexedDB"));
    req.onblocked = () => resolve();
  });
}

/**
 * Fallback replica-only reset for standalone Settings views: deletes ONLY `inkade_replica_*` databases
 * and strictly leaves `inkade_outbox_*` and all unrelated databases untouched.
 */
export async function rebuildReplicaIndexedDbOnly(): Promise<number> {
  const health = await readBrowserStorageHealth();
  const targets = (health.replicaDbNames ?? []).filter((name) =>
    name.startsWith(SYNC_REPLICA_DB_PREFIX),
  );
  await Promise.all(targets.map((name) => deleteIndexedDbByName(name)));
  return targets.length;
}
