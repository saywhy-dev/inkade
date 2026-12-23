import { Cron } from "croner";

import type { CalendarSubId, WorkspaceId } from "@inkade/core";

import type { ServerLogger } from "../logger.ts";

/** Default background poll cadence: every 15 minutes. */
export const DEFAULT_CALENDAR_REFRESH_INTERVAL_MS = 15 * 60 * 1000;

/** Per-subscription backoff ceiling so a permanently broken feed cannot hammer its host. */
const MAX_CALENDAR_REFRESH_BACKOFF_MS = 60 * 60 * 1000;

/** Structural subset of `CalendarSubscription` the scheduler needs. */
export interface CalendarRefreshSchedulerSubscription {
  readonly id: CalendarSubId;
  readonly name?: string | undefined;
  /** Disabled rows are skipped defensively even if a lister forgets to filter them out. */
  readonly enabled?: boolean | undefined;
}

/**
 * Structural subset of `CalendarSubscriptionRefreshResult`: `lastError` distinguishes a failed
 * attempt (the service isolates network errors instead of throwing) from a successful sync.
 */
export interface CalendarRefreshSchedulerOutcome {
  readonly subscription: { readonly lastError: string | null };
  readonly syncedCount: number;
}

export interface CalendarRefreshTickSummary {
  readonly reentrantSkipped: boolean;
  readonly workspaces: number;
  readonly attempted: number;
  readonly refreshed: number;
  readonly failed: number;
  readonly backoffSkipped: number;
  readonly disabledSkipped: number;
  readonly missing: number;
}

export type CalendarRefreshWorkspaceIdsProvider =
  | readonly WorkspaceId[]
  | (() => readonly WorkspaceId[] | Promise<readonly WorkspaceId[]>);

export interface CalendarRefreshSchedulerDeps {
  readonly workspaceIds: CalendarRefreshWorkspaceIdsProvider;
  readonly listEnabledSubscriptions: (
    workspaceId: WorkspaceId,
  ) => Promise<readonly CalendarRefreshSchedulerSubscription[]>;
  readonly refreshSubscription: (
    workspaceId: WorkspaceId,
    subscriptionId: CalendarSubId,
  ) => Promise<CalendarRefreshSchedulerOutcome | null>;
  readonly logger?: ServerLogger | undefined;
  /** Poll cadence in milliseconds (default `DEFAULT_CALENDAR_REFRESH_INTERVAL_MS`). */
  readonly intervalMs?: number | undefined;
  /** Optional cancellation signal that stops the timer and aborts active ticks between steps. */
  readonly signal?: AbortSignal | undefined;
  /** Injectable clock in epoch milliseconds, used for deterministic backoff tests. */
  readonly now?: (() => number) | undefined;
}

interface SubscriptionBackoffState {
  readonly attempts: number;
  readonly nextAttemptAt: number;
}

const EMPTY_TICK: Omit<CalendarRefreshTickSummary, "reentrantSkipped"> = Object.freeze({
  workspaces: 0,
  attempted: 0,
  refreshed: 0,
  failed: 0,
  backoffSkipped: 0,
  disabledSkipped: 0,
  missing: 0,
});

/**
 * Builds a croner-compatible expression for an interval. Minute-aligned intervals use the
 * 5-field form (so `15m` fires on the quarter hour), sub-minute intervals fall back to seconds.
 */
export function resolveCalendarRefreshCronExpression(intervalMs: number): string {
  if (!Number.isFinite(intervalMs) || intervalMs < 1_000) {
    throw new Error(`Calendar refresh interval must be at least 1000ms, received ${intervalMs}`);
  }
  if (intervalMs % 60_000 === 0 && intervalMs / 60_000 <= 59) {
    return `*/${intervalMs / 60_000} * * * *`;
  }
  if (intervalMs % 1_000 === 0 && intervalMs / 1_000 <= 59) {
    return `*/${intervalMs / 1_000} * * * * *`;
  }
  const minutes = Math.max(1, Math.min(59, Math.ceil(intervalMs / 60_000)));
  return `*/${minutes} * * * *`;
}

/**
 * Polls enabled workspace ICS subscriptions on a croner schedule.
 *
 * Guarantees:
 * - non-overlapping ticks (explicit re-entrancy lock plus croner `protect`),
 * - one failing subscription never aborts the rest of the tick,
 * - failures back off exponentially (capped) instead of retrying every tick,
 * - `stop()` disposes the timer so tests and shutdowns never leak handles.
 */
export class CalendarRefreshScheduler {
  private cron: Cron | null = null;
  private running = false;
  private activeTick: Promise<CalendarRefreshTickSummary> | null = null;
  private tickAbortController: AbortController | null = null;
  private signalCleanup: (() => void) | null = null;
  private readonly failures = new Map<string, SubscriptionBackoffState>();
  private readonly intervalMs: number;
  private readonly now: () => number;

  constructor(private readonly deps: CalendarRefreshSchedulerDeps) {
    this.intervalMs = deps.intervalMs ?? DEFAULT_CALENDAR_REFRESH_INTERVAL_MS;
    this.now = deps.now ?? (() => Date.now());
    if (!Number.isFinite(this.intervalMs) || this.intervalMs < 1_000) {
      throw new Error(
        `Calendar refresh interval must be at least 1000ms, received ${this.intervalMs}`,
      );
    }
  }

