import type { EntityRef, ObjectQueryAST, ObjectQueryScopeFilter } from "@inkade/core";
import { ignoreExpectedError } from "@inkade/core/worker-safe";
import {
  isValidTabRpcResponseOrSignal,
  parseTabRpcRequest,
} from "../core/local-codecs.ts";
import {
  DEFAULT_RPC_DEDUP_RETENTION_MS,
  pruneRpcDedupSql,
  runWithRpcDedup,
  SqliteRpcError,
  type RpcDedupErrorCode,
} from "../sqlite/outbox-dedup.ts";
import { createSqliteAbortError } from "../sqlite/tx.ts";
import type { SqliteReplicaStore } from "../sqlite/replica-store.ts";
import { SyncEngineOperationError } from "../errors.ts";
import type { SyncReplicaDeltaEvent } from "../core/engine-types.ts";
import type { ObjectQueryIdPage, SqliteExecutor, StoredSyncEntity } from "../types/index.ts";
import type {
  BroadcastChannelLike,
  LifecycleTargetLike,
  PageLifecycleEventLike,
} from "./leader-elector.ts";

export const TAB_RPC_CHANNEL_PREFIX = "inkade_tab_rpc_" as const;
export const DEFAULT_TAB_RPC_TIMEOUT_MS = 2_500;
export const DEFAULT_TAB_RPC_MAX_RETRIES = 2;
const DEFAULT_TAB_RPC_DEDUP_PRUNE_INTERVAL_MS = 60_000;

export interface TabMutationRpcRequest<TPayload = unknown> {
  readonly kind: "rpc_mutation_request";
  readonly requestId: string;
  readonly sessionGeneration: number;
  readonly op: string;
  readonly sentAtMs: number;
  readonly payload: TPayload;
  readonly senderTabId: string;
}

export interface TabQueryIdsRpcRequest {
  readonly kind: "rpc_query_ids_request";
  readonly requestId: string;
  readonly sessionGeneration: number;
  readonly ast: ObjectQueryAST;
  readonly scopeFilter: ObjectQueryScopeFilter;
  readonly senderTabId: string;
}

export interface TabHydrateEntitiesRpcRequest {
  readonly kind: "rpc_hydrate_entities_request";
  readonly requestId: string;
  readonly sessionGeneration: number;
  readonly entityKeys: readonly string[];
  readonly senderTabId: string;
}

export type TabRpcResponseMessage =
  | {
      readonly kind: "rpc_mutation_response";
      readonly requestId: string;
      readonly ok: true;
      readonly replayed: boolean;
      readonly result: unknown;
    }
  | {
      readonly kind: "rpc_query_ids_response";
      readonly requestId: string;
      readonly ok: true;
      readonly page: ObjectQueryIdPage;
    }
  | {
      readonly kind: "rpc_hydrate_entities_response";
      readonly requestId: string;
      readonly ok: true;
      readonly entities: readonly StoredSyncEntity[];
    }
  | {
      readonly kind: "rpc_error_response";
      readonly requestId: string;
      readonly ok: false;
      readonly errorCode: RpcDedupErrorCode | "RPC_HOST_UNAVAILABLE" | "RPC_INTERNAL_ERROR" | "PAYLOAD_TOO_LARGE";
      readonly errorMessage: string;
    };

export type TabRpcLifecycleBroadcast =
  | { readonly kind: "rpc_host_suspended"; readonly sessionGeneration: number }
  | { readonly kind: "rpc_host_resumed"; readonly sessionGeneration: number };

