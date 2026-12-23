export type SingleFlightSaveStatus = "idle" | "succeeded" | "failed" | "cancelled" | "superseded";

export interface SingleFlightSaveResult<TResult = void> {
  readonly ok: boolean;
  readonly status: SingleFlightSaveStatus;
  readonly value?: TResult | undefined;
  readonly error?: unknown;
}

export interface SingleFlightSaveQueueState<TKey extends string = string, TPayload = unknown> {
  readonly key: TKey | null;
  readonly inFlight: boolean;
  readonly hasPending: boolean;
  readonly pendingPayload: TPayload | null;
  readonly generation: number;
  readonly disposed: boolean;
}

export interface SingleFlightSaveQueueOptions<TPayload, TResult = void, TKey extends string = string> {
  readonly initialKey?: TKey | null | undefined;
  readonly execute: (payload: TPayload, context: { readonly key: TKey | null; readonly generation: number }) => Promise<TResult>;
  readonly mergePending?: ((existing: TPayload, incoming: TPayload) => TPayload) | undefined;
  readonly isEquivalent?: ((current: TPayload, pending: TPayload) => boolean) | undefined;
  readonly onStart?: ((payload: TPayload, key: TKey | null) => void) | undefined;
  readonly onSuccess?: ((result: TResult, payload: TPayload, key: TKey | null) => void) | undefined;
  readonly onError?: ((error: unknown, payload: TPayload, key: TKey | null) => void) | undefined;
  readonly onSettled?: ((key: TKey | null, generation: number) => void) | undefined;
}

export interface DraftSettlementInput {
  readonly succeeded: boolean;
  readonly queued?: boolean | undefined;
  readonly superseded?: boolean | undefined;
  readonly cancelled?: boolean | undefined;
  readonly hasConflict?: boolean | undefined;
  readonly sameScope?: boolean | undefined;
  readonly savedContent: string;
  readonly latestContent: string;
  readonly draftContent?: string | undefined;
}

/**
 * Allows clearing a persisted emergency draft only after an acknowledged save
 * whose content still matches the latest live draft with no conflict or scope drift.
 */
export function shouldClearDraftAfterSettlement(input: DraftSettlementInput): boolean {
  if (!input.succeeded) return false;
  if (input.queued || input.superseded || input.cancelled || input.hasConflict) return false;
  if (input.sameScope === false) return false;
  if (input.latestContent !== input.savedContent) return false;
  if (input.draftContent !== undefined && input.draftContent !== input.savedContent) return false;
  return true;
}

interface FlightAbortMarker {
  reason: "cancelled" | "superseded" | null;
}

/**
 * Lightweight, DOM-free single-flight save queue.
 * Coalesces concurrent saves into the latest pending payload, drains serially
 * after success, and preserves pending dirty payloads if an in-flight write fails.
 */
export class SingleFlightSaveQueue<TPayload, TResult = void, TKey extends string = string> {
  private readonly opts: SingleFlightSaveQueueOptions<TPayload, TResult, TKey>;
  private readonly mergePending: (existing: TPayload, incoming: TPayload) => TPayload;
  private readonly isEquivalent: (current: TPayload, pending: TPayload) => boolean;

  private key: TKey | null;
  private inFlight = false;
  private pending: TPayload | null = null;
  private activePromise: Promise<SingleFlightSaveResult<TResult>> | null = null;
  private activeAbort: FlightAbortMarker | null = null;
  private generation = 0;
  private disposed = false;

  constructor(options: SingleFlightSaveQueueOptions<TPayload, TResult, TKey>) {
    this.opts = options;
    this.mergePending = options.mergePending ?? ((_existing, incoming) => incoming);
    this.isEquivalent = options.isEquivalent ?? (() => false);
    this.key = options.initialKey ?? null;
  }

  getState(): SingleFlightSaveQueueState<TKey, TPayload> {
    return {
      key: this.key,
      inFlight: this.inFlight,
      hasPending: this.pending !== null,
      pendingPayload: this.pending,
      generation: this.generation,
      disposed: this.disposed,
    };
  }

