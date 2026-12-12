import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asAttachmentId,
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
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type OutlineNode,
  type PaginatedEntityCommentsResponse,
  type PaginatedTaskListResponse,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type ProjectWithTaskStats,
  type Space,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type ReplicaSyncMeta,
  type SyncTransport,
} from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { createInkadeClient, type FetchLike } from "../../client.ts";
import { FIXED_TEST_ISO, jsonResponse } from "../../test-helpers.ts";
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
import { buildReplicaEntityRecord } from "../replica/replica-readers.ts";
import { readReplicaWorkspaceSummary } from "../replica/replica-summary.ts";
import { SyncEngineProvider } from "../sync-provider.tsx";
import {
  useLocalFirstEntityCommentMutations,
  useLocalFirstEntityLinkMutations,
  useLocalFirstEntityPropertyMutations,
  useLocalFirstProjectMutations,
  useLocalFirstTaskMutations,
  useLocalFirstWorkflowMutations,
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

      const updatedProj = await bundle.projects.update.mutateAsync({
        projectId: prjId,
        patch: { name: "Kernel Launch V2", status: "in_progress", archived: false },
      });
      expect(updatedProj.project?.name).toBe("Kernel Launch V2");
      const cachedAfterUpdate = qc.getQueryData<ProjectWithTaskStats>(inkadeQueryKeys.project(prjId));
      expect(cachedAfterUpdate?.taskStats).toEqual({ totalTaskCount: 0, completedTaskCount: 0 });

      const createdMls = await bundle.projects.upsertMilestone.mutateAsync({
        projectId: prjId,
        milestoneId: mlsId,
        input: { name: "M1", description: "First" },
      });
      expect(createdMls.milestone?.id).toBe(mlsId);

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

    invalidatedPrefixes.length = 0;
    await hydrateQueryClientFromReplica(qc, replicaStore, { online: true });
    expect(invalidatedPrefixes).toContain(JSON.stringify(inkadeQueryKeys.tasksPrefix()));
    expect(invalidatedPrefixes).toContain(JSON.stringify(inkadeQueryKeys.workspaceSummary()));
    invalidatedPrefixes.length = 0;
    await hydrateQueryClientFromReplica(qc, replicaStore, { online: true });
    expect(invalidatedPrefixes.length).toBe(0);
  });
});
