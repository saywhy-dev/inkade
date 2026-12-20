import type { InkadeEvent } from "@inkade/core";
import {
  subscribeInkadeEvents,
  type FetchCredentials,
  type FetchLike,
  type InkadeSseSubscription,
} from "@inkade/sdk";

export type MobileRealtimeConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "fatal";

export type MobileRealtimeSyncReason = "event" | "resume" | "online" | "reconnect";

export type MobileRealtimeSyncEvent = {
  readonly kind: "event";
  readonly event: InkadeEvent;
};

export interface MobileRealtimeSnapshotInput {
  readonly sessionKey: string | null;
  readonly baseUrl: string | null;
  readonly token?: string | null | undefined;
  readonly workspaceId?: string | null | undefined;
  readonly credentials?: FetchCredentials | undefined;
  readonly appActive: boolean;
  readonly online: boolean;
  readonly connected: boolean;
  readonly sessionExpired: boolean;
}

export interface MobileRealtimeSyncControllerOptions {
  readonly fetch: FetchLike;
  readonly connectTimeoutMs?: number | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly initialRetryDelayMs?: number | undefined;
  readonly maxRetryDelayMs?: number | undefined;
  readonly debounceMs?: number | undefined;
  readonly onEvent?: ((event: InkadeEvent) => void) | undefined;
  readonly onRequestSync: (reason: MobileRealtimeSyncReason) => void;
  readonly onStateChange?: ((state: MobileRealtimeConnectionState) => void) | undefined;
}