export interface BrowserTabRpcHostOptions {
  readonly namespace: string;
  readonly executor: SqliteExecutor;
  readonly replicaStore: Pick<SqliteReplicaStore, "queryEntityIdsByAst" | "getEntitiesByKeys">;
  readonly sessionGeneration: number;
  readonly isLeader?: (() => boolean) | undefined;
  readonly dedupRetentionMs?: number | undefined;
  readonly dedupPruneIntervalMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly broadcastChannelFactory?: ((name: string) => BroadcastChannelLike) | undefined;
  readonly lifecycleTarget?: LifecycleTargetLike | null | undefined;
  readonly handleMutation: (
    tx: SqliteExecutor,
    request: TabMutationRpcRequest,
  ) => unknown;
  readonly onMutationCommitted?: ((info: {
    readonly request: TabMutationRpcRequest;
    readonly result: unknown;
    readonly replayed: boolean;
  }) => void) | undefined;
  readonly onSuspendHandles?: (() => Promise<void> | void) | undefined;
  readonly onResumeHandles?: (() => Promise<void> | void) | undefined;
  readonly onError?: ((err: unknown) => void) | undefined;
}

export interface BrowserTabRpcClientOptions {
  readonly namespace: string;
  readonly tabId?: string | undefined;
  readonly sessionGeneration: number;
  readonly requestTimeoutMs?: number | undefined;
  readonly maxRetries?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly broadcastChannelFactory?: ((name: string) => BroadcastChannelLike) | undefined;
  readonly lifecycleTarget?: LifecycleTargetLike | null | undefined;
  readonly onSuspend?: (() => Promise<void> | void) | undefined;
  readonly onResume?: (() => Promise<void> | void) | undefined;
  readonly onError?: ((err: unknown) => void) | undefined;
}

function resolveDefaultTabChannelFactory(): (name: string) => BroadcastChannelLike {
  if (typeof globalThis !== "undefined" && typeof globalThis.BroadcastChannel === "function") {
    return (name) => {
      const nativeChannel = new globalThis.BroadcastChannel(name);
      const adapter: BroadcastChannelLike = {
        onmessage: null,
        postMessage: (message) => {
          nativeChannel.postMessage(message);
        },
        close: () => {
          nativeChannel.onmessage = null;
          nativeChannel.close();
        },
      };
      nativeChannel.onmessage = (event) => {
        adapter.onmessage?.({ data: event.data });
      };
      return adapter;
    };
  }
  throw new Error("BroadcastChannel is unavailable; pass explicit broadcastChannelFactory");
}

function resolveDefaultTabLifecycleTarget(): LifecycleTargetLike | null {
  if (
    typeof globalThis !== "undefined" &&
    "window" in globalThis &&
    globalThis.window !== undefined
  ) {
    return globalThis.window;
  }
  return null;
}

let rpcFallbackSequence = 0;

function createRandomToken(): string {
  const cryptoObj = globalThis.crypto;
  if (typeof cryptoObj?.getRandomValues === "function") {
    const bytes = new Uint8Array(8);
    cryptoObj.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  rpcFallbackSequence += 1;
  return `${Date.now().toString(36)}_${rpcFallbackSequence.toString(36)}`;
}

function createRpcRequestId(prefix: string): string {
  const cryptoObj = globalThis.crypto;
  if (typeof cryptoObj?.randomUUID === "function") {
    return `${prefix}_${cryptoObj.randomUUID()}`;
  }
  return `${prefix}_${createRandomToken()}`;
}

function toSqliteRpcError(errorCode: string, errorMessage: string): SqliteRpcError | null {
  if (
    errorCode === "RPC_REQUEST_EXPIRED" ||
    errorCode === "RPC_STALE_GENERATION" ||
    errorCode === "RPC_DEDUP_CACHE_CORRUPT"
  ) {
    return new SqliteRpcError(errorCode, errorMessage);
  }
  return null;
}

class TabRpcSelfPromotedError extends Error {
  constructor() {
    super("Tab promoted to sync leader while awaiting RPC");
    this.name = "TabRpcSelfPromotedError";
  }
}

function isTabRpcRequest(
  value: unknown,
): value is TabMutationRpcRequest | TabQueryIdsRpcRequest | TabHydrateEntitiesRpcRequest {
  return parseTabRpcRequest(value) !== null;
}

function isDedupCacheCorruptErrorReply(value: unknown): value is TabRpcResponseMessage {
  if (typeof value !== "object" || value === null) return false;
  if (!("kind" in value) || value.kind !== "rpc_error_response") return false;
  if (!("requestId" in value) || typeof value.requestId !== "string" || value.requestId.length === 0) {
    return false;
  }
  if (!("ok" in value) || value.ok !== false) return false;
  if (!("errorCode" in value) || value.errorCode !== "RPC_DEDUP_CACHE_CORRUPT") return false;
  return "errorMessage" in value && typeof value.errorMessage === "string";
}

function isTabRpcResponseOrSignal(
  value: unknown,
): value is TabRpcResponseMessage | TabRpcLifecycleBroadcast {
  return isValidTabRpcResponseOrSignal(value) || isDedupCacheCorruptErrorReply(value);
}

function isEntityRefArray(value: unknown): value is readonly EntityRef[] {
  if (!Array.isArray(value)) return false;
  return value.every(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as { readonly entityType?: unknown }).entityType === "string" &&
      typeof (item as { readonly entityId?: unknown }).entityId === "string",
  );
}

