import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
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
  computeSyncEntityChecksum,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type OutlineNode,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import type { StoredSyncEntity, SyncTransport } from "../types/index.ts";
import type { SyncReplicaDeltaEvent } from "./engine-types.ts";
import {
  buildConfirmedEntityFromPushResult,
  captureConfirmedBaselinesBeforeProjection,
  collectAffectedEntityRefsForOp,
  readConfirmedBaselines,
  readPersistedDiscardedMutations,
  reconcileEntityProjectionsFromBaselines,
  releaseCapturedBaselines,
  replayOutboxOpsOnBaseline,
  withPersistedDiscardedMutations,
} from "./engine-baselines.ts";
import { SyncEngine } from "./engine.ts";
import { createInitialMeta } from "./engine-helpers.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
import { EngineTimerController } from "./engine-timers.ts";
import { MemoryOutboxStore, SingleTabLeaderElector } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";

const NOW_ISO = "2026-12-20T00:00:00.000Z";
const LATER_ISO = "2026-12-20T01:00:00.000Z";
const SPC_ID = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5B01");
const DOC_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5B02");
const DOC_CANON = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5B03");
const NODE_ID = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5B04");
const NODE_2 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5B05");
const TASK_ID = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5B06");
const PRJ_ID = asProjectId("prj_01ARZ3NDEKTSV4RRFFQ69G5B07");
const MLS_ID = asProjectMilestoneId("mls_01ARZ3NDEKTSV4RRFFQ69G5B08");
const CMT_ID = asEntityCommentId("cmt_01ARZ3NDEKTSV4RRFFQ69G5B09");

function makeTransport(push: (req: SyncPushRequest) => Promise<SyncPushResponse>): SyncTransport {
  return {
    push,
    pull: () =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        serverInstanceId: "srv_bl",
        syncEpoch: "ep_bl",
        serverCurrentSeq: 20,
        bootstrapStartSeq: null,
        scopeHash: "sc_bl",
        rebootstrapRequired: false,
        rebootstrapReason: null,
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 20,
      }),
    checksums: () =>
      Promise.resolve({
        syncEpoch: "ep_bl",
        serverCurrentSeq: 20,
        stale: false,
        buckets: [],
      }),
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
  };
}

function dataOf(entity: StoredSyncEntity | null | undefined): Record<string, unknown> {
  return entity && typeof entity.data === "object" && entity.data !== null
    ? (entity.data as Record<string, unknown>)
    : {};
}

function makeDocEntity(
  id: string,
  syncSeq = 5,
  version: number | null = 1,
  overrides: Record<string, unknown> = {},
): StoredSyncEntity<Record<string, unknown>> {
  return {
    key: `document:${id}`,
    entityType: "document",
    entityId: id,
    spaceId: SPC_ID,
    scopeRootType: "document",
    scopeRootId: id,
    syncSeq,
    version,
    updatedAt: NOW_ISO,
    data: {
      id,
      spaceId: SPC_ID,
      kind: "article",
      visibility: "user",
      title: "Base",
      contentMarkdown: "Base body",
      contentText: "Base body",
      tags: ["a"],
      properties: { k: "v" },
      version: version ?? 1,
      trashedAt: null,
      updatedAt: NOW_ISO,
      ...overrides,
    },
  };
}

