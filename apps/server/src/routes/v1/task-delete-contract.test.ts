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
  const trashedListRes = await instance.fetch(new Request("http://inkade.test/api/v1/tasks?trashedOnly=true&includeCompleted=true"));
  expect(trashedListRes.status).toBe(200);
  expect(((await trashedListRes.json()) as { tasks: { id: string }[] }).tasks.map((t) => t.id)).toEqual([task.id]);
  expect((await send(`/${task.id}/restore`, {})).status).toBe(200);
  expect(await (await del(true)).json()).toMatchObject({ id: task.id, deleted: true, hard: true });
  expect((await send(`/${task.id}/restore`, {})).status).toBe(404);
});

test("task-tracking reminder delete and assignment routes forward optional taskId, assigneeId, and expectedVersion", async () => {
  const { instance } = await createTestApp({ inMemory: true, seedMode: "structure_only" });
  const jsonReq = (method: string, path: string, body?: object) =>
    instance.fetch(
      new Request(`http://inkade.test/api/v1${path}`, {
        method,
        ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
      }),
    );

  const created = await jsonReq("POST", "/tasks", {
    title: "Tracked task",
    spaceId: DEFAULT_SPACE_IDS.research,
  });
  expect(created.status).toBe(201);
  const { task } = (await created.json()) as { task: { id: string; version: number } };

  const rem1Res = await jsonReq("POST", `/tasks/${task.id}/reminders`, {
    fireAt: "2026-12-30T10:00:00.000Z",
    channel: "in_app",
  });
  expect(rem1Res.status).toBe(201);
  const { reminder: rem1 } = (await rem1Res.json()) as { reminder: { id: string } };
  // Mismatched taskId query param must be forwarded and fail closed with 404.
  const otherCreated = await jsonReq("POST", "/tasks", {
    title: "Other task",
    spaceId: DEFAULT_SPACE_IDS.research,
  });
  expect(otherCreated.status).toBe(201);
  const { task: otherTask } = (await otherCreated.json()) as { task: { id: string } };
  expect(
    (await jsonReq("DELETE", `/task-reminders/${rem1.id}?taskId=${otherTask.id}`)).status,
  ).toBe(404);
  expect((await jsonReq("DELETE", `/task-reminders/${rem1.id}?taskId=${task.id}`)).status).toBe(200);

  const rem2Res = await jsonReq("POST", `/tasks/${task.id}/reminders`, {
    fireAt: "2026-12-31T10:00:00.000Z",
    channel: "in_app",
  });
  expect(rem2Res.status).toBe(201);
  const { reminder: rem2 } = (await rem2Res.json()) as { reminder: { id: string } };
  expect((await jsonReq("DELETE", `/task-reminders/${rem2.id}`)).status).toBe(200);

  // Assign with explicit user id and expectedVersion, then clear with assigneeId: null.
  const assignRes = await jsonReq("POST", `/tasks/${task.id}/assignments`, {
    assigneeId: "usr_local_owner",
    expectedVersion: task.version,
  });
  expect(assignRes.status).toBe(200);
  const assigned = (await assignRes.json()) as { task: { assigneeId: string | null; version: number } };
  expect(assigned.task.assigneeId).toBe("usr_local_owner");

  const staleRes = await jsonReq("POST", `/tasks/${task.id}/assignments`, {
    assigneeId: null,
    expectedVersion: task.version,
  });
  expect(staleRes.status).toBe(409);

  const clearRes = await jsonReq("POST", `/tasks/${task.id}/assignments`, {
    assigneeId: null,
    expectedVersion: assigned.task.version,
  });
  expect(clearRes.status).toBe(200);
  const cleared = (await clearRes.json()) as { task: { assigneeId: string | null } };
  expect(cleared.task.assigneeId).toBeNull();
});
