export type DraftTimerHandle = ReturnType<typeof setTimeout> | number | object;

export interface DraftClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): DraftTimerHandle;
  clearTimeout(handle: DraftTimerHandle): void;
}

export type DraftStatus = "clean" | "dirty" | "persisting" | "persisted" | "failed";

export type DraftFlushReason =
  | "debounce"
  | "manual"
  | "pagehide"
  | "visibilitychange"
  | "app_background"
  | "app_inactive"
  | "sign_out";

export type PlatformSuspendReason = Extract<
  DraftFlushReason,
  "pagehide" | "visibilitychange" | "app_background" | "app_inactive"
>;

export interface PersistedDraftRecord<T = unknown> {
  readonly key: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly ownerKey?: string | undefined;
  readonly namespace?: string | undefined;
  readonly revision: number;
  readonly payload: T;
  readonly savedAt: string;
}

export interface DraftStorageAdapter<T = unknown> {
  saveDraft(record: PersistedDraftRecord<T>): Promise<void> | void;
  loadDraft(
    entityType: string,
    entityId: string,
    ownerKey?: string,
  ): Promise<PersistedDraftRecord<T> | null> | PersistedDraftRecord<T> | null;
  deleteDraft(entityType: string, entityId: string, ownerKey?: string): Promise<void> | void;
  listDrafts(
    ownerKey?: string,
  ): Promise<readonly PersistedDraftRecord<T>[]> | readonly PersistedDraftRecord<T>[];
}

export interface MarkDraftDirtyInput<T = unknown> {
  readonly entityType: string;
  readonly entityId: string;
  readonly payload: T;
  readonly ownerKey?: string | undefined;
  readonly namespace?: string | undefined;
  readonly immediate?: boolean | undefined;
}

export interface DraftEntityState<T = unknown> {
  readonly key: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly ownerKey?: string | undefined;
  readonly namespace?: string | undefined;
  readonly status: DraftStatus;
  readonly dirtyRevision: number;
  readonly acknowledgedRevision: number;
  readonly pendingDraft: T | undefined;
  readonly lastAcknowledgedDraft: PersistedDraftRecord<T> | null;
  readonly lastError: string | null;
  readonly dirty: boolean;
}

export interface DraftFlushEntryResult {
  readonly key: string;
  readonly persisted: boolean;
  readonly revision: number;
  readonly superseded?: boolean | undefined;
  readonly error?: string | undefined;
}

export interface DraftFlushSummary {
  readonly reason: DraftFlushReason;
  readonly attempted: number;
  readonly persisted: number;
  readonly failed: number;
  readonly errors: readonly { readonly key: string; readonly error: string }[];
}

export interface DraftSafetySnapshot<T = unknown> {
  readonly entities: Readonly<Record<string, DraftEntityState<T>>>;
  readonly dirtyCount: number;
  readonly persistingCount: number;
  readonly failedCount: number;
  readonly lastFlush: DraftFlushSummary | null;
  readonly lastError: string | null;
}

export interface DraftFlushErrorEvent {
  readonly key: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly revision: number;
  readonly reason: DraftFlushReason;
  readonly error: unknown;
  readonly message: string;
}

export interface DraftSafetyControllerOptions<T = unknown> {
  readonly storage: DraftStorageAdapter<T>;
  readonly debounceMs?: number | undefined;
  readonly clock?: DraftClock | undefined;
  readonly onFlushError?: ((event: DraftFlushErrorEvent) => void) | undefined;
}

interface InternalDraftEntry<T> {
  readonly key: string;
  readonly entityType: string;
  readonly entityId: string;
  ownerKey?: string | undefined;
  namespace?: string | undefined;
  status: DraftStatus;
  dirtyRevision: number;
  acknowledgedRevision: number;
  clearedRevision: number;
  deletedPersistedRevision: number;
  pendingDraft: T | undefined;
  lastAcknowledgedDraft: PersistedDraftRecord<T> | null;
  lastError: string | null;
  timer: DraftTimerHandle | null;
  inFlightRevision: number | null;
  inFlightPromise: Promise<DraftFlushEntryResult> | null;
}

