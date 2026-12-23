import { ignoreExpectedError } from "@inkade/core";
import { detectTauriRuntime, type TauriRuntimeBridge } from "@inkade/desktop/bridge";
import { flushActiveSaveHandlers } from "@inkade/ui";
import { useEffect, useRef } from "react";

export const PREPARE_QUIT_EVENT = "inkade://prepare-quit";
export const CONFIRM_QUIT_COMMAND = "confirm_quit";
const DEFAULT_QUIT_FLUSH_TIMEOUT_MS = 1800;
const MIN_QUIT_FLUSH_TIMEOUT_MS = 200;
const RUST_EXIT_HEADROOM_MS = 500;

export interface QuitFlushSyncEngine {
  readonly flushLocalDraftsNow?: (() => Promise<void>) | undefined;
  readonly syncNow?: (() => Promise<unknown>) | undefined;
}

export interface FlushBeforeDesktopQuitOptions {
  readonly runtime: Pick<TauriRuntimeBridge, "invoke">;
  readonly payload?: unknown;
  readonly syncEngine?: QuitFlushSyncEngine | null | undefined;
  readonly flushEditors?: (() => void) | undefined;
  readonly hasUnsavedChanges?: (() => boolean) | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface FlushBeforeDesktopQuitResult {
  readonly generation: number | null;
  readonly hadUnsavedChanges: boolean;
  readonly flushedSync: boolean;
  readonly timedOut: boolean;
  readonly confirmed: boolean;
}

async function runBestEffort<T>(
  work: () => T | Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await work();
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
    return fallback;
  }
}

function parsePrepareQuitPayload(raw: unknown): {
  readonly generation: number | null;
  readonly timeoutMs: number;
} {
  if (!raw || typeof raw !== "object") {
    return { generation: null, timeoutMs: DEFAULT_QUIT_FLUSH_TIMEOUT_MS };
  }
  const record = raw as Record<string, unknown>;
  const generation =
    typeof record["generation"] === "number" && Number.isFinite(record["generation"])
      ? record["generation"]
      : null;
  const rawTimeout = record["timeoutMs"];
  const timeoutMs =
    typeof rawTimeout === "number" && Number.isFinite(rawTimeout)
      ? Math.min(
          DEFAULT_QUIT_FLUSH_TIMEOUT_MS,
          Math.max(MIN_QUIT_FLUSH_TIMEOUT_MS, rawTimeout - RUST_EXIT_HEADROOM_MS),
        )
      : DEFAULT_QUIT_FLUSH_TIMEOUT_MS;
  return { generation, timeoutMs };
}

async function runWithTimeout(
  work: Promise<void>,
  timeoutMs: number,
): Promise<{ readonly timedOut: boolean }> {
  let timerId: ReturnType<typeof setTimeout> | null = null;
  try {
    const outcome = await Promise.race([
      work.then(() => "done" as const),
      new Promise<"timeout">((resolve) => {
        timerId = setTimeout(() => resolve("timeout"), timeoutMs);
      }),
    ]);
    return { timedOut: outcome === "timeout" };
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }
}

/**
 * Single quit-flush handshake for the desktop shell:
 * 1) flushes mounted editor save handlers,
 * 2) drains local drafts and pushes pending sync mutations within a bounded timeout,
 * 3) always acknowledges `confirm_quit` so the Rust host exits cleanly without hanging.
 */
export async function flushBeforeDesktopQuit(
  options: FlushBeforeDesktopQuitOptions,
): Promise<FlushBeforeDesktopQuitResult> {
  const { generation, timeoutMs: payloadTimeout } = parsePrepareQuitPayload(options.payload);
  const timeoutMs = options.timeoutMs ?? payloadTimeout;
  const flushEditors = options.flushEditors ?? flushActiveSaveHandlers;

  const hadUnsavedChanges = await runBestEffort(
    () => options.hasUnsavedChanges?.() ?? false,
    false,
  );

  let flushedSync = false;
  const timedOut = await runBestEffort(async () => {
    const flushWork = (async (): Promise<void> => {
      await runBestEffort(() => flushEditors(), undefined);
      // Yield one microtask so synchronous save handlers can enqueue local draft mutations.
      await Promise.resolve();
      const engine = options.syncEngine;
      if (!engine) return;
      if (engine.flushLocalDraftsNow) {
        await engine.flushLocalDraftsNow();
      }
      if (engine.syncNow) {
        await engine.syncNow();
      }
      flushedSync = true;
    })();

    const race = await runWithTimeout(flushWork, timeoutMs);
    return race.timedOut;
  }, false);

  const confirmed = await runBestEffort(async () => {
    await options.runtime.invoke(CONFIRM_QUIT_COMMAND, { generation });
    return true;
  }, false);

  return {
    generation,
    hadUnsavedChanges,
    flushedSync,
    timedOut,
    confirmed,
  };
}

/**
 * Listens for `inkade://prepare-quit` from the Tauri shell and runs `flushBeforeDesktopQuit`
 * with single-flight protection so repeated quit events never race exit confirmation.
 */
export function useDesktopQuitFlushHandler(options: {
  readonly syncEngine?: QuitFlushSyncEngine | null | undefined;
  readonly hasUnsavedChanges?: (() => boolean) | undefined;
  readonly runtime?: TauriRuntimeBridge | null | undefined;
}): void {
  const syncEngineRef = useRef(options.syncEngine ?? null);
  const hasUnsavedChangesRef = useRef(options.hasUnsavedChanges);
  const inFlightRef = useRef(false);
  syncEngineRef.current = options.syncEngine ?? null;
  hasUnsavedChangesRef.current = options.hasUnsavedChanges;

  const runtime = options.runtime === undefined ? detectTauriRuntime() : options.runtime;

  useEffect(() => {
    if (!runtime?.listen) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void runBestEffort(async () => {
      if (!runtime.listen) return;
      const fn = await runtime.listen(PREPARE_QUIT_EVENT, (payload) => {
        if (inFlightRef.current) return;
        inFlightRef.current = true;
        void flushBeforeDesktopQuit({
          runtime,
          payload,
          syncEngine: syncEngineRef.current,
          hasUnsavedChanges: hasUnsavedChangesRef.current,
        }).finally(() => {
          inFlightRef.current = false;
        });
      });
      if (disposed) fn();
      else unlisten = fn;
    }, undefined);

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [runtime]);
}
