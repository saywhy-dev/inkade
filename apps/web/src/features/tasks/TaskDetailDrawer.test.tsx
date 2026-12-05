import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";

describe("TaskDetailDrawer lossless Side-Peek behavior", () => {
  it("preserves contentMarkdown when updating discrete properties and renders no Save button or native date/time inputs", () => {
    const webPkgDir = resolve(import.meta.dir, "../../..");
    const script = `
      import { JSDOM } from "jsdom";
      const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost/" });
      Object.assign(globalThis, {
        window: dom.window,
        document: dom.window.document,
        navigator: dom.window.navigator,
        Node: dom.window.Node,
        Element: dom.window.Element,
        HTMLElement: dom.window.HTMLElement,
        MutationObserver: dom.window.MutationObserver,
        ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
        getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
        requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
        cancelAnimationFrame: (id) => clearTimeout(id),
        IS_REACT_ACT_ENVIRONMENT: true,
      });
      const React = await import("react");
      const { act } = React;
      const { createRoot } = await import("react-dom/client");
      const { asDocumentId, asOutlineNodeId, asSpaceId } = await import("@inkade/core");
      const { initInkadeI18n, InkadeI18nProvider } = await import("@inkade/i18n");
      initInkadeI18n("zh-CN");
      const { TaskDetailDrawer } = await import("./src/features/tasks/TaskDetailDrawer.tsx");

      const item = {
        sourceEngine: "outline",
        taskId: asOutlineNodeId("node_rich_1"),
        node: {
          id: asOutlineNodeId("node_rich_1"),
          documentId: asDocumentId("doc_daily_1"),
          parentId: null,
          orderKey: "a0",
          nodeType: "todo",
          contentMarkdown: "Audit \`trustedOrigins\` & [[Daily · 2026-12-04]]",
          contentText: "Audit trustedOrigins & Daily · 2026-12-04",
          noteMarkdown: "Check **reverse proxy** headers",
          checked: false,
          collapsed: false,
          tags: ["ade"],
          scheduledDate: "2026-12-04",
          scheduledSlot: "morning",
          scheduledStartMin: 540,
          durationMin: 45,
          priority: "p2",
          recurrenceRule: null,
          dueDate: "2026-12-10",
          mirroredFromId: null,
          createdAt: "2026-12-04T00:00:00.000Z",
          updatedAt: "2026-12-04T00:00:00.000Z",
        },
        document: {
          id: asDocumentId("doc_daily_1"),
          spaceId: asSpaceId("spc_daily"),
          kind: "outline",
          title: "Daily · 2026-12-04",
          slug: "daily-2026-12-04",
          dailyDate: "2026-12-04",
        },
        bindings: [],
        subtaskStats: { total: 0, completed: 0 },
        subtasks: [],
      };

      const patches = [];
      const root = createRoot(dom.window.document.getElementById("root"));
      await act(async () => {
        root.render(
          React.createElement(
            InkadeI18nProvider,
            { locale: "zh-CN" },
            React.createElement(TaskDetailDrawer, {
              item,
              open: true,
              todayDate: "2026-12-05",
              onOpenChange: () => {},
              onSave: (_target, patch) => { patches.push(patch); },
            }),
          ),
        );
      });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

      const body = dom.window.document.body;
      if (body.querySelector('input[type="date"]')) throw new Error("Found native date input");
      if (body.querySelector('input[type="time"]')) throw new Error("Found native time input");
      if (body.textContent?.includes("保存更改")) throw new Error("Found explicit save button");
      if (body.textContent?.includes("Markdown 备注")) throw new Error("Found raw Markdown label");

      const titleComposer = body.querySelector('[data-testid="task-detail-title-composer"]');
      const noteComposer = body.querySelector('[data-testid="task-detail-note-composer"]');
      if (!titleComposer || !noteComposer) throw new Error("Missing rich composers");
      if (!titleComposer.querySelector('[data-composer-variant="borderless"]')) {
        throw new Error("Title composer must use borderless variant");
      }

      const priorityTrigger = body.querySelector('button[aria-label="优先级"]');
      if (!priorityTrigger) throw new Error("Missing priority pill");
      await act(async () => { priorityTrigger.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const p1Btn = Array.from(body.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === "P1",
      );
      if (!p1Btn) throw new Error("Missing P1 priority option");
      await act(async () => { p1Btn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

      if (patches.length !== 1) throw new Error("Expected 1 patch, got " + patches.length);
      if (patches[0].priority !== "p1") throw new Error("Expected priority p1");
      if ("contentMarkdown" in patches[0]) {
        throw new Error("Metadata patch must never overwrite contentMarkdown");
      }

      await act(async () => { root.unmount(); });
      console.log("TASK_DRAWER_LOSSLESS_OK");
    `;
    const res = Bun.spawnSync(["bun", "-e", script], {
      cwd: webPkgDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (res.exitCode !== 0) {
      throw new Error(res.stderr.toString() || res.stdout.toString());
    }
    expect(res.stdout.toString()).toContain("TASK_DRAWER_LOSSLESS_OK");
  });
});
