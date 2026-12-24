import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAuditBatchId,
  asBriefingJobId,
  asBriefingRunId,
  asDocumentId,
  asEventId,
  asProjectId,
  asSpaceId,
  asThreadBindingId,
  asUserId,
  asWakeEventId,
  asWorkspaceId,
  createEntityChangedPayload,
  type InkadeEvent,
  type Space,
  type TokenScope,
  type WakeEnvelope,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { cleanupAllTestServers, startTestServer } from "../test/harness.ts";
import { isEventVisibleToScope, SseHub, type SseHubSpacesSource } from "./sse-hub.ts";

afterEach(cleanupAllTestServers);

const WS_A = asWorkspaceId("ws_sse_hub_alpha_0000000");
const WS_B = asWorkspaceId("ws_sse_hub_beta_00000000");

const EMPTY_SPACES: SseHubSpacesSource = {
  listSpaces: () => Promise.resolve([]),
};

const OWNER_SCOPE: TokenScope = {
  permission: "admin",
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: false,
};

function poke(workspaceId: typeof WS_A, syncSeq: number): InkadeEvent {
  return {
    type: "sync.poke",
    workspaceId,
    spaceId: null,
    actorType: "human",
    payload: { syncSeq, syncEpoch: `evt_poke_${syncSeq}`, reason: "sync_push" },
    seq: syncSeq,
    eventId: `evt_poke_${syncSeq}`,
    timestamp: new Date(2026, 0, 1).toISOString(),
  } as InkadeEvent;
}

function syncEpochOf(evt: InkadeEvent): string | undefined {
  const payload = (evt as { payload?: { syncEpoch?: string } }).payload;
  return payload?.syncEpoch;
}

/** Parses SSE frames from a raw fetch stream, resolving once `stopWhen` is satisfied. */
async function collectSseEvents(
  response: Response,
  stopWhen: (events: InkadeEvent[]) => boolean,
  timeoutMs = 5_000,
): Promise<InkadeEvent[]> {
  const events: InkadeEvent[] = [];
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !stopWhen(events)) {
    const chunk = await Promise.race([
      reader.read(),
      Bun.sleep(Math.max(1, deadline - Date.now())).then(() => null),
    ]);
    if (chunk === null || chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf("\n\n");
      const dataLine = frame.split("\n").find((line) => line.startsWith("data:"));
      if (dataLine) {
        events.push(JSON.parse(dataLine.slice("data:".length).trim()) as InkadeEvent);
      }
    }
  }
  await reader.cancel().catch(() => undefined);
  return events;
}