const DEFAULT_DEBOUNCE_MS = 400;

const DEFAULT_CLOCK: DraftClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export function makeDraftStorageKey(entityType: string, entityId: string, ownerKey?: string): string {
  return `${ownerKey ?? ""}::${entityType}::${entityId}`;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  );
}

function formatDraftError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toPublicEntityState<T>(entry: InternalDraftEntry<T>): DraftEntityState<T> {
  return {
    key: entry.key,
    entityType: entry.entityType,
    entityId: entry.entityId,
    ...(entry.ownerKey !== undefined ? { ownerKey: entry.ownerKey } : {}),
    ...(entry.namespace !== undefined ? { namespace: entry.namespace } : {}),
    status: entry.status,
    dirtyRevision: entry.dirtyRevision,
    acknowledgedRevision: entry.acknowledgedRevision,
    pendingDraft: entry.pendingDraft,
    lastAcknowledgedDraft: entry.lastAcknowledgedDraft,
    lastError: entry.lastError,
    dirty: entry.dirtyRevision > entry.acknowledgedRevision || entry.status === "failed",
  };
}

export class DraftSafetyController<T = unknown> {
  private readonly storage: DraftStorageAdapter<T>;
  private readonly debounceMs: number;
  private readonly clock: DraftClock;
  private readonly onFlushError: ((event: DraftFlushErrorEvent) => void) | undefined;
  private readonly entries = new Map<string, InternalDraftEntry<T>>();
  private readonly pendingDeletesByKey = new Map<string, Promise<void>>();
  private readonly listeners = new Set<(snapshot: DraftSafetySnapshot<T>) => void>();
  private lastFlush: DraftFlushSummary | null = null;
  private lastError: string | null = null;
  private disposed = false;

  constructor(options: DraftSafetyControllerOptions<T>) {
    this.storage = options.storage;
    this.debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    this.clock = options.clock ?? DEFAULT_CLOCK;
    this.onFlushError = options.onFlushError;
  }

  getSnapshot(): DraftSafetySnapshot<T> {
    const entities: Record<string, DraftEntityState<T>> = {};
    let dirtyCount = 0;
    let persistingCount = 0;
    let failedCount = 0;
    for (const [key, entry] of this.entries) {
      const pub = toPublicEntityState(entry);
      entities[key] = pub;
      if (pub.dirty) dirtyCount += 1;
      if (pub.status === "persisting") persistingCount += 1;
      if (pub.status === "failed") failedCount += 1;
    }
    return {
      entities,
      dirtyCount,
      persistingCount,
      failedCount,
      lastFlush: this.lastFlush,
      lastError: this.lastError,
    };
  }

