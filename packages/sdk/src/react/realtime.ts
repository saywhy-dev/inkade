import type { QueryClient } from "@tanstack/react-query";
import type { InkadeEvent, WorkspaceId } from "@inkade/core";
import {
  assertNever,
  asTaskId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  ID_PREFIXES,
  isPrefixedId,
} from "@inkade/core/pure";
import type { SyncEnginePhase } from "@inkade/sync-engine";
import { useEffect, useRef, useState } from "react";
import type { FetchCredentials, FetchLike } from "../client.ts";
import { dispatchEntityInvalidation } from "../entity-invalidation-dispatch.ts";
import { inkadeInvalidations } from "../query-invalidations.ts";
import { subscribeInkadeEvents, type InkadeSseSubscription } from "../sse.ts";
import { useOptionalInkadeSdkContext } from "./provider.tsx";
import { asSyncGapSignal, type SyncGapSignal } from "./realtime-sync-gap.ts";
import {
  DEFAULT_ACTIVE_TOOL_STALE_MS,
  DEFAULT_TOOL_FAILURE_TTL_MS,
  pruneExpiredAgentToolFailures,
  pruneStaleAgentTools,
  reduceActiveAgentTools,
  reduceRecentAgentToolFailures,
  type ActiveAgentToolCall,
  type RecentAgentToolFailure,
} from "./realtime-tools.ts";
import { isSyncV3CoveredEntityKind } from "./replica/synced-entity-registry.ts";
import { useOptionalSyncEngine } from "./sync-provider.tsx";

export { asSyncGapSignal, type SyncGapSignal } from "./realtime-sync-gap.ts";
export {
  pruneExpiredAgentToolFailures,
  pruneStaleAgentTools,
  reduceActiveAgentTools,
  reduceRecentAgentToolFailures,
  type ActiveAgentToolCall,
  type RecentAgentToolFailure,
} from "./realtime-tools.ts";

export type RealtimeConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "fatal";

export interface InkadeRealtimeState {
  readonly state: RealtimeConnectionState;
  readonly reconnectAttempt: number;
  readonly lastEventSeq: number | null;
  readonly activeTools: readonly ActiveAgentToolCall[];
  readonly recentToolFailures: readonly RecentAgentToolFailure[];
}

export interface UseInkadeRealtimeSyncOptions {
  readonly enabled?: boolean | undefined;
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly workspaceId?: WorkspaceId | string | null | undefined;
  readonly credentials?: FetchCredentials | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly activeToolStaleMs?: number | undefined;
  readonly toolFailureTtlMs?: number | undefined;
  readonly onEvent?: ((event: InkadeEvent) => void) | undefined;
}

/**
 * Pure cache-invalidation mapping for persistent Inkade SSE events.
 * Transient `agent.tool.*` activity events intentionally do not invalidate query caches.
 */
export function applyInkadeEventToQueryCache(
  queryClient: Pick<QueryClient, "invalidateQueries">,
  event: InkadeEvent,
): void {
  const docId = event.documentId;

  if (asSyncGapSignal(event)) {
    // Unknown events were evicted from the SSE replay window: every coarse collection may be
    // stale, so invalidate the shared read caches and let the sync engine refill from the pull.
    inkadeInvalidations.documentChanged(queryClient);
    inkadeInvalidations.spaceChanged(queryClient);
    inkadeInvalidations.workspaceCounters(queryClient);
    return;
  }

  switch (event.type) {
    case "entity.changed":
      dispatchEntityInvalidation(queryClient, event);
      return;

    case "agent.tool.started":
    case "agent.tool.finished":
      return;

    case "audit.rolled_back":
      inkadeInvalidations.auditChanged(queryClient);
      inkadeInvalidations.briefingChanged(queryClient);
      inkadeInvalidations.documentChanged(queryClient, {
        ...(docId ? { documentId: docId } : {}),
        ...(event.documentKind ? { kind: event.documentKind } : {}),
      });
      if (event.documentKind === DOCUMENT_KINDS.byKey.Outline) {
        inkadeInvalidations.outlineChanged(queryClient, docId);
      }
      return;

    case "audit.batch_rolled_back": {
      inkadeInvalidations.auditChanged(queryClient);
      inkadeInvalidations.briefingChanged(queryClient);
      inkadeInvalidations.documentChanged(queryClient);
      inkadeInvalidations.outlineChanged(queryClient);
      for (const item of event.payload.items) {
        if (item.document) {
          inkadeInvalidations.documentChanged(queryClient, {
            documentId: item.document.id,
          });
          inkadeInvalidations.outlineChanged(queryClient, item.document.id);
        } else if (item.target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
          const taskId = isPrefixedId(ID_PREFIXES.task, item.target.entityId)
            ? asTaskId(item.target.entityId)
            : undefined;
          inkadeInvalidations.taskChanged(queryClient, taskId);
        }
      }
      return;
    }

    case "import.committed":
      inkadeInvalidations.spaceChanged(queryClient);
      inkadeInvalidations.documentChanged(queryClient);
      inkadeInvalidations.auditChanged(queryClient);
      return;

    case "briefing.wakeup":
      inkadeInvalidations.briefingChanged(queryClient);
      inkadeInvalidations.threadBindingChanged(queryClient);
      inkadeInvalidations.auditChanged(queryClient);
      return;

    case "wake.enqueued":
    case "wake.acked":
      inkadeInvalidations.wakeChanged(queryClient);
      return;

    case "bridge.session.updated":
      inkadeInvalidations.bridgeSessionChanged(queryClient);
      return;

    case "embed.shell_event":
    case "sync.poke":
      return;

    default:
      return assertNever(event, "InkadeEvent");
  }
}

