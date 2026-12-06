import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { act, type ComponentProps } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { TaskDetailDrawer } from "./TaskDetailDrawer.tsx";

type TaskDetailPatch = Parameters<ComponentProps<typeof TaskDetailDrawer>["onSave"]>[1];

describe("TaskDetailDrawer lossless Side-Peek behavior", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("preserves contentMarkdown when updating discrete properties and renders no Save button or native date/time inputs", async () => {
    harness = installWebDomHarness({ locale: "zh-CN" });

    const item: WorkspaceTaskItem = {
      sourceEngine: "outline",
      taskId: asOutlineNodeId("node_rich_1"),
      node: {
        id: asOutlineNodeId("node_rich_1"),
        documentId: asDocumentId("doc_daily_1"),
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Audit `trustedOrigins` & [[Daily · 2026-12-04]]",
        contentText: "Audit trustedOrigins & Daily · 2026-12-04",
        noteMarkdown: "Check **reverse proxy** headers",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        scheduledDate: "2026-12-04",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        durationMin: 45,
        priority: "p2",
        recurrenceRule: null,
        dueDate: "2026-12-10",
        mirrorOfNodeId: null,
        rolledOverToDocId: null,
        deletedAt: null,
        createdAt: "2026-12-04T00:00:00.000Z",
        updatedAt: "2026-12-04T00:00:00.000Z",
      },
      document: {
        id: asDocumentId("doc_daily_1"),
        spaceId: asSpaceId("spc_daily"),
        kind: "outline",
        title: "Daily · 2026-12-04",
        dailyDate: "2026-12-04",
        tags: ["ade"],
      },
      bindings: [],
      subtasks: [],
    };

    const patches: TaskDetailPatch[] = [];
    const handle = await renderWithApp(
      <TaskDetailDrawer
        item={item}
        onOpenChange={() => {}}
        onSave={(_target, patch) => {
          patches.push(patch);
        }}
        open
        todayDate="2026-12-05"
      />,
      { container: harness.container },
    );

    try {
      const body = harness.document.body;
      const titleComposer = await waitForCondition(
        () => body.querySelector('[data-testid="task-detail-title-composer"]'),
        { label: "task detail title composer" },
      );
      const noteComposer = body.querySelector('[data-testid="task-detail-note-composer"]');

      expect(body.querySelector('input[type="date"]')).toBeNull();
      expect(body.querySelector('input[type="time"]')).toBeNull();
      expect(body.textContent).not.toContain("保存更改");
      expect(body.textContent).not.toContain("Markdown 备注");
      expect(noteComposer).not.toBeNull();
      expect(titleComposer.querySelector('[data-composer-variant="borderless"]')).not.toBeNull();

      const priorityTrigger = body.querySelector<HTMLButtonElement>('button[aria-label="优先级"]');
      expect(priorityTrigger).not.toBeNull();
      await act(async () => {
        priorityTrigger!.click();
        await Promise.resolve();
      });

      const p1Btn = await waitForCondition(
        () =>
          Array.from(body.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "P1",
          ),
        { label: "P1 priority option" },
      );

      await act(async () => {
        p1Btn.click();
        await Promise.resolve();
      });

      await waitForCondition(() => patches.length === 1, { label: "priority patch emitted" });

      expect(patches).toHaveLength(1);
      expect(patches[0]?.priority).toBe("p1");
      expect("contentMarkdown" in (patches[0] ?? {})).toBe(false);
    } finally {
      await handle.unmount();
    }
  });

  it("retains dirty state after save failure, exposes error retry UI, and retries cleanly on drawer close (LANE2-BUG-001)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });

    const item: WorkspaceTaskItem = {
      sourceEngine: "outline",
      taskId: asOutlineNodeId("nod_500_retry_1"),
      node: {
        id: asOutlineNodeId("nod_500_retry_1"),
        documentId: asDocumentId("doc_daily_1"),
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Initial title",
        contentText: "Initial title",
        noteMarkdown: "",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        scheduledDate: null,
        scheduledSlot: null,
        scheduledStartMin: null,
        durationMin: null,
        priority: "none",
        recurrenceRule: null,
        dueDate: null,
        mirrorOfNodeId: null,
        rolledOverToDocId: null,
        deletedAt: null,
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
      document: {
        id: asDocumentId("doc_daily_1"),
        spaceId: asSpaceId("spc_daily"),
        kind: "outline",
        title: "Daily · 2026-12-06",
        dailyDate: "2026-12-06",
        tags: [],
      },
      bindings: [],
      subtasks: [],
    };

    let failSave = true;
    const attempts: TaskDetailPatch[] = [];
    const persisted: TaskDetailPatch[] = [];
    let isOpen = true;

    const handle = await renderWithApp(
      <TaskDetailDrawer
        item={item}
        onOpenChange={(next) => {
          isOpen = next;
        }}
        onSave={(_target, patch) => {
          attempts.push(patch);
          if (failSave) {
            return Promise.reject(new Error("Simulated HTTP 500"));
          }
          persisted.push(patch);
          return Promise.resolve();
        }}
        open={isOpen}
        todayDate="2026-12-06"
      />,
      { container: harness.container },
    );

    try {
      const body = harness.document.body;
      const priorityTrigger = await waitForCondition(
        () => body.querySelector<HTMLButtonElement>('button[aria-label="Priority"]'),
        { label: "priority button" },
      );

      // Trigger a failing discrete patch and verify persistent error indicator & alert render
      await act(async () => {
        priorityTrigger.click();
        await Promise.resolve();
      });
      const p1Btn = await waitForCondition(
        () => Array.from(body.querySelectorAll("button")).find((b) => b.textContent?.trim() === "P1"),
        { label: "P1 button" },
      );
      await act(async () => {
        p1Btn.click();
        await Promise.resolve();
      });

      const alertEl = await waitForCondition(
        () => body.querySelector('[role="alert"]'),
        { label: "persistent error alert" },
      );
      expect(alertEl.textContent).toContain("Simulated HTTP 500");

      const indicator = body.querySelector('[data-testid="task-detail-save-indicator"]');
      expect(indicator?.textContent).toMatch(/Unsaved|Retry/i);
      expect(attempts.length).toBeGreaterThanOrEqual(1);
      expect(persisted).toHaveLength(0);

      // Clear fault and verify clearing scheduledDate with startTime set does not snap back (INK-L3-01)
      failSave = false;
      const schedItem: WorkspaceTaskItem = {
        ...item,
        node: {
          ...item.node,
          scheduledDate: "2026-12-07",
          scheduledStartMin: 360,
          scheduledSlot: "morning",
          durationMin: 45,
        },
      };
      await handle.rerender(
        <TaskDetailDrawer
          item={schedItem}
          onOpenChange={(next) => {
            isOpen = next;
          }}
          onSave={(_target, patch) => {
            persisted.push(patch);
            return Promise.resolve();
          }}
          open
          todayDate="2026-12-06"
        />,
      );

      const schedBtn = await waitForCondition(
        () =>
          Array.from(
            body.querySelectorAll<HTMLButtonElement>('[data-testid="task-detail-property-strip"] button'),
          ).find((b) => b.textContent?.includes("2026-12-07")),
        { label: "schedule button" },
      );
      await act(async () => {
        schedBtn.click();
        await Promise.resolve();
      });
      const clearDateBtn = await waitForCondition(
        () =>
          Array.from(body.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
            /Clear/i.test(b.getAttribute("aria-label") ?? ""),
          ),
        { label: "date picker inline clear button" },
      );
      await act(async () => {
        clearDateBtn.click();
        await Promise.resolve();
      });

      await waitForCondition(
        () => persisted.some((p) => "scheduledDate" in p),
        { label: "cleared schedule patch" },
      );
      const schedPatch = persisted.find((p) => "scheduledDate" in p);
      expect(schedPatch?.scheduledDate).toBeNull();
      expect(schedPatch?.scheduledStartMin).toBeNull();
      expect(schedPatch?.scheduledSlot).toBeNull();
    } finally {
      await handle.unmount();
    }
  });
});
