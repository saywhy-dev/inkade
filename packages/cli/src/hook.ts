import {
  formatHookDialectResponse,
  ignoreExpectedError,
  normalizeHostKind,
  type BuiltinHookDialect,
  type HarnessWakeProfile,
  type HookDialectResponse,
  type WakeEnvelope,
  BRIDGE_SESSION_STATUSES,
  WAKE_DELIVERY_STATUSES,
} from "@inkade/core";
import {
  composeSignalWithDeadline,
  createInkadeClient,
  createTimeoutError,
  isAbortError,
  isLikelyNetworkError,
  isTimeoutError,
  isUnknownWriteOutcome,
  type ComposedDeadlineSignal,
  type FetchLike,
  type InkadeClient,
} from "@inkade/sdk";
import { buildSidecarSecretFetch } from "./local-discovery.ts";
import { resolveSessionIdFromContext } from "./profiles.ts";

export const DEFAULT_HOOK_TIMEOUT_MS = 3_000;
export const MIN_HOOK_TIMEOUT_MS = 200;
export const MAX_HOOK_TIMEOUT_MS = 30_000;
export const HOOK_STDIN_TIMEOUT_MS = 500;
const MAX_HOOK_STDIN_BYTES = 1024 * 1024;

export type HookDegradedReason = "timeout" | "aborted" | "unreachable" | "error";
export type HookDegradedStage = "stdin" | "heartbeat" | "poll" | "ack" | "discovery";
export type HookHeartbeatStatus = "ok" | "skipped" | "failed" | "timeout_unknown";

export interface HookAckOutcome {
  readonly wakeId: string;
  readonly status: "acked" | "failed" | "timeout_unknown";
}

export function clampHookTimeoutMs(raw: number | string | undefined): number {
  let parsed = Number.NaN;
  if (typeof raw === "number") {
    parsed = raw;
  } else if (typeof raw === "string") {
    parsed = Number(raw.trim());
  }
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_HOOK_TIMEOUT_MS;
  }
  return Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(MIN_HOOK_TIMEOUT_MS, Math.floor(parsed)));
}

function resolveInternalHookTimeoutMs(raw: number | undefined, fallbackMs: number): number {
  if (raw === undefined) return fallbackMs;
  if (!Number.isFinite(raw)) return DEFAULT_HOOK_TIMEOUT_MS;
  return Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(0, Math.floor(raw)));
}

function resolvePreStartDegradedReason(signal: AbortSignal | undefined): HookDegradedReason {
  if (signal?.aborted && !isTimeoutError(signal.reason)) {
    return "aborted";
  }
  return "timeout";
}

function classifyHookDegradedReason(
  err: unknown,
  composed: ComposedDeadlineSignal,
  callerAborted: boolean,
  callerReason?: unknown,
): HookDegradedReason {
  if (
    isTimeoutError(err) ||
    composed.didTimeout() ||
    (callerAborted && isTimeoutError(callerReason))
  ) {
    return "timeout";
  }
  if (isAbortError(err) || callerAborted) return "aborted";
  if (isLikelyNetworkError(err)) return "unreachable";
  return "error";
}

