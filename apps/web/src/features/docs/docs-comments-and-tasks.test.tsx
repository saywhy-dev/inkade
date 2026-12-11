import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asLinkId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  type CreateTaskInput,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type TaskRecord,
  type WorkflowStateRecord,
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
import { Tabs } from "@inkade/ui";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestComment,
  makeTestDoc,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import { BacklinksPanel } from "./BacklinksPanel.tsx";
import { DocumentTasksPopover } from "./DocumentTasksPopover.tsx";
import { InspectorAnnotationsTab } from "./inspector/InspectorAnnotationsTab.tsx";
import { useInspectorAnnotationsData } from "./inspector/useInspectorAnnotationsData.ts";
import {
  partitionEntityComments,
  useDocumentSecondaryQueries,
} from "./useDocumentSecondaryQueries.ts";

function clickElement(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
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

describe("Docs V2 (EntityCommentRecord, EntityLinkRecord, TaskRecord + promoteChecklistWithLink)", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("partitions EntityCommentRecord threads into roots and chronological replies and renders V2 BacklinksPanel", async () => {
    const root = makeTestComment({ id: asEntityCommentId("cmt_root"), parentId: null });
    const reply2 = makeTestComment({
      id: asEntityCommentId("cmt_r2"),
      parentId: root.id,
      anchorKind: "entity",
      anchor: null,
      createdAt: "2026-12-01T00:02:00.000Z",
    });
    const reply1 = makeTestComment({
      id: asEntityCommentId("cmt_r1"),
      parentId: root.id,
      anchorKind: "entity",
      anchor: null,
      createdAt: "2026-12-01T00:01:00.000Z",
    });
    const deleted = makeTestComment({
      id: asEntityCommentId("cmt_del"),
      deletedAt: WEB_TEST_ISO,
    });

    const partitioned = partitionEntityComments([root, reply2, reply1, deleted]);
    expect(partitioned.activeComments.map((c) => c.id)).toEqual([root.id]);
    expect(partitioned.repliesByCommentId[root.id]?.map((r) => r.id)).toEqual([reply1.id, reply2.id]);

    harness = installWebDomHarness({ locale: "en-US" });
    const srcDoc = makeTestDoc({ id: asDocumentId("doc_src_1"), title: "Source Note" });
    const links: EntityLinkRecord[] = [
      {
        id: asLinkId("lnk_wiki_1"),
        workspaceId: asWorkspaceId("ws_default"),
        srcType: "document",
        srcId: srcDoc.id,
        srcSpaceId: srcDoc.spaceId,
        dstType: "document",
        dstId: "doc_target_1",
        dstSpaceId: srcDoc.spaceId,
        dstUnresolvedKey: null,
        relationKind: "wikilink",
        anchor: { anchorText: "Target", contextSnippet: "See [[Target]]", nodeId: null },
        reanchorStatus: "anchored",
        version: 1,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      },
    ];
    const navigated: string[] = [];
    rendered = await renderWithApp(
      <BacklinksPanel
        links={links}
        onNavigate={(docId) => navigated.push(docId)}
        sourceDocuments={[srcDoc]}
      />,
      { container: harness.container },
    );

    expect(harness.container.textContent).toContain("Source Note");
    expect(harness.container.textContent).toContain("See Target");
    clickElement(harness.container.querySelector("button"));
    expect(navigated).toEqual([srcDoc.id]);
  });

  it("renders DocumentTasksPopover for V2 linked TaskRecord items, toggles completion, and quick-adds via Task + EntityLink", async () => {
    const standaloneDoc = makeTestDoc({ id: asDocumentId("doc_standalone") });
    expect(
      renderToStaticMarkup(
        <InkadeI18nProvider locale="en-US">
          <DocumentTasksPopover doc={standaloneDoc} isReadOnly={false} />
        </InkadeI18nProvider>,
      ),
    ).toBe("");

    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({ id: asDocumentId("doc_tasks_v2"), spaceId: asSpaceId("spc_research") });
    const todoState: WorkflowStateRecord = makeTestWorkflowState({ id: asWorkflowStateId("wfs_todo"), category: "unstarted" });
    const doneState: WorkflowStateRecord = makeTestWorkflowState({ id: asWorkflowStateId("wfs_done"), name: "Done", category: "completed" });
    const doneTask: TaskRecord = makeTestTask({ id: asTaskId("tsk_done"), title: "Done item", completedAt: WEB_TEST_ISO, statusId: doneState.id });
    const openTask: TaskRecord = makeTestTask({ id: asTaskId("tsk_open"), title: "Open item", completedAt: null, priority: "p1", statusId: todoState.id });
    const links = [makeTaskDocLink(doneTask.id, doc.id, doc.spaceId), makeTaskDocLink(openTask.id, doc.id, doc.spaceId)];

    const updatedCalls: string[] = [];
    const createdTasks: CreateTaskInput[] = [];
    const createdLinks: unknown[] = [];

    const client = createTestInkadeClient();
    client.tasks.list = () => Promise.resolve([doneTask, openTask]);
    client.links.list = (p) => Promise.resolve(p?.dstId === doc.id ? links : []);
    client.workflows.listStates = () => Promise.resolve([todoState, doneState]);
    client.tasks.complete = (id) => {
      updatedCalls.push(id);
      return Promise.resolve({ ...openTask, statusId: doneState.id, completedAt: WEB_TEST_ISO });
    };
    client.tasks.create = (input) => {
      createdTasks.push(input);
      return Promise.resolve(makeTestTask({ id: asTaskId("tsk_new_linked"), title: input.title }));
    };
    client.links.create = (input) => {
      createdLinks.push(input);
      return Promise.resolve(makeTaskDocLink("tsk_new_linked", doc.id, doc.spaceId));
    };

    rendered = await renderWithApp(<DocumentTasksPopover doc={doc} isReadOnly={false} />, {
      container: harness.container,
      client,
    });

    const pill = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="doc-meta-tasks-pill"]'),
      { label: "doc tasks pill rendered" },
    );
    expect(pill.textContent).toContain("1/2");
    clickElement(pill);

    const popover = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="doc-tasks-popover"]'),
      { label: "doc tasks popover opened" },
    );
    clickElement(popover.querySelector('[data-testid="doc-linked-task-row-tsk_open"] [role="checkbox"]'));
    await waitForCondition(() => updatedCalls.length === 1, { label: "task completed" });
    expect(updatedCalls).toEqual(["tsk_open"]);

    const inputEl = popover.querySelector<HTMLInputElement>('[data-testid="doc-tasks-quick-add-input"]');
    if (!inputEl) throw new Error("Expected quick-add input");
    act(() => {
      const desc = Object.getOwnPropertyDescriptor(harness!.window.HTMLInputElement.prototype, "value");
      desc?.set?.call(inputEl, "Link V2 item");
      inputEl.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
    });
    act(() => {
      inputEl.closest("form")?.dispatchEvent(new harness!.window.Event("submit", { bubbles: true, cancelable: true }));
    });
    await waitForCondition(() => createdTasks.length === 1 && createdLinks.length === 1, {
      label: "task + entity_link created",
    });
    expect(createdLinks[0]).toMatchObject({ srcType: "task", srcId: "tsk_new_linked", dstType: "document", dstId: doc.id });
  });

  it("queues DocumentTasksPopover offline completion and promoteChecklistWithLink via SyncEngine without network calls", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const replicaStore = new MemoryReplicaStore("ns_docs_v2_offline");
    const outboxStore = new MemoryOutboxStore("ns_docs_v2_offline");
    const engine = new SyncEngine({
      namespace: "ns_docs_v2_offline",
      replicaStore,
      outboxStore,
      transport: createSdkSyncTransport(createTestInkadeClient()),
      initialOnline: false,
      localDebounceMs: 250,
    });
    const doc = makeTestDoc({ id: asDocumentId("doc_off_1"), spaceId: asSpaceId("spc_research") });
    const todoState = makeTestWorkflowState({ id: asWorkflowStateId("wfs_todo"), category: "unstarted" });
    const doneState = makeTestWorkflowState({ id: asWorkflowStateId("wfs_done"), name: "Done", category: "completed" });
    const openTask = makeTestTask({ id: asTaskId("tsk_off_1"), title: "Offline doc task", statusId: todoState.id });
    const link = makeTaskDocLink(openTask.id, doc.id, doc.spaceId);

    await replicaStore.applyEntriesMonotonic([
      { key: `workflow_state:${todoState.id}`, entityType: "workflow_state", entityId: todoState.id, spaceId: doc.spaceId, scopeRootType: "workspace", scopeRootId: doc.workspaceId, version: 1, updatedAt: WEB_TEST_ISO, syncSeq: 1, data: todoState },
      { key: `workflow_state:${doneState.id}`, entityType: "workflow_state", entityId: doneState.id, spaceId: doc.spaceId, scopeRootType: "workspace", scopeRootId: doc.workspaceId, version: 1, updatedAt: WEB_TEST_ISO, syncSeq: 2, data: doneState },
      { key: `document:${doc.id}`, entityType: "document", entityId: doc.id, spaceId: doc.spaceId, scopeRootType: "document", scopeRootId: doc.id, version: doc.version, updatedAt: doc.updatedAt, syncSeq: 3, data: doc },
      { key: `task:${openTask.id}`, entityType: "task", entityId: openTask.id, spaceId: doc.spaceId, scopeRootType: "space", scopeRootId: doc.spaceId, version: 1, updatedAt: WEB_TEST_ISO, syncSeq: 4, data: openTask },
      { key: `entity_link:${link.id}`, entityType: "entity_link", entityId: link.id, spaceId: doc.spaceId, scopeRootType: "task", scopeRootId: openTask.id, version: 1, updatedAt: WEB_TEST_ISO, syncSeq: 5, data: link },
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
    queryClient.setQueryData(inkadeQueryKeys.tasks({ spaceId: doc.spaceId, includeCompleted: true, limit: 200 }), [openTask]);
    queryClient.setQueryData(inkadeQueryKeys.entityLinks({ dstType: "document", dstId: doc.id }), [link]);
    queryClient.setQueryData(inkadeQueryKeys.entityLinks({ srcType: "document", srcId: doc.id }), []);
    queryClient.setQueryData(inkadeQueryKeys.workflowStates({}), [todoState, doneState]);

    rendered = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <DocumentTasksPopover doc={doc} isReadOnly={false} />
      </SyncEngineProvider>,
      { container: harness.container, client: offlineClient, queryClient },
    );

    const pill = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="doc-meta-tasks-pill"]'),
      { label: "offline pill" },
    );
    clickElement(pill);
    const popover = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="doc-tasks-popover"]'),
      { label: "offline popover" },
    );
    clickElement(popover.querySelector(`[data-testid="doc-linked-task-row-${openTask.id}"] [role="checkbox"]`));
    await waitForCondition(async () => (await outboxStore.listMutations()).length === 1, {
      label: "offline task.update queued",
    });
    expect(networkCalls).toBe(0);
  });

  it("loads V2 EntityPropertySchema & EntityCommentRecord in useDocumentSecondaryQueries and creates entity discussion in InspectorAnnotationsTab", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({ id: asDocumentId("doc_annot_v2"), spaceId: asSpaceId("spc_research") });
    const schema: EntityPropertySchema = {
      id: asEntityPropertySchemaId("eps_doc_v2"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: doc.spaceId,
      entityType: "document",
      scopeType: "space",
      scopeId: doc.spaceId,
      fields: [{ key: "stage", label: "Stage", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
      schemaVersion: 1,
      updatedAt: WEB_TEST_ISO,
    };
    const comment: EntityCommentRecord = makeTestComment({
      id: asEntityCommentId("cmt_ent_1"),
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      anchor: null,
      bodyMarkdown: "Existing discussion",
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [makeTestSpace({ id: doc.spaceId })]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc]);
    queryClient.setQueryData(
      inkadeQueryKeys.propertySchemas({ entityType: "document", scopeType: "space", scopeId: doc.spaceId }),
      [schema],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: doc.id, limit: 200 }),
      [comment],
    );
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({ targetType: "document", targetId: doc.id }), []);
    queryClient.setQueryData(inkadeQueryKeys.attachments({ entityType: "document", entityId: doc.id }), []);
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);
    queryClient.setQueryData(inkadeQueryKeys.revisions(doc.id), []);
    queryClient.setQueryData(inkadeQueryKeys.templates(undefined), []);

    let createdInput: unknown = null;
    const client = createTestInkadeClient();
    client.comments.create = (input) => {
      createdInput = input;
      return Promise.resolve({ ...comment, id: asEntityCommentId("cmt_ent_2"), bodyMarkdown: input.bodyMarkdown ?? "" });
    };

    let secondaryRes!: ReturnType<typeof useDocumentSecondaryQueries>;
    function Probe() {
      secondaryRes = useDocumentSecondaryQueries({
        documentId: doc.id,
        today: "2026-12-01",
        isReadOnly: false,
        viewModeOverride: "read",
        showAgentDiff: false,
        shareOpen: false,
      });
      const annotations = useInspectorAnnotationsData({
        open: true,
        documentId: doc.id,
        spaceId: doc.spaceId,
        isReadOnly: false,
      });
      return (
        <Tabs defaultValue="annotations">
          <InspectorAnnotationsTab annotations={annotations} bindings={[]} doc={doc} isReadOnly={false} />
        </Tabs>
      );
    }

    rendered = await renderWithApp(<Probe />, { container: harness.container, client, queryClient });

    expect(secondaryRes.spaceSchemaFields.map((f) => f.key)).toEqual(["stage"]);
    expect(secondaryRes.activeComments.map((c) => c.id)).toEqual([comment.id]);
    expect(harness.container.textContent).toContain("Existing discussion");

    const textarea = harness.container.querySelector<HTMLTextAreaElement>('[data-testid="inspector-doc-discussion-form"] textarea');
    const postBtn = harness.container.querySelector<HTMLButtonElement>('[data-testid="inspector-post-discussion-btn"]');
    if (!textarea || !postBtn) throw new Error("Expected discussion form controls");
    act(() => {
      const desc = Object.getOwnPropertyDescriptor(harness!.window.HTMLTextAreaElement.prototype, "value");
      desc?.set?.call(textarea, "Follow up note");
      textarea.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
    });
    clickElement(postBtn);
    await waitForCondition(() => createdInput !== null, { label: "entity comment created" });
    expect(createdInput).toMatchObject({
      targetType: "document",
      targetId: doc.id,
      anchorKind: "entity",
      bodyMarkdown: "Follow up note",
    });
  });
});
