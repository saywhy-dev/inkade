import type { MarkdownMirrorRunResult } from "@inkade/desktop/bridge";
import { detectTauriRuntime } from "@inkade/desktop/bridge";
import { useInkadeClient } from "@inkade/sdk/react";
import { useInkadeSpaces } from "@inkade/client-runtime";
import { useRouter } from "@tanstack/react-router";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useWebSyncActions } from "../sync/index.ts";
import { getUnsavedNavigationBlocker } from "../shell/workspace-shell-store.ts";
import { shouldDeferTauriSyncStart } from "../../lib/desktop-runtime.ts";
import { registerScopedClientState } from "../../lib/user-scoped-storage.ts";
import { useDesktopQuitFlushHandler } from "./desktop-quit-flush.ts";
import { useDesktopShortcutRuntime } from "./desktop-shortcut-runtime.ts";
import {
  DEFAULT_MIRROR_STATE,
  MIRROR_CONFIG_STORAGE_KEY,
  readPersistedMirrorState,
  resolveMirrorIntervalMs,
  writePersistedMirrorState,
  type MarkdownMirrorConfigState,
  type PersistedMarkdownMirrorState,
} from "./mirror-config.ts";
import {
  clearPickedMirrorHandles,
  getPickedMirrorHandle,
  runDesktopMarkdownMirror,
} from "./mirror-desktop-runner.ts";
import { toMirrorSpaces } from "./mirror-documents.ts";
import { defineLiteralSet } from "@inkade/core";

export const MIRROR_SCHEDULER_SUPPORTS = /*#__PURE__*/ defineLiteralSet(["desktop", "web"]);
export type MirrorSchedulerSupport = (typeof MIRROR_SCHEDULER_SUPPORTS.values)[number];
export type MirrorSchedulerStatus = "unsupported" | "idle" | "scheduled" | "running";

export interface MirrorSchedulerSummary {
  readonly documentCount: number;
  readonly written: number;
  readonly skipped: number;
  readonly removed: number;
  readonly conflicts: number;
}

export interface MirrorSchedulerState {
  readonly support: MirrorSchedulerSupport;
  readonly status: MirrorSchedulerStatus;
  readonly config: MarkdownMirrorConfigState;
  readonly lastMirroredAt: string | null;
  readonly lastSummary: MirrorSchedulerSummary | null;
  readonly conflictCount: number;
  readonly lastError: string | null;
  readonly runCount: number;
}

export interface MirrorSchedulerRuntimeOptions {
  readonly support: MirrorSchedulerSupport;
  readonly readConfig: () => PersistedMarkdownMirrorState;
  readonly writeConfig?: ((next: PersistedMarkdownMirrorState) => void) | undefined;
  readonly runMirror: (input: { readonly targetDir: string }) => Promise<MarkdownMirrorRunResult>;
  /** A desktop host that has not been connected to a workspace must not attempt a mirror run. */
  readonly canRun?: (() => boolean) | undefined;
}

