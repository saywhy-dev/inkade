import { describe, expect, test } from "bun:test";
import { asSpaceId, asTaskId } from "@inkade/core";
import { makeTestTask } from "../../test-utils/factories.ts";
import { createQuickAddTaskOffline } from "./tasks-offline-quick-add.ts";

describe("createQuickAddTaskOffline (V2 first-class TaskRecord)", () => {
  test("creates a local-first TaskRecord via SyncEngine without network", async () => {
    const task = makeTestTask({
      id: asTaskId("tsk_off_1"),
      spaceId: asSpaceId("spc_work"),
      title: "写周报",
      scheduledDate: "2026-12-11",
    });

    const created = await createQuickAddTaskOffline({
      input: {
        spaceId: asSpaceId("spc_work"),
        title: "写周报",
        scheduledDate: "2026-12-11",
        parseQuickSyntax: true,
      },
      unavailableMessage: "offline unavailable",
      createLocalFirst: () => Promise.resolve({ task }),
    });

    expect(created.id).toBe(asTaskId("tsk_off_1"));
    expect(created.scheduledDate).toBe("2026-12-11");
  });

  test("throws unavailableMessage when local-first creation yields null", async () => {
    let errMsg = "";
    try {
      await createQuickAddTaskOffline({
        input: {
          spaceId: asSpaceId("spc_work"),
          title: "Fail",
          parseQuickSyntax: true,
        },
        unavailableMessage: "offline unavailable",
        createLocalFirst: () => Promise.resolve({ task: null }),
      });
    } catch (err) {
      errMsg = err instanceof Error ? err.message : "";
    }
    expect(errMsg).toBe("offline unavailable");
  });
});
