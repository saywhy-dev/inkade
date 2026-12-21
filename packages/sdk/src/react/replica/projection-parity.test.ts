import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityPropertySchemaId,
  asProjectId,
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asWorkflowStateId,
  asWorkspaceId,
  computeSyncEntityChecksum,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentRecord,
  type EntityPropertySchema,
  type InboxFeedResponse,
  type ProjectMilestoneRecord,
  type SavedView,
  type Space,
  type WorkflowStateRecord,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type ReplicaSyncMeta,
} from "@inkade/sync-engine";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { FIXED_TEST_ISO, makeTestDocument } from "../../test-helpers.ts";
import { hydrateQueryClientFromReplica } from "./replica-hydrate.ts";
import { buildReplicaEntityRecord } from "./replica-readers.ts";

const WS_ID = asWorkspaceId("ws_r3_sdk");
const SPC_INBOX = asSpaceId("spc_r3_inbox");
const SPC_MAIN = asSpaceId("spc_r3_main");
const DOC_A = asDocumentId("doc_r3_sdk_a");
const DOC_GHOST = asDocumentId("doc_r3_sdk_ghost");
const PRJ_A = asProjectId("prj_r3_sdk_a");
const MLS_A = asProjectMilestoneId("mls_r3_sdk_a");
const WF_WS = asWorkflowStateId("wst_r3_sdk_ws");
const WF_SPC = asWorkflowStateId("wst_r3_sdk_spc");
const EPS_DOC = asEntityPropertySchemaId("eps_r3_sdk_doc");
const EPS_TASK = asEntityPropertySchemaId("eps_r3_sdk_task");
const VIEW_GHOST = asSavedViewId("view_r3_sdk_ghost");

function readyMeta(lastSeq = 10): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: "ep_r3_sdk",
    lastSeq,
    scopeHash: null,
    bootstrapComplete: true,
    bootstrapPhase: "ready",
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: Date.now(),
    lastPullAt: null,
    lastPushAt: null,
    serverInstanceId: null,
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
  };
}

function mountActive(qc: QueryClient, queryKey: readonly unknown[], initial: unknown): () => void {
  qc.setQueryData(queryKey, initial);
  const obs = new QueryObserver(qc, {
    queryKey,
    queryFn: () => new Promise(() => undefined),
    staleTime: Infinity,
  });
  return obs.subscribe(() => undefined);
}

