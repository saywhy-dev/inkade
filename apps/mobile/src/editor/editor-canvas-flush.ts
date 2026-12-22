/** How long the host waits for the canvas `flush_ack` before treating the flush as failed. */
export const CANVAS_FLUSH_ACK_TIMEOUT_MS = 250;

/** Upper bound on concurrently pending flush requests; older ones settle instead of leaking. */
const MAX_PENDING_CANVAS_FLUSHES = 8;

export interface CanvasFlushMessage {
  readonly kind: "flush_now";
  readonly requestId: string;
}

export interface CanvasFlushTimeoutInfo {
  readonly requestId: string;
  readonly reason?: string | undefined;
}

export interface CanvasFlushLedgerOptions {
  readonly send: (message: CanvasFlushMessage) => void;
  readonly timeoutMs?: number | undefined;
  readonly maxPending?: number | undefined;
  readonly schedule?: ((callback: () => void, delayMs: number) => number) | undefined;
  readonly cancel?: ((handle: number) => void) | undefined;
  readonly onTimeout?: ((info: CanvasFlushTimeoutInfo) => void) | undefined;
}

export interface CanvasFlushMeta {
  readonly generation?: number | undefined;
  readonly documentId?: string | null | undefined;
}

export interface CanvasFlushLedger {
  /**
   * Posts `flush_now` to the canvas and resolves `true` once the matching `flush_ack` (`ok !== false`)
   * arrives within the same session generation/document, or `false` when rejected, timed out,
   * or settled by teardown.
   */
  request(reason?: string, meta?: CanvasFlushMeta): Promise<boolean>;
  /**
   * Resolves the pending request with the canvas's `flush_ack` result (`ok` defaults to `true`).
   * Mismatched generation or document acks are ignored so stale acks never clear a newer draft.
   */
  acknowledge(requestId: string, ok?: boolean, meta?: CanvasFlushMeta): void;
  /** Resolves every pending request (WebView reload / unmount) instead of dropping them. */
  settleAll(acked: boolean): void;
  pendingCount(): number;
}

interface PendingFlush {
  readonly resolve: (acked: boolean) => void;
  readonly timer: number;
  readonly generation: number | undefined;
  readonly documentId: string | null | undefined;
}

function toRequestIdSegment(reason: string | undefined): string {
  const clean = (reason ?? "").trim().replace(/[^A-Za-z0-9_-]+/g, "_");
  return clean.length > 0 ? clean : "flush";
}

/**
 * Tracks every `flush_now` the native host posts into the editor WebView so the exit path can
 * await the canvas's `flush_ack` instead of firing and forgetting the last autosave window.
 *
 * A frozen canvas JS thread can never ack, so each request also settles as unacknowledged after
 * `timeoutMs` (default 250 ms) and the ledger stays bounded: overflowing requests resolve `false`
 * rather than being silently dropped.
 */
export function createCanvasFlushLedger(options: CanvasFlushLedgerOptions): CanvasFlushLedger {
  const timeoutMs = options.timeoutMs ?? CANVAS_FLUSH_ACK_TIMEOUT_MS;
  const maxPending = Math.max(1, options.maxPending ?? MAX_PENDING_CANVAS_FLUSHES);
  const schedule =
    options.schedule ?? ((callback: () => void, delayMs: number) => Number(setTimeout(callback, delayMs)));
  const cancel = options.cancel ?? ((handle: number) => clearTimeout(handle));

  const pending = new Map<string, PendingFlush>();
  let sequence = 0;

  const settle = (requestId: string, acked: boolean): boolean => {
    const entry = pending.get(requestId);
    if (!entry) return false;
    pending.delete(requestId);
    cancel(entry.timer);
    entry.resolve(acked);
    return true;
  };

  return {
    request(reason?: string, meta?: CanvasFlushMeta): Promise<boolean> {
      sequence += 1;
      const normalizedReason = reason?.trim() || undefined;
      const genSegment =
        meta?.generation !== undefined ? `_g${meta.generation}` : "";
      const requestId = `${toRequestIdSegment(reason)}_${sequence}${genSegment}`;
      const acked = new Promise<boolean>((resolve) => {
        pending.set(requestId, {
          resolve,
          generation: meta?.generation,
          documentId: meta?.documentId,
          timer: schedule(() => {
            if (!settle(requestId, false)) return;
            options.onTimeout?.({
              requestId,
              ...(normalizedReason !== undefined ? { reason: normalizedReason } : {}),
            });
          }, timeoutMs),
        });
      });
      while (pending.size > maxPending) {
        const oldest = pending.keys().next().value;
        if (oldest === undefined) break;
        settle(oldest, false);
      }
      options.send({ kind: "flush_now", requestId });
      return acked;
    },
    acknowledge(requestId: string, ok = true, meta?: CanvasFlushMeta): void {
      const entry = pending.get(requestId);
      if (!entry) return;
      if (
        meta?.generation !== undefined &&
        entry.generation !== undefined &&
        entry.generation !== meta.generation
      ) {
        return;
      }
      if (
        meta?.documentId !== undefined &&
        entry.documentId !== undefined &&
        entry.documentId !== meta.documentId
      ) {
        return;
      }
      settle(requestId, Boolean(ok));
    },
    settleAll(acked: boolean): void {
      for (const requestId of [...pending.keys()]) settle(requestId, acked);
    },
    pendingCount(): number {
      return pending.size;
    },
  };
}