export interface MirrorSchedulerRuntime {
  readonly start: () => void;
  readonly stop: () => void;
  readonly dispose: () => void;
  readonly updateConfig: (patch: Partial<MarkdownMirrorConfigState>) => void;
  readonly refresh: () => void;
  readonly runNow: () => Promise<MarkdownMirrorRunResult>;
  readonly updateOptions: (options: MirrorSchedulerRuntimeOptions) => void;
  readonly getState: () => MirrorSchedulerState;
  readonly subscribe: (listener: () => void) => () => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface MirrorRuntimeCore {
  options: MirrorSchedulerRuntimeOptions;
  config: PersistedMarkdownMirrorState;
  disposed: boolean;
  timerHandle: ReturnType<typeof setInterval> | null;
  scheduledIntervalMs: number | null;
  inFlight: Promise<MarkdownMirrorRunResult> | null;
  lastMirroredAt: string | null;
  lastSummary: MirrorSchedulerSummary | null;
  conflictCount: number;
  lastError: string | null;
  runCount: number;
  snapshot: MirrorSchedulerState | null;
  readonly listeners: Set<() => void>;
}

function createRuntimeCore(options: MirrorSchedulerRuntimeOptions): MirrorRuntimeCore {
  const config = options.readConfig();
  return {
    options,
    config,
    disposed: false,
    timerHandle: null,
    scheduledIntervalMs: null,
    inFlight: null,
    lastMirroredAt: config.lastMirroredAt,
    lastSummary: null,
    conflictCount: 0,
    lastError: null,
    runCount: 0,
    snapshot: null,
    listeners: new Set(),
  };
}

function resolveStatus(core: MirrorRuntimeCore): MirrorSchedulerStatus {
  if (core.options.support === MIRROR_SCHEDULER_SUPPORTS.byKey.Web) return "unsupported";
  if (core.inFlight !== null) return "running";
  return core.timerHandle !== null ? "scheduled" : "idle";
}

function buildSnapshot(core: MirrorRuntimeCore): MirrorSchedulerState {
  return {
    support: core.options.support,
    status: resolveStatus(core),
    config: {
      enabled: core.config.enabled,
      intervalMinutes: core.config.intervalMinutes,
      targetDir: core.config.targetDir,
    },
    lastMirroredAt: core.lastMirroredAt,
    lastSummary: core.lastSummary,
    conflictCount: core.conflictCount,
    lastError: core.lastError,
    runCount: core.runCount,
  };
}

function currentSnapshot(core: MirrorRuntimeCore): MirrorSchedulerState {
  if (core.snapshot === null) core.snapshot = buildSnapshot(core);
  return core.snapshot;
}

function notify(core: MirrorRuntimeCore): void {
  core.snapshot = buildSnapshot(core);
  for (const listener of core.listeners) listener();
}

function clearTimer(core: MirrorRuntimeCore): void {
  if (core.timerHandle === null) return;
  clearInterval(core.timerHandle);
  core.timerHandle = null;
  core.scheduledIntervalMs = null;
}

function persistConfig(core: MirrorRuntimeCore): void {
  core.options.writeConfig?.({ ...core.config, lastMirroredAt: core.lastMirroredAt });
}

async function executeMirror(core: MirrorRuntimeCore): Promise<MarkdownMirrorRunResult> {
  core.runCount += 1;
  try {
    const result = await core.options.runMirror({ targetDir: core.config.targetDir.trim() });
    core.lastMirroredAt = result.mirroredAt;
    core.lastSummary = {
      documentCount: result.documentCount,
      written: result.writtenFiles.length,
      skipped: result.skippedFiles.length,
      removed: result.removedFiles.length,
      conflicts: result.conflicts.length,
    };
    core.conflictCount = result.conflicts.length;
    core.lastError = null;
    persistConfig(core);
    return result;
  } catch (error) {
    core.lastError = errorMessage(error);
    throw error;
  } finally {
    core.inFlight = null;
    notify(core);
  }
}

/** Single-flight: a slow run never overlaps with the next tick. */
function runMirrorNow(core: MirrorRuntimeCore): Promise<MarkdownMirrorRunResult> {
  if (core.inFlight !== null) return core.inFlight;
  if (core.options.support !== MIRROR_SCHEDULER_SUPPORTS.byKey.Desktop) {
    return Promise.reject(new Error("Background directory mirroring is desktop-only."));
  }
  if (!core.config.targetDir.trim()) {
    return Promise.reject(new Error("Mirror target directory is not configured."));
  }
  const execution = executeMirror(core);
  core.inFlight = execution;
  notify(core);
  return execution;
}

/** Only a desktop host with an enabled config and a target directory may hold a timer. */
function isScheduleEligible(core: MirrorRuntimeCore): boolean {
  return (
    core.options.support === MIRROR_SCHEDULER_SUPPORTS.byKey.Desktop &&
    core.config.enabled &&
    core.config.targetDir.trim().length > 0
  );
}

function reschedule(core: MirrorRuntimeCore): void {
  if (core.disposed) {
    notify(core);
    return;
  }
  clearTimer(core);
  if (!isScheduleEligible(core)) {
    notify(core);
    return;
  }
  const intervalMs = resolveMirrorIntervalMs(core.config.intervalMinutes);
  core.timerHandle = setInterval(() => {
    if (core.inFlight !== null || core.options.canRun?.() === false) return;
    void runMirrorNow(core).catch(() => {
      // The error is already stored in state; the schedule itself must survive it.
    });
  }, intervalMs);
  core.scheduledIntervalMs = intervalMs;
  notify(core);
}

function buildMirrorSchedulerRuntime(initialOptions: MirrorSchedulerRuntimeOptions): {
  readonly runtime: MirrorSchedulerRuntime;
  readonly resetToDefaults: () => void;
} {
  const core = createRuntimeCore(initialOptions);
  const runtime: MirrorSchedulerRuntime = {
    start: () => {
      if (core.disposed) return;
      if (core.timerHandle !== null) {
        if (
          isScheduleEligible(core) &&
          resolveMirrorIntervalMs(core.config.intervalMinutes) === core.scheduledIntervalMs
        ) {
          return;
        }
      }
      reschedule(core);
    },
    stop: () => {
      clearTimer(core);
      notify(core);
    },
    dispose: () => {
      if (core.disposed) return;
      core.disposed = true;
      clearTimer(core);
      notify(core);
    },
    updateConfig: (patch) => {
      const next: PersistedMarkdownMirrorState = {
        ...core.config,
        ...patch,
        lastMirroredAt: core.lastMirroredAt,
      };
      const changed = JSON.stringify(next) !== JSON.stringify(core.config);
      core.config = next;
      if (changed) persistConfig(core);
      if (patch.intervalMinutes !== undefined || patch.enabled !== undefined || patch.targetDir !== undefined) {
        reschedule(core);
      } else {
        notify(core);
      }
    },
    refresh: () => {
      const stored = core.options.readConfig();
      const changed = JSON.stringify(stored) !== JSON.stringify(core.config);
      core.config = stored;
      core.lastMirroredAt = stored.lastMirroredAt;
      if (changed) reschedule(core);
      else notify(core);
    },
    runNow: () => runMirrorNow(core),
    updateOptions: (nextOptions) => {
      const supportChanged = nextOptions.support !== core.options.support;
      core.options = nextOptions;
      // Clearing a now-invalid timer is safe during render; notifications happen in start().
      if (supportChanged) {
        clearTimer(core);
        const stored = nextOptions.readConfig();
        core.config = stored;
        core.lastMirroredAt = stored.lastMirroredAt;
      }
    },
    getState: () => currentSnapshot(core),
    subscribe: (listener) => {
      core.listeners.add(listener);
      return () => core.listeners.delete(listener);
    },
  };
  const resetToDefaults = (): void => {
    clearTimer(core);
    core.config = { ...DEFAULT_MIRROR_STATE };
    core.lastMirroredAt = null;
    core.lastSummary = null;
    core.conflictCount = 0;
    core.lastError = null;
    core.runCount = 0;
    notify(core);
  };
  return { runtime, resetToDefaults };
}

/**
 * Application-lifetime mirror scheduler. It deliberately knows nothing about React panels:
 * closing settings, navigating elsewhere, or re-rendering the shell cannot stop its timer.
 */
export function createMirrorSchedulerRuntime(
  initialOptions: MirrorSchedulerRuntimeOptions,
): MirrorSchedulerRuntime {
  return buildMirrorSchedulerRuntime(initialOptions).runtime;
}

let sharedRuntime: MirrorSchedulerRuntime | null = null;
let resetSharedRuntimeToDefaults: (() => void) | null = null;

registerScopedClientState("desktop-mirror-config", {
  scope: "identity",
  storageKey: MIRROR_CONFIG_STORAGE_KEY,
  reset: () => {
    void clearPickedMirrorHandles();
    resetSharedRuntimeToDefaults?.();
  },
});

/** Idempotent app-level singleton: settings panels only update its config, never own its timer. */
export function ensureAppMirrorSchedulerRuntime(
  options: MirrorSchedulerRuntimeOptions,
): MirrorSchedulerRuntime {
  if (!sharedRuntime) {
    const created = buildMirrorSchedulerRuntime(options);
    sharedRuntime = created.runtime;
    resetSharedRuntimeToDefaults = created.resetToDefaults;
  } else {
    sharedRuntime.updateOptions(options);
  }
  return sharedRuntime;
}

/** Used only when the whole application shell tears down (not when settings unmounts). */
export function disposeAppMirrorSchedulerRuntime(): void {
  sharedRuntime?.dispose();
  sharedRuntime = null;
  resetSharedRuntimeToDefaults = null;
}

/**
 * Mounts the single runtime from the application shell. Its cleanup is intentionally owned by
 * `disposeAppMirrorSchedulerRuntime`, never by the settings panel component.
 */
export function useAppMirrorSchedulerRuntime(): MirrorSchedulerRuntime {
  const client = useInkadeClient();
  const spacesQuery = useInkadeSpaces();
  const webSync = useWebSyncActions();
  const spaces = useMemo(() => toMirrorSpaces(spacesQuery.data ?? []), [spacesQuery.data]);
  const replicaStore: LocalReplicaStore | null = webSync?.runtime.replicaStore ?? null;
  const tauriRuntime = useMemo(() => detectTauriRuntime(), []);
  const router = useRouter({ warn: false });
  const support: MirrorSchedulerSupport = tauriRuntime !== null ? "desktop" : "web";

  useDesktopQuitFlushHandler({
    runtime: tauriRuntime,
    syncEngine: webSync?.runtime.engine ?? null,
    hasUnsavedChanges: () => getUnsavedNavigationBlocker().shouldBlock,
  });

  useDesktopShortcutRuntime({
    runtime: tauriRuntime,
    onOpenSettings: () => {
      if (router) {
        void router.navigate({ to: "/settings/$section", params: { section: "behavior" } });
      }
    },
  });

  const options = useMemo<MirrorSchedulerRuntimeOptions>(
    () => ({
      support,
      readConfig: readPersistedMirrorState,
      writeConfig: writePersistedMirrorState,
      runMirror: ({ targetDir }) =>
        runDesktopMarkdownMirror({
          client,
          spaces,
          replicaStore,
          targetDir,
          pickerHandle: getPickedMirrorHandle(targetDir) ?? undefined,
        }),
      canRun: () => !shouldDeferTauriSyncStart(client),
    }),
    [client, replicaStore, spaces, support],
  );

  const [runtime, setRuntime] = useState(() => ensureAppMirrorSchedulerRuntime(options));
  useEffect(() => {
    // Resolve the live singleton here: a StrictMode cleanup may have disposed the previous one,
    // and updating options directly avoids closing over a secondary panel's ref after it unmounts.
    const active = ensureAppMirrorSchedulerRuntime(options);
    active.start();
    setRuntime((prev) => (prev === active ? prev : active));
    // Never stop here: the runtime belongs to the app, not to the mounting component.
  }, [options]);

  return runtime;
}

export function useAppMirrorSchedulerState(): MirrorSchedulerState {
  const runtime = useAppMirrorSchedulerRuntime();
  return useSyncExternalStore(runtime.subscribe, runtime.getState, runtime.getState);
}
