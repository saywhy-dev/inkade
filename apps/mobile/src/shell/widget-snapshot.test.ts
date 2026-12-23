import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { InkadeOfflineShellNativeModule } from "../../modules/inkade-offline-shell/index.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvString, writeKvString } from "../storage/kv.ts";
import {
  applyWidgetTaskToggleAction,
  buildWidgetSnapshot,
  buildWidgetToggleTaskDeepLink,
  clearAllWidgetSnapshots,
  computeWidgetActionProof,
  formatWidgetTaskActionRoutePath,
  getOrCreateWidgetActionSecret,
  parseWidgetActionDeepLink,
  syncWidgetSnapshot,
  verifyWidgetActionProof,
  WIDGET_MAX_TASKS,
} from "./widget-snapshot.ts";

describe("widget-snapshot (R7 / L5-P1-5)", () => {
  beforeEach(async () => {
    await clearAllWidgetSnapshots(null);
  });

  afterEach(async () => {
    await clearAllWidgetSnapshots(null);
  });

  test("projects minimal allow-listed snapshot capped at 5 tasks with per-install toggleProof and no leaked body/tokens", () => {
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

    const secret = readKvString(MOBILE_KV_KEYS.widgetActionSecret);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(snapshot.tasks).toHaveLength(WIDGET_MAX_TASKS);
    expect(snapshot.taskCount).toBe(8);
    expect(snapshot.completedCount).toBe(4);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("SECRET_BODY");
    expect(serialized).not.toContain("ink_secret_token");
    expect(serialized).not.toContain(secret ?? "MISSING");
    expect(Object.keys(snapshot.tasks[0] ?? {}).sort()).toEqual([
      "completed",
      "scheduledSlot",
      "taskId",
      "title",
      "toggleProof",
    ]);
    const first = snapshot.tasks[0];
    expect(first?.toggleProof).toMatch(/^[0-9a-f]{32}$/);
    expect(first?.toggleProof).toBe(
      computeWidgetActionProof(secret ?? "", {
        workspaceId: "ws_alpha",
        taskId: "tsk_1",
        expectedCompleted: false,
      }),
    );
  });

  test("redacts workspace name and omits task details/proofs when lockscreenRedacted is enabled while preserving counts", () => {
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
    expect(readKvString(MOBILE_KV_KEYS.widgetActionSecret)).toBeNull();
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("Private Vault");
    expect(serialized).not.toContain("Confidential");
    expect(serialized).not.toContain("Medical");
    expect(serialized).not.toContain("tsk_1");
    expect(serialized).not.toContain("tsk_2");
    expect(serialized).not.toContain("09:00");
    expect(serialized).not.toContain("toggleProof");
  });

  test("syncs and clears widget snapshots via native bridge, rotating secret on clear", async () => {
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
    const secretA = readKvString(MOBILE_KV_KEYS.widgetActionSecret);
    expect(secretA).toMatch(/^[0-9a-f]{64}$/);
    const oldProof = snap?.tasks[0]?.toggleProof ?? "";
    expect(snap?.workspaceId).toBe("ws_alpha");
    expect(events).toEqual(["write:true", "reload"]);
    expect(
      verifyWidgetActionProof({
        workspaceId: "ws_alpha",
        taskId: "tsk_1",
        expectedCompleted: true,
        proof: oldProof,
      }),
    ).toBe(true);

    events.length = 0;
    await clearAllWidgetSnapshots(mock);
    expect(events).toEqual(["clear", "reload"]);
    expect(readKvString(MOBILE_KV_KEYS.widgetActionSecret)).toBeNull();
    expect(
      verifyWidgetActionProof({
        workspaceId: "ws_alpha",
        taskId: "tsk_1",
        expectedCompleted: true,
        proof: oldProof,
      }),
    ).toBe(false);

    // Next session generates a brand new secret; old proof remains invalid.
    const secretB = getOrCreateWidgetActionSecret();
    expect(secretB).toMatch(/^[0-9a-f]{64}$/);
    expect(secretB).not.toBe(secretA);
    expect(
      verifyWidgetActionProof({
        workspaceId: "ws_alpha",
        taskId: "tsk_1",
        expectedCompleted: true,
        proof: oldProof,
      }),
    ).toBe(false);
  });

  test("enforces proof binding, idempotent expectedCompleted toggles, and fails closed on tampering or workspace mismatch", async () => {
    const secret = getOrCreateWidgetActionSecret();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    const proof = computeWidgetActionProof(secret ?? "", {
      workspaceId: "ws_alpha",
      taskId: "tsk_42",
      expectedCompleted: true,
    });
    const link = buildWidgetToggleTaskDeepLink({
      taskId: "tsk_42",
      expectedCompleted: true,
      workspaceId: "ws_alpha",
      proof,
    });
    const parsed = parseWidgetActionDeepLink(link);
    expect(parsed).toEqual({
      action: "toggle-task",
      taskId: "tsk_42",
      expectedCompleted: true,
      workspaceId: "ws_alpha",
      proof,
    });
    if (!parsed) return;
    expect(formatWidgetTaskActionRoutePath(parsed)).toContain(`proof=${proof}`);

    // Missing, malformed, uppercase, and invalid expectedCompleted links are rejected.
    expect(
      parseWidgetActionDeepLink("inkade://widget-action?action=toggle-task&taskId=tsk_1&expectedCompleted=true&workspaceId=ws_1"),
    ).toBeNull();
    expect(
      parseWidgetActionDeepLink("inkade://widget-action?action=toggle-task&taskId=tsk_1&expectedCompleted=true&workspaceId=ws_1&proof=deadbeef"),
    ).toBeNull();
    expect(
      parseWidgetActionDeepLink(`inkade://widget-action?action=toggle-task&taskId=tsk_1&expectedCompleted=true&workspaceId=ws_1&proof=${proof.toUpperCase()}`),
    ).toBeNull();
    expect(
      parseWidgetActionDeepLink(`inkade://widget-action?action=toggle-task&taskId=tsk_1&expectedCompleted=maybe&workspaceId=ws_1&proof=${proof}`),
    ).toBeNull();
    const writes: Array<readonly [string, boolean]> = [];
    let currentState = false;

    // Tampered proof or mutated action parameters fail closed with zero writes.
    const flippedChar = proof[0] === "0" ? "1" : "0";
    const tamperedProof = `${flippedChar}${proof.slice(1)}`;
    for (const badAction of [
      { ...parsed, proof: tamperedProof },
      { ...parsed, taskId: "tsk_other" },
      { ...parsed, expectedCompleted: false },
    ]) {
      expect(
        await applyWidgetTaskToggleAction(badAction, {
          activeWorkspaceId: "ws_alpha",
          isAuthenticated: true,
          getCurrentCompleted: () => currentState,
          setTaskCompleted: (id, done) => {
            writes.push([id, done]);
          },
        }),
      ).toEqual({ applied: false, reason: "unauthorized" });
    }
    expect(writes).toHaveLength(0);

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

  test("fails closed without weak randomness when CSPRNG is unavailable and truncates emoji titles safely", () => {
    writeKvString(MOBILE_KV_KEYS.widgetActionSecret, "corrupt-not-hex");
    expect(
      getOrCreateWidgetActionSecret({
        getRandomBytes: () => null,
        allowGlobalCrypto: false,
      }),
    ).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.widgetActionSecret)).toBeNull();

    const longEmojiTitle = `${"a".repeat(119)}😀tail`;
    const snapshot = buildWidgetSnapshot({
      workspaceId: "ws_alpha",
      workspaceName: "Work",
      tasks: [{ taskId: "tsk_emoji", title: longEmojiTitle, completed: false }],
      actionSecret: null,
    });
    expect(snapshot.tasks[0]?.title).toBe("a".repeat(119));
    expect(snapshot.tasks[0]?.toggleProof).toBeUndefined();
  });
});
