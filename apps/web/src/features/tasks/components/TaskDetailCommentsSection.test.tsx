import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asBridgeSessionId,
  asDocumentId,
  asEntityCommentId,
  asThreadBindingId,
  type AdeThreadBinding,
  type BridgeSessionRecord,
  type EntityCommentRecord,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestComment,
  makeTestTask,
} from "../../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../../test-utils/render-with-app.tsx";
import { TaskDetailCommentsSection } from "./TaskDetailCommentsSection.tsx";

describe("TaskDetailCommentsSection unified @agent mentions & idle guard", () => {
  let harness: WebDomHarness | null = null;
  let handle: RenderedAppHandle | null = null;

  afterEach(async () => {
    await handle?.unmount();
    handle = null;
    harness?.cleanup();
    harness = null;
  });

  it("shows neutral placeholder when no active session/bridge exists, supports @agent mention, and auto-clears stale mentionBindingId", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const task = makeTestTask({ id: asDocumentId("tsk_cmt_1") as unknown as ReturnType<typeof makeTestTask>["id"] });
    const runningBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_tsk_run_1"),
      target: { entityType: "task", entityId: task.id },
      adeKind: "codex",
      title: "Codex Worker",
      status: "running",
    });
    const completedBinding: AdeThreadBinding = {
      ...runningBinding,
      status: "completed",
      releasedAt: "2026-12-01T01:00:00.000Z",
    };

    const createdInputs: Array<Record<string, unknown>> = [];
    const dispatchedIds: string[] = [];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/send-to-agent")) {
        dispatchedIds.push(url);
        return Promise.resolve(
          new Response(
            JSON.stringify({ comment: makeTestComment({ id: asEntityCommentId("cmt_tsk_1") }) }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/v1/comments") && init?.method === "POST") {
        const rawBody: unknown =
          typeof init.body === "string" ? JSON.parse(init.body) : {};
        const body =
          typeof rawBody === "object" && rawBody !== null
            ? (rawBody as Readonly<Record<string, unknown>>)
            : {};
        createdInputs.push(body);
        const created: EntityCommentRecord = makeTestComment({
          id: asEntityCommentId("cmt_tsk_new"),
          targetType: "task",
          targetId: task.id,
          bodyMarkdown: typeof body.bodyMarkdown === "string" ? body.bodyMarkdown : "",
          bindingId:
            typeof body.bindingId === "string" ? asThreadBindingId(body.bindingId) : null,
        });
        return Promise.resolve(
          new Response(JSON.stringify({ comment: created }), {
            status: 201,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ comments: [], sessions: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.entityComments({ targetType: "task", targetId: task.id }), []);
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);

    handle = await renderWithApp(
      <TaskDetailCommentsSection bindings={[]} readonly={false} task={task} />,
      { container: dom.container, client, queryClient },
    );

    const pm = await waitForCondition(
      () => dom.container.querySelector<HTMLElement>('[data-testid="task-comment-input"] .ProseMirror'),
      { label: "task comment rich composer mounted" },
    );
    const expectedNeutralPlaceholder =
      "commentNeutralPlaceholder" in enUS.tasks
        ? String((enUS.tasks as Readonly<Record<string, unknown>>).commentNeutralPlaceholder)
        : "tasks.commentNeutralPlaceholder";
    expect(pm.getAttribute("aria-label")).toBe(expectedNeutralPlaceholder);
    expect(pm.getAttribute("aria-label")).not.toBe(enUS.tasks.commentPlaceholder);

    // Active binding without any online bridge consumer stays neutral and hides @agent trigger
    await handle.rerender(
      <TaskDetailCommentsSection bindings={[runningBinding]} readonly={false} task={task} />,
    );
    expect(pm.getAttribute("aria-label")).toBe(expectedNeutralPlaceholder);
    expect(dom.container.querySelector('[data-testid="task-comment-mention-trigger"]')).toBeNull();
    expect(dom.container.querySelector('[data-testid="task-comment-mention-select"]')).toBeNull();

    // Matching online bridge consumer flips placeholder to Agent copy & enables @agent mention menu
    const matchingBridge: BridgeSessionRecord = {
      id: asBridgeSessionId("brs_task_cmt_1"),
      workspaceId: task.workspaceId,
      harnessName: "codex",
      adeKind: runningBinding.adeKind,
      externalThreadId: runningBinding.externalThreadId,
      workspacePath: "/repo",
      pid: 1234,
      capabilities: { hookDialect: "claude-code" },
      status: "online",
      lastSeenAt: "2026-12-01T00:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    act(() => {
      queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), [matchingBridge]);
    });
    await waitForCondition(() => pm.getAttribute("aria-label") === enUS.tasks.commentPlaceholder, {
      label: "task comment placeholder flips to Agent prompt",
    });
    const triggerBtn = dom.container.querySelector<HTMLButtonElement>(
      '[data-testid="task-comment-mention-trigger"]',
    );
    expect(triggerBtn).not.toBeNull();
    expect(triggerBtn?.textContent?.trim()).toBe("Agent");

    await act(async () => {
      const pasteEvent = new dom.window.Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(pasteEvent, "clipboardData", {
        configurable: true,
        value: { files: [], getData: (type: string) => (type === "text/plain" ? "Please handle @codex" : "") },
      });
      pm.dispatchEvent(pasteEvent);
      await Promise.resolve();
    });
    const option = await waitForCondition(
      () => dom.container.querySelector<HTMLButtonElement>(`[data-testid="marginalia-agent-mention-option-${runningBinding.id}"]`),
      { label: "@codex menu shown in task comments" },
    );
    act(() => {
      option.click();
    });
    expect(dom.container.querySelector('[data-testid="marginalia-selected-agent-mention"]')).not.toBeNull();

    // Binding expires/completes before user clicks Submit -> selected mention auto-clears and is NOT sent
    await handle.rerender(
      <TaskDetailCommentsSection bindings={[completedBinding]} readonly={false} task={task} />,
    );
    await waitForCondition(
      () => dom.container.querySelector('[data-testid="marginalia-selected-agent-mention"]') === null,
      { label: "stale task mentionBindingId auto-cleared" },
    );

    const submitBtn = dom.container.querySelector<HTMLButtonElement>('[data-testid="task-comment-submit-btn"]');
    act(() => {
      submitBtn?.click();
    });
    await waitForCondition(() => createdInputs.length === 1, { label: "task comment submitted" });
    expect(createdInputs[0]?.bindingId ?? null).toBeNull();
    expect(dispatchedIds).toHaveLength(0);
  });

  it("ignores Enter during CJK IME composition (isComposing or keyCode 229) without submitting", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const task = makeTestTask({ id: asDocumentId("tsk_cmt_ime") as unknown as ReturnType<typeof makeTestTask>["id"] });
    const createdInputs: Array<Record<string, unknown>> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/comments") && init?.method === "POST") {
        createdInputs.push({ url });
        return Promise.resolve(
          new Response(JSON.stringify({ comment: makeTestComment({ id: asEntityCommentId("cmt_ime") }) }), {
            status: 201,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ comments: [], sessions: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.entityComments({ targetType: "task", targetId: task.id }), []);
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);

    handle = await renderWithApp(
      <TaskDetailCommentsSection bindings={[]} readonly={false} task={task} />,
      { container: dom.container, client, queryClient },
    );
    const pm = await waitForCondition(
      () => dom.container.querySelector<HTMLElement>('[data-testid="task-comment-input"] .ProseMirror'),
      { label: "task comment rich composer mounted for IME" },
    );
    await act(async () => {
      const pasteEvent = new dom.window.Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(pasteEvent, "clipboardData", {
        configurable: true,
        value: { files: [], getData: (type: string) => (type === "text/plain" ? "nihao" : "") },
      });
      pm.dispatchEvent(pasteEvent);
      await Promise.resolve();
    });

    const composingEvent = new dom.window.KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    const safari229Event = new dom.window.KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: false,
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      pm.dispatchEvent(composingEvent);
      pm.dispatchEvent(safari229Event);
    });
    expect(createdInputs).toHaveLength(0);

    const normalEnterEvent = new dom.window.KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: false,
      keyCode: 13,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      pm.dispatchEvent(normalEnterEvent);
    });
    expect(normalEnterEvent.defaultPrevented).toBe(true);
    await waitForCondition(() => createdInputs.length === 1, { label: "normal Enter submitted comment" });
  });
});
