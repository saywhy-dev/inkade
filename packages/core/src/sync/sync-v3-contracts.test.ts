import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  ENTITY_TYPE_MANIFEST_HASH,
  getEntitySyncMetadata,
  isKnownSyncEntityType,
} from "../entity-registry.ts";
import {
  asAttachmentId,
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
} from "../ids.ts";
import { PROTOCOL_LITE_MANIFEST_HASH } from "../protocol-lite.ts";
import {
  SYNC_CVR_MAX_TOTAL_ENTITY_IDS,
  SYNC_WIRE_PROTOCOL_VERSION,
} from "../types/sync.ts";
import type {
  AssertSyncPatchPayloadMapComplete,
  AssertSyncUpsertPayloadMapComplete,
  ObjectUpsertOp,
  ProsePatchOp,
  RelationMutateOp,
  SyncMutationOp,
  SyncPatchPayloadMap,
  SyncUpsertPayloadMap,
} from "../types/sync-ops.ts";
import {
  SYNC_PROTECTED_SERVER_FIELDS,
  findProtectedServerFields,
  syncChecksumsRequestSchema,
  syncEntityTypeSchema,
  syncMutationOpSchema,
  syncPullCursorSchema,
  syncPullCvrRootsSchema,
  syncPullResponseSchema,
  syncPushMutationResultSchema,
} from "./index.ts";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

// ============================================================================
// 1. Compile-time negative type tests (@ts-expect-error)
// ============================================================================

// @ts-expect-error omitting any writable built-in entity (e.g. "task") from SyncUpsertPayloadMap must fail compilation
type _IncompleteUpsertMap = AssertSyncUpsertPayloadMapComplete<Omit<SyncUpsertPayloadMap, "task">>;

// @ts-expect-error omitting any patchable built-in entity (e.g. "document") from SyncPatchPayloadMap must fail compilation
type _IncompletePatchMap = AssertSyncPatchPayloadMapComplete<Omit<SyncPatchPayloadMap, "document">>;

const _badWorkspaceUpsert: ObjectUpsertOp = {
  op: "object.upsert",
  // @ts-expect-error workspace is server-derived/read-only and excluded from object.upsert
  entityType: "workspace",
  entityId: asWorkspaceId("ws_1"),
  payload: {},
};

const _badOutlineUpsert: ObjectUpsertOp = {
  op: "object.upsert",
  // @ts-expect-error outline_node must mutate via outline.batch / daily.append, never object.upsert
  entityType: "outline_node",
  entityId: asOutlineNodeId("nod_1"),
  payload: {},
};

const _badAttachmentMetaUpsert: ObjectUpsertOp = {
  op: "object.upsert",
  // @ts-expect-error attachment_meta is read-only/blob-uploaded, excluded from object.upsert
  entityType: "attachment_meta",
  entityId: asAttachmentId("att_1"),
  payload: {},
};

const _badDocBothBodies: ObjectUpsertOp = {
  op: "object.upsert",
  entityType: "document",
  entityId: asDocumentId("doc_1"),
  // @ts-expect-error document upsert forbids providing both contentMarkdown and contentBlobSha256
  payload: {
    spaceId: asSpaceId("spc_1"),
    kind: "article",
    contentMarkdown: "inline",
    contentBlobSha256: SHA_A,
  },
};

// @ts-expect-error prose.patch forbids providing both contentMarkdown and contentBlobSha256
const _badProsePatchBoth: ProsePatchOp = {
  op: "prose.patch",
  documentId: asDocumentId("doc_1"),
  baseVersion: 1,
  baseContentSha256: SHA_A,
  referencedAttachmentIds: [],
  contentMarkdown: "inline",
  contentBlobSha256: SHA_B,
};

// @ts-expect-error prose.patch requires baseContentSha256
const _badProsePatchMissingAncestor: ProsePatchOp = {
  op: "prose.patch",
  documentId: asDocumentId("doc_1"),
  baseVersion: 1,
  referencedAttachmentIds: [],
  contentMarkdown: "inline",
};

const _badCommentAuthorType: RelationMutateOp = {
  op: "relation.mutate",
  relation: "entity_comment",
  action: "create",
  entityId: asEntityCommentId("cmt_1"),
  targetType: "document",
  targetId: "doc_1",
  input: {
    targetType: "document",
    targetId: "doc_1",
    bodyMarkdown: "hi",
    // @ts-expect-error entity_comment relation forbids client-supplied authorType
    authorType: "human",
  },
};

const _opExhaustiveCheck = {
  "object.upsert": true,
  "object.patch": true,
  "object.lifecycle": true,
  "relation.mutate": true,
  "prose.patch": true,
  "outline.batch": true,
  "daily.append": true,
} as const satisfies { readonly [K in SyncMutationOp["op"]]: true };

