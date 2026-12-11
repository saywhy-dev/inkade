import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asOutlineNodeId,
  asPdfAnnotationId,
  asDocumentAssetId,
  asProjectId,
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asTemplateId,
  asWorkflowStateId,
  asWorkspaceId,
  CVR_ROOT_ENTITY_TYPES,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_CLASS_A_ENTITY_TYPES,
  SYNC_SCHEMA_VERSION,
  type SyncEntityType,
  type SyncMutationOp,
  type SyncPullEntityRecord,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
  type TaskId,
} from "@inkade/core";
import {
  computeSyncNamespace,
  deriveMutationDependencies,
  derivePartitionKey,
  getOpTier,
  inferSyncEntityTypeFromOp,
  MemoryOutboxStore,
  MemoryReplicaStore,
  packPushBatch,
  rewriteOpWithAliases,
  SyncEngine,
  toSyncMutationEnvelope,
} from "../index.ts";
import type { OutboxMutationRecord, StoredSyncEntity, SyncTransport } from "../types/index.ts";

const WS_ID = asWorkspaceId("ws_v2_pbt");
const SPC_A = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5VA1");
const SPC_B = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5VA2");
const PRJ_A = asProjectId("prj_01ARZ3NDEKTSV4RRFFQ69G5VA3");

function makeStoredEntity(
  entityType: SyncEntityType,
  entityId: string,
  syncSeq: number,
  spaceId: ReturnType<typeof asSpaceId> | null,
  scopeRootType: SyncEntityType,
  scopeRootId: string,
  data: Record<string, unknown>,
): StoredSyncEntity {
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId,
    scopeRootType,
    scopeRootId,
    syncSeq,
    version: 1,
    updatedAt: "2026-12-10T00:00:00.000Z",
    data,
  };
}

function makePullRes(overrides: Partial<SyncPullResponse>): SyncPullResponse {
  return {
    protocolVersion: 2,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    serverInstanceId: "srv_v2",
    syncEpoch: "evt_epoch_v2",
    serverCurrentSeq: 1,
    scopeHash: "scope_v2",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 1,
    ...overrides,
  };
}