export interface MobileRealtimeSyncController {
  update(snapshot: MobileRealtimeSnapshotInput): void;
  getState(): MobileRealtimeConnectionState;
  getLastEventId(): string | null;
  dispose(): void;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_IDLE_TIMEOUT_MS = 45_000;
const DEFAULT_DEBOUNCE_MS = 50;

function isSyncRelevantEvent(event: InkadeEvent): boolean {
  return (
    event.type === "entity.changed" ||
    event.type === "sync.poke" ||
    event.type === "import.committed" ||
    event.type === "audit.rolled_back" ||
    event.type === "audit.batch_rolled_back"
  );
}

/**
 * Owns strictly ONE foreground SSE subscription for Mobile.
 * - Subscribes only when `appActive && online && connected && !sessionExpired && sessionKey`.
 * - Immediately unsubscribes on background, inactive, offline, expiry, or session switch.
 * - Preserves `lastEventId` strictly within one `sessionKey`, clearing on account/workspace switch.
 * - Coalesces remote entity changes and reconnect/resume/online transitions into single-flight pulls.
 */
export function createMobileRealtimeSyncController(
  options: MobileRealtimeSyncControllerOptions,
): MobileRealtimeSyncController {
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;

  let activeSub: InkadeSseSubscription | null = null;
  let activeSubKey: string | null = null;
  let lastSessionKey: string | null = null;
  let lastEventId: string | null = null;
  let state: MobileRealtimeConnectionState = "idle";
  let prevAppActive = false;
  let prevOnline = false;
  let sawDrop = false;
  let catchupDispatchedForCycle = false;
  let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const setState = (next: MobileRealtimeConnectionState): void => {
    if (state === next) return;
    state = next;
    options.onStateChange?.(next);
  };

  const clearSyncDebounce = (): void => {
    if (syncDebounceTimer !== null) {
      clearTimeout(syncDebounceTimer);
      syncDebounceTimer = null;
    }
  };

  const scheduleEventSync = (): void => {
    if (disposed || syncDebounceTimer !== null) return;
    syncDebounceTimer = setTimeout(() => {
      syncDebounceTimer = null;
      if (disposed || !activeSub) return;
      options.onRequestSync("event");
    }, debounceMs);
  };

  const teardownSubscription = (): void => {
    clearSyncDebounce();
    if (activeSub) {
      if (activeSub.lastEventId !== null) {
        lastEventId = activeSub.lastEventId;
      }
      const subToClose = activeSub;
      activeSub = null;
      activeSubKey = null;
      subToClose.unsubscribe();
    }
  };

  const update = (snapshot: MobileRealtimeSnapshotInput): void => {
    if (disposed) return;

    const sessionChanged = snapshot.sessionKey !== lastSessionKey;
    if (sessionChanged) {
      teardownSubscription();
      lastSessionKey = snapshot.sessionKey;
      lastEventId = null;
      sawDrop = false;
      catchupDispatchedForCycle = false;
      prevAppActive = snapshot.appActive;
      prevOnline = snapshot.online;
    }

    const enabled =
      snapshot.connected &&
      !snapshot.sessionExpired &&
      snapshot.appActive &&
      snapshot.online &&
      Boolean(snapshot.sessionKey) &&
      Boolean(snapshot.baseUrl?.trim());

    const resumedForeground = !sessionChanged && !prevAppActive && snapshot.appActive;
    const recoveredOnline = !sessionChanged && !prevOnline && snapshot.online;
    prevAppActive = snapshot.appActive;
    prevOnline = snapshot.online;

    if (!enabled) {
      teardownSubscription();
      catchupDispatchedForCycle = false;
      setState("idle");
      return;
    }

    const subKey = [
      snapshot.sessionKey ?? "",
      snapshot.baseUrl ?? "",
      snapshot.token ?? "",
      snapshot.workspaceId ?? "",
    ].join("\0");

    if (activeSub && activeSubKey === subKey) {
      if (resumedForeground || recoveredOnline) {
        catchupDispatchedForCycle = true;
        sawDrop = false;
        options.onRequestSync(resumedForeground ? "resume" : "online");
      }
      return;
    }

    teardownSubscription();
    if (resumedForeground || recoveredOnline) {
      catchupDispatchedForCycle = true;
      sawDrop = false;
      options.onRequestSync(resumedForeground ? "resume" : "online");
    }

    activeSubKey = subKey;
    setState("connecting");
    const sub = subscribeInkadeEvents(
      {
        baseUrl: snapshot.baseUrl!,
        ...(snapshot.token ? { token: snapshot.token } : {}),
        ...(snapshot.workspaceId ? { workspaceId: snapshot.workspaceId } : {}),
        ...(snapshot.credentials !== undefined ? { credentials: snapshot.credentials } : {}),
        fetch: options.fetch,
        connectTimeoutMs,
        idleTimeoutMs,
        ...(options.initialRetryDelayMs !== undefined
          ? { initialRetryDelayMs: options.initialRetryDelayMs }
          : {}),
        ...(options.maxRetryDelayMs !== undefined
          ? { maxRetryDelayMs: options.maxRetryDelayMs }
          : {}),
        ...(lastEventId !== null ? { lastEventId } : {}),
      },
      {
        onOpen: () => {
          if (activeSub !== sub || disposed) return;
          setState("connected");
          if (sawDrop && !catchupDispatchedForCycle) {
            sawDrop = false;
            options.onRequestSync("reconnect");
          } else {
            sawDrop = false;
            catchupDispatchedForCycle = false;
          }
        },
        onError: () => {
          if (activeSub !== sub || disposed) return;
          sawDrop = true;
          setState("reconnecting");
        },
        onReconnect: () => {
          if (activeSub !== sub || disposed) return;
          sawDrop = true;
          setState("reconnecting");
        },
        onFatal: () => {
          if (activeSub !== sub || disposed) return;
          sawDrop = true;
          setState("fatal");
        },
        onEvent: (event) => {
          if (activeSub !== sub || disposed) return;
          if (typeof event.seq === "number") {
            lastEventId = String(event.seq);
          }
          options.onEvent?.(event);
          if (isSyncRelevantEvent(event)) {
            scheduleEventSync();
          }
        },
      },
    );
    activeSub = sub;
  };

  return {
    update,
    getState: () => state,
    getLastEventId: () => activeSub?.lastEventId ?? lastEventId,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      teardownSubscription();
      setState("idle");
    },
  };
}
