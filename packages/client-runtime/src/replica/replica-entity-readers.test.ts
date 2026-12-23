import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asObjectId,
  asProjectId,
  asSpaceId,
  asWorkflowStateId,
  asWorkspaceId,
  type AttachmentId,
  type AttachmentRecord,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type EntityTagRecord,
  type ObjectBlobRecord,
  type ProjectRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { MemoryReplicaStore } from "@inkade/sync-engine";
import { FIXED_TEST_ISO, makeTestDocument, makeTestProject } from "../test-helpers/index.ts";
import {
  readReplicaAttachments,
  readReplicaEntityComments,
  readReplicaEntityLinks,
  readReplicaEntityTags,
  readReplicaObjectBlobs,
  readReplicaProjects,
  readReplicaPropertySchemas,
  readReplicaWorkflowStates,
} from "./replica-entity-readers.ts";
import { buildReplicaEntityRecord } from "./replica-readers.ts";

const WS_ID = asWorkspaceId("ws_ent_readers");
const SPC_A = asSpaceId("spc_ent_a");
const SPC_B = asSpaceId("spc_ent_b");

function makeComment(id: string, overrides: Partial<EntityCommentRecord> = {}): EntityCommentRecord {
  return {
    id: asEntityCommentId(id),
    workspaceId: WS_ID,
    spaceId: SPC_A,
    targetType: "document",
    targetId: "doc_t1",
    parentId: null,
    anchorKind: "entity",
    color: "amber",
    anchor: null,
    bodyMarkdown: `Body ${id}`,
    status: "open",
    trustTier: "owner_authored",
    authorType: "human",
    authorId: "usr_1",
    authorName: "User",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
    deletedAt: null,
    ...overrides,
  };
}

function makeLink(id: string, overrides: Partial<EntityLinkRecord> = {}): EntityLinkRecord {
  return {
    id: asLinkId(id),
    workspaceId: WS_ID,
    srcType: "document",
    srcId: "doc_1",
    srcSpaceId: SPC_A,
    dstType: "task",
    dstId: "tsk_1",
    dstSpaceId: SPC_A,
    dstUnresolvedKey: null,
    relationKind: "relates_to",
    anchor: null,
    reanchorStatus: "anchored",
    version: 1,
    createdAt: FIXED_TEST_ISO,
    updatedAt: "2026-12-05T00:00:00.000Z",
    ...overrides,
  };
}

function makeObjectBlob(id: string, overrides: Partial<ObjectBlobRecord> = {}): ObjectBlobRecord {
  return {
    id: asEntityAttachmentId(id),
    workspaceId: WS_ID,
    spaceId: SPC_A,
    objectType: "document",
    objectId: asObjectId("doc_1"),
    blobId: asAttachmentId("att_1"),
    role: "inline",
    source: "explicit",
    sourceRefId: "",
    createdAt: "2026-12-05T00:00:00.000Z",
    deletedAt: null,
    ...overrides,
  };
}

function makeAttachmentMeta(id: string, createdAt = "2026-12-05T00:00:00.000Z"): AttachmentRecord {
  return {
    id: asAttachmentId(id),
    workspaceId: WS_ID,
    mimeType: "image/png",
    byteSize: 128,
    sha256: "a".repeat(64),
    storageKey: `att/${id}`,
    filename: `${id}.png`,
    createdAt,
    extractedText: null,
    extractionStatus: "none",
    uploadedByActorKey: null,
    draftLeaseExpiresAt: null,
    deletedAt: null,
  };
}

