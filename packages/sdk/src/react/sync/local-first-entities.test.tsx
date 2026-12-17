import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asCalendarEventId,
  asCalendarSubId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asOutlineNodeId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  type AttachmentRecord,
  type CalendarEventInstance,
  type CalendarScheduleOverview,
  type DocumentRecord,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type OpenEntityType,
  type OutlineNode,
  type PaginatedEntityCommentsResponse,
  type PaginatedTaskListResponse,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type ProjectWithTaskStats,
  type Space,
  type SyncMutationOp,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type OutboxMutationRecord,
  type ReplicaSyncMeta,
  type SyncTransport,
} from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { createInkadeClient, type FetchLike } from "../../client.ts";
import { InkadeApiError } from "../../errors.ts";
import {
  apiErrorResponse,
  FIXED_TEST_ISO,
  jsonResponse,
  makeTestDocument,
  makeTestTask,
} from "../../test-helpers.ts";
import {
  useArchiveProjectMutation,
  useCreateProjectMilestoneMutation,
  useCreateProjectMutation,
  useDeleteProjectMilestoneMutation,
  useDeleteProjectMutation,
  useUpdateProjectMilestoneMutation,
  useUpdateProjectMutation,
} from "../mutations/projects.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { InkadeSdkProvider } from "../provider.tsx";
import { useInkadeAttachments } from "../queries/attachments-artifacts.ts";
import { hydrateQueryClientFromReplica } from "../replica/replica-hydrate.ts";
import { buildReplicaEntityRecord, readReplicaObjectBlobs } from "../replica/replica-readers.ts";
import { readReplicaWorkspaceSummary } from "../replica/replica-summary.ts";
import { SyncEngineContext, SyncEngineProvider, type SyncEngineContextValue } from "../sync-provider.tsx";
import {
  clearPendingCreate,
  createActiveEditorRebaseRegistry,
  isPendingCreate,
  markPendingCreate,
  resetPendingCreateForTests,
  subscribePendingCreate,
  useLocalFirstDailyAppend,
  useLocalFirstEntityCommentMutations,
  useLocalFirstEntityLinkMutations,
  useLocalFirstEntityPropertyMutations,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstProjectMutations,
  useLocalFirstTaskMutations,
  useLocalFirstTrashRestoreDocument,
  useLocalFirstWorkflowMutations,
  usePendingCreateEntity,
} from "./index.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: { readonly body: { appendChild(node: unknown): void }; createElement(tag: string): unknown };
  close(): void;
}
interface JsdomInstance {
  readonly window: JsdomWindowLike;
}
type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../../ui/package.json"));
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

function makeBootstrappedMeta(): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: "epoch_1",
    lastSeq: 5,
    scopeHash: "scope_1",
    bootstrapComplete: true,
    bootstrapPhase: "full",
    bootstrapStartSeq: 0,
    bootstrapCursor: null,
    lastChecksumAt: null,
    lastPullAt: 1_700_000_000_000,
    lastPushAt: null,
    serverInstanceId: "srv_test_1",
  };
}

function createOfflineEngine(replicaStore: MemoryReplicaStore): SyncEngine {
  const outboxStore = new MemoryOutboxStore("sdk_entities_test");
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
    namespace: "sdk_entities_test",
    clientId: "cli_sdk_entities",
    replicaStore,
    outboxStore,
    leaderElector: new SingleTabLeaderElector(),
    transport: failingTransport,
  });
  engine.setOnline(false);
  return engine;
}

function createOfflineEngineWithOutbox(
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

async function flushTick(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
}

async function mountHook<T>(
  elementFactory: (onReady: (val: T) => void) => React.ReactNode,
): Promise<T> {
  const dom = installDom();
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  let captured: T | undefined;
  act(() => {
    root.render(elementFactory((val) => {
      captured = val;
    }));
  });
  await flushTick();
  cleanups.push(async () => {
    act(() => {
      root.unmount();
    });
    await flushTick();
  });
  return captured!;
}

beforeEach(() => {
  installDom();
});

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
  while (activeClients.length > 0) activeClients.pop()?.clear();
  if (activeDom) {
    activeDom.window.close();
    activeDom = null;
  }
  for (const key of DOM_KEYS) {
    const prev = savedDescriptors.get(key);
    if (prev) Object.defineProperty(globalThis, key, prev);
    else Reflect.deleteProperty(globalThis, key);
  }
  savedDescriptors.clear();
});

