import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  asSpaceId,
  type CreateTaskInput,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { DocumentTasksPopover } from "./DocumentTasksPopover.tsx";
import { InlineDocumentMetaStrip } from "./InlineDocumentMetaStrip.tsx";

function makeLinkedTask(params: {
  readonly id: string;
  readonly title: string;
  readonly checked: boolean;
  readonly priority?: "p1" | "p2" | "p3" | "p4" | null;
  readonly sourceDocId?: string | null;
  readonly sourceHighlightId?: string | null;
}): WorkspaceTaskItem {
  const node = makeTestNode({
    id: asOutlineNodeId(params.id),
    documentId: asDocumentId("doc_daily_host"),
    contentMarkdown: params.title,
    contentText: params.title,
    checked: params.checked,
    priority: params.priority ?? null,
    ...(params.sourceDocId ? { sourceDocId: asDocumentId(params.sourceDocId) } : {}),
    ...(params.sourceHighlightId
      ? { sourceHighlightId: asHighlightId(params.sourceHighlightId) }
      : {}),
  });
  return {
    sourceEngine: "outline",
    taskId: node.id,
    node,
    document: {
      id: asDocumentId("doc_daily_host"),
      title: "Today's Daily",
      kind: "outline",
      spaceId: asSpaceId("spc_research"),
      dailyDate: "2026-12-11",
      tags: [],
    },
    bindings: [],
  };
}

function clickElement(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("DocumentTasksPopover", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("renders null safely without InkadeSdkProvider or QueryClientProvider", () => {
    const doc = makeTestDoc({ id: asDocumentId("doc_standalone_1") });
    const html = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <DocumentTasksPopover doc={doc} isReadOnly={false} />
      </InkadeI18nProvider>,
    );
    expect(html).toBe("");
  });

  it("renders null (0px) when tasks list is empty", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({ id: asDocumentId("doc_zero_tasks") });
    const client = createTestInkadeClient();
    client.tasks.list = () => Promise.resolve([]);
    client.tasks.listPage = () => Promise.resolve({ tasks: [], total: 0, hasMore: false });
    client.tags.list = () => Promise.resolve([]);

    rendered = await renderWithApp(<DocumentTasksPopover doc={doc} isReadOnly={false} />, {
      container: harness.container,
      client,
    });

    await act(async () => {
      await Promise.resolve();
    });
    expect(harness.container.querySelector('[data-testid="doc-meta-tasks-pill"]')).toBeNull();
    expect(harness.container.innerHTML).toBe("");
  });

  it("displays done/total pill, toggles task completion, and quick-adds with sourceDocId", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_article_linked"),
      spaceId: asSpaceId("spc_research"),
      title: "Research Note",
    });

    const initialTasks: WorkspaceTaskItem[] = [
      makeLinkedTask({
        id: "nod_done_1",
        title: "Read paper section 2",
        checked: true,
        priority: "p2",
      }),
      makeLinkedTask({
        id: "nod_open_2",
        title: "Follow up highlight note",
        checked: false,
        priority: "p1",
        sourceDocId: doc.id,
        sourceHighlightId: "hl_source_1",
      }),
    ];

    const updatedCalls: Array<{ id: string; checked?: boolean | undefined }> = [];
    const createdCalls: CreateTaskInput[] = [];

    const client = createTestInkadeClient();
    client.tasks.list = () => Promise.resolve(initialTasks);
    client.tasks.listPage = () =>
      Promise.resolve({ tasks: initialTasks, total: initialTasks.length, hasMore: false });
    client.tags.list = () => Promise.resolve([]);
    client.tasks.update = (taskId, input) => {
      updatedCalls.push({ id: taskId, checked: input.checked });
      return Promise.resolve({
        node: makeTestNode({ id: asOutlineNodeId(taskId), checked: Boolean(input.checked) }),
      });
    };
    client.tasks.create = (input) => {
      createdCalls.push(input);
      return Promise.resolve({
        node: makeTestNode({
          id: asOutlineNodeId("nod_created_3"),
          contentMarkdown: input.title ?? "",
          contentText: input.title ?? "",
          checked: false,
          sourceDocId: doc.id,
        }),
        document: doc,
      });
    };

    const space = makeTestSpace({ id: doc.spaceId });
    rendered = await renderWithApp(
      <InlineDocumentMetaStrip
        activeSpaces={[space]}
        doc={doc}
        isReadOnly={false}
        onChangeSpace={() => undefined}
        onUpdateTags={() => undefined}
        spaceSchemaFields={[]}
      />,
      { container: harness.container, client },
    );

    const pill = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="doc-meta-tasks-pill"]'),
      { label: "doc meta tasks pill" },
    );
    expect(pill.textContent).toContain("1/2");

    clickElement(pill);

    const popover = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="doc-tasks-popover"]'),
      { label: "document tasks popover" },
    );
    expect(popover.textContent).toContain("Read paper section 2");
    expect(popover.textContent).toContain("Follow up highlight note");
    expect(popover.textContent).toContain("P1");

    const openRowCheckbox = popover.querySelector(
      '[data-testid="doc-linked-task-row-nod_open_2"] [role="checkbox"]',
    );
    clickElement(openRowCheckbox);

    await waitForCondition(() => updatedCalls.length === 1, { label: "task update call" });
    expect(updatedCalls[0]).toEqual({ id: "nod_open_2", checked: true });

    const inputEl = popover.querySelector<HTMLInputElement>(
      '[data-testid="doc-tasks-quick-add-input"]',
    );
    if (!inputEl) throw new Error("Expected quick-add input");
    act(() => {
      const valueDescriptor = Object.getOwnPropertyDescriptor(
        harness!.window.HTMLInputElement.prototype,
        "value",
      );
      valueDescriptor?.set?.call(inputEl, "Review appendix");
      inputEl.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
    });
    const formEl = inputEl.closest("form");
    if (!formEl) throw new Error("Expected quick-add form");
    act(() => {
      formEl.dispatchEvent(new harness!.window.Event("submit", { bubbles: true, cancelable: true }));
    });

    await waitForCondition(() => createdCalls.length === 1, { label: "task create call" });
    expect(createdCalls[0]).toMatchObject({
      title: "Review appendix",
      spaceId: doc.spaceId,
      sourceDocId: doc.id,
    });
  });
});
