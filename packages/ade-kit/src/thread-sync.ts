import type {
  AdeThreadBinding,
  ThreadBindingId,
  UpdateThreadBindingInput,
} from "@inkade/core";
import {
  computeThreadSyncPatch,
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_MAX_SUMMARY_LENGTH,
  snapshotFromBinding,
  type HostThreadSnapshot,
  type HostThreadTransition,
  type SyncedSnapshot,
} from "./thread-sync-patch.ts";

export interface ThreadBindingStore {
  updateThreadBinding(
    bindingId: ThreadBindingId,
    input: UpdateThreadBindingInput,
  ): Promise<AdeThreadBinding>;
}

export interface ThreadSyncCoordinatorOptions {
  readonly debounceMs?: number | undefined;
  readonly maxSummaryLength?: number | undefined;
  readonly now?: (() => string) | undefined;
  readonly onSynced?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onError?: ((error: unknown, bindingId: ThreadBindingId) => void) | undefined;
}

export interface ReconcileResult {
  readonly updated: readonly AdeThreadBinding[];
  readonly skipped: number;
  readonly missing: readonly ThreadBindingId[];
}

interface PendingEntry {
  desired: SyncedSnapshot;
  patch: UpdateThreadBindingInput;
  timer: ReturnType<typeof setTimeout> | null;
  resolvers: Array<(binding: AdeThreadBinding | null) => void>;
  rejecters: Array<(error: unknown) => void>;
}

/**
 * Coordinates debounced, idempotent synchronization of ADE thread lifecycle transitions
 * into Inkade `AdeThreadBinding` records, plus startup reconciliation.
 */
export class ThreadSyncCoordinator {
  private readonly store: ThreadBindingStore;
  private readonly debounceMs: number;
  private readonly maxSummaryLength: number;
  private readonly now: () => string;
  private readonly onSynced: ((binding: AdeThreadBinding) => void) | undefined;
  private readonly onError: ((error: unknown, bindingId: ThreadBindingId) => void) | undefined;

  private readonly lastSyncedByBinding = new Map<ThreadBindingId, SyncedSnapshot>();
  private readonly pendingByBinding = new Map<ThreadBindingId, PendingEntry>();
  private disposed = false;

  constructor(store: ThreadBindingStore, options: ThreadSyncCoordinatorOptions = {}) {
    this.store = store;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.maxSummaryLength = options.maxSummaryLength ?? DEFAULT_MAX_SUMMARY_LENGTH;
    this.now = options.now ?? (() => new Date().toISOString());
    this.onSynced = options.onSynced;
    this.onError = options.onError;
  }

  private getBaseline(binding: AdeThreadBinding): SyncedSnapshot {
    const pending = this.pendingByBinding.get(binding.id);
    if (pending) return pending.desired;
    return this.lastSyncedByBinding.get(binding.id) ?? snapshotFromBinding(binding);
  }

  /**
   * Queues (or immediately dispatches when `debounceMs <= 0`) an idempotent update
   * for a single `AdeThreadBinding` based on a host thread transition.
   */
  recordTransition(
    binding: AdeThreadBinding,
    transition: HostThreadTransition,
  ): Promise<AdeThreadBinding | null> {
    if (this.disposed) {
      return Promise.resolve(null);
    }

    const baseline = this.getBaseline(binding);
    const computed = computeThreadSyncPatch(baseline, transition, this.maxSummaryLength, this.now);
    if (!computed) {
      this.lastSyncedByBinding.set(binding.id, baseline);
      return Promise.resolve(null);
    }

    if (this.debounceMs <= 0) {
      this.clearPendingTimer(binding.id);
      return this.dispatchPatch(binding.id, computed.patch);
    }

    return new Promise<AdeThreadBinding | null>((resolve, reject) => {
      const existing = this.pendingByBinding.get(binding.id);
      if (existing) {
        if (existing.timer !== null) {
          clearTimeout(existing.timer);
        }
        existing.desired = computed.next;
        existing.patch = { ...existing.patch, ...computed.patch };
        existing.resolvers.push(resolve);
        existing.rejecters.push(reject);
        existing.timer = setTimeout(() => {
          void this.flushBinding(binding.id);
        }, this.debounceMs);
        return;
      }

      this.pendingByBinding.set(binding.id, {
        desired: computed.next,
        patch: computed.patch,
        timer: setTimeout(() => {
          void this.flushBinding(binding.id);
        }, this.debounceMs),
        resolvers: [resolve],
        rejecters: [reject],
      });
    });
  }

