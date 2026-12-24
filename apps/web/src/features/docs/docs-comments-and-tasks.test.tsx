import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asLinkId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asWorkflowStateId,
  asWorkspaceId,
  type CreateTaskInput,
  type EntityCommentId,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { MarginaliaOverlay, type MarginaliaStatusFilter } from "@inkade/editor/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { SyncEngineProvider } from "@inkade/client-runtime";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
import { Tabs } from "@inkade/ui";
import { act, useState, type SetStateAction } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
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
import { DocumentInspectorPanel } from "./DocumentInspectorPanel.tsx";
import {
  DocumentAnnotationUiProvider,
  useDocumentAnnotationUiState,
} from "../shared/document-annotation-ui-context.tsx";
import {
  filterBindingsForDocument,
  filterBindingsForDocumentOutline,
} from "./document-marginalia-bridge.ts";
import { DocumentTasksPopover } from "./DocumentTasksPopover.tsx";
import { InspectorAnnotationsTab } from "./inspector/InspectorAnnotationsTab.tsx";
import { useInspectorAnnotationsData } from "./inspector/useInspectorAnnotationsData.ts";
import { useDocumentHighlightMutations } from "./useDocumentHighlightMutations.ts";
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

function setTextareaValue(harness: WebDomHarness, textarea: HTMLTextAreaElement, value: string): void {
  act(() => {
    const desc = Object.getOwnPropertyDescriptor(harness.window.HTMLTextAreaElement.prototype, "value");
    desc?.set?.call(textarea, value);
    textarea.dispatchEvent(new harness.window.Event("input", { bubbles: true }));
  });
}

function TestMarginaliaComposer({
  value,
  onChange,
  ariaLabel,
  placeholder,
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly ariaLabel?: string | undefined;
  readonly placeholder?: string | undefined;
}): React.ReactElement {
  return (
    <textarea
      aria-label={ariaLabel ?? placeholder}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      value={value}
    />
  );
}

