import type { LeaderElectionEvent, LeaderElector } from "../types/index.ts";

export const LEADER_LOCK_PREFIX = "inkade_sync_leader_" as const;
export const LEADER_CHANNEL_PREFIX = "inkade_sync_bc_" as const;

export interface WebLockManagerLike {
  request<T>(
    name: string,
    options: { readonly signal?: AbortSignal; readonly ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T>;
}

export interface BroadcastChannelLike {
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

export interface PageLifecycleEventLike {
  readonly persisted?: boolean;
}

export interface LifecycleTargetLike {
  addEventListener(type: string, listener: (event: PageLifecycleEventLike) => void): void;
  removeEventListener(type: string, listener: (event: PageLifecycleEventLike) => void): void;
}

export interface WebLocksLeaderElectorOptions {
  readonly namespace: string;
  readonly locks?: WebLockManagerLike | null | undefined;
  readonly broadcastChannelFactory?: ((name: string) => BroadcastChannelLike) | null | undefined;
  readonly lifecycleTarget?: LifecycleTargetLike | null | undefined;
  readonly onPageHide?: (() => Promise<void> | void) | undefined;
  readonly onPageShowPersisted?: (() => Promise<void> | void) | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

const VALID_ELECTION_EVENT_TYPES = new Set([
  "leader_changed",
  "sync_poke",
  "state_updated",
  "state_request",
  "db_closing",
]);

function isLeaderElectionEvent(value: unknown): value is LeaderElectionEvent {
  if (typeof value !== "object" || value === null || !("type" in value)) {
    return false;
  }
  const typeValue = value.type;
  return typeof typeValue === "string" && VALID_ELECTION_EVENT_TYPES.has(typeValue);
}

function resolveDefaultLocks(): WebLockManagerLike | null {
  if (typeof navigator !== "undefined" && "locks" in navigator && navigator.locks !== undefined) {
    return navigator.locks;
  }
  return null;
}

function resolveDefaultChannelFactory(): ((name: string) => BroadcastChannelLike) | null {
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
  return null;
}

function resolveDefaultLifecycleTarget(): LifecycleTargetLike | null {
  if (
    typeof globalThis !== "undefined" &&
    "window" in globalThis &&
    globalThis.window !== undefined
  ) {
    return globalThis.window;
  }
  return null;
}

/**
 * Tab leader elector backed by Web Locks (`inkade_sync_leader_${namespace}`) +
 * `BroadcastChannel` (`inkade_sync_bc_${namespace}`), with `bfcache` (`pagehide` /
 * `pageshow`) lock/DB release protection and single-tab fallback.
 */
export class WebLocksLeaderElector implements LeaderElector {
  readonly namespace: string;
  readonly lockName: string;
  readonly channelName: string;

  private readonly locks: WebLockManagerLike | null;
  private readonly channelFactory: ((name: string) => BroadcastChannelLike) | null;
  private readonly lifecycleTarget: LifecycleTargetLike | null;
  private readonly onPageHide: (() => Promise<void> | void) | undefined;
  private readonly onPageShowPersisted: (() => Promise<void> | void) | undefined;
  private readonly onError: ((error: unknown) => void) | undefined;

  private _isLeader = false;
  private started = false;
  private epoch = 0;
  private onLeaderChange: ((isLeader: boolean) => void) | null = null;
  private onPeerMessage: ((event: LeaderElectionEvent) => void) | undefined;
  private channel: BroadcastChannelLike | null = null;
  private abortController: AbortController | null = null;
  private releaseLockHold: (() => void) | null = null;
  private lockRequestPromise: Promise<void> | null = null;
  private inFlightLifecycle: Promise<void> = Promise.resolve();
  private listenersAttached = false;

  constructor(options: WebLocksLeaderElectorOptions) {
    this.namespace = options.namespace;
    this.lockName = `${LEADER_LOCK_PREFIX}${options.namespace}`;
    this.channelName = `${LEADER_CHANNEL_PREFIX}${options.namespace}`;
    this.locks = options.locks === undefined ? resolveDefaultLocks() : options.locks;
    this.channelFactory =
      options.broadcastChannelFactory === undefined
        ? resolveDefaultChannelFactory()
        : options.broadcastChannelFactory;
    this.lifecycleTarget =
      options.lifecycleTarget === undefined
        ? resolveDefaultLifecycleTarget()
        : options.lifecycleTarget;
    this.onPageHide = options.onPageHide;
    this.onPageShowPersisted = options.onPageShowPersisted;
    this.onError = options.onError;
  }

  get isLeader(): boolean {
    return this._isLeader;
  }

  private readonly handlePageHide = (): void => {
    const prior = this.inFlightLifecycle;
    const task = prior
      .then(() => this.suspendForPageHide())
      .catch((err) => {
        this.onError?.(err);
      });
    this.inFlightLifecycle = task;
  };

  private readonly handlePageShow = (event: PageLifecycleEventLike): void => {
    if (event.persisted !== true || !this.started) {
      return;
    }
    const prior = this.inFlightLifecycle;
    const task = prior
      .then(() => this.resumeFromPageShow())
      .catch((err) => {
        this.onError?.(err);
      });
    this.inFlightLifecycle = task;
  };

  async start(
    onLeaderChange: (isLeader: boolean) => void,
    onPeerMessage?: (event: LeaderElectionEvent) => void,
  ): Promise<void> {
    if (this.started) {
      await this.release();
    }
    this.started = true;
    this.onLeaderChange = onLeaderChange;
    this.onPeerMessage = onPeerMessage;

    this.ensureBroadcastChannel();
    this.attachLifecycleListeners();
    await this.acquireLeadership();
  }

  broadcast(event: LeaderElectionEvent): void {
    if (this.channel === null) {
      return;
    }
    try {
      this.channel.postMessage(event);
    } catch (err) {
      this.onError?.(err);
    }
  }

  async release(): Promise<void> {
    this.started = false;
    this.detachLifecycleListeners();
    await this.releaseLockOnly();
    this.closeBroadcastChannel();
    await this.inFlightLifecycle;
    this.onLeaderChange = null;
    this.onPeerMessage = undefined;
  }

  private ensureBroadcastChannel(): void {
    if (this.channel !== null || this.channelFactory === null) {
      return;
    }
    const ch = this.channelFactory(this.channelName);
    ch.onmessage = (event) => {
      if (isLeaderElectionEvent(event.data)) {
        this.onPeerMessage?.(event.data);
      }
    };
    this.channel = ch;
  }

  private closeBroadcastChannel(): void {
    if (this.channel !== null) {
      this.channel.onmessage = null;
      this.channel.close();
      this.channel = null;
    }
  }

  private attachLifecycleListeners(): void {
    if (this.listenersAttached || this.lifecycleTarget === null) {
      return;
    }
    this.lifecycleTarget.addEventListener("pagehide", this.handlePageHide);
    this.lifecycleTarget.addEventListener("pageshow", this.handlePageShow);
    this.listenersAttached = true;
  }

  private detachLifecycleListeners(): void {
    if (!this.listenersAttached || this.lifecycleTarget === null) {
      return;
    }
    this.lifecycleTarget.removeEventListener("pagehide", this.handlePageHide);
    this.lifecycleTarget.removeEventListener("pageshow", this.handlePageShow);
    this.listenersAttached = false;
  }

  private setLeaderState(next: boolean): void {
    if (this._isLeader === next) {
      return;
    }
    this._isLeader = next;
    this.onLeaderChange?.(next);
  }

  private async acquireLeadership(): Promise<void> {
    const myEpoch = ++this.epoch;

    const locks = this.locks;
    if (locks === null) {
      this.setLeaderState(true);
      return;
    }

    const controller = new AbortController();
    this.abortController = controller;

    let resolveInitialResolution!: () => void;
    const initialGrantedOrQueued = new Promise<void>((resolve) => {
      resolveInitialResolution = resolve;
    });
    let handedOffToQueue = false;

    const handleLockFailure = (err: unknown): void => {
      const isExpectedAbort =
        controller.signal.aborted ||
        (typeof err === "object" &&
          err !== null &&
          "name" in err &&
          err.name === "AbortError");
      if (!isExpectedAbort) {
        this.onError?.(err);
      }
    };

    const startQueuedRequest = (): void => {
      if (!this.started || this.epoch !== myEpoch) {
        resolveInitialResolution();
        return;
      }
      handedOffToQueue = true;
      const queuedPromise = locks
        .request(this.lockName, { signal: controller.signal }, () => {
          if (!this.started || this.epoch !== myEpoch) {
            return Promise.resolve();
          }
          return new Promise<void>((resolveHold) => {
            this.releaseLockHold = resolveHold;
            this.setLeaderState(true);
          });
        })
        .catch(handleLockFailure)
        .finally(() => {
          if (this.epoch === myEpoch) {
            this.releaseLockHold = null;
            this.abortController = null;
            this.setLeaderState(false);
          }
        });
      this.lockRequestPromise = queuedPromise;
      resolveInitialResolution();
    };

    const probePromise = locks
      .request(this.lockName, { ifAvailable: true }, (lock) => {
        if (!this.started || this.epoch !== myEpoch) {
          resolveInitialResolution();
          return Promise.resolve();
        }
        if (lock === null || lock === undefined) {
          startQueuedRequest();
          return Promise.resolve();
        }
        return new Promise<void>((resolveHold) => {
          this.releaseLockHold = resolveHold;
          this.setLeaderState(true);
          resolveInitialResolution();
        });
      })
      .catch((err: unknown) => {
        resolveInitialResolution();
        handleLockFailure(err);
      })
      .finally(() => {
        if (!handedOffToQueue && this.epoch === myEpoch) {
          this.releaseLockHold = null;
          this.abortController = null;
          this.setLeaderState(false);
        }
      });

    this.lockRequestPromise = probePromise;

    // Await immediate `ifAvailable` resolution without hanging indefinitely if a mock lock
    // manager ignores `ifAvailable` and leaves the probe queued.
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        initialGrantedOrQueued,
        new Promise<void>((resolve) => {
          settleTimer = setTimeout(resolve, 0);
        }),
      ]);
    } finally {
      if (settleTimer !== undefined) {
        clearTimeout(settleTimer);
      }
    }
  }

  private async releaseLockOnly(): Promise<void> {
    this.epoch += 1;
    const controller = this.abortController;
    const releaseHold = this.releaseLockHold;
    const pendingLock = this.lockRequestPromise;

    this.abortController = null;
    this.releaseLockHold = null;
    this.lockRequestPromise = null;

    if (controller !== null && !controller.signal.aborted) {
      controller.abort();
    }
    if (releaseHold !== null) {
      releaseHold();
    }
    this.setLeaderState(false);

    if (pendingLock !== null) {
      await pendingLock;
    }
  }

  private async suspendForPageHide(): Promise<void> {
    if (!this.started) {
      return;
    }
    this.broadcast({ type: "db_closing" });
    this.closeBroadcastChannel();
    try {
      if (this.onPageHide !== undefined) {
        await this.onPageHide();
      }
    } finally {
      await this.releaseLockOnly();
    }
  }

  private async resumeFromPageShow(): Promise<void> {
    if (!this.started) {
      return;
    }
    this.ensureBroadcastChannel();
    if (this.onPageShowPersisted !== undefined) {
      await this.onPageShowPersisted();
    }
    if (this.started) {
      await this.acquireLeadership();
    }
  }
}
