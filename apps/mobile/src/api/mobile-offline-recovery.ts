import type { SessionBootResponse, WhoAmIScopeResponse } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import {
  normalizeMobileSessionBootWhoami,
  resolveMobileBootstrapHttpAuthError,
  seedMobileSessionBootCaches,
  sessionBootStatusToMobileAuthDetails,
  type MobileBootstrapAuthDetails,
} from "../shell/bootstrap-logic.ts";
import type { StoredConnectionCredentials } from "../storage/credentials.ts";

export const MOBILE_OFFLINE_RECOVERY_BACKOFF_MS = [2_000, 4_000, 8_000, 15_000, 30_000] as const;

export type MobileOfflineRecoveryOutcome = "recovered" | "retry" | "auth_error" | "cancelled";

export interface ProbeMobileOfflineRecoveryDeps {
  readonly creds: StoredConnectionCredentials;
  readonly queryClient?: QueryClient | undefined;
  readonly getLifecycleGeneration: () => number;
  readonly fetchSessionBoot: (creds: StoredConnectionCredentials) => Promise<SessionBootResponse>;
  readonly onRecovered: (whoami: WhoAmIScopeResponse) => void;
  readonly onAuthError: (
    message: string,
    details: MobileBootstrapAuthDetails,
  ) => void | Promise<void>;
  readonly fallbackErrorMessage: string;
  readonly isActive?: (() => boolean) | undefined;
}

/**
 * Probes server reachability once after cold-start `offline_fallback` left `isOnline === false`
 * while OS connectivity is up. Fails closed on 401/403 or unauthenticated `sessionBoot` responses
 * and discards stale results if the lifecycle generation changes mid-flight.
 */
export async function probeMobileOfflineRecoveryOnce(
  deps: ProbeMobileOfflineRecoveryDeps,
): Promise<MobileOfflineRecoveryOutcome> {
  const startGeneration = deps.getLifecycleGeneration();
  const isStale = (): boolean =>
    (deps.isActive ? !deps.isActive() : false) ||
    deps.getLifecycleGeneration() !== startGeneration;

  let boot: SessionBootResponse;
  try {
    boot = await deps.fetchSessionBoot(deps.creds);
  } catch (error) {
    if (isStale()) return "cancelled";
    const authFailure = resolveMobileBootstrapHttpAuthError(
      error,
      deps.creds,
      deps.fallbackErrorMessage,
      startGeneration,
    );
    if (authFailure) {
      await deps.onAuthError(authFailure.message, authFailure.details);
      return "auth_error";
    }
    return "retry";
  }

  if (isStale()) return "cancelled";
  if (boot.authenticated && boot.authStatus === "authenticated") {
    const whoami = deps.queryClient
      ? (seedMobileSessionBootCaches(deps.queryClient, boot) ??
        normalizeMobileSessionBootWhoami(boot))
      : normalizeMobileSessionBootWhoami(boot);
    deps.onRecovered(whoami);
    return "recovered";
  }

  if (deps.queryClient) {
    seedMobileSessionBootCaches(deps.queryClient, boot);
  }
  const authErr = sessionBootStatusToMobileAuthDetails(boot.authStatus);
  await deps.onAuthError(authErr.message, {
    status: authErr.status,
    code: authErr.code,
    kind: authErr.kind,
    creds: deps.creds,
    generation: startGeneration,
  });
  return "auth_error";
}

export interface OsConnectivityTransitionDeps {
  readonly networkOnline: boolean;
  readonly needsBootstrapRecovery: boolean;
  readonly sessionExpired?: boolean | undefined;
  readonly connectionStatus?: "booting" | "unconfigured" | "connecting" | "connected" | "error" | undefined;
  readonly setStoreOnline: (online: boolean) => void;
  readonly setSyncOnline: (online: boolean) => void;
  readonly triggerRecoveryProbe?: (() => void) | undefined;
}

/**
 * Reconciles OS connectivity transitions against cold-start `offline_fallback` state.
 * Only holds `isOnline=false` while an active connected offline-fallback session is awaiting
 * `sessionBoot` recovery; once recovery finishes, expires, errors, or signs out, OS connectivity
 * immediately restores `isOnline=true` so `/connect` and re-auth are never deadlocked offline.
 */
