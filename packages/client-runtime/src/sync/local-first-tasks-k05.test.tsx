import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asLinkId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  type EntityLinkRecord,
  type TaskRecord,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type SyncTransport,
} from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import {
  FIXED_TEST_ISO,
  jsonResponse,
  makeTestDocument,
  makeTestTask,
} from "../test-helpers/index.ts";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { buildReplicaEntityRecord } from "../replica/replica-readers.ts";
import { SyncEngineProvider } from "../sync-provider.tsx";
import {
  executeDocumentWriteWithAttachments,
  useLocalFirstSaveDocumentContent,
} from "./local-first-documents.ts";
import {
  applyOptimisticTaskPatch,
  normalizeUpdateTaskPatch,
  readPendingPromoteIntent,
  recordPendingPromoteIntent,
  sanitizePromoteTaskInput,
} from "./local-first-task-helpers.ts";
import {
  useLocalFirstTaskMutations,
  type LocalFirstPromoteChecklistInput,
} from "./local-first-tasks.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: { appendChild(node: unknown): void };
    createElement(tag: string): unknown;
  };
  close(): void;
}
interface JsdomInstance {
  readonly window: JsdomWindowLike;
}
type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../ui/package.json"));
const { JSDOM } = uiRequire(["jsdom"].join("")) as { readonly JSDOM: JsdomConstructor };
const { createRoot } = uiRequire(["react-dom", "client"].join("/")) as {
  readonly createRoot: CreateRootFn;
};

const DOM_KEYS = [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "Node",
  "MutationObserver",
  "Event",
  "CustomEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
const cleanups: Array<() => Promise<void>> = [];
const activeClients: QueryClient[] = [];
let activeDom: JsdomInstance | null = null;

function installDom(): JsdomInstance {
  if (activeDom) return activeDom;
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1/" });
  for (const key of DOM_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "window" ? dom.window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  activeDom = dom;
  return dom;
}

function makeQueryClient(): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  activeClients.push(qc);
  return qc;
}

function createOfflineEngine(
  namespace: string,
  replicaStore: MemoryReplicaStore,
): { readonly engine: SyncEngine; readonly outboxStore: MemoryOutboxStore } {
  const outboxStore = new MemoryOutboxStore(namespace);
  const failingTransport: SyncTransport = {
    whoami: () => Promise.reject(new TypeError("offline")),
    pull: () => Promise.reject(new TypeError("offline")),
    push: () => Promise.reject(new TypeError("offline")),
    checksums: () => Promise.reject(new TypeError("offline")),
    uploadBlobChunk: () => Promise.reject(new TypeError("offline")),
    getOversizeEntity: () => Promise.reject(new TypeError("offline")),
    uploadAttachment: () => Promise.reject(new TypeError("offline")),
  };
  const engine = new SyncEngine({
    namespace,
    clientId: `cli_${namespace}`,
    replicaStore,
    outboxStore,
    leaderElector: new SingleTabLeaderElector(),
    transport: failingTransport,
  });
  engine.setOnline(false);
  return { engine, outboxStore };
}

async function mountComponent(element: React.ReactNode): Promise<MinimalRoot> {
  const dom = installDom();
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
    await new Promise((r) => setTimeout(r, 15));
  });
  cleanups.push(async () => {
    await act(async () => {
      root.unmount();
      await new Promise((r) => setTimeout(r, 10));
    });
  });
  return root;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
  for (const qc of activeClients) qc.clear();
  activeClients.length = 0;
  if (activeDom) {
    activeDom.window.close();
    activeDom = null;
    for (const key of DOM_KEYS) {
      const desc = savedDescriptors.get(key);
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    savedDescriptors.clear();
  }
});