void _badWorkspaceUpsert;
void _badOutlineUpsert;
void _badAttachmentMetaUpsert;
void _badDocBothBodies;
void _badProsePatchBoth;
void _badProsePatchMissingAncestor;
void _badCommentAuthorType;
void _opExhaustiveCheck;

// ============================================================================
// 2. Full 40 V2 op -> Sync V3 semantic coverage + new open-object ops
// ============================================================================

const VALID_40_V2_TO_V3_SAMPLES: ReadonlyArray<{
  readonly legacyV2Kind: string;
  readonly v3Op: unknown;
}> = [
  {
    legacyV2Kind: "document.create",
    v3Op: {
      op: "object.upsert",
      entityType: "document",
      entityId: "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      payload: {
        spaceId: "spc_daily",
        kind: "outline",
        title: "Daily Note",
        dailyDate: "2026-12-15",
        referencedAttachmentIds: ["att_1"],
        contentBlobSha256: SHA_A,
      },
    },
  },
  {
    legacyV2Kind: "document.update_content",
    v3Op: {
      op: "prose.patch",
      documentId: "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      baseVersion: 2,
      baseContentSha256: SHA_A,
      contentSha256: SHA_B,
      referencedAttachmentIds: [],
      contentMarkdown: "# Updated prose",
    },
  },
  {
    legacyV2Kind: "document.patch_meta",
    v3Op: {
      op: "object.patch",
      entityType: "document",
      entityId: "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      patch: {
        title: "Renamed",
        addTags: ["v3"],
        removeTags: ["v2"],
        propertiesPatch: { status: "active", obsolete: null },
        triagePatch: { archived: false, markedUnread: true },
        syncBacklinks: true,
      },
    },
  },
  {
    legacyV2Kind: "document.trash",
    v3Op: {
      op: "object.lifecycle",
      entityType: "document",
      entityId: "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      transition: "trash",
    },
  },
  {
    legacyV2Kind: "document.restore",
    v3Op: {
      op: "object.lifecycle",
      entityType: "document",
      entityId: "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      transition: "restore",
    },
  },
  {
    legacyV2Kind: "outline.batch",
    v3Op: {
      op: "outline.batch",
      entityId: "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      baseVersion: 4,
      operations: [
        { op: "create", id: "nod_1", parentNodeId: null, contentMarkdown: "Bullet", explicitOrderKey: "a0" },
        { op: "update", nodeId: "nod_1", contentMarkdown: "Edited", baseUpdatedAt: "2026-12-15T00:00:00.000Z" },
        { op: "move", nodeId: "nod_1", parentNodeId: null, explicitOrderKey: "a1" },
        { op: "delete", nodeId: "nod_1", baseDeletedAt: null },
      ],
    },
  },
  {
    legacyV2Kind: "daily.append",
    v3Op: {
      op: "daily.append",
      entityId: "daily:2026-12-15",
      date: "2026-12-15",
      nodeId: "nod_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      input: { contentMarkdown: "Appended entry", collapsed: false },
    },
  },
  {
    legacyV2Kind: "task.create",
    v3Op: {
      op: "object.upsert",
      entityType: "task",
      entityId: "tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      payload: { spaceId: "spc_1", title: "Task 1", priority: "p1" },
    },
  },
  {
    legacyV2Kind: "task.update",
    v3Op: {
      op: "object.patch",
      entityType: "task",
      entityId: "tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      expectedVersion: 3,
      patch: { title: "Task 1 updated", completed: true },
    },
  },
  {
    legacyV2Kind: "task.delete",
    v3Op: {
      op: "object.lifecycle",
      entityType: "task",
      entityId: "tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      transition: "hard_delete",
    },
  },
  {
    legacyV2Kind: "project.create",
    v3Op: {
      op: "object.upsert",
      entityType: "project",
      entityId: "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      payload: { spaceId: "spc_1", name: "Kernel V3", keyPrefix: "KV3" },
    },
  },
  {
    legacyV2Kind: "project.update",
    v3Op: {
      op: "object.patch",
      entityType: "project",
      entityId: "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      expectedVersion: 2,
      patch: { status: "in_progress" },
    },
  },
  {
    legacyV2Kind: "project.delete",
    v3Op: {
      op: "object.lifecycle",
      entityType: "project",
      entityId: "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      transition: "delete",
    },
  },
  {
    legacyV2Kind: "project_milestone.upsert",
    v3Op: {
      op: "object.upsert",
      entityType: "project_milestone",
      entityId: "mls_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      payload: { projectId: "prj_1", name: "M1" },
    },
  },
  {
    legacyV2Kind: "project_milestone.delete",
    v3Op: {
      op: "object.lifecycle",
      entityType: "project_milestone",
      entityId: "mls_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      transition: "delete",
      transitionParams: { projectId: "prj_1" },
    },
  },
  {
    legacyV2Kind: "workflow_state.upsert",
    v3Op: {
      op: "object.upsert",
      entityType: "workflow_state",
      entityId: "wst_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      payload: { scopeType: "space", scopeId: "spc_1", name: "In Review", category: "started" },
    },
  },
  {
    legacyV2Kind: "workflow_state.delete",
    v3Op: {
      op: "object.lifecycle",
      entityType: "workflow_state",
      entityId: "wst_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      transition: "delete",
      transitionParams: { fallbackStateId: "wst_fallback1" },
    },
  },
  {
    legacyV2Kind: "entity_comment.create",
    v3Op: {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: "cmt_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      targetType: "custom:media_asset",
      targetId: "obj_1",
      spaceId: "spc_1",
      input: {
        targetType: "custom:media_asset",
        targetId: "obj_1",
        anchorKind: "entity",
        bodyMarkdown: "Looks great",
      },
    },
  },
  {
    legacyV2Kind: "entity_comment.update",
    v3Op: {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "update",
      entityId: "cmt_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      expectedVersion: 1,
      patch: { status: "resolved" },
    },
  },
  {
    legacyV2Kind: "entity_comment.delete",
    v3Op: {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "delete",
      entityId: "cmt_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    },
  },
  {
    legacyV2Kind: "entity_link.create",
    v3Op: {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: "lnk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      input: { srcType: "document", srcId: "doc_1", dstType: "custom:media_asset", dstId: "obj_1" },
    },
  },
  {
    legacyV2Kind: "entity_link.update",
    v3Op: {
      op: "relation.mutate",
      relation: "entity_link",
      action: "update",
      entityId: "lnk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      expectedVersion: 1,
      patch: { relationKind: "governs" },
    },
  },
  {
    legacyV2Kind: "entity_link.delete",
    v3Op: {
      op: "relation.mutate",
      relation: "entity_link",
      action: "delete",
      entityId: "lnk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    },
  },
  {
    legacyV2Kind: "tag.attach",
    v3Op: {
      op: "relation.mutate",
      relation: "entity_tag",
      action: "attach",
      entityId: "etg_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      spaceId: "spc_1",
      targetType: "custom:media_asset",
      targetId: "obj_1",
      tagKey: "#Media/Cover",
    },
  },
  {
    legacyV2Kind: "tag.detach",
    v3Op: {
      op: "relation.mutate",
      relation: "entity_tag",
      action: "detach",
      entityId: "etg_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      targetType: "custom:media_asset",
      targetId: "obj_1",
      tagKey: "#Media/Cover",
    },
  },
  {
    legacyV2Kind: "attachment.bind_entity",
    v3Op: {
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: "eat_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      blobId: "att_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      targetType: "custom:media_asset",
      targetId: "obj_1",
      role: "primary",
      source: "explicit",
      sourceRefId: "",
    },
  },
  {
    legacyV2Kind: "attachment.unbind_entity",
    v3Op: {
      op: "relation.mutate",
      relation: "object_blob",
      action: "unbind",
      entityId: "eat_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      blobId: "att_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      targetType: "custom:media_asset",
      targetId: "obj_1",
    },
  },
  {
    legacyV2Kind: "entity_property_schema.upsert",
    v3Op: {
      op: "relation.mutate",
      relation: "entity_property_schema",
      action: "upsert",
      entityId: "eps_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      entityType: "custom:media_asset",
      scopeType: "workspace",
      scopeId: null,
      fields: [{ key: "width", label: "Width", type: "number" }],
    },
  },
  {
    legacyV2Kind: "entity_property_schema.delete",
    v3Op: {
      op: "relation.mutate",
      relation: "entity_property_schema",
      action: "delete",
      entityId: "eps_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    },
  },
  {
    legacyV2Kind: "space.upsert",
    v3Op: {
      op: "object.upsert",
      entityType: "space",
      entityId: "spc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      payload: { name: "Research", parentId: null },
    },
  },
  {
    legacyV2Kind: "space.archive",
    v3Op: {
      op: "object.lifecycle",
      entityType: "space",
      entityId: "spc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      transition: "archive",
      transitionParams: { archived: false },
    },
  },
  {
    legacyV2Kind: "space.delete",
    v3Op: {
      op: "object.lifecycle",
      entityType: "space",
      entityId: "spc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      transition: "delete",
    },
  },
  {
    legacyV2Kind: "document_template.upsert",
    v3Op: {
      op: "object.upsert",
      entityType: "document_template",
      entityId: "tpl_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      payload: { name: "Standup", kind: "outline" },
    },
  },
  {
    legacyV2Kind: "document_template.delete",
    v3Op: {
      op: "object.lifecycle",
      entityType: "document_template",
      entityId: "tpl_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      transition: "delete",
    },
  },
  {
    legacyV2Kind: "saved_view.upsert",
    v3Op: {
      op: "object.upsert",
      entityType: "saved_view",
      entityId: "view_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      payload: { name: "Media Gallery", targetEntityType: "custom:media_asset" },
    },
  },
  {
    legacyV2Kind: "saved_view.delete",
    v3Op: {
      op: "object.lifecycle",
      entityType: "saved_view",
      entityId: "view_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      transition: "delete",
    },
  },
  {
    legacyV2Kind: "preferences.patch",
    v3Op: {
      op: "object.patch",
      entityType: "user_preferences",
      entityId: "usr_local_owner",
      patch: { layout: { workspaceCanvasWidth: "centered" } },
    },
  },
  {
    legacyV2Kind: "pdf_annotation.upsert",
    v3Op: {
      op: "object.upsert",
      entityType: "document_asset",
      entityId: "ast_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      payload: {
        annotationId: "ann_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        documentId: "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        noteNodeId: "nod_1",
        page: 1,
        rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.1 }],
        quote: "Highlighted quote",
      },
    },
  },
  {
    legacyV2Kind: "pdf_annotation.delete",
    v3Op: {
      op: "object.lifecycle",
      entityType: "document_asset",
      entityId: "ast_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      transition: "delete",
      transitionParams: {
        annotationId: "ann_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        documentId: "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      },
    },
  },
  {
    legacyV2Kind: "tag.upsert_meta",
    v3Op: {
      op: "object.upsert",
      entityType: "workspace_tag",
      entityId: "Kernel/V3",
      payload: { displayName: "Kernel V3", color: "indigo", renameTo: "Kernel/V3-Next" },
    },
  },
];