export interface StartInkadeRealtimeSyncOptions {
  readonly queryClient: Pick<QueryClient, "invalidateQueries">;
  readonly baseUrl: string;
  readonly token?: string | undefined;
  readonly workspaceId?: WorkspaceId | string | null | undefined;
  readonly credentials?: FetchCredentials | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly initialRetryDelayMs?: number | undefined;
  readonly maxRetryDelayMs?: number | undefined;
  /** Last applied event id/seq, replayed by the server so a rebind (token rotation, remount) loses nothing. */
  readonly lastEventId?: string | number | undefined;
  readonly setState: React.Dispatch<React.SetStateAction<RealtimeConnectionState>>;
  readonly setReconnectAttempt: React.Dispatch<React.SetStateAction<number>>;
  readonly setLastEventSeq: React.Dispatch<React.SetStateAction<number | null>>;
  readonly setActiveTools: React.Dispatch<React.SetStateAction<readonly ActiveAgentToolCall[]>>;
  readonly setRecentToolFailures?:
    | React.Dispatch<React.SetStateAction<readonly RecentAgentToolFailure[]>>
    | undefined;
  readonly onEvent?: ((event: InkadeEvent) => void) | undefined;
  readonly onSyncPoke?: ((event: InkadeEvent<"sync.poke">) => void) | undefined;
  readonly onSyncGap?: ((gap: SyncGapSignal) => void) | undefined;
  readonly onDomainMutation?: ((event: InkadeEvent) => void) | undefined;
  /** True when an active `SyncEngine` owns Sync V3 entities so covered `entity.changed` events coalesce into `triggerPoke()`. */
  readonly hasSyncEngine?: boolean | (() => boolean) | undefined;
}

/**
 * Starts the underlying SSE subscription and bridges lifecycle events into React state setters.
 * Exported for zero-DOM unit testing alongside `useInkadeRealtimeSync`.
 */