describe("replica-entity-readers unit boundaries", () => {
  test("readReplicaEntityComments filters, sorts DESC/id ASC, and paginates accurately", async () => {
    const store = new MemoryReplicaStore("rep_ent_comments");
    const cDeleted = makeComment("cmt_del", { deletedAt: FIXED_TEST_ISO });
    const cResolved = makeComment("cmt_res", {
      status: "resolved",
      color: "sky",
      anchorKind: "text_quote",
      anchor: { quote: "AnchorNeedle", prefixContext: "", suffixContext: "" },
      createdAt: "2026-12-09T00:00:00.000Z",
    });
    const cTieB = makeComment("cmt_b", {
      spaceId: SPC_B,
      targetType: "task",
      targetId: "tsk_9",
      createdAt: "2026-12-07T00:00:00.000Z",
    });
    const cTieA = makeComment("cmt_a", {
      bodyMarkdown: "Matches body needle",
      createdAt: "2026-12-07T00:00:00.000Z",
    });

    await store.applyEntriesMonotonic(
      [cDeleted, cResolved, cTieB, cTieA].map((c) =>
        buildReplicaEntityRecord("entity_comment", c.id, c, {
          spaceId: c.spaceId,
          scopeRootType: c.targetType === "task" ? "task" : "document",
          scopeRootId: c.targetId,
          updatedAt: c.updatedAt,
        }),
      ),
    );

    // Status "all" returns both open & resolved (excluding deleted), sorted createdAt DESC, id ASC
    expect((await readReplicaEntityComments(store, { status: "all" })).map((c) => c.id)).toEqual([
      cResolved.id,
      cTieA.id,
      cTieB.id,
    ]);
    expect((await readReplicaEntityComments(store, { status: "open" })).map((c) => c.id)).toEqual([
      cTieA.id,
      cTieB.id,
    ]);
    expect(
      (await readReplicaEntityComments(store, { spaceId: SPC_B, targetType: "task", targetId: "tsk_9" })).map(
        (c) => c.id,
      ),
    ).toEqual([cTieB.id]);
    expect(
      (await readReplicaEntityComments(store, { anchorKind: "text_quote", color: "sky" })).map((c) => c.id),
    ).toEqual([cResolved.id]);
    expect((await readReplicaEntityComments(store, { query: "AnchorNeedle" })).map((c) => c.id)).toEqual([
      cResolved.id,
    ]);
    expect((await readReplicaEntityComments(store, { query: "body needle" })).map((c) => c.id)).toEqual([
      cTieA.id,
    ]);
    expect((await readReplicaEntityComments(store, { query: "   " })).length).toBe(3);

    // Pagination & limit=0
    expect(await readReplicaEntityComments(store, { limit: 0 })).toEqual([]);
    expect((await readReplicaEntityComments(store, { offset: 1, limit: 1 })).map((c) => c.id)).toEqual([
      cTieA.id,
    ]);
    expect((await readReplicaEntityComments(store, { offset: -5, limit: 1 })).map((c) => c.id)).toEqual([
      cResolved.id,
    ]);

    const docT1 = makeTestDocument({ id: asDocumentId("doc_t1"), spaceId: SPC_A, title: "Target Doc Title" });
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", docT1.id, docT1, {
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: docT1.id,
        updatedAt: docT1.updatedAt,
      }),
    ]);
    const withTitles = await readReplicaEntityComments(store, { status: "all" });
    expect(withTitles.find((c) => c.id === cResolved.id)?.targetTitle).toBe("Target Doc Title");
    expect(withTitles.find((c) => c.id === cTieB.id)?.targetTitle).toBeUndefined();
  });

  test("readReplicaProjects and readReplicaWorkflowStates filter and tie-break sort properly", async () => {
    const store = new MemoryReplicaStore("rep_ent_prj_wst");
    const pArchived: ProjectRecord = makeTestProject({
      id: asProjectId("prj_archived"),
      spaceId: SPC_A,
      archivedAt: FIXED_TEST_ISO,
      sortOrder: 0,
      status: "completed",
    });
    const pTieB: ProjectRecord = makeTestProject({
      id: asProjectId("prj_b"),
      spaceId: SPC_A,
      sortOrder: 1,
      status: "in_progress",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    const pTieA: ProjectRecord = makeTestProject({
      id: asProjectId("prj_a"),
      spaceId: SPC_A,
      sortOrder: 1,
      status: "in_progress",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    const pOtherSpace: ProjectRecord = makeTestProject({
      id: asProjectId("prj_other"),
      spaceId: SPC_B,
      sortOrder: 2,
      status: "planned",
    });

    const w2: WorkflowStateRecord = {
      id: asWorkflowStateId("wst_b"),
      workspaceId: WS_ID,
      scopeType: "space",
      scopeId: SPC_A,
      name: "Review",
      category: "started",
      color: "blue",
      position: 1,
      isDefault: false,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const w1: WorkflowStateRecord = { ...w2, id: asWorkflowStateId("wst_a") };
    const wWs: WorkflowStateRecord = {
      ...w2,
      id: asWorkflowStateId("wst_ws"),
      scopeType: "workspace",
      scopeId: null,
      position: 0,
    };

    await store.applyEntriesMonotonic([
      ...[pArchived, pTieB, pTieA, pOtherSpace].map((p) =>
        buildReplicaEntityRecord("project", p.id, p, {
          spaceId: p.spaceId,
          scopeRootType: "project",
          scopeRootId: p.id,
          updatedAt: p.updatedAt,
        }),
      ),
      ...[w2, w1, wWs].map((w) =>
        buildReplicaEntityRecord("workflow_state", w.id, w, {
          scopeRootType: "workspace",
          scopeRootId: WS_ID,
          updatedAt: w.updatedAt,
        }),
      ),
    ]);

    expect((await readReplicaProjects(store, { spaceId: SPC_A })).map((p) => p.id)).toEqual([
      pTieA.id,
      pTieB.id,
    ]);
    expect(
      (await readReplicaProjects(store, { includeArchived: true, status: "completed" })).map((p) => p.id),
    ).toEqual([pArchived.id]);

    expect((await readReplicaWorkflowStates(store)).map((w) => w.id)).toEqual([wWs.id, w1.id, w2.id]);
    expect(
      (await readReplicaWorkflowStates(store, { scopeType: "space", scopeId: SPC_A })).map((w) => w.id),
    ).toEqual([w1.id, w2.id]);
  });

  test("readReplicaEntityLinks, readReplicaObjectBlobs, readReplicaAttachments, and readReplicaPropertySchemas", async () => {
    const store = new MemoryReplicaStore("rep_ent_links_blobs");

    const l1 = makeLink("lnk_a", { updatedAt: "2026-12-08T00:00:00.000Z" });
    const l2 = makeLink("lnk_b", {
      srcType: "task",
      srcId: "tsk_9",
      dstType: "document",
      dstId: "doc_9",
      relationKind: "blocks",
      updatedAt: "2026-12-08T00:00:00.000Z",
    });

    const b1 = makeObjectBlob("eatt_1", {
      objectType: "document",
      objectId: asObjectId("doc_1"),
      blobId: asAttachmentId("att_bound_1"),
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    const bDup = makeObjectBlob("eatt_2", {
      objectType: "document",
      objectId: asObjectId("doc_1"),
      blobId: asAttachmentId("att_bound_1"),
      createdAt: "2026-12-02T00:00:00.000Z",
    });
    const bFallbackBound = makeObjectBlob("eatt_3", {
      objectType: "document",
      objectId: asObjectId("doc_1"),
      blobId: asAttachmentId("att_fb_only"),
      createdAt: "2026-12-03T00:00:00.000Z",
    });
    const bDeleted = makeObjectBlob("eatt_del", {
      objectType: "document",
      objectId: asObjectId("doc_1"),
      blobId: asAttachmentId("att_deleted_bind"),
      deletedAt: FIXED_TEST_ISO,
    });

    const metaBound = makeAttachmentMeta("att_bound_1", "2026-12-05T00:00:00.000Z");
    const metaOrphan = makeAttachmentMeta("att_orphan_1", "2026-12-06T00:00:00.000Z");
    const fallbackById = new Map<AttachmentId, AttachmentRecord>([
      [asAttachmentId("att_fb_only"), makeAttachmentMeta("att_fb_only", "2026-12-07T00:00:00.000Z")],
      [asAttachmentId("att_bound_1"), makeAttachmentMeta("att_bound_1", "1999-01-01T00:00:00.000Z")],
    ]);

    const schema1: EntityPropertySchema = {
      id: asEntityPropertySchemaId("eps_b"),
      workspaceId: WS_ID,
      spaceId: SPC_A,
      entityType: "document",
      scopeType: "space",
      scopeId: SPC_A,
      fields: [],
      schemaVersion: 1,
      updatedAt: FIXED_TEST_ISO,
    };
    const schema2: EntityPropertySchema = {
      ...schema1,
      id: asEntityPropertySchemaId("eps_a"),
      entityType: "task",
      scopeType: "workspace",
      scopeId: null,
    };

    await store.applyEntriesMonotonic([
      ...[l1, l2].map((l) =>
        buildReplicaEntityRecord("entity_link", l.id, l, {
          spaceId: l.srcSpaceId,
          scopeRootType: l.srcType === "task" ? "task" : "document",
          scopeRootId: l.srcId,
          updatedAt: l.updatedAt,
        }),
      ),
      ...[b1, bDup, bFallbackBound, bDeleted].map((b) =>
        buildReplicaEntityRecord("object_blob", b.id, b, {
          spaceId: b.spaceId,
          scopeRootType: "document",
          scopeRootId: b.objectId,
          updatedAt: b.createdAt,
        }),
      ),
      ...[metaBound, metaOrphan].map((m) =>
        buildReplicaEntityRecord("attachment_meta", m.id, m, {
          scopeRootType: "attachment_meta",
          scopeRootId: m.id,
          updatedAt: m.createdAt,
        }),
      ),
      ...[schema1, schema2].map((s) =>
        buildReplicaEntityRecord("entity_property_schema", s.id, s, {
          spaceId: s.spaceId,
          scopeRootType: "workspace",
          scopeRootId: WS_ID,
          updatedAt: s.updatedAt,
        }),
      ),
    ]);

    expect((await readReplicaEntityLinks(store)).map((l) => l.id)).toEqual([l1.id, l2.id]);
    expect(
      (
        await readReplicaEntityLinks(store, {
          srcType: "task",
          srcId: "tsk_9",
          dstType: "document",
          dstId: "doc_9",
          relationKind: "blocks",
        })
      ).map((l) => l.id),
    ).toEqual([l2.id]);

    expect(
      (await readReplicaObjectBlobs(store, { objectType: "document", objectId: "doc_1" })).map(
        (b) => b.id,
      ),
    ).toEqual([b1.id, bDup.id, bFallbackBound.id]);
    expect(
      (await readReplicaObjectBlobs(store, { blobId: asAttachmentId("att_fb_only") })).map((b) => b.id),
    ).toEqual([bFallbackBound.id]);

    // Entity-bound attachments deduplicate seenIds and merge fallbackById without overwriting replica meta
    const docAttachments = await readReplicaAttachments(
      store,
      { entityType: "document", entityId: "doc_1" },
      fallbackById,
    );
    expect(docAttachments.map((a) => `${a.id}:${a.createdAt}`)).toEqual([
      "att_bound_1:2026-12-05T00:00:00.000Z",
      "att_fb_only:2026-12-07T00:00:00.000Z",
    ]);

    // Partial filter (only entityType, missing entityId) falls through to full/orphan scan
    expect(
      (await readReplicaAttachments(store, { entityType: "document", orphanOnly: true }, fallbackById)).map(
        (a) => a.id,
      ),
    ).toEqual([asAttachmentId("att_orphan_1")]);
    expect((await readReplicaAttachments(store, {}, fallbackById)).map((a) => a.id)).toEqual([
      asAttachmentId("att_fb_only"),
      asAttachmentId("att_orphan_1"),
      asAttachmentId("att_bound_1"),
    ]);

    expect((await readReplicaPropertySchemas(store)).map((s) => s.id)).toEqual([schema2.id, schema1.id]);
    expect(
      (
        await readReplicaPropertySchemas(store, {
          entityType: "document",
          scopeType: "space",
          scopeId: SPC_A,
        })
      ).map((s) => s.id),
    ).toEqual([schema1.id]);
  });

  test("readReplicaEntityTags filters by entityType/entityId/spaceId/tagKey, excludes deleted, and sorts deterministically", async () => {
    const store = new MemoryReplicaStore("rep_ent_tags");
    const makeTag = (id: string, overrides: Partial<EntityTagRecord> = {}): EntityTagRecord => ({
      id: asEntityTagId(id),
      workspaceId: WS_ID,
      spaceId: SPC_A,
      entityType: "document",
      entityId: "doc_tag_1",
      tagKey: "beta",
      createdAt: FIXED_TEST_ISO,
      deletedAt: null,
      ...overrides,
    });
    const tBeta = makeTag("etg_b", { tagKey: "beta" });
    const tAlpha = makeTag("etg_a", { tagKey: "alpha" });
    const tAlpha2 = makeTag("etg_a2", { tagKey: "alpha" });
    const tDeleted = makeTag("etg_del", { tagKey: "gone", deletedAt: FIXED_TEST_ISO });
    const tOtherEntity = makeTag("etg_other", {
      spaceId: SPC_B,
      entityType: "task",
      entityId: "tsk_tag_1",
      tagKey: "alpha",
    });

    await store.applyEntriesMonotonic(
      [tBeta, tAlpha2, tAlpha, tDeleted, tOtherEntity].map((tag) =>
        buildReplicaEntityRecord("entity_tag", tag.id, tag, {
          spaceId: tag.spaceId,
          scopeRootType: tag.entityType === "task" ? "task" : "document",
          scopeRootId: tag.entityId,
          updatedAt: tag.createdAt,
        }),
      ),
    );

    expect(
      (await readReplicaEntityTags(store, { entityType: "document", entityId: "doc_tag_1" })).map(
        (t) => t.id,
      ),
    ).toEqual([tAlpha.id, tAlpha2.id, tBeta.id]);
    expect((await readReplicaEntityTags(store, { spaceId: SPC_B })).map((t) => t.id)).toEqual([
      tOtherEntity.id,
    ]);
    expect((await readReplicaEntityTags(store, { tagKey: "alpha" })).map((t) => t.id)).toEqual([
      tAlpha.id,
      tAlpha2.id,
      tOtherEntity.id,
    ]);
  });
});