  enqueue(payload: TPayload): Promise<SingleFlightSaveResult<TResult>> {
    if (this.disposed) return Promise.resolve({ ok: false, status: "cancelled" });
    if (this.inFlight && this.activePromise) {
      this.pending = this.pending !== null ? this.mergePending(this.pending, payload) : payload;
      return this.activePromise;
    }
    const existingPending = this.pending;
    this.pending = null;
    if (existingPending !== null) {
      return this.startFlight(this.mergePending(existingPending, payload), true);
    }
    return this.startFlight(payload, false);
  }

  flush(): Promise<SingleFlightSaveResult<TResult>> {
    if (this.disposed) return Promise.resolve({ ok: false, status: "cancelled" });
    if (this.inFlight && this.activePromise) return this.activePromise;
    if (this.pending === null) return Promise.resolve({ ok: true, status: "idle" });
    const next = this.pending;
    this.pending = null;
    return this.startFlight(next, true);
  }

  clearPending(): void {
    this.pending = null;
  }

  cancel(): void {
    this.abortActive("cancelled");
  }

  reset(nextKey: TKey | null): void {
    this.abortActive("superseded");
    this.key = nextKey;
  }

  activate(): void {
    this.disposed = false;
  }

  dispose(): void {
    this.disposed = true;
    this.abortActive("cancelled");
  }

  private abortActive(reason: "cancelled" | "superseded"): void {
    if (this.activeAbort) {
      this.activeAbort.reason = reason;
      this.activeAbort = null;
    }
    this.generation += 1;
    this.pending = null;
    this.inFlight = false;
    this.activePromise = null;
  }

  private isFlightStale(flightGen: number, abort: FlightAbortMarker): boolean {
    return this.disposed || this.generation !== flightGen || abort.reason !== null;
  }

  private startFlight(
    initialPayload: TPayload,
    restoreOnError: boolean,
  ): Promise<SingleFlightSaveResult<TResult>> {
    const flightGen = this.generation;
    const flightKey = this.key;
    const abort: FlightAbortMarker = { reason: null };
    this.inFlight = true;
    this.activeAbort = abort;
    const promise = this.drain(initialPayload, flightGen, flightKey, abort, restoreOnError);
    this.activePromise = promise;
    return promise;
  }

  private async drain(
    initialPayload: TPayload,
    flightGen: number,
    flightKey: TKey | null,
    abort: FlightAbortMarker,
    restoreOnError: boolean,
  ): Promise<SingleFlightSaveResult<TResult>> {
    let current = initialPayload;
    let restoreCurrentOnError = restoreOnError;
    try {
      while (true) {
        if (this.isFlightStale(flightGen, abort)) {
          return { ok: false, status: abort.reason ?? "cancelled" };
        }
        this.opts.onStart?.(current, flightKey);
        const value = await this.opts.execute(current, { key: flightKey, generation: flightGen });
        if (this.isFlightStale(flightGen, abort)) {
          return { ok: false, status: abort.reason ?? "cancelled" };
        }
        this.opts.onSuccess?.(value, current, flightKey);
        if (this.pending === null) return { ok: true, status: "succeeded", value };
        const next = this.pending;
        this.pending = null;
        if (this.isEquivalent(current, next)) return { ok: true, status: "succeeded", value };
        current = next;
        restoreCurrentOnError = true;
      }
    } catch (error) {
      // Keep coalesced `this.pending` intact so a transient or 4xx failure never drops a newer dirty draft.
      if (this.isFlightStale(flightGen, abort)) {
        return { ok: false, status: abort.reason ?? "cancelled" };
      }
      if (restoreCurrentOnError) {
        this.pending = this.pending !== null ? this.mergePending(current, this.pending) : current;
      }
      this.opts.onError?.(error, current, flightKey);
      return { ok: false, status: "failed", error };
    } finally {
      if (this.generation === flightGen) {
        this.inFlight = false;
        this.activePromise = null;
        this.activeAbort = null;
        if (!this.disposed) this.opts.onSettled?.(flightKey, flightGen);
      }
    }
  }
}