export function startInkadeRealtimeSyncSubscription({
  queryClient,
  baseUrl,
  token,
  workspaceId,
  credentials,
  fetch: fetchImpl,
  initialRetryDelayMs,
  maxRetryDelayMs,
  lastEventId,
  setState,
  setReconnectAttempt,
  setLastEventSeq,
  setActiveTools,
  setRecentToolFailures,
  onEvent,
  onSyncPoke,
  onSyncGap,
  onDomainMutation,
  hasSyncEngine,
}: StartInkadeRealtimeSyncOptions): InkadeSseSubscription {
  setState("connecting");
  setReconnectAttempt(0);

  return subscribeInkadeEvents(
    {
      baseUrl,
      ...(token ? { token } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(credentials !== undefined ? { credentials } : {}),
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
      ...(initialRetryDelayMs !== undefined ? { initialRetryDelayMs } : {}),
      ...(maxRetryDelayMs !== undefined ? { maxRetryDelayMs } : {}),
      ...(lastEventId !== undefined && lastEventId !== null ? { lastEventId } : {}),
    },
    {
      onOpen: () => {
        setState("connected");
        setReconnectAttempt(0);
      },
      onReconnect: (attempt) => {
        setState("reconnecting");
        setReconnectAttempt(attempt);
      },
      onError: () => {
        setState((prev) => (prev === "connected" ? "reconnecting" : prev));
      },
      onFatal: () => {
        setState("fatal");
        setReconnectAttempt(0);
        setActiveTools([]);
        setRecentToolFailures?.([]);
      },
      onEvent: (event: InkadeEvent) => {
        onEvent?.(event);
        if (event.type === "agent.tool.started" || event.type === "agent.tool.finished") {
          setActiveTools((prev) => reduceActiveAgentTools(prev, event));
          if (event.type === "agent.tool.finished") {
            setRecentToolFailures?.((prev) => reduceRecentAgentToolFailures(prev, event));
          }
          return;
        }
        const gap = asSyncGapSignal(event);
        if (gap) {
          onSyncGap?.(gap);
          applyInkadeEventToQueryCache(queryClient, event);
          return;
        }
        setLastEventSeq(event.seq);
        if (event.type === "sync.poke") {
          onSyncPoke?.(event);
          return;
        }
        if (event.type === "entity.changed") {
          const engineActive =
            typeof hasSyncEngine === "function" ? hasSyncEngine() : Boolean(hasSyncEngine);
          onDomainMutation?.(event);
          if (engineActive && isSyncV3CoveredEntityKind(event.payload.entity)) {
            // Covered Sync V3 mutations replicate through coalesced `SyncEngine.triggerPoke()`
            // -> Delta active-observer hydration + `refetchType: "none"` staleness without
            // triggering redundant 24-key coarse HTTP invalidation storms.
            return;
          }
        }
        applyInkadeEventToQueryCache(queryClient, event);
      },
    },
  );
}

const HEALTHY_COALESCE_PHASES: ReadonlySet<SyncEnginePhase> = new Set(["idle", "syncing"]);

/**
 * Headless zero-DOM React hook subscribing to Inkade SSE events, updating TanStack Query caches,
 * triggering `SyncEngine.triggerPoke()` on `sync.poke` and `sync.gap`, tracking reconnection attempts, and
 * surfacing active MCP tool calls.
 */
export function useInkadeRealtimeSync(
  queryClient: Pick<QueryClient, "invalidateQueries">,
  options: UseInkadeRealtimeSyncOptions = {},
): InkadeRealtimeState {
  const sdkContext = useOptionalInkadeSdkContext();
  const syncContext = useOptionalSyncEngine();
  const conn = sdkContext?.client.getConnectionConfig();
  const defaults = sdkContext?.sseConfig;

  const enabled = options.enabled ?? defaults?.enabled ?? true;
  const baseUrl = options.baseUrl ?? defaults?.baseUrl ?? conn?.baseUrl ?? "";
  const token = options.token ?? defaults?.token ?? conn?.token;
  const workspaceId = options.workspaceId ?? defaults?.workspaceId ?? conn?.workspaceId;
  const credentials = options.credentials ?? defaults?.credentials ?? conn?.credentials;
  const fetchImpl = options.fetch ?? defaults?.fetch ?? conn?.fetch;
  const staleAfterMs = options.activeToolStaleMs ?? DEFAULT_ACTIVE_TOOL_STALE_MS;
  const failureTtlMs = options.toolFailureTtlMs ?? DEFAULT_TOOL_FAILURE_TTL_MS;

  const [state, setState] = useState<RealtimeConnectionState>(enabled ? "connecting" : "idle");
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [lastEventSeq, setLastEventSeq] = useState<number | null>(null);
  const [activeTools, setActiveTools] = useState<readonly ActiveAgentToolCall[]>([]);
  const [recentToolFailures, setRecentToolFailures] = useState<readonly RecentAgentToolFailure[]>([]);
  const onEventRef = useRef(options.onEvent);
  const syncEngineRef = useRef(syncContext?.engine ?? null);
  const realtimeFreshnessRef = useRef(syncContext?.realtimeFreshness);
  /**
   * Last applied event seq, kept across effect teardown. Embed tickets rotate short-lived tokens, so
   * the subscription is rebuilt often; without resuming `last-event-id` every rebuild silently drops
   * the transient events (`wake.enqueued`, `agent.tool.*`) produced inside that window.
   */
  const lastEventSeqRef = useRef<number | null>(null);
  const resumeScopeRef = useRef<string | null>(null);

  useEffect(() => {
    onEventRef.current = options.onEvent;
  }, [options.onEvent]);

  useEffect(() => {
    syncEngineRef.current = syncContext?.engine ?? null;
    realtimeFreshnessRef.current = syncContext?.realtimeFreshness;
  }, [syncContext?.engine, syncContext?.realtimeFreshness]);

  useEffect(() => {
    const freshness = syncContext?.realtimeFreshness;
    if (!freshness) return;
    freshness.setRealtimeConnected(enabled && state === "connected");
    return () => {
      freshness.setRealtimeConnected(false);
    };
  }, [enabled, state, syncContext]);

  useEffect(() => {
    if (activeTools.length === 0) return;
    const timer = setInterval(() => {
      setActiveTools((prev) => pruneStaleAgentTools(prev, staleAfterMs));
    }, 3_000);
    return () => clearInterval(timer);
  }, [activeTools.length, staleAfterMs]);

  useEffect(() => {
    if (recentToolFailures.length === 0) return;
    const timer = setInterval(() => {
      setRecentToolFailures((prev) => pruneExpiredAgentToolFailures(prev, failureTtlMs));
    }, 2_000);
    return () => clearInterval(timer);
  }, [recentToolFailures.length, failureTtlMs]);

  useEffect(() => {
    if (!enabled) {
      setState("idle");
      setReconnectAttempt(0);
      setActiveTools([]);
      setRecentToolFailures([]);
      return;
    }

    const resumeScope = `${baseUrl}\u0000${String(workspaceId ?? "")}`;
    if (resumeScopeRef.current !== resumeScope) {
      // A different server/workspace must not resume from another stream's sequence numbers.
      resumeScopeRef.current = resumeScope;
      lastEventSeqRef.current = null;
    }
    const resumeFromSeq = lastEventSeqRef.current;

    // A single REST write emits both `entity.changed` and `sync.poke` within a few milliseconds;
    // coalesce them so SyncEngine runs one pull cycle instead of two back-to-back pulls.
    let pokeTimer: ReturnType<typeof setTimeout> | null = null;
    const schedulePoke = (): void => {
      if (syncEngineRef.current) {
        realtimeFreshnessRef.current?.markCatchupPending();
      }
      if (pokeTimer !== null) return;
      pokeTimer = setTimeout(() => {
        pokeTimer = null;
        syncEngineRef.current?.triggerPoke();
      }, 50);
    };

    const sub = startInkadeRealtimeSyncSubscription({
      queryClient,
      baseUrl,
      token,
      workspaceId,
      credentials,
      fetch: fetchImpl,
      initialRetryDelayMs: defaults?.initialRetryDelayMs,
      maxRetryDelayMs: defaults?.maxRetryDelayMs,
      lastEventId: resumeFromSeq ?? undefined,
      setState,
      setReconnectAttempt,
      setLastEventSeq,
      setActiveTools,
      setRecentToolFailures,
      onEvent: (event) => {
        lastEventSeqRef.current = event.seq;
        onEventRef.current?.(event);
      },
      onSyncPoke: schedulePoke,
      onSyncGap: schedulePoke,
      onDomainMutation: schedulePoke,
      hasSyncEngine: () => {
        const engine = syncEngineRef.current;
        if (!engine) return false;
        const engineState = engine.getState();
        return (
          engineState.bootstrapComplete &&
          engineState.online &&
          engineState.isLeader &&
          !engineState.protocolMismatchBlocked &&
          HEALTHY_COALESCE_PHASES.has(engineState.phase)
        );
      },
    });

    return () => {
      if (pokeTimer !== null) {
        clearTimeout(pokeTimer);
        pokeTimer = null;
      }
      sub.unsubscribe();
    };
  }, [
    baseUrl,
    credentials,
    defaults?.initialRetryDelayMs,
    defaults?.maxRetryDelayMs,
    enabled,
    fetchImpl,
    queryClient,
    token,
    workspaceId,
  ]);

  return { state, reconnectAttempt, lastEventSeq, activeTools, recentToolFailures };
}