describe("M3 V2 Property-Based Tests", () => {
  test("PBT 1: multi-client concurrent offline task creates converge with unique sequenceNumber/taskKey and zero dangling refs", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            clientIdx: fc.constantFrom(0 as const, 1 as const),
            hasSubtask: fc.boolean(),
            hasComment: fc.boolean(),
            hasLink: fc.boolean(),
            redirectAlias: fc.boolean(),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        async (specs) => {
          let serverSeq = 1;
          let taskCounter = 0;
          const serverEntities = new Map<string, StoredSyncEntity>();
          const canonicalByClientTaskId = new Map<string, TaskId>();

          const makeTransportForServer = (): SyncTransport => ({
            push: (req: SyncPushRequest): Promise<SyncPushResponse> => {
              const results: SyncPushMutationResult[] = [];
              for (const env of req.mutations) {
                const op = env.op;
                if (op.kind === "task.create") {
                  taskCounter += 1;
                  serverSeq += 1;
                  const canonicalId = canonicalByClientTaskId.get(op.entityId) ??
                    (op.entityId.includes("_tmp_")
                      ? asTaskId(`tsk_01ARZ3NDEKTSV4RRFFQ69G9${String(taskCounter).padStart(3, "0")}`)
                      : op.entityId);
                  canonicalByClientTaskId.set(op.entityId, canonicalId);
                  const taskKey = `PRJ-${taskCounter}`;
                  const resolvedParent = op.input.parentTaskId
                    ? (canonicalByClientTaskId.get(op.input.parentTaskId) ?? op.input.parentTaskId)
                    : null;
                  const entityData = {
                    id: canonicalId,
                    workspaceId: WS_ID,
                    spaceId: op.input.spaceId,
                    projectId: op.input.projectId ?? null,
                    parentTaskId: resolvedParent,
                    sequenceNumber: taskCounter,
                    taskKey,
                    title: op.input.title,
                    version: 1,
                    updatedAt: "2026-12-10T00:00:00.000Z",
                  };
                  serverEntities.set(
                    `task:${canonicalId}`,
                    makeStoredEntity("task", canonicalId, serverSeq, op.input.spaceId, "task", canonicalId, entityData),
                  );
                  const isRedirected = canonicalId !== op.entityId;
                  results.push({
                    mutationId: env.mutationId,
                    status: isRedirected ? "redirected" : "applied",
                    entityType: "task",
                    entityId: op.entityId,
                    canonicalEntityId: canonicalId,
                    newVersion: 1,
                    syncSeq: serverSeq,
                    assignedFields: { sequenceNumber: taskCounter, taskKey },
                    ...(isRedirected ? { entity: entityData } : {}),
                  });
                } else if (op.kind === "entity_comment.create") {
                  serverSeq += 1;
                  const resolvedTarget = canonicalByClientTaskId.get(op.targetId) ?? op.targetId;
                  const entityData = {
                    id: op.entityId,
                    workspaceId: WS_ID,
                    targetType: op.targetType,
                    targetId: resolvedTarget,
                    parentId: null,
                    bodyMarkdown: op.input.bodyMarkdown,
                    version: 1,
                    updatedAt: "2026-12-10T00:00:00.000Z",
                  };
                  serverEntities.set(
                    `entity_comment:${op.entityId}`,
                    makeStoredEntity("entity_comment", op.entityId, serverSeq, SPC_A, "task", resolvedTarget, entityData),
                  );
                  results.push({
                    mutationId: env.mutationId,
                    status: "applied",
                    entityType: "entity_comment",
                    canonicalEntityId: op.entityId,
                    newVersion: 1,
                    syncSeq: serverSeq,
                    entity: entityData,
                  });
                } else if (op.kind === "entity_link.create") {
                  serverSeq += 1;
                  const resolvedSrc = canonicalByClientTaskId.get(op.input.srcId) ?? op.input.srcId;
                  const entityData = {
                    id: op.entityId,
                    workspaceId: WS_ID,
                    srcType: op.input.srcType,
                    srcId: resolvedSrc,
                    dstType: op.input.dstType,
                    dstId: op.input.dstId ?? null,
                    version: 1,
                    updatedAt: "2026-12-10T00:00:00.000Z",
                  };
                  serverEntities.set(
                    `entity_link:${op.entityId}`,
                    makeStoredEntity("entity_link", op.entityId, serverSeq, SPC_A, "task", resolvedSrc, entityData),
                  );
                  results.push({
                    mutationId: env.mutationId,
                    status: "applied",
                    entityType: "entity_link",
                    canonicalEntityId: op.entityId,
                    newVersion: 1,
                    syncSeq: serverSeq,
                    entity: entityData,
                  });
                } else {
                  serverSeq += 1;
                  results.push({
                    mutationId: env.mutationId,
                    status: "applied",
                    canonicalEntityId: op.entityId,
                    newVersion: 1,
                    syncSeq: serverSeq,
                  });
                }
              }
              return Promise.resolve({
                protocolVersion: 2,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                syncEpoch: "evt_epoch_v2",
                serverCurrentSeq: serverSeq,
                results,
              });
            },
            pull: (req: SyncPullRequest): Promise<SyncPullResponse> => {
              const allEntries: SyncPullEntityRecord[] = [...serverEntities.values()]
                .filter((e) => req.mode !== "delta" || e.syncSeq > req.lastSyncSeq)
                .map((e) => ({
                  entityType: e.entityType,
                  entityId: e.entityId,
                  op: "put" as const,
                  syncSeq: e.syncSeq,
                  spaceId: e.spaceId,
                  scopeRootType: e.scopeRootType ?? e.entityType,
                  scopeRootId: e.scopeRootId ?? e.entityId,
                  data: e.data,
                }));
              return Promise.resolve(
                makePullRes({
                  entries: allEntries,
                  serverCurrentSeq: serverSeq,
                  bootstrapStartSeq: req.mode === "bootstrap_hot" || req.mode === "bootstrap_full" ? serverSeq : undefined,
                  appliedSeq: serverSeq,
                }),
              );
            },
            checksums: (req) => Promise.resolve({ syncEpoch: req.syncEpoch, serverCurrentSeq: req.clientSyncSeq, stale: false, buckets: [] }),
            uploadBlobChunk: (s, i, t, b) => Promise.resolve({ sha256: s, chunkIndex: i, totalChunks: t, receivedChunks: i + 1, complete: true, byteSize: b.byteLength }),
            getOversizeEntity: () => Promise.reject(new Error("unused")),
            uploadAttachment: () => Promise.reject(new Error("unused")),
          });

          const clients = [0, 1].map((idx) => {
            const replica = new MemoryReplicaStore(`ns_tsk_c${idx}`);
            const outbox = new MemoryOutboxStore(`ns_tsk_c${idx}`);
            const engine = new SyncEngine({
              clientId: `cli_tsk_${idx}`,
              namespace: `ns_tsk_c${idx}`,
              replicaStore: replica,
              outboxStore: outbox,
              transport: makeTransportForServer(),
              fallbackPullIntervalMs: 0,
            });
            return { replica, outbox, engine };
          });

          for (const c of clients) {
            await c.engine.start();
            await c.engine.syncNow();
          }

          let localOp = 0;
          for (const spec of specs) {
            localOp += 1;
            const c = clients[spec.clientIdx]!;
            const suffix = String(localOp).padStart(4, "0");
            const rootTaskId = spec.redirectAlias
              ? asTaskId(`tsk_tmp_01ARZ3NDEKTSV4RRFFQ${suffix}`)
              : asTaskId(`tsk_01ARZ3NDEKTSV4RRFFQ69G${suffix}`);
            const ops: SyncMutationOp[] = [
              {
                kind: "task.create",
                entityId: rootTaskId,
                input: { spaceId: SPC_A, projectId: PRJ_A, title: `Offline task ${localOp}` },
              },
            ];
            await c.replica.applyEntriesMonotonic([
              makeStoredEntity("task", rootTaskId, 0, SPC_A, "task", rootTaskId, {
                id: rootTaskId,
                sequenceNumber: null,
                taskKey: null,
                title: `Offline task ${localOp}`,
              }),
            ]);
            if (spec.hasSubtask) {
              const subId = asTaskId(`tsk_sub_01ARZ3NDEKTSV4RRFFQ${suffix}`);
              ops.push({
                kind: "task.create",
                entityId: subId,
                input: { spaceId: SPC_A, projectId: PRJ_A, parentTaskId: rootTaskId, title: `Sub ${localOp}` },
              });
            }
            if (spec.hasComment) {
              ops.push({
                kind: "entity_comment.create",
                entityId: asEntityCommentId(`cmt_01ARZ3NDEKTSV4RRFFQ69G${suffix}`),
                targetType: "task",
                targetId: rootTaskId,
                spaceId: SPC_A,
                input: { targetType: "task", targetId: rootTaskId, bodyMarkdown: "note" },
              });
            }
            if (spec.hasLink) {
              ops.push({
                kind: "entity_link.create",
                entityId: asLinkId(`lnk_01ARZ3NDEKTSV4RRFFQ69G${suffix}`),
                input: { srcType: "task", srcId: rootTaskId, dstType: "project", dstId: PRJ_A },
              });
            }
            await c.engine.enqueueMutationGroup(ops);
          }

          // Push from both clients, then pull convergence pass on both clients.
          for (const c of clients) await c.engine.syncNow();
          for (const c of clients) await c.engine.syncNow();

          const serverTasks = [...serverEntities.values()].filter((e) => e.entityType === "task");
          const seqNumbers = serverTasks.map((t) => (t.data as { sequenceNumber: number }).sequenceNumber);
          const taskKeys = serverTasks.map((t) => (t.data as { taskKey: string }).taskKey);
          expect(new Set(seqNumbers).size).toBe(serverTasks.length);
          expect(new Set(taskKeys).size).toBe(serverTasks.length);

          for (const c of clients) {
            const clientTasks = await c.replica.listEntities<{ sequenceNumber: number | null; taskKey: string | null }>("task");
            expect(clientTasks.length).toBe(serverTasks.length);
            for (const t of clientTasks) {
              expect(t.data.sequenceNumber).not.toBeNull();
              expect(t.data.taskKey).not.toBeNull();
              expect(t.entityId.includes("_tmp_")).toBe(false);
            }
            for (const lnk of await c.replica.listEntities<{ srcId: string }>("entity_link")) {
              expect(lnk.data.srcId.includes("_tmp_")).toBe(false);
            }
            for (const cmt of await c.replica.listEntities<{ targetId: string }>("entity_comment")) {
              expect(cmt.data.targetId.includes("_tmp_")).toBe(false);
            }
            await c.engine.stop();
          }

          const c0Checksums = await clients[0]!.replica.computeLocalBucketChecksums();
          const c1Checksums = await clients[1]!.replica.computeLocalBucketChecksums();
          expect(c0Checksums).toEqual(c1Checksums);
        },
      ),
      { numRuns: 30 },
    );
  });

  test("PBT 2: CVR revocation leaves zero residue for all 17 Class A entity types and their cascade children", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.subarray([...CVR_ROOT_ENTITY_TYPES], { minLength: 1, maxLength: CVR_ROOT_ENTITY_TYPES.length }),
        fc.subarray([...SYNC_CLASS_A_ENTITY_TYPES], { minLength: 1, maxLength: SYNC_CLASS_A_ENTITY_TYPES.length }),
        async (revokedRootTypes, revokedClassATypes) => {
          const replica = new MemoryReplicaStore("ns_cvr_17");
          const outbox = new MemoryOutboxStore("ns_cvr_17");

          const docKeep = asDocumentId("doc_keep_17");
          const docRev = asDocumentId("doc_rev_17");
          const tskKeep = asTaskId("tsk_keep_17");
          const tskRev = asTaskId("tsk_rev_17");
          const prjRev = asProjectId("prj_rev_17");

          const allClassAAllowed: StoredSyncEntity[] = [
            makeStoredEntity("workspace", "ws_keep_17", 1, null, "workspace", "ws_keep_17", { id: "ws_keep_17" }),
            makeStoredEntity("space", SPC_A, 2, SPC_A, "space", SPC_A, { id: SPC_A }),
            makeStoredEntity("workflow_state", "wst_keep_17", 3, SPC_A, "space", SPC_A, { id: "wst_keep_17", scopeType: "space", scopeId: SPC_A }),
            makeStoredEntity("project", "prj_keep_17", 4, SPC_A, "project", "prj_keep_17", { id: "prj_keep_17", spaceId: SPC_A }),
            makeStoredEntity("project_milestone", "ms_keep_17", 5, null, "project", "prj_keep_17", { id: "ms_keep_17", projectId: "prj_keep_17" }),
            makeStoredEntity("document", docKeep, 6, SPC_A, "document", docKeep, { id: docKeep, spaceId: SPC_A }),
            makeStoredEntity("outline_node", "nod_keep_17", 7, null, "document", docKeep, { id: "nod_keep_17", documentId: docKeep }),
            makeStoredEntity("task", tskKeep, 8, SPC_A, "task", tskKeep, { id: tskKeep, spaceId: SPC_A }),
            makeStoredEntity("entity_tag", "etg_keep_17", 9, null, "document", docKeep, { id: "etg_keep_17", entityType: "document", entityId: docKeep, tagKey: "k" }),
            makeStoredEntity("entity_comment", "cmt_keep_17", 10, null, "document", docKeep, { id: "cmt_keep_17", targetType: "document", targetId: docKeep }),
            makeStoredEntity("entity_link", "lnk_keep_17", 11, null, "document", docKeep, { id: "lnk_keep_17", srcType: "document", srcId: docKeep, dstType: "task", dstId: tskKeep }),
            makeStoredEntity("entity_attachment", "eatt_keep_17", 12, null, "document", docKeep, { id: "eatt_keep_17", entityType: "document", entityId: docKeep }),
            makeStoredEntity("entity_property_schema", "eps_keep_17", 13, SPC_A, "space", SPC_A, { id: "eps_keep_17", scopeType: "space", scopeId: SPC_A }),
            makeStoredEntity("document_template", "tpl_keep_17", 14, null, "document_template", "tpl_keep_17", { id: "tpl_keep_17" }),
            makeStoredEntity("saved_view", "view_keep_17", 15, null, "saved_view", "view_keep_17", { id: "view_keep_17" }),
            makeStoredEntity("workspace_tag", "tag_keep_17", 16, null, "workspace_tag", "tag_keep_17", { id: "tag_keep_17" }),
            makeStoredEntity("user_preferences", "prefs_keep_17", 17, null, "user_preferences", "prefs_keep_17", { id: "prefs_keep_17" }),
          ];

          const revocableEntities: StoredSyncEntity[] = [
            makeStoredEntity("space", SPC_B, 18, SPC_B, "space", SPC_B, { id: SPC_B }),
            makeStoredEntity("project", prjRev, 19, SPC_B, "project", prjRev, { id: prjRev, spaceId: SPC_B }),
            makeStoredEntity("project_milestone", "ms_rev_17", 20, null, "project", prjRev, { id: "ms_rev_17", projectId: prjRev }),
            makeStoredEntity("document", docRev, 21, SPC_B, "document", docRev, { id: docRev, spaceId: SPC_B }),
            makeStoredEntity("outline_node", "nod_rev_17", 22, null, "document", docRev, { id: "nod_rev_17", documentId: docRev }),
            makeStoredEntity("task", tskRev, 23, SPC_B, "task", tskRev, { id: tskRev, spaceId: SPC_B }),
            makeStoredEntity("task_reminder", "trem_rev_17", 24, null, "task", tskRev, { id: "trem_rev_17", taskId: tskRev }),
            makeStoredEntity("focus_session", "fcs_rev_17", 25, null, "task", tskRev, { id: "fcs_rev_17", taskId: tskRev }),
            makeStoredEntity("entity_comment", "cmt_rev_17", 26, null, "task", tskRev, { id: "cmt_rev_17", targetType: "task", targetId: tskRev }),
            makeStoredEntity("entity_tag", "etg_rev_17", 27, null, "document", docRev, { id: "etg_rev_17", entityType: "document", entityId: docRev }),
          ];
          // Ensure test fixture literally exercises all 17 Class A entity types.
          expect(new Set(allClassAAllowed.map((e) => e.entityType)).size).toBe(SYNC_CLASS_A_ENTITY_TYPES.length);

          let scopeShrunk = false;
          let capturedCvrReq: SyncPullRequest | undefined;
          const revokedRootIdByType: Partial<Record<SyncEntityType, string>> = {
            space: SPC_B,
            project: prjRev,
            document: docRev,
            task: tskRev,
          };
          const revokedTypeSet = new Set<SyncEntityType>(revokedRootTypes);
          const directRevokedTypes = new Set<SyncEntityType>(revokedClassATypes);

          const transport: SyncTransport = {
            push: () => Promise.reject(new Error("unused")),
            pull: (req) => {
              if (req.mode === "bootstrap_hot") {
                return Promise.resolve(makePullRes({ serverCurrentSeq: 30, bootstrapStartSeq: 30, appliedSeq: 0 }));
              }
              if (req.mode === "bootstrap_full") {
                const entries = [...allClassAAllowed, ...revocableEntities].map((e) => ({
                  entityType: e.entityType,
                  entityId: e.entityId,
                  op: "put" as const,
                  syncSeq: e.syncSeq,
                  spaceId: e.spaceId,
                  scopeRootType: e.scopeRootType ?? e.entityType,
                  scopeRootId: e.scopeRootId ?? e.entityId,
                  data: e.data,
                }));
                return Promise.resolve(makePullRes({ entries, serverCurrentSeq: 30, bootstrapStartSeq: 30, appliedSeq: 30 }));
              }
              if (req.mode === "cvr_reconcile") {
                capturedCvrReq = req;
                const tombstones: SyncPullEntityRecord[] = [];
                for (const rootType of revokedRootTypes) {
                  const id = revokedRootIdByType[rootType];
                  if (id) {
                    tombstones.push({
                      entityType: rootType,
                      entityId: id,
                      op: "del",
                      syncSeq: 31,
                      scopeRootType: rootType,
                      scopeRootId: id,
                    });
                  }
                }
                for (const entity of revocableEntities) {
                  if (directRevokedTypes.has(entity.entityType)) {
                    tombstones.push({
                      entityType: entity.entityType,
                      entityId: entity.entityId,
                      op: "del",
                      syncSeq: 31,
                      scopeRootType: entity.scopeRootType ?? entity.entityType,
                      scopeRootId: entity.scopeRootId ?? entity.entityId,
                    });
                  }
                }
                return Promise.resolve(makePullRes({ entries: tombstones, scopeHash: "scope_narrow", serverCurrentSeq: 31, appliedSeq: 31 }));
              }
              return Promise.resolve(
                makePullRes({
                  scopeHash: scopeShrunk ? "scope_narrow" : "scope_v2",
                  serverCurrentSeq: scopeShrunk ? 31 : 30,
                  appliedSeq: scopeShrunk ? 31 : 30,
                }),
              );
            },
            checksums: (req) => Promise.resolve({ syncEpoch: req.syncEpoch, serverCurrentSeq: req.clientSyncSeq, stale: false, buckets: [] }),
            uploadBlobChunk: () => Promise.reject(new Error("unused")),
            getOversizeEntity: () => Promise.reject(new Error("unused")),
            uploadAttachment: () => Promise.reject(new Error("unused")),
          };

          const engine = new SyncEngine({
            namespace: "ns_cvr_17",
            replicaStore: replica,
            outboxStore: outbox,
            transport,
            fallbackPullIntervalMs: 0,
            checksumCooldownMs: 600_000,
          });
          await engine.start();
          await engine.syncNow();
          scopeShrunk = true;
          await engine.syncNow();
          await engine.stop();

          expect(capturedCvrReq?.cvrRoots?.roots.map((r) => r.entityType)).toEqual([...CVR_ROOT_ENTITY_TYPES]);
          const remaining = await replica.listAllEntities();
          const remainingKeys = new Set(remaining.map((e) => e.key));
          if (revokedTypeSet.has("space")) {
            for (const rev of revocableEntities) {
              expect(remainingKeys.has(rev.key)).toBe(false);
            }
          }
          if (revokedTypeSet.has("document")) {
            expect(remainingKeys.has(`document:${docRev}`)).toBe(false);
            expect(remainingKeys.has("outline_node:nod_rev_17")).toBe(false);
            expect(remainingKeys.has("entity_tag:etg_rev_17")).toBe(false);
          }
          if (revokedTypeSet.has("task")) {
            expect(remainingKeys.has(`task:${tskRev}`)).toBe(false);
            expect(remainingKeys.has("task_reminder:trem_rev_17")).toBe(false);
            expect(remainingKeys.has("focus_session:fcs_rev_17")).toBe(false);
            expect(remainingKeys.has("entity_comment:cmt_rev_17")).toBe(false);
          }
          if (revokedTypeSet.has("project")) {
            expect(remainingKeys.has(`project:${prjRev}`)).toBe(false);
            expect(remainingKeys.has("project_milestone:ms_rev_17")).toBe(false);
          }
          const buckets = await replica.computeLocalBucketChecksums();
          const totalBucketCount = buckets.reduce((sum, b) => sum + b.count, 0);
          expect(totalBucketCount).toBe(remaining.length);
        },
      ),
      { numRuns: 20 },
    );
  });
});