describe("SseHub replay windows & per-workspace ring buffers", () => {
  test("live replay window closes the subscribe/replay async gap instead of losing events published mid-replay", async () => {
    let hubRef: SseHub | null = null;
    let injected = false;
    const racingSpaces: SseHubSpacesSource = {
      listSpaces: (): Promise<readonly Space[]> => {
        if (!injected) {
          injected = true;
          hubRef!.publish({
            type: "sync.poke",
            workspaceId: WS_A,
            spaceId: null,
            actorType: "human",
            payload: { syncSeq: 2, syncEpoch: "evt_race", reason: "sync_push" },
          });
        }
        return Promise.resolve([]);
      },
    };
    const hub = new SseHub({ spaces: racingSpaces });
    hubRef = hub;

    hub.publish({
      type: "sync.poke",
      workspaceId: WS_A,
      spaceId: null,
      actorType: "human",
      payload: { syncSeq: 1, syncEpoch: "evt_1", reason: "sync_push" },
    });

    const window = hub.openReplayWindow(0, WS_A);
    try {
      const visible = await hub.filterEventsForScope(window.events, WS_A, OWNER_SCOPE);
      expect(visible.map((evt) => evt.seq)).toEqual([1, 2]);
    } finally {
      window.close();
    }
  });

  test("per-workspace ring buffers keep a noisy tenant from evicting another tenant's replayable events", () => {
    const hub = new SseHub({ spaces: EMPTY_SPACES, maxBufferSize: 500 });
    const alpha = hub.publish({
      type: "sync.poke",
      workspaceId: WS_A,
      spaceId: null,
      actorType: "human",
      payload: { syncSeq: 1, syncEpoch: "evt_alpha", reason: "sync_push" },
    });
    for (let i = 0; i < 500; i += 1) {
      hub.publish({
        type: "sync.poke",
        workspaceId: WS_B,
        spaceId: null,
        actorType: "human",
        payload: { syncSeq: 100 + i, syncEpoch: "evt_beta", reason: "sync_push" },
      });
    }

    const alphaWindow = hub.openReplayWindow(0, WS_A);
    try {
      expect(alphaWindow.events.map((evt) => evt.seq)).toEqual([alpha.seq]);
      expect(alphaWindow.gapFromSeq).toBeNull();
    } finally {
      alphaWindow.close();
    }

    const betaWindow = hub.openReplayWindow(0, WS_B);
    try {
      expect(betaWindow.events.length).toBe(500);
      expect(betaWindow.gapFromSeq).toBeNull();
    } finally {
      betaWindow.close();
    }
  });

  test("replay windows surface an explicit gap signal when the requested seq was already evicted", () => {
    const hub = new SseHub({ spaces: EMPTY_SPACES, maxBufferSize: 3 });
    for (let i = 0; i < 6; i += 1) {
      hub.publish(poke(WS_A, i));
    }

    const stale = hub.openReplayWindow(1, WS_A);
    try {
      expect(stale.gapFromSeq).toBe(2);
      expect(stale.events.map((evt) => evt.seq)).toEqual([4, 5, 6]);
    } finally {
      stale.close();
    }

    const fresh = hub.openReplayWindow(4, WS_A);
    try {
      expect(fresh.gapFromSeq).toBeNull();
      expect(fresh.events.map((evt) => evt.seq)).toEqual([5, 6]);
    } finally {
      fresh.close();
    }
  });

  test("open replay window atomically updates gapFromSeq when 505 events overflow the active window", () => {
    const hub = new SseHub({ spaces: EMPTY_SPACES, maxBufferSize: 500 });
    const window = hub.openReplayWindow(0, WS_A);
    try {
      expect(window.gapFromSeq).toBeNull();
      for (let i = 1; i <= 505; i += 1) {
        hub.publish(poke(WS_A, i));
      }
      expect(window.events).toHaveLength(500);
      expect(window.events[0]?.seq).toBe(6);
      expect(window.events[499]?.seq).toBe(505);
      expect(window.gapFromSeq).toBe(1);
    } finally {
      window.close();
    }
  });

  test("closing a replay window stops it from absorbing further publishes", () => {
    const hub = new SseHub({ spaces: EMPTY_SPACES });
    hub.publish(poke(WS_A, 1));
    const window = hub.openReplayWindow(0, WS_A);
    expect(window.events.length).toBe(1);
    window.close();
    hub.publish(poke(WS_A, 2));
    expect(window.events.length).toBe(1);
  });

  test("revoking a workspace drops its ring buffer and replay windows", () => {
    const hub = new SseHub({ spaces: EMPTY_SPACES });
    hub.publish(poke(WS_A, 1));
    const window = hub.openReplayWindow(0, WS_A);
    hub.revokeWorkspaceSubscribers(WS_A);
    hub.publish(poke(WS_A, 2));
    expect(window.events.length).toBe(1);
    const reopened = hub.openReplayWindow(0, WS_A);
    try {
      expect(reopened.events.map((evt) => evt.seq)).toEqual([2]);
    } finally {
      reopened.close();
    }
  });

  test("evicts oldest idle workspaces using per-workspace tombstones without triggering gaps on healthy workspaces", () => {
    const wsC = asWorkspaceId("ws_sse_hub_gamma_0000000");
    const wsD = asWorkspaceId("ws_sse_hub_delta_0000000");
    const wsE = asWorkspaceId("ws_sse_hub_eps_000000000");
    const hub = new SseHub({ spaces: EMPTY_SPACES, maxWorkspaces: 2, maxTombstones: 2 });

    hub.publish(poke(WS_A, 1)); // seq 1
    hub.publish(poke(WS_B, 2)); // seq 2
    // Publishing to WS_C evicts WS_A (oldest idle) and records tombstone seq=1 for WS_A only.
    hub.publish(poke(wsC, 3)); // seq 3

    expect(hub.getStats()).toEqual({ workspaces: 2, subscribers: 0, tombstones: 1 });

    // WS_B and wsC stay completely healthy with zero false sync.gap.
    const betaWin = hub.openReplayWindow(0, WS_B);
    try {
      expect(betaWin.gapFromSeq).toBeNull();
      expect(betaWin.events.map((evt) => evt.seq)).toEqual([2]);
    } finally {
      betaWin.close();
    }

    // Evicted WS_A accurately reports gapFromSeq when lastSeq < tombstone and null when caught up.
    const alphaStale = hub.openReplayWindow(0, WS_A);
    try {
      expect(alphaStale.gapFromSeq).toBe(1);
      expect(alphaStale.events).toEqual([]);
    } finally {
      alphaStale.close();
    }
    const alphaCaughtUp = hub.openReplayWindow(1, WS_A);
    try {
      expect(alphaCaughtUp.gapFromSeq).toBeNull();
      expect(alphaCaughtUp.events).toEqual([]);
    } finally {
      alphaCaughtUp.close();
    }
    expect(hub.getEventsSince(0, WS_A)).toEqual([]);

    // Active subscriber protects WS_B; open replay window protects wsC.
    const unsubB = hub.subscribe({
      id: "sub_protect_b",
      workspaceId: WS_B,
      userId: asUserId("usr_protect_b"),
      resolveScope: () => Promise.resolve(OWNER_SCOPE),
      send: () => undefined,
    });
    const winC = hub.openReplayWindow(0, wsC);
    hub.publish(poke(wsD, 4)); // seq 4 (keeps wsD alongside protected WS_B & wsC)
    expect(hub.getStats().workspaces).toBe(3);

    // Releasing protection triggers idle eviction down to maxWorkspaces (evicts oldest idle first).
    winC.close();
    expect(hub.getStats().workspaces).toBe(2);
    expect(hub.getStats().tombstones).toBe(2);
    unsubB();

    // Tombstone table stays strictly capped at maxTombstones=2 across more evictions.
    hub.publish(poke(wsE, 5));
    expect(hub.getStats().tombstones).toBeLessThanOrEqual(2);

    // Recreating WS_A after eviction preserves its tombstone seq=1 until revokeWorkspaceSubscribers.
    hub.publish(poke(WS_A, 6)); // seq 6 (after tombstone may have been evicted if >2)
    hub.publish(poke(WS_B, 7)); // seq 7
    hub.publish(poke(wsD, 8)); // evicts oldest idle
    expect(hub.getStats().tombstones).toBeLessThanOrEqual(2);

    // Verify revokeWorkspaceSubscribers clears tombstone explicitly.
    const hub2 = new SseHub({ spaces: EMPTY_SPACES, maxWorkspaces: 1, maxTombstones: 4 });
    hub2.publish(poke(WS_A, 1)); // seq 1
    hub2.publish(poke(WS_B, 2)); // evicts WS_A -> tombstone=1
    expect(hub2.getStats()).toEqual({ workspaces: 1, subscribers: 0, tombstones: 1 });
    hub2.revokeWorkspaceSubscribers(WS_A);
    expect(hub2.getStats()).toEqual({ workspaces: 1, subscribers: 0, tombstones: 0 });
    const afterRevoke = hub2.openReplayWindow(0, WS_A);
    try {
      expect(afterRevoke.gapFromSeq).toBeNull();
    } finally {
      afterRevoke.close();
    }

    // Overflowing maxTombstones records droppedTombstoneWatermark so a stale reconnect still emits sync.gap
    // while healthy buffered workspaces remain unaffected.
    const hub3 = new SseHub({ spaces: EMPTY_SPACES, maxWorkspaces: 1, maxTombstones: 1 });
    hub3.publish(poke(WS_A, 1)); // seq 1
    hub3.publish(poke(WS_A, 2)); // seq 2
    hub3.publish(poke(WS_B, 3)); // seq 3 (evicts WS_A -> tombstone[WS_A]=2)
    hub3.publish(poke(wsC, 4)); // seq 4 (evicts WS_B -> tombstone[WS_B]=3, drops WS_A tombstone=2 into floor)
    const droppedWsAReconnect = hub3.openReplayWindow(1, WS_A);
    try {
      expect(droppedWsAReconnect.gapFromSeq).toBe(2);
      expect(droppedWsAReconnect.events).toEqual([]);
    } finally {
      droppedWsAReconnect.close();
    }
    const droppedWsAZero = hub3.openReplayWindow(0, WS_A);
    try {
      expect(droppedWsAZero.gapFromSeq).toBe(1);
      expect(droppedWsAZero.events).toEqual([]);
    } finally {
      droppedWsAZero.close();
    }
    const healthyWsC = hub3.openReplayWindow(0, wsC);
    try {
      expect(healthyWsC.gapFromSeq).toBeNull();
      expect(healthyWsC.events.map((evt) => evt.seq)).toEqual([4]);
    } finally {
      healthyWsC.close();
    }
    // Republishing to a workspace whose tombstone overflowed preserves droppedTombstoneWatermark.
    hub3.publish(poke(WS_A, 5)); // seq 5 (evicts wsC)
    const droppedWsARepublished = hub3.openReplayWindow(1, WS_A);
    try {
      expect(droppedWsARepublished.gapFromSeq).toBe(2);
      expect(droppedWsARepublished.events.map((evt) => evt.seq)).toEqual([5]);
    } finally {
      droppedWsARepublished.close();
    }
    // maxTombstones=0 still raises droppedTombstoneWatermark instead of silently losing sync.gap.
    const hubZeroTomb = new SseHub({ spaces: EMPTY_SPACES, maxWorkspaces: 1, maxTombstones: 0 });
    hubZeroTomb.publish(poke(WS_A, 1)); // seq 1
    hubZeroTomb.publish(poke(WS_B, 2)); // seq 2 (evicts WS_A -> watermark=1)
    expect(hubZeroTomb.getStats().tombstones).toBe(0);
    const zeroTombReconnect = hubZeroTomb.openReplayWindow(0, WS_A);
    try {
      expect(zeroTombReconnect.gapFromSeq).toBe(1);
      expect(zeroTombReconnect.events).toEqual([]);
    } finally {
      zeroTombReconnect.close();
    }
    // Re-evict check: WS_A published after tombstone keeps evictedThroughSeq inside buffer.
    hub2.publish(poke(WS_A, 3)); // evicts WS_B (tombstone=2)
    hub2.publish(poke(WS_B, 4)); // evicts WS_A (tombstone=2), WS_B buffer starts with evictedThroughSeq=2
    const betaReborn = hub2.openReplayWindow(1, WS_B);
    try {
      expect(betaReborn.gapFromSeq).toBe(2);
      expect(betaReborn.events.map((evt) => evt.seq)).toEqual([4]);
    } finally {
      betaReborn.close();
    }
  });
});