describe("engine-baselines unit boundaries", () => {
  test("covers meta baseline/discarded helpers, empty guards, release, and buildConfirmedEntityFromPushResult edge cases", async () => {
    const store = new MemoryReplicaStore("ns_bl_unit");
    const meta = createInitialMeta();
    expect(readConfirmedBaselines(null)).toEqual({});
    expect(readConfirmedBaselines({ ...meta, ...({ confirmedBaselines: "bad" } as Record<string, unknown>) })).toEqual({});
    expect(readPersistedDiscardedMutations(null)).toEqual([]);
    expect(readPersistedDiscardedMutations(withPersistedDiscardedMutations(meta, []))).toEqual([]);

    const many = Array.from({ length: 135 }, (_, i) => ({
      namespace: "ns",
      entityType: "document" as const,
      entityId: DOC_ID,
      mutationId: `mut_${i}`,
      reason: "explicit_discard" as const,
    }));
    const trimmed = readPersistedDiscardedMutations(withPersistedDiscardedMutations(meta, many));
    expect(trimmed).toHaveLength(128);
    expect(trimmed[0]?.mutationId).toBe("mut_7");

    // outline.batch deduplicates repeated node references
    const refs = collectAffectedEntityRefsForOp({
      op: "outline.batch",
      entityId: DOC_ID,
      operations: [
        { op: "create", id: NODE_ID, parentNodeId: null, orderKey: "a0", contentMarkdown: "one" },
        { op: "update", nodeId: NODE_ID, checked: true },
        { op: "update", nodeId: NODE_2, checked: false },
      ],
    });
    expect(refs.map((r) => r.entityId)).toEqual([NODE_ID, NODE_2]);

    // capture/release empty and missing-meta guards
    expect(await captureConfirmedBaselinesBeforeProjection(store, undefined)).toEqual([]);
    expect(await captureConfirmedBaselinesBeforeProjection(store, { puts: [], deletes: [] })).toEqual([]);
    await releaseCapturedBaselines(store, []);
    await releaseCapturedBaselines(store, [`document:${DOC_ID}`]);

    const doc = makeDocEntity(DOC_ID);
    await store.applyEntriesMonotonic([doc], [], { ...meta, lastSeq: 5 });
    const captured = await captureConfirmedBaselinesBeforeProjection(store, { puts: [doc] });
    expect(captured).toEqual([`document:${DOC_ID}`]);
    // second capture for existing key is a no-op and must not rewrite meta
    let putMetaCalls = 0;
    const origPutMeta = store.putMeta.bind(store);
    store.putMeta = async (m) => {
      putMetaCalls += 1;
      await origPutMeta(m);
    };
    expect(await captureConfirmedBaselinesBeforeProjection(store, { puts: [doc] })).toEqual([]);
    expect(putMetaCalls).toBe(0);
    store.putMeta = origPutMeta;
    await releaseCapturedBaselines(store, [`document:${DOC_ID}`, "document:missing"]);
    expect(readConfirmedBaselines(await store.getMeta())).toEqual({});

    // buildConfirmedEntityFromPushResult edge cases: null without entity/assignedFields, spaceId=space, missing version/updatedAt
    expect(
      buildConfirmedEntityFromPushResult({
        entityType: "document",
        entityId: DOC_ID,
        result: { mutationId: "m1", status: "applied" },
        existing: doc,
        fallbackSeq: 10,
        nowIso: LATER_ISO,
      }),
    ).toBeNull();
    const spaceBuilt = buildConfirmedEntityFromPushResult({
      entityType: "space",
      entityId: SPC_ID,
      result: { mutationId: "m2", status: "applied", entity: { name: "Space" }, syncSeq: 0 },
      existing: null,
      fallbackSeq: 0,
      nowIso: LATER_ISO,
    });
    expect(spaceBuilt?.spaceId).toBe(SPC_ID);
    expect(spaceBuilt?.syncSeq).toBe(1);
    expect(spaceBuilt?.version).toBeNull();
    expect(spaceBuilt?.updatedAt).toBe(LATER_ISO);
    const docNoVersionData = { ...doc.data };
    delete docNoVersionData.version;
    const assignedOnly = buildConfirmedEntityFromPushResult({
      entityType: "document",
      entityId: DOC_ID,
      result: { mutationId: "m3", status: "applied", assignedFields: { title: "Assigned" }, syncSeq: 12 },
      existing: { ...doc, data: docNoVersionData, version: 3, updatedAt: NOW_ISO, oversize: true, contentSha256: "abc", byteSize: 42 },
      fallbackSeq: 10,
      nowIso: LATER_ISO,
    });
    expect(assignedOnly?.version).toBe(3);
    expect(assignedOnly?.updatedAt).toBe(NOW_ISO);
    expect(assignedOnly?.oversize).toBe(true);
    expect(assignedOnly?.contentSha256).toBe("abc");
    expect(assignedOnly?.byteSize).toBe(42);
    const mergedNewVersion = buildConfirmedEntityFromPushResult({
      entityType: "document",
      entityId: DOC_ID,
      result: { mutationId: "m4", status: "applied", newVersion: 7, assignedFields: { title: "V7" } },
      existing: null,
      fallbackSeq: 4,
      nowIso: LATER_ISO,
    });
    expect(mergedNewVersion?.version).toBe(7);
    expect(mergedNewVersion?.syncSeq).toBe(4);
  });

  test("covers replayOutboxOpsOnBaseline branches for upsert, patch, lifecycle, outline, daily.append, prose.patch, and relations", () => {
    const doc = makeDocEntity(DOC_ID);
    // document upsert with contentMarkdown derives contentText + excerpt; project_milestone strips completed
    const upsertedDoc = replayOutboxOpsOnBaseline(
      "document",
      DOC_ID,
      doc,
      [
        {
          op: "object.upsert",
          entityType: "document",
          entityId: DOC_ID,
          payload: { spaceId: SPC_ID, kind: "article", title: "New", contentMarkdown: "# Heading" },
        },
      ],
      LATER_ISO,
    );
    expect(dataOf(upsertedDoc).contentText).toBe("Heading");
    const upsertedMilestone = replayOutboxOpsOnBaseline(
      "project_milestone",
      MLS_ID,
      null,
      [
        {
          op: "object.upsert",
          entityType: "project_milestone",
          entityId: MLS_ID,
          payload: { projectId: PRJ_ID, name: "M1", completed: true },
        },
      ],
      LATER_ISO,
    );
    expect(dataOf(upsertedMilestone).completedAt).toBe(LATER_ISO);
    expect("completed" in dataOf(upsertedMilestone)).toBe(false);

    // document patch skips undefined & merges tags/properties/triage
    const patchedDoc = replayOutboxOpsOnBaseline(
      "document",
      DOC_ID,
      doc,
      [
        {
          op: "object.patch",
          entityType: "document",
          entityId: DOC_ID,
          patch: { title: undefined, addTags: ["b"], removeTags: ["a"], propertiesPatch: { k: null, x: 1, y: undefined }, triagePatch: { archived: true } },
        },
      ],
      LATER_ISO,
    );
    expect(dataOf(patchedDoc).title).toBe("Base");
    expect(dataOf(patchedDoc).tags).toEqual(["b"]);
    expect(dataOf(patchedDoc).properties).toEqual({ x: 1 });
    expect(dataOf(patchedDoc).triage).toEqual({
      archived: true,
      snoozedUntil: null,
      markedUnread: false,
      noteMarkdown: null,
    });

    // lifecycle restore space/project clears archivedAt, archive(false) clears archivedAt, delete returns null
    const proj: StoredSyncEntity = {
      key: `project:${PRJ_ID}`,
      entityType: "project",
      entityId: PRJ_ID,
      spaceId: SPC_ID,
      scopeRootType: "space",
      scopeRootId: SPC_ID,
      syncSeq: 2,
      version: 1,
      updatedAt: NOW_ISO,
      data: { id: PRJ_ID, archivedAt: NOW_ISO },
    };
    const restoredProj = replayOutboxOpsOnBaseline(
      "project",
      PRJ_ID,
      proj,
      [{ op: "object.lifecycle", entityType: "project", entityId: PRJ_ID, transition: "restore" }],
      LATER_ISO,
    );
    expect(dataOf(restoredProj).archivedAt).toBeNull();
    const unarchivedProj = replayOutboxOpsOnBaseline(
      "project",
      PRJ_ID,
      proj,
      [{ op: "object.lifecycle", entityType: "project", entityId: PRJ_ID, transition: "archive", transitionParams: { archived: false } }],
      LATER_ISO,
    );
    expect(dataOf(unarchivedProj).archivedAt).toBeNull();
    // document upsert without contentMarkdown preserves existing contentText (kills L443).
    const upsertedDocNoMd = replayOutboxOpsOnBaseline(
      "document",
      DOC_ID,
      doc,
      [{
        op: "object.upsert",
        entityType: "document",
        entityId: DOC_ID,
        payload: { spaceId: SPC_ID, kind: "article", title: "Renamed", contentBlobSha256: "a".repeat(64) },
      }],
      LATER_ISO,
    );
    expect(dataOf(upsertedDocNoMd).contentText).toBe("Base body");
    // daily.append with explicit collapsed forwards collapsed to the outline node (kills L606).
    const collapsedDailyNode = replayOutboxOpsOnBaseline(
      "outline_node",
      NODE_ID,
      null,
      [{
        op: "daily.append",
        entityId: DOC_ID,
        date: "2026-12-20",
        nodeId: NODE_ID,
        input: { contentMarkdown: "Daily item", collapsed: true },
      }],
      LATER_ISO,
    );
    expect(dataOf(collapsedDailyNode).collapsed).toBe(true);
    // reopening a resolved comment clears resolvedAt and resolvedByType (kills L666).
    const resolvedComment: StoredSyncEntity = {
      key: `entity_comment:${CMT_ID}`,
      entityType: "entity_comment",
      entityId: CMT_ID,
      spaceId: SPC_ID,
      scopeRootType: "document",
      scopeRootId: DOC_ID,
      syncSeq: 3,
      version: 1,
      updatedAt: NOW_ISO,
      data: { id: CMT_ID, status: "resolved", resolvedAt: NOW_ISO, resolvedByType: "human" },
    };
    const reopenedComment = replayOutboxOpsOnBaseline(
      "entity_comment",
      CMT_ID,
      resolvedComment,
      [{ op: "relation.mutate", relation: "entity_comment", action: "update", entityId: CMT_ID, patch: { status: "open" } }],
      LATER_ISO,
    );
    expect(dataOf(reopenedComment).resolvedAt).toBeNull();
    expect(dataOf(reopenedComment).resolvedByType).toBeNull();
    // non-project/space restore clears trashedAt, while restore on document keeps distinct path (kills L475).
    const trashedDoc = makeDocEntity(DOC_ID, 5, 1, { trashedAt: NOW_ISO });
    const restoredDoc = replayOutboxOpsOnBaseline(
      "document",
      DOC_ID,
      trashedDoc,
      [{ op: "object.lifecycle", entityType: "document", entityId: DOC_ID, transition: "restore" }],
      LATER_ISO,
    );
    expect(dataOf(restoredDoc).trashedAt).toBeNull();
    expect("archivedAt" in dataOf(restoredDoc)).toBe(false);
    expect(
      replayOutboxOpsOnBaseline(
        "project",
        PRJ_ID,
        proj,
        [{ op: "object.lifecycle", entityType: "project", entityId: PRJ_ID, transition: "delete" }],
        LATER_ISO,
      ),
    ).toBeNull();

    // task patch boolean flags + missing current lifecycle
    const task: StoredSyncEntity = {
      key: `task:${TASK_ID}`,
      entityType: "task",
      entityId: TASK_ID,
      spaceId: SPC_ID,
      scopeRootType: "task",
      scopeRootId: TASK_ID,
      syncSeq: 3,
      version: 1,
      updatedAt: NOW_ISO,
      data: { id: TASK_ID, title: "T", completedAt: null, canceledAt: NOW_ISO, trashedAt: null },
    };
    const patchedTask = replayOutboxOpsOnBaseline(
      "task",
      TASK_ID,
      task,
      [{ op: "object.patch", entityType: "task", entityId: TASK_ID, patch: { completed: true, canceled: false, trashed: true } }],
      LATER_ISO,
    );
    expect(dataOf(patchedTask).completedAt).toBe(LATER_ISO);
    expect(dataOf(patchedTask).canceledAt).toBeNull();
    expect(dataOf(patchedTask).trashedAt).toBe(LATER_ISO);
    expect(
      replayOutboxOpsOnBaseline(
        "task",
        TASK_ID,
        null,
        [{ op: "object.lifecycle", entityType: "task", entityId: TASK_ID, transition: "trash" }],
        LATER_ISO,
      ),
    ).toBeNull();

    // outline create explicitOrderKey / move explicitOrderKey / update noteMarkdown & embeddedEntity / delete
    const createdNode = replayOutboxOpsOnBaseline(
      "outline_node",
      NODE_ID,
      null,
      [
        {
          op: "outline.batch",
          entityId: DOC_ID,
          operations: [
            { op: "create", id: NODE_ID, parentNodeId: null, explicitOrderKey: "z1", contentMarkdown: "N", noteMarkdown: "note", checked: true, collapsed: true, embeddedEntity: { entityType: "task", entityId: TASK_ID } },
          ],
        },
      ],
      LATER_ISO,
    );
    expect(dataOf(createdNode).orderKey).toBe("z1");
    expect(dataOf(createdNode).checked).toBe(true);
    const defaultNode = replayOutboxOpsOnBaseline(
      "outline_node",
      NODE_2,
      null,
      [{ op: "outline.batch", entityId: DOC_ID, operations: [{ op: "create", id: NODE_2, parentNodeId: null, contentMarkdown: "Def" }] }],
      LATER_ISO,
    );
    expect(dataOf(defaultNode).orderKey).toBe("a0");
    expect(dataOf(defaultNode).checked).toBeNull();
    expect(dataOf(defaultNode).createdAt).toBe(LATER_ISO);
    const noOrderKeyState: StoredSyncEntity = {
      key: `outline_node:${NODE_2}`,
      entityType: "outline_node",
      entityId: NODE_2,
      spaceId: SPC_ID,
      scopeRootType: "document",
      scopeRootId: DOC_ID,
      syncSeq: 0,
      version: null,
      updatedAt: NOW_ISO,
      data: { id: NODE_2, createdAt: NOW_ISO },
    };
    expect(
      dataOf(
        replayOutboxOpsOnBaseline(
          "outline_node",
          NODE_2,
          noOrderKeyState,
          [{ op: "daily.append", entityId: DOC_ID, date: "2026-12-20", nodeId: NODE_2, input: { contentMarkdown: "No key" } }],
          LATER_ISO,
        ),
      ).orderKey,
    ).toBe("a0");
    expect(
      replayOutboxOpsOnBaseline(
        "outline_node",
        NODE_ID,
        noOrderKeyState,
        [{ op: "daily.append", entityId: DOC_ID, date: "2026-12-20", nodeId: NODE_2, input: { contentMarkdown: "Other node" } }],
        LATER_ISO,
      ),
    ).toEqual(noOrderKeyState);
    expect(
      replayOutboxOpsOnBaseline(
        "document",
        DOC_ID,
        null,
        [{ op: "object.patch", entityType: "document", entityId: DOC_ID, patch: { title: "Ignored" } }],
        LATER_ISO,
      ),
    ).toBeNull();
    const linkCreated = replayOutboxOpsOnBaseline(
      "entity_link",
      asLinkId("lnk_01"),
      null,
      [{ op: "relation.mutate", relation: "entity_link", action: "create", entityId: asLinkId("lnk_01"), input: { srcType: "document", srcId: DOC_ID, dstType: "document", dstId: DOC_CANON, relationKind: "relates_to" } }],
      LATER_ISO,
    );
    expect(dataOf(linkCreated).relationKind).toBe("relates_to");
    const linkUpdated = replayOutboxOpsOnBaseline(
      "entity_link",
      asLinkId("lnk_01"),
      linkCreated,
      [{ op: "relation.mutate", relation: "entity_link", action: "update", entityId: asLinkId("lnk_01"), patch: { relationKind: "blocks" } }],
      LATER_ISO,
    );
    expect(dataOf(linkUpdated).relationKind).toBe("blocks");
    const tagAttached = replayOutboxOpsOnBaseline(
      "entity_tag",
      asEntityTagId("etg_01"),
      null,
      [{ op: "relation.mutate", relation: "entity_tag", action: "attach", entityId: asEntityTagId("etg_01"), spaceId: SPC_ID, targetType: "document", targetId: DOC_ID, tagKey: "k" }],
      LATER_ISO,
    );
    expect(dataOf(tagAttached).tagKey).toBe("k");
    const blobBound = replayOutboxOpsOnBaseline(
      "object_blob",
      asEntityAttachmentId("eat_01"),
      null,
      [{ op: "relation.mutate", relation: "object_blob", action: "bind", entityId: asEntityAttachmentId("eat_01"), targetType: "document", targetId: DOC_ID, blobId: asAttachmentId("att_01"), role: "attachment" }],
      LATER_ISO,
    );
    expect(dataOf(blobBound).blobId).toBe("att_01");
    const schemaUpserted = replayOutboxOpsOnBaseline(
      "entity_property_schema",
      asEntityPropertySchemaId("eps_01"),
      null,
      [{ op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: asEntityPropertySchemaId("eps_01"), entityType: "document", scopeType: "space", scopeId: SPC_ID, fields: [] }],
      LATER_ISO,
    );
    expect(dataOf(schemaUpserted).scopeId).toBe(SPC_ID);
    expect(dataOf(createdNode).noteText).toBe("note");
    expect(dataOf(createdNode).collapsed).toBe(true);
    expect(dataOf(createdNode).embeddedEntity).toEqual({ entityType: "task", entityId: TASK_ID });
    const movedNode = replayOutboxOpsOnBaseline(
      "outline_node",
      NODE_ID,
      createdNode,
      [
        {
          op: "outline.batch",
          entityId: DOC_ID,
          operations: [
            { op: "move", nodeId: NODE_ID, parentNodeId: null, explicitOrderKey: "z2" },
            { op: "update", nodeId: NODE_ID, noteMarkdown: "" },
          ],
        },
      ],
      LATER_ISO,
    );
    expect(dataOf(movedNode).orderKey).toBe("z2");
    expect(dataOf(movedNode).noteText).toBe("");
    expect(
      replayOutboxOpsOnBaseline(
        "outline_node",
        NODE_ID,
        movedNode,
        [{ op: "outline.batch", entityId: DOC_ID, operations: [{ op: "delete", nodeId: NODE_ID }] }],
        LATER_ISO,
      ),
    ).toBeNull();

    // daily.append synthetic "daily:" key returns null for document; real doc id creates placeholder; node preserves existing documentId
    expect(
      replayOutboxOpsOnBaseline(
        "document",
        "daily:2026-12-20",
        null,
        [{ op: "daily.append", entityId: "daily:2026-12-20", date: "2026-12-20", nodeId: NODE_ID, input: { contentMarkdown: "d" } }],
        LATER_ISO,
      ),
    ).toBeNull();
    const dailyNode = replayOutboxOpsOnBaseline(
      "outline_node",
      NODE_ID,
      createdNode,
      [{ op: "daily.append", entityId: "daily:2026-12-20", date: "2026-12-20", nodeId: NODE_ID, input: { contentMarkdown: "updated daily" } }],
      LATER_ISO,
    );
    expect(dataOf(dailyNode).documentId).toBe(DOC_ID);
    expect(dataOf(dailyNode).orderKey).toBe("z1");
    expect(dataOf(dailyNode).noteMarkdown).toBe("");
    expect(dataOf(dailyNode).noteText).toBe("");
    expect(dataOf(dailyNode).mirrorOfNodeId).toBeNull();
    expect(dataOf(dailyNode).mirrorCount).toBeNull();
    expect(dataOf(dailyNode).rolledOverToDocId).toBeNull();
    expect(dataOf(dailyNode).embeddedEntity).toBeNull();

    const dailyPlaceholderDoc = replayOutboxOpsOnBaseline(
      "document",
      DOC_ID,
      null,
      [{ op: "daily.append", entityId: DOC_ID, date: "2026-12-21", nodeId: NODE_ID, input: { contentMarkdown: "d" } }],
      LATER_ISO,
      SPC_ID,
    );
    expect(dataOf(dailyPlaceholderDoc)).toMatchObject({
      spaceId: SPC_ID,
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
    });

    const upsertedSpaceV4 = replayOutboxOpsOnBaseline(
      "space",
      SPC_ID,
      null,
      [{ op: "object.upsert", entityType: "space", entityId: SPC_ID, payload: { name: "Space", slug: "space" } }],
      LATER_ISO,
    );
    expect(dataOf(upsertedSpaceV4)).toMatchObject({
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
    });

    const upsertedDocV4 = replayOutboxOpsOnBaseline(
      "document",
      DOC_ID,
      null,
      [{ op: "object.upsert", entityType: "document", entityId: DOC_ID, payload: { spaceId: SPC_ID, kind: "article", title: "New", contentMarkdown: "body" } }],
      LATER_ISO,
    );
    expect(dataOf(upsertedDocV4)).toMatchObject({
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
    });

    // prose.patch recomputes contentSha256 and contentText
    const prosed = replayOutboxOpsOnBaseline(
      "document",
      DOC_ID,
      doc,
      [{ op: "prose.patch", documentId: DOC_ID, baseVersion: 1, baseContentSha256: sha256Hex("Base body"), contentMarkdown: "Fresh prose", referencedAttachmentIds: [] }],
      LATER_ISO,
    );
    expect(prosed?.contentSha256).toBe(sha256Hex("Fresh prose"));
    expect(dataOf(prosed).contentText).toBe("Fresh prose");

    // relation.mutate entity_comment create/resolve/detach
    const cmt = replayOutboxOpsOnBaseline(
      "entity_comment",
      CMT_ID,
      null,
      [
        {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: CMT_ID,
          targetType: "document",
          targetId: DOC_ID,
          spaceId: SPC_ID,
          input: { targetType: "document", targetId: DOC_ID, anchorKind: "entity", bodyMarkdown: "hi" },
        },
        { op: "relation.mutate", relation: "entity_comment", action: "update", entityId: CMT_ID, patch: { status: "resolved" } },
      ],
      LATER_ISO,
    );
    expect(dataOf(cmt).resolvedByType).toBe("human");
    expect(
      replayOutboxOpsOnBaseline(
        "entity_comment",
        CMT_ID,
        cmt,
        [{ op: "relation.mutate", relation: "entity_comment", action: "delete", entityId: CMT_ID }],
        LATER_ISO,
      ),
    ).toBeNull();
  });

  test("reconcileEntityProjectionsFromBaselines emits replaceKeys, skips empty work, and deletes missing doc from search", async () => {
    const replica = new MemoryReplicaStore("ns_bl_recon");
    const outbox = new MemoryOutboxStore("ns_bl_recon");
    const deltas: SyncReplicaDeltaEvent[] = [];
    const ctx = createEngineContext(
      {
        namespace: "ns_bl_recon",
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport(() => Promise.reject(new Error("unused"))),
      },
      new EngineTimerController(),
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(),
        getLocalDraftCompatibilityInfos: () => [],
        onReplicaDelta: (d) => deltas.push(d),
      },
    );

    const empty = await reconcileEntityProjectionsFromBaselines(ctx, [], { nowIso: NOW_ISO });
    expect(empty.unbaselinedKeys.size).toBe(0);
    expect(deltas).toEqual([]);

    const doc = makeDocEntity(DOC_ID, 5, 1, { title: "Confirmed" });
    await replica.applyEntriesMonotonic([doc], [], { ...createInitialMeta(), lastSeq: 5 });
    // dropBaselineKeys with empty targetRefs still removes persisted baseline key
    await captureConfirmedBaselinesBeforeProjection(replica, { puts: [doc] });
    expect(readConfirmedBaselines(await replica.getMeta())[`document:${DOC_ID}`]).toBeDefined();
    await reconcileEntityProjectionsFromBaselines(ctx, [], {
      nowIso: NOW_ISO,
      dropBaselineKeys: new Set([`document:${DOC_ID}`]),
    });
    expect(readConfirmedBaselines(await replica.getMeta())[`document:${DOC_ID}`]).toBeUndefined();

    // zero syncSeq projection performs only one monotonic apply
    let zeroApplyCalls = 0;
    const origApply = replica.applyEntriesMonotonic.bind(replica);
    replica.applyEntriesMonotonic = async (entries, deletes, meta) => {
      zeroApplyCalls += 1;
      return origApply(entries, deletes, meta);
    };
    const zeroDoc = makeDocEntity(DOC_ID, 0, 1, { title: "Zero" });
    await reconcileEntityProjectionsFromBaselines(
      ctx,
      [{ entityType: "document", entityId: DOC_ID }],
      {
        nowIso: LATER_ISO,
        baselineUpdates: new Map([[`document:${DOC_ID}`, { kind: "present", entity: zeroDoc }]]),
      },
    );
    expect(zeroApplyCalls).toBe(1);
    replica.applyEntriesMonotonic = origApply;
    deltas.length = 0;
    const recon = await reconcileEntityProjectionsFromBaselines(
      ctx,
      [{ entityType: "document", entityId: DOC_ID }],
      {
        nowIso: LATER_ISO,
        baselineUpdates: new Map([[`document:${DOC_ID}`, { kind: "present", entity: doc }]]),
      },
    );
    expect(recon.searchUpsertDocs).toHaveLength(1);
    expect(deltas).toEqual([
      {
        upserts: [{ entityType: "document", entityId: DOC_ID }],
        deletes: [],
        reset: false,
        source: "apply",
        replaceKeys: [`document:${DOC_ID}`],
      },
    ]);

    const delRecon = await reconcileEntityProjectionsFromBaselines(
      ctx,
      [{ entityType: "document", entityId: DOC_ID }],
      {
        nowIso: LATER_ISO,
        baselineUpdates: new Map([[`document:${DOC_ID}`, { kind: "absent" }]]),
      },
    );
    expect(delRecon.searchDeleteDocIds).toEqual([DOC_ID]);
    expect(await replica.getEntity("document", DOC_ID)).toBeNull();
  });

  test("push phase advances daily.append canonical repoint, drops placeholder baseline, handles outline conflict & redirected doc", async () => {
    const replica = new MemoryReplicaStore("ns_bl_push");
    const outbox = new MemoryOutboxStore("ns_bl_push");
    const serverNode: OutlineNode = {
      id: NODE_ID,
      documentId: DOC_CANON,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "Server node",
      contentText: "Server node",
      checked: false,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      deletedAt: null,
      noteMarkdown: "",
      noteText: "",
      mirrorOfNodeId: null,
      mirrorCount: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
    };
    const canonDoc = makeDocEntity(DOC_CANON, 10, 1, { kind: "outline", dailyDate: "2026-12-20", title: "2026-12-20" });
    const spcB = computeSyncEntityChecksum(SPC_ID, 1);
    const canonB = computeSyncEntityChecksum(DOC_CANON, 10);
    await replica.applyEntriesMonotonic(
      [
        { key: `space:${SPC_ID}`, entityType: "space", entityId: SPC_ID, spaceId: SPC_ID, scopeRootType: "space", scopeRootId: SPC_ID, syncSeq: 1, version: null, updatedAt: NOW_ISO, data: { id: SPC_ID, name: "Main", slug: "main" } },
        canonDoc,
      ],
      [],
      { ...createInitialMeta(), lastSeq: 10, syncEpoch: "ep_bl", bootstrapComplete: true, bootstrapPhase: "ready", lastChecksumAt: Date.now() },
    );

    let mode: "daily" | "outline_conflict" | "redirect" = "daily";
    const engine = new SyncEngine({
      namespace: "ns_bl_push",
      replicaStore: replica,
      outboxStore: outbox,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 3600_000,
      localDebounceMs: 0,
      transport: {
        ...makeTransport((req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_bl",
            serverCurrentSeq: 20,
            results: req.mutations.map((m) => {
              if (mode === "daily") {
                return { mutationId: m.mutationId, status: "applied" as const, entityType: "document" as const, entityId: DOC_ID, canonicalEntityId: DOC_CANON, newVersion: 2, syncSeq: 20, entity: { ...canonDoc.data, version: 2 } };
              }
              if (mode === "outline_conflict") {
                return {
                  mutationId: m.mutationId,
                  status: "conflict" as const,
                  entityType: "document" as const,
                  entityId: DOC_CANON,
                  syncSeq: 20,
                  conflict: {
                    reason: "outline_node_conflict",
                    baseVersion: 1,
                    serverVersion: 2,
                    ancestorMarkdown: null,
                    serverMarkdown: "Server node",
                    localMarkdown: "Local node",
                    outline: {
                      documentId: DOC_CANON,
                      nodeId: NODE_ID,
                      kind: "field_diverged" as const,
                      fields: [{ field: "contentMarkdown" as const, baseValue: "", serverValue: "Server node", localValue: "Local node" }],
                      baseVersion: 1,
                      serverVersion: 2,
                      serverUpdatedAt: LATER_ISO,
                      serverNode,
                      baseContentMarkdown: "",
                      localContentMarkdown: "Local node",
                      serverContentMarkdown: "Server node",
                    },
                  },
                };
              }
              return { mutationId: m.mutationId, status: "redirected" as const, entityType: "document" as const, entityId: DOC_ID, canonicalEntityId: DOC_CANON, newVersion: 3, syncSeq: 20, entity: { ...canonDoc.data, version: 3 } };
            }),
            workspaceSchemaVersion: 1,
          }),
        ),
        checksums: () =>
          Promise.resolve({
            syncEpoch: "ep_bl",
            serverCurrentSeq: 20,
            stale: false,
            buckets: [
              { entityType: "space" as const, bucket: spcB.bucket, count: 1, hashHiSum: spcB.hashHi, hashLoSum: spcB.hashLo },
              { entityType: "document" as const, bucket: canonB.bucket, count: 1, hashHiSum: canonB.hashHi, hashLoSum: canonB.hashLo },
            ],
          }),
      },
    });
    await engine.start();
    try {
      // daily.append with placeholder DOC_ID redirected to canonical DOC_CANON while concurrent M2 edits checked
      const { record: d1 } = await engine.enqueueMutationWithProjection({
        op: { op: "daily.append", entityId: DOC_ID, date: "2026-12-20", nodeId: NODE_ID, input: { contentMarkdown: "Daily note", orderKey: "a1" } },
        projection: {
          puts: [
            makeDocEntity(DOC_ID, 0, 1, { kind: "outline", dailyDate: "2026-12-20", title: "2026-12-20" }),
            { key: `outline_node:${NODE_ID}`, entityType: "outline_node", entityId: NODE_ID, spaceId: SPC_ID, scopeRootType: "document", scopeRootId: DOC_ID, syncSeq: 0, version: null, updatedAt: NOW_ISO, data: { ...serverNode, documentId: DOC_ID, contentMarkdown: "Daily note", contentText: "Daily note" } },
          ],
        },
      });
      await outbox.updateMutation(d1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      const { record: d2 } = await engine.enqueueMutationWithProjection({
        op: { op: "outline.batch", entityId: DOC_CANON, operations: [{ op: "update", nodeId: NODE_ID, checked: true }] },
        projection: { puts: [{ key: `outline_node:${NODE_ID}`, entityType: "outline_node", entityId: NODE_ID, spaceId: SPC_ID, scopeRootType: "document", scopeRootId: DOC_CANON, syncSeq: 0, version: null, updatedAt: NOW_ISO, data: { ...serverNode, contentMarkdown: "Daily note", contentText: "Daily note", checked: true } }] },
      });
      await outbox.updateMutation(d1.mutationId, (r) => ({ ...r, status: "pending", nextRetryAt: 0 }));
      await outbox.updateMutation(d2.mutationId, (r) => ({ ...r, dependsOn: [], derivedFromMutationId: null, nextRetryAt: Date.now() + 60_000 }));
      await engine.syncNow();
      const repointedNode = await replica.getEntity<Record<string, unknown>>("outline_node", NODE_ID);
      expect(repointedNode?.scopeRootId).toBe(DOC_CANON);
      expect(repointedNode?.data.contentMarkdown).toBe("Daily note");
      expect(repointedNode?.data.checked).toBe(true);
      expect(readConfirmedBaselines(await replica.getMeta())[`document:${DOC_ID}`]).toBeUndefined();
      await outbox.runAtomicOutboxTx((tx) => tx.deleteMutation(d2.mutationId));

      // outline conflict records authoritative serverNode baseline
      mode = "outline_conflict";
      await engine.enqueueMutationWithProjection({
        op: { op: "outline.batch", entityId: DOC_CANON, operations: [{ op: "update", nodeId: NODE_ID, contentMarkdown: "Local node" }] },
        projection: { puts: [{ key: `outline_node:${NODE_ID}`, entityType: "outline_node", entityId: NODE_ID, spaceId: SPC_ID, scopeRootType: "document", scopeRootId: DOC_CANON, syncSeq: 0, version: null, updatedAt: LATER_ISO, data: { ...serverNode, contentMarkdown: "Local node", contentText: "Local node" } }] },
      });
      await engine.syncNow();
      expect((await replica.getEntity<Record<string, unknown>>("outline_node", NODE_ID))?.data.contentMarkdown).toBe("Server node");

      // redirected document drops old baseline key and tracks canonical entity
      mode = "redirect";
      await engine.enqueueMutationWithProjection({
        op: { op: "object.upsert", entityType: "document", entityId: DOC_ID, payload: { spaceId: SPC_ID, kind: "article", title: "Temp", contentMarkdown: "" } },
        projection: { puts: [makeDocEntity(DOC_ID, 0, 1, { title: "Temp" })] },
      });
      await engine.syncNow();
      expect(readConfirmedBaselines(await replica.getMeta())[`document:${DOC_ID}`]).toBeUndefined();
      expect((await replica.getEntity<Record<string, unknown>>("document", DOC_CANON))?.version).toBe(3);
    } finally {
      await engine.stop();
    }
  });

  test("marks canonical baseline absent when redirected document upsert resolves to a trashed canonical doc", async () => {
    const replica = new MemoryReplicaStore("ns_bl_redir_trashed");
    const outbox = new MemoryOutboxStore("ns_bl_redir_trashed");
    const canonDoc = makeDocEntity(DOC_CANON, 10, 1, { title: "Canonical", trashedAt: null });
    const spcB = computeSyncEntityChecksum(SPC_ID, 1);
    const canonB = computeSyncEntityChecksum(DOC_CANON, 10);
    await replica.applyEntriesMonotonic(
      [
        { key: `space:${SPC_ID}`, entityType: "space", entityId: SPC_ID, spaceId: SPC_ID, scopeRootType: "space", scopeRootId: SPC_ID, syncSeq: 1, version: null, updatedAt: NOW_ISO, data: { id: SPC_ID, name: "Main", slug: "main" } },
        canonDoc,
      ],
      [],
      { ...createInitialMeta(), lastSeq: 10, syncEpoch: "ep_redir", bootstrapComplete: true, bootstrapPhase: "ready", lastChecksumAt: Date.now() },
    );

    const engine = new SyncEngine({
      namespace: "ns_bl_redir_trashed",
      replicaStore: replica,
      outboxStore: outbox,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 3600_000,
      localDebounceMs: 0,
      transport: {
        ...makeTransport((req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_redir",
            serverCurrentSeq: 20,
            results: req.mutations.map((m) => ({
              mutationId: m.mutationId,
              status: "redirected" as const,
              entityType: "document" as const,
              entityId: DOC_ID,
              canonicalEntityId: DOC_CANON,
              newVersion: 2,
              syncSeq: 20,
              entity: { ...canonDoc.data, id: DOC_CANON, version: 2, trashedAt: LATER_ISO },
            })),
            workspaceSchemaVersion: 1,
          }),
        ),
        checksums: () =>
          Promise.resolve({
            syncEpoch: "ep_redir",
            serverCurrentSeq: 20,
            stale: false,
            buckets: [
              { entityType: "space" as const, bucket: spcB.bucket, count: 1, hashHiSum: spcB.hashHi, hashLoSum: spcB.hashLo },
              { entityType: "document" as const, bucket: canonB.bucket, count: 1, hashHiSum: canonB.hashHi, hashLoSum: canonB.hashLo },
            ],
          }),
      },
    });
    await engine.start();
    try {
      const { record: upsertRec } = await engine.enqueueMutationWithProjection({
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: DOC_ID,
          payload: { spaceId: SPC_ID, kind: "article", title: "Temp", contentMarkdown: "" },
        },
        projection: { puts: [makeDocEntity(DOC_ID, 0, 1, { title: "Temp" })] },
      });
      await outbox.updateMutation(upsertRec.mutationId, (r) => ({ ...r, status: "in_flight" }));
      const { record: followUp } = await engine.enqueueMutationWithProjection({
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: DOC_CANON,
          patch: { title: "Stale patch after redirected trash" },
        },
        projection: { puts: [makeDocEntity(DOC_CANON, 10, 1, { title: "Stale patch after redirected trash" })] },
      });
      await outbox.updateMutation(upsertRec.mutationId, (r) => ({ ...r, status: "pending", nextRetryAt: 0 }));
      await outbox.updateMutation(followUp.mutationId, (r) => ({
        ...r,
        dependsOn: [],
        derivedFromMutationId: null,
        nextRetryAt: Date.now() + 60_000,
      }));

      await engine.syncNow();

      const baselines = readConfirmedBaselines(await replica.getMeta());
      expect(baselines[`document:${DOC_ID}`]).toBeUndefined();
      expect(baselines[`document:${DOC_CANON}`]).toEqual({ kind: "absent" });
      expect(await replica.getEntity("document", DOC_CANON)).toBeNull();
    } finally {
      await engine.stop();
    }
  });

  test("reconciles rejected trashed doc, restored doc, assignedFields, and outline delete baseline advance", async () => {
    const replica = new MemoryReplicaStore("ns_bl_push_extra");
    const outbox = new MemoryOutboxStore("ns_bl_push_extra");
    const docBase = makeDocEntity(DOC_ID, 5, 1, { title: "Orig", trashedAt: null });
    const nodeBase: StoredSyncEntity = {
      key: `outline_node:${NODE_ID}`,
      entityType: "outline_node",
      entityId: NODE_ID,
      spaceId: SPC_ID,
      scopeRootType: "document",
      scopeRootId: DOC_ID,
      syncSeq: 6,
      version: null,
      updatedAt: NOW_ISO,
      data: { id: NODE_ID, documentId: DOC_ID, parentNodeId: null, orderKey: "a0", contentMarkdown: "Keep", contentText: "Keep", checked: false, collapsed: false, authorType: "human", authorId: null, sourceBindingId: null, createdAt: NOW_ISO, updatedAt: NOW_ISO, deletedAt: null },
    };
    const spcB = computeSyncEntityChecksum(SPC_ID, 1);
    const docB = computeSyncEntityChecksum(DOC_ID, 5);
    await replica.applyEntriesMonotonic(
      [
        { key: `space:${SPC_ID}`, entityType: "space", entityId: SPC_ID, spaceId: SPC_ID, scopeRootType: "space", scopeRootId: SPC_ID, syncSeq: 1, version: null, updatedAt: NOW_ISO, data: { id: SPC_ID, name: "Main", slug: "main" } },
        docBase,
        nodeBase,
      ],
      [],
      { ...createInitialMeta(), lastSeq: 6, syncEpoch: "ep_bl", bootstrapComplete: true, bootstrapPhase: "ready", lastChecksumAt: Date.now() },
    );

    let mode: "reject_trashed" | "assigned" | "outline_delete" | "restore" = "reject_trashed";
    let checksumCalls = 0;
    const engine = new SyncEngine({
      namespace: "ns_bl_push_extra",
      replicaStore: replica,
      outboxStore: outbox,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 3600_000,
      localDebounceMs: 0,
      transport: {
        ...makeTransport((req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_bl",
            serverCurrentSeq: 30,
            results: req.mutations.map((m) => {
              if (mode === "reject_trashed") {
                return { mutationId: m.mutationId, status: "rejected" as const, errorCode: "FORBIDDEN", errorMessage: "trashed", entityType: "document" as const, entityId: DOC_ID };
              }
              if (mode === "assigned") {
                return { mutationId: m.mutationId, status: "applied" as const, entityType: "document" as const, entityId: DOC_ID, newVersion: 2, syncSeq: 30, assignedFields: { title: "Server Assigned" } };
              }
              if (mode === "outline_delete") {
                return { mutationId: m.mutationId, status: "applied" as const, entityType: "document" as const, entityId: DOC_ID, newVersion: 3, syncSeq: 30 };
              }
              return { mutationId: m.mutationId, status: "applied" as const, entityType: "document" as const, entityId: DOC_ID, newVersion: 4, syncSeq: 30, entity: { ...docBase.data, trashedAt: null, version: 4 } };
            }),
            workspaceSchemaVersion: 1,
          }),
        ),
        checksums: () => {
          checksumCalls += 1;
          return Promise.resolve({
            syncEpoch: "ep_bl",
            serverCurrentSeq: 30,
            stale: false,
            buckets: [
              { entityType: "space" as const, bucket: spcB.bucket, count: 1, hashHiSum: spcB.hashHi, hashLoSum: spcB.hashLo },
              { entityType: "document" as const, bucket: docB.bucket, count: 1, hashHiSum: docB.hashHi, hashLoSum: docB.hashLo },
            ],
          });
        },
      },
    });
    await engine.start();
    try {
      // 1) rejected mutation rolls back optimistic edit to confirmed baseline and marks checksum repair needed
      await engine.enqueueMutationWithProjection({
        op: { op: "object.patch", entityType: "document", entityId: DOC_ID, expectedVersion: 1, patch: { title: "Try Edit" } },
        projection: { puts: [makeDocEntity(DOC_ID, 0, 1, { title: "Try Edit" })] },
      });
      await engine.syncNow();
      expect((await replica.getEntity<Record<string, unknown>>("document", DOC_ID))?.data.title).toBe("Orig");
      expect(checksumCalls).toBe(1);

      // 2) applied with assignedFields advances baseline for concurrent pending M2
      await replica.applyEntriesMonotonic([{ ...docBase, syncSeq: 0 }]);
      mode = "assigned";
      const { record: a1 } = await engine.enqueueMutationWithProjection({
        op: { op: "object.patch", entityType: "document", entityId: DOC_ID, expectedVersion: 1, patch: { title: "Opt" } },
        projection: { puts: [makeDocEntity(DOC_ID, 0, 1, { title: "Opt" })] },
      });
      await outbox.updateMutation(a1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      const { record: a2 } = await engine.enqueueMutationWithProjection({
        op: { op: "object.patch", entityType: "document", entityId: DOC_ID, expectedVersion: 1, patch: { pinned: true } },
        projection: { puts: [makeDocEntity(DOC_ID, 0, 1, { title: "Opt", pinned: true })] },
      });
      await outbox.updateMutation(a1.mutationId, (r) => ({ ...r, status: "pending", nextRetryAt: 0 }));
      await outbox.updateMutation(a2.mutationId, (r) => ({ ...r, dependsOn: [], derivedFromMutationId: null, nextRetryAt: Date.now() + 60_000 }));
      await engine.syncNow();
      const afterAssigned = await replica.getEntity<Record<string, unknown>>("document", DOC_ID);
      expect(afterAssigned?.data.title).toBe("Server Assigned");
      expect(afterAssigned?.data.pinned).toBe(true);
      await outbox.runAtomicOutboxTx((tx) => tx.deleteMutation(a2.mutationId));

      // 3) outline.batch delete advances baseline to absent while concurrent update stays null (does not resurrect deleted node)
      mode = "outline_delete";
      const { record: oDel } = await engine.enqueueMutationWithProjection({
        op: { op: "outline.batch", entityId: DOC_ID, operations: [{ op: "delete", nodeId: NODE_ID }] },
        projection: { deletes: [{ entityType: "outline_node", entityId: NODE_ID }] },
      });
      await outbox.updateMutation(oDel.mutationId, (r) => ({ ...r, status: "in_flight" }));
      const { record: oUpd } = await engine.enqueueMutationWithProjection({
        op: { op: "outline.batch", entityId: DOC_ID, operations: [{ op: "update", nodeId: NODE_ID, checked: true }] },
        projection: { puts: [] },
      });
      await outbox.updateMutation(oDel.mutationId, (r) => ({ ...r, status: "pending", nextRetryAt: 0 }));
      await outbox.updateMutation(oUpd.mutationId, (r) => ({ ...r, dependsOn: [], derivedFromMutationId: null, nextRetryAt: Date.now() + 60_000 }));
      await engine.syncNow();
      expect(await replica.getEntity("outline_node", NODE_ID)).toBeNull();
      await outbox.runAtomicOutboxTx((tx) => tx.deleteMutation(oUpd.mutationId));

      // 4) restore lifecycle with trashedAt:null keeps document present (not treated as delete)
      mode = "restore";
      await engine.enqueueMutationWithProjection({
        op: { op: "object.lifecycle", entityType: "document", entityId: DOC_ID, transition: "restore", expectedVersion: 2 },
        projection: { puts: [makeDocEntity(DOC_ID, 0, 2, { trashedAt: null })] },
      });
      await engine.syncNow();
      expect((await replica.getEntity<Record<string, unknown>>("document", DOC_ID))?.version).toBe(4);
    } finally {
      await engine.stop();
    }
  });

  test("stale baseline never overwrites newer replica and non-zero syncSeq writes exactly once", async () => {
    const replica = new MemoryReplicaStore("ns_bl_monotonic");
    const outbox = new MemoryOutboxStore("ns_bl_monotonic");
    const deltas: SyncReplicaDeltaEvent[] = [];
    const ctx = createEngineContext(
      {
        namespace: "ns_bl_monotonic",
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport(() => Promise.reject(new Error("unused"))),
      },
      new EngineTimerController(),
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(),
        getLocalDraftCompatibilityInfos: () => [],
        onReplicaDelta: (d) => deltas.push(d),
      },
    );

    const newerDoc = makeDocEntity(DOC_ID, 10, 2, { title: "Newer Server V2" });
    await replica.applyEntriesMonotonic([newerDoc], [], { ...createInitialMeta(), lastSeq: 10 });

    let applyCalls = 0;
    const origApply = replica.applyEntriesMonotonic.bind(replica);
    replica.applyEntriesMonotonic = async (entries, deletes, meta) => {
      applyCalls += 1;
      return origApply(entries, deletes, meta);
    };

    // Stale lower syncSeq + lower version -> 0 writes, replica & search untouched
    const staleLower = await reconcileEntityProjectionsFromBaselines(
      ctx,
      [{ entityType: "document", entityId: DOC_ID }],
      {
        nowIso: LATER_ISO,
        baselineUpdates: new Map([
          [`document:${DOC_ID}`, { kind: "present", entity: makeDocEntity(DOC_ID, 5, 1, { title: "Stale V1" }) }],
        ]),
      },
    );
    expect(applyCalls).toBe(0);
    expect(staleLower.searchUpsertDocs).toEqual([]);
    expect(deltas).toEqual([]);
    expect((await replica.getEntity<Record<string, unknown>>("document", DOC_ID))?.data.title).toBe("Newer Server V2");
    expect(readConfirmedBaselines(await replica.getMeta())[`document:${DOC_ID}`]).toBeUndefined();

    // Stale lower syncSeq at same version -> 0 writes
    await reconcileEntityProjectionsFromBaselines(
      ctx,
      [{ entityType: "document", entityId: DOC_ID }],
      {
        nowIso: LATER_ISO,
        baselineUpdates: new Map([
          [`document:${DOC_ID}`, { kind: "present", entity: makeDocEntity(DOC_ID, 6, 2, { title: "Stale Same V2" }) }],
        ]),
      },
    );
    expect(applyCalls).toBe(0);
    expect((await replica.getEntity<Record<string, unknown>>("document", DOC_ID))?.data.title).toBe("Newer Server V2");

    // Stale syncSeq=0 with lower version -> 0 writes
    await reconcileEntityProjectionsFromBaselines(
      ctx,
      [{ entityType: "document", entityId: DOC_ID }],
      {
        nowIso: LATER_ISO,
        baselineUpdates: new Map([
          [`document:${DOC_ID}`, { kind: "present", entity: makeDocEntity(DOC_ID, 0, 1, { title: "Stale Zero V1" }) }],
        ]),
      },
    );
    expect(applyCalls).toBe(0);
    expect((await replica.getEntity<Record<string, unknown>>("document", DOC_ID))?.data.title).toBe("Newer Server V2");

    // Newer non-zero syncSeq -> EXACTLY 1 write call (not double-write!)
    const freshV3 = makeDocEntity(DOC_ID, 12, 3, { title: "Fresh V3" });
    await reconcileEntityProjectionsFromBaselines(
      ctx,
      [{ entityType: "document", entityId: DOC_ID }],
      {
        nowIso: LATER_ISO,
        baselineUpdates: new Map([[`document:${DOC_ID}`, { kind: "present", entity: freshV3 }]]),
      },
    );
    expect(applyCalls).toBe(1);
    expect((await replica.getEntity<Record<string, unknown>>("document", DOC_ID))?.data.title).toBe("Fresh V3");
    expect((await replica.getEntity<Record<string, unknown>>("document", DOC_ID))?.syncSeq).toBe(12);

    // Same seq & version authoritative rollback (e.g. optimistic edit discarded) -> EXACTLY 1 write call
    await origApply([makeDocEntity(DOC_ID, 12, 3, { title: "Optimistic Local V3" })]);
    applyCalls = 0;
    await reconcileEntityProjectionsFromBaselines(
      ctx,
      [{ entityType: "document", entityId: DOC_ID }],
      {
        nowIso: LATER_ISO,
        baselineUpdates: new Map([[`document:${DOC_ID}`, { kind: "present", entity: freshV3 }]]),
      },
    );
    expect(applyCalls).toBe(1);
    expect((await replica.getEntity<Record<string, unknown>>("document", DOC_ID))?.data.title).toBe("Fresh V3");
    replica.applyEntriesMonotonic = origApply;
  });

  test("resolveConflictAcceptServer with stale conflict snapshot does not roll back a newer pulled replica", async () => {
    const replica = new MemoryReplicaStore("ns_bl_accept_stale");
    const outbox = new MemoryOutboxStore("ns_bl_accept_stale");
    const pulledDoc = makeDocEntity(DOC_ID, 15, 3, { title: "Pulled V3", contentMarkdown: "v3 body" });
    const spcB = computeSyncEntityChecksum(SPC_ID, 1);
    const docB = computeSyncEntityChecksum(DOC_ID, 15);
    await replica.applyEntriesMonotonic(
      [
        {
          key: `space:${SPC_ID}`,
          entityType: "space",
          entityId: SPC_ID,
          spaceId: SPC_ID,
          scopeRootType: "space",
          scopeRootId: SPC_ID,
          syncSeq: 1,
          version: null,
          updatedAt: NOW_ISO,
          data: { id: SPC_ID, name: "Main", slug: "main" },
        },
        pulledDoc,
      ],
      [],
      { ...createInitialMeta(), lastSeq: 15, syncEpoch: "ep_bl", bootstrapComplete: true, bootstrapPhase: "ready", lastChecksumAt: Date.now() },
    );
    await outbox.runAtomicOutboxTx(async (tx) => {
      await tx.putMutation({
        mutationId: "mut_stale_conflict",
        clientId: "cli_1",
        clientSeq: 1,
        partitionKey: `doc:${DOC_ID}`,
        dependsOn: [],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: DOC_ID,
          expectedVersion: 1,
          patch: { title: "Old Local" },
        },
        status: "conflict",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
        conflictDetail: {
          entityId: DOC_ID,
          reason: "metadata_version_conflict",
          baseVersion: 1,
          serverVersion: 2,
          serverSyncSeq: 8,
          serverEntity: makeDocEntity(DOC_ID, 8, 2, { title: "Stale Conflict V2", contentMarkdown: "v2 body" }).data,
          localContentMarkdown: "local body",
          serverContentMarkdown: "v2 body",
          detectedAt: NOW_ISO,
        },
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
      });
    });

    const engine = new SyncEngine({
      namespace: "ns_bl_accept_stale",
      replicaStore: replica,
      outboxStore: outbox,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 3600_000,
      transport: {
        ...makeTransport(() => Promise.reject(new Error("unused"))),
        checksums: () =>
          Promise.resolve({
            syncEpoch: "ep_bl",
            serverCurrentSeq: 15,
            stale: false,
            buckets: [
              { entityType: "space" as const, bucket: spcB.bucket, count: 1, hashHiSum: spcB.hashHi, hashLoSum: spcB.hashLo },
              { entityType: "document" as const, bucket: docB.bucket, count: 1, hashHiSum: docB.hashHi, hashLoSum: docB.hashLo },
            ],
          }),
      },
    });
    await engine.start();
    try {
      await engine.resolveConflictAcceptServer("mut_stale_conflict");
      const current = await replica.getEntity<Record<string, unknown>>("document", DOC_ID);
      expect(current?.version).toBe(3);
      expect(current?.syncSeq).toBe(15);
      expect(current?.data.title).toBe("Pulled V3");
    } finally {
      await engine.stop();
    }
  });

  test("reverts push error without incrementing retryCount when offline mid-flight or token revoked and clears searchIndex only when needed on permanent 400 rejection", async () => {
    const replica = new MemoryReplicaStore("ns_bl_push_err_guards");
    const outbox = new MemoryOutboxStore("ns_bl_push_err_guards");
    const removedDocIds: string[] = [];
    const upsertedDocIds: string[] = [];
    let removeCalls = 0;
    let upsertCalls = 0;
    const searchIndex = {
      upsertDocument: (doc: { readonly id: string }) => {
        upsertedDocIds.push(doc.id);
        return Promise.resolve();
      },
      upsertDocuments: (docs: readonly { readonly id: string }[]) => {
        upsertCalls += 1;
        for (const doc of docs) upsertedDocIds.push(doc.id);
        return Promise.resolve();
      },
      removeDocument: (id: string) => {
        removedDocIds.push(id);
        return Promise.resolve();
      },
      removeDocuments: (ids: readonly string[]) => {
        removeCalls += 1;
        removedDocIds.push(...ids);
        return Promise.resolve();
      },
      search: () => Promise.resolve([]),
      clear: () => Promise.resolve(),
      replaceAll: () => Promise.resolve(),
      getStats: () => Promise.resolve({ docCount: 0, estimatedBytes: 0 }),
    };
    await replica.putMeta({
      ...createInitialMeta(),
      syncEpoch: "ep_bl",
      lastSeq: 5,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      lastChecksumAt: Date.now(),
    });
    const tempDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5P99");
    let mode: "offline_err" | "token_revoked" | "perm_400" = "offline_err";
    const engine = new SyncEngine({
      namespace: "ns_bl_push_err_guards",
      replicaStore: replica,
      outboxStore: outbox,
      searchIndex,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 3600_000,
      localDebounceMs: 0,
      transport: makeTransport(() => {
        if (mode === "offline_err") {
          engine.setOnline(false);
          return Promise.reject(new Error("socket closed during offline transition"));
        }
        if (mode === "token_revoked") {
          return Promise.reject(
            Object.assign(new Error("revoked"), { code: "TOKEN_REVOKED", status: 401 }),
          );
        }
        return Promise.reject(
          Object.assign(new Error("invalid batch"), { code: "VALIDATION_ERROR", status: 400 }),
        );
      }),
    });
    await engine.start();
    try {
      const { record } = await engine.enqueueMutationWithProjection({
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: tempDocId,
          payload: { spaceId: SPC_ID, kind: "article", title: "Temp", contentMarkdown: "body" },
        },
        projection: { puts: [makeDocEntity(tempDocId, 0, 1, { title: "Temp" })] },
      });
      await engine.syncNow().catch(() => undefined);
      expect((await outbox.getMutation(record.mutationId))?.retryCount).toBe(0);
      expect((await outbox.getMutation(record.mutationId))?.status).toBe("pending");

      mode = "perm_400";
      engine.setOnline(true);
      await engine.syncNow();
      expect((await outbox.listDeadLetters()).map((d) => d.mutationId)).toEqual([record.mutationId]);
      expect(removeCalls).toBe(1);
      expect(upsertCalls).toBe(0);
      expect(removedDocIds).toContain(tempDocId);
      expect(await replica.getEntity("document", tempDocId)).toBeNull();

      // Non-document task rejection produces empty searchDeleteDocIds -> must not call removeDocuments again
      const taskRec = await engine.enqueueMutation({
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5P88"),
        patch: { title: "Bad task" },
      });
      await engine.syncNow();
      expect((await outbox.listDeadLetters()).map((d) => d.mutationId)).toContain(taskRec.mutationId);
      expect(removeCalls).toBe(1);
      expect(upsertCalls).toBe(0);

      // TOKEN_REVOKED aborts push cycle and reverts without incrementing retryCount
      mode = "token_revoked";
      const revokedRec = await engine.enqueueMutation({
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5P89"),
        patch: { title: "Keep pending" },
      });
      await engine.syncNow().catch(() => undefined);
      expect(engine.getState().lastError).toBe("revoked");
      expect((await outbox.getMutation(revokedRec.mutationId))?.retryCount).toBe(0);
      expect((await outbox.getMutation(revokedRec.mutationId))?.status).toBe("pending");
    } finally {
      await engine.stop();
    }
  });
});
