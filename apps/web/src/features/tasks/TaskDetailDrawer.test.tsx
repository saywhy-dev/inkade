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
});