describe("/events route replay ordering", () => {
  test("subscribes before replay so an event published during replay is delivered exactly once", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sse-replay-" });
    const workspaceId = asWorkspaceId(DEFAULT_WORKSPACE_ID);

    instance.sseHub.publish({
      type: "sync.poke",
      workspaceId,
      spaceId: null,
      actorType: "human",
      payload: { syncSeq: 1, syncEpoch: "evt_history", reason: "sync_push" },
    });

    // The subscriber registers before this filter runs, so publishing here lands in the staged
    // live queue exactly while history is being replayed.
    // `.bind()` at the call site keeps the method reference explicitly bound (and satisfies
    // `@typescript-eslint/unbound-method`), so the wrapper below always restores prototype behavior.
    const boundFilter = instance.sseHub.filterEventsForScope.bind(instance.sseHub);
    let injected = false;
    instance.sseHub.filterEventsForScope = async (...args) => {
      if (!injected) {
        injected = true;
        instance.sseHub.publish({
          type: "sync.poke",
          workspaceId,
          spaceId: null,
          actorType: "human",
          payload: { syncSeq: 2, syncEpoch: "evt_during_replay", reason: "sync_push" },
        });
      }
      return await boundFilter(...args);
    };

    try {
      const response = await fetch(`${baseUrl}/api/v1/events`, {
        headers: { "last-event-id": "0" },
      });
      expect(response.status).toBe(200);
      const events = await collectSseEvents(
        response,
        (received) => received.some((evt) => syncEpochOf(evt) === "evt_during_replay"),
      );
      const epochs = events.map(syncEpochOf);
      expect(epochs).toContain("evt_history");
      expect(epochs).toContain("evt_during_replay");
      expect(epochs.filter((epoch) => epoch === "evt_during_replay")).toHaveLength(1);
    } finally {
      Reflect.deleteProperty(instance.sseHub, "filterEventsForScope");
    }
  });

  test("writes an explicit sync.gap frame before replay when the requested seq was evicted", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sse-gap-" });
    const workspaceId = asWorkspaceId(DEFAULT_WORKSPACE_ID);
    // Default ring buffer is 500 entries; publish 505 so seqs 1..5 are evicted.
    for (let i = 1; i <= 505; i += 1) {
      instance.sseHub.publish({
        type: "sync.poke",
        workspaceId,
        spaceId: null,
        actorType: "human",
        payload: { syncSeq: i, syncEpoch: `evt_gap_${i}`, reason: "sync_push" },
      });
    }

    const response = await fetch(`${baseUrl}/api/v1/events`, {
      headers: { "last-event-id": "0" },
    });
    expect(response.status).toBe(200);
    const events = await collectSseEvents(
      response,
      (received) =>
        received.some((evt) => evt.type === ("sync.gap" as never)) &&
        received.some((evt) => syncEpochOf(evt) === "evt_gap_505"),
    );
    const gapFrame = events.find((evt) => evt.type === ("sync.gap" as never));
    expect(gapFrame).toBeDefined();
    expect((gapFrame as unknown as { fromSeq: number }).fromSeq).toBe(1);
    expect(events.some((evt) => syncEpochOf(evt) === "evt_gap_505")).toBe(true);
    expect(events.some((evt) => syncEpochOf(evt) === "evt_gap_1")).toBe(false);
  });
});