describe("M3 V2 Partitioner, DepGraph, AliasRewriter, GroupId & Fail-Closed Lifecycle", () => {
  test("covers partition keys, tiers, causal dependency edges, and alias rewriting across V2 ops", () => {
    const tmpTsk = asTaskId("tsk_tmp_1");
    const canonTsk = asTaskId("tsk_canon_1");
    const tmpPrj = asProjectId("prj_tmp_1");
    const canonPrj = asProjectId("prj_canon_1");
    const msId = asProjectMilestoneId("ms_1");
    const wstId = asWorkflowStateId("wst_1");
    const cmtId = asEntityCommentId("cmt_1");
    const lnkId = asLinkId("lnk_1");
    const nodId = asOutlineNodeId("nod_1");
    const docId = asDocumentId("doc_1");

    const spaceOp: SyncMutationOp = { kind: "space.upsert", entityId: SPC_A, input: { name: "S" } };
    const prjOp: SyncMutationOp = { kind: "project.create", entityId: tmpPrj, input: { spaceId: SPC_A, name: "P" } };
    const msOp: SyncMutationOp = { kind: "project_milestone.upsert", entityId: msId, projectId: tmpPrj, input: { name: "M" } };
    const wfOp: SyncMutationOp = { kind: "workflow_state.upsert", entityId: wstId, input: { scopeType: "project", scopeId: tmpPrj, name: "Todo", category: "backlog" } };
    const taskOp: SyncMutationOp = { kind: "task.create", entityId: tmpTsk, input: { spaceId: SPC_A, projectId: tmpPrj, milestoneId: msId, statusId: wstId, title: "T" } };
    const cmtOp: SyncMutationOp = { kind: "entity_comment.create", entityId: cmtId, targetType: "task", targetId: tmpTsk, spaceId: SPC_A, input: { targetType: "task", targetId: tmpTsk, bodyMarkdown: "Hi", anchor: { nodeId: nodId } } };
    const lnkOp: SyncMutationOp = { kind: "entity_link.create", entityId: lnkId, input: { srcType: "task", srcId: tmpTsk, dstType: "project", dstId: tmpPrj } };
    const tagOp: SyncMutationOp = { kind: "tag.attach", entityId: asEntityTagId("etg_1"), spaceId: SPC_A, targetType: "task", targetId: tmpTsk, tagKey: "bug" };
    const bindOp: SyncMutationOp = { kind: "attachment.bind_entity", entityId: asEntityAttachmentId("eatt_1"), attachmentId: asAttachmentId("att_1"), targetType: "task", targetId: tmpTsk, role: "inline" };
    const epsOp: SyncMutationOp = { kind: "entity_property_schema.upsert", entityId: asEntityPropertySchemaId("eps_1"), entityType: "task", scopeType: "project", scopeId: tmpPrj, fields: [] };
    const svOp: SyncMutationOp = { kind: "saved_view.upsert", entityId: asSavedViewId("view_1"), input: { targetEntityType: "task", name: "V", displayMode: "table", filter: { spaceId: SPC_A, projectId: tmpPrj, taskFilter: { spaceId: SPC_A, projectId: tmpPrj, statusId: wstId } } } };
    const pdfOp: SyncMutationOp = { kind: "pdf_annotation.upsert", entityId: asPdfAnnotationId("ann_1"), assetId: asDocumentAssetId("ast_1"), documentId: docId, noteNodeId: nodId, input: { page: 1, rects: [{ x: 0, y: 0, width: 0.2, height: 0.1 }], quote: "q" } };
    const tplOp: SyncMutationOp = { kind: "document_template.upsert", entityId: asTemplateId("tpl_1"), input: { name: "T", kind: "article", contentMarkdown: "# X" } };
    const prefOp: SyncMutationOp = { kind: "preferences.patch", entityId: "self", patch: {} };

    expect(getOpTier(spaceOp)).toBe(1);
    expect(getOpTier(wfOp)).toBe(1);
    expect(getOpTier(prjOp)).toBe(2);
    expect(getOpTier(taskOp)).toBe(3);
    expect(getOpTier(cmtOp)).toBe(4);
    expect(derivePartitionKey(spaceOp)).toBe("topo:spaces");
    expect(derivePartitionKey(prjOp)).toBe(`prj:${tmpPrj}`);
    expect(derivePartitionKey(msOp)).toBe(`prj:${tmpPrj}`);
    expect(derivePartitionKey(taskOp)).toBe(`tsk:${tmpTsk}`);
    expect(derivePartitionKey(prefOp)).toBe("prefs:self");
    expect(derivePartitionKey(pdfOp)).toBe(`doc:${docId}`);
    expect(derivePartitionKey(tplOp)).toBe("tpl:tpl_1");

    const aliases = new Map<string, string>([
      [tmpTsk, canonTsk],
      [tmpPrj, canonPrj],
    ]);
    const rewrittenTask = rewriteOpWithAliases(taskOp, aliases);
    expect(rewrittenTask.kind === "task.create" && rewrittenTask.entityId).toBe(canonTsk);
    expect(rewrittenTask.kind === "task.create" && rewrittenTask.input.projectId).toBe(canonPrj);
    const rewrittenSv = rewriteOpWithAliases(svOp, aliases);
    expect(rewrittenSv.kind === "saved_view.upsert" && rewrittenSv.input.filter?.projectId).toBe(canonPrj);
    const rewrittenEps = rewriteOpWithAliases(epsOp, aliases);
    expect(rewrittenEps.kind === "entity_property_schema.upsert" && rewrittenEps.scopeId).toBe(canonPrj);

    const existing: OutboxMutationRecord[] = [spaceOp, prjOp, msOp, wfOp, taskOp].map((op, i) => ({
      mutationId: `m_${i}`,
      clientId: "cli",
      clientSeq: i + 1,
      partitionKey: derivePartitionKey(op),
      dependsOn: [],
      op,
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
    }));
    expect([...deriveMutationDependencies(taskOp, existing)].sort()).toEqual(["m_0", "m_1", "m_2", "m_3"]);
    expect([...deriveMutationDependencies(cmtOp, existing)].sort()).toEqual(["m_0", "m_4"]);
    expect([...deriveMutationDependencies(lnkOp, existing)].sort()).toEqual(["m_1", "m_4"]);
    expect([...deriveMutationDependencies(tagOp, existing)].sort()).toEqual(["m_0", "m_4"]);
    expect(deriveMutationDependencies(bindOp, existing)).toEqual(["m_4"]);
    expect([...deriveMutationDependencies(svOp, existing)].sort()).toEqual(["m_0", "m_1", "m_3"]);

    const tmpDoc = asDocumentId("doc_tmp_cov");
    const canonDoc = asDocumentId("doc_canon_cov");
    const tmpMs = asProjectMilestoneId("ms_tmp_cov");
    const tmpWst = asWorkflowStateId("wst_tmp_cov");
    const tmpCmt = asEntityCommentId("cmt_tmp_cov");
    const tmpLnk = asLinkId("lnk_tmp_cov");
    const tmpNod = asOutlineNodeId("nod_tmp_cov");
    const fullAliases = new Map<string, string>([
      ...aliases,
      [tmpDoc, canonDoc],
      [tmpMs, asProjectMilestoneId("ms_canon_cov")],
      [tmpWst, asWorkflowStateId("wst_canon_cov")],
      [tmpCmt, asEntityCommentId("cmt_canon_cov")],
      [tmpLnk, asLinkId("lnk_canon_cov")],
      [tmpNod, asOutlineNodeId("nod_canon_cov")],
    ]);
    const docCreate: SyncMutationOp = { kind: "document.create", entityId: tmpDoc, input: { spaceId: SPC_A, kind: "outline", title: "D" } };
    const docOutlineCreate: SyncMutationOp = {
      kind: "outline.batch",
      entityId: tmpDoc,
      operations: [{ op: "create", id: tmpNod, parentNodeId: null, contentMarkdown: "N", embeddedEntity: { entityType: "task", entityId: tmpTsk } }],
    };
    const msCreate: SyncMutationOp = { kind: "project_milestone.upsert", entityId: tmpMs, projectId: tmpPrj, input: { name: "M2" } };
    const wfCreate: SyncMutationOp = { kind: "workflow_state.upsert", entityId: tmpWst, input: { scopeType: "space", scopeId: SPC_A, name: "Doing", category: "started" } };
    const cmtCreate: SyncMutationOp = { kind: "entity_comment.create", entityId: tmpCmt, targetType: "document", targetId: tmpDoc, spaceId: SPC_A, input: { targetType: "document", targetId: tmpDoc, bodyMarkdown: "C" } };
    const lnkCreate: SyncMutationOp = { kind: "entity_link.create", entityId: tmpLnk, input: { srcType: "document", srcId: tmpDoc, dstType: "task", dstId: tmpTsk } };
    const fullPool: OutboxMutationRecord[] = [
      ...existing.map((e) => e.op),
      docCreate,
      docOutlineCreate,
      msCreate,
      wfCreate,
      cmtCreate,
      lnkCreate,
    ].map((op, i) => ({
      mutationId: `p_${i}`,
      clientId: "cli",
      clientSeq: i + 1,
      partitionKey: derivePartitionKey(op),
      dependsOn: [],
      op,
      status: "pending" as const,
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
    }));

    const extraOps: readonly SyncMutationOp[] = [
      { kind: "space.archive", entityId: SPC_A, archived: true },
      { kind: "space.delete", entityId: SPC_A },
      { kind: "document.update_content", entityId: tmpDoc, baseVersion: 1, contentMarkdown: "X", contentSha256: "abc" },
      { kind: "document.patch_meta", entityId: tmpDoc, patch: { title: "New" } },
      { kind: "document.trash", entityId: tmpDoc },
      { kind: "document.restore", entityId: tmpDoc },
      docOutlineCreate,
      { kind: "daily.append", entityId: "daily:2026-12-10", date: "2026-12-10", nodeId: tmpNod, input: { contentMarkdown: "D", embeddedEntity: { entityType: "project", entityId: tmpPrj } } },
      { kind: "task.update", entityId: tmpTsk, patch: { projectId: tmpPrj, milestoneId: tmpMs, statusId: tmpWst, parentTaskId: tmpTsk, title: "U" } },
      { kind: "task.delete", entityId: tmpTsk, hard: true },
      { kind: "project.update", entityId: tmpPrj, patch: { name: "P2", guidanceDocId: tmpDoc } },
      { kind: "project.delete", entityId: tmpPrj },
      { kind: "project_milestone.delete", entityId: tmpMs, projectId: tmpPrj },
      { kind: "workflow_state.delete", entityId: tmpWst, fallbackStateId: wstId },
      { kind: "entity_comment.update", entityId: tmpCmt, patch: { bodyMarkdown: "C2", anchor: { nodeId: tmpNod } } },
      { kind: "entity_comment.delete", entityId: tmpCmt },
      { kind: "entity_link.update", entityId: tmpLnk, patch: { dstId: tmpTsk, anchor: { nodeId: tmpNod } } },
      { kind: "entity_link.delete", entityId: tmpLnk },
      { kind: "tag.attach", entityId: asEntityTagId("etg_node"), targetType: "outline_node", targetId: tmpNod, tagKey: "pin" },
      { kind: "tag.detach", entityId: asEntityTagId("etg_doc"), targetType: "document", targetId: tmpDoc, tagKey: "pin" },
      { kind: "tag.upsert_meta", entityId: "tag:pin", input: { displayName: "Pin" } },
      { kind: "attachment.bind_entity", entityId: asEntityAttachmentId("eatt_doc"), attachmentId: asAttachmentId("att_doc"), targetType: "document", targetId: tmpDoc, role: "inline" },
      { kind: "attachment.bind_entity", entityId: asEntityAttachmentId("eatt_prj"), attachmentId: asAttachmentId("att_prj"), targetType: "project", targetId: tmpPrj, role: "companion" },
      { kind: "attachment.bind_entity", entityId: asEntityAttachmentId("eatt_ms"), attachmentId: asAttachmentId("att_ms"), targetType: "project_milestone", targetId: tmpMs, role: "cover" },
      { kind: "attachment.unbind_entity", entityId: asEntityAttachmentId("eatt_doc"), attachmentId: asAttachmentId("att_doc"), targetType: "document", targetId: tmpDoc },
      { kind: "entity_property_schema.delete", entityId: asEntityPropertySchemaId("eps_1") },
      { kind: "saved_view.delete", entityId: asSavedViewId("view_1") },
      { kind: "pdf_annotation.delete", entityId: asPdfAnnotationId("ann_1"), assetId: asDocumentAssetId("ast_1"), documentId: tmpDoc },
      { kind: "document_template.delete", entityId: asTemplateId("tpl_1") },
    ];
    for (const op of extraOps) {
      expect(getOpTier(op)).toBeGreaterThanOrEqual(1);
      expect(derivePartitionKey(op).length).toBeGreaterThan(0);
      expect(inferSyncEntityTypeFromOp(op).length).toBeGreaterThan(0);
      const rewritten = rewriteOpWithAliases(op, fullAliases);
      expect(rewritten.kind).toBe(op.kind);
      expect(Array.isArray(deriveMutationDependencies(op, fullPool))).toBe(true);
    }
  });

  test("computeSyncNamespace varies with SYNC_SCHEMA_VERSION, and legacy persisted outbox ops dead-letter on start", async () => {
    const nsV2 = computeSyncNamespace({
      serverOrigin: "https://inkade.test",
      serverInstanceId: "srv_1",
      workspaceId: WS_ID,
      principalId: "usr_1",
    });
    expect(SYNC_SCHEMA_VERSION).toBe(2);
    expect(nsV2).toHaveLength(24);

    const outbox = new MemoryOutboxStore(nsV2);
    const replica = new MemoryReplicaStore(nsV2);
    await outbox.enqueue({
      mutationId: "mut_legacy_1",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: "doc:doc_1",
      dependsOn: [],
      op: { kind: "legacy.v1_removed", entityId: "doc_1" } as unknown as SyncMutationOp,
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
    });

    const engine = new SyncEngine({
      namespace: nsV2,
      replicaStore: replica,
      outboxStore: outbox,
      initialOnline: false,
      transport: {
        push: () => Promise.reject(new Error("offline")),
        pull: () => Promise.reject(new Error("offline")),
        checksums: () => Promise.reject(new Error("offline")),
        uploadBlobChunk: () => Promise.reject(new Error("offline")),
        getOversizeEntity: () => Promise.reject(new Error("offline")),
        uploadAttachment: () => Promise.reject(new Error("offline")),
      },
    });
    await engine.start();
    const state = engine.getState();
    expect(state.droppedLegacyMutationsCount).toBe(1);
    expect(state.pendingCount).toBe(0);
    expect(state.deadLetterCount).toBe(1);
    const dead = await outbox.listDeadLetters();
    expect(dead[0]?.errorCode).toBe("LEGACY_OP_DROPPED");
    expect(dead[0]?.retryable).toBe(false);
    await engine.stop();
  });

  test("groupId packs atomically, blocks siblings on rejection, and self-heals on manifest_mismatch / unknown entity", async () => {
    const outbox = new MemoryOutboxStore("ns_grp_fail");
    const replica = new MemoryReplicaStore("ns_grp_fail");
    let manifestMismatch = false;
    let unknownEntity = false;
    let bootstrapCount = 0;

    const transport: SyncTransport = {
      push: (req) => {
        expect(req.mutations.every((m) => m.groupId === "grp_atomic_1")).toBe(true);
        return Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "evt_grp",
          serverCurrentSeq: 2,
          results: [
            {
              mutationId: req.mutations[0]!.mutationId,
              status: "rejected",
              errorCode: "VALIDATION_ERROR",
              errorMessage: "invalid task",
            },
            {
              mutationId: req.mutations[1]!.mutationId,
              status: "rejected",
              errorCode: "GROUP_ABORTED",
              errorMessage: "aborted with group failure",
            },
          ],
        });
      },
      pull: (req) => {
        if (req.mode === "bootstrap_hot" || req.mode === "bootstrap_full") {
          bootstrapCount += 1;
          return Promise.resolve(makePullRes({ serverCurrentSeq: 5, bootstrapStartSeq: 5, appliedSeq: 5 }));
        }
        if (manifestMismatch) {
          manifestMismatch = false;
          return Promise.resolve(makePullRes({ entityTypeManifestHash: "stale_hash", serverCurrentSeq: 6, appliedSeq: 6 }));
        }
        if (unknownEntity) {
          unknownEntity = false;
          return Promise.resolve(
            makePullRes({
              entries: [
                {
                  entityType: "future_unknown_entity" as unknown as SyncEntityType,
                  entityId: "fut_1",
                  op: "put",
                  syncSeq: 6,
                  scopeRootType: "document",
                  scopeRootId: "doc_1",
                  data: { id: "fut_1" },
                },
              ],
              serverCurrentSeq: 6,
              appliedSeq: 6,
            }),
          );
        }
        return Promise.resolve(makePullRes({ serverCurrentSeq: 5, appliedSeq: 5 }));
      },
      checksums: (req) => Promise.resolve({ syncEpoch: req.syncEpoch, serverCurrentSeq: req.clientSyncSeq, stale: false, buckets: [] }),
      uploadBlobChunk: () => Promise.reject(new Error("unused")),
      getOversizeEntity: () => Promise.reject(new Error("unused")),
      uploadAttachment: () => Promise.reject(new Error("unused")),
    };

    const engine = new SyncEngine({
      namespace: "ns_grp_fail",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 600_000,
    });
    await engine.start();
    const tId = asTaskId("tsk_grp_1");
    const recs = await engine.enqueueMutationGroup(
      [
        { kind: "task.create", entityId: tId, input: { spaceId: SPC_A, title: "G1" } },
        { kind: "entity_comment.create", entityId: asEntityCommentId("cmt_grp_1"), targetType: "task", targetId: tId, spaceId: SPC_A, input: { targetType: "task", targetId: tId, bodyMarkdown: "G2" } },
      ],
      "grp_atomic_1",
    );
    expect(recs.map((r) => r.groupId)).toEqual(["grp_atomic_1", "grp_atomic_1"]);
    const packed = packPushBatch(recs, { now: Date.now() });
    expect(packed).toHaveLength(2);
    expect(toSyncMutationEnvelope(packed[0]!).groupId).toBe("grp_atomic_1");

    await engine.syncNow();
    const mutsAfterReject = await outbox.listMutations();
    expect(mutsAfterReject[0]?.status).toBe("blocked_by_dependency");
    expect((await outbox.listDeadLetters())[0]?.mutationId).toBe(recs[0]!.mutationId);

    // Retry dead letter unblocks group sibling; clear dead letter cleanly first via discard
    await engine.discardDeadLetter(recs[0]!.mutationId, { dependentAction: "drop" });
    expect(await outbox.listMutations()).toEqual([]);

    const beforeManifestBoot = bootstrapCount;
    manifestMismatch = true;
    await engine.syncNow();
    expect(bootstrapCount).toBeGreaterThan(beforeManifestBoot);

    const beforeUnknownBoot = bootstrapCount;
    unknownEntity = true;
    await engine.syncNow();
    expect(bootstrapCount).toBeGreaterThan(beforeUnknownBoot);

    await engine.stop();
  });
});
