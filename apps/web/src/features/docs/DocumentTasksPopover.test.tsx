import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asDocumentTaskId,
  asHighlightId,
  asOutlineNodeId,
  asSpaceId,
  extractMarkdownTasks,
  type CreateTaskInput,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { SyncEngineProvider } from "@inkade/sdk/react";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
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
import { createTestQueryClient, renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { toastManager } from "@inkade/ui";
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

  it("queues offline markdown/outline task toggles into SyncEngine outbox and guards/routes quick-add offline", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const replicaStore = new MemoryReplicaStore("ns_doc_tasks_offline");
    const outboxStore = new MemoryOutboxStore("ns_doc_tasks_offline");
    const engine = new SyncEngine({
      namespace: "ns_doc_tasks_offline",
      replicaStore,
      outboxStore,
      transport: createSdkSyncTransport(createTestInkadeClient()),
      initialOnline: false,
      localDebounceMs: 250,
    });

    const mdMarkdown = "# Spec\n\n- [ ] Check offline toggle\n";
    const extracted = extractMarkdownTasks(mdMarkdown)[0]!;
    const mdDoc = makeTestDoc({
      id: asDocumentId("doc_md_linked"),
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Spec",
      contentMarkdown: mdMarkdown,
    });
    const outlineDoc = makeTestDoc({
      id: asDocumentId("doc_outline_linked"),
      spaceId: asSpaceId("spc_research"),
      kind: "outline",
      title: "Sprint Outline",
      contentMarkdown: "",
    });
    const mdTaskId = asDocumentTaskId(`tsk_${mdDoc.id}_${extracted.blockKey}`);
    const mdTask: WorkspaceTaskItem = {
      sourceEngine: "markdown",
      taskId: mdTaskId,
      blockKey: extracted.blockKey,
      lineIndex: extracted.lineIndex,
      node: makeTestNode({ id: asOutlineNodeId(mdTaskId), documentId: mdDoc.id, contentMarkdown: extracted.title, contentText: extracted.title, checked: false }),
      document: { id: mdDoc.id, title: mdDoc.title, kind: "article", spaceId: mdDoc.spaceId, dailyDate: null, tags: [] },
      bindings: [],
    };
    const baseOutlineTask = makeLinkedTask({ id: "nod_outline_1", title: "Outline linked todo", checked: false, sourceDocId: mdDoc.id });
    const outlineTask: WorkspaceTaskItem = {
      ...baseOutlineTask,
      node: { ...baseOutlineTask.node, documentId: outlineDoc.id },
      document: { ...baseOutlineTask.document, id: outlineDoc.id, title: outlineDoc.title },
    };

    await replicaStore.applyEntriesMonotonic([
      { key: `document:${mdDoc.id}`, entityType: "document", entityId: mdDoc.id, spaceId: mdDoc.spaceId, documentId: mdDoc.id, version: mdDoc.version, updatedAt: mdDoc.updatedAt, syncSeq: 1, data: mdDoc },
      { key: `document:${outlineDoc.id}`, entityType: "document", entityId: outlineDoc.id, spaceId: outlineDoc.spaceId, documentId: outlineDoc.id, version: outlineDoc.version, updatedAt: outlineDoc.updatedAt, syncSeq: 2, data: outlineDoc },
      { key: `outline_node:${outlineTask.node.id}`, entityType: "outline_node", entityId: outlineTask.node.id, spaceId: outlineDoc.spaceId, documentId: outlineDoc.id, version: null, updatedAt: outlineTask.node.updatedAt, syncSeq: 3, data: outlineTask.node },
    ]);

    let networkCalls = 0;
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:0",
      fetch: () => {
        networkCalls += 1;
        return Promise.reject(new TypeError("Failed to fetch"));
      },
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.tasks({ docId: mdDoc.id, status: "all", limit: 100 }), [mdTask, outlineTask]);

    const infoNotices: string[] = [];
    const origAddToast = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: { readonly title?: string; readonly type?: string }) => {
      if (opts.type === "info" && opts.title) infoNotices.push(opts.title);
      return origAddToast(opts as Parameters<typeof toastManager.add>[0]);
    }) as typeof toastManager.add;

    try {
      rendered = await renderWithApp(
        <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
          <DocumentTasksPopover doc={mdDoc} isReadOnly={false} />
        </SyncEngineProvider>,
        { container: harness.container, client: offlineClient, queryClient },
      );

      const pill = await waitForCondition(() => harness!.container.querySelector('[data-testid="doc-meta-tasks-pill"]'), { label: "offline tasks pill" });
      clickElement(pill);
      const popover = await waitForCondition(() => harness!.document.body.querySelector('[data-testid="doc-tasks-popover"]'), { label: "offline popover" });
      expect(popover.querySelector('[data-testid="doc-tasks-offline-hint"]')).not.toBeNull();

      clickElement(popover.querySelector(`[data-testid="doc-linked-task-row-${mdTask.node.id}"] [role="checkbox"]`));
      clickElement(popover.querySelector(`[data-testid="doc-linked-task-row-${outlineTask.node.id}"] [role="checkbox"]`));

      await waitForCondition(async () => (await outboxStore.listMutations()).length === 2, { label: "both markdown & outline toggles queued" });
      const formEl = popover.querySelector("form");
      act(() => {
        formEl?.dispatchEvent(new harness!.window.Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(infoNotices.length).toBeGreaterThan(0);

      queryClient.setQueryData(inkadeQueryKeys.tasks({ docId: outlineDoc.id, status: "all", limit: 100 }), [outlineTask]);
      await rendered.rerender(
        <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
          <DocumentTasksPopover doc={outlineDoc} isReadOnly={false} />
        </SyncEngineProvider>,
      );
      const outlineInput = await waitForCondition(() => harness!.document.body.querySelector<HTMLInputElement>('[data-testid="doc-tasks-quick-add-input"]'), { label: "outline quick-add input" });
      act(() => {
        Object.getOwnPropertyDescriptor(harness!.window.HTMLInputElement.prototype, "value")?.set?.call(outlineInput, "Offline outline task");
        outlineInput.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
      });
      act(() => {
        outlineInput.closest("form")?.dispatchEvent(new harness!.window.Event("submit", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(async () => (await outboxStore.listMutations()).length === 3, { label: "outline quick-add queued offline" });
      expect(networkCalls).toBe(0);
    } finally {
      toastManager.add = origAddToast;
    }
  });
});