function raceWithHookDeadline<T>(
  operation: Promise<T>,
  composed: ComposedDeadlineSignal,
  timeoutMessage: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const detach = (): void => {
      composed.signal.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      detach();
      if (composed.didTimeout()) {
        reject(composed.getTimeoutError() ?? createTimeoutError(timeoutMessage, { outcomeMayBeUnknown: true }));
        return;
      }
      const reason: unknown = composed.signal.reason;
      reject(reason instanceof Error ? reason : new Error("Hook aborted"));
    };
    if (composed.signal.aborted) {
      void operation.then(undefined, () => undefined);
      onAbort();
      return;
    }
    composed.signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => {
        if (settled) return;
        settled = true;
        detach();
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        detach();
        if (composed.didTimeout() && !isTimeoutError(err)) {
          reject(composed.getTimeoutError() ?? createTimeoutError(timeoutMessage, { outcomeMayBeUnknown: true }));
          return;
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

export function writeHookDegradedDiagnostic(
  stderr: { write(chunk: string): unknown } | undefined,
  info: {
    readonly reason: HookDegradedReason;
    readonly stage: HookDegradedStage;
    readonly timeoutMs: number;
    readonly critical: boolean;
    readonly heartbeatStatus: HookHeartbeatStatus;
    readonly ackOutcomes: readonly HookAckOutcome[];
  },
): void {
  const hasUnknownOutcome =
    info.heartbeatStatus === "timeout_unknown" ||
    info.ackOutcomes.some((item) => item.status === "timeout_unknown");
  stderr?.write(
    `${JSON.stringify({
      event: "inkade.hook.degraded",
      reason: info.reason,
      stage: info.stage,
      outcome: hasUnknownOutcome ? "timeout_unknown" : "unknown_or_skipped",
      timeoutMs: info.timeoutMs,
      critical: info.critical,
      heartbeatStatus: info.heartbeatStatus,
      ackOutcomes: info.ackOutcomes,
    })}\n`,
  );
}

export function parseHookStdinJson(rawStdin: string): Record<string, unknown> {
  const trimmed = rawStdin.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
  }
  return {};
}

export interface ExecuteHookOptions {
  readonly eventName: string;
  readonly profile: HarnessWakeProfile;
  readonly stdinRaw: string;
  readonly client: Pick<InkadeClient, "threadBindings">;
  readonly explicitSessionId?: string | undefined;
  readonly explicitWorkspacePath?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly cwd?: string | undefined;
  readonly pid?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly critical?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onNonFatalError?: ((error: unknown) => void) | undefined;
}

export interface ExecuteHookResult {
  readonly wakes: readonly WakeEnvelope[];
  readonly output: HookDialectResponse;
  readonly sessionId?: string | undefined;
  readonly workspacePath?: string | undefined;
  readonly status: "ok" | "degraded";
  readonly heartbeatStatus: HookHeartbeatStatus;
  readonly ackOutcomes: readonly HookAckOutcome[];
  readonly degradedReason?: HookDegradedReason | undefined;
  readonly degradedStage?: HookDegradedStage | undefined;
  readonly timeoutMs: number;
  readonly critical: boolean;
}

export interface RunHookCommandResult extends ExecuteHookResult {
  readonly exitCode: number;
}

async function runHookHeartbeat(params: {
  readonly options: ExecuteHookOptions;
  readonly sessionId: string;
  readonly adeKind: ReturnType<typeof normalizeHostKind>;
  readonly workspacePath: string | undefined;
  readonly status: typeof BRIDGE_SESSION_STATUSES.byKey.Online | typeof BRIDGE_SESSION_STATUSES.byKey.Offline;
  readonly composed: ComposedDeadlineSignal;
  readonly remainingMs: () => number;
}): Promise<{ readonly status: HookHeartbeatStatus; readonly degradedReason?: HookDegradedReason }> {
  const { options, sessionId, adeKind, workspacePath, status, composed, remainingMs } = params;
  if (composed.signal.aborted || remainingMs() <= 0) {
    return {
      status: "skipped",
      degradedReason: composed.didTimeout() ? "timeout" : "aborted",
    };
  }
  try {
    await raceWithHookDeadline(
      options.client.threadBindings.heartbeatBridgeSession(
        {
          harnessName: options.profile.name,
          adeKind,
          externalThreadId: sessionId,
          workspacePath: workspacePath ?? null,
          pid: options.pid ?? process.ppid ?? process.pid,
          capabilities: {
            hookDialect: options.profile.hookDialect ?? null,
            wakesIdle: options.profile.wakesIdle,
          },
          status,
        },
        { signal: composed.signal, timeoutMs: Math.max(1, remainingMs()) },
      ),
      composed,
      "Hook heartbeat timed out",
    );
    return { status: "ok" };
  } catch (hbErr) {
    options.onNonFatalError?.(hbErr);
    const unknownWrite = isUnknownWriteOutcome(hbErr) || isTimeoutError(hbErr) || composed.didTimeout();
    return {
      status: unknownWrite ? "timeout_unknown" : "failed",
      degradedReason: classifyHookDegradedReason(
        hbErr,
        composed,
        Boolean(options.signal?.aborted),
        options.signal?.reason,
      ),
    };
  }
}

async function runHookAcks(params: {
  readonly options: ExecuteHookOptions;
  readonly wakes: readonly WakeEnvelope[];
  readonly composed: ComposedDeadlineSignal;
  readonly remainingMs: () => number;
}): Promise<{ readonly outcomes: readonly HookAckOutcome[]; readonly degradedReason?: HookDegradedReason }> {
  const { options, wakes, composed, remainingMs } = params;
  if (wakes.length === 0) return { outcomes: [] };
  if (composed.signal.aborted || remainingMs() <= 0) {
    return {
      outcomes: wakes.map((wake) => ({ wakeId: wake.id, status: "failed" as const })),
      degradedReason: composed.didTimeout() ? "timeout" : "aborted",
    };
  }
  let firstReason: HookDegradedReason | undefined;
  const outcomes = await Promise.all(
    wakes.map(async (wake): Promise<HookAckOutcome> => {
      try {
        await raceWithHookDeadline(
          options.client.threadBindings.ackWakeEvent(
            wake.id,
            { status: WAKE_DELIVERY_STATUSES.byKey.Acked },
            { signal: composed.signal, timeoutMs: Math.max(1, remainingMs()) },
          ),
          composed,
          `Hook ack timed out for ${wake.id}`,
        );
        return { wakeId: wake.id, status: "acked" };
      } catch (ackErr) {
        options.onNonFatalError?.(ackErr);
        firstReason ??= classifyHookDegradedReason(
          ackErr,
          composed,
          Boolean(options.signal?.aborted),
          options.signal?.reason,
        );
        const unknownWrite = isUnknownWriteOutcome(ackErr) || isTimeoutError(ackErr) || composed.didTimeout();
        return {
          wakeId: wake.id,
          status: unknownWrite ? "timeout_unknown" : "failed",
        };
      }
    }),
  );
  return { outcomes, ...(firstReason ? { degradedReason: firstReason } : {}) };
}

function buildEmptyHookResult(params: {
  readonly output: HookDialectResponse;
  readonly sessionId?: string | undefined;
  readonly workspacePath?: string | undefined;
  readonly status: "ok" | "degraded";
  readonly heartbeatStatus: HookHeartbeatStatus;
  readonly degradedReason?: HookDegradedReason | undefined;
  readonly degradedStage?: HookDegradedStage | undefined;
  readonly timeoutMs: number;
  readonly critical: boolean;
}): ExecuteHookResult {
  return {
    wakes: [],
    output: params.output,
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
    status: params.status,
    heartbeatStatus: params.heartbeatStatus,
    ackOutcomes: [],
    ...(params.degradedReason !== undefined ? { degradedReason: params.degradedReason } : {}),
    ...(params.degradedStage !== undefined ? { degradedStage: params.degradedStage } : {}),
    timeoutMs: params.timeoutMs,
    critical: params.critical,
  };
}

export async function executeHook(options: ExecuteHookOptions): Promise<ExecuteHookResult> {
  const timeoutMs = resolveInternalHookTimeoutMs(options.timeoutMs, DEFAULT_HOOK_TIMEOUT_MS);
  const critical = options.critical === true;
  const stdinPayload = parseHookStdinJson(options.stdinRaw);
  const sessionId = resolveSessionIdFromContext(options.profile, {
    explicitSessionId: options.explicitSessionId,
    stdinPayload,
    env: options.env,
  });
  const stdinCwd =
    typeof stdinPayload.cwd === "string" && stdinPayload.cwd.trim().length > 0
      ? stdinPayload.cwd.trim()
      : undefined;
  const workspacePath = options.explicitWorkspacePath?.trim() || stdinCwd || options.cwd;
  const adeKind = normalizeHostKind(options.profile.name);
  const dialect: BuiltinHookDialect = options.profile.hookDialect ?? "claude-code";
  const isSessionEnd = options.eventName.trim().toLowerCase() === "sessionend";
  const emptyOutput = formatHookDialectResponse(dialect, options.eventName, []);

  if (timeoutMs <= 0 || options.signal?.aborted) {
    return buildEmptyHookResult({
      output: emptyOutput,
      sessionId,
      workspacePath,
      status: "degraded",
      heartbeatStatus: "skipped",
      degradedReason: resolvePreStartDegradedReason(options.signal),
      degradedStage: "poll",
      timeoutMs,
      critical,
    });
  }

  const deadlineAt = Date.now() + timeoutMs;
  const remainingMs = (): number => Math.max(0, deadlineAt - Date.now());
  const composed = composeSignalWithDeadline(options.signal, timeoutMs, {
    message: `Hook timed out after ${timeoutMs}ms`,
    outcomeMayBeUnknown: true,
  });

  let heartbeatStatus: HookHeartbeatStatus = "skipped";
  let degradedReason: HookDegradedReason | undefined;
  let degradedStage: HookDegradedStage | undefined;

  try {
    if (sessionId) {
      const hb = await runHookHeartbeat({
        options,
        sessionId,
        adeKind,
        workspacePath,
        status: isSessionEnd
          ? BRIDGE_SESSION_STATUSES.byKey.Offline
          : BRIDGE_SESSION_STATUSES.byKey.Online,
        composed,
        remainingMs,
      });
      heartbeatStatus = hb.status;
      if (hb.degradedReason) {
        degradedReason = hb.degradedReason;
        degradedStage = "heartbeat";
      }
    }

    if (isSessionEnd) {
      return buildEmptyHookResult({
        output: emptyOutput,
        sessionId,
        workspacePath,
        status: degradedReason !== undefined ? "degraded" : "ok",
        heartbeatStatus,
        degradedReason,
        degradedStage,
        timeoutMs,
        critical,
      });
    }

    if (composed.signal.aborted || remainingMs() <= 0) {
      return buildEmptyHookResult({
        output: emptyOutput,
        sessionId,
        workspacePath,
        status: "degraded",
        heartbeatStatus,
        degradedReason: degradedReason ?? (composed.didTimeout() ? "timeout" : "aborted"),
        degradedStage: degradedStage ?? "poll",
        timeoutMs,
        critical,
      });
    }

    let wakes: readonly WakeEnvelope[];
    try {
      wakes = await raceWithHookDeadline(
        options.client.threadBindings.pollWakeEvents(
          {
            adeKind,
            ...(sessionId ? { externalThreadId: sessionId } : {}),
            ...(workspacePath ? { workspacePath } : {}),
            markDelivered: true,
          },
          { signal: composed.signal, timeoutMs: Math.max(1, remainingMs()) },
        ),
        composed,
        "Hook wake poll timed out",
      );
    } catch (pollErr) {
      options.onNonFatalError?.(pollErr);
      return buildEmptyHookResult({
        output: emptyOutput,
        sessionId,
        workspacePath,
        status: "degraded",
        heartbeatStatus,
        degradedReason:
          degradedReason ??
          classifyHookDegradedReason(
            pollErr,
            composed,
            Boolean(options.signal?.aborted),
            options.signal?.reason,
          ),
        degradedStage: degradedStage ?? "poll",
        timeoutMs,
        critical,
      });
    }

    const output = formatHookDialectResponse(dialect, options.eventName, wakes);
    const acks = await runHookAcks({ options, wakes, composed, remainingMs });
    if (acks.degradedReason) {
      degradedReason ??= acks.degradedReason;
      degradedStage ??= "ack";
    }

    return {
      wakes,
      output,
      ...(sessionId ? { sessionId } : {}),
      ...(workspacePath ? { workspacePath } : {}),
      status: degradedReason !== undefined ? "degraded" : "ok",
      heartbeatStatus,
      ackOutcomes: acks.outcomes,
      ...(degradedReason !== undefined ? { degradedReason } : {}),
      ...(degradedStage !== undefined ? { degradedStage } : {}),
      timeoutMs,
      critical,
    };
  } finally {
    composed.cleanup();
  }
}

interface HookStdinReadResult {
  readonly text: string;
  readonly timedOut: boolean;
  readonly aborted: boolean;
}

function readHookStdinWithTimeout(
  stream: NodeJS.ReadableStream,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<HookStdinReadResult> {
  if ("isTTY" in stream && (stream as { isTTY?: boolean }).isTTY) {
    return Promise.resolve({ text: "", timedOut: false, aborted: false });
  }
  if ((stream as { readableEnded?: boolean }).readableEnded === true) {
    return Promise.resolve({ text: "", timedOut: false, aborted: false });
  }
  if (signal?.aborted) {
    return Promise.resolve({ text: "", timedOut: false, aborted: true });
  }
  if (timeoutMs <= 0) {
    return Promise.resolve({ text: "", timedOut: true, aborted: false });
  }

  return new Promise<HookStdinReadResult>((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    let reachedEof = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const detach = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener("abort", onAbort);
      stream.removeListener("data", onData);
      stream.removeListener("end", onEnd);
      stream.removeListener("close", onClose);
      stream.removeListener("error", onError);
      if (!reachedEof && typeof (stream as { pause?: () => void }).pause === "function") {
        (stream as { pause: () => void }).pause();
      }
    };

    const finish = (timedOut: boolean, aborted: boolean): void => {
      if (settled) return;
      settled = true;
      detach();
      resolve({
        text: chunks.length > 0 ? Buffer.concat(chunks).toString("utf8") : "",
        timedOut,
        aborted,
      });
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (totalBytes + buf.byteLength > MAX_HOOK_STDIN_BYTES) {
        const remaining = MAX_HOOK_STDIN_BYTES - totalBytes;
        if (remaining > 0) chunks.push(buf.subarray(0, remaining));
        finish(false, false);
        return;
      }
      totalBytes += buf.byteLength;
      chunks.push(buf);
    };
    const onEnd = (): void => {
      reachedEof = true;
      finish(false, false);
    };
    const onClose = (): void => {
      reachedEof = true;
      finish(false, false);
    };
    const onError = (err: unknown): void => {
      ignoreExpectedError(err, "stream_closed");
      finish(false, false);
    };
    const onAbort = (): void => {
      finish(false, true);
    };

    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("close", onClose);
    stream.on("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => {
      finish(true, false);
    }, timeoutMs);
  });
}

export interface RunHookCommandOptions {
  readonly eventName: string;
  readonly profile: HarnessWakeProfile;
  readonly baseUrl: string;
  readonly token?: string | undefined;
  readonly sidecarSecret?: string | undefined;
  readonly explicitSessionId?: string | undefined;
  readonly explicitWorkspacePath?: string | undefined;
  readonly input?: NodeJS.ReadableStream | undefined;
  readonly output?: NodeJS.WritableStream | undefined;
  readonly stderr?: { write(chunk: string): unknown } | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly timeoutMs?: number | undefined;
  readonly stdinTimeoutMs?: number | undefined;
  readonly critical?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

function resolveHookExitCode(result: ExecuteHookResult): number {
  if (!result.critical || result.status === "ok") return 0;
  return result.degradedReason === "timeout" ? 124 : 1;
}

export async function runHookCommand(options: RunHookCommandOptions): Promise<RunHookCommandResult> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const critical = options.critical === true;
  const timeoutMs =
    options.timeoutMs !== undefined
      ? resolveInternalHookTimeoutMs(options.timeoutMs, DEFAULT_HOOK_TIMEOUT_MS)
      : clampHookTimeoutMs(options.env?.INKADE_HOOK_TIMEOUT_MS);
  const dialect: BuiltinHookDialect = options.profile.hookDialect ?? "claude-code";
  const emptyOutput = formatHookDialectResponse(dialect, options.eventName, []);

  if (timeoutMs <= 0 || options.signal?.aborted) {
    const reason = resolvePreStartDegradedReason(options.signal);
    const result: ExecuteHookResult = {
      wakes: [],
      output: emptyOutput,
      status: "degraded",
      heartbeatStatus: "skipped",
      ackOutcomes: [],
      degradedReason: reason,
      degradedStage: "stdin",
      timeoutMs,
      critical,
    };
    writeHookDegradedDiagnostic(stderr, {
      reason,
      stage: "stdin",
      timeoutMs,
      critical,
      heartbeatStatus: "skipped",
      ackOutcomes: [],
    });
    if (!critical) {
      output.write(`${JSON.stringify(result.output)}\n`);
    }
    return { ...result, exitCode: resolveHookExitCode(result) };
  }

  const deadlineAt = Date.now() + timeoutMs;
  const remainingMs = (): number => Math.max(0, deadlineAt - Date.now());
  const composed = composeSignalWithDeadline(options.signal, timeoutMs, {
    message: `Hook timed out after ${timeoutMs}ms`,
    outcomeMayBeUnknown: true,
  });

  try {
    const stdinBudgetMs = Math.min(options.stdinTimeoutMs ?? HOOK_STDIN_TIMEOUT_MS, remainingMs());
    const stdinRes = await readHookStdinWithTimeout(input, stdinBudgetMs, composed.signal);

    if (remainingMs() <= 0 || composed.signal.aborted) {
      const reason = resolvePreStartDegradedReason(composed.signal);
      const result: ExecuteHookResult = {
        wakes: [],
        output: emptyOutput,
        status: "degraded",
        heartbeatStatus: "skipped",
        ackOutcomes: [],
        degradedReason: reason,
        degradedStage: "stdin",
        timeoutMs,
        critical,
      };
      writeHookDegradedDiagnostic(stderr, {
        reason,
        stage: "stdin",
        timeoutMs,
        critical,
        heartbeatStatus: "skipped",
        ackOutcomes: [],
      });
      if (!critical) {
        output.write(`${JSON.stringify(result.output)}\n`);
      }
      return { ...result, exitCode: resolveHookExitCode(result) };
    }

    const fetchFn = buildSidecarSecretFetch(
      options.sidecarSecret,
      options.baseUrl,
      options.fetchImpl,
    );
    const leftMs = remainingMs();
    const client = createInkadeClient({
      baseUrl: options.baseUrl,
      requestTimeoutMs: leftMs,
      ...(options.token ? { token: options.token } : {}),
      ...(fetchFn ? { fetch: fetchFn } : {}),
    });

    const result = await executeHook({
      eventName: options.eventName,
      profile: options.profile,
      stdinRaw: stdinRes.text,
      client,
      explicitSessionId: options.explicitSessionId,
      explicitWorkspacePath: options.explicitWorkspacePath,
      env: options.env,
      cwd: process.cwd(),
      timeoutMs: leftMs,
      critical,
      signal: composed.signal,
    });

    const finalResult: ExecuteHookResult =
      result.status === "ok" && (stdinRes.timedOut || stdinRes.aborted)
        ? result
        : { ...result, timeoutMs };

    if (finalResult.status === "degraded") {
      writeHookDegradedDiagnostic(stderr, {
        reason: finalResult.degradedReason ?? "error",
        stage: finalResult.degradedStage ?? "poll",
        timeoutMs,
        critical,
        heartbeatStatus: finalResult.heartbeatStatus,
        ackOutcomes: finalResult.ackOutcomes,
      });
    }
    if (!critical || finalResult.status === "ok") {
      output.write(`${JSON.stringify(finalResult.output)}\n`);
    }
    return { ...finalResult, exitCode: resolveHookExitCode(finalResult) };
  } catch (err) {
    const reason = classifyHookDegradedReason(
      err,
      composed,
      Boolean(options.signal?.aborted),
      options.signal?.reason,
    );
    const degraded: ExecuteHookResult = {
      wakes: [],
      output: emptyOutput,
      status: "degraded",
      heartbeatStatus: "skipped",
      ackOutcomes: [],
      degradedReason: reason,
      degradedStage: "poll",
      timeoutMs,
      critical,
    };
    writeHookDegradedDiagnostic(stderr, {
      reason,
      stage: "poll",
      timeoutMs,
      critical,
      heartbeatStatus: "skipped",
      ackOutcomes: [],
    });
    if (!critical) {
      output.write(`${JSON.stringify(degraded.output)}\n`);
    }
    return { ...degraded, exitCode: resolveHookExitCode(degraded) };
  } finally {
    composed.cleanup();
  }
}
