import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import {
  ANY_HOST_KIND,
  normalizeHostKind,
  resolveCancelAckTimeoutMs,
  truncateText,
  WAKE_REASONS,
  WAKE_SENDER_KINDS,
  type HarnessWakeProfile,
  type InkadeEvent,
  type WakeEnvelope,
  BRIDGE_SESSION_STATUSES,
  WAKE_DELIVERY_STATUSES,
} from "@inkade/core";
import {
  composeSignalWithDeadline,
  createAbortError,
  createInkadeClient,
  DEFAULT_SSE_CONNECT_TIMEOUT_MS,
  DEFAULT_SSE_IDLE_TIMEOUT_MS,
  subscribeInkadeEvents,
  type FetchLike,
  type InkadeClient,
} from "@inkade/sdk";
import { buildSidecarSecretFetch } from "./local-discovery.ts";
import { executeNudge } from "./nudge.ts";

const DEFAULT_WATCH_HEARTBEAT_TIMEOUT_MS = 10_000;
const DEFAULT_WATCH_OFFLINE_HEARTBEAT_TIMEOUT_MS = 1_500;
const DEFAULT_WATCH_ACK_TIMEOUT_MS = 10_000;
const DEFAULT_WATCH_NUDGE_TIMEOUT_MS = 15_000;

export interface WatchSessionTarget {
  readonly profile: HarnessWakeProfile;
  readonly sessionId?: string | undefined;
  readonly workspacePath?: string | undefined;
}

/**
 * Canonicalizes a workspace path for wake routing: resolves `.`/`..`, trailing separators, and
 * symlinks (best effort) so `--workspace /repo`, a hook-reported `/repo/`, and `/repo/./` agree.
 */
export function canonicalizeWatchPath(rawPath: string | undefined): string | null {
  const trimmed = rawPath?.trim();
  if (!trimmed) return null;
  const resolved = resolve(trimmed);
  try {
    return realpathSync.native(resolved);
  } catch {
    // intentional-fallback: stale binding paths may not exist on this machine; the resolved form is
    // still canonical enough to route wakes deterministically.
    return resolved;
  }
}

function isPathInside(child: string, parent: string): boolean {
  if (child === parent) return true;
  const prefix = parent.endsWith(sep) ? parent : `${parent}${sep}`;
  return child.startsWith(prefix);
}

/**
 * True when both canonical paths address the same workspace, or one contains the other: hooks report
 * the subdirectory they ran in, while bindings and `--workspace` usually report the repository root.
 */
export function watchWorkspacePathsOverlap(a: string, b: string): boolean {
  return isPathInside(a, b) || isPathInside(b, a);
}

/**
 * Decides whether this watch session owns a wake. Workspace-addressed wakes fail closed when the
 * watch has no workspace path (previously any project's wake was accepted, injecting prompts
 * across projects).
 */
export function shouldHandleWatchWake(
  wake: WakeEnvelope,
  target: WatchSessionTarget,
): boolean {
  if (
    wake.targetAdeKind &&
    wake.targetAdeKind !== ANY_HOST_KIND &&
    wake.targetAdeKind !== normalizeHostKind(target.profile.name)
  ) {
    return false;
  }
  if (wake.targetExternalThreadId) {
    return Boolean(target.sessionId) && wake.targetExternalThreadId === target.sessionId;
  }
  if (!wake.targetWorkspacePath) return false;

  const wakeWorkspace = canonicalizeWatchPath(wake.targetWorkspacePath);
  const watchWorkspace = canonicalizeWatchPath(target.workspacePath);
  if (!wakeWorkspace || !watchWorkspace) return false;
  return watchWorkspacePathsOverlap(wakeWorkspace, watchWorkspace);
}

export type WatchWakeAction =
  | { readonly action: "ignored"; readonly reason: string }
  | { readonly action: "monitor_emitted"; readonly wakeId: string }
  | { readonly action: "nudged"; readonly wakeId: string }
  | { readonly action: "nudge_failed"; readonly wakeId: string; readonly error: string };

export function buildWatchMonitorPayload(
  wake: WakeEnvelope,
  target: WatchSessionTarget,
): Record<string, unknown> {
  return {
    type: "inkade.wake.v2",
    wakeId: wake.id,
    reason: wake.reason,
    summary: wake.summary,
    target: wake.target,
    targetTitle: wake.targetTitle,
    commentId: wake.commentId ?? null,
    rootWakeId: wake.rootWakeId ?? null,
    hop: wake.hop,
    ...(wake.reason === WAKE_REASONS.byKey.CancelRequested
      ? {
          cancelAckTimeoutMs: resolveCancelAckTimeoutMs(target.profile.name, {
            [normalizeHostKind(target.profile.name)]: target.profile,
          }),
        }
      : {}),
    formattedPromptText: wake.formattedPromptText,
  };
}