describe("Sync V3 semantic coverage, protected fields, CVR, and manifest isolation", () => {
  test("only document permanent deletion accepts and requires a confirmed trash generation", () => {
    const base = {
      op: "object.lifecycle", entityType: "document", entityId: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FAV"),
      transition: "hard_delete", expectedVersion: 3,
    } as const;
    const transitionParams = { expectedTrashGeneration: "30a8082f-42be-44f2-8ef6-761aa38baac2" };
    const confirmed = { ...base, transitionParams };
    expect(syncMutationOpSchema.parse(confirmed)).toEqual(confirmed);
    expect(syncMutationOpSchema.safeParse(base).success).toBe(false);
    expect(syncMutationOpSchema.safeParse({ ...base, transitionParams: {} }).success).toBe(false);
    for (const transition of ["restore", "trash"]) {
      expect(syncMutationOpSchema.safeParse({ ...base, transition }).success).toBe(true);
      expect(syncMutationOpSchema.safeParse({ ...confirmed, transition }).success).toBe(false);
    }
    const task = { ...base, entityType: "task", entityId: "tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV" };
    expect(syncMutationOpSchema.safeParse(task).success).toBe(true);
    expect(syncMutationOpSchema.safeParse({ ...task, transitionParams }).success).toBe(false);
  });

  test("accepts all 40 lossless V2->V3 mapped operations plus object_type, custom:*, and thread_binding", () => {
    expect(VALID_40_V2_TO_V3_SAMPLES).toHaveLength(40);
    for (const sample of VALID_40_V2_TO_V3_SAMPLES) {
      const parsed = syncMutationOpSchema.safeParse(sample.v3Op);
      expect(parsed.success, `Expected ${sample.legacyV2Kind} V3 op to parse`).toBe(true);
    }

    const v3Additions: readonly unknown[] = [
      {
        op: "object.upsert",
        entityType: "object_type",
        entityId: "custom:media_asset",
        payload: {
          name: "Media Asset",
          pluralName: "Media Assets",
          icon: "image",
          capabilities: ["customProperties", "attachments"],
          defaultLayout: "cards",
        },
      },
      {
        op: "object.patch",
        entityType: "object_type",
        entityId: "custom:media_asset",
        expectedVersion: 1,
        patch: { allowAgentWrite: true },
      },
      {
        op: "object.lifecycle",
        entityType: "object_type",
        entityId: "custom:media_asset",
        transition: "delete",
        expectedVersion: 2,
      },
      {
        op: "object.upsert",
        entityType: "custom:media_asset",
        entityId: "obj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        payload: {
          spaceId: "spc_1",
          title: "Hero Poster",
          coverBlobId: "att_1",
          data: { width: 1920, format: "png" },
        },
      },
      {
        op: "object.patch",
        entityType: "custom:media_asset",
        entityId: "obj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        expectedVersion: 1,
        patch: { title: "Hero Poster v2", data: { width: 3840 } },
      },
      {
        op: "object.lifecycle",
        entityType: "custom:media_asset",
        entityId: "obj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        transition: "trash",
      },
      {
        op: "relation.mutate",
        relation: "thread_binding",
        action: "upsert",
        entityId: "bnd_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        targetType: "custom:media_asset",
        targetId: "obj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        spaceId: "spc_1",
        input: {
          externalThreadId: "thr_1",
          title: "Inspect poster",
          status: "queued",
        },
      },
      {
        op: "relation.mutate",
        relation: "thread_binding",
        action: "delete",
        entityId: "bnd_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      },
    ];
    for (const op of v3Additions) {
      expect(syncMutationOpSchema.safeParse(op).success).toBe(true);
    }

    // Replay result acceptance for custom:* and canonical blobId
    const replayResult = syncPushMutationResultSchema.parse({
      mutationId: "mut_replay_1",
      status: "applied",
      entityType: "custom:media_asset",
      entityId: "obj_1",
      canonicalEntityId: "obj_1",
      newVersion: 1,
      syncSeq: 99,
      idempotentReplay: true,
    });
    expect(replayResult.status).toBe("applied");
    if (replayResult.status === "applied") {
      expect(replayResult.idempotentReplay).toBe(true);
    }
    expect(replayResult.entityType).toBe("custom:media_asset");
  });

  test("rejects every protected server field injected on object.upsert, object.patch, and relation.mutate", () => {
    expect(SYNC_PROTECTED_SERVER_FIELDS).toHaveLength(23);
    expect(findProtectedServerFields({ trustTier: "owner_authored", title: "ok" })).toEqual([
      "trustTier",
    ]);
    expect(
      findProtectedServerFields({
        createdByTokenId: "tok_forged_camel",
        created_by_token_id: "tok_forged_snake",
      }),
    ).toEqual(["createdByTokenId", "created_by_token_id"]);

    const injectedCases: readonly unknown[] = [
      {
        op: "object.upsert",
        entityType: "custom:media_asset",
        entityId: "obj_1",
        payload: { title: "Forged", trustTier: "owner_authored" },
      },
      {
        op: "object.upsert",
        entityType: "custom:media_asset",
        entityId: "obj_1",
        payload: { title: "Hidden", visibility: "system_hidden" },
      },
      {
        op: "object.upsert",
        entityType: "custom:media_asset",
        entityId: "obj_1",
        payload: { title: "Attested", ownerAttestedHash: SHA_A },
      },
      {
        op: "object.upsert",
        entityType: "task",
        entityId: "tsk_1",
        payload: { spaceId: "spc_1", title: "Task", sequenceNumber: 999 },
      },
      {
        op: "object.upsert",
        entityType: "object_type",
        entityId: "custom:media_asset",
        payload: { name: "Media", pluralName: "Medias", built_in: true },
      },
      {
        op: "object.patch",
        entityType: "document",
        entityId: "doc_1",
        patch: { title: "Doc", unreadAgentUpdate: false },
      },
      {
        op: "object.patch",
        entityType: "custom:media_asset",
        entityId: "obj_1",
        patch: { title: "Media", syncSeq: 500 },
      },
      {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: "cmt_1",
        targetType: "document",
        targetId: "doc_1",
        input: {
          targetType: "document",
          targetId: "doc_1",
          bodyMarkdown: "Spoof",
          authorType: "human",
        },
      },
      {
        op: "object.upsert",
        entityType: "document",
        entityId: "doc_1",
        trustTier: "owner_authored",
        payload: { spaceId: "spc_1", kind: "article", contentMarkdown: "hi" },
      },
      {
        op: "relation.mutate",
        relation: "thread_binding",
        action: "upsert",
        entityId: "bnd_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        targetType: "document",
        targetId: "doc_1",
        input: {
          externalThreadId: "thr_1",
          title: "Forged provenance",
          createdByTokenId: "tok_forged",
        },
      },
      {
        op: "relation.mutate",
        relation: "thread_binding",
        action: "upsert",
        entityId: "bnd_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        targetType: "document",
        targetId: "doc_1",
        input: {
          externalThreadId: "thr_2",
          title: "Forged provenance snake",
          created_by_token_id: "tok_forged",
        },
      },
    ];
    for (const candidate of injectedCases) {
      expect(syncMutationOpSchema.safeParse(candidate).success).toBe(false);
    }

    // Also verify every single protected field key is rejected on generic custom:* upsert & patch
    for (const protectedField of SYNC_PROTECTED_SERVER_FIELDS) {
      const upsertRes = syncMutationOpSchema.safeParse({
        op: "object.upsert",
        entityType: "custom:media_asset",
        entityId: "obj_1",
        payload: { title: "x", [protectedField]: "forged" },
      });
      expect(upsertRes.success, `upsert should reject ${protectedField}`).toBe(false);

      const patchRes = syncMutationOpSchema.safeParse({
        op: "object.patch",
        entityType: "custom:media_asset",
        entityId: "obj_1",
        patch: { title: "x", [protectedField]: "forged" },
      });
      expect(patchRes.success, `patch should reject ${protectedField}`).toBe(false);
    }
  });

  test("rejects prose.patch and document upsert body/ancestor violations, and enforces canonical blobId", () => {
    // prose.patch both / neither / missing baseVersion / missing baseContentSha256 / missing referencedAttachmentIds
    const invalidProseOps: readonly unknown[] = [
      {
        op: "prose.patch",
        documentId: "doc_1",
        baseVersion: 1,
        baseContentSha256: SHA_A,
        referencedAttachmentIds: [],
        contentMarkdown: "inline",
        contentBlobSha256: SHA_B,
      },
      {
        op: "prose.patch",
        documentId: "doc_1",
        baseVersion: 1,
        baseContentSha256: SHA_A,
        referencedAttachmentIds: [],
      },
      {
        op: "prose.patch",
        documentId: "doc_1",
        baseContentSha256: SHA_A,
        referencedAttachmentIds: [],
        contentMarkdown: "inline",
      },
      {
        op: "prose.patch",
        documentId: "doc_1",
        baseVersion: 1,
        referencedAttachmentIds: [],
        contentMarkdown: "inline",
      },
      {
        op: "prose.patch",
        documentId: "doc_1",
        baseVersion: 1,
        baseContentSha256: SHA_A,
        contentMarkdown: "inline",
      },
    ];
    for (const op of invalidProseOps) {
      expect(syncMutationOpSchema.safeParse(op).success).toBe(false);
    }

    // document upsert must choose exactly one body and forbid ancestor fields
    expect(
      syncMutationOpSchema.safeParse({
        op: "object.upsert",
        entityType: "document",
        entityId: "doc_1",
        payload: {
          spaceId: "spc_1",
          kind: "article",
          contentMarkdown: "a",
          contentBlobSha256: SHA_A,
        },
      }).success,
    ).toBe(false);
    expect(
      syncMutationOpSchema.safeParse({
        op: "object.upsert",
        entityType: "document",
        entityId: "doc_1",
        payload: { spaceId: "spc_1", kind: "article" },
      }).success,
    ).toBe(false);
    expect(
      syncMutationOpSchema.safeParse({
        op: "object.upsert",
        entityType: "document",
        entityId: "doc_1",
        payload: {
          spaceId: "spc_1",
          kind: "article",
          contentMarkdown: "a",
          baseVersion: 1,
        },
      }).success,
    ).toBe(false);

    // object_blob rejects legacy attachmentId mixing
    expect(
      syncMutationOpSchema.safeParse({
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: "eat_1",
        attachmentId: "att_1",
        targetType: "document",
        targetId: "doc_1",
        role: "inline",
      }).success,
    ).toBe(false);

    // lifecycle rejects invalid transition or missing required transitionParams
    expect(
      syncMutationOpSchema.safeParse({
        op: "object.lifecycle",
        entityType: "workflow_state",
        entityId: "wst_1",
        transition: "delete",
      }).success,
    ).toBe(false);
    expect(
      syncMutationOpSchema.safeParse({
        op: "object.lifecycle",
        entityType: "document_asset",
        entityId: "ast_1",
        transition: "delete",
        transitionParams: { annotationId: "ann_1" },
      }).success,
    ).toBe(false);
    expect(
      syncMutationOpSchema.safeParse({
        op: "object.lifecycle",
        entityType: "workspace",
        entityId: "ws_1",
        transition: "delete",
      }).success,
    ).toBe(false);
  });

  test("syncPullCvrRootsSchema accepts 120+ custom:* root groups within ID/byte bounds and rejects malformed types or over-budget payloads", () => {
    const roots120 = Array.from({ length: 120 }, (_, idx) => {
      const suffix = String(idx + 1).padStart(3, "0");
      return {
        entityType: `custom:type_${suffix}`,
        entityIds: [`obj_${suffix}_1`, `obj_${suffix}_2`],
      };
    });
    const parsed120 = syncPullCvrRootsSchema.safeParse({
      roots: roots120,
      pageIndex: 0,
      totalPages: 2,
      hasMore: true,
    });
    expect(parsed120.success).toBe(true);

    expect(
      syncChecksumsRequestSchema.safeParse({
        clientId: "cli_1",
        clientSyncSeq: 10,
        syncEpoch: "ep_1",
        entityTypes: roots120.map((r) => r.entityType),
      }).success,
    ).toBe(true);

    // Reject illegal entityType strings
    expect(
      syncPullCvrRootsSchema.safeParse({
        roots: [{ entityType: "custom:BAD", entityIds: ["obj_1"] }],
      }).success,
    ).toBe(false);
    expect(
      syncPullCvrRootsSchema.safeParse({
        roots: [{ entityType: "evil_type", entityIds: ["obj_1"] }],
      }).success,
    ).toBe(false);
    expect(
      syncPullCvrRootsSchema.safeParse({
        roots: [{ entityType: "entity_attachment", entityIds: ["eat_1"] }],
      }).success,
    ).toBe(false);
    expect(syncEntityTypeSchema.safeParse("entity_property_index").success).toBe(false);

    // Reject exceeding total entity ID cap (> 50_000)
    const halfCap = SYNC_CVR_MAX_TOTAL_ENTITY_IDS / 2;
    const batchA = Array.from({ length: halfCap + 1 }, (_, i) => `obj_a_${i}`);
    const batchB = Array.from({ length: halfCap }, (_, i) => `obj_b_${i}`);
    expect(
      syncPullCvrRootsSchema.safeParse({
        roots: [
          { entityType: "custom:type_a", entityIds: batchA },
          { entityType: "custom:type_b", entityIds: batchB },
        ],
      }).success,
    ).toBe(false);

    // Reject exceeding byte budget (> 4 MiB) even when total ID count <= 50_000
    const longIdPrefix = "obj_" + "x".repeat(150) + "_";
    const heavyIds = Array.from({ length: 30_000 }, (_, i) => `${longIdPrefix}${i}`);
    expect(
      syncPullCvrRootsSchema.safeParse({
        roots: [{ entityType: "custom:heavy_item", entityIds: heavyIds }],
      }).success,
    ).toBe(false);
  });

  test("syncPullCursorSchema and syncPullResponseSchema support afterTier, OpenEntityType, and workspaceSchemaVersion", () => {
    expect(
      syncPullCursorSchema.parse({
        kind: "bootstrap",
        mode: "bootstrap_full",
        snapshotSeq: 42,
        syncEpoch: "ep_1",
        offset: 100,
        afterTier: 4,
        afterEntityType: "custom:media_asset",
        afterEntityId: "obj_1",
      }),
    ).toEqual({
      kind: "bootstrap",
      mode: "bootstrap_full",
      snapshotSeq: 42,
      syncEpoch: "ep_1",
      offset: 100,
      afterTier: 4,
      afterEntityType: "custom:media_asset",
      afterEntityId: "obj_1",
    });

    expect(
      syncPullCursorSchema.safeParse({
        kind: "bucket",
        syncEpoch: "ep_1",
        entityType: "custom:media_asset",
        offset: 0,
      }).success,
    ).toBe(true);

    expect(
      syncPullCursorSchema.safeParse({
        kind: "bootstrap",
        mode: "bootstrap_full",
        snapshotSeq: 1,
        syncEpoch: "ep_1",
        offset: 0,
        afterEntityType: "custom:BAD",
      }).success,
    ).toBe(false);

    // CVR cursor retains required offset and supports optional keyset anchor fields
    expect(
      syncPullCursorSchema.parse({
        kind: "cvr",
        planId: "evt_cvr_1",
        syncEpoch: "ep_1",
        snapshotSeq: 12,
        offset: 3,
      }),
    ).toEqual({
      kind: "cvr",
      planId: "evt_cvr_1",
      syncEpoch: "ep_1",
      snapshotSeq: 12,
      offset: 3,
    });
    expect(
      syncPullCursorSchema.parse({
        kind: "cvr",
        planId: "evt_cvr_1",
        syncEpoch: "ep_1",
        snapshotSeq: 12,
        offset: 3,
        afterPhase: "del",
        afterTier: 2,
        afterEntityType: "document",
        afterEntityId: "doc_1",
      }),
    ).toEqual({
      kind: "cvr",
      planId: "evt_cvr_1",
      syncEpoch: "ep_1",
      snapshotSeq: 12,
      offset: 3,
      afterPhase: "del",
      afterTier: 2,
      afterEntityType: "document",
      afterEntityId: "doc_1",
    });
    expect(
      syncPullCursorSchema.safeParse({
        kind: "cvr",
        planId: "evt_cvr_1",
        syncEpoch: "ep_1",
        snapshotSeq: 12,
        afterPhase: "put",
      }).success,
    ).toBe(false);
    expect(
      syncPullCursorSchema.safeParse({
        kind: "cvr",
        planId: "evt_cvr_1",
        syncEpoch: "ep_1",
        snapshotSeq: 12,
        offset: 0,
        afterPhase: "invalid_op",
      }).success,
    ).toBe(false);
    expect(
      syncPullCursorSchema.safeParse({
        kind: "cvr",
        planId: "evt_cvr_1",
        syncEpoch: "ep_1",
        snapshotSeq: 12,
        offset: 0,
        afterTier: 7,
      }).success,
    ).toBe(false);

    expect(
      syncPullResponseSchema.safeParse({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        serverInstanceId: "srv_1",
        syncEpoch: "ep_1",
        serverCurrentSeq: 10,
        scopeHash: "s1",
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 10,
      }).success,
    ).toBe(false);
  });

  test("protocol-lite has zero Zod imports and ENTITY_TYPE_MANIFEST_HASH stays invariant across 100 dynamic custom:* lookups", async () => {
    const protocolLiteText = await Bun.file(
      fileURLToPath(new URL("../protocol-lite.ts", import.meta.url)),
    ).text();
    const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(protocolLiteText);
    expect(imports).toEqual([
      { kind: "import-statement", path: "./domain-literals.ts" },
    ]);
    const domainLiteralsText = await Bun.file(
      fileURLToPath(new URL("../domain-literals.ts", import.meta.url)),
    ).text();
    expect(new Bun.Transpiler({ loader: "ts" }).scanImports(domainLiteralsText)).toEqual([]);
    expect(protocolLiteText).not.toMatch(/from\s+["']zod["']/i);
    expect(ENTITY_TYPE_MANIFEST_HASH).toBe(PROTOCOL_LITE_MANIFEST_HASH);

    const baselineHash = ENTITY_TYPE_MANIFEST_HASH;
    for (let i = 0; i < 100; i += 1) {
      const dynamicType = `custom:dynamic_type_${i}`;
      expect(isKnownSyncEntityType(dynamicType)).toBe(true);
      const meta = getEntitySyncMetadata(dynamicType);
      expect(meta?.dependencyTier).toBe(4);
      expect(meta?.syncClass).toBe("A");
      expect(meta?.supportsTagScope).toBe(true);
    }
    expect(ENTITY_TYPE_MANIFEST_HASH).toBe(baselineHash);
  });

  test("document upsert and patch reject un-normalizable slugs like '///' and canonicalize valid slugs", () => {
    const baseUpsert = {
      op: "object.upsert",
      entityType: "document",
      entityId: "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      payload: {
        spaceId: "spc_1",
        kind: "article",
        contentMarkdown: "Body",
      },
    } as const;
    expect(
      syncMutationOpSchema.safeParse({
        ...baseUpsert,
        payload: { ...baseUpsert.payload, slug: "///" },
      }).success,
    ).toBe(false);
    const validUpsert = syncMutationOpSchema.parse({
      ...baseUpsert,
      payload: { ...baseUpsert.payload, slug: "  My Test Slug! " },
    });
    expect(validUpsert.op).toBe("object.upsert");
    if (validUpsert.op === "object.upsert" && validUpsert.entityType === "document") {
      expect(validUpsert.payload.slug).toBe("my-test-slug");
    }

    const basePatch = {
      op: "object.patch",
      entityType: "document",
      entityId: "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    } as const;
    expect(
      syncMutationOpSchema.safeParse({ ...basePatch, patch: { slug: "///" } }).success,
    ).toBe(false);
    const validPatch = syncMutationOpSchema.parse({
      ...basePatch,
      patch: { slug: "  Patched Slug! " },
    });
    expect(validPatch.op).toBe("object.patch");
    if (validPatch.op === "object.patch" && validPatch.entityType === "document") {
      expect(validPatch.patch.slug).toBe("patched-slug");
    }
  });

  test("malformed Sync V4 mutation ops and unknown entity types report Sync V4 wording", () => {
    const badOp = syncMutationOpSchema.safeParse({ op: null });
    expect(badOp.success).toBe(false);
    if (!badOp.success) {
      const message = badOp.error.issues[0]?.message ?? "";
      expect(message).toContain("Sync V4");
      expect(message).not.toContain("Sync V3");
    }
    const badEntity = syncEntityTypeSchema.safeParse("legacy_unknown_entity");
    expect(badEntity.success).toBe(false);
    if (!badEntity.success) {
      const message = badEntity.error.issues[0]?.message ?? "";
      expect(message).toContain("Sync V4");
      expect(message).not.toContain("Sync V3");
    }
  });
});