  private clearPendingTimer(bindingId: ThreadBindingId): void {
    const existing = this.pendingByBinding.get(bindingId);
    if (!existing) return;
    if (existing.timer !== null) {
      clearTimeout(existing.timer);
      existing.timer = null;
    }
    this.pendingByBinding.delete(bindingId);
    for (const resolve of existing.resolvers) {
      resolve(null);
    }
  }

  private async dispatchPatch(
    bindingId: ThreadBindingId,
    patch: UpdateThreadBindingInput,
  ): Promise<AdeThreadBinding> {
    const updated = await this.store.updateThreadBinding(bindingId, patch);
    this.lastSyncedByBinding.set(bindingId, snapshotFromBinding(updated));
    this.onSynced?.(updated);
    return updated;
  }

  private async flushBinding(bindingId: ThreadBindingId): Promise<AdeThreadBinding | null> {
    const entry = this.pendingByBinding.get(bindingId);
    if (!entry) return null;

    if (entry.timer !== null) {
      clearTimeout(entry.timer);
    }
    this.pendingByBinding.delete(bindingId);

    try {
      const updated = await this.dispatchPatch(bindingId, entry.patch);
      for (const resolve of entry.resolvers) {
        resolve(updated);
      }
      return updated;
    } catch (error) {
      this.onError?.(error, bindingId);
      for (const reject of entry.rejecters) {
        reject(error);
      }
      return null;
    }
  }

  /**
   * Flushes all (or a specific) pending debounced transitions immediately.
   */
  async flush(bindingId?: ThreadBindingId): Promise<void> {
    if (bindingId !== undefined) {
      await this.flushBinding(bindingId);
      return;
    }
    const ids = [...this.pendingByBinding.keys()];
    await Promise.all(ids.map((id) => this.flushBinding(id)));
  }

  /**
   * Reconciles existing Inkade thread bindings against live host ADE thread snapshots,
   * catching lifecycle changes missed while the adapter was offline or restarted.
   */
  async reconcile(
    bindings: readonly AdeThreadBinding[],
    hostThreadSnapshots:
      | readonly HostThreadSnapshot[]
      | ReadonlyMap<string, HostThreadSnapshot>,
  ): Promise<ReconcileResult> {
    const snapshotMap: ReadonlyMap<string, HostThreadSnapshot> = Array.isArray(hostThreadSnapshots)
      ? new Map(
          (hostThreadSnapshots as readonly HostThreadSnapshot[]).map((s) => [
            s.externalThreadId,
            s,
          ] as const),
        )
      : (hostThreadSnapshots as ReadonlyMap<string, HostThreadSnapshot>);

    const updated: AdeThreadBinding[] = [];
    const missing: ThreadBindingId[] = [];
    let skipped = 0;

    for (const binding of bindings) {
      const snapshot = snapshotMap.get(binding.externalThreadId);
      if (!snapshot) {
        missing.push(binding.id);
        continue;
      }

      this.clearPendingTimer(binding.id);
      const baseline = snapshotFromBinding(binding);
      const transition: HostThreadTransition = {
        status: snapshot.status,
        ...(snapshot.title !== undefined ? { title: snapshot.title } : {}),
        ...(snapshot.summary !== undefined ? { summary: snapshot.summary } : {}),
        ...(snapshot.deepLink !== undefined ? { deepLink: snapshot.deepLink } : {}),
        ...(snapshot.progressSteps !== undefined
          ? { progressSteps: snapshot.progressSteps }
          : {}),
        ...(snapshot.pendingApproval !== undefined
          ? { pendingApproval: snapshot.pendingApproval }
          : {}),
      };
      const computed = computeThreadSyncPatch(baseline, transition, this.maxSummaryLength, this.now);
      if (!computed) {
        this.lastSyncedByBinding.set(binding.id, baseline);
        skipped++;
        continue;
      }

      const result = await this.dispatchPatch(binding.id, computed.patch);
      updated.push(result);
    }

    return { updated, skipped, missing };
  }

  /**
   * Cancels pending debounce timers and releases coordinator state.
   */
  dispose(): void {
    this.disposed = true;
    for (const [bindingId] of this.pendingByBinding) {
      this.clearPendingTimer(bindingId);
    }
    this.lastSyncedByBinding.clear();
  }
}
