import { describe, expect, test } from "bun:test";
import type { InkadeOfflineShellNativeModule } from "../../modules/inkade-offline-shell/index.ts";
import {
  applyWidgetTaskToggleAction,
  buildWidgetSnapshot,
  buildWidgetToggleTaskDeepLink,
  clearAllWidgetSnapshots,
  parseWidgetActionDeepLink,
  syncWidgetSnapshot,
  WIDGET_MAX_TASKS,
} from "./widget-snapshot.ts";

describe("widget-snapshot (R7)", () => {
  test("projects minimal allow-listed snapshot capped at 5 tasks without leaking body/tokens", () => {
    const rawTasks = Array.from({ length: 8 }, (_, idx) => ({
      taskId: `tsk_${idx + 1}`,
      title: `Task ${idx + 1}`,
      completed: idx % 2 === 0,
      scheduledSlot: idx === 0 ? "09:00" : null,
      // Extra private fields that must never be copied into the snapshot.
      descriptionMarkdown: "SECRET_BODY",
      token: "ink_secret_token",
    }));

    const snapshot = buildWidgetSnapshot({
      workspaceId: "ws_alpha",
      workspaceName: "Personal",
      tasks: rawTasks,
      lockscreenRedacted: false,
      nowIso: "2026-12-23T00:00:00.000Z",
    });

    expect(snapshot.tasks).toHaveLength(WIDGET_MAX_TASKS);
    expect(snapshot.taskCount).toBe(8);
    expect(snapshot.completedCount).toBe(4);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("SECRET_BODY");
    expect(serialized).not.toContain("ink_secret_token");
    expect(Object.keys(snapshot.tasks[0] ?? {}).sort()).toEqual([
      "completed",
      "scheduledSlot",
      "taskId",
      "title",
    ]);
  });

  test("redacts workspace name and omits task details when lockscreenRedacted is enabled while preserving counts", () => {
    const snapshot = buildWidgetSnapshot({
      workspaceId: "ws_alpha",
      workspaceName: "Private Vault",
      lockscreenRedacted: true,
      tasks: [
        { taskId: "tsk_1", title: "Confidential Salary Review", completed: false, scheduledSlot: "09:00" },
        { taskId: "tsk_2", title: "Medical Appointment", completed: true, scheduledSlot: "14:00" },
      ],
      nowIso: "2026-12-23T00:00:00.000Z",
    });

    expect(snapshot.lockscreenRedacted).toBe(true);
    expect(snapshot.workspaceName).toBe("Inkade");
    expect(snapshot.taskCount).toBe(2);
    expect(snapshot.completedCount).toBe(1);
    expect(snapshot.tasks).toEqual([]);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("Private Vault");
    expect(serialized).not.toContain("Confidential");
    expect(serialized).not.toContain("Medical");
    expect(serialized).not.toContain("tsk_1");
    expect(serialized).not.toContain("tsk_2");
    expect(serialized).not.toContain("09:00");
  });

  test("syncs and clears widget snapshots via native bridge and reloads widgets", async () => {
    const events: string[] = [];
    const mock: InkadeOfflineShellNativeModule = {
      hasBundledWebDist: () => Promise.resolve(false),
      configure: () => Promise.resolve(),
      writeWidgetSnapshot: (json) => {
        events.push(`write:${json.length > 0}`);
        return Promise.resolve(true);
      },
      clearWidgetSnapshot: () => {
        events.push("clear");
        return Promise.resolve(true);
      },
      reloadWidgets: () => {
        events.push("reload");
        return Promise.resolve(true);
      },
    };

    const snap = await syncWidgetSnapshot(
      {
        workspaceId: "ws_alpha",
        workspaceName: "Work",
        tasks: [{ taskId: "tsk_1", title: "Ship S6.1", completed: false }],
      },
      mock,
    );
    expect(snap?.workspaceId).toBe("ws_alpha");
    expect(events).toEqual(["write:true", "reload"]);

    events.length = 0;
    await clearAllWidgetSnapshots(mock);
    expect(events).toEqual(["clear", "reload"]);
  });

  test("enforces idempotent expectedCompleted toggles and fails closed on workspace mismatch", async () => {
    const link = buildWidgetToggleTaskDeepLink({
      taskId: "tsk_42",
      expectedCompleted: true,
      workspaceId: "ws_alpha",
    });
    const parsed = parseWidgetActionDeepLink(link);
    expect(parsed).toEqual({
      action: "toggle-task",
      taskId: "tsk_42",
      expectedCompleted: true,
      workspaceId: "ws_alpha",
    });
    expect(
      parseWidgetActionDeepLink("inkade://widget-action?action=toggle-task&taskId=tsk_1&expectedCompleted=maybe&workspaceId=ws_1"),
    ).toBeNull();

    if (!parsed) return;
    const writes: Array<readonly [string, boolean]> = [];
    let currentState = false;

    // Cross-workspace mismatch is rejected with zero writes.
    const mismatch = await applyWidgetTaskToggleAction(parsed, {
      activeWorkspaceId: "ws_beta",
      isAuthenticated: true,
      getCurrentCompleted: () => currentState,
      setTaskCompleted: (id, done) => {
        writes.push([id, done]);
        currentState = done;
      },
    });
    expect(mismatch.applied).toBe(false);
    if (!mismatch.applied) {
      expect(mismatch.reason).toBe("workspace_mismatch");
      expect(mismatch.message?.length).toBeGreaterThan(0);
    }
    expect(writes).toHaveLength(0);

    // Read-only or unauthenticated contexts are rejected.
    expect(
      await applyWidgetTaskToggleAction(parsed, {
        activeWorkspaceId: "ws_alpha",
        isAuthenticated: true,
        isReadOnly: true,
        setTaskCompleted: (id, done) => {
          writes.push([id, done]);
        },
      }),
    ).toEqual({ applied: false, reason: "unauthorized" });

    // First tap applies expectedCompleted=true; duplicate tap is a no-op (never flips back).
    const first = await applyWidgetTaskToggleAction(parsed, {
      activeWorkspaceId: "ws_alpha",
      isAuthenticated: true,
      getCurrentCompleted: () => currentState,
      setTaskCompleted: (id, done) => {
        writes.push([id, done]);
        currentState = done;
      },
    });
    const second = await applyWidgetTaskToggleAction(parsed, {
      activeWorkspaceId: "ws_alpha",
      isAuthenticated: true,
      getCurrentCompleted: () => currentState,
      setTaskCompleted: (id, done) => {
        writes.push([id, done]);
        currentState = done;
      },
    });
    expect(first.applied).toBe(true);
    if (first.applied) {
      expect(first.taskId).toBe("tsk_42");
      expect(first.completed).toBe(true);
      expect(first.message.length).toBeGreaterThan(0);
    }
    expect(second).toEqual({ applied: false, reason: "already_in_expected_state" });
    expect(writes).toEqual([["tsk_42", true]]);
  });
});