/**
 * Extracts a post-commit `SyncReplicaDeltaEvent` from a Leader-executed projection RPC result so
 * Leader subscribers stay in sync with Follower-initiated atomic writes.
 */
export function extractTabRpcReplicaDelta(
  op: string,
  result: unknown,
): SyncReplicaDeltaEvent | null {
  if (op !== "sync.enqueue_with_projection" && op !== "sync.enqueue_group_with_projection") {
    return null;
  }
  if (typeof result !== "object" || result === null) {
    return null;
  }
  const rec = result as {
    readonly appliedEntities?: unknown;
    readonly deletedEntities?: unknown;
  };
  const upserts = isEntityRefArray(rec.appliedEntities) ? rec.appliedEntities : [];
  const deletes = isEntityRefArray(rec.deletedEntities) ? rec.deletedEntities : [];
  if (upserts.length === 0 && deletes.length === 0) {
    return null;
  }
  return {
    upserts,
    deletes,
    reset: false,
    source: "apply",
  };
}

/**
 * Single-leader multi-tab RPC host coordinating atomic `local_rpc_dedup` mutation execution,
 * `sessionGeneration` fencing, ID-only paginated AST queries, and `pagehide`/`pageshow` handle
 * release & recovery.
 */
export class BrowserTabRpcHost {
  readonly namespace: string;
  readonly channelName: string;

  private executor: SqliteExecutor;
  private replicaStore: Pick<SqliteReplicaStore, "queryEntityIdsByAst" | "getEntitiesByKeys">;
  private activeGeneration: number;
  private readonly isLeaderFn: () => boolean;
  private readonly dedupRetentionMs: number | undefined;
  private readonly dedupPruneIntervalMs: number;
  private readonly now: () => number;
  private readonly channelFactory: (name: string) => BroadcastChannelLike;
  private readonly lifecycleTarget: LifecycleTargetLike | null;
  private readonly handleMutation: BrowserTabRpcHostOptions["handleMutation"];
  private readonly onMutationCommitted: BrowserTabRpcHostOptions["onMutationCommitted"];
  private readonly onSuspendHandles: (() => Promise<void> | void) | undefined;
  private readonly onResumeHandles: (() => Promise<void> | void) | undefined;
  private readonly onError: ((err: unknown) => void) | undefined;

  private channel: BroadcastChannelLike | null = null;
  private started = false;
  private suspended = false;
  private listenersAttached = false;
  private lifecycleTail: Promise<void> = Promise.resolve();
  private lastDedupPruneAtMs = Number.NEGATIVE_INFINITY;
  private pruneInFlight = false;
  private activePrunePromise: Promise<void> | null = null;
  private readonly activeMutationPromises = new Set<Promise<void>>();

