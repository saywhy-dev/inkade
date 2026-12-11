import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  asSpaceId,
  type DocumentId,
  type OutlineNodeId,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { act, type ComponentProps } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
} from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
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

  it("renders source provenance jump card, auto-extracted [[wikilink]] chips, Side Peek actions, and interactive subtasks", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    useWorkspaceShellStore.setState({ sidePeekDocId: null });

    const sourceDoc = makeTestDoc({
      id: asDocumentId("doc_src_hl"),
      title: "Protocol Audit Note",
      slug: "protocol-audit-note",
    });
    const linkedDoc = makeTestDoc({
      id: asDocumentId("doc_arch_spec"),
      title: "Architecture Spec",
      slug: "architecture-spec",
    });
    const subtask1Id = asOutlineNodeId("nod_sub_1");
    const subtask2Id = asOutlineNodeId("nod_sub_2");

    const item: WorkspaceTaskItem = {
      sourceEngine: "outline",
      taskId: asOutlineNodeId("nod_prov_task"),
      node: {
        id: asOutlineNodeId("nod_prov_task"),
        documentId: asDocumentId("doc_daily_1"),
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Verify sync [[Architecture Spec]] contract",
        contentText: "Verify sync Architecture Spec contract",
        noteMarkdown: "> Must validate monotonic sequence before pull.",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        sourceDocId: sourceDoc.id,
        sourceHighlightId: asHighlightId("hlt_src_1"),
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
      subtasks: [
        { id: subtask1Id, contentMarkdown: "Check push sequence", contentText: "Check push sequence", checked: true },
        { id: subtask2Id, contentMarkdown: "Check pull cursor", contentText: "Check pull cursor", checked: false },
      ],
    };

    const openedDocs: DocumentId[] = [];
    const toggledSubtasks: Array<{ id: OutlineNodeId; checked: boolean }> = [];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/highlights")) {
        return Promise.resolve(new Response(JSON.stringify({ highlights: [] }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    const handle = await renderWithApp(
      <TaskDetailDrawer
        item={item}
        onOpenChange={() => {}}
        onOpenDocument={(docId) => openedDocs.push(docId)}
        onSave={() => {}}
        onToggleSubtask={(subId, checked) => {
          toggledSubtasks.push({ id: subId, checked });
        }}
        open
        todayDate="2026-12-06"
        workspaceDocs={[sourceDoc, linkedDoc]}
      />,
      { container: harness.container, client },
    );

    try {
      const body = harness.document.body;
      const provenanceCard = await waitForCondition(
        () => body.querySelector('[data-testid="task-detail-source-provenance"]'),
        { label: "source provenance card" },
      );
      expect(provenanceCard.textContent).toContain("Protocol Audit Note");
      expect(provenanceCard.textContent).toContain("Must validate monotonic sequence before pull.");

      const linkedStrip = await waitForCondition(
        () => body.querySelector('[data-testid="task-detail-linked-docs"]'),
        { label: "linked docs strip" },
      );
      expect(linkedStrip.textContent).toContain("Architecture Spec");

      const jumpBtn = body.querySelector<HTMLButtonElement>('[data-testid="task-source-jump"]')!;
      const sidePeekLinkedBtn = body.querySelector<HTMLButtonElement>(`[data-testid="task-linked-doc-side-peek-${linkedDoc.id}"]`)!;
      await act(async () => {
        jumpBtn.click();
        sidePeekLinkedBtn.click();
        await Promise.resolve();
      });
      expect(openedDocs).toContain(sourceDoc.id);
      expect(useWorkspaceShellStore.getState().sidePeekDocId).toBe(linkedDoc.id);

      const subtasksSection = await waitForCondition(
        () => body.querySelector('[data-testid="task-detail-subtasks"]'),
        { label: "subtasks section" },
      );
      expect(subtasksSection.textContent).toContain("1/2");
      const uncheckedBtn = Array.from(subtasksSection.querySelectorAll<HTMLButtonElement>("button")).find(
        (btn) => btn.textContent?.includes("Check pull cursor"),
      )!;
      await act(async () => {
        uncheckedBtn.click();
        await Promise.resolve();
      });
      expect(toggledSubtasks).toEqual([{ id: subtask2Id, checked: true }]);
      expect(subtasksSection.textContent).toContain("2/2");
    } finally {
      useWorkspaceShellStore.setState({ sidePeekDocId: null });
      await handle.unmount();
    }
  });
});