describe("Local-first task K05 hardening & P2 retry invariants", () => {
  test("applyOptimisticTaskPatch cascades schedule clearing without mutating dueDate or dueTimeMin", () => {
    const base = makeTestTask({
      id: asTaskId("tsk_k05_sched"),
      statusId: asWorkflowStateId("wst_open"),
      scheduledDate: "2026-12-23",
      scheduledEndDate: "2026-12-26",
      scheduledSlot: "morning",
      scheduledStartMin: 540,
      durationMin: 60,
      dueDate: "2026-12-31",
      dueTimeMin: 1080,
    });
    const cleared = applyOptimisticTaskPatch(
      base,
      { scheduledDate: null, scheduledSlot: "afternoon", scheduledStartMin: 840, durationMin: 90 },
      FIXED_TEST_ISO,
    );
    expect(cleared).toMatchObject({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: "2026-12-31",
      dueTimeMin: 1080,
    });
  });

  test("promoteChecklistWithLink retains retry IDs across offline failure and succeeds without minting a second task ID", async () => {
    const replica = new MemoryReplicaStore("sdk_promote_retry_p2");
    const { engine, outboxStore } = createOfflineEngine("sdk_promote_retry_p2", replica);
    const originalEnqueue = engine.enqueueMutationGroupWithProjection.bind(engine);
    const seenAttempts: Array<{
      readonly requestId: string | undefined;
      readonly taskEntityId: string | null;
      readonly linkEntityId: string | null;
    }> = [];
    let attempt = 0;
    engine.enqueueMutationGroupWithProjection = async (params) => {
      attempt += 1;
      const taskOp = params.ops.find((op) => op.op === "object.upsert" && op.entityType === "task");
      const linkOp = params.ops.find((op) => op.op === "relation.mutate" && op.relation === "entity_link");
      seenAttempts.push({
        requestId: params.requestId,
        taskEntityId: taskOp && taskOp.op === "object.upsert" ? taskOp.entityId : null,
        linkEntityId: linkOp && linkOp.op === "relation.mutate" ? linkOp.entityId : null,
      });
      if (attempt === 1) {
        throw new Error("TRANSIENT_OUTBOX_ERROR");
      }
      return originalEnqueue(params);
    };

    const qc = makeQueryClient();
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:9998",
      fetch: () => Promise.reject(new TypeError("offline")),
    });
    let hook!: ReturnType<typeof useLocalFirstTaskMutations>;
    function Probe(): null {
      hook = useLocalFirstTaskMutations();
      return null;
    }
    await mountComponent(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} replicaStore={replica} outboxStore={outboxStore}>
            <Probe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    const vars: LocalFirstPromoteChecklistInput = {
      sourceDocumentId: asDocumentId("doc_src_retry"),
      input: { spaceId: asSpaceId("spc_default"), title: "Promote once" },
    };

    let firstErr: unknown = null;
    await act(async () => {
      try {
        await hook.promoteChecklistWithLink.mutateAsync(vars);
      } catch (err) {
        firstErr = err;
      }
    });
    expect(firstErr).toBeInstanceOf(Error);

    let secondTaskId = "";
    await act(async () => {
      const res = await hook.promoteChecklistWithLink.mutateAsync(vars);
      secondTaskId = res.task.id;
    });

    expect(seenAttempts).toHaveLength(2);
    expect(seenAttempts[0]?.taskEntityId).toBeTruthy();
    expect(seenAttempts[1]?.taskEntityId).toBe(seenAttempts[0]?.taskEntityId);
    expect(seenAttempts[1]?.linkEntityId).toBe(seenAttempts[0]?.linkEntityId);
    expect(seenAttempts[1]?.requestId).toBe(seenAttempts[0]?.requestId);
    expect(secondTaskId).toBe(seenAttempts[0]?.taskEntityId ?? "");
  });

  test("online promoteChecklistWithLink performs link-only repair when task creation succeeds but link creation fails", async () => {
    let taskCreateCalls = 0;
    let linkCreateCalls = 0;
    const serverTaskId = asTaskId("tsk_server_created_1");
    const docId = asDocumentId("doc_src_link_fail");
    const spcId = asSpaceId("spc_alpha");
    const createdTask: TaskRecord = makeTestTask({
      id: serverTaskId,
      spaceId: spcId,
      title: "Server task already created",
    });
    const createdLink: EntityLinkRecord = {
      id: asLinkId("lnk_repaired_1"),
      workspaceId: createdTask.workspaceId,
      srcType: "task",
      srcId: serverTaskId,
      srcSpaceId: spcId,
      dstType: "document",
      dstId: docId,
      dstSpaceId: spcId,
      dstUnresolvedKey: null,
      relationKind: "derived_from",
      anchor: null,
      reanchorStatus: "anchored",
      version: 1,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };

    const fetchMock: FetchLike = (input, init) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(rawUrl);
      if (url.pathname === "/api/v1/tasks" && init?.method === "POST") {
        taskCreateCalls += 1;
        return Promise.resolve(jsonResponse({ task: createdTask }, 201));
      }
      if (url.pathname === "/api/v1/entity-links" && init?.method === "POST") {
        linkCreateCalls += 1;
        if (linkCreateCalls === 1) {
          return Promise.resolve(
            jsonResponse({ error: { code: "INTERNAL_ERROR", message: "link failed" } }, 500),
          );
        }
        return Promise.resolve(jsonResponse({ link: createdLink }, 201));
      }
      return Promise.resolve(jsonResponse([], 200));
    };

    const qc = makeQueryClient();
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4510", fetch: fetchMock });
    let hook!: ReturnType<typeof useLocalFirstTaskMutations>;
    function Probe(): null {
      hook = useLocalFirstTaskMutations();
      return null;
    }
    await mountComponent(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <Probe />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    const vars: LocalFirstPromoteChecklistInput = {
      sourceDocumentId: docId,
      sourceSpaceId: spcId,
      input: { spaceId: spcId, title: "Server task already created" },
    };

    let caught: unknown = null;
    await act(async () => {
      try {
        await hook.promoteChecklistWithLink.mutateAsync(vars);
      } catch (err) {
        caught = err;
      }
    });
    expect(caught).toBeInstanceOf(Error);
    expect((caught as { linkStatus?: string; taskId?: string }).linkStatus).toBe(
      "partial_link_failed",
    );
    expect((caught as { taskId?: string }).taskId).toBe(serverTaskId);
    expect(taskCreateCalls).toBe(1);
    expect(linkCreateCalls).toBe(1);

    // Retry with a BRAND-NEW vars object literal (real UI pattern): still skips POST /api/v1/tasks via stable intent key
    await act(async () => {
      const repaired = await hook.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: docId,
        sourceSpaceId: spcId,
        input: { spaceId: spcId, title: "Server task already created" },
      });
      expect(repaired.task.id).toBe(serverTaskId);
      expect(repaired.link.id).toBe(createdLink.id);
    });
    expect(taskCreateCalls).toBe(1);
    expect(linkCreateCalls).toBe(2);

    // Explicit link-only repair with a brand-new vars object referencing existingTask also skips task creation
    await act(async () => {
      const repairedAgain = await hook.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: docId,
        existingTask: createdTask,
        input: { spaceId: spcId, title: "Server task already created" },
      });
      expect(repairedAgain.task.id).toBe(serverTaskId);
    });
    expect(taskCreateCalls).toBe(1);
    expect(linkCreateCalls).toBe(3);
  });

  test("promoteChecklistWithLink redacts private excerpts across spaces unless explicitly allowed", async () => {
    const replica = new MemoryReplicaStore("sdk_promote_cross_space");
    const privateSpace = asSpaceId("spc_private");
    const sharedSpace = asSpaceId("spc_shared");
    const docId = asDocumentId("doc_private_src");
    await replica.applyEntriesMonotonic([
      buildReplicaEntityRecord(
        "document",
        docId,
        makeTestDocument({ id: docId, spaceId: privateSpace, title: "Private Strategy" }),
        { spaceId: privateSpace, updatedAt: FIXED_TEST_ISO },
      ),
    ]);
    const { engine, outboxStore } = createOfflineEngine("sdk_promote_cross_space", replica);
    const qc = makeQueryClient();
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:9998",
      fetch: () => Promise.reject(new TypeError("offline")),
    });
    let hook!: ReturnType<typeof useLocalFirstTaskMutations>;
    function Probe(): null {
      hook = useLocalFirstTaskMutations();
      return null;
    }
    await mountComponent(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} replicaStore={replica} outboxStore={outboxStore}>
            <Probe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await act(async () => {
      const redacted = await hook.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: docId,
        input: {
          spaceId: sharedSpace,
          title: "Follow up",
          descriptionMarkdown: "> Secret roadmap quote",
        },
      });
      expect(redacted.task.descriptionMarkdown).toBe("");
      expect(redacted.link.dstId).toBe(docId);

      const allowed = await hook.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: docId,
        allowCrossSpaceExcerpt: true,
        input: {
          spaceId: sharedSpace,
          title: "Approved follow up",
          descriptionMarkdown: "> Approved excerpt",
        },
      });
      expect(allowed.task.descriptionMarkdown).toBe("> Approved excerpt");

      // Cross-space also neutralizes private title, and unknown sourceSpaceId fails closed
      expect(redacted.task.title).not.toBe("Follow up");
      const unknownSource = await hook.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: asDocumentId("doc_unknown_cold_cache"),
        input: {
          spaceId: sharedSpace,
          title: "Secret cold quote title",
          descriptionMarkdown: "> Secret cold excerpt",
        },
      });
      expect(unknownSource.task.descriptionMarkdown).toBe("");
      expect(unknownSource.task.title).not.toContain("Secret cold quote");

      // Offline link-only repair with missing existingTaskId throws instead of fabricating a ghost TaskRecord
      let missingRepairErr: unknown = null;
      try {
        await hook.promoteChecklistWithLink.mutateAsync({
          sourceDocumentId: docId,
          sourceSpaceId: privateSpace,
          existingTaskId: asTaskId("tsk_missing_offline_ghost"),
          input: { spaceId: privateSpace, title: "Ghost Task" },
        });
      } catch (err) {
        missingRepairErr = err;
      }
      expect(missingRepairErr).toBeInstanceOf(Error);
      expect(qc.getQueryData(["inkade", "task", "tsk_missing_offline_ghost"])).toBeUndefined();
    });

    // Clear schedule normalizes the enqueued object.patch payload (not just optimistic state)
    const seededTask = makeTestTask({
      id: asTaskId("tsk_sched_enqueue_1"),
      spaceId: privateSpace,
      scheduledDate: "2026-12-20",
      scheduledEndDate: "2026-12-22",
      scheduledSlot: "morning",
      scheduledStartMin: 540,
      durationMin: 60,
      dueDate: "2026-12-31",
      dueTimeMin: 1080,
    });
    await replica.applyEntriesMonotonic([
      buildReplicaEntityRecord("task", seededTask.id, seededTask, {
        spaceId: privateSpace,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);
    await act(async () => {
      await hook.update.mutateAsync({
        taskId: seededTask.id,
        patch: { scheduledDate: null },
      });
    });
    const outbox = await outboxStore.listMutations();
    const patchOp = outbox
      .map((item) => item.op)
      .find((op) => op.op === "object.patch" && op.entityId === seededTask.id);
    expect(patchOp?.op === "object.patch" ? patchOp.patch : null).toEqual({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
    });
  });

  test("normalizeUpdateTaskPatch forwards partial schedule patches when no local task exists", () => {
    expect(normalizeUpdateTaskPatch(null, { scheduledEndDate: "2026-01-05" })).toEqual({
      scheduledEndDate: "2026-01-05",
    });
    expect(normalizeUpdateTaskPatch(undefined, { scheduledSlot: "morning" })).toEqual({
      scheduledSlot: "morning",
    });
    expect(
      normalizeUpdateTaskPatch(null, {
        scheduledDate: null,
        scheduledEndDate: "2026-01-05",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        durationMin: 60,
        dueDate: "2026-01-10",
      }),
    ).toEqual({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: "2026-01-10",
    });
  });

  test("anchorless same-title promotes stay independent across queries and consecutive calls while links use stable idempotency keys", async () => {
    const docId = asDocumentId("doc_independent_promotes");
    const spcId = asSpaceId("spc_independent_promotes");
    const taskKeys: Array<string | null> = [];
    const linkKeys: Array<string | null> = [];
    const createdTaskIds: string[] = [];
    const createdLinkIds: string[] = [];
    let taskSeq = 0;
    let linkSeq = 0;
    const fetchMock: FetchLike = (input, init) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(rawUrl);
      const headers = new Headers(init?.headers);
      if (url.pathname === "/api/v1/tasks" && init?.method === "POST") {
        taskSeq += 1;
        taskKeys.push(headers.get("Idempotency-Key"));
        const task = makeTestTask({
          id: asTaskId(`tsk_independent_${taskSeq}`),
          spaceId: spcId,
          title: "Same Title Task",
        });
        createdTaskIds.push(task.id);
        return Promise.resolve(jsonResponse({ task }, 201));
      }
      if (url.pathname === "/api/v1/entity-links" && init?.method === "POST") {
        linkSeq += 1;
        linkKeys.push(headers.get("Idempotency-Key"));
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        const parsedBody = JSON.parse(rawBody) as {
          readonly srcId?: string;
          readonly dstId?: string;
          readonly relationKind?: EntityLinkRecord["relationKind"];
        };
        const link: EntityLinkRecord = {
          id: asLinkId(`lnk_independent_${linkSeq}`),
          workspaceId: asWorkspaceId("ws_default"),
          srcType: "task",
          srcId: asTaskId(parsedBody.srcId ?? "tsk_missing"),
          srcSpaceId: spcId,
          dstType: "document",
          dstId: asDocumentId(parsedBody.dstId ?? docId),
          dstSpaceId: spcId,
          dstUnresolvedKey: null,
          relationKind: parsedBody.relationKind ?? "derived_from",
          anchor: null,
          reanchorStatus: "anchored",
          version: 1,
          createdAt: FIXED_TEST_ISO,
          updatedAt: FIXED_TEST_ISO,
        };
        createdLinkIds.push(link.id);
        return Promise.resolve(jsonResponse({ link }, 201));
      }
      return Promise.resolve(jsonResponse([], 200));
    };

    const qc = makeQueryClient();
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4512", fetch: fetchMock });
    let hook!: ReturnType<typeof useLocalFirstTaskMutations>;
    function Probe(): null {
      hook = useLocalFirstTaskMutations();
      return null;
    }
    await mountComponent(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <Probe />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    const makeVars = (): LocalFirstPromoteChecklistInput => ({
      sourceDocumentId: docId,
      sourceSpaceId: spcId,
      input: { spaceId: spcId, title: "Same Title Task" },
    });

    let firstResult!: Awaited<ReturnType<typeof hook.promoteChecklistWithLink.mutateAsync>>;
    let secondResult!: Awaited<ReturnType<typeof hook.promoteChecklistWithLink.mutateAsync>>;
    await act(async () => {
      [firstResult, secondResult] = await Promise.all([
        hook.promoteChecklistWithLink.mutateAsync(makeVars()),
        hook.promoteChecklistWithLink.mutateAsync(makeVars()),
      ]);
    });
    expect(taskSeq).toBe(2);
    expect(linkSeq).toBe(2);
    expect(new Set([firstResult.task.id, secondResult.task.id]).size).toBe(2);
    expect(new Set([firstResult.link.id, secondResult.link.id]).size).toBe(2);
    expect(new Set(taskKeys).size).toBe(2);
    expect(new Set(linkKeys).size).toBe(2);
    expect(linkKeys.every((key) => key !== null && key.length > 0)).toBe(true);

    let sequentialResult!: Awaited<ReturnType<typeof hook.promoteChecklistWithLink.mutateAsync>>;
    await act(async () => {
      sequentialResult = await hook.promoteChecklistWithLink.mutateAsync(makeVars());
    });
    expect(taskSeq).toBe(3);
    expect(createdTaskIds).toEqual(["tsk_independent_1", "tsk_independent_2", sequentialResult.task.id]);

    const otherQc = makeQueryClient();
    const intentVars = makeVars();
    recordPendingPromoteIntent(qc, intentVars, {
      taskId: asTaskId("tsk_isolated_intent"),
      linkId: asLinkId("lnk_isolated_intent"),
      requestId: "req_isolated_intent",
    });
    expect(readPendingPromoteIntent(qc, intentVars)?.taskId).toBe(asTaskId("tsk_isolated_intent"));
    expect(readPendingPromoteIntent(otherQc, intentVars)).toBeUndefined();
  });

  test("executeDocumentWriteWithAttachments repeated retries on an old receipt observe the latest upload state", async () => {
    let bodyPersistCalls = 0;
    let draftClearCalls = 0;
    let failOnce = true;
    const uploadedIds: string[] = [];
    const receipt = await executeDocumentWriteWithAttachments({
      persistBody: () => {
        bodyPersistCalls += 1;
        return Promise.resolve({
          document: makeTestDocument({ id: asDocumentId("doc_retry_latest") }),
          mutationId: null,
          requestId: "req_retry_latest",
        });
      },
      attachments: [
        { id: "att_a", filename: "a.png" },
        { id: "att_b", filename: "b.png" },
      ],
      uploadAttachment: (_documentId, item) => {
        uploadedIds.push(item.id);
        if (item.id === "att_b" && failOnce) {
          failOnce = false;
          return Promise.reject(new Error("transient upload failure"));
        }
        return Promise.resolve({ url: `/api/v1/attachments/${item.id}`, filename: item.filename });
      },
      onDraftClearAllowed: () => {
        draftClearCalls += 1;
      },
    });
    expect(bodyPersistCalls).toBe(1);
    expect(receipt.failedAttachments.map((item) => item.id)).toEqual(["att_b"]);
    expect(uploadedIds).toEqual(["att_a", "att_b"]);

    const firstRetry = await receipt.retryFailedAttachments();
    expect(firstRetry.canClearDraft).toBe(true);
    expect(firstRetry.failedAttachments).toEqual([]);
    expect(uploadedIds).toEqual(["att_a", "att_b", "att_b"]);
    expect(draftClearCalls).toBe(1);

    const staleReceiptRetry = await receipt.retryFailedAttachments();
    expect(staleReceiptRetry.canClearDraft).toBe(true);
    expect(staleReceiptRetry.attachmentResults).toEqual(firstRetry.attachmentResults);
    expect(uploadedIds).toEqual(["att_a", "att_b", "att_b"]);
    expect(draftClearCalls).toBe(1);
  });

  test("debounced document save reports null requestId while immediate save keeps the generated requestId", async () => {
    const replica = new MemoryReplicaStore("sdk_save_request_id_contract");
    const { engine, outboxStore } = createOfflineEngine("sdk_save_request_id_contract", replica);
    const qc = makeQueryClient();
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:9998",
      fetch: () => Promise.reject(new TypeError("offline")),
    });
    let hook!: ReturnType<typeof useLocalFirstSaveDocumentContent>;
    function Probe(): null {
      hook = useLocalFirstSaveDocumentContent();
      return null;
    }
    await mountComponent(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} replicaStore={replica} outboxStore={outboxStore}>
            <Probe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    const documentId = asDocumentId("doc_save_request_contract");
    await act(async () => {
      const debounced = await hook.mutateAsync({
        documentId,
        contentMarkdown: "Debounced draft",
        immediate: false,
      });
      expect(debounced.requestId).toBeNull();
      expect(debounced.mutationId).toBeNull();
    });
    await act(async () => {
      const immediate = await hook.mutateAsync({
        documentId,
        contentMarkdown: "Immediate save",
        immediate: true,
      });
      expect(immediate.requestId).toBeTruthy();
      expect(immediate.mutationId).toBeTruthy();
    });
    await engine.stop();
  });

  test("sanitizePromoteTaskInput uses the localized fallbackTitle for redacted cross-space titles", () => {
    const sanitized = sanitizePromoteTaskInput(
      {
        spaceId: asSpaceId("spc_public"),
        title: "Private checklist title",
        descriptionMarkdown: "> Private quote",
      },
      asSpaceId("spc_private"),
      {
        sourceDocumentId: asDocumentId("doc_private_fallback"),
        fallbackTitle: "未命名",
      },
    );
    expect(sanitized.title).toBe("未命名");
    expect(sanitized.descriptionMarkdown).toBe("");
  });
});