  /** Starts the background timer; a second call while running is a no-op. */
  start(): void {
    if (this.cron || this.deps.signal?.aborted) return;
    if (this.deps.signal) {
      const signal = this.deps.signal;
      const onAbort = () => {
        this.stop();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.signalCleanup = () => {
        signal.removeEventListener("abort", onAbort);
      };
    }
    const expression = resolveCalendarRefreshCronExpression(this.intervalMs);
    this.cron = new Cron(expression, { timezone: "UTC", protect: true }, () => {
      void this.runTick().catch((error: unknown) => {
        this.deps.logger?.error({ err: error }, "Calendar refresh tick failed unexpectedly");
      });
    });
  }

  /** Stops the background timer, cancels any active tick, and clears backoff state. Safe to call repeatedly. */
  stop(): void {
    if (this.cron) {
      this.cron.stop();
      this.cron = null;
    }
    if (this.signalCleanup) {
      this.signalCleanup();
      this.signalCleanup = null;
    }
    this.tickAbortController?.abort();
    this.failures.clear();
  }

  isStarted(): boolean {
    return this.cron !== null;
  }

  /** Awaits any refresh pass already in progress (bounded by the caller's shutdown window). */
  async drainActiveTick(): Promise<void> {
    const active = this.activeTick;
    if (active) {
      await Promise.allSettled([active]);
    }
  }

  /** Runs exactly one refresh pass. Exported for tests and manual admin triggers. */
  runTick(): Promise<CalendarRefreshTickSummary> {
    if (this.running) {
      return Promise.resolve({ ...EMPTY_TICK, reentrantSkipped: true });
    }
    if (this.deps.signal?.aborted) {
      return Promise.resolve({ ...EMPTY_TICK, reentrantSkipped: false });
    }
    const controller = new AbortController();
    this.tickAbortController = controller;
    const run = this.runTickInternal(controller);
    this.activeTick = run;
    void run
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        if (this.activeTick === run) this.activeTick = null;
      });
    return run;
  }

  private async resolveWorkspaceIds(): Promise<readonly WorkspaceId[]> {
    const source = this.deps.workspaceIds;
    const resolved = typeof source === "function" ? await source() : source;
    return [...new Set(resolved)];
  }

  private isTickCancelled(controller: AbortController): boolean {
    return controller.signal.aborted || this.deps.signal?.aborted === true;
  }

  private async runTickInternal(controller: AbortController): Promise<CalendarRefreshTickSummary> {
    this.running = true;
    let workspaces = 0;
    let attempted = 0;
    let refreshed = 0;
    let failed = 0;
    let backoffSkipped = 0;
    let disabledSkipped = 0;
    let missing = 0;

    try {
      let workspaceIds: readonly WorkspaceId[];
      try {
        workspaceIds = await this.resolveWorkspaceIds();
      } catch (error) {
        failed += 1;
        this.deps.logger?.warn({ err: error }, "Calendar refresh could not list workspaces");
        return {
          reentrantSkipped: false,
          workspaces: 0,
          attempted,
          refreshed,
          failed,
          backoffSkipped,
          disabledSkipped,
          missing,
        };
      }
      workspaces = workspaceIds.length;
      if (this.isTickCancelled(controller)) {
        return {
          reentrantSkipped: false,
          workspaces,
          attempted,
          refreshed,
          failed,
          backoffSkipped,
          disabledSkipped,
          missing,
        };
      }

      for (const workspaceId of workspaceIds) {
        if (this.isTickCancelled(controller)) break;
        let subscriptions: readonly CalendarRefreshSchedulerSubscription[];
        try {
          subscriptions = await this.deps.listEnabledSubscriptions(workspaceId);
        } catch (error) {
          failed += 1;
          this.deps.logger?.warn(
            { err: error, workspaceId },
            "Calendar refresh could not list subscriptions",
          );
          continue;
        }
        if (this.isTickCancelled(controller)) break;

        for (const subscription of subscriptions) {
          if (this.isTickCancelled(controller)) break;
          if (subscription.enabled === false) {
            disabledSkipped += 1;
            continue;
          }
          const backoffKey = `${workspaceId}\u0000${subscription.id}`;
          const state = this.failures.get(backoffKey);
          if (state && this.now() < state.nextAttemptAt) {
            backoffSkipped += 1;
            continue;
          }

          attempted += 1;
          try {
            const outcome = await this.deps.refreshSubscription(workspaceId, subscription.id);
            if (this.isTickCancelled(controller)) break;
            if (!outcome) {
              missing += 1;
              this.failures.delete(backoffKey);
              continue;
            }
            if (outcome.subscription.lastError !== null) {
              failed += 1;
              this.recordFailure(backoffKey, state, outcome.subscription.lastError, subscription);
              continue;
            }
            refreshed += 1;
            this.failures.delete(backoffKey);
          } catch (error) {
            if (this.isTickCancelled(controller)) break;
            failed += 1;
            const message = error instanceof Error ? error.message : String(error);
            this.recordFailure(backoffKey, state, message, subscription);
          }
        }
      }
    } finally {
      if (this.tickAbortController === controller) {
        this.tickAbortController = null;
      }
      this.running = false;
    }

    return {
      reentrantSkipped: false,
      workspaces,
      attempted,
      refreshed,
      failed,
      backoffSkipped,
      disabledSkipped,
      missing,
    };
  }

  private recordFailure(
    backoffKey: string,
    previous: SubscriptionBackoffState | undefined,
    message: string,
    subscription: CalendarRefreshSchedulerSubscription,
  ): void {
    const attempts = (previous?.attempts ?? 0) + 1;
    const exponent = Math.min(attempts - 1, 10);
    const delayMs = Math.min(this.intervalMs * 2 ** exponent, MAX_CALENDAR_REFRESH_BACKOFF_MS);
    this.failures.set(backoffKey, { attempts, nextAttemptAt: this.now() + delayMs });
    this.deps.logger?.warn(
      { subscriptionId: subscription.id, name: subscription.name, attempts, message },
      "Calendar subscription refresh failed; backing off",
    );
  }
}