export async function processWatchWakeEvent(options: {
  readonly wake: WakeEnvelope;
  readonly target: WatchSessionTarget;
  readonly client: Pick<InkadeClient, "threadBindings">;
  readonly output?: NodeJS.WritableStream | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly executeNudgeFn?: typeof executeNudge | undefined;
  readonly onNonFatalError?: ((error: unknown) => void) | undefined;
}): Promise<WatchWakeAction> {
  const { wake, target, client, signal } = options;

  if (signal?.aborted) {
    return { action: "ignored", reason: "aborted" };
  }

  if (!shouldHandleWatchWake(wake, target)) {
    return { action: "ignored", reason: "session_mismatch" };
  }

  // Strictly block non-owner wakes (collaborator / system) from waking idle sessions or running nudge.
  if (wake.senderKind !== WAKE_SENDER_KINDS.byKey.Owner) {
    return { action: "ignored", reason: `non_owner_sender:${wake.senderKind}` };
  }

  if (!target.profile.wakesIdle) {
    return { action: "ignored", reason: "harness_does_not_wake_idle" };
  }

  const ackOptions = signal
    ? { signal, timeoutMs: DEFAULT_WATCH_ACK_TIMEOUT_MS }
    : { timeoutMs: DEFAULT_WATCH_ACK_TIMEOUT_MS };

  if (target.profile.nudge) {
    if (!target.sessionId) {
      return { action: "ignored", reason: "missing_session_id" };
    }
    const nudgeFn = options.executeNudgeFn ?? executeNudge;
    try {
      const res = await nudgeFn({
        profile: target.profile,
        wake,
        sessionId: target.sessionId,
        timeoutMs: DEFAULT_WATCH_NUDGE_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
      });
      if (!res.executed) {
        return { action: "ignored", reason: res.skippedReason ?? "nudge_skipped" };
      }
      if (!signal?.aborted) {
        await client.threadBindings
          .ackWakeEvent(wake.id, { status: WAKE_DELIVERY_STATUSES.byKey.Acked }, ackOptions)
          .catch((ackErr) => options.onNonFatalError?.(ackErr));
      }
      return { action: "nudged", wakeId: wake.id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!signal?.aborted) {
        await client.threadBindings
          .ackWakeEvent(
            wake.id,
            { status: WAKE_DELIVERY_STATUSES.byKey.Failed, error: truncateText(message, 500, "") },
            ackOptions,
          )
          .catch((ackErr) => options.onNonFatalError?.(ackErr));
      }
      return { action: "nudge_failed", wakeId: wake.id, error: message };
    }
  }

  const out = options.output ?? process.stdout;
  out.write(`${JSON.stringify(buildWatchMonitorPayload(wake, target))}\n`);
  if (!signal?.aborted) {
    await client.threadBindings
      .ackWakeEvent(wake.id, { status: WAKE_DELIVERY_STATUSES.byKey.Acked }, ackOptions)
      .catch((ackErr) => options.onNonFatalError?.(ackErr));
  }
  return { action: "monitor_emitted", wakeId: wake.id };
}

export interface RunWatchCommandOptions {
  readonly baseUrl: string;
  readonly token?: string | undefined;
  readonly sidecarSecret?: string | undefined;
  readonly profile: HarnessWakeProfile;
  readonly sessionId?: string | undefined;
  readonly workspacePath?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly output?: NodeJS.WritableStream | undefined;
  readonly heartbeatIntervalMs?: number | undefined;
  readonly offlineHeartbeatTimeoutMs?: number | undefined;
  readonly onNonFatalError?: ((error: unknown) => void) | undefined;
  readonly fetchImpl?: FetchLike | undefined;
}