  constructor(options: BrowserTabRpcHostOptions) {
    this.namespace = options.namespace;
    this.channelName = `${TAB_RPC_CHANNEL_PREFIX}${options.namespace}`;
    this.executor = options.executor;
    this.replicaStore = options.replicaStore;
    this.activeGeneration = options.sessionGeneration;
    this.isLeaderFn = options.isLeader ?? (() => true);
    this.dedupRetentionMs = options.dedupRetentionMs;
    this.dedupPruneIntervalMs =
      options.dedupPruneIntervalMs ?? DEFAULT_TAB_RPC_DEDUP_PRUNE_INTERVAL_MS;
    this.now = options.now ?? (() => Date.now());
    this.channelFactory = options.broadcastChannelFactory ?? resolveDefaultTabChannelFactory();
    this.lifecycleTarget =
      options.lifecycleTarget === undefined
        ? resolveDefaultTabLifecycleTarget()
        : options.lifecycleTarget;
    this.handleMutation = options.handleMutation;
    this.onMutationCommitted = options.onMutationCommitted;
    this.onSuspendHandles = options.onSuspendHandles;
    this.onResumeHandles = options.onResumeHandles;
    this.onError = options.onError;
  }

  get isSuspended(): boolean {
    return this.suspended;
  }

  getSessionGeneration(): number {
    return this.activeGeneration;
  }

  setSessionGeneration(nextGeneration: number): void {
    this.activeGeneration = nextGeneration;
  }

  replaceBackend(
    executor: SqliteExecutor,
    replicaStore: Pick<SqliteReplicaStore, "queryEntityIdsByAst" | "getEntitiesByKeys">,
  ): void {
    this.executor = executor;
    this.replicaStore = replicaStore;
  }

  async pruneExpiredDedup(cutoffMs: number): Promise<number> {
    return pruneRpcDedupSql(this.executor, cutoffMs);
  }

  /**
   * Notifies the host that this tab has acquired leadership (e.g. after `tabRpcHost.start()` ran
   * before `WebLocksLeaderElector` resolved) so expired `local_rpc_dedup` rows are pruned promptly.
   */
  notifyLeaderPromoted(): void {
    this.scheduleExpiredDedupPrune(true);
  }

