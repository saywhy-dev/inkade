import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asThreadBindingId, asWorkspaceId, type AdeThreadBinding } from "@inkade/core";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import { Editor } from "@tiptap/react";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ArticleEditor } from "../article/ArticleEditor.tsx";
import { createArticleEditorExtensions } from "../article/extensions/create-extensions.ts";
import { BubbleMenuControls } from "../article/menus/editor-bubble-menu-controls.tsx";
import { EditorContextMenu } from "../article/menus/EditorContextMenu.tsx";
import { flushEditorTasks, installEditorDomEnv, type EditorDomEnv } from "../test-utils/dom-env.ts";
import { InkadeTaskBlock } from "./index.ts";

let domEnv: EditorDomEnv | null = null;
let root: Root | null = null;

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

afterEach(async () => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  await flushEditorTasks();
  domEnv?.cleanup();
  domEnv = null;
});

describe("@inkade/editor/task-embed UI & checklist promotion menus", () => {
  it("renders InkadeTaskBlock in card/compact modes with live status, priority, agent capsule, and graceful fallback", () => {
    const binding: AdeThreadBinding = {
      id: asThreadBindingId("bnd_task_agent_1"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      target: { entityType: "task", entityId: "tsk_live_1" },
      anchor: null,
      adeKind: "codex",
      externalWorkspaceId: null,
      externalThreadId: "thr_codex_9",
      deepLink: null,
      title: "Codex Task Runner",
      status: "running",
      lastSummary: null,
      unreadResult: false,
      lastSyncedAt: "2026-12-01T00:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
      activities: [],
      lastAckAt: null,
      cancelRequestedAt: null,
      leaseExpiresAt: null,
      releasedAt: null,
      targetTitle: null,
      createdByTokenId: null,
      tokenScopeSummary: null,
      runningSince: null,
      parentBindingId: null,
      progressSteps: [],
      pendingApproval: null,
      steeringQueue: [],
    };

    const cardHtml = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(InkadeTaskBlock, {
          bindings: [binding],
          display: "card",
          onOpenBinding: () => undefined,
          onOpenTask: () => undefined,
          onToggleComplete: () => undefined,
          task: {
            id: "tsk_live_1",
            taskKey: "INK-108",
            title: "Audit Sync Engine",
            priority: "p1",
            statusName: "In Progress",
            statusCategory: "started",
            dueDate: "2026-12-15",
            delegatedBindingId: binding.id,
          },
          taskId: "tsk_live_1",
        }),
      }),
    );
    expect(cardHtml).toContain('data-testid="inkade-task-block"');
    expect(cardHtml).toContain("INK-108");
    expect(cardHtml).toContain("Audit Sync Engine");
    expect(cardHtml).toContain("In Progress");
    expect(cardHtml).toContain("P1 · Urgent");
    expect(cardHtml).toContain("2026-12-15");
    expect(cardHtml).toContain("Codex Task Runner");

    const compactHtml = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(InkadeTaskBlock, {
          display: "compact",
          onOpenTask: () => undefined,
          task: {
            id: "tsk_live_2",
            taskKey: "INK-109",
            title: "Ship TaskEmbed",
            completed: true,
            statusName: "Done",
            statusCategory: "completed",
            dueDate: "2026-12-15",
          },
          taskId: "tsk_live_2",
        }),
      }),
    );
    expect(compactHtml).toContain('data-task-display="compact"');
    expect(compactHtml).toContain('data-task-completed="true"');
    expect(compactHtml).toContain("rounded-full");
    expect(compactHtml).toContain("pointer-coarse:opacity-70");
    expect(compactHtml).toContain("[@media(hover:none)]:opacity-70");
    expect(compactHtml).not.toContain("2026-12-15");

    const missingHtml = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(InkadeTaskBlock, {
          fallbackTitle: "Restricted Finance Task",
          task: null,
          taskId: "tsk_missing_403",
        }),
      }),
    );
    expect(missingHtml).toContain('data-testid="inkade-task-fallback"');
    expect(missingHtml).toContain("Restricted Finance Task");
    expect(missingHtml).toContain("tsk_missing_403");
    expect(missingHtml).toContain("Task not found or no access");

    const invalidHtml = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(InkadeTaskBlock, { task: null, taskId: "" }),
      }),
    );
    expect(invalidHtml).toContain('data-testid="inkade-task-invalid"');

    const shadowIdHtml = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(InkadeTaskBlock, {
          fallbackTitle: "Legacy checklist shadow",
          onOpenTask: () => undefined,
          onToggleComplete: () => undefined,
          task: {
            id: "shadow_123",
            title: "Should never render",
          },
          taskId: "shadow_123",
        }),
      }),
    );
    expect(shadowIdHtml).toContain('data-testid="inkade-task-invalid"');
    expect(shadowIdHtml).not.toContain("Should never render");
    expect(shadowIdHtml).not.toContain("inkade-task-open-");

    const trashedHtml = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(InkadeTaskBlock, {
          fallbackTitle: "Safe doc embed title",
          onOpenTask: () => undefined,
          onToggleComplete: () => undefined,
          task: {
            id: "tsk_trashed_1",
            title: "Private trashed title",
            trashedAt: "2026-12-20T00:00:00.000Z",
          },
          taskId: "tsk_trashed_1",
        }),
      }),
    );
    expect(trashedHtml).toContain('data-testid="inkade-task-fallback"');
    expect(trashedHtml).toContain('data-task-state="missing"');
    expect(trashedHtml).toContain("Safe doc embed title");
    expect(trashedHtml).not.toContain("Private trashed title");
    expect(trashedHtml).not.toContain("inkade-task-open-");

    const mismatchedHtml = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(InkadeTaskBlock, {
          fallbackTitle: "Expected task",
          onOpenTask: () => undefined,
          task: {
            id: "tsk_other_999",
            title: "Unrelated private task",
          },
          taskId: "tsk_expected_1",
        }),
      }),
    );
    expect(mismatchedHtml).toContain('data-testid="inkade-task-fallback"');
    expect(mismatchedHtml).not.toContain("Unrelated private task");
    expect(mismatchedHtml).not.toContain("inkade-task-open-");
  });

  it("exposes Promote to Task in BubbleMenuControls and EditorContextMenu for checklist items", async () => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    const host = domEnv.document.createElement("div");
    domEnv.document.body.appendChild(host);

    const editor = new Editor({
      element: host,
      extensions: createArticleEditorExtensions({
        emptyDocPlaceholder: "Write...",
        focusedLinePlaceholder: "Slash...",
        getBindingById: () => undefined,
      }),
      content: "- [ ] Menu promoted task",
      contentType: "markdown",
    });

    try {
      editor.commands.setTextSelection(4);
      const promotedTitles: string[] = [];
      root = createRoot(domEnv.container);

      await act(async () => {
        root!.render(
          React.createElement(InkadeI18nProvider, {
            locale: "en-US",
            children: React.createElement(
              React.Fragment,
              null,
              React.createElement(BubbleMenuControls, {
                currentBlockLabel: "Task List",
                drawerKind: "closed",
                editor,
                editorState: {
                  blockLabelKey: "editor.taskList",
                  bold: false,
                  italic: false,
                  underline: false,
                  strike: false,
                  code: false,
                  link: false,
                  linkHref: "",
                  highlight: false,
                  taskItem: true,
                },
                onOpenAiMenu: () => undefined,
                onPromoteChecklistToTask: (title) => {
                  promotedTitles.push(title);
                  return Promise.resolve({ id: "tsk_bubble_1", title });
                },
                setDrawer: () => undefined,
              }),
              React.createElement(EditorContextMenu, {
                editor,
                menuState: {
                  x: 40,
                  y: 40,
                  href: null,
                  wikilinkTarget: null,
                  inTaskItem: true,
                },
                onClose: () => undefined,
                onPromoteChecklistToTask: (title) => {
                  promotedTitles.push(title);
                  return Promise.resolve({ id: "tsk_ctx_1", title });
                },
              }),
            ),
          }),
        );
        await Promise.resolve();
      });

      const bubbleBtn = domEnv.container.querySelector<HTMLButtonElement>(
        '[data-testid="bubble-promote-checklist-btn"]',
      );
      const ctxBtn = domEnv.container.querySelector<HTMLButtonElement>(
        '[data-testid="context-promote-checklist-btn"]',
      );
      expect(bubbleBtn).not.toBeNull();
      expect(ctxBtn).not.toBeNull();

      await act(async () => {
        bubbleBtn?.click();
        await flushEditorTasks();
      });

      expect(promotedTitles).toEqual(["Menu promoted task"]);
      expect(editor.getMarkdown()).toContain("id: tsk_bubble_1");
    } finally {
      editor.destroy();
    }
  });

  it("omits the display-mode toggle button in InkadeTaskNodeView when taskId is missing (M3 P0-3)", async () => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    root = createRoot(domEnv.container);

    await act(async () => {
      root!.render(
        React.createElement(InkadeI18nProvider, {
          locale: "en-US",
          children: React.createElement(ArticleEditor, {
            document: {
              id: asDocumentId("doc_task_invalid_nodeview"),
              kind: "article",
              title: "Legacy Doc",
              contentMarkdown: "```inkade-task\ntitle: Legacy broken task\n```\n\n```inkade-task\nid: tsk_valid_9\ntitle: Valid task\n```",
              version: 1,
            },
            onChangeMarkdown: () => undefined,
          }),
        }),
      );
      await flushEditorTasks();
    });

    const invalidNode = domEnv.container.querySelector('[data-testid="inkade-task-invalid"]');
    expect(invalidNode).not.toBeNull();
    expect(
      invalidNode?.querySelector('button[aria-label="Toggle task embed display mode"]'),
    ).toBeNull();
    expect(invalidNode?.querySelector('button[aria-label="Delete"]')).not.toBeNull();

    const validNode = domEnv.container.querySelector('[data-testid="inkade-task-fallback"]');
    expect(validNode).not.toBeNull();
    expect(
      validNode?.querySelector('button[aria-label="Toggle task embed display mode"]'),
    ).not.toBeNull();
  });
});
