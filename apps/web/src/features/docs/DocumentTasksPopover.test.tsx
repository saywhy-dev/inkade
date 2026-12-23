import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asLinkId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  type CreateTaskInput,
  type EntityLinkRecord,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { SyncEngineProvider } from "@inkade/client-runtime";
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
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { DocumentTasksPopover } from "./DocumentTasksPopover.tsx";
import { InlineDocumentMetaStrip } from "./InlineDocumentMetaStrip.tsx";

function makeLinkedDocTask(params: {
  readonly id: string;
  readonly title: string;
  readonly completedAt: string | null;
  readonly priority?: "p1" | "p2" | "p3" | "p4" | "none";
  readonly statusId?: WorkflowStateRecord["id"];
}): TaskRecord {
  return makeTestTask({
    id: asTaskId(params.id),
    title: params.title,
    completedAt: params.completedAt,
    priority: params.priority ?? "none",
    statusId: params.statusId ?? asWorkflowStateId(params.completedAt ? "wst_done" : "wst_todo"),
  });
}

function makeTaskDocLink(taskId: string, docId: string, spaceId: string): EntityLinkRecord {
  return {
    id: asLinkId(`lnk_${taskId}`),
    workspaceId: asWorkspaceId("ws_default"),
    srcType: "task",
    srcId: taskId,
    srcSpaceId: asSpaceId(spaceId),
    dstType: "document",
    dstId: docId,
    dstSpaceId: asSpaceId(spaceId),
    dstUnresolvedKey: null,
    relationKind: "derived_from",
    anchor: null,
    reanchorStatus: "anchored",
    version: 1,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
  };
}