function SharedAnnotationInspectorHost({ doc }: { readonly doc: ReturnType<typeof makeTestDoc> }): React.ReactElement {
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

function SharedAnnotationHarness({
  doc,
  comments,
  repliesByCommentId,
  onUpdateComment,
}: {
  readonly doc: ReturnType<typeof makeTestDoc>;
  readonly comments: readonly EntityCommentRecord[];
  readonly repliesByCommentId: Readonly<Record<string, readonly EntityCommentRecord[]>>;
  readonly onUpdateComment?: ((commentId: EntityCommentId, patch: { readonly bodyMarkdown?: string }) => void | Promise<unknown>) | undefined;
}): React.ReactElement {
  const [activeCommentId, setActiveCommentId] = useState<EntityCommentId | null>(null);
  const [statusFilter, setStatusFilter] = useState<MarginaliaStatusFilter>("all");
  const [showInspector, setShowInspector] = useState(false);
  const annotationUi = useDocumentAnnotationUiState({
    documentId: doc.id,
    activeCommentId,
    setActiveCommentId,
    statusFilter,
    setStatusFilter,
  });
  return (
    <DocumentAnnotationUiProvider value={annotationUi}>
      <div data-testid="active-comment">{activeCommentId ?? ""}</div>
      <div data-testid="body-drafts">{JSON.stringify(annotationUi.bodyDraftsById)}</div>
      <div data-testid="reply-drafts">{JSON.stringify(annotationUi.replyDraftsById)}</div>
      <button
        data-testid="toggle-inspector-tab"
        onClick={() => setShowInspector((prev) => !prev)}
        type="button"
      >
        toggle
      </button>
      <div data-testid="rail-surface">
        <MarginaliaOverlay
          activeCommentId={activeCommentId}
          anchorPositions={comments.map((comment, index) => ({
            kind: "comment" as const,
            id: comment.id,
            top: 20 + index * 120,
          }))}
          bodyDraftsById={annotationUi.bodyDraftsById}
          comments={comments}
          ComposerSlot={TestMarginaliaComposer}
          docMarkdown={doc.contentMarkdown}
          docTitle={doc.title}
          editingCommentId={
            annotationUi.editingSurface === "inspector" ? null : annotationUi.editingCommentId
          }
          expandedIds={annotationUi.expandedIds}
          mode="rail"
          onAddComment={() => undefined}
          onBodyDraftChange={annotationUi.setBodyDraft}
          onBodyDraftClear={annotationUi.clearBodyDraft}
          onEditingCommentChange={(next) => {
            if (next) annotationUi.beginEditing(next, "rail");
            else annotationUi.endEditing("rail");
          }}
          onReplyDraftChange={annotationUi.setReplyDraft}
          onSelectComment={setActiveCommentId}
          onStatusFilterChange={setStatusFilter}
          onToggleExpandedId={annotationUi.toggleExpandedId}
          onUpdateComment={onUpdateComment ?? (() => undefined)}
          repliesByCommentId={repliesByCommentId}
          replyDraftsById={annotationUi.replyDraftsById}
          statusFilter={statusFilter}
        />
      </div>
      {showInspector ? <SharedAnnotationInspectorHost doc={doc} /> : null}
    </DocumentAnnotationUiProvider>
  );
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
    const todoState: WorkflowStateRecord = makeTestWorkflowState({ id: asWorkflowStateId("wst_todo"), category: "unstarted" });
    const doneState: WorkflowStateRecord = makeTestWorkflowState({ id: asWorkflowStateId("wst_done"), name: "Done", category: "completed" });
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
      () => {
        const el = harness!.container.querySelector('[data-testid="doc-meta-tasks-pill"]');
        return el?.textContent?.includes("1/2") ? el : null;
      },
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
    const todoState = makeTestWorkflowState({ id: asWorkflowStateId("wst_todo"), category: "unstarted" });
    const doneState = makeTestWorkflowState({ id: asWorkflowStateId("wst_done"), name: "Done", category: "completed" });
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
    queryClient.setQueryData(inkadeQueryKeys.tasks({ includeCompleted: true, limit: 200 }), [openTask]);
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

    const pm = await waitForCondition(
      () => harness!.container.querySelector<HTMLElement>('[data-testid="inspector-doc-discussion-editor"] .ProseMirror'),
      { label: "discussion rich composer mounted" },
    );
    const postBtn = harness.container.querySelector<HTMLButtonElement>('[data-testid="inspector-post-discussion-btn"]');
    if (!postBtn) throw new Error("Expected discussion form controls");
    await act(async () => {
      const pasteEvent = new harness!.window.Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(pasteEvent, "clipboardData", {
        configurable: true,
        value: { files: [], getData: (type: string) => (type === "text/plain" ? "Follow up note" : "") },
      });
      pm.dispatchEvent(pasteEvent);
      await Promise.resolve();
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

  it("queries and merges outline_node bindings for outline docs while isolating document-only filters (F-P2-01)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_outline_bnd"),
      spaceId: asSpaceId("spc_research"),
      kind: "outline",
    });
    const node = {
      id: asOutlineNodeId("nod_match_1"),
      documentId: doc.id,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "Node one",
      contentText: "Node one",
      noteMarkdown: "",
      noteText: "",
      checked: null,
      collapsed: false,
      authorType: "human" as const,
      authorId: null,
      sourceBindingId: null,
      mirrorOfNodeId: null,
      mirrorCount: null,
      embeddedEntity: null,
      rolledOverToDocId: null,
      deletedAt: null,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const docBinding = makeTestBinding({
      id: asThreadBindingId("thr_doc_only"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: doc.spaceId,
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "ext_doc_only",
      title: "Doc Binding",
      status: "running",
    });
    const matchNodeBinding = makeTestBinding({
      ...docBinding,
      id: asThreadBindingId("thr_node_match"),
      target: { entityType: "outline_node", entityId: node.id },
      externalThreadId: "ext_node_match",
      title: "Matched Node Binding",
    });
    const foreignNodeBinding = makeTestBinding({
      ...docBinding,
      id: asThreadBindingId("thr_node_foreign"),
      target: { entityType: "outline_node", entityId: asOutlineNodeId("nod_foreign_doc") },
      externalThreadId: "ext_node_foreign",
      title: "Foreign Node Binding",
    });

    const requestedTargetTypes: string[] = [];
    const client = createTestInkadeClient();
    client.threadBindings.list = (params) => {
      if (params?.targetType) requestedTargetTypes.push(params.targetType);
      if (params?.targetType === "outline_node") {
        return Promise.resolve([matchNodeBinding, foreignNodeBinding]);
      }
      return Promise.resolve([docBinding]);
    };

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [makeTestSpace({ id: doc.spaceId })]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc]);
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(doc.id), [node]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document", scopeType: "space", scopeId: doc.spaceId }), []);
    queryClient.setQueryData(inkadeQueryKeys.entityComments({ targetType: "document", targetId: doc.id, limit: 200 }), []);
    queryClient.setQueryData(inkadeQueryKeys.attachments({ entityType: "document", entityId: doc.id }), []);
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);
    queryClient.setQueryData(inkadeQueryKeys.revisions(doc.id), []);
    queryClient.setQueryData(inkadeQueryKeys.templates(undefined), []);

    let secondaryRes!: ReturnType<typeof useDocumentSecondaryQueries>;
    function Probe() {
      secondaryRes = useDocumentSecondaryQueries({
        documentId: doc.id,
        today: "2026-12-01",
        isReadOnly: false,
        viewModeOverride: "edit",
        shareOpen: false,
      });
      return null;
    }

    rendered = await renderWithApp(<Probe />, { container: harness.container, client, queryClient });
    await waitForCondition(
      () => (secondaryRes.bindingsQuery.data?.length ?? 0) === 2,
      { label: "merged document and outline_node bindings loaded" },
    );
    expect(requestedTargetTypes).toContain("document");
    expect(requestedTargetTypes).toContain("outline_node");
    const ids = (secondaryRes.bindingsQuery.data ?? []).map((b) => b.id);
    expect(ids).toContain(docBinding.id);
    expect(ids).toContain(matchNodeBinding.id);
    expect(ids).not.toContain(foreignNodeBinding.id);
    expect(filterBindingsForDocument(secondaryRes.bindingsQuery, doc.id).map((b) => b.id)).toEqual([
      docBinding.id,
    ]);
    expect(
      filterBindingsForDocumentOutline(secondaryRes.bindingsQuery, doc.id, new Set([node.id])).map((b) => b.id),
    ).toEqual([docBinding.id, matchNodeBinding.id]);
  });

  it("shares one editing surface, preserves drafts across comments/tab unmount, and unifies filter counts", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_shared_ann"),
      title: "Shared Annotation Doc",
      contentMarkdown: "# Shared\n\nAlpha quote. Beta quote. Gamma quote.",
    });
    const cmtA = makeTestComment({
      id: asEntityCommentId("cmt_shared_a"),
      targetId: doc.id,
      anchor: { quote: "Alpha quote." },
      bodyMarkdown: "Alpha note",
    });
    const cmtB = makeTestComment({
      id: asEntityCommentId("cmt_shared_b"),
      targetId: doc.id,
      anchor: { quote: "Beta quote." },
      bodyMarkdown: "Beta note",
    });
    const cmtC = makeTestComment({
      id: asEntityCommentId("cmt_shared_c"),
      targetId: doc.id,
      anchor: { quote: "Gamma quote." },
      bodyMarkdown: "Gamma note",
      status: "resolved",
      resolvedAt: WEB_TEST_ISO,
    });
    const replyA = makeTestComment({
      id: asEntityCommentId("cmt_shared_a_reply"),
      targetId: doc.id,
      parentId: cmtA.id,
      anchorKind: "entity",
      anchor: null,
      bodyMarkdown: "Reply A",
    });
    const replyB = makeTestComment({
      id: asEntityCommentId("cmt_shared_b_reply"),
      targetId: doc.id,
      parentId: cmtB.id,
      anchorKind: "entity",
      anchor: null,
      bodyMarkdown: "Reply B",
    });
    const replyC = makeTestComment({
      id: asEntityCommentId("cmt_shared_c_reply"),
      targetId: doc.id,
      parentId: cmtC.id,
      anchorKind: "entity",
      anchor: null,
      bodyMarkdown: "Reply C",
    });
    const roots = [cmtA, cmtB, cmtC];
    const repliesByCommentId = {
      [cmtA.id]: [replyA],
      [cmtB.id]: [replyB],
      [cmtC.id]: [replyC],
    };

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [makeTestSpace({ id: doc.spaceId })]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc]);
    queryClient.setQueryData(
      inkadeQueryKeys.propertySchemas({ entityType: "document", scopeType: "space", scopeId: doc.spaceId }),
      [],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.threadBindings({ targetType: "document", targetId: doc.id }),
      [],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.attachments({ entityType: "document", entityId: doc.id }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);
    queryClient.setQueryData(
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: doc.id, limit: 200 }),
      [cmtA, replyA, cmtB, replyB, cmtC, replyC],
    );

    const client = createTestInkadeClient();
    client.documents.get = () => Promise.resolve(doc);
    client.comments.list = () => Promise.resolve([cmtA, replyA, cmtB, replyB, cmtC, replyC]);

    rendered = await renderWithApp(
      <SharedAnnotationHarness
        comments={roots}
        doc={doc}
        repliesByCommentId={repliesByCommentId}
      />,
      { container: harness.container, client, queryClient },
    );

    const rail = (): HTMLElement =>
      harness!.container.querySelector<HTMLElement>('[data-testid="rail-surface"]')!;
    const card = (root: ParentNode, id: string): HTMLElement | null =>
      root.querySelector<HTMLElement>(`[data-marginalia-comment-id="${id}"]`);
    const noteTextarea = (root: ParentNode, id: string): HTMLTextAreaElement | null =>
      card(root, id)?.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Add a note (Markdown supported)…"]',
      ) ?? null;
    const replyTextarea = (root: ParentNode, id: string): HTMLTextAreaElement | null =>
      card(root, id)?.querySelector<HTMLTextAreaElement>(
        'textarea[placeholder="Reply to comment…"]',
      ) ?? null;
    const isEditingCard = (root: ParentNode, id: string): boolean =>
      card(root, id)?.getAttribute("data-marginalia-editing") === "true";
    const clickEdit = (root: ParentNode, id: string): void => {
      const button = card(root, id)?.querySelector<HTMLButtonElement>('button[aria-label="Edit note"]');
      if (!button) throw new Error(`Expected edit button for ${id}`);
      clickElement(button);
    };

    await waitForCondition(() => Boolean(card(rail(), cmtA.id)), { label: "rail cards rendered" });

    clickEdit(rail(), cmtA.id);
    const textareaA = await waitForCondition(() => noteTextarea(rail(), cmtA.id), {
      label: "rail edit composer for A",
    });
    setTextareaValue(harness, textareaA, "Draft for A");
    const replyTextareaA = replyTextarea(rail(), cmtA.id);
    if (!replyTextareaA) throw new Error("Expected reply composer for A");
    setTextareaValue(harness, replyTextareaA, "Reply draft A");
    expect(harness.container.querySelector('[data-testid="active-comment"]')?.textContent).toBe(cmtA.id);

    clickEdit(rail(), cmtB.id);
    await waitForCondition(() => isEditingCard(rail(), cmtB.id), {
      label: "rail editing B",
    });
    expect(isEditingCard(rail(), cmtA.id)).toBe(false);
    expect(harness.container.querySelector('[data-testid="body-drafts"]')?.textContent).toContain(
      "Draft for A",
    );
    expect(harness.container.querySelector('[data-testid="reply-drafts"]')?.textContent).toContain(
      "Reply draft A",
    );

    clickEdit(rail(), cmtA.id);
    const restoredA = await waitForCondition(() => noteTextarea(rail(), cmtA.id), {
      label: "rail edit composer restored for A",
    });
    expect(restoredA.value).toBe("Draft for A");
    expect(replyTextarea(rail(), cmtA.id)?.value).toBe("Reply draft A");

    clickElement(harness.container.querySelector('[data-testid="toggle-inspector-tab"]'));
    const inspector = await waitForCondition(
      () => harness!.container.querySelector<HTMLElement>('[data-testid="inspector-annotations-panel"]'),
      { label: "inspector annotations tab mounted" },
    );
    await waitForCondition(() => isEditingCard(inspector, cmtA.id), {
      label: "inspector took over editing surface",
    });
    expect(isEditingCard(rail(), cmtA.id)).toBe(false);
    expect(harness.container.querySelector('[data-testid="body-drafts"]')?.textContent).toContain(
      "Draft for A",
    );
    expect(harness.container.querySelector('[data-testid="active-comment"]')?.textContent).toBe(cmtA.id);

    clickElement(harness.container.querySelector('[data-testid="toggle-inspector-tab"]'));
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="inspector-annotations-panel"]') === null,
      { label: "inspector tab unmounted" },
    );
    await waitForCondition(() => isEditingCard(rail(), cmtA.id), {
      label: "rail reclaims editing after inspector unmount releases its editing surface",
    });
    clickElement(harness.container.querySelector('[data-testid="toggle-inspector-tab"]'));
    const remountedInspector = await waitForCondition(
      () => harness!.container.querySelector<HTMLElement>('[data-testid="inspector-annotations-panel"]'),
      { label: "inspector annotations tab remounted" },
    );
    await waitForCondition(() => isEditingCard(remountedInspector, cmtA.id), {
      label: "editing surface survived inspector unmount",
    });
    expect(harness.container.querySelector('[data-testid="body-drafts"]')?.textContent).toContain(
      "Draft for A",
    );
    expect(harness.container.querySelector('[data-testid="active-comment"]')?.textContent).toBe(cmtA.id);

    clickEdit(rail(), cmtB.id);
    await waitForCondition(() => isEditingCard(rail(), cmtB.id), {
      label: "rail reclaimed editing surface",
    });
    expect(
      remountedInspector.querySelectorAll('[data-marginalia-editing="true"]').length,
    ).toBe(0);

    const openFilter = Array.from(
      remountedInspector.querySelectorAll<HTMLButtonElement>(
        '[data-testid="marginalia-status-filter"] button',
      ),
    ).find((button) => button.textContent?.startsWith("Open ("));
    if (!openFilter) throw new Error("Expected Open filter button");
    clickElement(openFilter);
    await waitForCondition(
      () =>
        rail().querySelector('[data-testid="marginalia-count-heading"]')?.textContent ===
        "2 threads · 4 messages",
      { label: "rail filtered count" },
    );
    expect(
      remountedInspector.querySelector('[data-testid="inspector-annotations-summary"]')?.textContent,
    ).toBe("3 threads · 6 messages · Open 2/3");
    expect(openFilter.getAttribute("aria-pressed")).toBe("true");
    expect(rail().textContent).not.toContain("Gamma quote.");
    expect(remountedInspector.textContent).not.toContain("Gamma quote.");
  });

  it("resets annotation drafts across A->B->A, ignores stale cross-doc updaters, and clears per-comment body drafts", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docA = makeTestDoc({ id: asDocumentId("doc_ann_state_a"), title: "Doc A" });
    const docB = makeTestDoc({ id: asDocumentId("doc_ann_state_b"), title: "Doc B" });
    let latestUi!: ReturnType<typeof useDocumentAnnotationUiState>;

    function Probe({ documentId }: { readonly documentId: string }): React.ReactElement {
      const [activeCommentId, setActiveCommentId] = useState<EntityCommentId | null>(null);
      const [statusFilter, setStatusFilter] = useState<MarginaliaStatusFilter>("all");
      const ui = useDocumentAnnotationUiState({
        documentId,
        activeCommentId,
        setActiveCommentId,
        statusFilter,
        setStatusFilter,
      });
      latestUi = ui;
      return (
        <div>
          <div data-testid="annotation-drafts">{JSON.stringify(ui.bodyDraftsById)}</div>
          <div data-testid="annotation-editing">{ui.editingCommentId ?? ""}</div>
        </div>
      );
    }

    rendered = await renderWithApp(<Probe documentId={docA.id} />, {
      container: harness.container,
    });
    const cmtA = asEntityCommentId("cmt_ann_state_a");
    const cmtB = asEntityCommentId("cmt_ann_state_b");
    act(() => {
      latestUi.setBodyDraft(cmtA, "Draft A");
      latestUi.beginEditing(cmtA, "rail");
    });
    expect(harness.container.querySelector('[data-testid="annotation-drafts"]')?.textContent).toContain(
      "Draft A",
    );
    const staleClearFromA = latestUi.clearBodyDraft;
    const staleEndFromA = latestUi.endEditing;

    await rendered.rerender(<Probe documentId={docB.id} />);
    act(() => {
      latestUi.setBodyDraft(cmtB, "Draft B");
      latestUi.beginEditing(cmtB, "rail");
    });
    expect(harness.container.querySelector('[data-testid="annotation-drafts"]')?.textContent).toContain(
      "Draft B",
    );
    // Stale callbacks captured for document A must not touch B's drafts or editing state.
    act(() => {
      staleClearFromA(cmtB);
      staleEndFromA("rail");
    });
    expect(harness.container.querySelector('[data-testid="annotation-drafts"]')?.textContent).toContain(
      "Draft B",
    );
    expect(harness.container.querySelector('[data-testid="annotation-editing"]')?.textContent).toBe(
      cmtB,
    );
    act(() => {
      latestUi.clearBodyDraft(cmtB);
    });
    expect(harness.container.querySelector('[data-testid="annotation-drafts"]')?.textContent).toBe("{}");

    // A -> B -> A must not resurrect A's old draft/editing snapshot.
    await rendered.rerender(<Probe documentId={docA.id} />);
    expect(harness.container.querySelector('[data-testid="annotation-drafts"]')?.textContent).toBe("{}");
    expect(harness.container.querySelector('[data-testid="annotation-editing"]')?.textContent).toBe("");
  });

  it("clears draft on cancel and closes inline edit only after save resolves; failure keeps draft and editing state", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({ id: asDocumentId("doc_ann_save"), title: "Save Promise Doc" });
    const cmtA = makeTestComment({
      id: asEntityCommentId("cmt_ann_save_a"),
      targetId: doc.id,
      anchor: { quote: "Alpha quote." },
      bodyMarkdown: "Original note",
    });
    const deferreds: Array<{
      resolve: (value?: unknown) => void;
      reject: (err: Error) => void;
    }> = [];
    const updates: Array<{ readonly commentId: string; readonly body?: string | undefined }> = [];
    const onUpdateComment = (commentId: EntityCommentId, patch: { readonly bodyMarkdown?: string }) => {
      updates.push({ commentId, body: patch.bodyMarkdown });
      return new Promise<unknown>((resolve, reject) => {
        deferreds.push({ resolve, reject });
      });
    };

    rendered = await renderWithApp(
      <SharedAnnotationHarness
        comments={[cmtA]}
        doc={doc}
        onUpdateComment={onUpdateComment}
        repliesByCommentId={{}}
      />,
      { container: harness.container },
    );
    const rail = (): HTMLElement =>
      harness!.container.querySelector<HTMLElement>('[data-testid="rail-surface"]')!;
    const card = (): HTMLElement | null =>
      rail().querySelector<HTMLElement>(`[data-marginalia-comment-id="${cmtA.id}"]`);
    const editing = (): boolean => card()?.getAttribute("data-marginalia-editing") === "true";
    const noteTextarea = (): HTMLTextAreaElement | null =>
      card()?.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Add a note (Markdown supported)…"]',
      ) ?? null;
    const clickButton = (label: string): void => {
      const button = Array.from(card()?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
        (candidate) => candidate.textContent?.includes(label),
      );
      if (!button) throw new Error(`Expected button ${label}`);
      clickElement(button);
    };
    const clickEdit = (): void => {
      const button = card()?.querySelector<HTMLButtonElement>('button[aria-label="Edit note"]');
      if (!button) throw new Error("Expected edit button");
      clickElement(button);
    };

    await waitForCondition(() => Boolean(card()), { label: "rail card rendered" });

    clickEdit();
    await waitForCondition(() => editing() && noteTextarea() !== null, { label: "edit opened" });
    setTextareaValue(harness, noteTextarea()!, "Draft to cancel");
    expect(harness.container.querySelector('[data-testid="body-drafts"]')?.textContent).toContain(
      "Draft to cancel",
    );
    clickButton("Cancel");
    expect(editing()).toBe(false);
    expect(harness.container.querySelector('[data-testid="body-drafts"]')?.textContent).toBe("{}");

    clickEdit();
    await waitForCondition(() => editing() && noteTextarea() !== null, { label: "edit reopened" });
    expect(noteTextarea()!.value).toBe("Original note");
    setTextareaValue(harness, noteTextarea()!, "Draft to save");
    clickButton("Save Note");
    expect(updates).toEqual([{ commentId: cmtA.id, body: "Draft to save" }]);
    expect(editing()).toBe(true);
    expect(harness.container.querySelector('[data-testid="body-drafts"]')?.textContent).toContain(
      "Draft to save",
    );
    await act(async () => {
      deferreds[0]!.resolve();
      await Promise.resolve();
    });
    expect(editing()).toBe(false);
    expect(harness.container.querySelector('[data-testid="body-drafts"]')?.textContent).toBe("{}");

    clickEdit();
    await waitForCondition(() => editing() && noteTextarea() !== null, { label: "edit opened again" });
    setTextareaValue(harness, noteTextarea()!, "Draft that fails");
    clickButton("Save Note");
    await act(async () => {
      deferreds[1]!.reject(new Error("save failed"));
      await Promise.resolve();
    });
    expect(editing()).toBe(true);
    expect(harness.container.querySelector('[data-testid="body-drafts"]')?.textContent).toContain(
      "Draft that fails",
    );
  });

  it("does not overwrite parent comment or call client.comments.dispatch when posting an @agent reply", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({ id: asDocumentId("doc_reply_mention_1") });
    const parentId = asEntityCommentId("cmt_parent_1");
    const mentionBindingId = asThreadBindingId("bnd_agent_1");
    const replyCalls: unknown[] = [];
    const updateCalls: unknown[] = [];
    const dispatchCalls: unknown[] = [];

    const client = createTestInkadeClient();
    client.comments.reply = (commentId, input) => {
      replyCalls.push({ commentId, input });
      return Promise.resolve(
        makeTestComment({
          id: asEntityCommentId("cmt_reply_1"),
          targetId: doc.id,
          parentId,
          bodyMarkdown: input.bodyMarkdown,
        }),
      );
    };
    client.comments.update = (commentId, input) => {
      updateCalls.push({ commentId, input });
      return Promise.resolve(makeTestComment({ id: commentId, targetId: doc.id }));
    };
    client.comments.dispatch = (commentId, input) => {
      dispatchCalls.push({ commentId, input });
      return Promise.resolve({
        dispatched: false,
        comment: makeTestComment({ id: commentId, targetId: doc.id }),
        wakeEvent: null,
        binding: null,
      });
    };

    const ref: { current: ReturnType<typeof useDocumentHighlightMutations> | null } = { current: null };
    function Probe() {
      ref.current = useDocumentHighlightMutations({
        t: ((key: string) => key) as unknown as Parameters<typeof useDocumentHighlightMutations>[0]["t"],
        documentId: doc.id,
        spaceId: doc.spaceId,
      });
      return null;
    }

    rendered = await renderWithApp(<Probe />, { container: harness.container, client });
    await act(async () => {
      await ref.current!.handleAddCommentReply(parentId, "@Agent check section", { mentionBindingId });
    });

    expect(replyCalls).toEqual([
      {
        commentId: parentId,
        input: { bodyMarkdown: "@Agent check section", mentionBindingId },
      },
    ]);
    expect(updateCalls).toEqual([]);
    expect(dispatchCalls).toEqual([]);
  });

  it("wires Inspector batch AI revise, selectedIds, linkedTasksByCommentId, deliveryReceipts, and onAskFromComment through shared context", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_m4_shared_ctx"),
      contentMarkdown: "# Doc\n\nTarget sentence.",
    });
    const comment = makeTestComment({
      id: asEntityCommentId("cmt_m4_1"),
      targetId: doc.id,
      anchor: { quote: "Target sentence." },
      bodyMarkdown: "Clarify wording",
    });
    const linkedTask = makeTestTask({
      id: asTaskId("tsk_m4_linked_1"),
      spaceId: asSpaceId("spc_other"),
      title: "Cross-space comment task",
    });
    const taskLink: EntityLinkRecord = {
      ...makeTaskDocLink(linkedTask.id, doc.id, doc.spaceId),
      anchor: { blockKey: comment.id },
    };
    const diffCalls: boolean[] = [];
    const batchReadyCalls: string[] = [];
    const askedComments: string[] = [];
    const client = createTestInkadeClient();
    client.comments.list = () => Promise.resolve([comment]);
    client.comments.dispatch = (commentId) =>
      Promise.resolve({
        dispatched: false,
        comment: makeTestComment({ id: commentId, targetId: doc.id }),
        wakeEvent: null,
        binding: null,
      });
    client.documents.get = () => Promise.resolve(doc);
    client.documents.update = (_id, patch) =>
      Promise.resolve({ ...doc, contentMarkdown: patch.contentMarkdown ?? doc.contentMarkdown, version: doc.version + 1 });
    client.ai.rewriteStream = () => Promise.resolve("# Doc\n\nClarified sentence.");

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: doc.id, limit: 200 }),
      [comment],
    );
    queryClient.setQueryData(inkadeQueryKeys.entityLinks({ dstType: "document", dstId: doc.id }), [taskLink]);
    queryClient.setQueryData(inkadeQueryKeys.tasks({ includeCompleted: true, limit: 200 }), [linkedTask]);
    queryClient.setQueryData(inkadeQueryKeys.workflowStates({}), []);
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);

    let latestUi: ReturnType<typeof useDocumentAnnotationUiState> | null = null;
    function SharedInspectorHost() {
      const [activeCommentId, setActiveCommentId] = useState<EntityCommentId | null>(null);
      const [statusFilter, setStatusFilter] = useState<MarginaliaStatusFilter>("all");
      const baseUi = useDocumentAnnotationUiState({
        documentId: doc.id,
        activeCommentId,
        setActiveCommentId,
        statusFilter,
        setStatusFilter,
      });
      const sharedUi = {
        ...baseUi,
        setShowAgentDiff: (next: SetStateAction<boolean>) => {
          diffCalls.push(typeof next === "function" ? next(false) : next);
        },
        onBatchRevisionReady: ({ matchedCommentIds }: { readonly matchedCommentIds: readonly EntityCommentId[] }) => {
          batchReadyCalls.push(...matchedCommentIds);
        },
        onAskFromComment: (target: EntityCommentRecord) => {
          askedComments.push(target.id);
        },
      };
      latestUi = sharedUi;
      return (
        <DocumentAnnotationUiProvider value={sharedUi}>
          <InnerInspectorHarness />
        </DocumentAnnotationUiProvider>
      );
    }

    function InnerInspectorHarness() {
      const annotations = useInspectorAnnotationsData({
        open: true,
        doc,
        documentId: doc.id,
        spaceId: doc.spaceId,
        isReadOnly: false,
      });
      return (
        <Tabs value="annotations">
          <InspectorAnnotationsTab
            annotations={annotations}
            bindings={[]}
            doc={doc}
            isReadOnly={false}
          />
        </Tabs>
      );
    }

    rendered = await renderWithApp(<SharedInspectorHost />, {
      container: harness.container,
      client,
      queryClient,
    });

    const card = await waitForCondition(
      () => harness!.container.querySelector<HTMLElement>(`[data-marginalia-comment-id="${comment.id}"]`),
      { label: "inspector comment card" },
    );
    await waitForCondition(
      () => (card.textContent?.includes("Cross-space comment task") ? true : null),
      { label: "linked task badge rendered on inspector card" },
    );

    const askBtn = Array.from(card.querySelectorAll("button")).find((btn) =>
      btn.getAttribute("aria-label")?.includes("Ask") || btn.textContent?.includes("Ask"),
    );
    expect(askBtn).toBeDefined();
    clickElement(askBtn);
    expect(askedComments).toEqual([comment.id]);

    const checkbox = card.querySelector<HTMLElement>('[role="checkbox"]');
    expect(checkbox).not.toBeNull();
    clickElement(checkbox);
    await waitForCondition(() => (latestUi?.selectedIds.has(comment.id) ? true : null), {
      label: "shared selectedIds updated from inspector",
    });

    const sendTrigger = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="marginalia-batch-send-trigger"]',
    );
    expect(sendTrigger).not.toBeNull();
    clickElement(sendTrigger);
    const aiReviseBtn = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLElement>('[data-testid="marginalia-batch-ai-rewrite"]'),
      { label: "AI revise menu item rendered" },
    );
    clickElement(aiReviseBtn);
    await waitForCondition(() => diffCalls.includes(true) && batchReadyCalls.includes(comment.id), {
      label: "inspector batch AI rewrite triggered onBatchRevisionReady and setShowAgentDiff",
    });
  });

  it("BacklinksPanel resolves outline_node backlinks via sourceNodes and navigates with nodeId", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const outlineDoc = makeTestDoc({
      id: asDocumentId("doc_outline_src"),
      kind: "outline",
      title: "Weekly Outline",
    });
    const nodeId = asOutlineNodeId("nd_back_1");
    const outlineLinks: EntityLinkRecord[] = [
      {
        id: asLinkId("lnk_outline_1"),
        workspaceId: outlineDoc.workspaceId,
        srcType: "outline_node",
        srcId: nodeId,
        srcSpaceId: outlineDoc.spaceId,
        dstType: "document",
        dstId: "doc_target_outline",
        dstSpaceId: outlineDoc.spaceId,
        dstUnresolvedKey: null,
        relationKind: "wikilink",
        anchor: { anchorText: "Target", contextSnippet: "Outline bullet [[Target]]", nodeId },
        reanchorStatus: "anchored",
        version: 1,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      },
    ];
    const navigated: Array<[string, string | null]> = [];
    rendered = await renderWithApp(
      <BacklinksPanel
        links={outlineLinks}
        onNavigate={(docId, srcNodeId) => navigated.push([docId, srcNodeId])}
        sourceDocuments={[outlineDoc]}
        sourceNodes={[{ id: nodeId, documentId: outlineDoc.id, contentText: "Bullet item" }]}
      />,
      { container: harness.container },
    );

    expect(harness.container.textContent).toContain("Weekly Outline");
    expect(harness.container.textContent).toContain("Bullet item");
    const itemButtons = harness.container.querySelectorAll<HTMLButtonElement>("button");
    clickElement(itemButtons[1]);
    expect(navigated).toEqual([[outlineDoc.id, nodeId]]);
  });

  it("shows total count, pressed filter state, and reset button when Resolved (0) filter is empty", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({ id: asDocumentId("doc_fig4"), title: "Fig 4 Doc" });
    const cmt1 = makeTestComment({ id: asEntityCommentId("cmt_f4_1"), targetId: doc.id, bodyMarkdown: "Open one", status: "open" });
    const cmt2 = makeTestComment({ id: asEntityCommentId("cmt_f4_2"), targetId: doc.id, bodyMarkdown: "Open two", status: "open" });
    const client = createTestInkadeClient();
    client.comments.list = () => Promise.resolve([cmt1, cmt2]);

    rendered = await renderWithApp(
      <DocumentInspectorPanel activeTab="annotations" documentId={doc.id} fallbackDoc={doc} open />,
      { container: harness.container, client },
    );

    const summary = await waitForCondition(
      () => harness!.container.querySelector<HTMLElement>('[data-testid="inspector-annotations-summary"]'),
      { label: "annotations summary mounted" },
    );
    expect(summary.textContent).toBe("2 threads");
    const resolvedBtn = Array.from(
      harness.container.querySelectorAll<HTMLButtonElement>('[data-testid="marginalia-status-filter"] button'),
    ).find((b) => b.textContent?.startsWith("Resolved (0)"));
    expect(resolvedBtn).toBeDefined();
    clickElement(resolvedBtn);

    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="inspector-annotations-filter-empty"]') !== null,
      { label: "filtered empty state shown" },
    );
    expect(summary.textContent).toBe("2 threads · Resolved 0/2");
    expect(resolvedBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(harness.container.textContent).toContain("No highlights match these filters");
    expect(harness.container.textContent).not.toContain("Select text to add highlights");

    const resetBtn = harness.container.querySelector<HTMLButtonElement>('[data-testid="inspector-annotations-reset-filter"]');
    clickElement(resetBtn);
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="inspector-annotations-filter-empty"]') === null,
      { label: "reset restored all annotations" },
    );
    expect(summary.textContent).toBe("2 threads");
  });
});
