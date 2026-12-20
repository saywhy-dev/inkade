import { expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, registerAutoCleanup } from "../../test/harness.ts";

registerAutoCleanup();

test("task writes retain their own replay, completion version, and hard-delete contract", async () => {
  const { instance } = await createTestApp({ inMemory: true, seedMode: "structure_only" });
  const send = (path: string, body: object, key?: string) => instance.fetch(new Request(
    `http://inkade.test/api/v1/tasks${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
      body: JSON.stringify(body),
    },
  ));
  const body = { title: "Task contract", spaceId: DEFAULT_SPACE_IDS.research };
  expect((await send("", body)).status).toBe(201);
  expect((await send("", body)).status).toBe(201);
  const key = "task-route-create-unique";
  const created = await send("", body, key);
  expect(created.status).toBe(201);
  const { task } = await created.json() as { task: { id: string; version: number } };
  const replay = await send("", body, key);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({ task: { id: task.id } });
  expect((await send("", { ...body, title: "Different" }, key)).status).toBe(409);
  const complete = `/${task.id}/complete`;
  expect((await send(complete, { expectedVersion: task.version + 1 })).status).toBe(409);
  expect((await send(complete, { expectedVersion: task.version })).status).toBe(200);
  const del = (hard: boolean) => instance.fetch(new Request(
    `http://inkade.test/api/v1/tasks/${task.id}?hard=${hard}`, { method: "DELETE" },
  ));
  expect(await (await del(false)).json()).toMatchObject({ id: task.id, deleted: true, hard: false });
  expect((await send(`/${task.id}/restore`, {})).status).toBe(200);
  expect(await (await del(true)).json()).toMatchObject({ id: task.id, deleted: true, hard: true });
  expect((await send(`/${task.id}/restore`, {})).status).toBe(404);
});