export function applyMobileOsConnectivityTransition(deps: OsConnectivityTransitionDeps): void {
  const holdForPendingBootstrap =
    deps.needsBootstrapRecovery &&
    !deps.sessionExpired &&
    (deps.connectionStatus === undefined || deps.connectionStatus === "connected");
  if (deps.networkOnline && holdForPendingBootstrap) {
    deps.setStoreOnline(false);
    deps.setSyncOnline(false);
    deps.triggerRecoveryProbe?.();
    return;
  }
  deps.setStoreOnline(deps.networkOnline);
  deps.setSyncOnline(deps.networkOnline);
}

export interface MobileOfflineRecoveryLoopOptions<TTimer = ReturnType<typeof setTimeout>> {
  readonly runProbe: () => Promise<MobileOfflineRecoveryOutcome>;
  readonly backoffScheduleMs?: readonly number[] | undefined;
  readonly setTimeoutFn?: ((cb: () => void, ms: number) => TTimer) | undefined;
  readonly clearTimeoutFn?: ((timer: TTimer) => void) | undefined;
}

export interface MobileOfflineRecoveryLoop {
  start(): void;
  triggerNow(): void;
  stop(): void;
}

function defaultSetTimeout(cb: () => void, ms: number): ReturnType<typeof setTimeout> {
  return setTimeout(cb, ms);
}

function defaultClearTimeout(timer: ReturnType<typeof setTimeout>): void {
  clearTimeout(timer);
}

/**
 * Bounded exponential-backoff controller for background offline-fallback reachability probes.
 * Guarantees single-flight execution, immediate foreground re-probes via `triggerNow()`, and
 * deterministic cleanup on stop/unmount.
 */
export function createMobileOfflineRecoveryLoop<TTimer = ReturnType<typeof setTimeout>>(
  options: MobileOfflineRecoveryLoopOptions<TTimer>,
): MobileOfflineRecoveryLoop {
  const schedule = options.backoffScheduleMs ?? MOBILE_OFFLINE_RECOVERY_BACKOFF_MS;
  const customSet = options.setTimeoutFn;
  const customClear = options.clearTimeoutFn;

  let stopped = false;
  let inFlight = false;
  let pendingImmediate = false;
  let attemptIndex = 0;
  let customTimer: TTimer | null = null;
  let nativeTimer: ReturnType<typeof setTimeout> | null = null;

  const clearScheduledTimer = (): void => {
    if (customTimer !== null && customClear) {
      customClear(customTimer);
      customTimer = null;
    }
    if (nativeTimer !== null) {
      defaultClearTimeout(nativeTimer);
      nativeTimer = null;
    }
  };

  const scheduleNext = (delayIndex: number): void => {
    if (stopped) return;
    clearScheduledTimer();
    const clampedIndex = Math.min(delayIndex, Math.max(0, schedule.length - 1));
    const delayMs = schedule[clampedIndex] ?? 30_000;
    const onTick = (): void => {
      customTimer = null;
      nativeTimer = null;
      void executeProbe(false);
    };
    if (customSet) {
      customTimer = customSet(onTick, delayMs);
    } else {
      nativeTimer = defaultSetTimeout(onTick, delayMs);
    }
  };

  const executeProbe = async (resetBackoffOnRetry: boolean): Promise<void> => {
    if (stopped) return;
    if (inFlight) {
      if (resetBackoffOnRetry) pendingImmediate = true;
      return;
    }
    inFlight = true;
    clearScheduledTimer();
    let outcome: MobileOfflineRecoveryOutcome = "retry";
    try {
      outcome = await options.runProbe();
    } catch (error) {
      console.warn("[mobile-offline-recovery] unexpected probe failure", error);
      outcome = "retry";
    } finally {
      inFlight = false;
    }
    if (stopped || outcome !== "retry") return;
    if (pendingImmediate) {
      pendingImmediate = false;
      attemptIndex = 0;
      void executeProbe(true);
      return;
    }
    if (resetBackoffOnRetry) {
      attemptIndex = 0;
      scheduleNext(0);
      return;
    }
    attemptIndex += 1;
    scheduleNext(attemptIndex);
  };

  return {
    start() {
      if (stopped) return;
      attemptIndex = 0;
      scheduleNext(0);
    },
    triggerNow() {
      if (stopped) return;
      clearScheduledTimer();
      void executeProbe(true);
    },
    stop() {
      stopped = true;
      pendingImmediate = false;
      clearScheduledTimer();
    },
  };
}
