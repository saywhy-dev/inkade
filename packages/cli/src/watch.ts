import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import {
  ANY_HOST_KIND,
  normalizeHostKind,
  resolveCancelAckTimeoutMs,
  truncateText,
  type HarnessWakeProfile,
  type InkadeEvent,
  type WakeEnvelope,
} from "@inkade/core";
import {
  createInkadeClient,
  subscribeInkadeEvents,
  type FetchLike,
  type InkadeClient,
} from "@inkade/sdk";
import { buildSidecarSecretFetch } from "./local-discovery.ts";
import { executeNudge } from "./nudge.ts";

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
    ...(wake.reason === "cancel_requested"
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
  readonly executeNudgeFn?: typeof executeNudge | undefined;
  readonly onNonFatalError?: ((error: unknown) => void) | undefined;
}): Promise<WatchWakeAction> {
  const { wake, target, client } = options;

  if (!shouldHandleWatchWake(wake, target)) {
    return { action: "ignored", reason: "session_mismatch" };
  }

  // Strictly block non-owner wakes (collaborator / system) from waking idle sessions or running nudge.
  if (wake.senderKind !== "owner") {
    return { action: "ignored", reason: `non_owner_sender:${wake.senderKind}` };
  }

  if (!target.profile.wakesIdle) {
    return { action: "ignored", reason: "harness_does_not_wake_idle" };
  }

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
      });
      if (!res.executed) {
        return { action: "ignored", reason: res.skippedReason ?? "nudge_skipped" };
      }
      await client.threadBindings
        .ackWakeEvent(wake.id, { status: "acked" })
        .catch((ackErr) => options.onNonFatalError?.(ackErr));
      return { action: "nudged", wakeId: wake.id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await client.threadBindings
        .ackWakeEvent(wake.id, { status: "failed", error: truncateText(message, 500, "") })
        .catch((ackErr) => options.onNonFatalError?.(ackErr));
      return { action: "nudge_failed", wakeId: wake.id, error: message };
    }
  }

  const out = options.output ?? process.stdout;
  out.write(`${JSON.stringify(buildWatchMonitorPayload(wake, target))}\n`);
  await client.threadBindings
    .ackWakeEvent(wake.id, { status: "acked" })
    .catch((ackErr) => options.onNonFatalError?.(ackErr));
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
  const sendHeartbeat = () => {
    if (!options.sessionId) return;
    void client.threadBindings
      .heartbeatBridgeSession({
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
        status: "online",
      })
      .catch((hbErr) => options.onNonFatalError?.(hbErr));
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
    },
    {
      onEvent: (event: InkadeEvent) => {
        if (event.type !== "wake.enqueued") return;
        void processWatchWakeEvent({
          wake: event.payload.wake,
          target: {
            profile: options.profile,
            sessionId: options.sessionId,
            workspacePath: options.workspacePath,
          },
          client,
          output: options.output,
        }).catch((error: unknown) => {
          // A failed write (EPIPE) used to become an unhandled rejection and kill the watch daemon.
          if (options.onNonFatalError) {
            options.onNonFatalError(error);
            return;
          }
          const message = error instanceof Error ? error.message : String(error);
          process.stderr.write(`inkade watch: wake handling failed: ${message}\n`);
        });
      },
    },
  );

  let resolved = false;
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const stop = () => {
    if (resolved) return;
    resolved = true;
    clearInterval(heartbeatTimer);
    sub.unsubscribe();
    resolveDone();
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