function clickElement(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("DocumentTasksPopover (V2 TaskRecord + EntityLinkRecord)", () => {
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

  it("renders quick-add pill at 0 linked tasks when editable, and renders null when readOnly at 0 linked tasks", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({ id: asDocumentId("doc_zero_tasks") });
    const client = createTestInkadeClient();
    client.tasks.list = () => Promise.resolve([]);
    client.links.list = () => Promise.resolve([]);
    client.workflows.listStates = () => Promise.resolve([]);
    client.tags.list = () => Promise.resolve([]);

    rendered = await renderWithApp(<DocumentTasksPopover doc={doc} isReadOnly />, {
      container: harness.container,
      client,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(harness.container.querySelector('[data-testid="doc-meta-tasks-pill"]')).toBeNull();
    expect(harness.container.innerHTML).toBe("");
    await rendered.unmount();

    rendered = await renderWithApp(<DocumentTasksPopover doc={doc} isReadOnly={false} />, {
      container: harness.container,
      client,
    });
    const pill = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="doc-meta-tasks-pill"]'),
      { label: "empty mutable add-task trigger" },
    );
    expect(pill.textContent).toContain("Add task");
    expect(pill.textContent).not.toContain("0/0");
    expect(pill.getAttribute("data-variant")).toBe("ghost");
    clickElement(pill);
    const popover = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="doc-tasks-popover"]'),
      { label: "0-task quick-add popover" },
    );
    expect(popover.querySelector('[data-testid="doc-tasks-quick-add-input"]')).not.toBeNull();
  });

  it("displays done/total pill, toggles task completion, and quick-adds via Task + EntityLink", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_article_linked"),
      spaceId: asSpaceId("spc_research"),
      title: "Research Note",
    });

    const todoState = makeTestWorkflowState({ id: asWorkflowStateId("wst_todo"), category: "unstarted" });
    const doneState = makeTestWorkflowState({ id: asWorkflowStateId("wst_done"), name: "Done", category: "completed" });
    const doneTask = makeLinkedDocTask({
      id: "tsk_done_1",
      title: "Read paper section 2",
      completedAt: WEB_TEST_ISO,
      priority: "p2",
      statusId: doneState.id,
    });
    const openTask = makeLinkedDocTask({
      id: "tsk_open_2",
      title: "Follow up comment note",
      completedAt: null,
      priority: "p1",
      statusId: todoState.id,
    });
    const links: EntityLinkRecord[] = [
      makeTaskDocLink(doneTask.id, doc.id, doc.spaceId),
      makeTaskDocLink(openTask.id, doc.id, doc.spaceId),
    ];

    const completedCalls: Array<{ id: string; statusId?: string | undefined }> = [];
    const createdTasks: CreateTaskInput[] = [];
    const createdLinks: unknown[] = [];

    const client = createTestInkadeClient();
    client.tasks.list = () => Promise.resolve([doneTask, openTask]);
    client.links.list = (params) =>
      Promise.resolve(params?.dstId === doc.id ? links : []);
    client.workflows.listStates = () => Promise.resolve([todoState, doneState]);
    client.tags.list = () => Promise.resolve([]);
    client.tasks.complete = (taskId, completed) => {
      completedCalls.push({ id: taskId, statusId: completed ? doneState.id : todoState.id });
      return Promise.resolve({
        ...openTask,
        statusId: completed ? doneState.id : todoState.id,
        completedAt: completed ? WEB_TEST_ISO : null,
      });
    };
    client.tasks.create = (input) => {
      createdTasks.push(input);
      return Promise.resolve(
        makeTestTask({
          id: asTaskId("tsk_created_3"),
          title: input.title,
          spaceId: input.spaceId,
        }),
      );
    };
    client.links.create = (input) => {
      createdLinks.push(input);
      return Promise.resolve(makeTaskDocLink("tsk_created_3", doc.id, doc.spaceId));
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
      () => {
        const el = harness!.container.querySelector('[data-testid="doc-meta-tasks-pill"]');
        return el?.textContent?.includes("1/2") ? el : null;
      },
      { label: "doc meta tasks pill" },
    );
    expect(pill.textContent).toContain("1/2");

    clickElement(pill);

    const popover = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="doc-tasks-popover"]'),
      { label: "document tasks popover" },
    );
    expect(popover.textContent).toContain("Read paper section 2");
    expect(popover.textContent).toContain("Follow up comment note");
    expect(popover.textContent).toContain("P1");

    const openRowCheckbox = popover.querySelector(
      '[data-testid="doc-linked-task-row-tsk_open_2"] [role="checkbox"]',
    );
    clickElement(openRowCheckbox);

    await waitForCondition(() => completedCalls.length === 1, { label: "task complete update call" });
    expect(completedCalls[0]?.id).toBe("tsk_open_2");

    const inputEl = popover.querySelector<HTMLInputElement>(
      '[data-testid="doc-tasks-quick-add-input"]',
    );
    if (!inputEl) throw new Error("Expected quick-add input");
    expect(inputEl.getAttribute("placeholder")).toBe("Add linked task (#tag / !p1)…");
    expect(inputEl.getAttribute("placeholder")).not.toContain("Add todo to Today");
    const composerForm = inputEl.closest("form");
    expect(composerForm?.className).toContain("rounded-md");
    const fieldGroup = inputEl.closest('[data-control-family="field"][data-control="true"]');
    expect(fieldGroup?.getAttribute("data-size")).toBe("xs");
    act(() => {
      const valueDescriptor = Object.getOwnPropertyDescriptor(
        harness!.window.HTMLInputElement.prototype,
        "value",
      );
      valueDescriptor?.set?.call(
        inputEl,
        "Review appendix !p1 #docs 45m",
      );
      inputEl.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
    });
    const formEl = inputEl.closest("form");
    if (!formEl) throw new Error("Expected quick-add form");
    act(() => {
      formEl.dispatchEvent(new harness!.window.Event("submit", { bubbles: true, cancelable: true }));
    });

    await waitForCondition(() => createdTasks.length === 1 && createdLinks.length === 1, {
      label: "task + entity_link create call",
    });
    expect(createdTasks[0]).toMatchObject({
      title: "Review appendix",
      priority: "p1",
      tags: ["docs"],
      durationMin: 45,
      parseQuickSyntax: false,
      spaceId: doc.spaceId,
    });
    expect(createdLinks[0]).toMatchObject({
      srcType: "task",
      srcId: "tsk_created_3",
      dstType: "document",
      dstId: doc.id,
      relationKind: "derived_from",
    });
  });

  it("queues offline task completion and promoteChecklistWithLink into SyncEngine outbox without network calls", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const replicaStore = new MemoryReplicaStore("ns_doc_tasks_offline_v2");
    const outboxStore = new MemoryOutboxStore("ns_doc_tasks_offline_v2");
    const engine = new SyncEngine({
      namespace: "ns_doc_tasks_offline_v2",
      replicaStore,
      outboxStore,
      transport: createSdkSyncTransport(createTestInkadeClient()),
      initialOnline: false,
      localDebounceMs: 250,
    });

    const doc = makeTestDoc({
      id: asDocumentId("doc_md_linked"),
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Spec",
    });
    const todoState = makeTestWorkflowState({ id: asWorkflowStateId("wst_todo"), category: "unstarted" });
    const doneState = makeTestWorkflowState({ id: asWorkflowStateId("wst_done"), name: "Done", category: "completed" });
    const openTask = makeLinkedDocTask({
      id: "tsk_offline_1",
      title: "Check offline toggle",
      completedAt: null,
      statusId: todoState.id,
    });
    const link = makeTaskDocLink(openTask.id, doc.id, doc.spaceId);

    await replicaStore.applyEntriesMonotonic([
      {
        key: `workflow_state:${todoState.id}`,
        entityType: "workflow_state",
        entityId: todoState.id,
        spaceId: doc.spaceId,
        scopeRootType: "workspace",
        scopeRootId: doc.workspaceId,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        syncSeq: 1,
        data: todoState,
      },
      {
        key: `workflow_state:${doneState.id}`,
        entityType: "workflow_state",
        entityId: doneState.id,
        spaceId: doc.spaceId,
        scopeRootType: "workspace",
        scopeRootId: doc.workspaceId,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        syncSeq: 2,
        data: doneState,
      },
      {
        key: `document:${doc.id}`,
        entityType: "document",
        entityId: doc.id,
        spaceId: doc.spaceId,
        scopeRootType: "document",
        scopeRootId: doc.id,
        version: doc.version,
        updatedAt: doc.updatedAt,
        syncSeq: 3,
        data: doc,
      },
      {
        key: `task:${openTask.id}`,
        entityType: "task",
        entityId: openTask.id,
        spaceId: doc.spaceId,
        scopeRootType: "space",
        scopeRootId: doc.spaceId,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        syncSeq: 4,
        data: openTask,
      },
      {
        key: `entity_link:${link.id}`,
        entityType: "entity_link",
        entityId: link.id,
        spaceId: doc.spaceId,
        scopeRootType: "task",
        scopeRootId: openTask.id,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        syncSeq: 5,
        data: link,
      },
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
    queryClient.setQueryData(
      inkadeQueryKeys.tasks({ includeCompleted: true, limit: 200 }),
      [openTask],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.entityLinks({ dstType: "document", dstId: doc.id }),
      [link],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.entityLinks({ srcType: "document", srcId: doc.id }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.workflowStates({}), [todoState, doneState]);

    rendered = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <DocumentTasksPopover doc={doc} isReadOnly={false} />
      </SyncEngineProvider>,
      { container: harness.container, client: offlineClient, queryClient },
    );

    const pill = await waitForCondition(
      () => {
        const el = harness!.container.querySelector('[data-testid="doc-meta-tasks-pill"]');
        return el?.textContent?.includes("0/1") ? el : null;
      },
      { label: "offline tasks pill" },
    );
    expect(pill.textContent).toContain("0/1");
    clickElement(pill);

    const popover = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="doc-tasks-popover"]'),
      { label: "offline popover" },
    );

    clickElement(popover.querySelector(`[data-testid="doc-linked-task-row-${openTask.id}"] [role="checkbox"]`));
    await waitForCondition(async () => (await outboxStore.listMutations()).length === 1, {
      label: "task completion queued offline",
    });

    const inputEl = popover.querySelector<HTMLInputElement>('[data-testid="doc-tasks-quick-add-input"]');
    if (!inputEl) throw new Error("Expected quick-add input");
    act(() => {
      const valueDescriptor = Object.getOwnPropertyDescriptor(
        harness!.window.HTMLInputElement.prototype,
        "value",
      );
      valueDescriptor?.set?.call(inputEl, "Offline linked task");
      inputEl.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
    });
    act(() => {
      inputEl.closest("form")?.dispatchEvent(new harness!.window.Event("submit", { bubbles: true, cancelable: true }));
    });

    await waitForCondition(async () => (await outboxStore.listMutations()).length === 3, {
      label: "object.upsert + relation.mutate group queued offline",
    });
    const muts = await outboxStore.listMutations();
    expect(muts.map((m) => m.op.op)).toEqual(["object.patch", "object.upsert", "relation.mutate"]);
    expect(networkCalls).toBe(0);
  });

  it("includes linked tasks from other spaces without filtering tasks by doc.spaceId", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_cross_space_tasks"),
      spaceId: asSpaceId("spc_research"),
    });
    const otherSpaceTask = makeTestTask({
      id: asTaskId("tsk_other_space_1"),
      spaceId: asSpaceId("spc_work"),
      title: "Cross-space follow-up",
      completedAt: null,
      statusId: asWorkflowStateId("wst_todo"),
    });
    const link: EntityLinkRecord = makeTaskDocLink(otherSpaceTask.id, doc.id, asSpaceId("spc_work"));

    let queriedParams: unknown = null;
    const client = createTestInkadeClient();
    client.tasks.list = (params) => {
      queriedParams = params ?? {};
      return Promise.resolve([otherSpaceTask]);
    };
    client.links.list = (params) => Promise.resolve(params?.dstId === doc.id ? [link] : []);
    client.workflows.listStates = () =>
      Promise.resolve([makeTestWorkflowState({ id: otherSpaceTask.statusId, category: "unstarted" })]);

    rendered = await renderWithApp(<DocumentTasksPopover doc={doc} isReadOnly={false} />, {
      container: harness.container,
      client,
    });

    const pill = await waitForCondition(
      () => {
        const el = harness!.container.querySelector('[data-testid="doc-meta-tasks-pill"]');
        return el?.textContent?.includes("0/1") ? el : null;
      },
      { label: "cross-space linked task pill" },
    );
    expect(pill.textContent).toContain("0/1");
    expect((queriedParams as { spaceId?: string } | null)?.spaceId).toBeUndefined();
    clickElement(pill);
    const popover = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="doc-tasks-popover"]'),
      { label: "cross-space popover" },
    );
    expect(popover.textContent).toContain("Cross-space follow-up");
  });

  it("closes the popover and opens QuickCapture with linkedDocumentId when clicking expand", async () => {
    const { useWorkspaceShellStore } = await import("../shell/workspace-shell-store.ts");
    useWorkspaceShellStore.getState().setQuickCaptureOpen(false);
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_expand_source"),
      spaceId: asSpaceId("spc_expand"),
    });
    const client = createTestInkadeClient();
    client.tasks.list = () => Promise.resolve([]);
    client.links.list = () => Promise.resolve([]);
    client.workflows.listStates = () => Promise.resolve([]);

    rendered = await renderWithApp(<DocumentTasksPopover doc={doc} isReadOnly={false} />, {
      container: harness.container,
      client,
    });
    const pill = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="doc-meta-tasks-pill"]'),
      { label: "doc tasks trigger" },
    );
    clickElement(pill);
    const popover = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLElement>('[data-testid="doc-tasks-popover"]'),
      { label: "doc tasks popover open" },
    );
    const inputEl = popover.querySelector<HTMLInputElement>('[data-testid="doc-tasks-quick-add-input"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(harness!.window.HTMLInputElement.prototype, "value")?.set?.call(
        inputEl,
        "Expand me !p1",
      );
      inputEl.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
    });
    clickElement(popover.querySelector('[data-testid="task-composer-expand-btn"]'));

    await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="doc-tasks-popover"]') === null,
      { label: "doc tasks popover closed before opening QuickCapture" },
    );
    const shell = useWorkspaceShellStore.getState();
    expect(shell.quickCaptureOpen).toBe(true);
    expect(shell.quickCapturePrefill).toMatchObject({
      intent: "task",
      destination: "space",
      spaceId: doc.spaceId,
      linkedDocumentId: doc.id,
      priority: "p1",
      title: "Expand me !p1",
    });
    shell.setQuickCaptureOpen(false);
  });
});