describe("R3 SDK replica hydration parity for rollbacks, deletions, and filtered metadata", () => {
  test("authoritative rollback delta replaces equal-version document, list, and inbox-feed entries and removes deleted ghost inbox item", async () => {
    const store = new MemoryReplicaStore("r3_sdk_rollback");
    const outbox = new MemoryOutboxStore("r3_sdk_rollback");
    const confirmedDoc = makeTestDocument({
      id: DOC_A,
      workspaceId: WS_ID,
      spaceId: SPC_INBOX,
      title: "Confirmed Title",
      version: 1,
      updatedAt: FIXED_TEST_ISO,
    });
    const ghostDoc = makeTestDocument({
      id: DOC_GHOST,
      workspaceId: WS_ID,
      spaceId: SPC_INBOX,
      title: "Ghost Clip",
      kind: "clip",
      version: 1,
      updatedAt: "2026-12-15T10:05:00.000Z",
    });
    const inboxSpace: Space = {
      id: SPC_INBOX,
      workspaceId: WS_ID,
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
    await store.applyEntriesMonotonic(
      [
        { ...buildReplicaEntityRecord("space", SPC_INBOX, inboxSpace, { spaceId: SPC_INBOX, scopeRootType: "space", scopeRootId: SPC_INBOX, updatedAt: FIXED_TEST_ISO }), syncSeq: 1 },
        { ...buildReplicaEntityRecord("document", DOC_A, confirmedDoc, { spaceId: SPC_INBOX, scopeRootType: "document", scopeRootId: DOC_A, version: 1, updatedAt: FIXED_TEST_ISO }), syncSeq: 2 },
      ],
      [],
      readyMeta(2),
    );

    const engine = new SyncEngine({
      namespace: "r3_sdk_rollback",
      replicaStore: store,
      outboxStore: outbox,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 60 * 60 * 1000,
      localDebounceMs: 0,
      transport: {
        push: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_r3_sdk",
            serverCurrentSeq: 3,
            results: req.mutations.map((m) => ({
              mutationId: m.mutationId,
              status: "rejected" as const,
              errorCode: "FORBIDDEN",
              errorMessage: "denied",
              retryable: false,
            })),
            workspaceSchemaVersion: 1,
          }),
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_r3_sdk",
            syncEpoch: "ep_r3_sdk",
            serverCurrentSeq: 3,
            scopeHash: "sc_r3_sdk",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 3,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        checksums: () => {
          const spcB = computeSyncEntityChecksum(SPC_INBOX, 1);
          const docB = computeSyncEntityChecksum(DOC_A, 2);
          return Promise.resolve({
            syncEpoch: "ep_r3_sdk",
            serverCurrentSeq: 3,
            stale: false,
            buckets: [
              { entityType: "space" as const, bucket: spcB.bucket, count: 1, hashHiSum: spcB.hashHi, hashLoSum: spcB.hashLo },
              { entityType: "document" as const, bucket: docB.bucket, count: 1, hashHiSum: docB.hashHi, hashLoSum: docB.hashLo },
            ],
          });
        },
        uploadBlobChunk: (sha256, chunkIndex, totalChunks, bytes) =>
          Promise.resolve({
            sha256,
            chunkIndex,
            totalChunks,
            receivedChunks: chunkIndex + 1,
            complete: chunkIndex + 1 === totalChunks,
            byteSize: bytes.byteLength,
          }),
        getOversizeEntity: () => Promise.reject(new Error("unused")),
        uploadAttachment: () => Promise.reject(new Error("unused")),
      },
    });
    const emittedDeltas: Parameters<Parameters<SyncEngine["subscribeReplicaDelta"]>[0]>[0][] = [];
    const unsubDelta = engine.subscribeReplicaDelta((delta) => emittedDeltas.push(delta));
    await engine.start();

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const badOptDoc: DocumentRecord = {
      ...confirmedDoc,
      title: "Rejected Optimistic Title",
      updatedAt: "2026-12-15T10:05:00.000Z",
    };
    const feedKey = inkadeQueryKeys.inboxFeed({ includeRead: false });
    const seedFeed: InboxFeedResponse = {
      items: [
        { kind: "triage", id: `triage:${DOC_A}`, documentId: DOC_A, spaceId: SPC_INBOX, documentKind: "article", title: badOptDoc.title, updatedAt: badOptDoc.updatedAt, isRead: false, document: badOptDoc },
        { kind: "triage", id: `triage:${DOC_GHOST}`, documentId: DOC_GHOST, spaceId: SPC_INBOX, documentKind: "clip", title: ghostDoc.title, updatedAt: ghostDoc.updatedAt, isRead: false, document: ghostDoc },
      ],
      nextCursor: null,
      counts: { total: 2, unread: 2, triage: 2, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
    };
    const unsubs = [
      mountActive(qc, inkadeQueryKeys.document(DOC_A), badOptDoc),
      mountActive(qc, inkadeQueryKeys.documents({}), [badOptDoc, ghostDoc]),
      mountActive(qc, feedKey, seedFeed),
    ];

    try {
      await engine.enqueueMutationWithProjection({
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: DOC_A,
          expectedVersion: 1,
          patch: { title: badOptDoc.title },
        },
        projection: {
          puts: [
            {
              ...buildReplicaEntityRecord("document", DOC_A, badOptDoc, {
                spaceId: SPC_INBOX,
                scopeRootType: "document",
                scopeRootId: DOC_A,
                version: 1,
                updatedAt: badOptDoc.updatedAt,
              }),
              syncSeq: 0,
            },
          ],
        },
      });
      await engine.enqueueMutationWithProjection({
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: DOC_GHOST,
          payload: { spaceId: SPC_INBOX, kind: "clip", title: ghostDoc.title, contentMarkdown: "" },
        },
        projection: {
          puts: [
            {
              ...buildReplicaEntityRecord("document", DOC_GHOST, ghostDoc, {
                spaceId: SPC_INBOX,
                scopeRootType: "document",
                scopeRootId: DOC_GHOST,
                version: 1,
                updatedAt: ghostDoc.updatedAt,
              }),
              syncSeq: 0,
            },
          ],
        },
      });
      emittedDeltas.length = 0;
      await engine.syncNow();

      const mergedUpserts = emittedDeltas.flatMap((d) => d.upserts);
      const mergedDeletes = emittedDeltas.flatMap((d) => d.deletes);
      const mergedReplaceKeys = emittedDeltas.flatMap((d) => d.replaceKeys ?? []);
      expect(mergedReplaceKeys).toContain(`document:${DOC_A}`);

      await hydrateQueryClientFromReplica(qc, store, {
        online: true,
        delta: {
          upserts: mergedUpserts,
          deletes: mergedDeletes,
          replaceKeys: mergedReplaceKeys,
        },
      });
    } finally {
      unsubDelta();
      for (const u of unsubs) u();
      await engine.stop();
    }

    expect(qc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(DOC_A))?.title).toBe("Confirmed Title");
    const docsAfter = qc.getQueryData<readonly DocumentRecord[]>(inkadeQueryKeys.documents({}));
    expect(docsAfter?.map((d) => `${d.id}:${d.title}`)).toEqual([`${DOC_A}:Confirmed Title`]);
    const feedAfter = qc.getQueryData<InboxFeedResponse>(feedKey);
    expect(feedAfter?.items.map((it) => `${it.kind === "triage" ? it.documentId : ""}:${it.kind === "triage" ? it.title : ""}`)).toEqual([
      `${DOC_A}:Confirmed Title`,
    ]);
  });

  test("preserves filtered workflow-states and property-schemas, reconciles workflow-state(id) and project-milestones(id), and clears last deleted saved_view pre-bootstrap", async () => {
    const store = new MemoryReplicaStore("r3_sdk_meta_filters");
    const wfWs: WorkflowStateRecord = {
      id: WF_WS,
      workspaceId: WS_ID,
      scopeType: "workspace",
      scopeId: null,
      name: "Backlog",
      category: "backlog",
      color: "slate",
      position: 0,
      isDefault: true,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const wfSpc: WorkflowStateRecord = {
      ...wfWs,
      id: WF_SPC,
      scopeType: "space",
      scopeId: SPC_MAIN,
      name: "Space Active",
      category: "started",
      position: 1,
      isDefault: false,
    };
    const epsDoc: EntityPropertySchema = {
      id: EPS_DOC,
      workspaceId: WS_ID,
      spaceId: SPC_MAIN,
      entityType: "document",
      scopeType: "space",
      scopeId: SPC_MAIN,
      fields: [],
      schemaVersion: 1,
      updatedAt: FIXED_TEST_ISO,
    };
    const epsTask: EntityPropertySchema = {
      ...epsDoc,
      id: EPS_TASK,
      entityType: "task",
    };
    const milestone: ProjectMilestoneRecord = {
      id: MLS_A,
      workspaceId: WS_ID,
      projectId: PRJ_A,
      name: "Confirmed Milestone",
      description: "",
      targetDate: null,
      sortOrder: 0,
      completedAt: null,
      version: 1,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const ghostView: SavedView = {
      id: VIEW_GHOST,
      workspaceId: WS_ID,
      targetEntityType: "document",
      name: "Ghost View",
      filter: {},
      displayMode: "table",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };

    await store.applyEntriesMonotonic([
      { ...buildReplicaEntityRecord("workflow_state", WF_WS, wfWs, { spaceId: null, scopeRootType: "workspace", scopeRootId: WS_ID, updatedAt: FIXED_TEST_ISO }), syncSeq: 1 },
      { ...buildReplicaEntityRecord("workflow_state", WF_SPC, wfSpc, { spaceId: SPC_MAIN, scopeRootType: "space", scopeRootId: SPC_MAIN, updatedAt: FIXED_TEST_ISO }), syncSeq: 2 },
      { ...buildReplicaEntityRecord("entity_property_schema", EPS_DOC, epsDoc, { spaceId: SPC_MAIN, scopeRootType: "space", scopeRootId: SPC_MAIN, updatedAt: FIXED_TEST_ISO }), syncSeq: 3 },
      { ...buildReplicaEntityRecord("entity_property_schema", EPS_TASK, epsTask, { spaceId: SPC_MAIN, scopeRootType: "space", scopeRootId: SPC_MAIN, updatedAt: FIXED_TEST_ISO }), syncSeq: 4 },
      { ...buildReplicaEntityRecord("project_milestone", MLS_A, milestone, { spaceId: SPC_MAIN, scopeRootType: "project", scopeRootId: PRJ_A, updatedAt: FIXED_TEST_ISO }), syncSeq: 5 },
    ]);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const wfFilteredKey = inkadeQueryKeys.workflowStates({ scopeType: "space", scopeId: SPC_MAIN });
    const epsFilteredKey = inkadeQueryKeys.propertySchemas({ entityType: "document" });
    const wfDetailKey = inkadeQueryKeys.workflowState(WF_WS);
    const milestonesKey = inkadeQueryKeys.projectMilestones(PRJ_A);
    const viewsKey = inkadeQueryKeys.savedViews();

    const unsubs = [
      mountActive(qc, wfFilteredKey, [wfSpc]),
      mountActive(qc, wfDetailKey, { ...wfWs, name: "Stale Optimistic Name" }),
      mountActive(qc, epsFilteredKey, [epsDoc]),
      mountActive(qc, milestonesKey, [{ ...milestone, name: "Stale Milestone" }]),
      mountActive(qc, viewsKey, [ghostView]),
    ];

    await hydrateQueryClientFromReplica(qc, store, {
      online: true,
      delta: {
        upserts: [
          { entityType: "workflow_state", entityId: WF_WS },
          { entityType: "entity_property_schema", entityId: EPS_DOC },
          { entityType: "project_milestone", entityId: MLS_A },
        ],
        deletes: [{ entityType: "saved_view", entityId: VIEW_GHOST }],
      },
    });
    for (const u of unsubs) u();

    expect(qc.getQueryData<readonly WorkflowStateRecord[]>(wfFilteredKey)?.map((s) => s.id)).toEqual([WF_SPC]);
    expect(qc.getQueryData<WorkflowStateRecord>(wfDetailKey)?.name).toBe("Backlog");
    expect(qc.getQueryData<readonly EntityPropertySchema[]>(epsFilteredKey)?.map((s) => s.id)).toEqual([EPS_DOC]);
    expect(qc.getQueryData<readonly ProjectMilestoneRecord[]>(milestonesKey)?.map((m) => m.name)).toEqual(["Confirmed Milestone"]);
    expect(qc.getQueryData<readonly SavedView[]>(viewsKey)).toEqual([]);
  });
});