  subscribe(listener: (snapshot: DraftSafetySnapshot<T>) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of [...this.listeners]) {
      listener(snap);
    }
  }

  getEntityState(entityType: string, entityId: string, ownerKey?: string): DraftEntityState<T> {
    const key = makeDraftStorageKey(entityType, entityId, ownerKey);
    const existing = this.entries.get(key);
    if (existing) return toPublicEntityState(existing);
    return {
      key,
      entityType,
      entityId,
      ...(ownerKey !== undefined ? { ownerKey } : {}),
      status: "clean",
      dirtyRevision: 0,
      acknowledgedRevision: 0,
      pendingDraft: undefined,
      lastAcknowledgedDraft: null,
      lastError: null,
      dirty: false,
    };
  }

  isDirty(entityType?: string, entityId?: string, ownerKey?: string): boolean {
    if (entityType !== undefined && entityId !== undefined) {
      return this.getEntityState(entityType, entityId, ownerKey).dirty;
    }
    for (const entry of this.entries.values()) {
      if (entry.dirtyRevision > entry.acknowledgedRevision || entry.status === "failed") {
        return true;
      }
    }
    return false;
  }

  markDirty(input: MarkDraftDirtyInput<T>): DraftEntityState<T> {
    if (this.disposed) {
      throw new Error("DraftSafetyController has been disposed");
    }
    const entry = this.getOrCreateEntry(input.entityType, input.entityId, input.ownerKey, input.namespace);
    if (input.namespace !== undefined) entry.namespace = input.namespace;
    this.clearEntryTimer(entry);

    entry.dirtyRevision += 1;
    entry.pendingDraft = input.payload;
    entry.status = "dirty";
    entry.lastError = null;

    if (input.immediate) {
      void this.flushEntityInternal(entry, "manual");
    } else {
      entry.timer = this.clock.setTimeout(() => {
        entry.timer = null;
        void this.flushEntityInternal(entry, "debounce");
      }, this.debounceMs);
    }

    this.emit();
    return toPublicEntityState(entry);
  }

  async markClean(
    entityType: string,
    entityId: string,
    ownerKey?: string,
    options?: {
      readonly deletePersisted?: boolean | undefined;
      readonly expectedRevision?: number | undefined;
      readonly recoveryConfirmed?: boolean | undefined;
    },
  ): Promise<void> {
    if (options?.recoveryConfirmed === false) {
      return;
    }
    const key = makeDraftStorageKey(entityType, entityId, ownerKey);
    const entry = this.entries.get(key);
    const deletePersisted = options?.deletePersisted !== false;
    if (entry) {
      if (
        options?.expectedRevision !== undefined &&
        entry.dirtyRevision > options.expectedRevision
      ) {
        return;
      }
      this.clearEntryTimer(entry);
      entry.clearedRevision = entry.dirtyRevision;
      entry.acknowledgedRevision = entry.dirtyRevision;
      entry.pendingDraft = undefined;
      entry.status = "clean";
      entry.lastError = null;
      if (deletePersisted) {
        entry.deletedPersistedRevision = entry.dirtyRevision;
        entry.lastAcknowledgedDraft = null;
      }
      this.emit();
    }
    if (deletePersisted) {
      await this.deletePersistedDraftTracked(key, entityType, entityId, ownerKey);
    }
  }

  async flushEntityNow(
    entityType: string,
    entityId: string,
    reason: DraftFlushReason = "manual",
    ownerKey?: string,
  ): Promise<DraftFlushEntryResult> {
    const key = makeDraftStorageKey(entityType, entityId, ownerKey);
    const entry = this.entries.get(key);
    if (!entry) {
      return { key, persisted: true, revision: 0 };
    }
    return this.flushEntityInternal(entry, reason);
  }

  async flushNow(reason: DraftFlushReason = "manual"): Promise<DraftFlushSummary> {
    const targets: InternalDraftEntry<T>[] = [];
    for (const entry of this.entries.values()) {
      this.clearEntryTimer(entry);
      if (entry.dirtyRevision > entry.acknowledgedRevision || entry.status === "failed") {
        targets.push(entry);
      }
    }
    if (targets.length === 0) {
      const empty: DraftFlushSummary = { reason, attempted: 0, persisted: 0, failed: 0, errors: [] };
      this.lastFlush = empty;
      this.emit();
      return empty;
    }

    // Start all storage writes before awaiting so synchronous adapters run on the caller's tick.
    const results = await Promise.all(targets.map((entry) => this.flushEntityInternal(entry, reason)));
    const errors: Array<{ readonly key: string; readonly error: string }> = [];
    let persisted = 0;
    let failed = 0;
    for (const res of results) {
      if (res.persisted) {
        persisted += 1;
      } else if (res.superseded) {
        // Superseded by markClean or dispose during save; not a persistence failure.
      } else {
        failed += 1;
        errors.push({ key: res.key, error: res.error ?? "Draft flush failed" });
      }
    }
    const summary: DraftFlushSummary = {
      reason,
      attempted: results.length,
      persisted,
      failed,
      errors,
    };
    this.lastFlush = summary;
    if (errors.length > 0) {
      this.lastError = errors.map((e) => `${e.key}: ${e.error}`).join("; ");
    } else if (persisted > 0) {
      this.lastError = null;
    }
    this.emit();
    return summary;
  }

  handlePlatformSuspend(reason: PlatformSuspendReason): Promise<DraftFlushSummary> {
    return this.flushNow(reason);
  }

  async recoverDraft(
    entityType: string,
    entityId: string,
    ownerKey?: string,
  ): Promise<PersistedDraftRecord<T> | null> {
    const record = await this.storage.loadDraft(entityType, entityId, ownerKey);
    if (!record) return null;
    if (ownerKey !== undefined && record.ownerKey !== ownerKey) return null;
    this.hydrateRecoveredRecord(record);
    this.emit();
    return record;
  }

  async recoverAllDrafts(ownerKey?: string): Promise<readonly PersistedDraftRecord<T>[]> {
    const list = await this.storage.listDrafts(ownerKey);
    const filtered = ownerKey === undefined ? [...list] : list.filter((d) => d.ownerKey === ownerKey);
    filtered.sort((a, b) => {
      const timeCmp = b.savedAt.localeCompare(a.savedAt);
      return timeCmp !== 0 ? timeCmp : b.revision - a.revision;
    });
    for (const record of filtered) {
      this.hydrateRecoveredRecord(record);
    }
    this.emit();
    return filtered;
  }

  async resolveRecoveredDraft(entityType: string, entityId: string, ownerKey?: string): Promise<void> {
    const key = makeDraftStorageKey(entityType, entityId, ownerKey);
    const entry = this.entries.get(key);
    if (entry) {
      this.clearEntryTimer(entry);
      entry.lastAcknowledgedDraft = null;
      if (entry.dirtyRevision <= entry.acknowledgedRevision) {
        entry.status = "clean";
      }
      this.emit();
    }
    await this.deletePersistedDraftTracked(key, entityType, entityId, ownerKey);
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.entries.values()) {
      this.clearEntryTimer(entry);
    }
  }

  private getOrCreateEntry(
    entityType: string,
    entityId: string,
    ownerKey?: string,
    namespace?: string,
  ): InternalDraftEntry<T> {
    const key = makeDraftStorageKey(entityType, entityId, ownerKey);
    const existing = this.entries.get(key);
    if (existing) return existing;
    const created: InternalDraftEntry<T> = {
      key,
      entityType,
      entityId,
      ...(ownerKey !== undefined ? { ownerKey } : {}),
      ...(namespace !== undefined ? { namespace } : {}),
      status: "clean",
      dirtyRevision: 0,
      acknowledgedRevision: 0,
      clearedRevision: 0,
      deletedPersistedRevision: 0,
      pendingDraft: undefined,
      lastAcknowledgedDraft: null,
      lastError: null,
      timer: null,
      inFlightRevision: null,
      inFlightPromise: null,
    };
    this.entries.set(key, created);
    return created;
  }

  private hydrateRecoveredRecord(record: PersistedDraftRecord<T>): void {
    const entry = this.getOrCreateEntry(
      record.entityType,
      record.entityId,
      record.ownerKey,
      record.namespace,
    );
    if (entry.dirtyRevision > entry.acknowledgedRevision) return;
    entry.dirtyRevision = Math.max(entry.dirtyRevision, record.revision);
    entry.acknowledgedRevision = Math.max(entry.acknowledgedRevision, record.revision);
    entry.lastAcknowledgedDraft = record;
    entry.status = "persisted";
  }

  private clearEntryTimer(entry: InternalDraftEntry<T>): void {
    if (entry.timer !== null) {
      this.clock.clearTimeout(entry.timer);
      entry.timer = null;
    }
  }

  private flushEntityInternal(
    entry: InternalDraftEntry<T>,
    reason: DraftFlushReason,
  ): Promise<DraftFlushEntryResult> {
    this.clearEntryTimer(entry);
    if (this.disposed) {
      return Promise.resolve({
        key: entry.key,
        persisted: false,
        revision: entry.dirtyRevision,
        error: "DraftSafetyController disposed before persistence",
      });
    }
    if (entry.inFlightPromise && entry.inFlightRevision === entry.dirtyRevision) {
      return entry.inFlightPromise;
    }
    if (entry.dirtyRevision <= entry.acknowledgedRevision && entry.status !== "failed") {
      return Promise.resolve({
        key: entry.key,
        persisted: true,
        revision: entry.acknowledgedRevision,
      });
    }
    if (entry.inFlightPromise) {
      return entry.inFlightPromise.then(() => this.flushEntityInternal(entry, reason));
    }
    const pendingDelete = this.pendingDeletesByKey.get(entry.key);
    if (pendingDelete) {
      return pendingDelete.then(
        () => this.flushEntityInternal(entry, reason),
        () => this.flushEntityInternal(entry, reason),
      );
    }

    const targetRevision = entry.dirtyRevision;
    const payload = entry.pendingDraft as T;
    const record: PersistedDraftRecord<T> = {
      key: entry.key,
      entityType: entry.entityType,
      entityId: entry.entityId,
      ...(entry.ownerKey !== undefined ? { ownerKey: entry.ownerKey } : {}),
      ...(entry.namespace !== undefined ? { namespace: entry.namespace } : {}),
      revision: targetRevision,
      payload,
      savedAt: new Date(this.clock.now()).toISOString(),
    };

    let settled = false;
    entry.status = "persisting";
    entry.inFlightRevision = targetRevision;
    this.emit();

    const savePromise = this.executeSingleSave(entry, record, reason, () => {
      settled = true;
    });
    if (!settled) {
      entry.inFlightPromise = savePromise;
    }
    return savePromise;
  }

  private async executeSingleSave(
    entry: InternalDraftEntry<T>,
    record: PersistedDraftRecord<T>,
    reason: DraftFlushReason,
    onSettled: () => void,
  ): Promise<DraftFlushEntryResult> {
    try {
      await this.storage.saveDraft(record);
      if (this.disposed || entry.clearedRevision >= record.revision) {
        if (!this.disposed && entry.deletedPersistedRevision >= record.revision) {
          await this.deletePersistedDraftTracked(
            entry.key,
            entry.entityType,
            entry.entityId,
            entry.ownerKey,
          );
        }
        return { key: entry.key, persisted: false, revision: record.revision, superseded: true };
      }
      if (record.revision > entry.acknowledgedRevision) {
        entry.acknowledgedRevision = record.revision;
        entry.lastAcknowledgedDraft = record;
      }
      if (entry.dirtyRevision === record.revision) {
        entry.status = "persisted";
        entry.pendingDraft = undefined;
        entry.lastError = null;
      } else {
        entry.status = "dirty";
      }
      this.emit();
      return { key: entry.key, persisted: true, revision: record.revision };
    } catch (error) {
      const message = formatDraftError(error);
      if (entry.clearedRevision < record.revision) {
        entry.status = "failed";
        entry.lastError = message;
        this.lastError = message;
      }
      this.onFlushError?.({
        key: entry.key,
        entityType: entry.entityType,
        entityId: entry.entityId,
        revision: record.revision,
        reason,
        error,
        message,
      });
      this.emit();
      return { key: entry.key, persisted: false, revision: record.revision, error: message };
    } finally {
      onSettled();
      if (entry.inFlightRevision === record.revision) {
        entry.inFlightRevision = null;
        entry.inFlightPromise = null;
      }
    }
  }

  private deletePersistedDraftTracked(
    key: string,
    entityType: string,
    entityId: string,
    ownerKey?: string,
  ): Promise<void> {
    const prev = this.pendingDeletesByKey.get(key);
    const run = (): Promise<void> | void => this.storage.deleteDraft(entityType, entityId, ownerKey);
    const rawPromise = prev ? prev.then(run, run) : run();
    if (!isPromiseLike(rawPromise)) {
      return Promise.resolve();
    }
    let settled = false;
    const tracked = Promise.resolve(rawPromise).finally(() => {
      settled = true;
      if (this.pendingDeletesByKey.get(key) === tracked) {
        this.pendingDeletesByKey.delete(key);
      }
    });
    if (!settled) {
      this.pendingDeletesByKey.set(key, tracked);
    }
    return tracked;
  }
}
