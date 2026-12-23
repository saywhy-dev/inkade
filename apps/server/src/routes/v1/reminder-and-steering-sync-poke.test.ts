import { describe, expect, test } from "bun:test";
import { asSteeringNoteId, type InkadeEvent } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

async function flushPokes(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe("task reminder claim-due & thread binding consumeSteering sync.poke", () => {
  test("POST /api/v1/task-reminders/claim-due emits sync.poke on claim or expiry, and stays silent when idle", async () => {
    const harness = await createTestApp({ prefix: "inkade-reminder-poke-", inMemory: true });
    const { app, kernel, services, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    const task = await services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Reminder sync poke task",
    });

    const events: InkadeEvent[] = [];
    sseHub.onPublish((event) => {
      events.push(event);
    });

    // 1. Empty poll -> no sync.poke
    const idleRes = await app.request("/api/v1/task-reminders/claim-due", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ asOfIso: "2026-04-15T12:00:00.000Z" }),
    });
    expect(idleRes.status).toBe(200);
    await flushPokes();
    expect(events.filter((e) => e.type === "sync.poke")).toHaveLength(0);

    // 2. Claiming a due reminder writes sync_changelog and emits sync.poke
    await kernel.work.createReminder(owner.workspaceId, task.id, {
      fireAt: "2026-04-15T10:00:00.000Z",
      channel: "in_app",
    });
    const claimRes = await app.request("/api/v1/task-reminders/claim-due", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        asOfIso: "2026-04-15T12:00:00.000Z",
        catchupSinceIso: "2026-04-14T12:00:00.000Z",
      }),
    });
    expect(claimRes.status).toBe(200);
    const claimBody = (await claimRes.json()) as { reminders: unknown[] };
    expect(claimBody.reminders).toHaveLength(1);
    await flushPokes();
    expect(events.filter((e) => e.type === "sync.poke")).toHaveLength(1);

    // 3. Expiring a stale reminder (returned list is empty!) still writes sync_changelog and emits sync.poke
    events.length = 0;
    await kernel.work.createReminder(owner.workspaceId, task.id, {
      fireAt: "2026-04-01T10:00:00.000Z",
      channel: "in_app",
    });
    const expireRes = await app.request("/api/v1/task-reminders/claim-due", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        asOfIso: "2026-04-15T12:00:00.000Z",
        catchupSinceIso: "2026-04-14T12:00:00.000Z",
      }),
    });
    expect(expireRes.status).toBe(200);
    const expireBody = (await expireRes.json()) as { reminders: unknown[] };
    expect(expireBody.reminders).toHaveLength(0);
    await flushPokes();
    expect(events.filter((e) => e.type === "sync.poke")).toHaveLength(1);
  });

  test("GET /api/v1/thread-bindings/:id emits sync.poke when consumeSteering=true and not on plain reads", async () => {
    const harness = await createTestApp({ prefix: "inkade-binding-poke-", inMemory: true });
    const { app, services, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Steering sync poke doc",
      contentMarkdown: "body",
    });
    const binding = await services.threadBinding.upsertBinding(owner, {
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "thr_poke_1",
      title: "Poke test thread",
      status: "running",
      unreadResult: false,
    });
    await services.threadBinding.steerBinding(owner, binding.id, {
      text: "Check invariants",
      mode: "queued",
    });

    const events: InkadeEvent[] = [];
    sseHub.onPublish((event) => {
      events.push(event);
    });

    // Plain read: no sync.poke
    const getRes = await app.request(`/api/v1/thread-bindings/${binding.id}`);
    expect(getRes.status).toBe(200);
    await flushPokes();
    expect(events.filter((e) => e.type === "sync.poke")).toHaveLength(0);

    // consumeSteering=true with undelivered steering: writes thread_binding sync_changelog and emits sync.poke
    const consumeRes = await app.request(
      `/api/v1/thread-bindings/${binding.id}?consumeSteering=true`,
    );
    expect(consumeRes.status).toBe(200);
    const consumeBody = (await consumeRes.json()) as Record<string, unknown>;
    expect(Object.keys(consumeBody)).toEqual(["binding"]);
    await flushPokes();
    expect(events.filter((e) => e.type === "sync.poke")).toHaveLength(1);

    // Repeat consumeSteering=true with no remaining undelivered steering: no noise sync.poke
    events.length = 0;
    const emptyConsumeRes = await app.request(
      `/api/v1/thread-bindings/${binding.id}?consumeSteering=true`,
    );
    expect(emptyConsumeRes.status).toBe(200);
    const emptyConsumeBody = (await emptyConsumeRes.json()) as Record<string, unknown>;
    expect(Object.keys(emptyConsumeBody)).toEqual(["binding"]);
    await flushPokes();
    expect(events.filter((e) => e.type === "sync.poke")).toHaveLength(0);

    // Legacy steering note missing deliveredAt (undefined in JSON) is marked delivered once and never loops.
    await harness.instance.kernel.object.updateThreadBinding(owner.workspaceId, binding.id, {
      steeringQueue: [
        {
          id: asSteeringNoteId("str_legacy_undef"),
          text: "Legacy note without deliveredAt key",
          mode: "queued",
          createdAt: "2026-12-20T00:00:00.000Z",
          deliveredAt: undefined,
        },
      ],
    });
    events.length = 0;
    const firstLegacyConsume = await app.request(
      `/api/v1/thread-bindings/${binding.id}?consumeSteering=true`,
    );
    expect(firstLegacyConsume.status).toBe(200);
    await flushPokes();
    expect(events.filter((e) => e.type === "sync.poke")).toHaveLength(1);

    events.length = 0;
    const secondLegacyConsume = await app.request(
      `/api/v1/thread-bindings/${binding.id}?consumeSteering=true`,
    );
    expect(secondLegacyConsume.status).toBe(200);
    await flushPokes();
    expect(events.filter((e) => e.type === "sync.poke")).toHaveLength(0);
  });
});