describe("isEventVisibleToScope & SseHub subscriber lifecycle", () => {
  const spcAllowed = asSpaceId("spc_allowed_rt");
  const spcHidden = asSpaceId("spc_hidden_rt");
  const tokA = asApiTokenId("tok_alpha_rt");
  const tokB = asApiTokenId("tok_beta_rt");
  const usrA = asUserId("usr_alpha_rt");
  const usrB = asUserId("usr_beta_rt");
  const spaces: readonly Pick<Space, "id" | "parentId">[] = [
    { id: spcAllowed, parentId: null },
    { id: spcHidden, parentId: null },
  ];
  const scopedWrite: TokenScope = {
    permission: "write",
    spaceIds: [spcAllowed],
    includeDescendants: true,
    denyHardDelete: true,
  };
  const baseEvent = (overrides: Partial<InkadeEvent>): InkadeEvent =>
    ({
      seq: 1,
      eventId: asEventId("evt_scope_filter_1"),
      workspaceId: WS_A,
      spaceId: spcAllowed,
      actorType: "human",
      timestamp: "2026-01-01T00:00:00.000Z",
      ...overrides,
    }) as InkadeEvent;

  test("filters sync.poke rest_write, preferences, embed.shell_event, space-level, custom subtype, and wake/tool events by scope", () => {
    const restPoke = baseEvent({
      type: "sync.poke",
      spaceId: null,
      payload: { syncSeq: 1, syncEpoch: "ep_1", reason: "rest_write" },
    });
    expect(isEventVisibleToScope(restPoke, scopedWrite, spaces)).toBe(false);
    expect(isEventVisibleToScope(restPoke, OWNER_SCOPE, spaces)).toBe(true);

    const prefTargetToken = baseEvent({
      type: "entity.changed",
      spaceId: null,
      payload: createEntityChangedPayload({ entity: "preferences", action: "updated", targetTokenId: tokA }),
    });
    expect(isEventVisibleToScope(prefTargetToken, scopedWrite, spaces, { tokenId: tokA })).toBe(true);
    expect(isEventVisibleToScope(prefTargetToken, scopedWrite, spaces, { tokenId: tokB })).toBe(false);

    const prefTargetUser = baseEvent({
      type: "entity.changed",
      spaceId: null,
      payload: createEntityChangedPayload({ entity: "user_preferences", action: "updated", targetUserId: usrA }),
    });
    expect(isEventVisibleToScope(prefTargetUser, scopedWrite, spaces, { userId: usrA })).toBe(true);
    expect(
      isEventVisibleToScope(prefTargetUser, scopedWrite, spaces, { userId: usrA, tokenId: tokA }),
    ).toBe(false);

    const prefEntityToken = baseEvent({
      type: "entity.changed",
      spaceId: null,
      payload: createEntityChangedPayload({ entity: "preferences", action: "updated", entityId: `token:${tokA}` }),
    });
    expect(isEventVisibleToScope(prefEntityToken, scopedWrite, spaces, { tokenId: tokA })).toBe(true);

    const prefEntityUser = baseEvent({
      type: "entity.changed",
      spaceId: null,
      payload: createEntityChangedPayload({ entity: "preferences", action: "updated", entityId: `user:${usrA}` }),
    });
    expect(isEventVisibleToScope(prefEntityUser, scopedWrite, spaces, { userId: usrA })).toBe(true);
    expect(isEventVisibleToScope(baseEvent({
      type: "entity.changed",
      spaceId: null,
      payload: createEntityChangedPayload({ entity: "preferences", action: "updated" }),
    }), scopedWrite, spaces)).toBe(false);

    const embedDeniedSpace = baseEvent({
      type: "embed.shell_event",
      spaceId: spcHidden,
      payload: {
        direction: "inkade_to_host",
        embedSessionId: "emb_1",
        message: { protocol: "inkade.embed.v1", type: "inkade.ready", capabilities: [] } as never,
      },
    });
    expect(isEventVisibleToScope(embedDeniedSpace, scopedWrite, spaces, { embedSessionId: "emb_1" })).toBe(false);

    const embedBySession = baseEvent({
      type: "embed.shell_event",
      spaceId: spcAllowed,
      payload: {
        direction: "inkade_to_host",
        embedSessionId: "emb_1",
        message: { protocol: "inkade.embed.v1", type: "inkade.ready", capabilities: [] } as never,
      },
    });
    expect(isEventVisibleToScope(embedBySession, scopedWrite, spaces, { embedSessionId: "emb_1" })).toBe(true);

    const embedByToken = baseEvent({
      type: "embed.shell_event",
      spaceId: null,
      payload: {
        direction: "inkade_to_host",
        embedSessionId: null,
        targetTokenId: tokA,
        message: { protocol: "inkade.embed.v1", type: "inkade.ready", capabilities: [] } as never,
      },
    });
    expect(isEventVisibleToScope(embedByToken, scopedWrite, spaces, { tokenId: tokA })).toBe(true);

    const embedByUser = baseEvent({
      type: "embed.shell_event",
      spaceId: null,
      payload: {
        direction: "inkade_to_host",
        embedSessionId: null,
        targetUserId: usrA,
        message: { protocol: "inkade.embed.v1", type: "inkade.ready", capabilities: [] } as never,
      },
    });
    expect(isEventVisibleToScope(embedByUser, scopedWrite, spaces, { userId: usrA })).toBe(true);
    expect(
      isEventVisibleToScope(
        baseEvent({
          type: "embed.shell_event",
          spaceId: null,
          payload: {
            direction: "inkade_to_host",
            embedSessionId: null,
            message: { protocol: "inkade.embed.v1", type: "inkade.ready", capabilities: [] } as never,
          },
        }),
        OWNER_SCOPE,
        spaces,
        { userId: usrB },
      ),
    ).toBe(true);

    const templateEvt = baseEvent({
      type: "entity.changed",
      payload: createEntityChangedPayload({ entity: "template", action: "created" }),
    });
    expect(isEventVisibleToScope(templateEvt, OWNER_SCOPE, spaces)).toBe(true);

    const artifactEvt = baseEvent({
      type: "entity.changed",
      payload: createEntityChangedPayload({ entity: "artifact", action: "updated", entitySubtype: "custom:chart" }),
    });
    expect(isEventVisibleToScope(artifactEvt, scopedWrite, spaces)).toBe(true);

    const spaceScopedEvt = baseEvent({
      type: "entity.changed",
      spaceId: spcHidden,
      payload: createEntityChangedPayload({ entity: "briefing_run", action: "succeeded" }),
    });
    expect(isEventVisibleToScope(spaceScopedEvt, scopedWrite, spaces)).toBe(false);

    const wakeEvt = baseEvent({
      type: "wake.enqueued",
      payload: {
        wake: {
          id: asWakeEventId("wak_1"),
          workspaceId: WS_A,
          bindingId: asThreadBindingId("thr_1"),
          target: { entityType: "document", entityId: asDocumentId("doc_1") },
          targetTitle: "Doc",
          commentId: null,
          rootWakeId: null,
          hop: 0,
          senderPrincipalId: null,
          targetTrashedAt: null,
          targetAdeKind: null,
          targetExternalThreadId: null,
          targetWorkspacePath: null,
          targetTokenId: null,
          senderKind: "owner",
          senderName: "Owner",
          reason: "steering",
          summary: "Check",
          formattedPromptText: "Check",
          sourcePayload: {
            kind: "inkade.wake.v2",
            wakeId: asWakeEventId("wak_1"),
            reason: "steering",
            senderKind: "owner",
            senderName: "Owner",
            senderPrincipalId: null,
            target: { entityType: "document", entityId: asDocumentId("doc_1") },
            targetTitle: "Doc",
            nodeId: null,
            commentId: null,
            bindingId: null,
            rootWakeId: null,
            hop: 0,
            summary: "Check",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          deliveryStatus: "pending",
          attemptCount: 0,
          lastError: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          deliveredAt: null,
          ackedAt: null,
        } satisfies WakeEnvelope,
      },
    });
    expect(isEventVisibleToScope(wakeEvt, scopedWrite, spaces)).toBe(true);

    const wakeAckEvt = baseEvent({
      type: "wake.acked",
      payload: {
        wakeId: asWakeEventId("wak_1"),
        bindingId: null,
        target: { entityType: "task", entityId: "tsk_1" },
        deliveryStatus: "acked",
        ackedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    expect(isEventVisibleToScope(wakeAckEvt, scopedWrite, spaces)).toBe(true);

    const briefingWakeEvt = baseEvent({
      type: "briefing.wakeup",
      spaceId: spcAllowed,
      payload: {
        runId: asBriefingRunId("brun_1"),
        jobId: asBriefingJobId("bjob_1"),
        jobName: "Daily",
        batchId: asAuditBatchId("bat_1"),
        bindingId: null,
        prompt: "Summarize",
        allowedDocumentIds: [],
        contextPackSlugs: [],
        target: { mode: "daily_note", spaceId: spcAllowed, titleTemplate: "Daily" } as never,
        scopeSummary: { spaceIds: [spcAllowed], permission: "write", tagAllowlist: null } as never,
      },
    });
    expect(isEventVisibleToScope(briefingWakeEvt, scopedWrite, spaces)).toBe(true);

    const briefingRunWithoutDoc = baseEvent({
      type: "entity.changed",
      spaceId: spcAllowed,
      payload: createEntityChangedPayload({
        entity: "briefing_run",
        action: "updated",
        entityId: "brun_1",
      }),
    });
    expect(isEventVisibleToScope(briefingRunWithoutDoc, scopedWrite, spaces)).toBe(true);

    const toolStartedNoDoc = baseEvent({
      type: "agent.tool.started",
      spaceId: spcAllowed,
      payload: {
        invocationId: "inv_1",
        transport: "mcp",
        toolName: "search_documents",
        tokenId: null,
        tokenName: null,
        mutating: false,
      },
    });
    expect(isEventVisibleToScope(toolStartedNoDoc, scopedWrite, spaces)).toBe(true);

    const syncPushRestricted = baseEvent({
      type: "sync.poke",
      payload: {
        syncSeq: 1,
        syncEpoch: "epoch_1",
        reason: "sync_push",
        affectedSpaceIds: [spcAllowed],
      } as InkadeEvent<"sync.poke">["payload"] & { readonly affectedSpaceIds: readonly string[] },
    });
    expect(isEventVisibleToScope(syncPushRestricted, scopedWrite, spaces)).toBe(true);

    const syncPushMissingSpaces = baseEvent({
      type: "sync.poke",
      payload: {
        syncSeq: 2,
        syncEpoch: "epoch_1",
        reason: "sync_push",
      },
    });
    expect(isEventVisibleToScope(syncPushMissingSpaces, scopedWrite, spaces)).toBe(false);

    const syncPushWrongSpace = baseEvent({
      type: "sync.poke",
      payload: {
        syncSeq: 3,
        syncEpoch: "epoch_1",
        reason: "sync_push",
        affectedSpaceIds: [asSpaceId("spc_forbidden")],
      } as InkadeEvent<"sync.poke">["payload"] & { readonly affectedSpaceIds: readonly string[] },
    });
    expect(isEventVisibleToScope(syncPushWrongSpace, scopedWrite, spaces)).toBe(false);

    const projectChangedNoDoc = baseEvent({
      type: "entity.changed",
      spaceId: spcAllowed,
      entityType: undefined,
      payload: createEntityChangedPayload({
        entity: "project",
        action: "updated",
        entityId: "prj_1",
        projectId: asProjectId("prj_1"),
      }),
    });
    const docsOnlyScope: TokenScope = {
      ...scopedWrite,
      allowedEntityTypes: ["document"],
    };
    expect(isEventVisibleToScope(projectChangedNoDoc, docsOnlyScope, spaces)).toBe(false);

    // Artifact kind maps specifically to document_artifact (not space/document fallback).
    const artifactOnlyScope: TokenScope = { ...scopedWrite, allowedEntityTypes: ["document_artifact"] };
    const spaceOnlyScope: TokenScope = { ...scopedWrite, allowedEntityTypes: ["space"] };
    const plainArtifactEvt = baseEvent({
      type: "entity.changed",
      payload: createEntityChangedPayload({ entity: "artifact", action: "updated" }),
    });
    expect(isEventVisibleToScope(plainArtifactEvt, artifactOnlyScope, spaces)).toBe(true);
    expect(isEventVisibleToScope(plainArtifactEvt, spaceOnlyScope, spaces)).toBe(false);

    // Non-custom entitySubtype string is ignored (does not masquerade as a custom subtype).
    const nonCustomSubEvt = baseEvent({
      type: "entity.changed",
      payload: createEntityChangedPayload({
        entity: "artifact",
        action: "updated",
        entitySubtype: "plain_chart",
      }),
    });
    expect(isEventVisibleToScope(nonCustomSubEvt, artifactOnlyScope, spaces)).toBe(true);
    expect(
      isEventVisibleToScope(
        baseEvent({
          type: "entity.changed",
          payload: createEntityChangedPayload({
            entity: "artifact",
            action: "updated",
            entitySubtype: "custom:chart",
          }),
        }),
        { ...scopedWrite, allowedEntityTypes: ["custom:chart"] },
        spaces,
      ),
    ).toBe(true);
    expect(
      isEventVisibleToScope(
        baseEvent({
          type: "entity.changed",
          payload: createEntityChangedPayload({
            entity: "artifact",
            action: "updated",
            entitySubtype: "custom:chart",
          }),
        }),
        artifactOnlyScope,
        spaces,
      ),
    ).toBe(false);

    // wake.acked resolves target.entityType when present, and falls back to document when absent.
    const taskOnlyScope: TokenScope = { ...scopedWrite, allowedEntityTypes: ["task"] };
    const docOnlyScope: TokenScope = { ...scopedWrite, allowedEntityTypes: ["document"] };
    expect(isEventVisibleToScope(wakeAckEvt, taskOnlyScope, spaces)).toBe(true);
    expect(isEventVisibleToScope(wakeAckEvt, docOnlyScope, spaces)).toBe(false);
    const wakeAckNoTarget = baseEvent({
      type: "wake.acked",
      payload: {
        wakeId: asWakeEventId("wak_2"),
        bindingId: null,
        target: undefined,
        deliveryStatus: "acked",
        ackedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    expect(isEventVisibleToScope(wakeAckNoTarget, docOnlyScope, spaces)).toBe(true);
    expect(isEventVisibleToScope(wakeAckNoTarget, taskOnlyScope, spaces)).toBe(false);

    // trustTier filtering uses allowedTrustTiers when present on the envelope.
    const ownerTrustScope: TokenScope = {
      ...scopedWrite,
      allowedTrustTiers: ["owner_authored"],
    };
    expect(
      isEventVisibleToScope(
        baseEvent({
          type: "entity.changed",
          trustTier: "external_clip",
          payload: createEntityChangedPayload({ entity: "document", action: "updated" }),
        }),
        ownerTrustScope,
        spaces,
      ),
    ).toBe(false);
    expect(
      isEventVisibleToScope(
        baseEvent({
          type: "entity.changed",
          trustTier: "owner_authored",
          payload: createEntityChangedPayload({ entity: "document", action: "updated" }),
        }),
        ownerTrustScope,
        spaces,
      ),
    ).toBe(true);

    // sync.poke unrestricted check covers allowedEntityTypes "*" vs restricted and tagAllowlist.
    const wildcardEntitiesAdmin: TokenScope = { ...OWNER_SCOPE, allowedEntityTypes: ["*"] };
    expect(isEventVisibleToScope(restPoke, wildcardEntitiesAdmin, spaces)).toBe(true);
    expect(
      isEventVisibleToScope(restPoke, { ...OWNER_SCOPE, allowedEntityTypes: ["document"] }, spaces),
    ).toBe(false);
    expect(
      isEventVisibleToScope(restPoke, { ...OWNER_SCOPE, tagAllowlist: ["public"] }, spaces),
    ).toBe(false);
    expect(isEventVisibleToScope(syncPushMissingSpaces, OWNER_SCOPE, spaces)).toBe(true);
    expect(
      isEventVisibleToScope(
        baseEvent({
          type: "sync.poke",
          spaceId: null,
          payload: { syncSeq: 4, syncEpoch: "ep_4", reason: "other_reason" },
        }),
        scopedWrite,
        spaces,
      ),
    ).toBe(true);
    expect(
      isEventVisibleToScope(
        baseEvent({
          type: "sync.poke",
          spaceId: null,
          payload: { syncSeq: 5, syncEpoch: "ep_5" },
        }),
        scopedWrite,
        spaces,
      ),
    ).toBe(true);
    expect(
      isEventVisibleToScope(
        baseEvent({
          type: "sync.poke",
          spaceId: null,
          payload: {
            syncSeq: 6,
            syncEpoch: "ep_6",
            reason: "sync_push",
            affectedSpaceIds: [],
          } as InkadeEvent<"sync.poke">["payload"] & { readonly affectedSpaceIds: readonly string[] },
        }),
        scopedWrite,
        spaces,
      ),
    ).toBe(false);

    // Preferences visibility fails closed on mismatched user/token, token impersonating user, or non-pref entityId.
    expect(isEventVisibleToScope(prefTargetUser, scopedWrite, spaces, { userId: usrB })).toBe(false);
    expect(
      isEventVisibleToScope(prefEntityUser, scopedWrite, spaces, { userId: usrA, tokenId: tokA }),
    ).toBe(false);
    expect(
      isEventVisibleToScope(prefEntityUser, scopedWrite, spaces, { userId: usrB }),
    ).toBe(false);
    expect(
      isEventVisibleToScope(prefEntityToken, scopedWrite, spaces, { tokenId: tokB }),
    ).toBe(false);
    expect(
      isEventVisibleToScope(
        baseEvent({
          type: "entity.changed",
          spaceId: null,
          payload: createEntityChangedPayload({ entity: "preferences", action: "updated", entityId: "plain_id" }),
        }),
        scopedWrite,
        spaces,
        { userId: usrA },
      ),
    ).toBe(false);
    expect(
      isEventVisibleToScope(
        baseEvent({
          type: "entity.changed",
          spaceId: null,
          payload: createEntityChangedPayload({ entity: "preferences", action: "updated", entityId: 123 as never }),
        }),
        OWNER_SCOPE,
        spaces,
      ),
    ).toBe(false);

    // Non-entity.changed event never routes through preferences check.
    const nonEntityChanged = baseEvent({
      type: "agent.tool.started",
      spaceId: spcAllowed,
      payload: {
        invocationId: "inv_pref",
        transport: "mcp",
        toolName: "read",
        tokenId: null,
        tokenName: null,
        mutating: false,
        entity: "preferences",
      } as never,
    });
    expect(isEventVisibleToScope(nonEntityChanged, spaceOnlyScope, spaces)).toBe(true);

    // embed.shell_event checks embedSessionId, targetTokenId, targetUserId, and admin fallback precisely.
    const embedNoTargetNullSpace = baseEvent({
      type: "embed.shell_event",
      spaceId: null,
      payload: {
        direction: "inkade_to_host",
        embedSessionId: null,
        message: { protocol: "inkade.embed.v1", type: "inkade.ready", capabilities: [] } as never,
      },
    });
    expect(isEventVisibleToScope(embedNoTargetNullSpace, scopedWrite, spaces, {})).toBe(false);
    expect(
      isEventVisibleToScope(embedNoTargetNullSpace, OWNER_SCOPE, spaces, { tokenId: tokA }),
    ).toBe(false);
    expect(
      isEventVisibleToScope(
        embedNoTargetNullSpace,
        { ...OWNER_SCOPE, spaceIds: [spcAllowed] },
        spaces,
        { userId: usrA },
      ),
    ).toBe(false);
    expect(
      isEventVisibleToScope(embedBySession, scopedWrite, spaces, { embedSessionId: "emb_other" }),
    ).toBe(false);
    expect(
      isEventVisibleToScope(embedByToken, scopedWrite, spaces, { tokenId: tokB }),
    ).toBe(false);
    expect(
      isEventVisibleToScope(embedByUser, scopedWrite, spaces, { userId: usrA, tokenId: tokA }),
    ).toBe(false);
    expect(
      isEventVisibleToScope(embedByUser, scopedWrite, spaces, { userId: usrB }),
    ).toBe(false);

    // Space-scoped envelopes check Space entity type (not Document) when allowedEntityTypes is narrowed.
    expect(isEventVisibleToScope(briefingWakeEvt, spaceOnlyScope, spaces)).toBe(true);
    expect(isEventVisibleToScope(briefingWakeEvt, docOnlyScope, spaces)).toBe(false);
    const spaceEntityEvt = baseEvent({
      type: "entity.changed",
      spaceId: spcAllowed,
      payload: createEntityChangedPayload({ entity: "space", action: "updated" }),
    });
    expect(isEventVisibleToScope(spaceEntityEvt, spaceOnlyScope, spaces)).toBe(true);
    expect(isEventVisibleToScope(spaceEntityEvt, docOnlyScope, spaces)).toBe(false);
    const briefingRunWithDoc = baseEvent({
      type: "entity.changed",
      spaceId: spcAllowed,
      documentId: asDocumentId("doc_br_1"),
      payload: createEntityChangedPayload({
        entity: "briefing_run",
        action: "updated",
        entityId: "brun_1",
      }),
    });
    expect(isEventVisibleToScope(briefingRunWithDoc, docOnlyScope, spaces)).toBe(true);
    expect(isEventVisibleToScope(briefingRunWithDoc, spaceOnlyScope, spaces)).toBe(false);
    expect(isEventVisibleToScope(toolStartedNoDoc, spaceOnlyScope, spaces)).toBe(true);
    expect(isEventVisibleToScope(toolStartedNoDoc, docOnlyScope, spaces)).toBe(false);
    const toolFinishedNoDoc = baseEvent({
      type: "agent.tool.finished",
      spaceId: spcAllowed,
      payload: {
        invocationId: "inv_2",
        transport: "mcp",
        toolName: "search_documents",
        tokenId: null,
        tokenName: null,
        mutating: false,
        status: "ok",
        durationMs: 1,
      },
    });
    expect(isEventVisibleToScope(toolFinishedNoDoc, spaceOnlyScope, spaces)).toBe(true);
    expect(isEventVisibleToScope(toolFinishedNoDoc, docOnlyScope, spaces)).toBe(false);
    const toolStartedWithDoc = baseEvent({
      type: "agent.tool.started",
      spaceId: spcAllowed,
      documentId: asDocumentId("doc_tool_1"),
      payload: {
        invocationId: "inv_3",
        transport: "mcp",
        toolName: "read_document",
        tokenId: null,
        tokenName: null,
        mutating: false,
      },
    });
    expect(isEventVisibleToScope(toolStartedWithDoc, docOnlyScope, spaces)).toBe(true);
    expect(isEventVisibleToScope(toolStartedWithDoc, spaceOnlyScope, spaces)).toBe(false);

    // Generic null-space events are visible only to unrestricted admin scopes.
    const genericNullSpace = baseEvent({
      type: "entity.changed",
      spaceId: null,
      payload: createEntityChangedPayload({ entity: "document", action: "updated" }),
    });
    expect(isEventVisibleToScope(genericNullSpace, OWNER_SCOPE, spaces)).toBe(true);
    expect(
      isEventVisibleToScope(genericNullSpace, { ...OWNER_SCOPE, spaceIds: [spcAllowed] }, spaces),
    ).toBe(false);
    expect(
      isEventVisibleToScope(genericNullSpace, { ...OWNER_SCOPE, permission: "write" }, spaces),
    ).toBe(false);
  });

  test("SseHub handles empty filter fast-path, listener registration/errors, user revocation, and compatibility window eviction", async () => {
    const hub = new SseHub({ spaces: EMPTY_SPACES, maxBufferSize: 5 });
    expect(hub.hasActiveListeners()).toBe(false);
    expect(await hub.filterEventsForScope([], WS_A, OWNER_SCOPE)).toEqual([]);

    const origWarn = console.warn;
    console.warn = () => undefined;
    try {
      const seen: number[] = [];
      const unsubOk = hub.onPublish((evt) => seen.push(evt.seq));
      const unsubBoom = hub.onPublish(() => {
        throw new Error("observer boom");
      });
      expect(hub.hasActiveListeners()).toBe(true);

      let revokedUser = false;
      hub.subscribe({
        id: "sub_user_only",
        workspaceId: WS_A,
        userId: usrA,
        resolveScope: () => Promise.resolve(OWNER_SCOPE),
        send: () => undefined,
        onRevoked: () => {
          revokedUser = true;
        },
      });
      hub.publish(poke(WS_A, 1), { transient: true });
      expect(seen).toHaveLength(1);

      hub.revokeUserSubscribers(WS_A, usrA);
      expect(revokedUser).toBe(true);
      unsubOk();
      unsubBoom();
      expect(hub.hasActiveListeners()).toBe(false);

      // Compatibility getEventsSince opens evictable replay windows capped at 64.
      for (let i = 0; i < 66; i += 1) {
        hub.getEventsSince(0, WS_A);
      }
      hub.publish(poke(WS_A, 2));
      expect(hub.currentSeq).toBe(1);
    } finally {
      console.warn = origWarn;
    }
  });
});

describe("SseHub dispatch rejection isolation", () => {
  test("a rejecting getSpaces() during publish never triggers an unhandled rejection and logs a structured warning", async () => {
    const failure = new Error("transient spaces read failure");
    const rejectingSpaces: SseHubSpacesSource = {
      getCachedWorkspaceSpaces: () => Promise.reject(failure),
    };
    const hub = new SseHub({ spaces: rejectingSpaces });
    const subscriberUser = asUserId("usr_sse_reject");
    hub.subscribe({
      id: "sub_sse_reject",
      workspaceId: WS_A,
      userId: subscriberUser,
      resolveScope: () => Promise.resolve(OWNER_SCOPE),
      send: () => undefined,
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      const published = hub.publish(poke(WS_A, 1));
      await Bun.sleep(10);

      expect(unhandled).toEqual([]);
      expect(warnings).toHaveLength(1);
      const [payload, message] = warnings[0] as [
        {
          event?: string;
          workspaceId?: string;
          eventType?: string;
          eventId?: string;
          seq?: number;
          error?: string;
        },
        string,
      ];
      expect(payload).toMatchObject({
        event: "sse.dispatch.failed",
        workspaceId: WS_A,
        eventType: "sync.poke",
        eventId: published.eventId,
        seq: 1,
        error: failure.message,
      });
      expect(message).toBe("SSE dispatch failed");
    } finally {
      console.warn = origWarn;
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("evicts slow subscribers whose send() exceeds sendTimeoutMs and invokes onRevoked", async () => {
    const hub = new SseHub({ spaces: EMPTY_SPACES, sendTimeoutMs: 40 });
    let slowRevoked = false;
    let fastDelivered = 0;

    hub.subscribe({
      id: "sub_slow",
      workspaceId: WS_A,
      userId: asUserId("usr_slow"),
      resolveScope: () => Promise.resolve(OWNER_SCOPE),
      send: () => new Promise<void>(() => {}),
      onRevoked: () => {
        slowRevoked = true;
      },
    });
    hub.subscribe({
      id: "sub_fast",
      workspaceId: WS_A,
      userId: asUserId("usr_fast"),
      resolveScope: () => Promise.resolve(OWNER_SCOPE),
      send: () => {
        fastDelivered += 1;
      },
    });

    hub.publish(poke(WS_A, 1));
    await Bun.sleep(100);
    expect(slowRevoked).toBe(true);
    expect(fastDelivered).toBe(1);

    // Second publish only delivers to the healthy subscriber.
    hub.publish(poke(WS_A, 2));
    await Bun.sleep(20);
    expect(fastDelivered).toBe(2);
  });

  test("embed shell-event and command routes stamp targetUserId for owner user principals", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-embed-owner-" });
    const published: { readonly type: string; readonly payload: unknown }[] = [];
    const unsubscribe = instance.sseHub.subscribe({
      id: "sub_embed_owner_check",
      workspaceId: DEFAULT_WORKSPACE_ID,
      userId: asUserId("usr_local_owner"),
      resolveScope: () => Promise.resolve(OWNER_SCOPE),
      send: (env) => {
        if (env.type === "embed.shell_event") {
          published.push({ type: env.type, payload: env.payload });
        }
      },
    });
    try {
      const docRes = await fetch(`${baseUrl}/api/v1/documents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Embed Owner Doc",
          contentMarkdown: "# Intro\nBody",
        }),
      });
      expect(docRes.status).toBe(201);
      const { document } = (await docRes.json()) as { document: { id: string } };

      const shellRes = await fetch(`${baseUrl}/api/v1/embed/shell-event`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          message: {
            protocol: "inkade.embed.v1",
            type: "inkade.place_changed",
            payload: { entityType: "document", entityId: document.id },
          },
        }),
      });
      expect(shellRes.status).toBe(200);

      const cmdRes = await fetch(`${baseUrl}/api/v1/embed/command`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          message: {
            protocol: "inkade.embed.v1",
            type: "host.goto_anchor",
            payload: { entityType: "document", entityId: document.id },
          },
        }),
      });
      expect(cmdRes.status).toBe(200);
      await Bun.sleep(20);

      expect(published).toHaveLength(2);
      for (const evt of published) {
        expect(evt.payload).toMatchObject({
          targetTokenId: null,
          targetUserId: "usr_local_owner",
        });
      }
    } finally {
      unsubscribe();
    }
  });
});
