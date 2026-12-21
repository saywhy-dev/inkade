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
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type OpenEntityType,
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
  entityType: OpenEntityType,
  entityId: string,
  syncSeq: number,
  spaceId: ReturnType<typeof asSpaceId> | null,
  scopeRootType: OpenEntityType,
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
  const base = {
    protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 1,
    serverInstanceId: "srv_v2",
    syncEpoch: "evt_epoch_v2",
    serverCurrentSeq: 1,
    bootstrapStartSeq: null,
    scopeHash: "scope_v2",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 1,
  };
  if (overrides.rebootstrapRequired) {
    return {
      ...base,
      ...overrides,
      rebootstrapRequired: true,
      rebootstrapReason: overrides.rebootstrapReason ?? "epoch_mismatch",
    };
  }
  return {
    ...base,
    ...overrides,
    rebootstrapRequired: false,
    rebootstrapReason: null,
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
                if (op.op === "object.upsert" && op.entityType === "task") {
                  taskCounter += 1;
                  serverSeq += 1;
                  const canonicalId = canonicalByClientTaskId.get(op.entityId) ??
                    (op.entityId.includes("_tmp_")
                      ? asTaskId(`tsk_01ARZ3NDEKTSV4RRFFQ69G9${String(taskCounter).padStart(3, "0")}`)
                      : op.entityId);
                  canonicalByClientTaskId.set(op.entityId, canonicalId);
                  const taskKey = `PRJ-${taskCounter}`;
                  const resolvedParent = op.payload.parentTaskId
                    ? (canonicalByClientTaskId.get(op.payload.parentTaskId) ?? op.payload.parentTaskId)
                    : null;
                  const entityData = {
                    id: canonicalId,
                    workspaceId: WS_ID,
                    spaceId: op.payload.spaceId,
                    projectId: op.payload.projectId ?? null,
                    parentTaskId: resolvedParent,
                    sequenceNumber: taskCounter,
                    taskKey,
                    title: op.payload.title,
                    version: 1,
                    updatedAt: "2026-12-10T00:00:00.000Z",
                  };
                  serverEntities.set(
                    `task:${canonicalId}`,
                    makeStoredEntity("task", canonicalId, serverSeq, op.payload.spaceId, "task", canonicalId, entityData),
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
                } else if (op.op === "relation.mutate" && op.relation === "entity_comment" && op.action === "create") {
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
                } else if (op.op === "relation.mutate" && op.relation === "entity_link" && op.action === "create") {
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
                    canonicalEntityId: op.op === "prose.patch" ? op.documentId : op.entityId,
                    newVersion: 1,
                    syncSeq: serverSeq,
                  });
                }
              }
              return Promise.resolve({
                protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                syncEpoch: "evt_epoch_v2",
                serverCurrentSeq: serverSeq,
                results,
                workspaceSchemaVersion: 1,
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
                  bootstrapStartSeq: req.mode === "bootstrap_hot" || req.mode === "bootstrap_full" ? serverSeq : null,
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
                op: "object.upsert",
                entityType: "task",
                entityId: rootTaskId,
                payload: { spaceId: SPC_A, projectId: PRJ_A, title: `Offline task ${localOp}` },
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
                op: "object.upsert",
                entityType: "task",
                entityId: subId,
                payload: { spaceId: SPC_A, projectId: PRJ_A, parentTaskId: rootTaskId, title: `Sub ${localOp}` },
              });
            }
            if (spec.hasComment) {
              ops.push({
                op: "relation.mutate",
                relation: "entity_comment",
                action: "create",
                entityId: asEntityCommentId(`cmt_01ARZ3NDEKTSV4RRFFQ69G${suffix}`),
                targetType: "task",
                targetId: rootTaskId,
                spaceId: SPC_A,
                input: { targetType: "task", targetId: rootTaskId, bodyMarkdown: "note" },
              });
            }
            if (spec.hasLink) {
              ops.push({
                op: "relation.mutate",
                relation: "entity_link",
                action: "create",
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

  test("PBT 2: CVR revocation leaves zero residue for all 18 Class A entity types and their cascade children", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.subarray([...CVR_ROOT_ENTITY_TYPES], { minLength: 1, maxLength: CVR_ROOT_ENTITY_TYPES.length }),
        fc.subarray([...SYNC_CLASS_A_ENTITY_TYPES.values], { minLength: 1, maxLength: SYNC_CLASS_A_ENTITY_TYPES.values.length }),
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
            makeStoredEntity("object_blob", "eatt_keep_17", 12, null, "document", docKeep, { id: "eatt_keep_17", blobId: "att_keep_17", objectType: "document", objectId: docKeep }),
            makeStoredEntity("object_type", "custom:note", 18, null, "object_type", "custom:note", { id: "custom:note", typeId: "custom:note", name: "Note" }),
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
          // Ensure test fixture literally exercises all 18 Class A entity types.
          expect(new Set(allClassAAllowed.map((e) => e.entityType)).size).toBe(SYNC_CLASS_A_ENTITY_TYPES.values.length);

          let scopeShrunk = false;
          let capturedCvrReq: SyncPullRequest | undefined;
          const revokedRootIdByType: Partial<Record<SyncEntityType, string>> = {
            space: SPC_B,
            project: prjRev,
            document: docRev,
            task: tskRev,
          };
          const revokedTypeSet = new Set<SyncEntityType>(revokedRootTypes);
          const directRevokedTypes = new Set<OpenEntityType>(revokedClassATypes);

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
                      spaceId: null,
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
                      spaceId: null,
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

    const spaceOp: SyncMutationOp = { op: "object.upsert", entityType: "space", entityId: SPC_A, payload: { name: "S" } };
    const prjOp: SyncMutationOp = { op: "object.upsert", entityType: "project", entityId: tmpPrj, payload: { spaceId: SPC_A, name: "P" } };
    const msOp: SyncMutationOp = { op: "object.upsert", entityType: "project_milestone", entityId: msId, payload: { projectId: tmpPrj, name: "M" } };
    const wfOp: SyncMutationOp = { op: "object.upsert", entityType: "workflow_state", entityId: wstId, payload: { scopeType: "project", scopeId: tmpPrj, name: "Todo", category: "backlog" } };
    const taskOp: SyncMutationOp = { op: "object.upsert", entityType: "task", entityId: tmpTsk, payload: { spaceId: SPC_A, projectId: tmpPrj, milestoneId: msId, statusId: wstId, title: "T" } };
    const cmtOp: SyncMutationOp = { op: "relation.mutate", relation: "entity_comment", action: "create", entityId: cmtId, targetType: "task", targetId: tmpTsk, spaceId: SPC_A, input: { targetType: "task", targetId: tmpTsk, bodyMarkdown: "Hi", anchor: { nodeId: nodId } } };
    const lnkOp: SyncMutationOp = { op: "relation.mutate", relation: "entity_link", action: "create", entityId: lnkId, input: { srcType: "task", srcId: tmpTsk, dstType: "project", dstId: tmpPrj } };
    const tagOp: SyncMutationOp = { op: "relation.mutate", relation: "entity_tag", action: "attach", entityId: asEntityTagId("etg_1"), spaceId: SPC_A, targetType: "task", targetId: tmpTsk, tagKey: "bug" };
    const bindOp: SyncMutationOp = { op: "relation.mutate", relation: "object_blob", action: "bind", entityId: asEntityAttachmentId("eatt_1"), blobId: asAttachmentId("att_1"), targetType: "task", targetId: tmpTsk, role: "inline" };
    const epsOp: SyncMutationOp = { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: asEntityPropertySchemaId("eps_1"), entityType: "task", scopeType: "project", scopeId: tmpPrj, fields: [] };
    const svOp: SyncMutationOp = { op: "object.upsert", entityType: "saved_view", entityId: asSavedViewId("view_1"), payload: { targetEntityType: "task", name: "V", displayMode: "table", filter: { spaceId: SPC_A, projectId: tmpPrj, taskFilter: { spaceId: SPC_A, projectId: tmpPrj, statusId: wstId } } } };
    const pdfOp: SyncMutationOp = { op: "object.upsert", entityType: "document_asset", entityId: asDocumentAssetId("ast_1"), payload: { annotationId: asPdfAnnotationId("ann_1"), documentId: docId, noteNodeId: nodId, page: 1, rects: [{ x: 0, y: 0, width: 0.2, height: 0.1 }], quote: "q" } };
    const tplOp: SyncMutationOp = { op: "object.upsert", entityType: "document_template", entityId: asTemplateId("tpl_1"), payload: { name: "T", kind: "article", contentMarkdown: "# X" } };
    const prefOp: SyncMutationOp = { op: "object.patch", entityType: "user_preferences", entityId: "self", patch: {} };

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
    expect(rewrittenTask.op === "object.upsert" && rewrittenTask.entityId).toBe(canonTsk);
    expect(rewrittenTask.op === "object.upsert" && rewrittenTask.entityType === "task" && rewrittenTask.payload.projectId).toBe(canonPrj);
    const rewrittenSv = rewriteOpWithAliases(svOp, aliases);
    expect(rewrittenSv.op === "object.upsert" && rewrittenSv.entityType === "saved_view" && rewrittenSv.payload.filter?.projectId).toBe(canonPrj);
    const rewrittenEps = rewriteOpWithAliases(epsOp, aliases);
    expect(rewrittenEps.op === "relation.mutate" && rewrittenEps.relation === "entity_property_schema" && rewrittenEps.action === "upsert" && rewrittenEps.scopeId).toBe(canonPrj);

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
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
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
    const docCreate: SyncMutationOp = { op: "object.upsert", entityType: "document", entityId: tmpDoc, payload: { spaceId: SPC_A, kind: "outline", title: "D", contentMarkdown: "" } };
    const docOutlineCreate: SyncMutationOp = {
      op: "outline.batch",
      entityId: tmpDoc,
      operations: [{ op: "create", id: tmpNod, parentNodeId: null, contentMarkdown: "N", embeddedEntity: { entityType: "task", entityId: tmpTsk } }],
    };
    const msCreate: SyncMutationOp = { op: "object.upsert", entityType: "project_milestone", entityId: tmpMs, payload: { projectId: tmpPrj, name: "M2" } };
    const wfCreate: SyncMutationOp = { op: "object.upsert", entityType: "workflow_state", entityId: tmpWst, payload: { scopeType: "space", scopeId: SPC_A, name: "Doing", category: "started" } };
    const cmtCreate: SyncMutationOp = { op: "relation.mutate", relation: "entity_comment", action: "create", entityId: tmpCmt, targetType: "document", targetId: tmpDoc, spaceId: SPC_A, input: { targetType: "document", targetId: tmpDoc, bodyMarkdown: "C" } };
    const lnkCreate: SyncMutationOp = { op: "relation.mutate", relation: "entity_link", action: "create", entityId: tmpLnk, input: { srcType: "document", srcId: tmpDoc, dstType: "task", dstId: tmpTsk } };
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
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    }));

    const extraOps: readonly SyncMutationOp[] = [
      { op: "object.lifecycle", entityType: "space", entityId: SPC_A, transition: "archive", transitionParams: { archived: true } },
      { op: "object.lifecycle", entityType: "space", entityId: SPC_A, transition: "delete" },
      { op: "prose.patch", documentId: tmpDoc, baseVersion: 1, baseContentSha256: "base_abc", contentMarkdown: "X", contentSha256: "abc", referencedAttachmentIds: [] },
      { op: "object.patch", entityType: "document", entityId: tmpDoc, patch: { title: "New" } },
      { op: "object.lifecycle", entityType: "document", entityId: tmpDoc, transition: "trash" },
      { op: "object.lifecycle", entityType: "document", entityId: tmpDoc, transition: "restore" },
      docOutlineCreate,
      { op: "daily.append", entityId: "daily:2026-12-10", date: "2026-12-10", nodeId: tmpNod, input: { contentMarkdown: "D", embeddedEntity: { entityType: "project", entityId: tmpPrj } } },
      { op: "object.patch", entityType: "task", entityId: tmpTsk, patch: { projectId: tmpPrj, milestoneId: tmpMs, statusId: tmpWst, parentTaskId: tmpTsk, title: "U" } },
      { op: "object.lifecycle", entityType: "task", entityId: tmpTsk, transition: "hard_delete" },
      { op: "object.patch", entityType: "project", entityId: tmpPrj, patch: { name: "P2", guidanceDocId: tmpDoc } },
      { op: "object.lifecycle", entityType: "project", entityId: tmpPrj, transition: "delete" },
      { op: "object.lifecycle", entityType: "project_milestone", entityId: tmpMs, transition: "delete", transitionParams: { projectId: tmpPrj } },
      { op: "object.lifecycle", entityType: "workflow_state", entityId: tmpWst, transition: "delete", transitionParams: { fallbackStateId: wstId } },
      { op: "relation.mutate", relation: "entity_comment", action: "update", entityId: tmpCmt, patch: { bodyMarkdown: "C2", anchor: { nodeId: tmpNod } } },
      { op: "relation.mutate", relation: "entity_comment", action: "delete", entityId: tmpCmt },
      { op: "relation.mutate", relation: "entity_link", action: "update", entityId: tmpLnk, patch: { dstId: tmpTsk, anchor: { nodeId: tmpNod } } },
      { op: "relation.mutate", relation: "entity_link", action: "delete", entityId: tmpLnk },
      { op: "relation.mutate", relation: "entity_tag", action: "attach", entityId: asEntityTagId("etg_node"), targetType: "outline_node", targetId: tmpNod, tagKey: "pin" },
      { op: "relation.mutate", relation: "entity_tag", action: "detach", entityId: asEntityTagId("etg_doc"), targetType: "document", targetId: tmpDoc, tagKey: "pin" },
      { op: "object.upsert", entityType: "workspace_tag", entityId: "tag:pin", payload: { displayName: "Pin" } },
      { op: "relation.mutate", relation: "object_blob", action: "bind", entityId: asEntityAttachmentId("eatt_doc"), blobId: asAttachmentId("att_doc"), targetType: "document", targetId: tmpDoc, role: "inline" },
      { op: "relation.mutate", relation: "object_blob", action: "bind", entityId: asEntityAttachmentId("eatt_prj"), blobId: asAttachmentId("att_prj"), targetType: "project", targetId: tmpPrj, role: "companion" },
      { op: "relation.mutate", relation: "object_blob", action: "bind", entityId: asEntityAttachmentId("eatt_ms"), blobId: asAttachmentId("att_ms"), targetType: "project_milestone", targetId: tmpMs, role: "cover" },
      { op: "relation.mutate", relation: "object_blob", action: "unbind", entityId: asEntityAttachmentId("eatt_doc"), blobId: asAttachmentId("att_doc"), targetType: "document", targetId: tmpDoc },
      { op: "relation.mutate", relation: "entity_property_schema", action: "delete", entityId: asEntityPropertySchemaId("eps_1") },
      { op: "object.lifecycle", entityType: "saved_view", entityId: asSavedViewId("view_1"), transition: "delete" },
      { op: "object.lifecycle", entityType: "document_asset", entityId: asDocumentAssetId("ast_1"), transition: "delete", transitionParams: { annotationId: asPdfAnnotationId("ann_1"), documentId: tmpDoc } },
      { op: "object.lifecycle", entityType: "document_template", entityId: asTemplateId("tpl_1"), transition: "delete" },
    ];
    for (const op of extraOps) {
      expect(getOpTier(op)).toBeGreaterThanOrEqual(1);
      expect(derivePartitionKey(op).length).toBeGreaterThan(0);
      expect(inferSyncEntityTypeFromOp(op).length).toBeGreaterThan(0);
      const rewritten = rewriteOpWithAliases(op, fullAliases);
      expect(rewritten.op).toBe(op.op);
      expect(Array.isArray(deriveMutationDependencies(op, fullPool))).toBe(true);
    }
  });

  test("computeSyncNamespace varies with SYNC_SCHEMA_VERSION, and legacy persisted outbox ops fail-closed without dropping", async () => {
    const nsV3 = computeSyncNamespace({
      serverOrigin: "https://inkade.test",
      serverInstanceId: "srv_1",
      workspaceId: WS_ID,
      principalId: "usr_1",
    });
    expect(LOCAL_SYNC_STORAGE_VERSION).toBe(3);
    expect(nsV3).toHaveLength(24);

    const outbox = new MemoryOutboxStore(nsV3);
    const replica = new MemoryReplicaStore(nsV3);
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
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const engine = new SyncEngine({
      namespace: nsV3,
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
    expect(state.protocolMismatchBlocked).toBe(true);
    expect(state.blockedReason).toBe("legacy_outbox_mutations");
    expect(state.droppedLegacyMutationsCount).toBe(0);
    expect(state.pendingCount).toBe(1);
    expect(state.deadLetterCount).toBe(0);
    expect(await outbox.listDeadLetters()).toEqual([]);
    await engine.confirmDiscardProtocolMismatchAndResetReplica({ confirmDiscard: true });
    expect(engine.getState().protocolMismatchBlocked).toBe(false);
    expect(engine.getState().pendingCount).toBe(0);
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
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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
          workspaceSchemaVersion: 1,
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
                  entityType: "future_unknown_entity" as unknown as OpenEntityType,
                  entityId: "fut_1",
                  op: "put",
                  syncSeq: 6,
                  scopeRootType: "document",
                  scopeRootId: "doc_1",
                  data: { id: "fut_1" },
                  spaceId: null,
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
        { op: "object.upsert", entityType: "task", entityId: tId, payload: { spaceId: SPC_A, title: "G1" } },
        { op: "relation.mutate", relation: "entity_comment", action: "create", entityId: asEntityCommentId("cmt_grp_1"), targetType: "task", targetId: tId, spaceId: SPC_A, input: { targetType: "task", targetId: tId, bodyMarkdown: "G2" } },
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

    // Discard dead letter and its atomic sibling together after preview confirmation
    const dlPreview = await engine.previewDiscardDeadLetter(recs[0]!.mutationId);
    await engine.discardDeadLetter(recs[0]!.mutationId, {
      dependentAction: "drop",
      expectedAffectedIds: dlPreview.affectedMutationIds,
    });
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

  test("PBT 7: consecutive object.patch compaction conserves earliest expectedVersion and isolates arbitrary partial conflicts", async () => {
    const { enqueueWithCompaction } = await import("./compactor.ts");
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 3, max: 12 }),
        fc.integer({ min: 1, max: 20 }),
        fc.array(fc.boolean(), { minLength: 3, maxLength: 12 }),
        fc.integer({ min: 1, max: 5 }),
        async (docCount, initialVersion, conflictMask, patchRounds) => {
          const outbox = new MemoryOutboxStore("pbt7_patch_iso");
          const replica = new MemoryReplicaStore("pbt7_patch_iso");
          await replica.putMeta({
            key: "primary",
            syncEpoch: "ep_pbt7",
            lastSeq: 1,
            scopeHash: "scope_pbt7",
            bootstrapComplete: true,
            bootstrapPhase: "full",
            bootstrapStartSeq: 1,
            bootstrapCursor: null,
            lastChecksumAt: Date.now(),
            lastPullAt: Date.now(),
            lastPushAt: null,
            serverInstanceId: "srv_pbt7",
            protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
            workspaceSchemaVersion: 1,
          });
          const docs = Array.from({ length: docCount }, (_, i) =>
            asDocumentId(`doc_pbt7_${i}_${initialVersion}`),
          );
          const conflictedIds = new Set(
            docs.filter((_, i) => conflictMask[i % conflictMask.length] === true),
          );

          // Sequential patches per doc with monotonically increasing client-side version hints
          for (let round = 0; round < patchRounds; round += 1) {
            for (const docId of docs) {
              await enqueueWithCompaction(outbox, {
                clientId: "cli_pbt7",
                nowIso: "2026-12-10T00:00:00.000Z",
                nowMs: round * 100,
                op: {
                  op: "object.patch",
                  entityType: "document",
                  entityId: docId,
                  expectedVersion: initialVersion + round,
                  patch: { pinned: round % 2 === 0, triagePatch: { archived: true } },
                },
              });
            }
          }

          const compacted = await outbox.listMutations();
          expect(compacted).toHaveLength(docCount);
          for (const rec of compacted) {
            expect(rec.op.op === "object.patch" ? rec.op.expectedVersion : -1).toBe(initialVersion);
          }

          const seenPushes = new Map<string, number>();
          const engine = new SyncEngine({
            namespace: "pbt7_patch_iso",
            replicaStore: replica,
            outboxStore: outbox,
            initialOnline: true,
            fallbackPullIntervalMs: 0,
            checksumCooldownMs: 600_000,
            transport: {
              pull: () => Promise.resolve(makePullRes({ serverCurrentSeq: 1, appliedSeq: 1 })),
              push: (req) =>
                Promise.resolve({
                  protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
                  entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                  syncEpoch: "ep_pbt7",
                  serverCurrentSeq: 2,
                  workspaceSchemaVersion: 1,
                  results: req.mutations.map((m) => {
                    const id = m.op.op === "object.patch" ? m.op.entityId : "";
                    seenPushes.set(id, (seenPushes.get(id) ?? 0) + 1);
                    if (conflictedIds.has(asDocumentId(id))) {
                      return {
                        mutationId: m.mutationId,
                        status: "conflict" as const,
                        canonicalEntityId: id,
                        newVersion: initialVersion + 1,
                        conflict: {
                          reason: "metadata_version_conflict",
                          baseVersion: initialVersion,
                          serverVersion: initialVersion + 1,
                          ancestorMarkdown: null,
                          serverMarkdown: "",
                          localMarkdown: "",
                        },
                      };
                    }
                    return {
                      mutationId: m.mutationId,
                      status: "applied" as const,
                      canonicalEntityId: id,
                      newVersion: initialVersion + 1,
                      syncSeq: 2,
                    };
                  }),
                }),
              checksums: (req) =>
                Promise.resolve({ syncEpoch: req.syncEpoch, serverCurrentSeq: 1, stale: false, buckets: [] }),
              uploadBlobChunk: () => Promise.reject(new Error("unused")),
              getOversizeEntity: () => Promise.reject(new Error("unused")),
              uploadAttachment: () => Promise.reject(new Error("unused")),
            },
          });
          await engine.start();
          await engine.syncNow();

          const postMuts = await outbox.listMutations();
          expect(postMuts).toHaveLength(conflictedIds.size);
          for (const rec of postMuts) {
            expect(rec.status).toBe("conflict");
            expect(rec.conflictDetail?.baseVersion).toBe(initialVersion);
          }
          for (const docId of docs) {
            expect(seenPushes.get(docId)).toBe(1);
          }
          await engine.stop();
        },
      ),
      { numRuns: 20 },
    );
  });
});