  private scheduleExpiredDedupPrune(force: boolean): void {
    if (!this.started || this.suspended || !this.isLeaderFn() || this.pruneInFlight) {
      return;
    }
    const nowMs = this.now();
    if (!force && nowMs - this.lastDedupPruneAtMs < this.dedupPruneIntervalMs) {
      return;
    }
    const retentionMs = this.dedupRetentionMs ?? DEFAULT_RPC_DEDUP_RETENTION_MS;
    const cutoffMs = nowMs - retentionMs;
    if (!Number.isFinite(cutoffMs)) {
      return;
    }
    this.pruneInFlight = true;
    this.lastDedupPruneAtMs = nowMs;
    const prunePromise = this.pruneExpiredDedup(cutoffMs)
      .then(() => undefined)
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (!this.started || this.suspended || /closed|aborted/i.test(msg)) {
          ignoreExpectedError(err, "cleanup_best_effort");
          return;
        }
        this.onError?.(err);
      })
      .finally(() => {
        this.pruneInFlight = false;
        if (this.activePrunePromise === prunePromise) {
          this.activePrunePromise = null;
        }
      });
    this.activePrunePromise = prunePromise;
  }

  private readonly handlePageHide = (): void => {
    const task = this.lifecycleTail
      .then(() => this.suspendForBfcache())
      .catch((err) => {
        this.onError?.(err);
      });
    this.lifecycleTail = task;
  };

  private readonly handlePageShow = (event: PageLifecycleEventLike): void => {
    if (event.persisted !== true || !this.started) {
      return;
    }
    const task = this.lifecycleTail
      .then(() => this.resumeFromBfcache())
      .catch((err) => {
        this.onError?.(err);
      });
    this.lifecycleTail = task;
  };

  start(): void {
    if (this.started) return;
    this.started = true;
    this.suspended = false;
    this.ensureChannel();
    if (!this.listenersAttached && this.lifecycleTarget) {
      this.lifecycleTarget.addEventListener("pagehide", this.handlePageHide);
      this.lifecycleTarget.addEventListener("pageshow", this.handlePageShow);
      this.listenersAttached = true;
    }
    this.scheduleExpiredDedupPrune(true);
  }

  async stop(): Promise<void> {
    this.started = false;
    await this.lifecycleTail;
    if (this.activePrunePromise) {
      await this.activePrunePromise;
    }
    while (this.activeMutationPromises.size > 0) {
      await Promise.allSettled([...this.activeMutationPromises]);
    }
    if (this.listenersAttached && this.lifecycleTarget) {
      this.lifecycleTarget.removeEventListener("pagehide", this.handlePageHide);
      this.lifecycleTarget.removeEventListener("pageshow", this.handlePageShow);
      this.listenersAttached = false;
    }
    this.closeChannel();
  }

  private async suspendForBfcache(): Promise<void> {
    if (!this.started || this.suspended) return;
    this.suspended = true;
    this.channel?.postMessage({
      kind: "rpc_host_suspended",
      sessionGeneration: this.activeGeneration,
    } satisfies TabRpcLifecycleBroadcast);
    this.closeChannel();
    if (this.activePrunePromise) {
      await this.activePrunePromise;
    }
    await this.onSuspendHandles?.();
  }

  private async resumeFromBfcache(): Promise<void> {
    if (!this.started || !this.suspended) return;
    await this.onResumeHandles?.();
    this.suspended = false;
    this.ensureChannel();
    this.channel?.postMessage({
      kind: "rpc_host_resumed",
      sessionGeneration: this.activeGeneration,
    } satisfies TabRpcLifecycleBroadcast);
    this.scheduleExpiredDedupPrune(true);
  }

  private ensureChannel(): void {
    if (this.channel) return;
    const ch = this.channelFactory(this.channelName);
    ch.onmessage = (event) => {
      void this.onChannelMessage(event.data).catch((err) => {
        this.onError?.(err);
      });
    };
    this.channel = ch;
  }

  private closeChannel(): void {
    if (this.channel) {
      this.channel.onmessage = null;
      this.channel.close();
      this.channel = null;
    }
  }

  private postReply(reply: TabRpcResponseMessage): void {
    this.channel?.postMessage(reply);
  }

  private replyError(requestId: string, err: unknown): void {
    let errorCode: RpcDedupErrorCode | "RPC_INTERNAL_ERROR" | "PAYLOAD_TOO_LARGE" = "RPC_INTERNAL_ERROR";
    if (err instanceof SqliteRpcError) errorCode = err.code;
    if (err instanceof SyncEngineOperationError && err.code === "PAYLOAD_TOO_LARGE") errorCode = err.code;
    this.postReply({
      kind: "rpc_error_response",
      requestId,
      ok: false,
      errorCode,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  }

  private async dispatchValidatedRequest(
    raw: TabMutationRpcRequest | TabQueryIdsRpcRequest | TabHydrateEntitiesRpcRequest,
  ): Promise<void> {
    try {
      if (raw.kind === "rpc_mutation_request") {
        const outcome = await runWithRpcDedup(this.executor, {
          requestId: raw.requestId,
          sessionGeneration: raw.sessionGeneration,
          sentAtMs: raw.sentAtMs,
          activeSessionGeneration: this.activeGeneration,
          retentionMs: this.dedupRetentionMs,
          nowMs: this.now(),
          execute: (tx) => this.handleMutation(tx, raw),
        });
        if (!outcome.replayed && this.onMutationCommitted) {
          try {
            this.onMutationCommitted({
              request: raw,
              result: outcome.result,
              replayed: outcome.replayed,
            });
          } catch (err) {
            this.onError?.(err);
          }
        }
        this.postReply({
          kind: "rpc_mutation_response",
          requestId: raw.requestId,
          ok: true,
          replayed: outcome.replayed,
          result: outcome.result,
        });
        if (!outcome.replayed) {
          this.scheduleExpiredDedupPrune(false);
        }
        return;
      }

      if (raw.kind === "rpc_query_ids_request") {
        const page = await this.replicaStore.queryEntityIdsByAst(raw.ast, raw.scopeFilter);
        this.postReply({
          kind: "rpc_query_ids_response",
          requestId: raw.requestId,
          ok: true,
          page,
        });
        return;
      }

      const entities = await this.replicaStore.getEntitiesByKeys(raw.entityKeys);
      this.postReply({
        kind: "rpc_hydrate_entities_response",
        requestId: raw.requestId,
        ok: true,
        entities,
      });
    } catch (err) {
      this.replyError(raw.requestId, err);
    }
  }

  private async onChannelMessage(raw: unknown): Promise<void> {
    if (!this.isLeaderFn() || this.suspended || !isTabRpcRequest(raw)) {
      return;
    }
    if (!this.started) {
      this.postReply({
        kind: "rpc_error_response",
        requestId: raw.requestId,
        ok: false,
        errorCode: "RPC_HOST_UNAVAILABLE",
        errorMessage: "Tab RPC host is stopping",
      });
      return;
    }
    if (
      !(
        Number.isSafeInteger(raw.sessionGeneration) &&
        raw.sessionGeneration >= this.activeGeneration
      )
    ) {
      this.replyError(
        raw.requestId,
        new SqliteRpcError(
          "RPC_STALE_GENERATION",
          `Rejected stale tab RPC generation ${String(raw.sessionGeneration)} (< active ${this.activeGeneration})`,
        ),
      );
      return;
    }

    if (raw.kind === "rpc_mutation_request") {
      const mutationTask = this.dispatchValidatedRequest(raw);
      this.activeMutationPromises.add(mutationTask);
      try {
        await mutationTask;
      } finally {
        this.activeMutationPromises.delete(mutationTask);
      }
      return;
    }

    await this.dispatchValidatedRequest(raw);
  }
}

/**
 * Follower-tab RPC client with automatic `requestId`-preserving retries on leader handoff
 * / response timeout, explicit `RPC_REQUEST_EXPIRED` / `RPC_STALE_GENERATION` error propagation,
 * ID-only paginated AST queries, and `bfcache` (`pagehide` / `pageshow`) suspension recovery.
 */
export class BrowserTabRpcClient {
  readonly namespace: string;
  readonly channelName: string;
  readonly tabId: string;

  private sessionGeneration: number;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly now: () => number;
  private readonly channelFactory: (name: string) => BroadcastChannelLike;
  private readonly lifecycleTarget: LifecycleTargetLike | null;
  private readonly onSuspend: (() => Promise<void> | void) | undefined;
  private readonly onResume: (() => Promise<void> | void) | undefined;
  private readonly onError: ((err: unknown) => void) | undefined;

  private channel: BroadcastChannelLike | null = null;
  private started = false;
  private hostSuspended = false;
  private listenersAttached = false;
  private lifecycleTail: Promise<void> = Promise.resolve();
  private readonly pending = new Map<
    string,
    {
      readonly resolve: (msg: TabRpcResponseMessage) => void;
      readonly reject: (err: unknown) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(options: BrowserTabRpcClientOptions) {
    this.namespace = options.namespace;
    this.channelName = `${TAB_RPC_CHANNEL_PREFIX}${options.namespace}`;
    this.tabId = options.tabId ?? createRpcRequestId("tab");
    this.sessionGeneration = options.sessionGeneration;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_TAB_RPC_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_TAB_RPC_MAX_RETRIES;
    this.now = options.now ?? (() => Date.now());
    this.channelFactory = options.broadcastChannelFactory ?? resolveDefaultTabChannelFactory();
    this.lifecycleTarget =
      options.lifecycleTarget === undefined
        ? resolveDefaultTabLifecycleTarget()
        : options.lifecycleTarget;
    this.onSuspend = options.onSuspend;
    this.onResume = options.onResume;
    this.onError = options.onError;
  }

  get isHostSuspended(): boolean {
    return this.hostSuspended;
  }

  setSessionGeneration(nextGeneration: number): void {
    this.sessionGeneration = nextGeneration;
  }

  /** Wakes pending forwarded RPCs when Web Locks promotes this tab so callers fall back immediately. */
  notifySelfPromoted(): void {
    if (this.pending.size === 0) return;
    this.rejectPendingRequests(new TabRpcSelfPromotedError());
  }

  private readonly handlePageHide = (): void => {
    const task = this.lifecycleTail
      .then(async () => {
        this.rejectPendingRequests(createSqliteAbortError("Tab suspended via pagehide"));
        this.closeChannel();
        await this.onSuspend?.();
      })
      .catch((err) => {
        this.onError?.(err);
      });
    this.lifecycleTail = task;
  };

  private readonly handlePageShow = (event: PageLifecycleEventLike): void => {
    if (event.persisted !== true || !this.started) {
      return;
    }
    const task = this.lifecycleTail
      .then(async () => {
        this.hostSuspended = false;
        await this.onResume?.();
        this.ensureChannel();
      })
      .catch((err) => {
        this.onError?.(err);
      });
    this.lifecycleTail = task;
  };

  start(): void {
    if (this.started) return;
    this.started = true;
    this.ensureChannel();
    if (!this.listenersAttached && this.lifecycleTarget) {
      this.lifecycleTarget.addEventListener("pagehide", this.handlePageHide);
      this.lifecycleTarget.addEventListener("pageshow", this.handlePageShow);
      this.listenersAttached = true;
    }
  }

  async close(): Promise<void> {
    this.started = false;
    await this.lifecycleTail;
    if (this.listenersAttached && this.lifecycleTarget) {
      this.lifecycleTarget.removeEventListener("pagehide", this.handlePageHide);
      this.lifecycleTarget.removeEventListener("pageshow", this.handlePageShow);
      this.listenersAttached = false;
    }
    this.rejectPendingRequests(createSqliteAbortError("BrowserTabRpcClient closed"));
    this.closeChannel();
  }

  private ensureChannel(): void {
    if (this.channel) return;
    const ch = this.channelFactory(this.channelName);
    ch.onmessage = (event) => {
      const msg = event.data;
      if (!isTabRpcResponseOrSignal(msg)) {
        return;
      }
      if (msg.kind === "rpc_host_suspended") {
        this.hostSuspended = true;
        return;
      }
      if (msg.kind === "rpc_host_resumed") {
        this.hostSuspended = false;
        return;
      }
      const wait = this.pending.get(msg.requestId);
      if (!wait) return;
      this.pending.delete(msg.requestId);
      clearTimeout(wait.timer);
      wait.resolve(msg);
    };
    this.channel = ch;
  }

  private closeChannel(): void {
    if (this.channel) {
      this.channel.onmessage = null;
      this.channel.close();
      this.channel = null;
    }
  }

  private rejectPendingRequests(err: unknown): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  private sendOnce(
    request: TabMutationRpcRequest | TabQueryIdsRpcRequest | TabHydrateEntitiesRpcRequest,
  ): Promise<TabRpcResponseMessage> {
    if (!this.started) {
      return Promise.reject(createSqliteAbortError("BrowserTabRpcClient is not started"));
    }
    if (!this.channel) {
      this.ensureChannel();
    }
    const ch = this.channel;
    if (!ch) {
      return Promise.reject(new Error("Tab RPC channel unavailable"));
    }

    return new Promise<TabRpcResponseMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request.requestId);
        reject(new Error(`Tab RPC "${request.kind}" (${request.requestId}) timed out after ${this.requestTimeoutMs}ms`));
      }, this.requestTimeoutMs);

      this.pending.set(request.requestId, { resolve, reject, timer });
      try {
        ch.postMessage(request);
      } catch (err) {
        this.pending.delete(request.requestId);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async mutate<TPayload = unknown, TResult = unknown>(
    op: string,
    payload: TPayload,
    options?: {
      readonly requestId?: string | undefined;
      readonly sessionGeneration?: number | undefined;
      readonly sentAtMs?: number | undefined;
    },
  ): Promise<{ readonly replayed: boolean; readonly result: TResult }> {
    const requestId = options?.requestId ?? createRpcRequestId("rpc");
    const sentAtMs = options?.sentAtMs ?? this.now();
    const request: TabMutationRpcRequest<TPayload> = {
      kind: "rpc_mutation_request",
      requestId,
      sessionGeneration: options?.sessionGeneration ?? this.sessionGeneration,
      op,
      sentAtMs,
      payload,
      senderTabId: this.tabId,
    };

    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        const reply = await this.sendOnce(request);
        if (!reply.ok) {
          if (reply.errorCode === "PAYLOAD_TOO_LARGE") {
            throw new SyncEngineOperationError(reply.errorCode, reply.errorMessage);
          }
          const rpcError = toSqliteRpcError(reply.errorCode, reply.errorMessage);
          if (rpcError) throw rpcError;
          throw new Error(`${reply.errorCode}: ${reply.errorMessage}`);
        }
        if (reply.kind !== "rpc_mutation_response") {
          throw new Error(`Unexpected Tab RPC reply kind "${reply.kind}" for mutation`);
        }
        return {
          replayed: reply.replayed,
          result: reply.result as TResult,
        };
      } catch (err) {
        if (
          err instanceof SqliteRpcError ||
          err instanceof SyncEngineOperationError ||
          err instanceof TabRpcSelfPromotedError ||
          !this.started
        ) {
          throw err;
        }
        lastErr = err;
      }
    }
    if (lastErr instanceof Error) {
      throw lastErr;
    }
    throw new Error(`Tab mutation RPC "${op}" failed`);
  }

  async queryEntityIdsByAst(
    ast: ObjectQueryAST,
    scopeFilter: ObjectQueryScopeFilter,
  ): Promise<ObjectQueryIdPage> {
    const reply = await this.sendOnce({
      kind: "rpc_query_ids_request",
      requestId: createRpcRequestId("qid"),
      sessionGeneration: this.sessionGeneration,
      ast,
      scopeFilter,
      senderTabId: this.tabId,
    });
    if (!reply.ok) {
      const rpcError = toSqliteRpcError(reply.errorCode, reply.errorMessage);
      if (rpcError) throw rpcError;
      throw new Error(`${reply.errorCode}: ${reply.errorMessage}`);
    }
    if (reply.kind !== "rpc_query_ids_response") {
      throw new Error(`Unexpected Tab RPC reply kind "${reply.kind}" for queryEntityIdsByAst`);
    }
    return reply.page;
  }

  async hydrateEntitiesByKeys<T = unknown>(
    entityKeys: readonly string[],
  ): Promise<StoredSyncEntity<T>[]> {
    if (entityKeys.length === 0) return [];
    const reply = await this.sendOnce({
      kind: "rpc_hydrate_entities_request",
      requestId: createRpcRequestId("hyd"),
      sessionGeneration: this.sessionGeneration,
      entityKeys,
      senderTabId: this.tabId,
    });
    if (!reply.ok) {
      const rpcError = toSqliteRpcError(reply.errorCode, reply.errorMessage);
      if (rpcError) throw rpcError;
      throw new Error(`${reply.errorCode}: ${reply.errorMessage}`);
    }
    if (reply.kind !== "rpc_hydrate_entities_response") {
      throw new Error(`Unexpected Tab RPC reply kind "${reply.kind}" for hydrateEntitiesByKeys`);
    }
    return reply.entities as StoredSyncEntity<T>[];
  }
}