describe("@inkade/sdk V2 local-first entity mutations & replica summary", () => {
  const wsId = asWorkspaceId("ws_sdk_ent");
  const spcId = asSpaceId("spc_sdk_inbox");
  const docId = asDocumentId("doc_sdk_ent");
  const prjId = asProjectId("prj_sdk_ent");
  const mlsId = asProjectMilestoneId("mls_sdk_ent");
  const lnkId = asLinkId("lnk_sdk_ent");
  const wstId = asWorkflowStateId("wst_sdk_ent");
  const attId = asAttachmentId("att_sdk_ent");
  const eatId = asEntityAttachmentId("eat_sdk_ent");
  const epsId = asEntityPropertySchemaId("eps_sdk_ent");

  test("offline local-first projects, links, properties, tags, attachments, and workflows update replica and enqueue outbox mutations", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_ent_offline");
    await replicaStore.putMeta(makeBootstrappedMeta());
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord(
        "workspace",
        wsId,
        { id: wsId, name: "Main", slug: "main", ownerUserId: "usr_1", createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO },
        { spaceId: null, scopeRootType: "workspace", scopeRootId: wsId, version: 1, updatedAt: FIXED_TEST_ISO },
      ),
      buildReplicaEntityRecord(
        "document",
        docId,
        {
          id: docId,
          workspaceId: wsId,
          spaceId: spcId,
          kind: "article",
          visibility: "user",
          title: "Doc A",
          slug: "doc-a",
          contentMarkdown: "Body",
          tags: ["alpha"],
          pinned: false,
          unreadAgentUpdate: false,
          version: 1,
          trashedAt: null,
          createdAt: FIXED_TEST_ISO,
          updatedAt: FIXED_TEST_ISO,
        },
        { spaceId: spcId, scopeRootType: "document", scopeRootId: docId, version: 1, updatedAt: FIXED_TEST_ISO },
      ),
    ]);
    const engine = createOfflineEngine(replicaStore);
    const qc = makeQueryClient();
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:9999", fetch: () => Promise.reject(new Error("unused")) });

    interface Bundle {
      readonly projects: ReturnType<typeof useLocalFirstProjectMutations>;
      readonly links: ReturnType<typeof useLocalFirstEntityLinkMutations>;
      readonly props: ReturnType<typeof useLocalFirstEntityPropertyMutations>;
      readonly workflows: ReturnType<typeof useLocalFirstWorkflowMutations>;
    }

    function Probe({ onReady }: { readonly onReady: (b: Bundle) => void }): null {
      onReady({
        projects: useLocalFirstProjectMutations(),
        links: useLocalFirstEntityLinkMutations(),
        props: useLocalFirstEntityPropertyMutations(),
        workflows: useLocalFirstWorkflowMutations(),
      });
      return null;
    }

    const bundle = await mountHook<Bundle>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore}>
            <Probe onReady={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));

    await act(async () => {
      const createdProj = await bundle.projects.create.mutateAsync({
        id: prjId,
        input: { spaceId: spcId, name: "Kernel Launch", keyPrefix: "KRN" },
      });
      expect(createdProj.project?.id).toBe(prjId);
      expect(createdProj.mutationId).toBeTruthy();
      const cachedAfterCreate = qc.getQueryData<ProjectWithTaskStats>(inkadeQueryKeys.project(prjId));
      expect(cachedAfterCreate?.taskStats).toEqual({ totalTaskCount: 0, completedTaskCount: 0 });
      const cachedListAfterCreate = qc.getQueryData<readonly ProjectWithTaskStats[]>(
        inkadeQueryKeys.projects({ includeArchived: false }),
      );
      expect(cachedListAfterCreate?.find((p) => p.id === prjId)?.taskStats).toEqual({
        totalTaskCount: 0,
        completedTaskCount: 0,
      });

      qc.setQueryData(inkadeQueryKeys.projectGuidance(prjId), { effective: null, layers: [] });
      qc.setQueryData(inkadeQueryKeys.projectMilestones(prjId), []);

      const updatedProj = await bundle.projects.update.mutateAsync({
        projectId: prjId,
        patch: { name: "Kernel Launch V2", status: "in_progress", archived: false, guidanceDocId: docId },
      });
      expect(updatedProj.project?.name).toBe("Kernel Launch V2");
      expect(qc.getQueryState(inkadeQueryKeys.projectGuidance(prjId))?.isInvalidated).toBe(true);
      const cachedAfterUpdate = qc.getQueryData<ProjectWithTaskStats>(inkadeQueryKeys.project(prjId));
      expect(cachedAfterUpdate?.taskStats).toEqual({ totalTaskCount: 0, completedTaskCount: 0 });

      const createdMls = await bundle.projects.upsertMilestone.mutateAsync({
        projectId: prjId,
        milestoneId: mlsId,
        input: { name: "M1", description: "First" },
      });
      expect(createdMls.milestone?.id).toBe(mlsId);
      expect(
        qc.getQueryData<readonly { readonly id: string }[]>(inkadeQueryKeys.projectMilestones(prjId))?.map(
          (m) => m.id,
        ),
      ).toEqual([mlsId]);
      expect(qc.getQueryState(inkadeQueryKeys.projectMilestones(prjId))?.isInvalidated).toBe(true);

      const updatedMls = await bundle.projects.upsertMilestone.mutateAsync({
        projectId: prjId,
        milestoneId: mlsId,
        input: { completed: true },
      });
      expect(updatedMls.milestone?.completedAt).not.toBeNull();

      await bundle.projects.removeMilestone.mutateAsync({ projectId: prjId, milestoneId: mlsId });
      await bundle.projects.remove.mutateAsync(prjId);

      const createdLink = await bundle.links.create.mutateAsync({
        id: lnkId,
        input: { srcType: "document", srcId: docId, dstType: "document", dstId: docId, relationKind: "relates_to" },
      });
      expect(createdLink.link?.id).toBe(lnkId);
      const updatedLink = await bundle.links.update.mutateAsync({
        linkId: lnkId,
        patch: { relationKind: "derived_from", reanchorStatus: "anchored" },
        targetDocumentId: docId,
      });
      expect(updatedLink.link?.relationKind).toBe("derived_from");
      await bundle.links.remove.mutateAsync({ linkId: lnkId, targetDocumentId: docId });

      await bundle.props.attachTag.mutateAsync({
        id: asEntityTagId("etg_1"),
        entityType: "document",
        entityId: docId,
        tagKey: "Priority",
      });
      await bundle.props.detachTag.mutateAsync({
        entityType: "document",
        entityId: docId,
        tagKey: "priority",
      });
      await bundle.props.bindAttachment.mutateAsync({
        id: eatId,
        attachmentId: attId,
        input: { entityType: "document", entityId: docId, role: "inline" },
      });
      await bundle.props.unbindAttachment.mutateAsync({
        id: eatId,
        attachmentId: attId,
        input: { entityType: "document", entityId: docId },
      });
      const schemaRes = await bundle.props.upsertPropertySchema.mutateAsync({
        schemaId: epsId,
        input: {
          entityType: "project",
          scopeType: "workspace",
          fields: [{ key: "stage", label: "Stage", type: "text" }],
        },
      });
      expect(schemaRes.schema?.id).toBe(epsId);
      await bundle.props.deletePropertySchema.mutateAsync(epsId);

      const createdState = await bundle.workflows.upsertState.mutateAsync({
        stateId: wstId,
        input: { name: "In Progress", category: "started", color: "indigo", position: 1 },
      });
      expect(createdState.state?.id).toBe(wstId);
      const updatedState = await bundle.workflows.upsertState.mutateAsync({
        stateId: wstId,
        input: { name: "Active", position: 2 },
      });
      expect(updatedState.state?.name).toBe("Active");
      await bundle.workflows.removeState.mutateAsync({
        stateId: wstId,
        fallbackStateId: asWorkflowStateId("wst_fallback"),
      });
    });

    expect(engine.getState().pendingCount).toBeGreaterThanOrEqual(15);
  });

  test("online REST fallback paths for local-first and standard project mutation hooks call SDK client cleanly", async () => {
    const calls: string[] = [];
    const sampleProject: ProjectRecord = {
      id: prjId,
      workspaceId: wsId,
      spaceId: spcId,
      slug: "kernel",
      keyPrefix: "KRN",
      name: "Kernel",
      summary: "",
      icon: null,
      color: "indigo",
      status: "planned",
      leadId: null,
      descriptionDocId: null,
      guidanceDocId: null,
      startDate: null,
      targetDate: null,
      properties: null,
      sortOrder: 0,
      version: 1,
      archivedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const sampleMilestone: ProjectMilestoneRecord = {
      id: mlsId,
      workspaceId: wsId,
      projectId: prjId,
      name: "M1",
      description: "",
      targetDate: null,
      sortOrder: 0,
      completedAt: null,
      version: 1,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const sampleLink: EntityLinkRecord = {
      id: lnkId,
      workspaceId: wsId,
      srcType: "document",
      srcId: docId,
      srcSpaceId: spcId,
      dstType: "document",
      dstId: docId,
      dstSpaceId: spcId,
      dstUnresolvedKey: null,
      relationKind: "relates_to",
      anchor: null,
      reanchorStatus: "anchored",
      version: 1,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const sampleSchema: EntityPropertySchema = {
      id: epsId,
      workspaceId: wsId,
      spaceId: null,
      entityType: "project",
      scopeType: "workspace",
      scopeId: null,
      fields: [],
      schemaVersion: 1,
      updatedAt: FIXED_TEST_ISO,
    };
    const sampleState: WorkflowStateRecord = {
      id: wstId,
      workspaceId: wsId,
      scopeType: "workspace",
      scopeId: null,
      name: "Done",
      category: "completed",
      color: "emerald",
      position: 3,
      isDefault: false,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };

    const fetchMock: FetchLike = (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url.pathname}`);
      if (url.pathname.includes("/milestones")) {
        if (method === "DELETE") return Promise.resolve(jsonResponse({ deleted: true }));
        return Promise.resolve(jsonResponse({ milestone: sampleMilestone }));
      }
      if (url.pathname.includes("/projects")) {
        if (method === "DELETE") return Promise.resolve(jsonResponse({ deleted: true, id: prjId }));
        return Promise.resolve(jsonResponse({ project: sampleProject }));
      }
      if (url.pathname.includes("/entity-links")) {
        if (method === "DELETE") return Promise.resolve(jsonResponse({ deleted: true }));
        return Promise.resolve(jsonResponse({ link: sampleLink }));
      }
      if (url.pathname.includes("/property-schemas")) {
        if (method === "DELETE") return Promise.resolve(jsonResponse({ deleted: true }));
        return Promise.resolve(jsonResponse({ schema: sampleSchema }));
      }
      if (url.pathname.includes("/workflows") || url.pathname.includes("/workflow-states")) {
        if (method === "DELETE") return Promise.resolve(jsonResponse({ deleted: true }));
        return Promise.resolve(jsonResponse({ state: sampleState }));
      }
      if (url.pathname.includes("/entity-tags")) {
        if (method === "DELETE") return Promise.resolve(jsonResponse({ deleted: true }));
        return Promise.resolve(
          jsonResponse({
            tag: {
              id: asEntityTagId("etg_on"),
              workspaceId: wsId,
              spaceId: spcId,
              entityType: "document",
              entityId: docId,
              tagKey: "t",
              createdAt: FIXED_TEST_ISO,
              deletedAt: null,
            },
          }),
        );
      }
      if (url.pathname.includes("/attachments/")) {
        if (url.pathname.endsWith("/unbind")) return Promise.resolve(jsonResponse({ deleted: true }));
        return Promise.resolve(
          jsonResponse({
            binding: {
              id: eatId,
              workspaceId: wsId,
              spaceId: spcId,
              entityType: "document",
              entityId: docId,
              attachmentId: attId,
              role: "inline",
              createdAt: FIXED_TEST_ISO,
              deletedAt: null,
            },
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    };

    const qc = makeQueryClient();
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4321", fetch: fetchMock });

    interface OnlineBundle {
      readonly lfProjects: ReturnType<typeof useLocalFirstProjectMutations>;
      readonly lfLinks: ReturnType<typeof useLocalFirstEntityLinkMutations>;
      readonly lfProps: ReturnType<typeof useLocalFirstEntityPropertyMutations>;
      readonly lfWorkflows: ReturnType<typeof useLocalFirstWorkflowMutations>;
      readonly createProj: ReturnType<typeof useCreateProjectMutation>;
      readonly updateProj: ReturnType<typeof useUpdateProjectMutation>;
      readonly archiveProj: ReturnType<typeof useArchiveProjectMutation>;
      readonly deleteProj: ReturnType<typeof useDeleteProjectMutation>;
      readonly createMls: ReturnType<typeof useCreateProjectMilestoneMutation>;
      readonly updateMls: ReturnType<typeof useUpdateProjectMilestoneMutation>;
      readonly deleteMls: ReturnType<typeof useDeleteProjectMilestoneMutation>;
    }

    function OnlineProbe({ onReady }: { readonly onReady: (b: OnlineBundle) => void }): null {
      onReady({
        lfProjects: useLocalFirstProjectMutations(),
        lfLinks: useLocalFirstEntityLinkMutations(),
        lfProps: useLocalFirstEntityPropertyMutations(),
        lfWorkflows: useLocalFirstWorkflowMutations(),
        createProj: useCreateProjectMutation(),
        updateProj: useUpdateProjectMutation(),
        archiveProj: useArchiveProjectMutation(),
        deleteProj: useDeleteProjectMutation(),
        createMls: useCreateProjectMilestoneMutation(),
        updateMls: useUpdateProjectMilestoneMutation(),
        deleteMls: useDeleteProjectMilestoneMutation(),
      });
      return null;
    }

    const bundle = await mountHook<OnlineBundle>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <OnlineProbe onReady={onReady} />
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));

    await act(async () => {
      await bundle.lfProjects.create.mutateAsync({ input: { spaceId: spcId, name: "P" } });
      await bundle.lfProjects.update.mutateAsync({ projectId: prjId, patch: { name: "P2" } });
      await bundle.lfProjects.upsertMilestone.mutateAsync({ projectId: prjId, input: { name: "M" } });
      await bundle.lfProjects.removeMilestone.mutateAsync({ projectId: prjId, milestoneId: mlsId });
      await bundle.lfProjects.remove.mutateAsync(prjId);

      await bundle.lfLinks.create.mutateAsync({
        input: { srcType: "document", srcId: docId, dstType: "document", dstId: docId },
      });
      await bundle.lfLinks.update.mutateAsync({ linkId: lnkId, patch: { relationKind: "blocks" } });
      await bundle.lfLinks.remove.mutateAsync({ linkId: lnkId, targetDocumentId: docId });

      await bundle.lfProps.attachTag.mutateAsync({ entityType: "document", entityId: docId, tagKey: "t" });
      await bundle.lfProps.detachTag.mutateAsync({ entityType: "document", entityId: docId, tagKey: "t" });
      await bundle.lfProps.bindAttachment.mutateAsync({
        attachmentId: attId,
        input: { entityType: "document", entityId: docId },
      });
      await bundle.lfProps.unbindAttachment.mutateAsync({
        attachmentId: attId,
        input: { entityType: "document", entityId: docId },
      });
      await bundle.lfProps.upsertPropertySchema.mutateAsync({
        input: { entityType: "project", scopeType: "workspace", fields: [] },
      });
      await bundle.lfProps.deletePropertySchema.mutateAsync(epsId);

      await bundle.lfWorkflows.upsertState.mutateAsync({
        input: { name: "Done", category: "completed" },
      });
      await bundle.lfWorkflows.removeState.mutateAsync({
        stateId: wstId,
        fallbackStateId: asWorkflowStateId("wst_open"),
      });

      await bundle.createProj.mutateAsync({ spaceId: spcId, name: "Direct" });
      await bundle.updateProj.mutateAsync({ projectId: prjId, input: { name: "Direct2" } });
      await bundle.archiveProj.mutateAsync(prjId);
      await bundle.deleteProj.mutateAsync(prjId);
      await bundle.createMls.mutateAsync({ projectId: prjId, input: { name: "DM" } });
      await bundle.updateMls.mutateAsync({ milestoneId: mlsId, projectId: prjId, input: { name: "DM2" } });
      await bundle.deleteMls.mutateAsync({ milestoneId: mlsId, projectId: prjId });
    });

    expect(calls.length).toBeGreaterThanOrEqual(20);
  });

  test("readReplicaWorkspaceSummary computes counts for inbox, open tasks, tags, and daily outline activity", async () => {
    const store = new MemoryReplicaStore("sdk_summary_test");
    expect(await readReplicaWorkspaceSummary(store)).toBeNull();

    await store.putMeta(makeBootstrappedMeta());
    const inboxSpace: Space = {
      id: spcId,
      workspaceId: wsId,
      parentId: null,
      slug: "inbox",
      name: "Inbox",
      sortOrder: 0,
      archivedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const dailyDocId = asDocumentId("doc_daily_1");
    const openState: WorkflowStateRecord = {
      id: wstId,
      workspaceId: wsId,
      scopeType: "workspace",
      scopeId: null,
      name: "Open",
      category: "unstarted",
      color: "slate",
      position: 0,
      isDefault: true,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const dailyNode: OutlineNode = {
      id: asOutlineNodeId("on_daily_1"),
      documentId: dailyDocId,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "Daily item",
      contentText: "Daily item",
      noteMarkdown: undefined,
      noteText: undefined,
      checked: false,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      mirrorOfNodeId: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      deletedAt: null,
    };
    const openTask: TaskRecord = {
      id: asTaskId("tsk_sum_1"),
      workspaceId: wsId,
      spaceId: spcId,
      projectId: null,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      orderKey: "a0",
      sequenceNumber: 1,
      taskKey: null,
      title: "Open task",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: wstId,
      cancelRevertStatusId: null,
      priority: "none",
      assigneeId: null,
      reporterId: null,
      delegatedBindingId: null,
      estimate: null,
      scheduledDate: "2026-12-12",
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: null,
      tags: [],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const doneTask: TaskRecord = {
      ...openTask,
      id: asTaskId("tsk_sum_2"),
      sequenceNumber: 2,
      title: "Done task",
      completedAt: FIXED_TEST_ISO,
    };

    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("space", spcId, inboxSpace, {
        spaceId: spcId,
        scopeRootType: "space",
        scopeRootId: spcId,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("workflow_state", wstId, openState, {
        spaceId: null,
        scopeRootType: "workspace",
        scopeRootId: wsId,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord(
        "document",
        dailyDocId,
        {
          id: dailyDocId,
          workspaceId: wsId,
          spaceId: spcId,
          kind: "outline",
          visibility: "user",
          title: "2026-12-12",
          slug: "2026-12-12",
          dailyDate: "2026-12-12",
          contentMarkdown: "",
          tags: ["focus"],
          pinned: false,
          unreadAgentUpdate: true,
          version: 1,
          trashedAt: null,
          createdAt: FIXED_TEST_ISO,
          updatedAt: FIXED_TEST_ISO,
        },
        { spaceId: spcId, scopeRootType: "document", scopeRootId: dailyDocId, version: 1, updatedAt: FIXED_TEST_ISO },
      ),
      buildReplicaEntityRecord("outline_node", dailyNode.id, dailyNode, {
        spaceId: spcId,
        scopeRootType: "document",
        scopeRootId: dailyDocId,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("task", openTask.id, openTask, {
        spaceId: spcId,
        scopeRootType: "task",
        scopeRootId: openTask.id,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("task", doneTask.id, doneTask, {
        spaceId: spcId,
        scopeRootType: "task",
        scopeRootId: doneTask.id,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord(
        "entity_tag",
        asEntityTagId("etg_sum_1"),
        {
          id: asEntityTagId("etg_sum_1"),
          workspaceId: wsId,
          spaceId: spcId,
          entityType: "task",
          entityId: openTask.id,
          tagKey: "focus",
          createdAt: FIXED_TEST_ISO,
          deletedAt: null,
        },
        { spaceId: spcId, scopeRootType: "task", scopeRootId: openTask.id, version: 1, updatedAt: FIXED_TEST_ISO },
      ),
    ]);

    const summary = await readReplicaWorkspaceSummary(store);
    expect(summary).not.toBeNull();
    expect(summary!.inboxCount).toBe(1);
    expect(summary!.openTaskCount).toBe(1);
    expect(summary!.unreadDigestDocsCount).toBe(1);
    expect(summary!.tags).toEqual([{ tag: "focus", count: 2 }]);
    expect(summary!.dailyActivity[0]).toMatchObject({
      date: "2026-12-12",
      documentId: dailyDocId,
      nodeCount: 1,
      openTaskCount: 1,
      completedTaskCount: 1,
    });
  });

  test("syncs infinite/filter/subtask/entity-link/comment/attachment caches across variants and drives non-doc online hydration", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_cache_sync_reg");
    const outboxStore = new MemoryOutboxStore("sdk_cache_sync_reg");
    await replicaStore.putMeta(makeBootstrappedMeta());
    const todoState: WorkflowStateRecord = {
      id: wstId,
      workspaceId: wsId,
      scopeType: "workspace",
      scopeId: null,
      name: "Todo",
      category: "unstarted",
      color: "#6b7280",
      position: 0,
      isDefault: true,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const parentTaskId = asTaskId("tsk_parent_reg");
    const parentTask: TaskRecord = {
      id: parentTaskId,
      workspaceId: wsId,
      spaceId: spcId,
      projectId: null,
      milestoneId: null,
      parentTaskId: null,
      orderKey: "a0",
      sequenceNumber: 1,
      taskKey: "INB-1",
      treeDepth: 0,
      title: "Parent Reg",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: wstId,
      cancelRevertStatusId: null,
      priority: "none",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate: "2026-12-12",
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      tags: [],
      properties: null,
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const attMeta: AttachmentRecord = {
      id: attId,
      workspaceId: wsId,
      mimeType: "text/plain",
      byteSize: 42,
      sha256: "abc",
      storageKey: `${wsId}/${attId}`,
      filename: "notes.txt",
      createdAt: FIXED_TEST_ISO,
    };
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("workspace", wsId, { id: wsId, name: "Main", slug: "main", ownerUserId: "usr_1", createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO }, { spaceId: null, scopeRootType: "workspace", scopeRootId: wsId, version: 1, updatedAt: FIXED_TEST_ISO }),
      buildReplicaEntityRecord("space", spcId, { id: spcId, workspaceId: wsId, parentId: null, slug: "inbox", name: "Inbox", sortOrder: 0, archivedAt: null, createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO }, { spaceId: spcId, scopeRootType: "space", scopeRootId: spcId, version: 1, updatedAt: FIXED_TEST_ISO }),
      buildReplicaEntityRecord("workflow_state", wstId, todoState, { spaceId: null, scopeRootType: null, scopeRootId: null, version: 1, updatedAt: FIXED_TEST_ISO }),
      { ...buildReplicaEntityRecord("task", parentTaskId, parentTask, { spaceId: spcId, scopeRootType: "task", scopeRootId: parentTaskId, version: 1, updatedAt: FIXED_TEST_ISO }), syncSeq: 2 },
      { ...buildReplicaEntityRecord("attachment_meta", attId, attMeta, { spaceId: spcId, scopeRootType: null, scopeRootId: null, version: 1, updatedAt: FIXED_TEST_ISO }), syncSeq: 3 },
    ]);

    const engine = new SyncEngine({
      namespace: "sdk_cache_sync_reg",
      replicaStore,
      outboxStore,
      transport: {
        whoami: () => Promise.reject(new TypeError("offline")),
        pull: () => Promise.reject(new TypeError("offline")),
        push: () => Promise.reject(new TypeError("offline")),
        checksums: () => Promise.reject(new TypeError("offline")),
        uploadBlobChunk: () => Promise.reject(new TypeError("offline")),
        getOversizeEntity: () => Promise.reject(new TypeError("offline")),
        uploadAttachment: () => Promise.reject(new TypeError("offline")),
      },
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: false,
      localDebounceMs: 60_000,
    });
    const qc = makeQueryClient();
    const tasksFilterKey = inkadeQueryKeys.tasks({ scheduledDate: "2026-12-12", includeCompleted: true, limit: 100 });
    const tasksInfiniteKey = [...inkadeQueryKeys.tasks({ includeCompleted: true }), "infinite"] as const;
    const subtasksKey = inkadeQueryKeys.taskSubtasks(parentTaskId);
    const linksKey = inkadeQueryKeys.entityLinks({ dstType: "document", dstId: docId });
    const commentsLimitKey = inkadeQueryKeys.entityComments({ targetType: "document", targetId: docId, limit: 200 });
    const commentsPageKey = [...inkadeQueryKeys.entityComments({ status: "open", limit: 100 }), "page"] as const;
    const entityAttachmentsKey = inkadeQueryKeys.entityAttachments({ entityType: "document", entityId: docId });
    const attachmentsKey = inkadeQueryKeys.attachments({ entityType: "document", entityId: docId });

    qc.setQueryData(tasksFilterKey, [parentTask]);
    qc.setQueryData(tasksInfiniteKey, { pages: [{ tasks: [parentTask], total: 1, hasMore: false }], pageParams: [0] });
    qc.setQueryData(subtasksKey, []);
    qc.setQueryData(linksKey, []);
    qc.setQueryData(commentsLimitKey, []);
    qc.setQueryData(commentsPageKey, { comments: [], total: 0, hasMore: false });
    qc.setQueryData(entityAttachmentsKey, []);
    qc.setQueryData(attachmentsKey, []);

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4321",
      fetch: (input: string | URL | Request) => {
        const url = new URL(typeof input === "string" ? input : input instanceof Request ? input.url : input.toString());
        if (url.pathname === "/api/v1/attachments") return Promise.resolve(jsonResponse({ attachments: [] }));
        return Promise.reject(new TypeError("offline"));
      },
    });

    interface RegBundle {
      readonly tasks: ReturnType<typeof useLocalFirstTaskMutations>;
      readonly comments: ReturnType<typeof useLocalFirstEntityCommentMutations>;
      readonly props: ReturnType<typeof useLocalFirstEntityPropertyMutations>;
      readonly attachmentsQ: ReturnType<typeof useInkadeAttachments>;
    }
    function Probe({ onReady }: { readonly onReady: (b: RegBundle) => void }): null {
      onReady({
        tasks: useLocalFirstTaskMutations(),
        comments: useLocalFirstEntityCommentMutations(),
        props: useLocalFirstEntityPropertyMutations(),
        attachmentsQ: useInkadeAttachments({ entityType: "document", entityId: docId }),
      });
      return null;
    }

    const bundle = await mountHook<RegBundle>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
            <Probe onReady={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));

    await act(async () => {
      await bundle.tasks.create.mutateAsync({ input: { spaceId: spcId, title: "Child Reg", parentTaskId, scheduledDate: "2026-12-12" } });
      await bundle.tasks.promoteChecklistWithLink.mutateAsync({ sourceDocumentId: docId, input: { spaceId: spcId, title: "Promoted Reg" } });
      await bundle.comments.create.mutateAsync({ spaceId: spcId, input: { targetType: "document", targetId: docId, anchorKind: "text_quote", color: "amber", anchor: { quote: "Reg quote" }, bodyMarkdown: "Highlight reg" } });
      await bundle.props.bindAttachment.mutateAsync({ attachmentId: attId, input: { entityType: "document", entityId: docId } });
    });

    expect((qc.getQueryData<TaskRecord[]>(tasksFilterKey) ?? []).length).toBe(2);
    expect((qc.getQueryData<{ pages: PaginatedTaskListResponse[] }>(tasksInfiniteKey)?.pages[0]?.total ?? 0)).toBe(3);
    expect((qc.getQueryData<TaskRecord[]>(subtasksKey) ?? []).map((t) => t.title)).toEqual(["Child Reg"]);
    expect((qc.getQueryData<EntityLinkRecord[]>(linksKey) ?? []).length).toBe(1);
    expect((qc.getQueryData<EntityCommentRecord[]>(commentsLimitKey) ?? []).map((c) => c.bodyMarkdown)).toEqual(["Highlight reg"]);
    expect((qc.getQueryData<PaginatedEntityCommentsResponse>(commentsPageKey)?.total ?? 0)).toBe(1);
    expect((qc.getQueryData<AttachmentRecord[]>(attachmentsKey) ?? []).map((a) => a.filename)).toEqual(["notes.txt"]);

    const invalidatedPrefixes: string[] = [];
    const origInvalidate = qc.invalidateQueries.bind(qc);
    qc.invalidateQueries = (filters, opts) => {
      if (filters?.refetchType !== "none") {
        invalidatedPrefixes.push(JSON.stringify(filters?.queryKey));
      }
      return origInvalidate(filters, opts);
    };
    inkadeInvalidations.taskChanged(qc);
    expect(invalidatedPrefixes).toContain(JSON.stringify(inkadeQueryKeys.taskSubtasksPrefix()));

    const outboxMuts = await outboxStore.listMutations();
    const bindMut = outboxMuts.find(
      (m) => m.op.op === "relation.mutate" && m.op.relation === "object_blob",
    );
    expect(bindMut?.op).toMatchObject({
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      blobId: attId,
      targetType: "document",
      targetId: docId,
      role: "inline",
    });
    expect(
      bindMut?.op.op === "relation.mutate" ? typeof bindMut.op.entityId : undefined,
    ).toBe("string");
    const storedBlobs = await readReplicaObjectBlobs(replicaStore, {
      objectType: "document",
      objectId: docId,
    });
    expect(storedBlobs).toHaveLength(1);
    expect(storedBlobs[0]?.blobId).toBe(attId);

    invalidatedPrefixes.length = 0;
    await hydrateQueryClientFromReplica(qc, replicaStore, { online: true });
    expect(invalidatedPrefixes).toContain(JSON.stringify(inkadeQueryKeys.tasksPrefix()));
    expect(invalidatedPrefixes).toContain(JSON.stringify(inkadeQueryKeys.workspaceSummary()));
    invalidatedPrefixes.length = 0;
    await hydrateQueryClientFromReplica(qc, replicaStore, { online: true });
    expect(invalidatedPrefixes.length).toBe(0);

    // When replica lacks workflow_state rows before bootstrap finishes, resolveDefaultTaskStatusId falls back to cached workflowStates
    await replicaStore.deleteEntity("workflow_state", wstId);
    qc.setQueryData(inkadeQueryKeys.workflowStates({}), [todoState]);
    let fallbackStatusId = "";
    await act(async () => {
      const created = await bundle.tasks.create.mutateAsync({
        input: { spaceId: spcId, title: "Fallback Workflow State" },
      });
      fallbackStatusId = created.task?.statusId ?? "";
    });
    expect(fallbackStatusId).toBe(wstId);
  });

  test("local-first daily append covers online REST fallback, replica date search, embedded fields, and cache-only fallback", async () => {
    const dailyDate = "2026-12-08";
    const onlineDoc = makeTestDocument({
      id: asDocumentId("doc_daily_online"),
      kind: "outline",
      dailyDate,
      title: "2026-12-08",
      spaceId: spcId,
    });
    const onlineCreatedNode: OutlineNode = {
      id: asOutlineNodeId("nod_daily_online"),
      documentId: onlineDoc.id,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "online",
      contentText: "online",
      checked: true,
      collapsed: true,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      deletedAt: null,
    };
    const postBodies: unknown[] = [];
    const requestLog: string[] = [];
    const fetchMock: FetchLike = (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      const method = (init?.method ?? "GET").toUpperCase();
      requestLog.push(`${method} ${url.pathname}`);
      if (method === "GET" && url.pathname === `/api/v1/documents/daily/${dailyDate}`) {
        return Promise.resolve(jsonResponse({ document: onlineDoc, nodes: [], created: false }));
      }
      if (method === "POST" && url.pathname === "/api/v1/outline-nodes") {
        postBodies.push(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
        return Promise.resolve(jsonResponse({ node: onlineCreatedNode }));
      }
      return Promise.resolve(jsonResponse({}));
    };
    const onlineClient = createInkadeClient({ baseUrl: "http://127.0.0.1:4500", fetch: fetchMock });
    const onlineQc = makeQueryClient();
    interface DailyHook {
      readonly daily: ReturnType<typeof useLocalFirstDailyAppend>;
    }
    function DailyProbe({ onReady }: { readonly onReady: (value: DailyHook) => void }): null {
      onReady({ daily: useLocalFirstDailyAppend() });
      return null;
    }
    const onlineHook = await mountHook<DailyHook>((onReady) => (
      <QueryClientProvider client={onlineQc}>
        <InkadeSdkProvider client={onlineClient}>
          <DailyProbe onReady={onReady} />
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));
    await act(async () => {
      const result = await onlineHook.daily.mutateAsync({
        date: dailyDate,
        input: {
          contentMarkdown: "online body",
          noteMarkdown: "online note",
          checked: true,
          collapsed: true,
          orderKey: "a9",
          embeddedEntity: { entityType: "document", entityId: onlineDoc.id },
        },
      });
      expect(result.mutationId).toBeNull();
      expect(result.documentId).toBe(onlineDoc.id);
      expect(result.node.id).toBe(onlineCreatedNode.id);
    });
    expect(requestLog).toEqual([
      `GET /api/v1/documents/daily/${dailyDate}`,
      "POST /api/v1/outline-nodes",
    ]);
    expect(postBodies[0]).toMatchObject({
      documentId: onlineDoc.id,
      parentNodeId: null,
      contentMarkdown: "online body",
      noteMarkdown: "online note",
      checked: true,
      collapsed: true,
      orderKey: "a9",
      embeddedEntity: { entityType: "document", entityId: onlineDoc.id },
    });

    const replicaStore = new MemoryReplicaStore("sdk_daily_offline");
    const wrongDateId = asDocumentId("doc_daily_wrong_date");
    const articleId = asDocumentId("doc_daily_article");
    const trashedId = asDocumentId("doc_daily_trashed");
    const correctId = asDocumentId("doc_daily_correct");
    const docMeta = (id: ReturnType<typeof asDocumentId>) => ({
      spaceId: spcId,
      scopeRootType: "document" as const,
      scopeRootId: id,
      version: 1,
      updatedAt: FIXED_TEST_ISO,
    });
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord(
        "document",
        wrongDateId,
        makeTestDocument({
          id: wrongDateId,
          kind: "outline",
          dailyDate: "2026-12-09",
          trashedAt: null,
          title: "Wrong Date",
        }),
        docMeta(wrongDateId),
      ),
      buildReplicaEntityRecord(
        "document",
        articleId,
        makeTestDocument({
          id: articleId,
          kind: "article",
          dailyDate,
          trashedAt: null,
          title: "Article Same Date",
        }),
        docMeta(articleId),
      ),
      buildReplicaEntityRecord(
        "document",
        trashedId,
        makeTestDocument({
          id: trashedId,
          kind: "outline",
          dailyDate,
          trashedAt: FIXED_TEST_ISO,
          title: "Trashed Daily",
        }),
        docMeta(trashedId),
      ),
      buildReplicaEntityRecord(
        "document",
        correctId,
        makeTestDocument({
          id: correctId,
          kind: "outline",
          dailyDate,
          trashedAt: null,
          title: "Correct Daily",
          spaceId: spcId,
        }),
        docMeta(correctId),
      ),
    ]);
    const { engine, outboxStore } = createOfflineEngineWithOutbox(
      "sdk_daily_offline",
      replicaStore,
    );
    const offlineQc = makeQueryClient();
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:9998",
      fetch: () => Promise.reject(new Error("unused")),
    });
    const offlineHook = await mountHook<DailyHook>((onReady) => (
      <QueryClientProvider client={offlineQc}>
        <InkadeSdkProvider client={offlineClient}>
          <SyncEngineProvider
            engine={engine}
            replicaStore={replicaStore}
            outboxStore={outboxStore}
          >
            <DailyProbe onReady={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));
    let offlineNodeId = asOutlineNodeId("nod_daily_placeholder");
    await act(async () => {
      const result = await offlineHook.daily.mutateAsync({
        date: dailyDate,
        input: {
          contentMarkdown: "offline daily body",
          noteMarkdown: "offline daily note",
          checked: false,
          collapsed: true,
          orderKey: "a7",
          embeddedEntity: { entityType: "document", entityId: onlineDoc.id },
        },
      });
      offlineNodeId = result.node.id;
      expect(result.documentId).toBe(correctId);
      expect(result.mutationId).toBeTruthy();
      expect(result.node.documentId).toBe(correctId);
      expect(result.node.noteMarkdown).toBe("offline daily note");
      expect(result.node.noteText).toBe("offline daily note");
      expect(result.node.checked).toBe(false);
      expect(result.node.collapsed).toBe(true);
      expect(result.node.orderKey).toBe("a7");
      expect(result.node.embeddedEntity).toEqual({
        entityType: "document",
        entityId: onlineDoc.id,
      });
    });
    const cachedOutline = offlineQc.getQueryData<readonly OutlineNode[]>(
      inkadeQueryKeys.outlineNodes(correctId),
    );
    expect(
      cachedOutline?.some(
        (node) => node.id === offlineNodeId && node.contentMarkdown === "offline daily body",
      ),
    ).toBe(true);
    const dailyCache = offlineQc.getQueryData<{
      readonly document: DocumentRecord;
      readonly nodes: readonly OutlineNode[];
    }>(inkadeQueryKeys.dailyOutline(dailyDate));
    expect(dailyCache?.document.id).toBe(correctId);
    expect(dailyCache?.nodes.some((node) => node.id === offlineNodeId)).toBe(true);
    const dailyMutations = await outboxStore.listMutations();
    const dailyMutation = dailyMutations.find((mutation) => mutation.op.op === "daily.append");
    expect(
      dailyMutation?.op.op === "daily.append" ? dailyMutation.op.entityId : null,
    ).toBe(correctId);
    expect(dailyMutation?.op.op === "daily.append" ? dailyMutation.op.nodeId : null).toBe(
      offlineNodeId,
    );
    const storedNode = await replicaStore.getEntity<OutlineNode>("outline_node", offlineNodeId);
    expect(storedNode?.scopeRootId).toBe(correctId);

    const cacheQc = makeQueryClient();
    const cacheDoc = makeTestDocument({
      id: asDocumentId("doc_daily_cache"),
      kind: "outline",
      dailyDate: "2026-12-10",
      spaceId: spcId,
    });
    const existingNode: OutlineNode = {
      id: asOutlineNodeId("nod_daily_cache_1"),
      documentId: cacheDoc.id,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "existing",
      contentText: "existing",
      checked: null,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      deletedAt: null,
    };
    cacheQc.setQueryData(inkadeQueryKeys.dailyOutline("2026-12-10"), {
      document: cacheDoc,
      nodes: [existingNode],
      created: false,
    });
    const cacheEngine = createOfflineEngine(new MemoryReplicaStore("sdk_daily_cache_replica"));
    const cacheHook = await mountHook<DailyHook>((onReady) => (
      <QueryClientProvider client={cacheQc}>
        <InkadeSdkProvider client={offlineClient}>
          <SyncEngineProvider engine={cacheEngine} replicaStore={null} outboxStore={null}>
            <DailyProbe onReady={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));
    await act(async () => {
      const result = await cacheHook.daily.mutateAsync({
        date: "2026-12-10",
        input: { contentMarkdown: "cache-only append" },
      });
      expect(result.documentId).toBe(cacheDoc.id);
      expect(result.node.parentNodeId).toBeNull();
    });
    const cachedNodes = cacheQc.getQueryData<readonly OutlineNode[]>(
      inkadeQueryKeys.outlineNodes(cacheDoc.id),
    );
    expect(cachedNodes?.map((node) => node.id)).toContain(existingNode.id);
    expect(cachedNodes?.some((node) => node.contentMarkdown === "cache-only append")).toBe(true);
  });

  test("local-first document meta online fallback sends merged updates and refetches on version conflicts", async () => {
    const docId = asDocumentId("doc_meta_online");
    const newSpaceId = asSpaceId("spc_meta_online_new");
    const baseDoc = makeTestDocument({
      id: docId,
      kind: "article",
      spaceId: spcId,
      title: "Original",
      tags: ["old"],
      properties: { keep: 1, drop: 2 },
      pinned: false,
    });
    const updatedDoc = makeTestDocument({
      id: docId,
      kind: "article",
      spaceId: newSpaceId,
      title: "Updated Online",
      tags: ["old", "added"],
      properties: { keep: 1, stage: "done" },
      pinned: true,
      triage: { archived: false, snoozedUntil: null, markedUnread: true, noteMarkdown: null },
      version: 2,
    });
    let updateMode = "ok";
    let latestFetchCount = 0;
    const patchBodies: unknown[] = [];
    const callLog: string[] = [];
    const fetchMock: FetchLike = (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      const method = (init?.method ?? "GET").toUpperCase();
      callLog.push(`${method} ${url.pathname}`);
      if (method === "PATCH" && url.pathname === `/api/v1/documents/${docId}`) {
        patchBodies.push(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
        if (updateMode === "ok") return Promise.resolve(jsonResponse({ document: updatedDoc }));
        if (updateMode === "conflict409") {
          return Promise.resolve(apiErrorResponse(409, "CONFLICT", "stale"));
        }
        if (updateMode === "conflict422") {
          return Promise.resolve(apiErrorResponse(422, "VERSION_CONFLICT", "stale"));
        }
        return Promise.resolve(apiErrorResponse(500, "INTERNAL_ERROR", "boom"));
      }
      if (method === "GET" && url.pathname === `/api/v1/documents/${docId}`) {
        latestFetchCount += 1;
        return Promise.resolve(
          jsonResponse({
            document: { ...baseDoc, title: `Latest ${latestFetchCount}`, version: 9 },
          }),
        );
      }
      if (method === "POST" && url.pathname === `/api/v1/documents/${docId}/trash`) {
        return Promise.resolve(
          jsonResponse({ document: { ...updatedDoc, trashedAt: FIXED_TEST_ISO } }),
        );
      }
      if (method === "POST" && url.pathname === `/api/v1/documents/${docId}/restore`) {
        return Promise.resolve(jsonResponse({ document: { ...updatedDoc, trashedAt: null } }));
      }
      return Promise.resolve(jsonResponse({}));
    };
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4501", fetch: fetchMock });
    const qc = makeQueryClient();
    qc.setQueryData(inkadeQueryKeys.document(docId), baseDoc);
    interface MetaHook {
      readonly patchMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
      readonly trashRestore: ReturnType<typeof useLocalFirstTrashRestoreDocument>;
    }
    function MetaProbe({ onReady }: { readonly onReady: (value: MetaHook) => void }): null {
      onReady({
        patchMeta: useLocalFirstPatchDocumentMeta(),
        trashRestore: useLocalFirstTrashRestoreDocument(),
      });
      return null;
    }
    const hook = await mountHook<MetaHook>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <MetaProbe onReady={onReady} />
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));
    await act(async () => {
      const result = await hook.patchMeta.mutateAsync({
        documentId: docId,
        title: "Updated Online",
        spaceId: newSpaceId,
        pinned: true,
        addTags: ["added"],
        propertiesPatch: { stage: "done", drop: null },
        triagePatch: { markedUnread: true },
        syncBacklinks: true,
        expectedVersion: 1,
      });
      expect(result.document?.title).toBe("Updated Online");
      expect(result.document?.spaceId).toBe(newSpaceId);
      expect(result.mutationId).toBeNull();
    });
    expect(patchBodies[0]).toMatchObject({
      title: "Updated Online",
      spaceId: newSpaceId,
      pinned: true,
      tags: ["old", "added"],
      properties: { keep: 1, stage: "done" },
      triage: { markedUnread: true },
      syncBacklinks: true,
      expectedVersion: 1,
    });
    expect(qc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title).toBe(
      "Updated Online",
    );

    await act(async () => {
      await hook.patchMeta.mutateAsync({ documentId: docId, removeTags: ["old"] });
    });
    expect(patchBodies[1]).toMatchObject({ tags: ["added"] });

    await act(async () => {
      await hook.trashRestore.mutateAsync({ documentId: docId, action: "trash" });
      expect(
        qc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.trashedAt,
      ).toBe(FIXED_TEST_ISO);
      await hook.trashRestore.mutateAsync({ documentId: docId, action: "restore" });
      expect(qc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.trashedAt).toBeNull();
    });

    updateMode = "conflict409";
    latestFetchCount = 0;
    await act(async () => {
      let conflictError: unknown;
      try {
        await hook.patchMeta.mutateAsync({ documentId: docId, title: "Stale 409" });
      } catch (error) {
        conflictError = error;
      }
      expect(conflictError).toBeInstanceOf(Error);
    });
    expect(latestFetchCount).toBe(1);
    expect(qc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title).toBe("Latest 1");

    updateMode = "conflict422";
    latestFetchCount = 0;
    await act(async () => {
      let conflictError: unknown;
      try {
        await hook.patchMeta.mutateAsync({ documentId: docId, title: "Stale 422" });
      } catch (error) {
        conflictError = error;
      }
      expect(conflictError).toBeInstanceOf(Error);
    });
    expect(latestFetchCount).toBe(1);
    expect(qc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title).toBe("Latest 1");

    updateMode = "error500";
    latestFetchCount = 0;
    await act(async () => {
      let serverError: unknown;
      try {
        await hook.patchMeta.mutateAsync({ documentId: docId, title: "Server Error" });
      } catch (error) {
        serverError = error;
      }
      expect(serverError).toBeInstanceOf(Error);
    });
    expect(latestFetchCount).toBe(0);
    expect(callLog.some((entry) => entry.startsWith("POST /api/v1/documents/"))).toBe(true);
  });

  test("local-first document meta offline path updates replica/caches, enqueues patch fields, and trash/restores", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_meta_offline");
    const docId = asDocumentId("doc_meta_offline");
    const origSpace = asSpaceId("spc_meta_old");
    const newSpace = asSpaceId("spc_meta_new");
    const originalDoc = makeTestDocument({
      id: docId,
      kind: "article",
      spaceId: origSpace,
      title: "Offline Original",
      tags: ["alpha"],
      properties: { keep: 1, stage: "todo" },
      triage: { archived: false, snoozedUntil: null, markedUnread: false, noteMarkdown: null },
      pinned: false,
      version: 3,
    });
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", docId, originalDoc, {
        spaceId: origSpace,
        scopeRootType: "document",
        scopeRootId: docId,
        version: 3,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);
    const { engine, outboxStore } = createOfflineEngineWithOutbox("sdk_meta_offline", replicaStore);
    const qc = makeQueryClient();
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:9997",
      fetch: () => Promise.reject(new Error("unused")),
    });
    interface MetaHook {
      readonly patchMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
      readonly trashRestore: ReturnType<typeof useLocalFirstTrashRestoreDocument>;
    }
    function MetaProbe({ onReady }: { readonly onReady: (value: MetaHook) => void }): null {
      onReady({
        patchMeta: useLocalFirstPatchDocumentMeta(),
        trashRestore: useLocalFirstTrashRestoreDocument(),
      });
      return null;
    }
    const hook = await mountHook<MetaHook>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider
            engine={engine}
            replicaStore={replicaStore}
            outboxStore={outboxStore}
          >
            <MetaProbe onReady={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));
    await act(async () => {
      const result = await hook.patchMeta.mutateAsync({
        documentId: docId,
        title: "Offline Updated",
        spaceId: newSpace,
        pinned: true,
        addTags: ["beta"],
        removeTags: ["alpha"],
        propertiesPatch: { stage: "done" },
        triagePatch: { markedUnread: true },
        syncBacklinks: true,
      });
      expect(result.document?.title).toBe("Offline Updated");
      expect(result.document?.spaceId).toBe(newSpace);
      expect(result.document?.pinned).toBe(true);
      expect(result.document?.tags).toEqual(["beta"]);
      expect(result.document?.properties).toEqual({ keep: 1, stage: "done" });
      expect(result.document?.triage?.markedUnread).toBe(true);
      expect(result.mutationId).toBeTruthy();
    });
    const stored = await replicaStore.getEntity<DocumentRecord>("document", docId);
    expect(stored?.data.title).toBe("Offline Updated");
    expect(stored?.data.spaceId).toBe(newSpace);
    expect(qc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title).toBe(
      "Offline Updated",
    );
    const mutations = await outboxStore.listMutations();
    const patchMutation = mutations.find((mutation) => mutation.op.op === "object.patch");
    expect(patchMutation?.op).toMatchObject({
      op: "object.patch",
      entityType: "document",
      entityId: docId,
      patch: {
        title: "Offline Updated",
        spaceId: newSpace,
        pinned: true,
        addTags: ["beta"],
        removeTags: ["alpha"],
        propertiesPatch: { stage: "done" },
        triagePatch: { markedUnread: true },
        syncBacklinks: true,
      },
    });

    await act(async () => {
      const trashed = await hook.trashRestore.mutateAsync({ documentId: docId, action: "trash" });
      expect(trashed.document?.trashedAt).not.toBeNull();
      expect((await replicaStore.getEntity<DocumentRecord>("document", docId))?.data.trashedAt).not.toBeNull();
      const restored = await hook.trashRestore.mutateAsync({ documentId: docId, action: "restore" });
      expect(restored.document?.trashedAt).toBeNull();
      expect((await replicaStore.getEntity<DocumentRecord>("document", docId))?.data.trashedAt).toBeNull();
    });
    const afterLifecycle = await outboxStore.listMutations();
    expect(
      afterLifecycle.some(
        (mutation) =>
          mutation.op.op === "object.lifecycle" &&
          mutation.op.entityType === "document" &&
          mutation.op.entityId === docId,
      ),
    ).toBe(true);
  });

  test("local-first task mutations cover online REST fallback and offline create/update/complete/remove boundaries", async () => {
    const taskId = asTaskId("tsk_online_fallback");
    const wstId = asWorkflowStateId("wst_online_done");
    const onlineTask = makeTestTask({ id: taskId, spaceId: spcId, title: "Online Create", statusId: wstId });
    const updatedTask = makeTestTask({ id: taskId, spaceId: spcId, title: "Online Updated", statusId: wstId });
    const completedTask = makeTestTask({
      id: taskId,
      spaceId: spcId,
      title: "Online Completed",
      statusId: wstId,
      completedAt: FIXED_TEST_ISO,
    });
    const taskRequests: Array<{ readonly method: string; readonly path: string; readonly body: unknown }> = [];
    const onlineFetch: FetchLike = (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      const method = (init?.method ?? "GET").toUpperCase();
      const body: unknown =
        typeof init?.body === "string" && init.body.length > 0
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      taskRequests.push({ method, path: url.pathname, body });
      if (method === "POST" && url.pathname === "/api/v1/tasks") {
        return Promise.resolve(jsonResponse({ task: onlineTask }));
      }
      if (method === "PATCH" && url.pathname === `/api/v1/tasks/${taskId}`) {
        return Promise.resolve(jsonResponse({ task: updatedTask }));
      }
      if (method === "POST" && url.pathname === `/api/v1/tasks/${taskId}/complete`) {
        return Promise.resolve(jsonResponse({ task: completedTask }));
      }
      if (method === "DELETE" && url.pathname === `/api/v1/tasks/${taskId}`) {
        return Promise.resolve(jsonResponse({ deleted: true, id: taskId }));
      }
      return Promise.resolve(jsonResponse({}));
    };
    const onlineClient = createInkadeClient({ baseUrl: "http://127.0.0.1:4502", fetch: onlineFetch });
    const onlineQc = makeQueryClient();
    function TaskProbe({
      onReady,
    }: {
      readonly onReady: (value: ReturnType<typeof useLocalFirstTaskMutations>) => void;
    }): null {
      onReady(useLocalFirstTaskMutations());
      return null;
    }
    const onlineHook = await mountHook<ReturnType<typeof useLocalFirstTaskMutations>>((onReady) => (
      <QueryClientProvider client={onlineQc}>
        <InkadeSdkProvider client={onlineClient}>
          <TaskProbe onReady={onReady} />
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));
    await act(async () => {
      const created = await onlineHook.create.mutateAsync({
        input: { spaceId: spcId, title: "Online Create" },
      });
      expect(created.task?.id).toBe(taskId);
      expect(created.mutationId).toBeNull();
      const updated = await onlineHook.update.mutateAsync({
        taskId,
        patch: { title: "Online Updated" },
      });
      expect(updated.task?.title).toBe("Online Updated");
      expect(updated.mutationId).toBeNull();
      const completed = await onlineHook.complete.mutateAsync({ taskId });
      expect(completed.task?.completedAt).toBe(FIXED_TEST_ISO);
      expect(completed.mutationId).toBeNull();
      const removed = await onlineHook.remove.mutateAsync({ taskId });
      expect(removed.mutationId).toBeNull();
    });
    expect(taskRequests.map((request) => `${request.method} ${request.path}`)).toEqual([
      "POST /api/v1/tasks",
      `PATCH /api/v1/tasks/${taskId}`,
      `POST /api/v1/tasks/${taskId}/complete`,
      `DELETE /api/v1/tasks/${taskId}`,
    ]);
    expect(taskRequests[2]?.body).toEqual({ completed: true });

    const replicaStore = new MemoryReplicaStore("sdk_tasks_offline");
    const offlineTaskId = asTaskId("tsk_offline_mut");
    const spawnedTaskId = asTaskId("tsk_offline_spawned");
    const wstTodoId = asWorkflowStateId("wst_offline_todo");
    const wstDoneId = asWorkflowStateId("wst_offline_done");
    const todoState: WorkflowStateRecord = {
      id: wstTodoId,
      workspaceId: wsId,
      scopeType: "workspace",
      scopeId: null,
      name: "Todo",
      category: "unstarted",
      color: "#6b7280",
      position: 0,
      isDefault: true,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const doneState: WorkflowStateRecord = {
      ...todoState,
      id: wstDoneId,
      name: "Done",
      category: "completed",
      position: 1,
      isDefault: true,
    };
    const existingTask = makeTestTask({
      id: offlineTaskId,
      spaceId: spcId,
      statusId: wstTodoId,
      title: "Offline Existing",
      version: 5,
      recurrenceRule: "FREQ=DAILY",
    });
    const spawnedTask = makeTestTask({
      id: spawnedTaskId,
      spaceId: spcId,
      statusId: wstTodoId,
      title: "Offline Spawned",
      version: 2,
      spawnedNextTaskId: asTaskId("tsk_next_occurrence"),
    });
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("workflow_state", wstTodoId, todoState, {
        spaceId: null,
        scopeRootType: null,
        scopeRootId: null,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("workflow_state", wstDoneId, doneState, {
        spaceId: null,
        scopeRootType: null,
        scopeRootId: null,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("task", offlineTaskId, existingTask, {
        spaceId: spcId,
        scopeRootType: "task",
        scopeRootId: offlineTaskId,
        version: 5,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("task", spawnedTaskId, spawnedTask, {
        spaceId: spcId,
        scopeRootType: "task",
        scopeRootId: spawnedTaskId,
        version: 2,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);
    const { engine, outboxStore } = createOfflineEngineWithOutbox("sdk_tasks_offline", replicaStore);
    let syncNowCalls = 0;
    const originalSyncNow = engine.syncNow.bind(engine);
    Object.defineProperty(engine, "syncNow", {
      value: async () => {
        syncNowCalls += 1;
        return originalSyncNow();
      },
      configurable: true,
    });
    const offlineQc = makeQueryClient();
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:9996",
      fetch: () => Promise.reject(new Error("unused")),
    });
    const offlineHook = await mountHook<ReturnType<typeof useLocalFirstTaskMutations>>((onReady) => (
      <QueryClientProvider client={offlineQc}>
        <InkadeSdkProvider client={offlineClient}>
          <SyncEngineProvider
            engine={engine}
            replicaStore={replicaStore}
            outboxStore={outboxStore}
          >
            <TaskProbe onReady={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));
    let createdTaskId = asTaskId("tsk_offline_placeholder");
    await act(async () => {
      const created = await offlineHook.create.mutateAsync({
        input: { spaceId: spcId, title: "Created Offline", priority: "p1" },
        groupId: "grp_offline_create",
      });
      createdTaskId = created.task?.id ?? createdTaskId;
      expect(created.task?.title).toBe("Created Offline");
      expect(created.mutationId).toBeTruthy();
    });
    expect(offlineQc.getQueryData<TaskRecord>(inkadeQueryKeys.task(createdTaskId))?.title).toBe(
      "Created Offline",
    );
    const afterCreate = await outboxStore.listMutations();
    expect(
      afterCreate.some(
        (mutation) =>
          mutation.op.op === "object.upsert" &&
          mutation.op.entityType === "task" &&
          mutation.op.entityId === createdTaskId &&
          mutation.groupId === "grp_offline_create",
      ),
    ).toBe(true);

    await act(async () => {
      const updated = await offlineHook.update.mutateAsync({
        taskId: offlineTaskId,
        patch: { title: "Updated Offline" },
        baseVersion: 2,
      });
      expect(updated.task?.title).toBe("Updated Offline");
      expect(updated.mutationId).toBeTruthy();
    });
    const afterUpdate = await outboxStore.listMutations();
    const patchMutation = afterUpdate.find(
      (mutation) =>
        mutation.op.op === "object.patch" &&
        mutation.op.entityType === "task" &&
        mutation.op.entityId === offlineTaskId,
    );
    expect(patchMutation?.op.op === "object.patch" ? patchMutation.op.expectedVersion : null).toBe(5);
    if (patchMutation?.op.op !== "object.patch" || patchMutation.op.entityType !== "task") {
      throw new Error("Expected task patch mutation");
    }
    expect(patchMutation.op.patch.title).toBe("Updated Offline");

    await act(async () => {
      const completed = await offlineHook.complete.mutateAsync({ taskId: offlineTaskId });
      expect(completed.task?.completedAt).not.toBeNull();
      expect(completed.task?.statusId).toBe(wstDoneId);
      const spawnedCompleted = await offlineHook.complete.mutateAsync({ taskId: spawnedTaskId });
      expect(spawnedCompleted.task?.completedAt).not.toBeNull();
    });
    expect(syncNowCalls).toBe(0);
    const afterComplete = await outboxStore.listMutations();
    const completedPatch = afterComplete.find(
      (mutation) =>
        mutation.op.op === "object.patch" &&
        mutation.op.entityType === "task" &&
        mutation.op.entityId === offlineTaskId &&
        mutation.op.patch.completed === true,
    );
    expect(completedPatch).toBeDefined();
    if (completedPatch?.op.op !== "object.patch" || completedPatch.op.entityType !== "task") {
      throw new Error("Expected completed patch");
    }
    expect(completedPatch.op.patch.statusId).toBe(wstDoneId);

    await act(async () => {
      const removed = await offlineHook.remove.mutateAsync({ taskId: offlineTaskId });
      expect(removed.mutationId).toBeTruthy();
    });
    const trashedTask = await replicaStore.getEntity<TaskRecord>("task", offlineTaskId);
    expect(trashedTask).not.toBeNull();
    expect(trashedTask?.data.trashedAt).not.toBeNull();
    expect(offlineQc.getQueryData(inkadeQueryKeys.task(offlineTaskId))).toBeUndefined();
    await act(async () => {
      await offlineHook.remove.mutateAsync({ taskId: spawnedTaskId, hard: true });
    });
    expect(await replicaStore.getEntity("task", spawnedTaskId)).toBeNull();
  });

  test("pending-create registry and hook mirror outbox creates, ignore mismatched mutations, and settle with replica truth", async () => {
    resetPendingCreateForTests();
    const regId = asDocumentId("doc_pending_registry");
    let notifications = 0;
    const unsubscribe = subscribePendingCreate(() => {
      notifications += 1;
    });
    markPendingCreate(regId);
    expect(isPendingCreate(regId)).toBe(true);
    expect(notifications).toBe(1);
    markPendingCreate(regId);
    expect(notifications).toBe(1);
    clearPendingCreate(regId);
    expect(isPendingCreate(regId)).toBe(false);
    expect(notifications).toBe(2);
    clearPendingCreate(regId);
    expect(notifications).toBe(2);
    unsubscribe();
    resetPendingCreateForTests();

    function PendingProbe({
      documentId,
      onReady,
    }: {
      readonly documentId?: ReturnType<typeof asDocumentId> | undefined;
      readonly onReady: (value: boolean) => void;
    }): null {
      onReady(usePendingCreateEntity(documentId));
      return null;
    }
    async function mountPending(
      documentId: ReturnType<typeof asDocumentId>,
      mutations: readonly OutboxMutationRecord[],
      options: { readonly documentEntity?: DocumentRecord | undefined } = {},
    ): Promise<{
      readonly current: () => boolean;
      readonly replicaStore: MemoryReplicaStore;
      readonly getEntityCalls: () => number;
    }> {
      const replicaStore = new MemoryReplicaStore(`sdk_pending_${documentId}_replica`);
      if (options.documentEntity) {
        await replicaStore.applyEntriesMonotonic([
          buildReplicaEntityRecord("document", documentId, options.documentEntity, {
            spaceId: spcId,
            scopeRootType: "document",
            scopeRootId: documentId,
            version: 1,
            updatedAt: FIXED_TEST_ISO,
          }),
        ]);
      }
      const outboxStore = new MemoryOutboxStore(`sdk_pending_${documentId}_outbox`);
      for (const mutation of mutations) await outboxStore.enqueue(mutation);
      const { engine } = createOfflineEngineWithOutbox(`sdk_pending_${documentId}`, replicaStore);
      const qc = makeQueryClient();
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:9995",
        fetch: () => Promise.reject(new Error("unused")),
      });
      let entityCalls = 0;
      const originalGetEntity = replicaStore.getEntity.bind(replicaStore);
      Object.defineProperty(replicaStore, "getEntity", {
        value: async (entityType: OpenEntityType, entityId: string) => {
          if (entityType === "document" && entityId === documentId) entityCalls += 1;
          return originalGetEntity(entityType, entityId);
        },
        configurable: true,
      });
      const state = { value: false };
      const syncContext: SyncEngineContextValue = {
        engine,
        replicaStore,
        outboxStore,
        rebaseRegistry: createActiveEditorRebaseRegistry(),
        syncState: engine.getState(),
        protocolMismatchBlocked: false,
        blockedReason: null,
        protocolMismatch: null,
        recheckProtocolCompatibility: () => Promise.resolve(null),
        confirmDiscardProtocolMismatchAndResetReplica: () => Promise.resolve(null),
        exportAllNamespaceEscapeBundles: () => Promise.resolve([]),
      };
      await mountHook<boolean>((onReady) => (
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={client}>
            <SyncEngineContext.Provider value={syncContext}>
              <PendingProbe
                documentId={documentId}
                onReady={(value) => {
                  state.value = value;
                  onReady(value);
                }}
              />
            </SyncEngineContext.Provider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      ));
      await flushTick();
      return {
        current: () => state.value,
        replicaStore,
        getEntityCalls: () => entityCalls,
      };
    }

    const makeOutboxMutation = (
      key: string,
      op: SyncMutationOp,
    ): OutboxMutationRecord => ({
      mutationId: `mut_${key}`,
      clientId: "cli_pending",
      clientSeq: 1,
      partitionKey: key,
      dependsOn: [],
      op,
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    });

    const queuedDocId = asDocumentId("doc_pending_queued");
    const queued = await mountPending(queuedDocId, [
      makeOutboxMutation(`document:${queuedDocId}`, {
        op: "object.upsert",
        entityType: "document",
        entityId: queuedDocId,
        payload: {
          spaceId: spcId,
          kind: "article",
          title: "Pending Create",
          contentMarkdown: "",
        },
      }),
    ]);
    expect(queued.current()).toBe(true);
    expect(isPendingCreate(queuedDocId)).toBe(true);
    resetPendingCreateForTests();

    const patchOnlyId = asDocumentId("doc_pending_patch_only");
    const patchOnly = await mountPending(patchOnlyId, [
      makeOutboxMutation(`document:${patchOnlyId}`, {
        op: "object.patch",
        entityType: "document",
        entityId: patchOnlyId,
        patch: { title: "Patch Is Not Create" },
      }),
    ]);
    expect(patchOnly.current()).toBe(false);
    expect(isPendingCreate(patchOnlyId)).toBe(false);

    const wrongTypeId = asDocumentId("doc_pending_wrong_type");
    const wrongType = await mountPending(wrongTypeId, [
      makeOutboxMutation(`task:${wrongTypeId}`, {
        op: "object.upsert",
        entityType: "task",
        entityId: asTaskId(wrongTypeId),
        payload: { spaceId: spcId, title: "Task Is Not Document" },
      }),
    ]);
    expect(wrongType.current()).toBe(false);
    expect(isPendingCreate(wrongTypeId)).toBe(false);

    const otherDocId = asDocumentId("doc_pending_other_document");
    const otherDoc = await mountPending(otherDocId, [
      makeOutboxMutation("document:doc_pending_different", {
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_pending_different"),
        payload: {
          spaceId: spcId,
          kind: "article",
          title: "Other Document",
          contentMarkdown: "",
        },
      }),
    ]);
    expect(otherDoc.current()).toBe(false);
    expect(isPendingCreate(otherDocId)).toBe(false);

    const settledDocId = asDocumentId("doc_pending_settled");
    resetPendingCreateForTests();
    markPendingCreate(settledDocId);
    const settled = await mountPending(settledDocId, [], {
      documentEntity: makeTestDocument({
        id: settledDocId,
        kind: "article",
        title: "Settled Replica Row",
        spaceId: spcId,
      }),
    });
    expect(settled.current()).toBe(false);
    expect(isPendingCreate(settledDocId)).toBe(false);
    expect(settled.getEntityCalls()).toBeGreaterThan(0);

    const absentDocId = asDocumentId("doc_pending_absent");
    resetPendingCreateForTests();
    markPendingCreate(absentDocId);
    const absent = await mountPending(absentDocId, []);
    expect(absent.current()).toBe(true);
    expect(isPendingCreate(absentDocId)).toBe(true);

    const notPendingDocId = asDocumentId("doc_pending_not_marked");
    resetPendingCreateForTests();
    const notPending = await mountPending(notPendingDocId, [], {
      documentEntity: makeTestDocument({
        id: notPendingDocId,
        kind: "article",
        title: "Materialized Without Marker",
      }),
    });
    expect(notPending.current()).toBe(false);
    expect(notPending.getEntityCalls()).toBe(0);
    resetPendingCreateForTests();
  });

  test("local-first document meta carries expectedVersion into outbox ops and converges to server truth on VERSION_CONFLICT", async () => {
    const metaDocId = asDocumentId("doc_meta_local_first_expected");
    const replicaStore = new MemoryReplicaStore("sdk_meta_expected");
    const { engine, outboxStore } = createOfflineEngineWithOutbox("sdk_meta_expected", replicaStore);
    const baseDoc = makeTestDocument({
      id: metaDocId,
      kind: "article",
      spaceId: spcId,
      title: "Before Patch",
      version: 4,
    });
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", metaDocId, baseDoc, {
        spaceId: spcId,
        scopeRootType: "document",
        scopeRootId: metaDocId,
        version: 4,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);
    await replicaStore.putMeta({
      ...makeBootstrappedMeta(),
      protocolVersion: 3,
      workspaceSchemaVersion: 1,
    });
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4502",
      fetch: () => Promise.reject(new Error("offline")),
    });
    const qc = makeQueryClient();
    qc.setQueryData(inkadeQueryKeys.document(metaDocId), baseDoc);
    interface MetaHook {
      readonly patchMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
    }
    function MetaProbe({ onReady }: { readonly onReady: (value: MetaHook) => void }): null {
      onReady({ patchMeta: useLocalFirstPatchDocumentMeta() });
      return null;
    }
    const hook = await mountHook<MetaHook>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={offlineClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
            <MetaProbe onReady={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));
    await act(async () => {
      await hook.patchMeta.mutateAsync({
        documentId: metaDocId,
        title: "Optimistic Title",
        expectedVersion: 4,
      });
    });
    const mutations = await outboxStore.listMutations();
    const patchMutation = mutations.find(
      (m) => m.op.op === "object.patch" && m.op.entityType === "document",
    );
    expect(patchMutation?.op.op === "object.patch" ? patchMutation.op.expectedVersion : null).toBe(4);

    // Simulate the enqueue path surfacing a VERSION_CONFLICT (e.g. stale optimistic lock): the
    // hook must restore the authoritative server doc into query cache + replica.
    const latestDoc = makeTestDocument({
      id: metaDocId,
      kind: "article",
      spaceId: spcId,
      title: "Server Latest",
      version: 9,
    });
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4503",
      fetch: (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith(`/api/v1/documents/${metaDocId}`)) {
          return Promise.resolve(jsonResponse({ document: latestDoc }));
        }
        return Promise.resolve(jsonResponse({}));
      },
    });
    engine.enqueueMutation = () =>
      Promise.reject(new InkadeApiError(409, "VERSION_CONFLICT", "stale expectedVersion"));
    const conflictQc = makeQueryClient();
    conflictQc.setQueryData(inkadeQueryKeys.document(metaDocId), baseDoc);
    const conflictHook = await mountHook<MetaHook>((onReady) => (
      <QueryClientProvider client={conflictQc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
            <MetaProbe onReady={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));
    await act(async () => {
      let caught: unknown = null;
      try {
        await conflictHook.patchMeta.mutateAsync({
          documentId: metaDocId,
          title: "Stale Optimistic",
          expectedVersion: 4,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(InkadeApiError);
    });
    expect(conflictQc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(metaDocId))?.title).toBe(
      "Server Latest",
    );
    const converged = await replicaStore.getEntity<DocumentRecord>("document", metaDocId);
    const convergedData = converged?.data;
    expect(
      convergedData && typeof convergedData === "object" && "title" in convergedData
        ? convergedData.title
        : null,
    ).toBe("Server Latest");
  });

  test("useLocalFirstTaskMutations applies synchronous onMutate across !syncCtx?.engine and rolls back tasks + calendarEvents on 409/network errors", async () => {
    const task1Id = asTaskId("tsk_lf_opt_1");
    const task2Id = asTaskId("tsk_lf_opt_2");
    const wstOpen = asWorkflowStateId("wst_lf_opt_open");
    const wstDone = asWorkflowStateId("wst_lf_opt_done");
    const openState: WorkflowStateRecord = {
      id: wstOpen,
      workspaceId: wsId,
      scopeType: "workspace",
      scopeId: null,
      name: "Todo",
      category: "unstarted",
      color: "#6b7280",
      position: 0,
      isDefault: true,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const doneState: WorkflowStateRecord = {
      ...openState,
      id: wstDone,
      name: "Done",
      category: "completed",
      position: 1,
      isDefault: true,
    };
    const baseTask1 = makeTestTask({
      id: task1Id,
      spaceId: spcId,
      statusId: wstOpen,
      title: "Base One",
      priority: "p3",
      scheduledDate: "2026-12-10",
      scheduledStartMin: 540,
      durationMin: 30,
    });
    const baseTask2 = makeTestTask({
      id: task2Id,
      spaceId: spcId,
      statusId: wstOpen,
      title: "Base Two",
      priority: "p3",
      scheduledDate: "2026-12-11",
    });
    const extEvent: CalendarEventInstance = {
      id: "ext_lf_1",
      eventId: asCalendarEventId("cev_lf_1"),
      subscriptionId: asCalendarSubId("csub_lf_1"),
      subscriptionName: "Cal",
      color: "#3b82f6",
      uid: "uid_lf_1",
      title: "Sync Call",
      description: null,
      location: null,
      startAt: "2026-12-10T12:00:00.000Z",
      endAt: "2026-12-10T12:30:00.000Z",
      allDay: false,
      timezone: "UTC",
      recurring: false,
      readOnly: true,
    };

    let resolveFetch!: (res: Response) => void;
    let rejectFetch!: (err: Error) => void;
    let mode: "defer" | "promote_ok" = "defer";
    const fetchMock: FetchLike = (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      const method = (init?.method ?? "GET").toUpperCase();
      if (mode === "promote_ok") {
        if (method === "POST" && url.pathname === "/api/v1/tasks") {
          return Promise.resolve(
            jsonResponse({
              task: makeTestTask({
                id: asTaskId("tsk_promoted_server"),
                spaceId: spcId,
                statusId: wstOpen,
                title: "Promoted Server",
                scheduledDate: "2026-12-13",
              }),
            }),
          );
        }
        if (method === "POST" && url.pathname === "/api/v1/entity-links") {
          return Promise.resolve(
            jsonResponse({
              link: {
                id: lnkId,
                workspaceId: wsId,
                srcType: "task",
                srcId: "tsk_promoted_server",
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
              },
            }),
          );
        }
      }
      return new Promise<Response>((resolve, reject) => {
        resolveFetch = resolve;
        rejectFetch = reject;
      });
    };

    const qc = makeQueryClient();
    const listKey = inkadeQueryKeys.tasks({ includeCompleted: true });
    const calKey = inkadeQueryKeys.calendarEvents({ start: "2026-12-01", end: "2026-12-31" });
    qc.setQueryData(inkadeQueryKeys.workflowStates({}), [openState, doneState]);
    qc.setQueryData(inkadeQueryKeys.task(task1Id), baseTask1);
    qc.setQueryData(inkadeQueryKeys.task(task2Id), baseTask2);
    qc.setQueryData(listKey, [baseTask1, baseTask2]);
    qc.setQueryData<CalendarScheduleOverview>(calKey, {
      events: [extEvent],
      tasks: [baseTask1, baseTask2].map((t) => ({
        taskId: t.id,
        taskKey: t.taskKey,
        spaceId: t.spaceId,
        projectId: t.projectId,
        statusId: t.statusId,
        priority: t.priority,
        title: t.title,
        scheduledDate: t.scheduledDate,
        scheduledEndDate: null,
        scheduledSlot: t.scheduledSlot,
        scheduledStartMin: t.scheduledStartMin,
        durationMin: t.durationMin,
        dueDate: t.dueDate,
        dueTimeMin: t.dueTimeMin,
        recurrenceRule: t.recurrenceRule,
        completedAt: t.completedAt,
        canceledAt: t.canceledAt,
      })),
    });

    const callerTrace: string[] = [];
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4520", fetch: fetchMock });
    let hook!: ReturnType<typeof useLocalFirstTaskMutations>;
    function Probe(): null {
      hook = useLocalFirstTaskMutations({
        update: {
          onMutate: () => {
            callerTrace.push("update:onMutate");
            return { k: "u1" };
          },
          onError: (_err, _vars, ctx) => {
            callerTrace.push(`update:onError:${String((ctx as { k?: string } | undefined)?.k)}`);
          },
          onSettled: (_d, _e, _v, ctx) => {
            callerTrace.push(`update:onSettled:${String((ctx as { k?: string } | undefined)?.k)}`);
          },
        },
      });
      return null;
    }

    await mountHook<null>((onReady) => {
      onReady(null);
      return (
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={client}>
            <Probe />
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    });

    // Update: synchronous optimistic patch + 409 rollback
    let pendingPromise!: Promise<unknown>;
    act(() => {
      pendingPromise = hook.update
        .mutateAsync({ taskId: task1Id, patch: { title: "Optimistic Rename", priority: "p1" } })
        .catch((err: unknown) => err);
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.title).toBe("Optimistic Rename");
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === task1Id)?.title,
    ).toBe("Optimistic Rename");
    await act(async () => {
      await Promise.resolve();
      resolveFetch(apiErrorResponse(409, "CONFLICT", "stale"));
      await pendingPromise;
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.title).toBe("Base One");
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === task1Id)?.title,
    ).toBe("Base One");
    expect(callerTrace).toEqual(["update:onMutate", "update:onError:u1", "update:onSettled:u1"]);

    // Complete: default calendarEvents (includeCompleted !== false) retains completed item while
    // explicit includeCompleted: false removes it optimistically; network failure rolls both back
    const closedCalKey = inkadeQueryKeys.calendarEvents({
      start: "2026-12-01",
      end: "2026-12-31",
      includeCompleted: false,
    } as never);
    qc.setQueryData<CalendarScheduleOverview>(
      closedCalKey,
      qc.getQueryData<CalendarScheduleOverview>(calKey),
    );
    act(() => {
      pendingPromise = hook.complete
        .mutateAsync({ taskId: task1Id, completed: true })
        .catch((err: unknown) => err);
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.completedAt).not.toBeNull();
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === task1Id)
        ?.completedAt,
    ).not.toBeNull();
    expect(
      qc.getQueryData<CalendarScheduleOverview>(closedCalKey)?.tasks.some((t) => t.taskId === task1Id),
    ).toBe(false);
    await act(async () => {
      await Promise.resolve();
      rejectFetch(new TypeError("network down"));
      await pendingPromise;
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.completedAt).toBeNull();
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === task1Id)
        ?.completedAt,
    ).toBeNull();
    expect(
      qc.getQueryData<CalendarScheduleOverview>(closedCalKey)?.tasks.some((t) => t.taskId === task1Id),
    ).toBe(true);
    qc.removeQueries({ queryKey: closedCalKey, exact: true });

    // BatchUpdate: synchronous patch + 409 rollback
    act(() => {
      pendingPromise = hook.batchUpdate
        .mutateAsync({ input: { taskIds: [task1Id, task2Id], priority: "p1" } })
        .catch((err: unknown) => err);
    });
    expect(qc.getQueryData<TaskRecord[]>(listKey)?.every((t) => t.priority === "p1")).toBe(true);
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.every((t) => t.priority === "p1"),
    ).toBe(true);
    await act(async () => {
      await Promise.resolve();
      resolveFetch(apiErrorResponse(409, "CONFLICT", "batch conflict"));
      await pendingPromise;
    });
    expect(qc.getQueryData<TaskRecord[]>(listKey)?.every((t) => t.priority === "p3")).toBe(true);
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.every((t) => t.priority === "p3"),
    ).toBe(true);

    // Create + Remove: synchronous patch + 409 rollback
    act(() => {
      pendingPromise = hook.create
        .mutateAsync({ input: { spaceId: spcId, title: "Temp Task", scheduledDate: "2026-12-12" } })
        .catch((err: unknown) => err);
    });
    expect(qc.getQueryData<TaskRecord[]>(listKey)?.some((t) => t.title === "Temp Task")).toBe(true);
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.some((t) => t.title === "Temp Task"),
    ).toBe(true);
    await act(async () => {
      await Promise.resolve();
      resolveFetch(apiErrorResponse(409, "CONFLICT", "create conflict"));
      await pendingPromise;
    });
    expect(qc.getQueryData<TaskRecord[]>(listKey)?.some((t) => t.title === "Temp Task")).toBe(false);
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.some((t) => t.title === "Temp Task"),
    ).toBe(false);

    act(() => {
      pendingPromise = hook.remove.mutateAsync({ taskId: task2Id }).catch((err: unknown) => err);
    });
    expect(qc.getQueryData(inkadeQueryKeys.task(task2Id))).toBeUndefined();
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.some((t) => t.taskId === task2Id),
    ).toBe(false);
    await act(async () => {
      await Promise.resolve();
      resolveFetch(apiErrorResponse(409, "CONFLICT", "delete conflict"));
      await pendingPromise;
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task2Id))?.title).toBe("Base Two");
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.some((t) => t.taskId === task2Id),
    ).toBe(true);

    // promoteChecklistWithLink online REST fallback reconciles canonical server task ID
    mode = "promote_ok";
    await act(async () => {
      const promoted = await hook.promoteChecklistWithLink.mutateAsync({
        sourceDocumentId: docId,
        input: { spaceId: spcId, title: "Promoted Server", scheduledDate: "2026-12-13" },
      });
      expect(promoted.task.id).toBe(asTaskId("tsk_promoted_server"));
    });
    expect(
      qc.getQueryData<TaskRecord[]>(listKey)?.some((t) => t.id === asTaskId("tsk_promoted_server")),
    ).toBe(true);
  });

  test("recurring task completion & batchUpdate run syncNow() non-blockingly and Sync enqueue failures roll back caches", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_recur_nonblock");
    await replicaStore.putMeta(makeBootstrappedMeta());
    const recurTaskId = asTaskId("tsk_recur_nonblock_1");
    const wstTodo = asWorkflowStateId("wst_recur_todo");
    const wstDone = asWorkflowStateId("wst_recur_done");
    const todoState: WorkflowStateRecord = {
      id: wstTodo,
      workspaceId: wsId,
      scopeType: "workspace",
      scopeId: null,
      name: "Todo",
      category: "unstarted",
      color: "#6b7280",
      position: 0,
      isDefault: true,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const doneState: WorkflowStateRecord = {
      ...todoState,
      id: wstDone,
      name: "Done",
      category: "completed",
      position: 1,
      isDefault: true,
    };
    const recurTask = makeTestTask({
      id: recurTaskId,
      spaceId: spcId,
      statusId: wstTodo,
      title: "Recurring Sync Task",
      recurrenceRule: "daily",
      scheduledDate: "2026-12-10",
      version: 1,
    });
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("workflow_state", wstTodo, todoState, {
        spaceId: null,
        scopeRootType: null,
        scopeRootId: null,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("workflow_state", wstDone, doneState, {
        spaceId: null,
        scopeRootType: null,
        scopeRootId: null,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("task", recurTaskId, recurTask, {
        spaceId: spcId,
        scopeRootType: "task",
        scopeRootId: recurTaskId,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);

    const outboxStore = new MemoryOutboxStore("sdk_recur_nonblock");
    let syncNowInvocations = 0;
    let resolveSyncNow!: () => void;
    let syncNowPromise!: Promise<void>;
    const engine = new SyncEngine({
      namespace: "sdk_recur_nonblock",
      clientId: "cli_recur_nonblock",
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      transport: {
        whoami: () => Promise.reject(new TypeError("unused")),
        pull: () => Promise.reject(new TypeError("unused")),
        push: () => Promise.reject(new TypeError("unused")),
        checksums: () => Promise.reject(new TypeError("unused")),
        uploadBlobChunk: () => Promise.reject(new TypeError("unused")),
        getOversizeEntity: () => Promise.reject(new TypeError("unused")),
        uploadAttachment: () => Promise.reject(new TypeError("unused")),
      },
      initialOnline: true,
    });
    Object.defineProperty(engine, "syncNow", {
      value: () => {
        syncNowInvocations += 1;
        syncNowPromise = new Promise<void>((resolve) => {
          resolveSyncNow = resolve;
        });
        return syncNowPromise.then(() => ({
          pushed: 0,
          pulled: 0,
          conflicts: 0,
          deadLetters: 0,
        }));
      },
      configurable: true,
    });

    const qc = makeQueryClient();
    qc.setQueryData(inkadeQueryKeys.workflowStates({}), [todoState, doneState]);
    qc.setQueryData(inkadeQueryKeys.task(recurTaskId), recurTask);
    qc.setQueryData(inkadeQueryKeys.tasks({ includeCompleted: true }), [recurTask]);
    const calKey = inkadeQueryKeys.calendarEvents({ start: "2026-12-01", end: "2026-12-31" });
    qc.setQueryData<CalendarScheduleOverview>(calKey, {
      events: [],
      tasks: [
        {
          taskId: recurTaskId,
          taskKey: null,
          spaceId: spcId,
          projectId: null,
          statusId: wstTodo,
          priority: "none",
          title: "Recurring Sync Task",
          scheduledDate: "2026-12-10",
          scheduledEndDate: null,
          scheduledSlot: null,
          scheduledStartMin: null,
          durationMin: null,
          dueDate: null,
          dueTimeMin: null,
          recurrenceRule: "daily",
          completedAt: null,
          canceledAt: null,
        },
      ],
    });

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4521",
      fetch: () => Promise.reject(new Error("unused")),
    });
    let hook!: ReturnType<typeof useLocalFirstTaskMutations>;
    function Probe(): null {
      hook = useLocalFirstTaskMutations();
      return null;
    }
    await mountHook<null>((onReady) => {
      onReady(null);
      return (
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={client}>
            <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
              <Probe />
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    });

    // complete.mutateAsync resolves IMMEDIATELY without awaiting slow syncNow()
    let syncSettled = false;
    await act(async () => {
      const completed = await hook.complete.mutateAsync({ taskId: recurTaskId, completed: true });
      void syncNowPromise.then(() => {
        syncSettled = true;
      });
      expect(completed.task?.completedAt).not.toBeNull();
      expect(syncNowInvocations).toBe(1);
      expect(syncSettled).toBe(false);
    });
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === recurTaskId)
        ?.completedAt,
    ).not.toBeNull();

    // Let background syncNow() resolve after spawning next occurrence in replicaStore
    const nextOccId = asTaskId("tsk_recur_next_occ");
    const nextOcc = makeTestTask({
      id: nextOccId,
      spaceId: spcId,
      statusId: wstTodo,
      title: "Recurring Sync Task",
      recurrenceRule: "daily",
      scheduledDate: "2026-12-11",
    });
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("task", nextOccId, nextOcc, {
        spaceId: spcId,
        scopeRootType: "task",
        scopeRootId: nextOccId,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);
    await act(async () => {
      resolveSyncNow();
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(syncSettled).toBe(true);
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.some((t) => t.taskId === nextOccId),
    ).toBe(true);

    // batchUpdate on recurring task also triggers non-blocking syncNow(), resolves statusId, carries expectedVersion, and handles uncached IDs cleanly
    const nextOccBeforeBatch = await replicaStore.getEntity<TaskRecord>("task", nextOccId);
    expect(nextOccBeforeBatch).not.toBeNull();
    let batchSyncSettled = false;
    await act(async () => {
      const res = await hook.batchUpdate.mutateAsync({
        input: { taskIds: [nextOccId], completed: true },
      });
      void syncNowPromise.then(() => {
        batchSyncSettled = true;
      });
      expect(res.updated).toHaveLength(1);
      expect(res.updated[0]?.statusId).toBe(wstDone);
      expect(syncNowInvocations).toBe(2);
      expect(batchSyncSettled).toBe(false);
    });
    const outboxAfterBatch = await outboxStore.listMutations();
    const batchPatchMut = outboxAfterBatch.find(
      (m) => m.op.op === "object.patch" && m.op.entityId === nextOccId,
    );
    expect(batchPatchMut?.op.op === "object.patch" ? batchPatchMut.op.expectedVersion : null).toBe(1);
    expect(
      batchPatchMut?.op.op === "object.patch" && batchPatchMut.op.entityType === "task"
        ? batchPatchMut.op.patch.statusId
        : null,
    ).toBe(wstDone);
    await act(async () => {
      resolveSyncNow();
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(batchSyncSettled).toBe(true);

    // Explicit statusId in batchUpdate must NOT be overwritten by completed category resolution
    const explicitStateId = asWorkflowStateId("wst_recur_explicit");
    await act(async () => {
      const res = await hook.batchUpdate.mutateAsync({
        input: { taskIds: [nextOccId], completed: false, statusId: explicitStateId },
      });
      expect(res.updated[0]?.statusId).toBe(explicitStateId);
    });

    // batchUpdate on uncached taskId skips empty replica applyEntriesMonotonic
    let applyCount = 0;
    const origApply = replicaStore.applyEntriesMonotonic.bind(replicaStore);
    Object.defineProperty(replicaStore, "applyEntriesMonotonic", {
      value: (entries: Parameters<typeof origApply>[0]) => {
        applyCount += 1;
        return origApply(entries);
      },
      configurable: true,
    });
    await act(async () => {
      const res = await hook.batchUpdate.mutateAsync({
        input: { taskIds: [asTaskId("tsk_missing_from_replica")], priority: "p2" },
      });
      expect(res.updated).toHaveLength(0);
    });
    expect(applyCount).toBe(0);

    // Sync enqueue failure rolls back synchronous optimistic patch on task + calendarEvents
    engine.enqueueMutation = () => Promise.reject(new InkadeApiError(409, "VERSION_CONFLICT", "stale"));
    let caughtErr: unknown;
    await act(async () => {
      try {
        await hook.update.mutateAsync({ taskId: nextOccId, patch: { title: "Should Rollback" } });
      } catch (err) {
        caughtErr = err;
      }
    });
    expect(caughtErr).toBeInstanceOf(InkadeApiError);
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(nextOccId))?.title).toBe(
      "Recurring Sync Task",
    );
  });

  test("concurrent useLocalFirstTaskMutations: task B succeeds while task A fails -> A rolls back to old value and B stays intact in both !syncCtx and Sync modes", async () => {
    const taskAId = asTaskId("tsk_conc_a");
    const taskBId = asTaskId("tsk_conc_b");
    const taskA = makeTestTask({
      id: taskAId,
      spaceId: spcId,
      title: "Conc A Old",
      scheduledDate: "2026-12-10",
      orderKey: "a0",
      version: 1,
    });
    const taskB = makeTestTask({
      id: taskBId,
      spaceId: spcId,
      title: "Conc B Old",
      scheduledDate: "2026-12-11",
      orderKey: "a1",
      version: 1,
    });

    // 1. !syncCtx?.engine online mode
    const resolvers = new Map<string, (resp: Response) => void>();
    const fetchMock: FetchLike = (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      if ((init?.method ?? "GET").toUpperCase() === "PATCH" && url.pathname.startsWith("/api/v1/tasks/")) {
        const id = url.pathname.split("/").pop()!;
        return new Promise<Response>((resolve) => {
          resolvers.set(id, resolve);
        });
      }
      return Promise.resolve(jsonResponse({}));
    };
    const qcOnline = makeQueryClient();
    const listKey = inkadeQueryKeys.tasks({ includeCompleted: true });
    const calKey = inkadeQueryKeys.calendarEvents({ start: "2026-12-01", end: "2026-12-31" });
    qcOnline.setQueryData(inkadeQueryKeys.task(taskAId), taskA);
    qcOnline.setQueryData(inkadeQueryKeys.task(taskBId), taskB);
    qcOnline.setQueryData(listKey, [taskA, taskB]);
    qcOnline.setQueryData<CalendarScheduleOverview>(calKey, {
      events: [],
      tasks: [taskA, taskB].map((t) => ({
        taskId: t.id,
        taskKey: t.taskKey,
        spaceId: t.spaceId,
        projectId: t.projectId,
        statusId: t.statusId,
        priority: t.priority,
        title: t.title,
        scheduledDate: t.scheduledDate,
        scheduledEndDate: null,
        scheduledSlot: t.scheduledSlot,
        scheduledStartMin: t.scheduledStartMin,
        durationMin: t.durationMin,
        dueDate: t.dueDate,
        dueTimeMin: t.dueTimeMin,
        recurrenceRule: t.recurrenceRule,
        completedAt: t.completedAt,
        canceledAt: t.canceledAt,
      })),
    });
    const onlineClient = createInkadeClient({ baseUrl: "http://127.0.0.1:4522", fetch: fetchMock });
    let onlineHook!: ReturnType<typeof useLocalFirstTaskMutations>;
    function OnlineProbe(): null {
      onlineHook = useLocalFirstTaskMutations();
      return null;
    }
    await mountHook<null>((onReady) => {
      onReady(null);
      return (
        <QueryClientProvider client={qcOnline}>
          <InkadeSdkProvider client={onlineClient}>
            <OnlineProbe />
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    });

    let pA!: Promise<unknown>;
    let pB!: Promise<unknown>;
    act(() => {
      pA = onlineHook.update
        .mutateAsync({ taskId: taskAId, patch: { title: "Conc A Optimistic" } })
        .catch((e: unknown) => e);
      pB = onlineHook.update
        .mutateAsync({ taskId: taskBId, patch: { title: "Conc B Optimistic" } })
        .catch((e: unknown) => e);
    });
    await act(async () => {
      await Promise.resolve();
      resolvers.get(taskBId)!(jsonResponse({ task: { ...taskB, title: "Conc B Committed", version: 2 } }));
      await pB;
    });
    await act(async () => {
      await Promise.resolve();
      resolvers.get(taskAId)!(apiErrorResponse(409, "CONFLICT", "Version mismatch"));
      await pA;
    });
    expect(qcOnline.getQueryData<TaskRecord>(inkadeQueryKeys.task(taskAId))?.title).toBe("Conc A Old");
    expect(qcOnline.getQueryData<TaskRecord>(inkadeQueryKeys.task(taskBId))?.title).toBe("Conc B Committed");
    expect(qcOnline.getQueryData<TaskRecord[]>(listKey)?.find((t) => t.id === taskBId)?.title).toBe(
      "Conc B Committed",
    );
    expect(
      qcOnline.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === taskBId)
        ?.title,
    ).toBe("Conc B Committed");

    // 2. Sync-enabled mode: task B enqueues + persists to replica while task A enqueue fails -> A rolls back to replica old value and B stays new
    const replicaStore = new MemoryReplicaStore("sdk_conc_sync");
    await replicaStore.putMeta(makeBootstrappedMeta());
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("task", taskAId, taskA, {
        spaceId: spcId,
        scopeRootType: "task",
        scopeRootId: taskAId,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("task", taskBId, taskB, {
        spaceId: spcId,
        scopeRootType: "task",
        scopeRootId: taskBId,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);
    const outboxStore = new MemoryOutboxStore("sdk_conc_sync");
    const engine = new SyncEngine({
      namespace: "sdk_conc_sync",
      clientId: "cli_conc_sync",
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      transport: {
        whoami: () => Promise.reject(new TypeError("unused")),
        pull: () => Promise.reject(new TypeError("unused")),
        push: () => Promise.reject(new TypeError("unused")),
        checksums: () => Promise.reject(new TypeError("unused")),
        uploadBlobChunk: () => Promise.reject(new TypeError("unused")),
        getOversizeEntity: () => Promise.reject(new TypeError("unused")),
        uploadAttachment: () => Promise.reject(new TypeError("unused")),
      },
      initialOnline: false,
    });
    const origEnqueue = engine.enqueueMutation.bind(engine);
    const deferredEnqueue = new Map<
      string,
      { readonly resolve: () => void; readonly reject: (err: Error) => void }
    >();
    Object.defineProperty(engine, "enqueueMutation", {
      value: (op: SyncMutationOp, opts?: { readonly groupId?: string }) => {
        if ("entityId" in op && op.entityId === taskAId) {
          return new Promise<OutboxMutationRecord>((resolve, reject) => {
            deferredEnqueue.set(taskAId, {
              resolve: () => void origEnqueue(op, opts).then(resolve, reject),
              reject,
            });
          });
        }
        return origEnqueue(op, opts);
      },
      configurable: true,
    });

    const qcSync = makeQueryClient();
    qcSync.setQueryData(inkadeQueryKeys.task(taskAId), taskA);
    qcSync.setQueryData(inkadeQueryKeys.task(taskBId), taskB);
    qcSync.setQueryData(listKey, [taskA, taskB]);
    qcSync.setQueryData<CalendarScheduleOverview>(calKey, {
      events: [],
      tasks: [taskA, taskB].map((t) => ({
        taskId: t.id,
        taskKey: t.taskKey,
        spaceId: t.spaceId,
        projectId: t.projectId,
        statusId: t.statusId,
        priority: t.priority,
        title: t.title,
        scheduledDate: t.scheduledDate,
        scheduledEndDate: null,
        scheduledSlot: t.scheduledSlot,
        scheduledStartMin: t.scheduledStartMin,
        durationMin: t.durationMin,
        dueDate: t.dueDate,
        dueTimeMin: t.dueTimeMin,
        recurrenceRule: t.recurrenceRule,
        completedAt: t.completedAt,
        canceledAt: t.canceledAt,
      })),
    });

    let syncHook!: ReturnType<typeof useLocalFirstTaskMutations>;
    function SyncProbe(): null {
      syncHook = useLocalFirstTaskMutations();
      return null;
    }
    await mountHook<null>((onReady) => {
      onReady(null);
      return (
        <QueryClientProvider client={qcSync}>
          <InkadeSdkProvider client={onlineClient}>
            <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
              <SyncProbe />
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    });

    let syncPA!: Promise<unknown>;
    let syncPB!: Promise<unknown>;
    act(() => {
      syncPA = syncHook.update
        .mutateAsync({ taskId: taskAId, patch: { title: "Sync A Optimistic" } })
        .catch((e: unknown) => e);
      syncPB = syncHook.update
        .mutateAsync({ taskId: taskBId, patch: { title: "Sync B Optimistic" } })
        .catch((e: unknown) => e);
    });
    await act(async () => {
      await syncPB;
    });
    await act(async () => {
      await Promise.resolve();
      deferredEnqueue.get(taskAId)!.reject(new InkadeApiError(409, "VERSION_CONFLICT", "stale"));
      await syncPA;
    });

    expect(qcSync.getQueryData<TaskRecord>(inkadeQueryKeys.task(taskAId))?.title).toBe("Conc A Old");
    expect(qcSync.getQueryData<TaskRecord>(inkadeQueryKeys.task(taskBId))?.title).toBe("Sync B Optimistic");
    expect(qcSync.getQueryData<TaskRecord[]>(listKey)?.find((t) => t.id === taskAId)?.title).toBe(
      "Conc A Old",
    );
    expect(qcSync.getQueryData<TaskRecord[]>(listKey)?.find((t) => t.id === taskBId)?.title).toBe(
      "Sync B Optimistic",
    );
    expect(
      qcSync.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === taskBId)
        ?.title,
    ).toBe("Sync B Optimistic");
  });
});
