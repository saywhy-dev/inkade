import { afterEach, describe, expect, test } from "bun:test";
import { asWorkspaceId, type InkadeEvent, type Space, type TokenScope } from "@inkade/core";
import { DEFAULT_WORKSPACE_ID, type SpaceRepo } from "@inkade/db";
import { cleanupAllTestServers, startTestServer } from "../test/harness.ts";
import { SseHub } from "./sse-hub.ts";

afterEach(cleanupAllTestServers);

const WS_A = asWorkspaceId("ws_sse_hub_alpha_0000000");
const WS_B = asWorkspaceId("ws_sse_hub_beta_00000000");

const EMPTY_SPACE_REPO = {
  listSpaces: () => Promise.resolve([]),
} as unknown as SpaceRepo;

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
    const racingSpaceRepo = {
      listSpaces: (_workspaceId: never, _options: never): Promise<readonly Space[]> => {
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
    } as unknown as SpaceRepo;
    const hub = new SseHub({ spaceRepo: racingSpaceRepo });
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
    const hub = new SseHub({ spaceRepo: EMPTY_SPACE_REPO, maxBufferSize: 500 });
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
    const hub = new SseHub({ spaceRepo: EMPTY_SPACE_REPO, maxBufferSize: 3 });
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

  test("closing a replay window stops it from absorbing further publishes", () => {
    const hub = new SseHub({ spaceRepo: EMPTY_SPACE_REPO });
    hub.publish(poke(WS_A, 1));
    const window = hub.openReplayWindow(0, WS_A);
    expect(window.events.length).toBe(1);
    window.close();
    hub.publish(poke(WS_A, 2));
    expect(window.events.length).toBe(1);
  });

  test("revoking a workspace drops its ring buffer and replay windows", () => {
    const hub = new SseHub({ spaceRepo: EMPTY_SPACE_REPO });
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

    const spaceRepo = instance.repos.space;
    const originalListSpaces = spaceRepo.listSpaces.bind(spaceRepo);
    let injected = false;
    spaceRepo.listSpaces = async (workspaceIdArg, options) => {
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
      return await originalListSpaces(workspaceIdArg, options);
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
      spaceRepo.listSpaces = originalListSpaces;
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