export function startWatchBridge(options: RunWatchCommandOptions): {
  readonly stop: () => void;
  readonly done: Promise<void>;
} {
  const fetchFn = buildSidecarSecretFetch(
    options.sidecarSecret,
    options.baseUrl,
    options.fetchImpl,
  );
  const client = createInkadeClient({
    baseUrl: options.baseUrl,
    ...(options.token ? { token: options.token } : {}),
    ...(fetchFn ? { fetch: fetchFn } : {}),
  });
  const adeKind = normalizeHostKind(options.profile.name);
  const stopController = new AbortController();
  let resolved = false;
  let activeHeartbeatCleanup: (() => void) | null = null;
  const activeWakeControllers = new Set<AbortController>();

  const sendHeartbeat = () => {
    if (resolved || stopController.signal.aborted || !options.sessionId) return;
    activeHeartbeatCleanup?.();
    const composed = composeSignalWithDeadline(
      stopController.signal,
      DEFAULT_WATCH_HEARTBEAT_TIMEOUT_MS,
      {
        message: `Watch heartbeat timed out after ${DEFAULT_WATCH_HEARTBEAT_TIMEOUT_MS}ms`,
        outcomeMayBeUnknown: true,
      },
    );
    const cleanupHb = (): void => {
      composed.cleanup();
      if (activeHeartbeatCleanup === cleanupHb) {
        activeHeartbeatCleanup = null;
      }
    };
    activeHeartbeatCleanup = cleanupHb;
    void client.threadBindings
      .heartbeatBridgeSession(
        {
          harnessName: options.profile.name,
          adeKind,
          externalThreadId: options.sessionId,
          workspacePath: options.workspacePath ?? null,
          pid: process.ppid ?? process.pid,
          capabilities: {
            hookDialect: options.profile.hookDialect ?? null,
            wakesIdle: options.profile.wakesIdle,
            watch: true,
          },
          status: BRIDGE_SESSION_STATUSES.byKey.Online,
        },
        { signal: composed.signal, timeoutMs: DEFAULT_WATCH_HEARTBEAT_TIMEOUT_MS },
      )
      .catch((hbErr) => {
        if (!resolved) options.onNonFatalError?.(hbErr);
      })
      .finally(cleanupHb);
  };

  sendHeartbeat();
  const intervalMs = options.heartbeatIntervalMs ?? 30_000;
  const heartbeatTimer = setInterval(sendHeartbeat, intervalMs);
  heartbeatTimer.unref?.();

  const sub = subscribeInkadeEvents(
    {
      baseUrl: options.baseUrl,
      ...(options.token ? { token: options.token } : {}),
      ...(fetchFn ? { fetch: fetchFn } : {}),
      connectTimeoutMs: DEFAULT_SSE_CONNECT_TIMEOUT_MS,
      idleTimeoutMs: DEFAULT_SSE_IDLE_TIMEOUT_MS,
      signal: stopController.signal,
    },
    {
      onError: options.onNonFatalError,
      onEvent: (event: InkadeEvent) => {
        if (resolved || stopController.signal.aborted || event.type !== "wake.enqueued") return;
        const wakeController = new AbortController();
        const onStopAbort = (): void => {
          wakeController.abort(stopController.signal.reason);
        };
        stopController.signal.addEventListener("abort", onStopAbort, { once: true });
        activeWakeControllers.add(wakeController);
        void processWatchWakeEvent({
          wake: event.payload.wake,
          target: {
            profile: options.profile,
            sessionId: options.sessionId,
            workspacePath: options.workspacePath,
          },
          client,
          output: options.output,
          signal: wakeController.signal,
          onNonFatalError: options.onNonFatalError,
        })
          .catch((error: unknown) => {
            if (resolved || wakeController.signal.aborted) return;
            // A failed write (EPIPE) used to become an unhandled rejection and kill the watch daemon.
            if (options.onNonFatalError) {
              options.onNonFatalError(error);
              return;
            }
            const message = error instanceof Error ? error.message : String(error);
            process.stderr.write(`inkade watch: wake handling failed: ${message}\n`);
          })
          .finally(() => {
            stopController.signal.removeEventListener("abort", onStopAbort);
            activeWakeControllers.delete(wakeController);
          });
      },
    },
  );

  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const stop = () => {
    if (resolved) return;
    resolved = true;
    clearInterval(heartbeatTimer);
    if (options.signal) {
      options.signal.removeEventListener("abort", stop);
    }
    const stopReason = createAbortError("watch stopped");
    stopController.abort(stopReason);
    activeHeartbeatCleanup?.();
    for (const wakeController of activeWakeControllers) {
      wakeController.abort(stopReason);
    }
    activeWakeControllers.clear();
    sub.unsubscribe();
    if (!options.sessionId) {
      resolveDone();
      return;
    }
    const offlineTimeoutMs =
      options.offlineHeartbeatTimeoutMs ?? DEFAULT_WATCH_OFFLINE_HEARTBEAT_TIMEOUT_MS;
    const offlineController = new AbortController();
    const offlineTimer = setTimeout(() => {
      offlineController.abort(createAbortError("watch offline heartbeat timed out"));
    }, offlineTimeoutMs);
    offlineTimer.unref?.();
    void client.threadBindings
      .heartbeatBridgeSession(
        {
          harnessName: options.profile.name,
          adeKind,
          externalThreadId: options.sessionId,
          workspacePath: options.workspacePath ?? null,
          pid: process.ppid ?? process.pid,
          capabilities: {
            hookDialect: options.profile.hookDialect ?? null,
            wakesIdle: options.profile.wakesIdle,
            watch: true,
          },
          status: BRIDGE_SESSION_STATUSES.byKey.Offline,
        },
        { signal: offlineController.signal, timeoutMs: offlineTimeoutMs },
      )
      .catch((hbErr) => options.onNonFatalError?.(hbErr))
      .finally(() => {
        clearTimeout(offlineTimer);
        resolveDone();
      });
  };

  if (options.signal) {
    if (options.signal.aborted) {
      stop();
    } else {
      options.signal.addEventListener("abort", stop, { once: true });
    }
  }

  return { stop, done };
}
