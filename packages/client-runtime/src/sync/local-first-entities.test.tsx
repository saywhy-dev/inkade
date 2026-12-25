import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asCalendarEventId,
  asCalendarSubId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asOutlineNodeId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asWorkflowStateId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type AttachmentRecord,
  type CalendarEventInstance,
  type CalendarScheduleOverview,
  type DocumentRecord,
  type DocumentSummary,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type OpenEntityType,
  type OutlineNode,
  type PaginatedDocumentListResponse,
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
import { QueryClient, QueryClientProvider, QueryObserver, type InfiniteData } from "@tanstack/react-query";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { createInkadeClient, type DailyOutlineResponse, type FetchLike } from "@inkade/sdk";
import { InkadeApiError } from "@inkade/sdk";
import {
  apiErrorResponse,
  FIXED_TEST_ISO,
  jsonResponse,
  makeTestDocument,
  makeTestTask,
} from "../test-helpers/index.ts";
import {
  useArchiveProjectMutation,
  useCreateProjectMilestoneMutation,
  useCreateProjectMutation,
  useDeleteProjectMilestoneMutation,
  useDeleteProjectMutation,
  useUpdateProjectMilestoneMutation,
  useUpdateProjectMutation,
} from "../mutations/projects.ts";
import { inkadeInvalidations } from "@inkade/sdk";
import { inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { useInkadeAttachments } from "../queries/attachments-artifacts.ts";
import { hydrateQueryClientFromReplica } from "../replica/replica-hydrate.ts";
import { syncInboxFeedCachesFromReplica } from "../replica/replica-inbox-feed-sync.ts";
import { buildReplicaEntityRecord, readReplicaObjectBlobs } from "../replica/replica-readers.ts";
import { readReplicaWorkspaceSummary } from "../replica/replica-summary.ts";
import { SyncEngineContext, SyncEngineProvider, type SyncEngineContextValue } from "../sync-provider.tsx";
import {
  clearPendingCreate,
  createActiveEditorRebaseRegistry,
  executeDocumentWriteWithAttachments,
  isPendingCreate,
  markPendingCreate,
  resetPendingCreateForTests,
  subscribePendingCreate,
  useLocalFirstCreateDocument,
  useLocalFirstDailyAppend,
  useLocalFirstEntityCommentMutations,
  useLocalFirstEntityLinkMutations,
  useLocalFirstEntityPropertyMutations,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstProjectMutations,
  useLocalFirstSaveDocumentContent,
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

function makeBootstrappedMeta(): ReplicaSyncMeta {
  return {
    key: "primary",
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    syncEpoch: "epoch_1",
    lastSeq: 5,
    scopeHash: "scope_1",
    bootstrapComplete: true,
    bootstrapPhase: "full",
    bootstrapStartSeq: 0,
    bootstrapCursor: null,
    lastChecksumAt: Date.now(),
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
    for (const key of DOM_KEYS) {
      const prev = savedDescriptors.get(key);
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    }
    savedDescriptors.clear();
  }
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
          trustTier: "owner_authored",
          ownerAttestedAt: null,
          ownerAttestedBy: null,
          ownerAttestedHash: null,
          triage: null,
          icon: null,
          docStatus: null,
          sourceUrl: null,
          sourceMeta: null,
          properties: null,
          trashGeneration: null,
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
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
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
      noteMarkdown: "",
      noteText: "",
      checked: false,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      mirrorOfNodeId: null,
      mirrorCount: null,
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
          trustTier: "owner_authored",
          ownerAttestedAt: null,
          ownerAttestedBy: null,
          ownerAttestedHash: null,
          triage: null,
          icon: null,
          docStatus: null,
          sourceUrl: null,
          sourceMeta: null,
          properties: null,
          trashGeneration: null,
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
      extractedText: null,
      extractionStatus: "none",
      uploadedByActorKey: null,
      draftLeaseExpiresAt: null,
      deletedAt: null,
    };
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("workspace", wsId, { id: wsId, name: "Main", slug: "main", ownerUserId: "usr_1", createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO }, { spaceId: null, scopeRootType: "workspace", scopeRootId: wsId, version: 1, updatedAt: FIXED_TEST_ISO }),
      buildReplicaEntityRecord("space", spcId, { id: spcId, workspaceId: wsId, parentId: null, slug: "inbox", name: "Inbox", icon: null, color: null, defaultKind: null, guidanceDocId: null, sortOrder: 0, archivedAt: null, createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO }, { spaceId: spcId, scopeRootType: "space", scopeRootId: spcId, version: 1, updatedAt: FIXED_TEST_ISO }),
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

    const activeTasksObs = new QueryObserver(qc, { queryKey: tasksFilterKey, queryFn: () => [], staleTime: Infinity });
    const activeSummaryObs = new QueryObserver(qc, { queryKey: inkadeQueryKeys.workspaceSummary(), queryFn: () => null, staleTime: Infinity });
    const unsubTasks = activeTasksObs.subscribe(() => undefined);
    const unsubSummary = activeSummaryObs.subscribe(() => undefined);

    invalidatedPrefixes.length = 0;
    await hydrateQueryClientFromReplica(qc, replicaStore, {
      online: true,
      delta: { upserts: [{ entityType: "task", entityId: parentTaskId }] },
    });
    expect(invalidatedPrefixes).toContain(JSON.stringify(inkadeQueryKeys.tasksPrefix()));
    expect(invalidatedPrefixes).toContain(JSON.stringify(inkadeQueryKeys.workspaceSummary()));
    expect(qc.getQueryState(tasksInfiniteKey)?.isInvalidated).toBe(true);
    invalidatedPrefixes.length = 0;
    await hydrateQueryClientFromReplica(qc, replicaStore, { online: true, delta: {} });
    expect(invalidatedPrefixes.length).toBe(0);
    unsubTasks();
    unsubSummary();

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
      noteMarkdown: "",
      noteText: "",
      mirrorOfNodeId: null,
      mirrorCount: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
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
      noteMarkdown: "",
      noteText: "",
      mirrorOfNodeId: null,
      mirrorCount: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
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
        icon: "flame",
        docStatus: "active",
        spaceId: newSpace,
        pinned: true,
        addTags: ["beta"],
        removeTags: ["alpha"],
        propertiesPatch: { stage: "done" },
        triagePatch: { markedUnread: true },
        syncBacklinks: true,
      });
      expect(result.document?.title).toBe("Offline Updated");
      expect(result.document?.icon).toBe("flame");
      expect(result.document?.docStatus).toBe("active");
      expect(result.document?.spaceId).toBe(newSpace);
      expect(result.document?.pinned).toBe(true);
      expect(result.document?.tags).toEqual(["beta"]);
      expect(result.document?.properties).toEqual({ keep: 1, stage: "done" });
      expect(result.document?.triage?.markedUnread).toBe(true);
      expect(result.mutationId).toBeTruthy();
    });
    const stored = await replicaStore.getEntity<DocumentRecord>("document", docId);
    expect(stored?.data.title).toBe("Offline Updated");
    expect(stored?.data.icon).toBe("flame");
    expect(stored?.data.docStatus).toBe("active");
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
        icon: "flame",
        docStatus: "active",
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
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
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
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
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
    engine.enqueueMutationWithProjection = () =>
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

  test("Task 3.4: synchronous onMutate updates caches before pending mutationFn resolves with 0 WeakMap ID split-brain and clean rollbacks", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_task34_optimistic");
    const { engine, outboxStore } = createOfflineEngineWithOutbox("sdk_task34_optimistic", replicaStore);
    const qc = makeQueryClient();
    const docsListKey = inkadeQueryKeys.documents({});
    qc.setQueryData<readonly DocumentSummary[]>(docsListKey, []);
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4510",
      fetch: () => Promise.reject(new TypeError("offline")),
    });

    interface OptimisticHooks {
      readonly createDoc: ReturnType<typeof useLocalFirstCreateDocument>;
      readonly saveContent: ReturnType<typeof useLocalFirstSaveDocumentContent>;
      readonly patchMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
      readonly trashRestore: ReturnType<typeof useLocalFirstTrashRestoreDocument>;
      readonly dailyAppend: ReturnType<typeof useLocalFirstDailyAppend>;
      readonly comments: ReturnType<typeof useLocalFirstEntityCommentMutations>;
    }
    const lifecycleEvents: string[] = [];
    function OptimisticProbe({ onReady }: { readonly onReady: (val: OptimisticHooks) => void }): null {
      onReady({
        createDoc: useLocalFirstCreateDocument({
          onMutate: () => {
            lifecycleEvents.push("create:onMutate");
          },
          onSettled: () => {
            lifecycleEvents.push("create:onSettled");
          },
        }),
        saveContent: useLocalFirstSaveDocumentContent(),
        patchMeta: useLocalFirstPatchDocumentMeta(),
        trashRestore: useLocalFirstTrashRestoreDocument(),
        dailyAppend: useLocalFirstDailyAppend(),
        comments: useLocalFirstEntityCommentMutations(),
      });
      return null;
    }

    const hooks = await mountHook<OptimisticHooks>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={offlineClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
            <OptimisticProbe onReady={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));

    // 1) Hold engine.enqueueMutationWithProjection pending while testing useLocalFirstCreateDocument (no explicit ID).
    const origEnqueue = engine.enqueueMutationWithProjection.bind(engine);
    let releaseEnqueue!: () => void;
    let shouldFailNext = false;
    const nextEnqueueError: Error = new InkadeApiError(403, "FORBIDDEN", "Permission denied");
    const recordedOps: SyncMutationOp[] = [];
    engine.enqueueMutationWithProjection = async (input) => {
      recordedOps.push(input.op);
      await new Promise<void>((resolve) => {
        releaseEnqueue = resolve;
      });
      if (shouldFailNext) {
        throw nextEnqueueError;
      }
      return origEnqueue(input);
    };

    let pendingCreatePromise!: Promise<{ readonly document: DocumentRecord; readonly mutationId: string | null }>;
    await act(async () => {
      pendingCreatePromise = hooks.createDoc.mutateAsync({
        spaceId: spcId,
        kind: "article",
        title: "Same Frame Create",
        contentMarkdown: "Body v1",
      });
      // Yield a single microtask for TanStack Query's mutate -> onMutate dispatch while enqueueMutation stays blocked.
      await Promise.resolve();
    });

    // While mutationFn is STILL PENDING: list cache and document detail cache ALREADY hold exact generated docId!
    const optimisticListDuringPending = qc.getQueryData<readonly DocumentSummary[]>(docsListKey) ?? [];
    expect(optimisticListDuringPending).toHaveLength(1);
    const createdDocId = optimisticListDuringPending[0]!.id;
    expect(createdDocId.startsWith("doc_")).toBe(true);
    expect(isPendingCreate(createdDocId)).toBe(true);
    const optimisticDetailDuringPending = qc.getQueryData<DocumentRecord>(
      inkadeQueryKeys.document(createdDocId),
    );
    expect(optimisticDetailDuringPending?.title).toBe("Same Frame Create");
    expect(recordedOps[0]?.op).toBe("object.upsert");
    expect(recordedOps[0]?.op === "object.upsert" ? recordedOps[0].entityId : null).toBe(createdDocId); // WeakMap shared ID: ZERO split-brain!

    releaseEnqueue();
    const createResult = await act(() => pendingCreatePromise);
    expect(createResult.document.id).toBe(createdDocId);
    expect(createResult.document.createdAt).toBe(optimisticDetailDuringPending!.createdAt);
    expect(lifecycleEvents).toContain("create:onMutate");
    expect(lifecycleEvents).toContain("create:onSettled");

    // 2) Failed create rolls back list cache, removes detail cache, and clears pendingCreate flag.
    shouldFailNext = true;
    let createFailure: unknown = null;
    const failCreateVars = {
      spaceId: spcId,
      kind: "article" as const,
      title: "Rolled Back Doc",
      contentMarkdown: "Should vanish",
    };
    const failCreatePromise = hooks.createDoc.mutateAsync(failCreateVars).catch((err) => {
      createFailure = err;
    });
    await flushTick();
    const failedOptimisticId = (qc.getQueryData<readonly DocumentSummary[]>(docsListKey) ?? []).find(
      (d) => d.title === "Rolled Back Doc",
    )?.id;
    expect(failedOptimisticId).toBeDefined();
    releaseEnqueue();
    await act(() => failCreatePromise);
    expect(createFailure).toBeInstanceOf(InkadeApiError);
    expect(qc.getQueryData(inkadeQueryKeys.document(failedOptimisticId!))).toBeUndefined();
    expect((qc.getQueryData<readonly DocumentSummary[]>(docsListKey) ?? []).some((d) => d.id === failedOptimisticId)).toBe(false);
    expect(isPendingCreate(failedOptimisticId!)).toBe(false);
    shouldFailNext = false;

    // 3) SaveDocumentContent updates cached detail optimistically while pending and preserves pre-mutate baseContentSha256.
    recordedOps.length = 0;
    const savePromise = hooks.saveContent.mutateAsync({
      documentId: createdDocId,
      contentMarkdown: "Updated body v2",
      immediate: true,
    });
    await flushTick();
    expect(qc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(createdDocId))?.contentMarkdown).toBe(
      "Updated body v2",
    );
    const proseOp = recordedOps[0];
    expect(proseOp?.op).toBe("prose.patch");
    if (proseOp?.op === "prose.patch") {
      expect(proseOp.baseContentSha256).toBe(sha256Hex("Body v1"));
      expect(proseOp.contentSha256).toBe(sha256Hex("Updated body v2"));
    }
    releaseEnqueue();
    await act(() => savePromise);

    // 4) Daily append: cached dailyOutline(date) inserts optimistically same-frame with WeakMap nodeId & rollback on 403;
    //    uncached dailyOutline(date) safely degrades without writing partial cache or bogus orderKey.
    const cachedDate = "2026-12-15";
    const dailyDoc = makeTestDocument({
      id: asDocumentId("doc_daily_34"),
      kind: "outline",
      dailyDate: cachedDate,
      title: cachedDate,
      spaceId: spcId,
    });
    const seedNode: OutlineNode = {
      id: asOutlineNodeId("nod_seed_1"),
      documentId: dailyDoc.id,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "First",
      contentText: "First",
      checked: null,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      deletedAt: null,
      noteMarkdown: "",
      noteText: "",
      mirrorOfNodeId: null,
      mirrorCount: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
    };
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", dailyDoc.id, dailyDoc, {
        spaceId: spcId,
        scopeRootType: "document",
        scopeRootId: dailyDoc.id,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("outline_node", seedNode.id, seedNode, {
        spaceId: spcId,
        scopeRootType: "document",
        scopeRootId: dailyDoc.id,
        version: null,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);
    qc.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(cachedDate), {
      document: dailyDoc,
      nodes: [seedNode],
      created: false,
    });
    qc.setQueryData(inkadeQueryKeys.outlineNodes(dailyDoc.id), [seedNode]);

    recordedOps.length = 0;
    const dailyVars = { date: cachedDate, input: { contentMarkdown: "Second Same-Frame" } };
    const dailyPromise = hooks.dailyAppend.mutateAsync(dailyVars);
    await flushTick();
    const pendingDaily = qc.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(cachedDate));
    expect(pendingDaily?.nodes.map((n) => n.contentMarkdown)).toEqual(["First", "Second Same-Frame"]);
    const optimisticDailyNodeId = pendingDaily!.nodes[1]!.id;
    expect(optimisticDailyNodeId.startsWith("nod_")).toBe(true);
    expect(pendingDaily!.nodes[1]!.orderKey > seedNode.orderKey).toBe(true);
    expect(recordedOps[0]?.op).toBe("daily.append");
    if (recordedOps[0]?.op === "daily.append") {
      expect(recordedOps[0].nodeId).toBe(optimisticDailyNodeId); // WeakMap shared nodeId!
    }
    releaseEnqueue();
    const dailyResult = await act(() => dailyPromise);
    expect(dailyResult.node.id).toBe(optimisticDailyNodeId);

    // Failed daily append on cached dailyOutline rolls back to [seedNode, optimisticDailyNodeId].
    shouldFailNext = true;
    const failDailyPromise = hooks.dailyAppend
      .mutateAsync({ date: cachedDate, input: { contentMarkdown: "Must Rollback" } })
      .catch(() => "rolled_back");
    await flushTick();
    expect(qc.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(cachedDate))?.nodes).toHaveLength(3);
    releaseEnqueue();
    expect(await act(() => failDailyPromise)).toBe("rolled_back");
    expect(qc.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(cachedDate))?.nodes).toHaveLength(2);
    shouldFailNext = false;

    // Uncached dailyOutline(date): onMutate MUST NOT fabricate invalid orderKey or cache entry while pending!
    const uncachedDate = "2026-12-16";
    const uncachedDailyDoc = makeTestDocument({
      id: asDocumentId("doc_daily_uncached"),
      kind: "outline",
      dailyDate: uncachedDate,
      title: uncachedDate,
      spaceId: spcId,
    });
    const replicaExistingNode: OutlineNode = {
      ...seedNode,
      id: asOutlineNodeId("nod_rep_existing"),
      documentId: uncachedDailyDoc.id,
      orderKey: "a5",
      contentMarkdown: "Replica Prior",
      contentText: "Replica Prior",
    };
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", uncachedDailyDoc.id, uncachedDailyDoc, {
        spaceId: spcId,
        scopeRootType: "document",
        scopeRootId: uncachedDailyDoc.id,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      buildReplicaEntityRecord("outline_node", replicaExistingNode.id, replicaExistingNode, {
        spaceId: spcId,
        scopeRootType: "document",
        scopeRootId: uncachedDailyDoc.id,
        version: null,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);
    recordedOps.length = 0;
    const uncachedPromise = hooks.dailyAppend.mutateAsync({
      date: uncachedDate,
      input: { contentMarkdown: "Graceful Uncached" },
    });
    await flushTick();
    expect(qc.getQueryData(inkadeQueryKeys.dailyOutline(uncachedDate))).toBeUndefined();
    releaseEnqueue();
    const uncachedResult = await act(() => uncachedPromise);
    expect(uncachedResult.node.orderKey > replicaExistingNode.orderKey).toBe(true);
    expect(recordedOps[0]?.op === "daily.append" ? recordedOps[0].nodeId : null).toBe(
      uncachedResult.node.id,
    );
    expect(
      qc.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(uncachedDate))?.nodes.map(
        (n) => n.contentMarkdown,
      ),
    ).toEqual(["Replica Prior", "Graceful Uncached"]);

    // 5) Entity comments: create + reply + update + resolve + reopen + remove synchronous onMutate,
    //    WeakMap shared commentId, mentionBindingId preservation, and rollback on failure.
    const commentsKey = inkadeQueryKeys.entityComments({ targetType: "document", targetId: createdDocId });
    const commentsPageKey = [...commentsKey, "page"] as const;
    qc.setQueryData(commentsKey, []);
    qc.setQueryData(commentsPageKey, { comments: [], total: 0, hasMore: false });

    const mentionBindingId = asThreadBindingId("bnd_phase1_keep");
    recordedOps.length = 0;
    const commentPromise = hooks.comments.create.mutateAsync({
      spaceId: spcId,
      mentionBindingId,
      input: {
        targetType: "document",
        targetId: createdDocId,
        anchorKind: "entity",
        bodyMarkdown: "Review this @binding",
      },
    });
    await flushTick();
    const pendingComments = qc.getQueryData<EntityCommentRecord[]>(commentsKey) ?? [];
    expect(pendingComments).toHaveLength(1);
    const createdCommentId = pendingComments[0]!.id;
    expect(pendingComments[0]!.bindingId).toBe(mentionBindingId);
    expect(qc.getQueryData<PaginatedEntityCommentsResponse>(commentsPageKey)?.total).toBe(1);
    expect(recordedOps[0]?.op === "relation.mutate" ? recordedOps[0].entityId : null).toBe(
      createdCommentId,
    );
    releaseEnqueue();
    const commentRes = await act(() => commentPromise);
    expect(commentRes.comment?.id).toBe(createdCommentId);

    // Uncached new daily date without pre-seeded replica document creates placeholderDoc cleanly via WeakMap placeholderId,
    // and explicit wrong/trashed documentId falls back to matching non-trashed outline doc.
    const brandNewDailyDate = "2026-12-19";
    const placeholderPromise = hooks.dailyAppend.mutateAsync({
      date: brandNewDailyDate,
      input: { contentMarkdown: "First placeholder item" },
    });
    await flushTick();
    releaseEnqueue();
    const placeholderRes = await act(() => placeholderPromise);
    expect(placeholderRes.placeholderDocumentId).toBeDefined();
    expect(
      qc.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(brandNewDailyDate))?.created,
    ).toBe(true);
    const trashedDailyId = asDocumentId("doc_daily_trashed_explicit");
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord(
        "document",
        trashedDailyId,
        makeTestDocument({
          id: trashedDailyId,
          kind: "outline",
          dailyDate: cachedDate,
          trashedAt: FIXED_TEST_ISO,
          spaceId: spcId,
        }),
        { spaceId: spcId, scopeRootType: "document", scopeRootId: trashedDailyId, version: 1, updatedAt: FIXED_TEST_ISO },
      ),
    ]);
    const explicitTrashedPromise = hooks.dailyAppend.mutateAsync({
      date: cachedDate,
      documentId: trashedDailyId,
      input: { contentMarkdown: "Ignores trashed explicit docId" },
    });
    await flushTick();
    releaseEnqueue();
    const explicitTrashedFallback = await act(() => explicitTrashedPromise);
    expect(explicitTrashedFallback.documentId).toBe(dailyDoc.id);
    expect(explicitTrashedFallback.placeholderDocumentId).toBeUndefined();

    // Resolve & fail rollback test (primitive EntityCommentId variable must never crash WeakMap).
    shouldFailNext = true;
    const resolveFail = hooks.comments.resolve.mutateAsync(createdCommentId).catch(() => "failed");
    await flushTick();
    expect(qc.getQueryData<EntityCommentRecord[]>(commentsKey)?.[0]?.status).toBe("resolved");
    expect(qc.getQueryData<EntityCommentRecord>(inkadeQueryKeys.entityComment(createdCommentId))?.status).toBe(
      "resolved",
    );
    releaseEnqueue();
    expect(await act(() => resolveFail)).toBe("failed");
    expect(qc.getQueryData<EntityCommentRecord[]>(commentsKey)?.[0]?.status).toBe("open");
    shouldFailNext = false;

    // Reply + remove + rollback coverage.
    const replyPromise = hooks.comments.reply.mutateAsync({
      commentId: createdCommentId,
      targetType: "document",
      targetId: createdDocId,
      spaceId: spcId,
      input: { bodyMarkdown: "Reply same frame", mentionBindingId },
    });
    await flushTick();
    expect(qc.getQueryData<EntityCommentRecord[]>(commentsKey)).toHaveLength(2);
    releaseEnqueue();
    const replyRes = await act(() => replyPromise);
    expect(replyRes.comment?.bindingId).toBe(mentionBindingId);

    shouldFailNext = true;
    const removeFail = hooks.comments.remove
      .mutateAsync({ commentId: createdCommentId, targetType: "document", targetId: createdDocId })
      .catch(() => "remove_failed");
    await flushTick();
    expect(qc.getQueryData<EntityCommentRecord[]>(commentsKey)?.some((c) => c.id === createdCommentId)).toBe(false);
    releaseEnqueue();
    expect(await act(() => removeFail)).toBe("remove_failed");
    expect(qc.getQueryData<EntityCommentRecord[]>(commentsKey)?.some((c) => c.id === createdCommentId)).toBe(true);
  });

  test("Task 3.4: list-only DocumentSummary patch/trash never pollutes uncached document(id), preserves omitted fields, and rolls back 403 / converges 409", async () => {
    const docId = asDocumentId("doc_list_summary_only");
    const replicaStore = new MemoryReplicaStore("sdk_list_only_no_pollute");
    const { engine, outboxStore } = createOfflineEngineWithOutbox("sdk_list_only_no_pollute", replicaStore);

    const summaryItem: DocumentSummary = {
      id: docId,
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: spcId,
      kind: "article",
      visibility: "user",
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      title: "Untouched Summary Title",
      slug: "untouched-summary-title",
      dailyDate: null,
      excerpt: "Summary Excerpt",
      tags: ["preserve-tag"],
      properties: { priority: 2, owner: "alice" },
      version: 4,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      trashGeneration: null,
    };

    // Offline / SyncEngine path where document(id) is NOT cached and replica does NOT contain docId:
    const qc = makeQueryClient();
    const listKey = inkadeQueryKeys.documents({});
    const infKey = inkadeQueryKeys.infiniteDocuments({});
    qc.setQueryData<readonly DocumentSummary[]>(listKey, [summaryItem]);
    qc.setQueryData<InfiniteData<PaginatedDocumentListResponse, number>>(infKey, {
      pages: [{ documents: [summaryItem], total: 1, hasMore: false , nextCursor: null }],
      pageParams: [0],
    });
    expect(qc.getQueryData(inkadeQueryKeys.document(docId))).toBeUndefined();

    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4511",
      fetch: () => Promise.reject(new TypeError("offline")),
    });

    interface MetaHooks {
      readonly patchMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
      readonly trashRestore: ReturnType<typeof useLocalFirstTrashRestoreDocument>;
    }
    function MetaProbe({ onReady }: { readonly onReady: (val: MetaHooks) => void }): null {
      onReady({
        patchMeta: useLocalFirstPatchDocumentMeta(),
        trashRestore: useLocalFirstTrashRestoreDocument(),
      });
      return null;
    }
    const hooks = await mountHook<MetaHooks>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={offlineClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
            <MetaProbe onReady={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));

    const origEnqueue = engine.enqueueMutationWithProjection.bind(engine);
    let releaseEnqueue!: () => void;
    let failError: Error | null = null;
    engine.enqueueMutationWithProjection = async (input) => {
      await new Promise<void>((resolve) => {
        releaseEnqueue = resolve;
      });
      if (failError) throw failError;
      return origEnqueue(input);
    };

    // 1) Partial pin patch (`pinned: true`) updates list & infinite list in-place same-frame,
    //    preserves title/tags/properties, and keeps document(docId) strictly `undefined`.
    const pinPromise = hooks.patchMeta.mutateAsync({ documentId: docId, pinned: true });
    await flushTick();
    expect(qc.getQueryData(inkadeQueryKeys.document(docId))).toBeUndefined();
    const listDuringPin = qc.getQueryData<readonly DocumentSummary[]>(listKey)![0]!;
    expect(listDuringPin.pinned).toBe(true);
    expect(listDuringPin.title).toBe("Untouched Summary Title");
    expect(listDuringPin.tags).toEqual(["preserve-tag"]);
    expect(listDuringPin.properties).toEqual({ priority: 2, owner: "alice" });
    expect(
      qc.getQueryData<InfiniteData<PaginatedDocumentListResponse, number>>(infKey)?.pages[0]?.documents[0]?.pinned,
    ).toBe(true);
    releaseEnqueue();
    await act(() => pinPromise);
    expect(qc.getQueryData(inkadeQueryKeys.document(docId))).toBeUndefined();

    // 1b) Full metadata patch including `icon` and `docStatus`, plus uncached/replica-missing docId boundary.
    const unknownDocId = asDocumentId("doc_uncached_unknown");
    const unknownPatchPromise = hooks.patchMeta.mutateAsync({
      documentId: unknownDocId,
      icon: "sparkles",
      docStatus: "active",
    });
    await flushTick();
    releaseEnqueue();
    const unknownPatchRes = await act(() => unknownPatchPromise);
    expect(unknownPatchRes.document).toBeNull();
    expect(qc.getQueryData(inkadeQueryKeys.document(unknownDocId))).toBeUndefined();

    // Patching icon & docStatus on list-only summary updates summary & outbox, and omitted fields stay preserved on next patch.
    const iconPatchPromise = hooks.patchMeta.mutateAsync({
      documentId: docId,
      icon: "bookmark",
      docStatus: "active",
    });
    await flushTick();
    releaseEnqueue();
    await act(() => iconPatchPromise);
    expect(qc.getQueryData<readonly DocumentSummary[]>(listKey)![0]!.icon).toBe("bookmark");
    expect(qc.getQueryData<readonly DocumentSummary[]>(listKey)![0]!.docStatus).toBe("active");
    const titlePreservePromise = hooks.patchMeta.mutateAsync({
      documentId: docId,
      title: "Preserves Icon",
    });
    await flushTick();
    releaseEnqueue();
    await act(() => titlePreservePromise);
    expect(qc.getQueryData<readonly DocumentSummary[]>(listKey)![0]!.icon).toBe("bookmark");
    expect(qc.getQueryData<readonly DocumentSummary[]>(listKey)![0]!.docStatus).toBe("active");

    // 2) Partial pin unpin + 403 FORBIDDEN deterministic rollback across both list & infinite list caches.
    failError = new InkadeApiError(403, "FORBIDDEN", "Scope denied");
    const forbiddenPromise = hooks.patchMeta
      .mutateAsync({ documentId: docId, pinned: false })
      .catch((e: unknown) => e);
    await flushTick();
    expect(qc.getQueryData<readonly DocumentSummary[]>(listKey)![0]!.pinned).toBe(false);
    releaseEnqueue();
    const caught403: unknown = await act(() => forbiddenPromise);
    expect(caught403).toBeInstanceOf(InkadeApiError);
    expect(qc.getQueryData<readonly DocumentSummary[]>(listKey)![0]!.pinned).toBe(true);
    expect(
      qc.getQueryData<InfiniteData<PaginatedDocumentListResponse, number>>(infKey)?.pages[0]?.documents[0]?.pinned,
    ).toBe(true);
    expect(qc.getQueryData(inkadeQueryKeys.document(docId))).toBeUndefined();

    // 3) Trash from list-only summary updates trashedAt same-frame and rolls back on 403 without polluting detail cache.
    const trashFailPromise = hooks.trashRestore
      .mutateAsync({ documentId: docId, action: "trash" })
      .catch((e: unknown) => e);
    await flushTick();
    expect(qc.getQueryData<readonly DocumentSummary[]>(listKey)![0]!.trashedAt).not.toBeNull();
    expect(qc.getQueryData(inkadeQueryKeys.document(docId))).toBeUndefined();
    releaseEnqueue();
    const caughtTrashErr: unknown = await act(() => trashFailPromise);
    expect(caughtTrashErr).toBeInstanceOf(InkadeApiError);
    expect(qc.getQueryData<readonly DocumentSummary[]>(listKey)![0]!.trashedAt).toBeNull();
    expect(qc.getQueryData(inkadeQueryKeys.document(docId))).toBeUndefined();

    // 4) Online (non-engine) REST 409 VERSION_CONFLICT converges both detail & list caches cleanly.
    const onlineQc = makeQueryClient();
    onlineQc.setQueryData<readonly DocumentSummary[]>(listKey, [summaryItem]);
    const latestServerDoc = makeTestDocument({
      id: docId,
      spaceId: spcId,
      title: "Authoritative Server Title",
      pinned: true,
      version: 9,
      tags: ["server-tag"],
    });
    const conflictClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4512",
      fetch: (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if ((init?.method ?? "GET") === "PATCH" && url.endsWith(`/api/v1/documents/${docId}`)) {
          return Promise.resolve(apiErrorResponse(409, "VERSION_CONFLICT", "Version mismatch"));
        }
        if ((init?.method ?? "GET") === "GET" && url.endsWith(`/api/v1/documents/${docId}`)) {
          return Promise.resolve(jsonResponse({ document: latestServerDoc }));
        }
        return Promise.resolve(jsonResponse({}));
      },
    });
    const onlineHooks = await mountHook<MetaHooks>((onReady) => (
      <QueryClientProvider client={onlineQc}>
        <InkadeSdkProvider client={conflictClient}>
          <MetaProbe onReady={onReady} />
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));
    let conflictCaught: unknown = null;
    await act(async () => {
      try {
        await onlineHooks.patchMeta.mutateAsync({
          documentId: docId,
          title: "Stale Client Patch",
          expectedVersion: 4,
        });
      } catch (err) {
        conflictCaught = err;
      }
    });
    expect(conflictCaught).toBeInstanceOf(InkadeApiError);
    expect(onlineQc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title).toBe(
      "Authoritative Server Title",
    );
    expect(onlineQc.getQueryData<readonly DocumentSummary[]>(listKey)![0]!.title).toBe(
      "Authoritative Server Title",
    );
  });

  test("concurrent mutations sharing the same vars reference use FIFO queues without ID split-brain or lost 409 convergence", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_fifo_concurrent");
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
        makeTestDocument({ id: docId, workspaceId: wsId, spaceId: spcId, title: "Concurrent Doc", version: 1 }),
        { spaceId: spcId, scopeRootType: "document", scopeRootId: docId, version: 1, updatedAt: FIXED_TEST_ISO },
      ),
    ]);
    const { engine, outboxStore } = createOfflineEngineWithOutbox("sdk_fifo_concurrent_outbox", replicaStore);
    const qc = makeQueryClient();
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4513",
      fetch: () => Promise.reject(new TypeError("offline")),
    });

    interface FifoBundle {
      readonly createDoc: ReturnType<typeof useLocalFirstCreateDocument>;
      readonly patchMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
      readonly dailyAppend: ReturnType<typeof useLocalFirstDailyAppend>;
      readonly comments: ReturnType<typeof useLocalFirstEntityCommentMutations>;
    }
    function FifoProbe({ onReady }: { readonly onReady: (b: FifoBundle) => void }): null {
      onReady({
        createDoc: useLocalFirstCreateDocument(),
        patchMeta: useLocalFirstPatchDocumentMeta(),
        dailyAppend: useLocalFirstDailyAppend(),
        comments: useLocalFirstEntityCommentMutations(),
      });
      return null;
    }

    const hooks = await mountHook<FifoBundle>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={offlineClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
            <FifoProbe onReady={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));

    // Gate enqueueMutationWithProjection so both calls overlap between onMutate/mutationFn and completion.
    const origEnqueue = engine.enqueueMutationWithProjection.bind(engine);
    const waiters: Array<() => void> = [];
    engine.enqueueMutationWithProjection = async (input) => {
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
      return origEnqueue(input);
    };

    const sharedCreateVars = {
      spaceId: spcId,
      kind: "article" as const,
      title: "Same Vars Ref Create",
    };
    const createP1 = hooks.createDoc.mutateAsync(sharedCreateVars);
    const createP2 = hooks.createDoc.mutateAsync(sharedCreateVars);
    await flushTick();
    expect(waiters).toHaveLength(2);
    waiters.shift()?.();
    waiters.shift()?.();
    const [created1, created2] = await act(() => Promise.all([createP1, createP2]));
    expect(created1.document.id).not.toBe(created2.document.id);
    const outboxAfterCreate = await outboxStore.listMutations();
    const enqueuedDocIds = outboxAfterCreate
      .filter((m) => m.op.op === "object.upsert" && m.op.entityType === "document")
      .map((m) => (m.op.op === "object.upsert" ? m.op.entityId : ""));
    expect(new Set(enqueuedDocIds)).toEqual(new Set([created1.document.id, created2.document.id]));
    expect(await replicaStore.getEntity("document", created1.document.id)).not.toBeNull();
    expect(await replicaStore.getEntity("document", created2.document.id)).not.toBeNull();

    const sharedDailyVars = {
      date: "2026-12-16",
      input: { contentMarkdown: "Same vars ref daily" },
    };
    const dailyP1 = hooks.dailyAppend.mutateAsync(sharedDailyVars);
    const dailyP2 = hooks.dailyAppend.mutateAsync(sharedDailyVars);
    await flushTick();
    expect(waiters).toHaveLength(2);
    waiters.shift()?.();
    waiters.shift()?.();
    const [daily1, daily2] = await act(() => Promise.all([dailyP1, dailyP2]));
    expect(daily1.node.id).not.toBe(daily2.node.id);
    const outboxAfterDaily = await outboxStore.listMutations();
    const enqueuedDailyNodeIds = outboxAfterDaily
      .filter((m) => m.op.op === "daily.append")
      .map((m) => (m.op.op === "daily.append" ? m.op.nodeId : ""));
    expect(new Set(enqueuedDailyNodeIds)).toEqual(new Set([daily1.node.id, daily2.node.id]));
    expect(await replicaStore.getEntity("outline_node", daily1.node.id)).not.toBeNull();
    expect(await replicaStore.getEntity("outline_node", daily2.node.id)).not.toBeNull();

    const sharedCommentVars = {
      spaceId: spcId,
      input: {
        targetType: "document" as const,
        targetId: docId,
        bodyMarkdown: "Same vars ref comment",
      },
    };
    const cmtP1 = hooks.comments.create.mutateAsync(sharedCommentVars);
    const cmtP2 = hooks.comments.create.mutateAsync(sharedCommentVars);
    await flushTick();
    expect(waiters).toHaveLength(2);
    waiters.shift()?.();
    waiters.shift()?.();
    const [cmt1, cmt2] = await act(() => Promise.all([cmtP1, cmtP2]));
    const cmtId1 = cmt1.comment?.id ?? asEntityCommentId("missing_1");
    const cmtId2 = cmt2.comment?.id ?? asEntityCommentId("missing_2");
    expect(cmtId1).not.toBe(cmtId2);
    const outboxAfterComments = await outboxStore.listMutations();
    const enqueuedCommentIds = outboxAfterComments
      .filter((m) => m.op.op === "relation.mutate" && m.op.relation === "entity_comment")
      .map((m) => (m.op.op === "relation.mutate" ? m.op.entityId : ""));
    expect(new Set(enqueuedCommentIds)).toEqual(new Set([cmtId1, cmtId2]));
    expect(await replicaStore.getEntity("entity_comment", cmtId1)).not.toBeNull();
    expect(await replicaStore.getEntity("entity_comment", cmtId2)).not.toBeNull();

    // Concurrent patchMeta sharing one vars reference: request #1 hits 409 & converges AFTER
    // request #2 settles first, proving #1 never loses its `converged` flag and does not roll back.
    const conflictQc = makeQueryClient();
    const conflictDoc = makeTestDocument({
      id: docId,
      spaceId: spcId,
      title: "Initial Client Title",
      version: 1,
    });
    const authoritativeDoc = makeTestDocument({
      id: docId,
      spaceId: spcId,
      title: "Server Authoritative v5",
      version: 5,
    });
    conflictQc.setQueryData(inkadeQueryKeys.document(docId), conflictDoc);

    let patchCallIdx = 0;
    let releasePatch1!: () => void;
    const conflictClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4514",
      fetch: (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if ((init?.method ?? "GET") === "PATCH" && url.endsWith(`/api/v1/documents/${docId}`)) {
          patchCallIdx += 1;
          if (patchCallIdx === 1) {
            return new Promise<Response>((resolve) => {
              releasePatch1 = () =>
                resolve(apiErrorResponse(409, "VERSION_CONFLICT", "Stale version"));
            });
          }
          return Promise.resolve(jsonResponse({ document: authoritativeDoc }));
        }
        if ((init?.method ?? "GET") === "GET" && url.endsWith(`/api/v1/documents/${docId}`)) {
          return Promise.resolve(jsonResponse({ document: authoritativeDoc }));
        }
        return Promise.resolve(jsonResponse({}));
      },
    });
    const conflictHooks = await mountHook<FifoBundle>((onReady) => (
      <QueryClientProvider client={conflictQc}>
        <InkadeSdkProvider client={conflictClient}>
          <FifoProbe onReady={onReady} />
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));

    const sharedPatchVars = {
      documentId: docId,
      title: "Stale Concurrent Patch",
      expectedVersion: 1,
    };
    const patchP1 = conflictHooks.patchMeta.mutateAsync(sharedPatchVars).catch((e: unknown) => e);
    await flushTick();
    // Second request settles while #1 is still in flight
    const patchP2Res = await act(() => conflictHooks.patchMeta.mutateAsync(sharedPatchVars));
    expect(patchP2Res.document?.title).toBe("Server Authoritative v5");
    // Now #1 resolves with 409 VERSION_CONFLICT -> converges and MUST NOT rollback to Initial Client Title
    releasePatch1();
    const patchP1Err = await act(() => patchP1);
    expect(patchP1Err).toBeInstanceOf(InkadeApiError);
    expect(conflictQc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title).toBe(
      "Server Authoritative v5",
    );
  });

  test("online comment reply without SyncEngine sets detail cache and invalidates entityCommentChanged queries", async () => {
    const qc = makeQueryClient();
    const parentCommentId = asEntityCommentId("cmt_parent_online_1");
    const replyCommentId = asEntityCommentId("cmt_reply_online_1");
    const commentsListKey = inkadeQueryKeys.entityComments({
      targetType: "document",
      targetId: docId,
    });
    const threadsKey = inkadeQueryKeys.entityCommentThreads("document", docId, "open");
    qc.setQueryData(commentsListKey, []);
    qc.setQueryData(threadsKey, []);

    const serverReply: EntityCommentRecord = {
      id: replyCommentId,
      workspaceId: wsId,
      spaceId: spcId,
      targetType: "document",
      targetId: docId,
      parentId: parentCommentId,
      anchorKind: "entity",
      color: "amber",
      anchor: null,
      bodyMarkdown: "Online reply body",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      deletedAt: null,
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4515",
      fetch: (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if ((init?.method ?? "GET") === "POST" && url.includes(`/comments/${parentCommentId}/replies`)) {
          return Promise.resolve(jsonResponse({ comment: serverReply }, 201));
        }
        return Promise.resolve(jsonResponse({}));
      },
    });

    function ReplyProbe({
      onReady,
    }: {
      readonly onReady: (c: ReturnType<typeof useLocalFirstEntityCommentMutations>) => void;
    }): null {
      onReady(useLocalFirstEntityCommentMutations());
      return null;
    }
    const commentsHook = await mountHook<ReturnType<typeof useLocalFirstEntityCommentMutations>>(
      (onReady) => (
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={client}>
            <ReplyProbe onReady={onReady} />
          </InkadeSdkProvider>
        </QueryClientProvider>
      ),
    );

    const res = await act(() =>
      commentsHook.reply.mutateAsync({
        commentId: parentCommentId,
        targetType: "document",
        targetId: docId,
        spaceId: spcId,
        input: { bodyMarkdown: "Online reply body" },
      }),
    );
    expect(res.mutationId).toBeNull();
    expect(res.comment?.id).toBe(replyCommentId);
    expect(qc.getQueryData<EntityCommentRecord>(inkadeQueryKeys.entityComment(replyCommentId))).toEqual(
      serverReply,
    );
    expect(qc.getQueryState(commentsListKey)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(threadsKey)?.isInvalidated).toBe(true);
  });

  test("optimistic rollback only restores lists that matched the mutated entity, preserving background updates on unrelated lists", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_selective_snapshot");
    await replicaStore.putMeta(makeBootstrappedMeta());
    const { engine, outboxStore } = createOfflineEngineWithOutbox("sdk_selective_outbox", replicaStore);
    const qc = makeQueryClient();

    const spcOther = asSpaceId("spc_other_list_b");
    const docAId = asDocumentId("doc_snapshot_a");
    const docBId = asDocumentId("doc_snapshot_b");
    const docBDeltaId = asDocumentId("doc_snapshot_b_delta");

    const docASummary: DocumentSummary = {
      id: docAId,
      workspaceId: wsId,
      spaceId: spcId,
      kind: "article",
      visibility: "user",
      trustTier: "owner_authored",
      title: "Doc A Original",
      slug: "doc-a",
      dailyDate: null,
      excerpt: "A",
      tags: [],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
    };
    const docBSummary: DocumentSummary = {
      ...docASummary,
      id: docBId,
      spaceId: spcOther,
      title: "Doc B Initial",
      slug: "doc-b",
    };
    const docBDeltaSummary: DocumentSummary = {
      ...docBSummary,
      id: docBDeltaId,
      title: "Doc B Background Delta",
      slug: "doc-b-delta",
    };

    const listAKey = inkadeQueryKeys.documents({ spaceId: spcId });
    const listBKey = inkadeQueryKeys.documents({ spaceId: spcOther });

    const cmtAId = asEntityCommentId("cmt_snap_a");
    const cmtBId = asEntityCommentId("cmt_snap_b");
    const cmtBDeltaId = asEntityCommentId("cmt_snap_b_delta");
    const mkCmt = (id: ReturnType<typeof asEntityCommentId>, targetId: ReturnType<typeof asDocumentId>, body: string): EntityCommentRecord => ({
      id,
      workspaceId: wsId,
      spaceId: spcId,
      targetType: "document",
      targetId,
      parentId: null,
      anchorKind: "entity",
      color: "amber",
      anchor: null,
      bodyMarkdown: body,
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      deletedAt: null,
    });
    const cmtListAKey = inkadeQueryKeys.entityComments({ targetType: "document", targetId: docAId });
    const cmtListBKey = inkadeQueryKeys.entityComments({ targetType: "document", targetId: docBId });

    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4516",
      fetch: () => Promise.reject(new TypeError("offline")),
    });
    interface RollbackBundle {
      readonly patchMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
      readonly comments: ReturnType<typeof useLocalFirstEntityCommentMutations>;
    }
    function RollbackProbe({ onReady }: { readonly onReady: (b: RollbackBundle) => void }): null {
      onReady({
        patchMeta: useLocalFirstPatchDocumentMeta(),
        comments: useLocalFirstEntityCommentMutations(),
      });
      return null;
    }
    const hooks = await mountHook<RollbackBundle>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={offlineClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
            <RollbackProbe onReady={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));

    qc.setQueryData<readonly DocumentSummary[]>(listAKey, [docASummary]);
    qc.setQueryData<readonly DocumentSummary[]>(listBKey, [docBSummary]);
    qc.setQueryData<readonly EntityCommentRecord[]>(cmtListAKey, [mkCmt(cmtAId, docAId, "Comment A")]);
    qc.setQueryData<readonly EntityCommentRecord[]>(cmtListBKey, [mkCmt(cmtBId, docBId, "Comment B")]);

    let rejectPending!: () => void;
    engine.enqueueMutationWithProjection = () =>
      new Promise((_, reject) => {
        rejectPending = () => reject(new InkadeApiError(403, "FORBIDDEN", "Denied"));
      });

    // 1. Patch Doc A while unrelated List B receives a background Delta update
    const patchFailP = hooks.patchMeta
      .mutateAsync({ documentId: docAId, title: "Doc A Optimistic" })
      .catch((e: unknown) => e);
    await flushTick();
    expect(qc.getQueryData<readonly DocumentSummary[]>(listAKey)?.[0]?.title).toBe("Doc A Optimistic");

    qc.setQueryData<readonly DocumentSummary[]>(listBKey, [docBSummary, docBDeltaSummary]);
    rejectPending();
    await act(() => patchFailP);

    expect(qc.getQueryData<readonly DocumentSummary[]>(listAKey)?.[0]?.title).toBe("Doc A Original");
    expect(qc.getQueryData<readonly DocumentSummary[]>(listBKey)?.map((d) => d.id)).toEqual([
      docBId,
      docBDeltaId,
    ]);

    // 2. Update Comment A while unrelated Comment List B receives a background Delta update
    const cmtFailP = hooks.comments.update
      .mutateAsync({ commentId: cmtAId, patch: { bodyMarkdown: "Comment A Edited" } })
      .catch((e: unknown) => e);
    await flushTick();
    expect(qc.getQueryData<readonly EntityCommentRecord[]>(cmtListAKey)?.[0]?.bodyMarkdown).toBe(
      "Comment A Edited",
    );

    qc.setQueryData<readonly EntityCommentRecord[]>(cmtListBKey, [
      mkCmt(cmtBId, docBId, "Comment B"),
      mkCmt(cmtBDeltaId, docBId, "Comment B Delta"),
    ]);
    rejectPending();
    await act(() => cmtFailP);

    expect(qc.getQueryData<readonly EntityCommentRecord[]>(cmtListAKey)?.[0]?.bodyMarkdown).toBe(
      "Comment A",
    );
    expect(qc.getQueryData<readonly EntityCommentRecord[]>(cmtListBKey)?.map((c) => c.id)).toEqual([
      cmtBId,
      cmtBDeltaId,
    ]);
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

  test("ordinary 120-task scheduling keeps independent IDs instead of manufacturing an atomic group", async () => {
    const namespace = "sdk_independent_schedule";
    const replicaStore = new MemoryReplicaStore(namespace);
    await replicaStore.putMeta(makeBootstrappedMeta());
    const { engine, outboxStore } = createOfflineEngineWithOutbox(namespace, replicaStore);
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:9996",
      fetch: () => Promise.reject(new Error("offline schedule must not call REST")),
    });
    const qc = makeQueryClient();
    const tasks = Array.from({ length: 120 }, (_, i) => makeTestTask({
      id: asTaskId("tsk_plan_" + i), version: 1, scheduledDate: null,
    }));
    for (const task of tasks) qc.setQueryData(inkadeQueryKeys.task(task.id), task);
    function Probe({ ready }: { readonly ready: (hook: ReturnType<typeof useLocalFirstTaskMutations>) => void }) {
      ready(useLocalFirstTaskMutations());
      return null;
    }
    const hook = await mountHook<ReturnType<typeof useLocalFirstTaskMutations>>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
            <Probe ready={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));
    const taskIds = tasks.map(({ id }) => id);
    const scheduledDate = "2026-12-25";
    await act(async () => {
      const result = await hook.batchUpdate.mutateAsync({ input: { taskIds, scheduledDate } });
      const rows = await outboxStore.listMutations();
      expect(new Set(result.mutationIds).size).toBe(120);
      expect(rows.map((row) => row.mutationId)).toEqual([...result.mutationIds]);
      expect(rows.map(({ op }) => {
        if (op.op !== "object.patch" || op.entityType !== "task") throw new Error("Expected task patch");
        return [op.entityId, op.patch.scheduledDate];
      })).toEqual(taskIds.map((id) => [id, scheduledDate]));
      expect(result.updated.map((task) => [task.id, task.scheduledDate])).toEqual(taskIds.map((id) => [id, scheduledDate]));
      expect(rows.filter((row) => row.groupId).length).toBe(0);
      expect(result.settlements).toHaveLength(120);
      expect(result.settlements.every((s) => s.status === "saved_locally")).toBe(true);
    });
  });

  test("120-task scheduling settles independently with partial failure isolation, follow-up edits, explicit atomic group, and empty groupId rejection", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_120_real_sync");
    const outboxStore = new MemoryOutboxStore("sdk_120_real_sync");
    await replicaStore.putMeta(makeBootstrappedMeta());
    const failedTaskId = asTaskId("tsk_real_120_7");
    const sentBatches: number[] = [];
    const transport: SyncTransport = {
      pull: () =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_test_1",
          syncEpoch: "epoch_1",
          serverCurrentSeq: 20,
          scopeHash: "scope_1",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 20,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        }),
      push: (req) => {
        sentBatches.push(req.mutations.length);
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "epoch_1",
          serverCurrentSeq: 20,
          results: req.mutations.map((m) =>
            m.op.op === "object.patch" && m.op.entityType === "task" && m.op.entityId === failedTaskId
              ? { mutationId: m.mutationId, status: "rejected" as const, errorCode: "FORBIDDEN", errorMessage: "denied" }
              : { mutationId: m.mutationId, status: "applied" as const, newVersion: 2 },
          ),
          workspaceSchemaVersion: 1,
        });
      },
      checksums: () =>
        Promise.resolve({ syncEpoch: "epoch_1", serverCurrentSeq: 20, stale: false, buckets: [] }),
      uploadBlobChunk: () => Promise.reject(new Error("unused")),
      getOversizeEntity: () => Promise.reject(new Error("unused")),
      uploadAttachment: () => Promise.reject(new Error("unused")),
    };
    const engine = new SyncEngine({
      namespace: "sdk_120_real_sync",
      replicaStore,
      outboxStore,
      initialOnline: false,
      localDebounceMs: 0,
      checksumCooldownMs: 10_000_000,
      transport,
    });
    await engine.start();
    const origGroup = engine.enqueueMutationGroupWithProjection.bind(engine);
    let groupCalls = 0;
    engine.enqueueMutationGroupWithProjection = (input) => {
      groupCalls += 1;
      return origGroup(input);
    };
    const qc = makeQueryClient();
    const tasks = Array.from({ length: 120 }, (_, i) =>
      makeTestTask({ id: asTaskId(`tsk_real_120_${i}`), version: 1, scheduledDate: null }),
    );
    for (const task of tasks) qc.setQueryData(inkadeQueryKeys.task(task.id), task);
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:9996",
      fetch: () => Promise.reject(new Error("offline schedule must not call REST")),
    });
    function Probe({ ready }: { readonly ready: (hook: ReturnType<typeof useLocalFirstTaskMutations>) => void }) {
      ready(useLocalFirstTaskMutations());
      return null;
    }
    const hook = await mountHook<ReturnType<typeof useLocalFirstTaskMutations>>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
            <Probe ready={onReady} />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));
    try {
      let mutIds: readonly string[] = [];
      await act(async () => {
        const res = await hook.batchUpdate.mutateAsync({
          input: { taskIds: tasks.map((t) => t.id), scheduledDate: "2026-12-26" },
        });
        mutIds = res.mutationIds;
        expect(groupCalls).toBe(1);
        expect(res.settlements.every((s) => s.status === "saved_locally")).toBe(true);
      });

      engine.setOnline(true);
      await engine.syncNow();
      expect(sentBatches).toEqual([100, 20]);
      const deadLetters = await outboxStore.listDeadLetters();
      expect(deadLetters).toHaveLength(1);
      expect(deadLetters[0]?.op.op === "object.patch" && deadLetters[0].op.entityId === failedTaskId).toBe(true);
      expect(
        await engine.getMutationSettlement({
          entityType: "task",
          entityId: failedTaskId,
          mutationId: mutIds[7]!,
        }),
      ).toMatchObject({ status: "rejected", errorCode: "FORBIDDEN" });
      expect(
        await engine.getMutationSettlement({
          entityType: "task",
          entityId: tasks[0]!.id,
          mutationId: mutIds[0]!,
        }),
      ).toMatchObject({ status: "applied", outcome: "applied", serverVersion: 2 });

      // Follow-up edit on succeeded task syncs cleanly.
      await act(async () => {
        const followUp = await hook.update.mutateAsync({
          taskId: tasks[0]!.id,
          patch: { title: "edited after batch" },
        });
        expect(followUp.mutationId).not.toBeNull();
      });
      await engine.syncNow();
      expect(await outboxStore.listMutations()).toEqual([]);

      // Explicit groupId keeps atomic grouping intact; empty groupId throws.
      await act(async () => {
        const atomic = await hook.batchUpdate.mutateAsync({
          input: { taskIds: [tasks[1]!.id, tasks[2]!.id], scheduledDate: "2026-12-27" },
          groupId: "grp_explicit_tasks",
        });
        const rows = await outboxStore.listMutations();
        expect(rows.every((r) => r.groupId === "grp_explicit_tasks")).toBe(true);
        expect(atomic.mutationIds).toHaveLength(2);
      });
      for (const badGroupId of ["", " grp_pad", "grp_pad ", "g".repeat(129)]) {
        const badGroupErr = await hook.batchUpdate
          .mutateAsync({
            input: { taskIds: [tasks[3]!.id], scheduledDate: "2026-12-28" },
            groupId: badGroupId,
          })
          .then(() => null, (err: unknown) => err);
        expect(badGroupErr).toBeInstanceOf(Error);
      }

      // Empty batchUpdate skips enqueue and replica scans cleanly.
      const prevGroupCalls = groupCalls;
      let replicaListCalls = 0;
      const origList = replicaStore.listEntities.bind(replicaStore);
      replicaStore.listEntities = (type, filter) => {
        replicaListCalls += 1;
        return origList(type, filter);
      };
      try {
        const emptyRes = await hook.batchUpdate.mutateAsync({
          input: { taskIds: [], scheduledDate: "2026-12-28" },
        });
        expect(emptyRes.mutationIds).toEqual([]);
        expect(groupCalls).toBe(prevGroupCalls);
        expect(replicaListCalls).toBe(0);
      } finally {
        replicaStore.listEntities = origList;
      }
      // Missing task ID with no optimistic entries must not overwrite a cached task list.
      const cachedListKey = inkadeQueryKeys.tasks({ includeCompleted: true });
      const sentinel = [tasks[0]!];
      qc.setQueryData(cachedListKey, sentinel);
      try {
        const missingRes = await hook.batchUpdate.mutateAsync({
          input: { taskIds: [asTaskId("tsk_nonexistent_opt")], scheduledDate: "2026-12-28" },
        });
        expect(missingRes.updated).toEqual([]);
        expect(qc.getQueryData(cachedListKey)).toBe(sentinel);
      } finally {
        qc.removeQueries({ queryKey: cachedListKey, exact: true });
        engine.enqueueMutationGroupWithProjection = origGroup;
      }
    } finally {
      await engine.stop();
    }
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
    engine.enqueueMutationWithProjection = () => Promise.reject(new InkadeApiError(409, "VERSION_CONFLICT", "stale"));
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
    const origEnqueue = engine.enqueueMutationWithProjection.bind(engine);
    const deferredEnqueue = new Map<
      string,
      { readonly resolve: () => void; readonly reject: (err: Error) => void }
    >();
    Object.defineProperty(engine, "enqueueMutationWithProjection", {
      value: (input: Parameters<typeof engine.enqueueMutationWithProjection>[0]) => {
        if ("entityId" in input.op && input.op.entityId === taskAId) {
          return new Promise<Awaited<ReturnType<typeof origEnqueue>>>((resolve, reject) => {
            deferredEnqueue.set(taskAId, {
              resolve: () => void origEnqueue(input).then(resolve, reject),
              reject,
            });
          });
        }
        return origEnqueue(input);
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

  test("useLocalFirstPatchDocumentMeta isolates partial object.patch conflict, rebases KeepLocal expectedVersion, and restores full serverEntity on AcceptServer", async () => {
    for (const resolution of ["keep_local", "accept_server"] as const) {
      const replicaStore = new MemoryReplicaStore(`sdk_meta_conf_${resolution}`);
      const outboxStore = new MemoryOutboxStore(`sdk_meta_conf_${resolution}`);
      await replicaStore.putMeta(makeBootstrappedMeta());

      const targetDoc = makeTestDocument({
        id: asDocumentId(`doc_sdk_conf_${resolution}`),
        title: "Local Clip Title",
        version: 1,
        triage: { archived: false, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
});
      await replicaStore.applyEntriesMonotonic([
        {
          ...buildReplicaEntityRecord("document", targetDoc.id, targetDoc, {
            spaceId: targetDoc.spaceId,
            scopeRootType: "document",
            scopeRootId: targetDoc.id,
            version: 1,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: 2,
        },
      ]);

      let allowSecondPush = false;
      const pushedExpectedVersions: number[] = [];
      const remoteDoc: DocumentRecord = {
        ...targetDoc,
        title: "Remote Authoritative Title",
        version: 2,
        triage: { archived: false, snoozedUntil: null, markedUnread: true , noteMarkdown: null },
        updatedAt: "2026-12-10T01:00:00.000Z",
      };

      const engine = new SyncEngine({
        namespace: `sdk_meta_conf_${resolution}`,
        clientId: `cli_meta_${resolution}`,
        replicaStore,
        outboxStore,
        leaderElector: new SingleTabLeaderElector(),
        fallbackPullIntervalMs: 0,
        checksumCooldownMs: 600_000,
        transport: {
          whoami: () => Promise.reject(new TypeError("unused")),
          pull: (req) =>
            Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1,
              serverInstanceId: "srv_test_1",
              syncEpoch: "epoch_1",
              serverCurrentSeq: Math.max(5, req.lastSyncSeq),
              scopeHash: "scope_1",
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: Math.max(5, req.lastSyncSeq),
              bootstrapStartSeq: null,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            }),
          push: (req) => {
            for (const m of req.mutations) {
              if (m.op.op === "object.patch" && m.op.expectedVersion !== undefined) {
                pushedExpectedVersions.push(m.op.expectedVersion);
              }
            }
            return Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              syncEpoch: "epoch_1",
              serverCurrentSeq: 6,
              workspaceSchemaVersion: 1,
              results: req.mutations.map((m) =>
                !allowSecondPush
                  ? {
                      mutationId: m.mutationId,
                      status: "conflict" as const,
                      canonicalEntityId: targetDoc.id,
                      newVersion: 2,
                      entity: remoteDoc,
                      conflict: {
                        reason: "metadata_version_conflict",
                        baseVersion: 1,
                        serverVersion: 2,
                        ancestorMarkdown: null,
                        serverMarkdown: targetDoc.contentMarkdown,
                        localMarkdown: targetDoc.contentMarkdown,
                      },
                    }
                  : {
                      mutationId: m.mutationId,
                      status: "applied" as const,
                      canonicalEntityId: targetDoc.id,
                      newVersion: 3,
                      syncSeq: 6,
                      entity: {
                        ...remoteDoc,
                        version: 3,
                        triage: { archived: true, snoozedUntil: null, markedUnread: true , noteMarkdown: null },
                      },
                    },
              ),
            });
          },
          checksums: (req) =>
            Promise.resolve({ syncEpoch: req.syncEpoch, serverCurrentSeq: 5, stale: false, buckets: [] }),
          uploadBlobChunk: () => Promise.reject(new TypeError("unused")),
          getOversizeEntity: () => Promise.reject(new TypeError("unused")),
          uploadAttachment: () => Promise.reject(new TypeError("unused")),
        },
      });
      await engine.start();

      const qc = makeQueryClient();
      const onlineClient = createInkadeClient({
        baseUrl: "http://127.0.0.1:9999",
        fetch: () => Promise.reject(new TypeError("unused")),
      });
      let hook!: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
      function Probe(): null {
        hook = useLocalFirstPatchDocumentMeta();
        return null;
      }
      await mountHook<null>((onReady) => {
        onReady(null);
        return (
          <QueryClientProvider client={qc}>
            <InkadeSdkProvider client={onlineClient}>
              <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
                <Probe />
              </SyncEngineProvider>
            </InkadeSdkProvider>
          </QueryClientProvider>
        );
      });

      await act(async () => {
        await hook.mutateAsync({
          documentId: targetDoc.id,
          expectedVersion: targetDoc.version,
          triagePatch: { archived: true },
        });
      });

      await engine.syncNow();
      const conflicts = await outboxStore.listMutations({ status: "conflict" });
      expect(conflicts).toHaveLength(1);
      expect(pushedExpectedVersions).toEqual([1]);

      if (resolution === "keep_local") {
        allowSecondPush = true;
        await engine.resolveConflictKeepLocal(conflicts[0]!.mutationId);
        await engine.syncNow();
        expect(pushedExpectedVersions).toEqual([1, 2]);
        expect(await outboxStore.listMutations()).toEqual([]);
      } else {
        await engine.resolveConflictAcceptServer(conflicts[0]!.mutationId);
        expect(await outboxStore.listMutations()).toEqual([]);
        const restored = await replicaStore.getEntity<DocumentRecord>("document", targetDoc.id);
        expect(restored?.data.title).toBe("Remote Authoritative Title");
        expect(restored?.data.version).toBe(2);
        expect(restored?.data.triage?.archived).toBe(false);
        expect(restored?.data.triage?.markedUnread).toBe(true);
      }
      await engine.stop();
    }
  });

  test("useLocalFirstPatchDocumentMeta resolves live replica expectedVersion for followUpMutationId after prior patch settles", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_meta_followup");
    const outboxStore = new MemoryOutboxStore("sdk_meta_followup");
    await replicaStore.putMeta(makeBootstrappedMeta());

    const targetDoc = makeTestDocument({
      id: asDocumentId("doc_sdk_followup"),
      title: "Fixture Article",
      version: 2,
      triage: { archived: false, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
});
    await replicaStore.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord("document", targetDoc.id, targetDoc, {
          spaceId: targetDoc.spaceId,
          scopeRootType: "document",
          scopeRootId: targetDoc.id,
          version: 2,
          updatedAt: FIXED_TEST_ISO,
        }),
        syncSeq: 2,
      },
    ]);

    const pushedOps: Array<{ expectedVersion: number | undefined; archived: boolean | undefined }> = [];
    let currentServerDoc: DocumentRecord = targetDoc;
    const engine = new SyncEngine({
      namespace: "sdk_meta_followup",
      clientId: "cli_meta_followup",
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 600_000,
      transport: {
        whoami: () => Promise.reject(new TypeError("unused")),
        pull: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_test_1",
            syncEpoch: "epoch_1",
            serverCurrentSeq: Math.max(5, req.lastSyncSeq),
            scopeHash: "scope_1",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: Math.max(5, req.lastSyncSeq),
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        push: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "epoch_1",
            serverCurrentSeq: 6,
            workspaceSchemaVersion: 1,
            results: req.mutations.map((m) => {
              if (m.op.op !== "object.patch" || m.op.entityType !== "document") {
                throw new Error(`Unexpected push op: ${m.op.op}`);
              }
              const archived = m.op.patch.triagePatch?.archived;
              pushedOps.push({ expectedVersion: m.op.expectedVersion, archived });
              if (m.op.expectedVersion !== currentServerDoc.version) {
                return {
                  mutationId: m.mutationId,
                  status: "conflict" as const,
                  canonicalEntityId: targetDoc.id,
                  newVersion: currentServerDoc.version,
                  entity: currentServerDoc,
                  conflict: {
                    reason: "metadata_version_conflict",
                    baseVersion: m.op.expectedVersion ?? currentServerDoc.version,
                    serverVersion: currentServerDoc.version,
                    ancestorMarkdown: null,
                    serverMarkdown: currentServerDoc.contentMarkdown,
                    localMarkdown: currentServerDoc.contentMarkdown,
                  },
                };
              }
              currentServerDoc = {
                ...currentServerDoc,
                version: currentServerDoc.version + 1,
                triage: {
                  archived: archived ?? currentServerDoc.triage?.archived ?? false,
                  snoozedUntil: currentServerDoc.triage?.snoozedUntil ?? null,
                  markedUnread: currentServerDoc.triage?.markedUnread ?? false,
                  noteMarkdown: null,
                },
              };
              return {
                mutationId: m.mutationId,
                status: "applied" as const,
                canonicalEntityId: targetDoc.id,
                newVersion: currentServerDoc.version,
                syncSeq: 6,
                entity: currentServerDoc,
              };
            }),
          }),
        checksums: (req) =>
          Promise.resolve({ syncEpoch: req.syncEpoch, serverCurrentSeq: 5, stale: false, buckets: [] }),
        uploadBlobChunk: () => Promise.reject(new TypeError("unused")),
        getOversizeEntity: () => Promise.reject(new TypeError("unused")),
        uploadAttachment: () => Promise.reject(new TypeError("unused")),
      },
    });
    await engine.start();

    const qc = makeQueryClient();
    const onlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:9999",
      fetch: () => Promise.reject(new TypeError("unused")),
    });
    let hook!: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
    function Probe(): null {
      hook = useLocalFirstPatchDocumentMeta();
      return null;
    }
    await mountHook<null>((onReady) => {
      onReady(null);
      return (
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={onlineClient}>
            <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
              <Probe />
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    });

    let firstMutationId: string | null = null;
    await act(async () => {
      const first = await hook.mutateAsync({
        documentId: targetDoc.id,
        expectedVersion: 2,
        triagePatch: { archived: true },
      });
      firstMutationId = first.mutationId;
    });
    expect(typeof firstMutationId).toBe("string");

    await engine.syncNow();
    expect(await outboxStore.listMutations({ status: "conflict" })).toEqual([]);
    expect((await replicaStore.getEntity<DocumentRecord>("document", targetDoc.id))?.data.version).toBe(3);

    await act(async () => {
      await hook.mutateAsync({
        documentId: targetDoc.id,
        expectedVersion: 2,
        followUpMutationId: firstMutationId,
        triagePatch: { archived: false },
      });
    });

    await engine.syncNow();
    expect(await outboxStore.listMutations()).toEqual([]);
    expect(pushedOps).toEqual([
      { expectedVersion: 2, archived: true },
      { expectedVersion: 3, archived: false },
    ]);
    const finalEntity = await replicaStore.getEntity<DocumentRecord>("document", targetDoc.id);
    expect(finalEntity?.data.version).toBe(4);
    expect(finalEntity?.data.triage?.archived).toBe(false);
    await engine.stop();
  });

  test("followUpMutationId preserves optimistic lock against concurrent external pull instead of overwriting live server version", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_meta_followup_race");
    const outboxStore = new MemoryOutboxStore("sdk_meta_followup_race");
    await replicaStore.putMeta(makeBootstrappedMeta());

    const targetDoc = makeTestDocument({
      id: asDocumentId("doc_sdk_followup_race"),
      title: "Original Title",
      version: 2,
      triage: { archived: false, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
});
    await replicaStore.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord("document", targetDoc.id, targetDoc, {
          spaceId: targetDoc.spaceId,
          scopeRootType: "document",
          scopeRootId: targetDoc.id,
          version: 2,
          updatedAt: FIXED_TEST_ISO,
        }),
        syncSeq: 2,
      },
    ]);

    const pushedOps: Array<{ expectedVersion: number | undefined; archived: boolean | undefined }> = [];
    let currentServerDoc: DocumentRecord = targetDoc;
    const engine = new SyncEngine({
      namespace: "sdk_meta_followup_race",
      clientId: "cli_meta_followup_race",
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 600_000,
      transport: {
        whoami: () => Promise.reject(new TypeError("unused")),
        pull: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_test_1",
            syncEpoch: "epoch_1",
            serverCurrentSeq: Math.max(5, req.lastSyncSeq),
            scopeHash: "scope_1",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: Math.max(5, req.lastSyncSeq),
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        push: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "epoch_1",
            serverCurrentSeq: 6,
            workspaceSchemaVersion: 1,
            results: req.mutations.map((m) => {
              if (m.op.op !== "object.patch" || m.op.entityType !== "document") {
                throw new Error(`Unexpected push op: ${m.op.op}`);
              }
              const archived = m.op.patch.triagePatch?.archived;
              pushedOps.push({ expectedVersion: m.op.expectedVersion, archived });
              if (m.op.expectedVersion !== currentServerDoc.version) {
                return {
                  mutationId: m.mutationId,
                  status: "conflict" as const,
                  canonicalEntityId: targetDoc.id,
                  newVersion: currentServerDoc.version,
                  entity: currentServerDoc,
                  conflict: {
                    reason: "metadata_version_conflict",
                    baseVersion: m.op.expectedVersion ?? currentServerDoc.version,
                    serverVersion: currentServerDoc.version,
                    ancestorMarkdown: null,
                    serverMarkdown: currentServerDoc.contentMarkdown,
                    localMarkdown: currentServerDoc.contentMarkdown,
                  },
                };
              }
              currentServerDoc = {
                ...currentServerDoc,
                version: currentServerDoc.version + 1,
                triage: {
                  archived: archived ?? currentServerDoc.triage?.archived ?? false,
                  snoozedUntil: currentServerDoc.triage?.snoozedUntil ?? null,
                  markedUnread: currentServerDoc.triage?.markedUnread ?? false,
                  noteMarkdown: null,
                },
              };
              return {
                mutationId: m.mutationId,
                status: "applied" as const,
                canonicalEntityId: targetDoc.id,
                newVersion: currentServerDoc.version,
                syncSeq: 6,
                entity: currentServerDoc,
              };
            }),
          }),
        checksums: (req) =>
          Promise.resolve({ syncEpoch: req.syncEpoch, serverCurrentSeq: 5, stale: false, buckets: [] }),
        uploadBlobChunk: () => Promise.reject(new TypeError("unused")),
        getOversizeEntity: () => Promise.reject(new TypeError("unused")),
        uploadAttachment: () => Promise.reject(new TypeError("unused")),
      },
    });
    await engine.start();

    const qc = makeQueryClient();
    const onlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:9999",
      fetch: () => Promise.reject(new TypeError("unused")),
    });
    let hook!: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
    function Probe(): null {
      hook = useLocalFirstPatchDocumentMeta();
      return null;
    }
    await mountHook<null>((onReady) => {
      onReady(null);
      return (
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={onlineClient}>
            <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
              <Probe />
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    });

    // Archive succeeds offline -> online: v2 -> v3
    let firstMutationId: string | null = null;
    await act(async () => {
      const first = await hook.mutateAsync({
        documentId: targetDoc.id,
        expectedVersion: 2,
        triagePatch: { archived: true },
      });
      firstMutationId = first.mutationId;
    });
    await engine.syncNow();
    expect(currentServerDoc.version).toBe(3);

    // Concurrent external device edits document to v4 and replica receives that external update
    currentServerDoc = {
      ...currentServerDoc,
      title: "Edited Externally",
      version: 4,
    };
    await replicaStore.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord("document", targetDoc.id, currentServerDoc, {
          spaceId: targetDoc.spaceId,
          scopeRootType: "document",
          scopeRootId: targetDoc.id,
          version: 4,
          updatedAt: "2026-12-08T00:00:00.000Z",
        }),
        syncSeq: 7,
      },
    ]);

    // Undo still has stale vars.expectedVersion=2 + followUpMutationId; must resolve to settled version 3 (NOT replica's 4!)
    await act(async () => {
      await hook.mutateAsync({
        documentId: targetDoc.id,
        expectedVersion: 2,
        followUpMutationId: firstMutationId,
        triagePatch: { archived: false },
      });
    });
    await engine.syncNow();

    expect(pushedOps).toEqual([
      { expectedVersion: 2, archived: true },
      { expectedVersion: 3, archived: false },
    ]);
    const conflicts = await outboxStore.listMutations({ status: "conflict" });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.conflictDetail?.reason).toBe("metadata_version_conflict");
    expect(conflicts[0]?.conflictDetail?.baseVersion).toBe(3);
    expect(conflicts[0]?.conflictDetail?.serverVersion).toBe(4);
    await engine.stop();
  });

  test("followUpMutationId does not adopt replica version after prior mutation conflicted and was discarded via AcceptServer", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_meta_followup_accept_server");
    const outboxStore = new MemoryOutboxStore("sdk_meta_followup_accept_server");
    await replicaStore.putMeta(makeBootstrappedMeta());

    const targetDoc = makeTestDocument({
      id: asDocumentId("doc_sdk_followup_accept"),
      title: "Original Title",
      version: 2,
      triage: { archived: false, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
});
    await replicaStore.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord("document", targetDoc.id, targetDoc, {
          spaceId: targetDoc.spaceId,
          scopeRootType: "document",
          scopeRootId: targetDoc.id,
          version: 2,
          updatedAt: FIXED_TEST_ISO,
        }),
        syncSeq: 2,
      },
    ]);

    const pushedOps: Array<{ expectedVersion: number | undefined; archived: boolean | undefined }> = [];
    // External edit already moved server to v3 before firstMutation pushes
    const serverDocV3: DocumentRecord = {
      ...targetDoc,
      title: "External Title v3",
      version: 3,
      triage: { archived: false, snoozedUntil: null, markedUnread: false, noteMarkdown: null },
    };
    const engine = new SyncEngine({
      namespace: "sdk_meta_followup_accept_server",
      clientId: "cli_meta_followup_accept",
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 600_000,
      transport: {
        whoami: () => Promise.reject(new TypeError("unused")),
        pull: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_test_1",
            syncEpoch: "epoch_1",
            serverCurrentSeq: Math.max(5, req.lastSyncSeq),
            scopeHash: "scope_1",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: Math.max(5, req.lastSyncSeq),
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        push: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "epoch_1",
            serverCurrentSeq: 6,
            workspaceSchemaVersion: 1,
            results: req.mutations.map((m) => {
              if (m.op.op !== "object.patch" || m.op.entityType !== "document") {
                throw new Error(`Unexpected push op: ${m.op.op}`);
              }
              pushedOps.push({
                expectedVersion: m.op.expectedVersion,
                archived: m.op.patch.triagePatch?.archived,
              });
              return {
                mutationId: m.mutationId,
                status: "conflict" as const,
                canonicalEntityId: targetDoc.id,
                newVersion: serverDocV3.version,
                syncSeq: 6,
                entity: serverDocV3,
                conflict: {
                  reason: "metadata_version_conflict",
                  baseVersion: m.op.expectedVersion ?? serverDocV3.version,
                  serverVersion: serverDocV3.version,
                  ancestorMarkdown: null,
                  serverMarkdown: serverDocV3.contentMarkdown,
                  localMarkdown: serverDocV3.contentMarkdown,
                },
              };
            }),
          }),
        checksums: (req) =>
          Promise.resolve({ syncEpoch: req.syncEpoch, serverCurrentSeq: 5, stale: false, buckets: [] }),
        uploadBlobChunk: () => Promise.reject(new TypeError("unused")),
        getOversizeEntity: () => Promise.reject(new TypeError("unused")),
        uploadAttachment: () => Promise.reject(new TypeError("unused")),
      },
    });
    await engine.start();

    const qc = makeQueryClient();
    const onlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:9999",
      fetch: () => Promise.reject(new TypeError("unused")),
    });
    let hook!: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
    function Probe(): null {
      hook = useLocalFirstPatchDocumentMeta();
      return null;
    }
    await mountHook<null>((onReady) => {
      onReady(null);
      return (
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={onlineClient}>
            <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
              <Probe />
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    });

    let firstMutationId: string | null = null;
    await act(async () => {
      const first = await hook.mutateAsync({
        documentId: targetDoc.id,
        expectedVersion: 2,
        triagePatch: { archived: true },
      });
      firstMutationId = first.mutationId;
    });
    await engine.syncNow();
    const firstConflicts = await outboxStore.listMutations({ status: "conflict" });
    expect(firstConflicts).toHaveLength(1);

    // Resolving via AcceptServer deletes firstMutationId and updates replica to v3 (= expectedVersion + 1)
    await engine.resolveConflictAcceptServer(firstConflicts[0]!.mutationId);
    expect((await replicaStore.getEntity<DocumentRecord>("document", targetDoc.id))?.data.version).toBe(3);

    // Lingering Undo toast with expectedVersion=2 + followUpMutationId MUST NOT adopt replica's 3
    await act(async () => {
      await hook.mutateAsync({
        documentId: targetDoc.id,
        expectedVersion: 2,
        followUpMutationId: firstMutationId,
        triagePatch: { archived: false },
      });
    });
    await engine.syncNow();

    expect(pushedOps).toEqual([
      { expectedVersion: 2, archived: true },
      { expectedVersion: 2, archived: false },
    ]);
    const undoConflicts = await outboxStore.listMutations({ status: "conflict" });
    expect(undoConflicts).toHaveLength(1);
    expect(undoConflicts[0]?.conflictDetail?.baseVersion).toBe(2);
    expect(undoConflicts[0]?.conflictDetail?.serverVersion).toBe(3);
    await engine.stop();
  });

  test("followUpMutationId cold restart resolves replica version only when provably safe and preserves anti-clobber on external jumps", async () => {
    for (const externalJump of [false, true] as const) {
      const namespace = `sdk_meta_cold_restart_${String(externalJump)}`;
      const replicaStore = new MemoryReplicaStore(namespace);
      const outboxStore = new MemoryOutboxStore(namespace);
      await replicaStore.putMeta(makeBootstrappedMeta());
      const targetDoc = makeTestDocument({
        id: asDocumentId(`doc_sdk_cold_${String(externalJump)}`),
        title: "Cold Restart Doc",
        version: 2,
        triage: { archived: false, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
});
      await replicaStore.applyEntriesMonotonic([
        {
          ...buildReplicaEntityRecord("document", targetDoc.id, targetDoc, {
            spaceId: targetDoc.spaceId,
            scopeRootType: "document",
            scopeRootId: targetDoc.id,
            version: 2,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: 2,
        },
      ]);

      const pushedOps: Array<{ expectedVersion: number | undefined; archived: boolean | undefined }> = [];
      let currentServerDoc: DocumentRecord = targetDoc;
      const transport: SyncTransport = {
        whoami: () => Promise.reject(new TypeError("unused")),
        pull: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_test_1",
            syncEpoch: "epoch_1",
            serverCurrentSeq: Math.max(7, req.lastSyncSeq),
            scopeHash: "scope_1",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: Math.max(7, req.lastSyncSeq),
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        push: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "epoch_1",
            serverCurrentSeq: 8,
            workspaceSchemaVersion: 1,
            results: req.mutations.map((m) => {
              if (m.op.op !== "object.patch" || m.op.entityType !== "document") {
                throw new Error(`Unexpected push op: ${m.op.op}`);
              }
              const archived = m.op.patch.triagePatch?.archived;
              pushedOps.push({ expectedVersion: m.op.expectedVersion, archived });
              if (m.op.expectedVersion !== currentServerDoc.version) {
                return {
                  mutationId: m.mutationId,
                  status: "conflict" as const,
                  canonicalEntityId: targetDoc.id,
                  newVersion: currentServerDoc.version,
                  entity: currentServerDoc,
                  conflict: {
                    reason: "metadata_version_conflict",
                    baseVersion: m.op.expectedVersion ?? currentServerDoc.version,
                    serverVersion: currentServerDoc.version,
                    ancestorMarkdown: null,
                    serverMarkdown: currentServerDoc.contentMarkdown,
                    localMarkdown: currentServerDoc.contentMarkdown,
                  },
                };
              }
              currentServerDoc = {
                ...currentServerDoc,
                version: currentServerDoc.version + 1,
                triage: {
                  archived: archived ?? currentServerDoc.triage?.archived ?? false,
                  snoozedUntil: currentServerDoc.triage?.snoozedUntil ?? null,
                  markedUnread: currentServerDoc.triage?.markedUnread ?? false,
                  noteMarkdown: null,
                },
              };
              return {
                mutationId: m.mutationId,
                status: "applied" as const,
                canonicalEntityId: targetDoc.id,
                newVersion: currentServerDoc.version,
                syncSeq: 8,
                entity: currentServerDoc,
              };
            }),
          }),
        checksums: (req) =>
          Promise.resolve({ syncEpoch: req.syncEpoch, serverCurrentSeq: 7, stale: false, buckets: [] }),
        uploadBlobChunk: () => Promise.reject(new TypeError("unused")),
        getOversizeEntity: () => Promise.reject(new TypeError("unused")),
        uploadAttachment: () => Promise.reject(new TypeError("unused")),
      };
      const createEngine = (clientId: string): SyncEngine =>
        new SyncEngine({
          namespace,
          clientId,
          replicaStore,
          outboxStore,
          leaderElector: new SingleTabLeaderElector(),
          fallbackPullIntervalMs: 0,
          checksumCooldownMs: 600_000,
          transport,
        });
      const onlineClient = createInkadeClient({
        baseUrl: "http://127.0.0.1:9999",
        fetch: () => Promise.reject(new TypeError("unused")),
      });

      const engine1 = createEngine("cli_cold_before");
      await engine1.start();
      const qc1 = makeQueryClient();
      let hook1!: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
      function Probe1(): null {
        hook1 = useLocalFirstPatchDocumentMeta();
        return null;
      }
      await mountHook<null>((onReady) => {
        onReady(null);
        return (
          <QueryClientProvider client={qc1}>
            <InkadeSdkProvider client={onlineClient}>
              <SyncEngineProvider engine={engine1} outboxStore={outboxStore} replicaStore={replicaStore}>
                <Probe1 />
              </SyncEngineProvider>
            </InkadeSdkProvider>
          </QueryClientProvider>
        );
      });

      let firstMutationId: string | null = null;
      await act(async () => {
        const first = await hook1.mutateAsync({
          documentId: targetDoc.id,
          expectedVersion: 2,
          triagePatch: { archived: true },
        });
        firstMutationId = first.mutationId;
      });
      expect(typeof firstMutationId).toBe("string");
      await engine1.syncNow();
      expect(currentServerDoc.version).toBe(3);
      await engine1.stop();

      if (externalJump) {
        currentServerDoc = { ...currentServerDoc, title: "Edited Externally", version: 4 };
        await replicaStore.applyEntriesMonotonic([
          {
            ...buildReplicaEntityRecord("document", targetDoc.id, currentServerDoc, {
              spaceId: targetDoc.spaceId,
              scopeRootType: "document",
              scopeRootId: targetDoc.id,
              version: 4,
              updatedAt: "2026-12-08T00:00:00.000Z",
            }),
            syncSeq: 7,
          },
        ]);
      }

      // Simulated cold restart: fresh engine instance with an empty in-memory settled-version map.
      const engine2 = createEngine("cli_cold_after");
      await engine2.start();
      expect(engine2.getSettledMutationVersion(firstMutationId!)).toBeUndefined();
      const qc2 = makeQueryClient();
      let hook2!: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
      function Probe2(): null {
        hook2 = useLocalFirstPatchDocumentMeta();
        return null;
      }
      await mountHook<null>((onReady) => {
        onReady(null);
        return (
          <QueryClientProvider client={qc2}>
            <InkadeSdkProvider client={onlineClient}>
              <SyncEngineProvider engine={engine2} outboxStore={outboxStore} replicaStore={replicaStore}>
                <Probe2 />
              </SyncEngineProvider>
            </InkadeSdkProvider>
          </QueryClientProvider>
        );
      });

      await act(async () => {
        await hook2.mutateAsync({
          documentId: targetDoc.id,
          expectedVersion: 2,
          followUpMutationId: firstMutationId,
          triagePatch: { archived: false },
        });
      });
      await engine2.syncNow();

      if (!externalJump) {
        expect(pushedOps).toEqual([
          { expectedVersion: 2, archived: true },
          { expectedVersion: 3, archived: false },
        ]);
        expect(await outboxStore.listMutations()).toEqual([]);
        const finalEntity = await replicaStore.getEntity<DocumentRecord>("document", targetDoc.id);
        expect(finalEntity?.data.version).toBe(4);
        expect(finalEntity?.data.triage?.archived).toBe(false);
      } else {
        expect(pushedOps).toEqual([
          { expectedVersion: 2, archived: true },
          { expectedVersion: 2, archived: false },
        ]);
        const conflicts = await outboxStore.listMutations({ status: "conflict" });
        expect(conflicts).toHaveLength(1);
        expect(conflicts[0]?.conflictDetail?.baseVersion).toBe(2);
        expect(conflicts[0]?.conflictDetail?.serverVersion).toBe(4);
      }
      await engine2.stop();
    }
  });

  test("useLocalFirstPatchDocumentMeta handles addTags-only sync patches, dead-letter followUpMutationId, and 409 rollback when fetch fails", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_meta_edge_cases");
    const outboxStore = new MemoryOutboxStore("sdk_meta_edge_cases");
    await replicaStore.putMeta(makeBootstrappedMeta());

    const targetDoc = makeTestDocument({
      id: asDocumentId("doc_sdk_edge"),
      title: "Edge Initial",
      tags: ["base"],
      version: 2,
    });
    await replicaStore.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord("document", targetDoc.id, targetDoc, {
          spaceId: targetDoc.spaceId,
          scopeRootType: "document",
          scopeRootId: targetDoc.id,
          version: 2,
          updatedAt: FIXED_TEST_ISO,
        }),
        syncSeq: 2,
      },
    ]);

    await outboxStore.putDeadLetter({
      mutationId: "mut_dl_other",
      clientId: "cli_edge",
      clientSeq: 1,
      partitionKey: `doc:${targetDoc.id}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: targetDoc.id,
        expectedVersion: 1,
        patch: { title: "Other" },
      },
      failedAt: FIXED_TEST_ISO,
      errorCode: "VERSION_CONFLICT",
      errorMessage: "conflict",
      retryable: false,
    });
    await outboxStore.putDeadLetter({
      mutationId: "mut_dl_followup",
      clientId: "cli_edge",
      clientSeq: 2,
      partitionKey: `doc:${targetDoc.id}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: targetDoc.id,
        expectedVersion: 2,
        patch: { triagePatch: { archived: true } },
      },
      failedAt: FIXED_TEST_ISO,
      errorCode: "VERSION_CONFLICT",
      errorMessage: "conflict",
      retryable: false,
    });

    const enqueuedOps: Array<{
      readonly expectedVersion?: number | undefined;
      readonly addTags?: readonly string[] | undefined;
    }> = [];
    let throwConflictOnEnqueue = false;
    const engine = new SyncEngine({
      namespace: "sdk_meta_edge_cases",
      clientId: "cli_edge",
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: false,
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 600_000,
      transport: {
        whoami: () => Promise.reject(new TypeError("unused")),
        pull: () => Promise.reject(new TypeError("unused")),
        push: () => Promise.reject(new TypeError("unused")),
        checksums: () => Promise.reject(new TypeError("unused")),
        uploadBlobChunk: () => Promise.reject(new TypeError("unused")),
        getOversizeEntity: () => Promise.reject(new TypeError("unused")),
        uploadAttachment: () => Promise.reject(new TypeError("unused")),
      },
    });
    await engine.start();
    Object.defineProperty(engine, "getSettledMutationVersion", {
      value: undefined,
      configurable: true,
    });
    const origEnqueue = engine.enqueueMutationWithProjection.bind(engine);
    engine.enqueueMutationWithProjection = async (input) => {
      if (throwConflictOnEnqueue) {
        throw new InkadeApiError(409, "VERSION_CONFLICT", "stale version");
      }
      if (input.op.op === "object.patch" && input.op.entityType === "document") {
        enqueuedOps.push({
          expectedVersion: input.op.expectedVersion,
          addTags: input.op.patch.addTags,
        });
      }
      return origEnqueue(input);
    };

    const qc = makeQueryClient();
    qc.setQueryData(inkadeQueryKeys.document(targetDoc.id), targetDoc);
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:9999",
      fetch: () => Promise.reject(new TypeError("network down")),
    });

    let hook!: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
    function Probe(): null {
      hook = useLocalFirstPatchDocumentMeta();
      return null;
    }
    await mountHook<null>((onReady) => {
      onReady(null);
      return (
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={client}>
            <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
              <Probe />
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    });

    // 1. addTags without removeTags still merges optimistic tags; replica v2 vs expectedVersion=1 + dead-letter followUpMutationId keeps expectedVersion=1
    let tagRes!: Awaited<ReturnType<typeof hook.mutateAsync>>;
    await act(async () => {
      tagRes = await hook.mutateAsync({
        documentId: targetDoc.id,
        addTags: ["urgent"],
        expectedVersion: 1,
        followUpMutationId: "mut_dl_followup",
      });
    });
    expect(tagRes.document?.tags).toEqual(["base", "urgent"]);
    expect(enqueuedOps).toEqual([{ expectedVersion: 1, addTags: ["urgent"] }]);

    // An unrelated dead letter must not block a settled follow-up or its remove-only projection.
    await act(async () => {
      const removed = await hook.mutateAsync({
        documentId: targetDoc.id,
        removeTags: ["base"],
        expectedVersion: 1,
        followUpMutationId: "mut_already_settled",
      });
      expect(removed.document?.tags).toEqual(["urgent"]);
    });
    expect(enqueuedOps.at(-1)?.expectedVersion).toBe(2);

    // 2. When enqueue hits 409 and authoritative fetch fails, cache must roll back instead of keeping speculative title
    throwConflictOnEnqueue = true;
    let conflictErr: unknown = null;
    await act(async () => {
      try {
        await hook.mutateAsync({
          documentId: targetDoc.id,
          title: "Speculative Conflict Title",
          expectedVersion: 1,
        });
      } catch (err) {
        conflictErr = err;
      }
    });
    expect(conflictErr).toBeInstanceOf(Error);
    expect(String(conflictErr)).toContain("stale version");
    expect(qc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(targetDoc.id))?.title).toBe(
      "Edge Initial",
    );
    await engine.stop();
  });

  test("local-first document creation defaults empty-title slug, skips daily cache for articles, omits empty refs, and hashes oversize baselines", async () => {
    const replicaStore = new MemoryReplicaStore("sdk_lf_doc_boundaries");
    await replicaStore.putMeta(makeBootstrappedMeta());
    const { engine, outboxStore } = createOfflineEngineWithOutbox("sdk_lf_doc_boundaries", replicaStore);
    const qc = makeQueryClient();
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4511",
      fetch: () => Promise.reject(new TypeError("offline")),
    });

    interface DocHooks {
      readonly createDoc: ReturnType<typeof useLocalFirstCreateDocument>;
      readonly saveContent: ReturnType<typeof useLocalFirstSaveDocumentContent>;
    }
    const hooks = await mountHook<DocHooks>((onReady) => {
      function Probe(): null {
        onReady({
          createDoc: useLocalFirstCreateDocument(),
          saveContent: useLocalFirstSaveDocumentContent(),
        });
        return null;
      }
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

    const created = await act(() =>
      hooks.createDoc.mutateAsync({
        spaceId: spcId,
        kind: "article",
        title: "",
        dailyDate: "2026-12-20",
        contentMarkdown: "Plain body without attachments",
      }),
    );
    expect(created.document.slug).toBe("untitled");
    expect(qc.getQueryData(inkadeQueryKeys.dailyOutline("2026-12-20"))).toBeUndefined();
    const createRec = created.mutationId ? await outboxStore.getMutation(created.mutationId) : null;
    expect(createRec?.op.op).toBe("object.upsert");
    if (createRec?.op.op === "object.upsert") {
      expect("referencedAttachmentIds" in createRec.op.payload).toBe(false);
    }

    const oversizeId = asDocumentId("doc_oversize_lf_save");
    const oversizeDoc = makeTestDocument({
      id: oversizeId,
      workspaceId: wsId,
      spaceId: spcId,
      contentMarkdown: "oversize markdown body",
      version: 2,
    });
    await replicaStore.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord("document", oversizeId, oversizeDoc, {
          spaceId: spcId,
          scopeRootType: "document",
          scopeRootId: oversizeId,
          version: 2,
          updatedAt: FIXED_TEST_ISO,
        }),
        oversize: true,
        contentSha256: "deadbeef".repeat(8),
      },
    ]);
    const saved = await act(() =>
      hooks.saveContent.mutateAsync({
        documentId: oversizeId,
        contentMarkdown: "next markdown body",
        immediate: true,
      }),
    );
    const saveRec = saved.mutationId ? await outboxStore.getMutation(saved.mutationId) : null;
    expect(saveRec?.op.op).toBe("prose.patch");
    if (saveRec?.op.op === "prose.patch") {
      expect(saveRec.op.baseContentSha256).toBe(sha256Hex("oversize markdown body"));
    }

    await engine.stop();
  });

  test("useLocalFirstPatchDocumentMeta forwards followUpMutationId and adopts engine-rebased expectedVersion", async () => {
    const qc = makeQueryClient();
    const replicaStore = new MemoryReplicaStore("sdk_followup_meta_rebase");
    await replicaStore.putMeta(makeBootstrappedMeta());
    const { engine, outboxStore } = createOfflineEngineWithOutbox("sdk_followup_meta_rebase", replicaStore);
    const wsId = asWorkspaceId("ws_default");
    const spcId = asSpaceId("spc_followup");
    const docId = asDocumentId("doc_followup_sdk");
    const baseDoc = makeTestDocument({
      id: docId,
      workspaceId: wsId,
      spaceId: spcId,
      version: 2,
      properties: { stage: "done", budget: 4200 },
    });
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", docId, baseDoc, {
        spaceId: spcId,
        scopeRootType: "document",
        scopeRootId: docId,
        version: 2,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);
    qc.setQueryData(inkadeQueryKeys.document(docId), baseDoc);

    const seenFollowUps: Array<string | null | undefined> = [];
    const origEnqueue = engine.enqueueMutationWithProjection.bind(engine);
    engine.enqueueMutationWithProjection = async (input) => {
      seenFollowUps.push(input.followUpMutationId);
      const rebasedInput =
        input.followUpMutationId === "mut_prev_settled" && input.op.op === "object.patch"
          ? { ...input, op: { ...input.op, expectedVersion: 3 } }
          : input;
      return origEnqueue(rebasedInput);
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:19999",
      fetch: () => Promise.reject(new TypeError("offline")),
    });
    const patchHook = await mountHook<ReturnType<typeof useLocalFirstPatchDocumentMeta>>((onReady) => {
      function Probe(): null {
        onReady(useLocalFirstPatchDocumentMeta());
        return null;
      }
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

    const result = await act(() =>
      patchHook.mutateAsync({
        documentId: docId,
        expectedVersion: 2,
        followUpMutationId: "mut_prev_settled",
        propertiesPatch: { stage: "done", budget: 4200, approved: true },
      }),
    );

    expect(seenFollowUps).toEqual(["mut_prev_settled"]);
    expect(result.document?.version).toBe(3);
    expect(qc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.version).toBe(3);

    // Also verify pre-enqueue settled version alignment updates optimisticPut.version so monotonic
    // replica writes accept the optimistic document without dropping it.
    const origGetSettled = engine.getSettledMutationVersion.bind(engine);
    engine.getSettledMutationVersion = (id) => (id === "mut_settled_v4" ? 4 : origGetSettled(id));
    let capturedPutVersion: number | null | undefined;
    engine.enqueueMutationWithProjection = async (input) => {
      capturedPutVersion = input.projection?.puts?.[0]?.version;
      return origEnqueue(input);
    };
    const result2 = await act(() =>
      patchHook.mutateAsync({
        documentId: docId,
        expectedVersion: 3,
        followUpMutationId: "mut_settled_v4",
        propertiesPatch: { stage: "done", budget: 4200, approved: true, verified: true },
      }),
    );
    expect(capturedPutVersion).toBe(4);
    expect(result2.document?.version).toBe(4);
    await engine.stop();
  });

  test("[K01] create retry preserves stable docId/requestId and partial attachment failure retries only failed attachments without recreating document", async () => {
    const qc = makeQueryClient();
    const replicaStore = new MemoryReplicaStore("k01_retry_ns");
    await replicaStore.putMeta(makeBootstrappedMeta());
    const { engine, outboxStore } = createOfflineEngineWithOutbox("k01_retry_ns", replicaStore);
    const spcId = asSpaceId("spc_daily");

    const seenDocIds: string[] = [];
    const seenRequestIds: Array<string | undefined> = [];
    const origEnqueue = engine.enqueueMutationWithProjection.bind(engine);
    let failFirst = true;
    engine.enqueueMutationWithProjection = async (input) => {
      if (input.op.op === "object.upsert" && input.op.entityType === "document") {
        seenDocIds.push(input.op.entityId);
        seenRequestIds.push(input.requestId);
        if (failFirst) {
          failFirst = false;
          throw new TypeError("simulated network drop after request");
        }
      }
      return origEnqueue(input);
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:19999",
      fetch: () => Promise.reject(new TypeError("offline")),
    });
    const createHook = await mountHook<ReturnType<typeof useLocalFirstCreateDocument>>((onReady) => {
      function Probe(): null {
        onReady(useLocalFirstCreateDocument({ retry: 1 }));
        return null;
      }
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

    const created = await act(() =>
      createHook.mutateAsync({
        spaceId: spcId,
        kind: "article",
        title: "Idempotent Doc",
        contentMarkdown: "Body text",
      }),
    );

    expect(seenDocIds).toHaveLength(2);
    expect(seenDocIds[0]).toBe(seenDocIds[1]);
    expect(seenDocIds[0]).toBe(created.document.id);
    expect(seenRequestIds[0]).toBeTruthy();
    expect(seenRequestIds[0]).toBe(seenRequestIds[1]);
    expect(created.requestId).toBe(seenRequestIds[0]);

    // Partial attachment failure: body persisted once, draft NOT cleared, retry touches only failed attachment.
    let bodyPersistCalls = 0;
    const uploadedAttempts: string[] = [];
    let draftClearedCount = 0;
    let bodyPersistedCount = 0;
    let failSecondOnce = true;

    const firstReceipt = await executeDocumentWriteWithAttachments({
      persistBody: () => {
        bodyPersistCalls += 1;
        return Promise.resolve(created);
      },
      attachments: [
        { id: "att_ok", filename: "ok.png" },
        { id: "att_flaky", filename: "flaky.png" },
      ],
      uploadAttachment: (_docId, item) => {
        uploadedAttempts.push(item.id);
        if (item.id === "att_flaky" && failSecondOnce) {
          failSecondOnce = false;
          return Promise.reject(new Error("upload timeout"));
        }
        return Promise.resolve({ url: `/api/v1/attachments/${item.id}/download`, filename: item.filename });
      },
      onBodyPersisted: () => {
        bodyPersistedCount += 1;
      },
      onDraftClearAllowed: () => {
        draftClearedCount += 1;
      },
    });

    expect(bodyPersistCalls).toBe(1);
    expect(bodyPersistedCount).toBe(1);
    expect(firstReceipt.bodyPersisted).toBe(true);
    expect(firstReceipt.canClearDraft).toBe(false);
    expect(draftClearedCount).toBe(0);
    expect(firstReceipt.failedAttachments.map((a) => a.id)).toEqual(["att_flaky"]);

    const retryReceipt = await firstReceipt.retryFailedAttachments();
    expect(bodyPersistCalls).toBe(1);
    expect(uploadedAttempts).toEqual(["att_ok", "att_flaky", "att_flaky"]);
    expect(retryReceipt.canClearDraft).toBe(true);
    expect(retryReceipt.failedAttachments).toEqual([]);
    expect(retryReceipt.attachmentResults).toHaveLength(2);
    expect(draftClearedCount).toBe(1);

    await engine.stop();
  });

  test("[K01] leader direct requestId deduplicates without double enqueue, distinct saves of same content get distinct requestIds, and REST fallback sends Idempotency-Key", async () => {
    const qc = makeQueryClient();
    const replicaStore = new MemoryReplicaStore("k01_dedup_ns");
    await replicaStore.putMeta(makeBootstrappedMeta());
    const { engine, outboxStore } = createOfflineEngineWithOutbox("k01_dedup_ns", replicaStore);
    const spcId = asSpaceId("spc_daily");
    const docId = asDocumentId("doc_dedup_1");

    // 1) Leader/direct-write path deduplicates identical requestId without double outbox enqueue
    const firstDirect = await engine.enqueueMutationWithProjection({
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: { spaceId: spcId, kind: "article", title: "Dedup Doc", contentMarkdown: "v1" },
      },
      requestId: "req_leader_dedup_1",
    });
    const secondDirect = await engine.enqueueMutationWithProjection({
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: { spaceId: spcId, kind: "article", title: "Dedup Doc", contentMarkdown: "v1" },
      },
      requestId: "req_leader_dedup_1",
    });
    expect(secondDirect.record.mutationId).toBe(firstDirect.record.mutationId);
    const queuedAfterDedup = await outboxStore.listMutations();
    expect(queuedAfterDedup).toHaveLength(1);

    // 2) Two separate save invocations with identical content produce distinct requestIds (undo-safe)
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:19999",
      fetch: () => Promise.reject(new TypeError("offline")),
    });
    const saveHook = await mountHook<ReturnType<typeof useLocalFirstSaveDocumentContent>>((onReady) => {
      function Probe(): null {
        onReady(useLocalFirstSaveDocumentContent());
        return null;
      }
      return (
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={offlineClient}>
            <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore}>
              <Probe />
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    });
    const saveA = await act(() =>
      saveHook.mutateAsync({ documentId: docId, contentMarkdown: "Hello undo", immediate: true }),
    );
    const saveB = await act(() =>
      saveHook.mutateAsync({ documentId: docId, contentMarkdown: "Hello undo", immediate: true }),
    );
    expect(saveA.requestId).toBeTruthy();
    expect(saveB.requestId).toBeTruthy();
    expect(saveA.requestId).not.toBe(saveB.requestId);
    await engine.stop();

    // 3) REST fallback without sync engine sends Idempotency-Key for both document & task create
    const seenHeaders: Array<{ readonly path: string; readonly key: string | null }> = [];
    const restFetch: FetchLike = (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      const hdrs = new Headers(init?.headers);
      seenHeaders.push({ path: url.pathname, key: hdrs.get("Idempotency-Key") });
      if (url.pathname === "/api/v1/documents") {
        return Promise.resolve(jsonResponse({ document: makeTestDocument({ id: asDocumentId("doc_rest_1") }) }, 201));
      }
      if (url.pathname === "/api/v1/tasks") {
        return Promise.resolve(jsonResponse({ task: makeTestTask({ id: asTaskId("tsk_rest_1") }) }, 201));
      }
      return Promise.resolve(jsonResponse({}));
    };
    const restClient = createInkadeClient({ baseUrl: "http://127.0.0.1:4555", fetch: restFetch });
    const restQc = makeQueryClient();
    interface RestHooks {
      readonly createDoc: ReturnType<typeof useLocalFirstCreateDocument>;
      readonly tasks: ReturnType<typeof useLocalFirstTaskMutations>;
    }
    const restHooks = await mountHook<RestHooks>((onReady) => {
      function Probe(): null {
        onReady({ createDoc: useLocalFirstCreateDocument(), tasks: useLocalFirstTaskMutations() });
        return null;
      }
      return (
        <QueryClientProvider client={restQc}>
          <InkadeSdkProvider client={restClient}>
            <Probe />
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    });
    await act(() =>
      restHooks.createDoc.mutateAsync({ spaceId: spcId, kind: "article", title: "REST Idem" }),
    );
    await act(() =>
      restHooks.tasks.create.mutateAsync({ input: { spaceId: spcId, title: "REST Task Idem" } }),
    );
    expect(seenHeaders.find((h) => h.path === "/api/v1/documents")?.key).toBeTruthy();
    expect(seenHeaders.find((h) => h.path === "/api/v1/tasks")?.key).toBeTruthy();
  });

  test("[K04] syncInboxFeedCachesFromReplica auto-resolves viewerUserId from cached whoami and strips self-authored notes via SSOT", async () => {
    const qc = makeQueryClient();
    const replicaStore = new MemoryReplicaStore("k04_replica_whoami");
    await replicaStore.putMeta(makeBootstrappedMeta());

    qc.setQueryData(inkadeQueryKeys.whoami(), {
      workspaceId: asWorkspaceId("ws_test"),
      principalKind: "user",
      tokenId: null,
      tokenName: null,
      userId: "usr_me",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
    });

    const feedKey = inkadeQueryKeys.inboxFeed({});
    qc.setQueryData(feedKey, {
      items: [
        {
          kind: "comment_reply",
          id: "cmt_self_human",
          commentId: asEntityCommentId("cmt_self_human"),
          targetType: "document",
          targetId: asDocumentId("doc_1"),
          targetTitle: "Doc 1",
          spaceId: asSpaceId("spc_daily"),
          parentId: null,
          quote: null,
          bodyMarkdown: "My own note",
          authorType: "human",
          authorId: "usr_me",
          authorName: "Me",
          status: "open",
          updatedAt: FIXED_TEST_ISO,
          isRead: false,
        },
        {
          kind: "comment_reply",
          id: "cmt_self_collab",
          commentId: asEntityCommentId("cmt_self_collab"),
          targetType: "document",
          targetId: asDocumentId("doc_1"),
          targetTitle: "Doc 1",
          spaceId: asSpaceId("spc_daily"),
          parentId: null,
          quote: null,
          bodyMarkdown: "My own collaborator note",
          authorType: "collaborator",
          authorId: "usr_me",
          authorName: "Me",
          status: "open",
          updatedAt: FIXED_TEST_ISO,
          isRead: false,
        },
        {
          kind: "comment_reply",
          id: "cmt_other_user",
          commentId: asEntityCommentId("cmt_other_user"),
          targetType: "document",
          targetId: asDocumentId("doc_1"),
          targetTitle: "Doc 1",
          spaceId: asSpaceId("spc_daily"),
          parentId: asEntityCommentId("cmt_self_human"),
          quote: null,
          bodyMarkdown: "Reply from Alice",
          authorType: "collaborator",
          authorId: "usr_alice",
          authorName: "Alice",
          status: "open",
          updatedAt: FIXED_TEST_ISO,
          isRead: false,
        },
        {
          kind: "comment_reply",
          id: "cmt_agent",
          commentId: asEntityCommentId("cmt_agent"),
          targetType: "document",
          targetId: asDocumentId("doc_1"),
          targetTitle: "Doc 1",
          spaceId: asSpaceId("spc_daily"),
          parentId: asEntityCommentId("cmt_self_human"),
          quote: null,
          bodyMarkdown: "Reply from Agent",
          authorType: "agent",
          authorId: "tok_1",
          authorName: "Agent",
          status: "open",
          updatedAt: FIXED_TEST_ISO,
          isRead: false,
        },
      ],
      nextCursor: null,
      counts: { total: 4, unread: 4, triage: 0, agent_update: 0, thread_waiting: 0, comment_reply: 4 },
    });

    await syncInboxFeedCachesFromReplica(qc, replicaStore, { online: true });
    const patched = qc.getQueryData<{ readonly items: readonly { readonly id: string }[] }>(feedKey);
    expect(patched?.items.map((i) => i.id)).toEqual(["cmt_other_user", "cmt_agent"]);
  });
});
