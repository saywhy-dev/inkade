import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH,
  OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH,
} from "../index.ts";
import { PROTOCOL_LITE_MANIFEST_HASH } from "../protocol-lite.ts";
import {
  ALLOWED_LIFECYCLE_TRANSITIONS,
  OUTLINE_NODE_MAX_MARKDOWN_LENGTH,
  checkStrictAllowedKeys,
  isKnownSyncEntityType,
  isSingleOutlineFieldPayloadTooLarge,
  validateExclusiveProseBody,
  validateLifecycleParams,
  validateRawProtectedFields,
  validateSyncMutationEnvelopePure,
  validateSyncMutationOpPure,
  validateSyncPullCvrRoots,
  type RefinementIssueSink,
} from "./schemas-ops-rules.ts";
import {
  syncMutationEnvelopeSchema,
  syncMutationOpSchema,
  syncPullCvrRootsSchema,
} from "./schemas.ts";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

function collectIssues(
  fn: (sink: RefinementIssueSink) => void,
): { readonly path?: (string | number)[]; readonly message: string }[] {
  const issues: { readonly path?: (string | number)[]; readonly message: string }[] = [];
  fn({
    addIssue(issue) {
      issues.push(issue);
    },
  });
  return issues;
}

describe("schemas-ops-rules single zero-Zod rule source", () => {
  test("constants and CVR schema parity match the single zero-Zod rule source", () => {
    expect(OUTLINE_NODE_MAX_MARKDOWN_LENGTH).toBe(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);
    expect(OUTLINE_NODE_MAX_MARKDOWN_LENGTH).toBe(OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH);
    expect(ENTITY_TYPE_MANIFEST_HASH).toBe(PROTOCOL_LITE_MANIFEST_HASH);

    const overCap = {
      roots: [
        { entityType: "document", entityIds: Array.from({ length: 25_000 }, (_, i) => `doc_${i}`) },
        { entityType: "task", entityIds: Array.from({ length: 25_001 }, (_, i) => `tsk_${i}`) },
      ],
    };
    const pureIssues = collectIssues((sink) => validateSyncPullCvrRoots(overCap, sink));
    const zodResult = syncPullCvrRootsSchema.safeParse(overCap);
    expect(zodResult.success).toBe(false);
    if (!zodResult.success) {
      expect(zodResult.error.issues.some((i) => i.message === pureIssues[0]?.message)).toBe(true);
    }
  });

  test("shared predicates enforce strict keys, prose XOR, lifecycle params, protected fields, and CVR limits", () => {
    expect(isKnownSyncEntityType("document")).toBe(true);
    expect(isKnownSyncEntityType("custom:note")).toBe(true);
    expect(isKnownSyncEntityType("entity_property_index")).toBe(false);

    expect(
      collectIssues((sink) => checkStrictAllowedKeys({ a: 1, bad: 2 }, new Set(["a"]), sink)),
    ).toHaveLength(1);
    expect(
      collectIssues((sink) => checkStrictAllowedKeys({ a: 1 }, new Set(["a"]), sink)),
    ).toEqual([]);

    expect(
      collectIssues((sink) =>
        validateExclusiveProseBody({ contentMarkdown: "a", contentBlobSha256: SHA_A }, "prose.patch", sink),
      )[0]?.path,
    ).toEqual(["contentBlobSha256"]);
    expect(
      collectIssues((sink) => validateExclusiveProseBody({}, "Document upsert", sink))[0]?.path,
    ).toEqual(["contentMarkdown"]);
    expect(
      collectIssues((sink) => validateExclusiveProseBody({ contentMarkdown: "ok" }, "prose.patch", sink)),
    ).toEqual([]);

    expect(ALLOWED_LIFECYCLE_TRANSITIONS.document?.has("trash")).toBe(true);
    expect(
      collectIssues((sink) =>
        validateLifecycleParams({ entityType: "workflow_state", entityId: "wst_1", transition: "delete" }, sink),
      ).some((i) => i.path?.join(".") === "transitionParams.fallbackStateId"),
    ).toBe(true);
    expect(
      collectIssues((sink) =>
        validateLifecycleParams({ entityType: "project_milestone", entityId: "mls_1", transition: "delete" }, sink),
      ).some((i) => i.path?.join(".") === "transitionParams.projectId"),
    ).toBe(true);
    expect(
      collectIssues((sink) =>
        validateLifecycleParams({ entityType: "document_asset", entityId: "ast_1", transition: "delete" }, sink),
      ).some((i) => i.path?.join(".") === "transitionParams"),
    ).toBe(true);
    expect(
      collectIssues((sink) =>
        validateLifecycleParams({ entityType: "document", entityId: "doc_1", transition: "hard_delete" }, sink),
      ).some((i) => i.path?.join(".") === "transitionParams.expectedTrashGeneration"),
    ).toBe(true);
    expect(
      collectIssues((sink) =>
        validateLifecycleParams(
          {
            entityType: "task",
            entityId: "tsk_1",
            transition: "hard_delete",
            transitionParams: { expectedTrashGeneration: "30a8082f-42be-44f2-8ef6-761aa38baac2" },
          },
          sink,
        ),
      ).some((i) => i.path?.join(".") === "transitionParams.expectedTrashGeneration"),
    ).toBe(true);

    expect(
      collectIssues((sink) =>
        validateRawProtectedFields({ op: "object.patch", patch: { trustTier: "owner_authored" } }, sink),
      ),
    ).toHaveLength(1);

    expect(
      collectIssues((sink) =>
        validateSyncPullCvrRoots(
          { roots: [{ entityIds: Array.from({ length: 50_001 }, () => "d") }] },
          sink,
        ),
      ),
    ).toHaveLength(1);
  });

  test("validateSyncMutationOpPure and validateSyncMutationEnvelopePure match Zod schemas and classify PAYLOAD_TOO_LARGE", () => {
    const validOps: readonly unknown[] = [
      {
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_1"),
        payload: { spaceId: asSpaceId("spc_1"), kind: "article", contentMarkdown: "hi" },
      },
      {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_1"),
        patch: { title: "Updated" },
      },
      {
        op: "object.lifecycle",
        entityType: "document",
        entityId: asDocumentId("doc_1"),
        transition: "hard_delete",
        transitionParams: { expectedTrashGeneration: "30a8082f-42be-44f2-8ef6-761aa38baac2" },
      },
      {
        op: "prose.patch",
        documentId: asDocumentId("doc_1"),
        baseVersion: 0,
        baseContentSha256: SHA_A,
        contentBlobSha256: SHA_B,
        referencedAttachmentIds: [],
      },
      {
        op: "outline.batch",
        entityId: asDocumentId("doc_1"),
        operations: [{ op: "create", id: asOutlineNodeId("nod_1"), contentMarkdown: "a".repeat(OUTLINE_NODE_MAX_MARKDOWN_LENGTH) }],
      },
      {
        op: "daily.append",
        entityId: "daily:2026-12-23",
        date: "2026-12-23",
        nodeId: asOutlineNodeId("nod_1"),
        input: { contentMarkdown: "log" },
      },
      {
        op: "relation.mutate",
        relation: "entity_tag",
        action: "attach",
        entityId: "etg_1",
        targetType: "document",
        targetId: "doc_1",
        tagKey: "focus",
      },
    ];

    const invalidOps: readonly unknown[] = [
      null,
      { kind: "legacy.op" },
      { op: "object.upsert", entityType: "workspace", entityId: "ws_1", payload: {} },
      { op: "object.upsert", entityType: "document", entityId: "doc_1", payload: { spaceId: "spc_1", kind: "article" } },
      {
        op: "object.upsert",
        entityType: "document",
        entityId: "doc_1",
        payload: { spaceId: "spc_1", kind: "article", contentMarkdown: "a", contentBlobSha256: SHA_A },
      },
      {
        op: "object.lifecycle",
        entityType: "document",
        entityId: "doc_1",
        transition: "hard_delete",
      },
      {
        op: "object.lifecycle",
        entityType: "document",
        entityId: "doc_1",
        transition: "trash",
        transitionParams: { expectedTrashGeneration: "30a8082f-42be-44f2-8ef6-761aa38baac2" },
      },
      {
        op: "object.patch",
        entityType: "document",
        entityId: "doc_1",
        patch: { trustTier: "owner_authored" },
      },
      {
        op: "prose.patch",
        documentId: "doc_1",
        baseVersion: -1,
        baseContentSha256: SHA_A,
        contentMarkdown: "x",
        referencedAttachmentIds: [],
      },
      {
        op: "outline.batch",
        entityId: "doc_1",
        operations: [{ op: "update", nodeId: "nod_1", noteMarkdown: "a".repeat(OUTLINE_NODE_MAX_MARKDOWN_LENGTH + 1) }],
      },
      {
        op: "relation.mutate",
        relation: "entity_tag",
        action: "attach",
        entityId: "doc_wrong",
        targetType: "document",
        targetId: "doc_1",
        tagKey: "focus",
      },
    ];

    for (const op of validOps) {
      expect(validateSyncMutationOpPure(op).ok).toBe(true);
      expect(syncMutationOpSchema.safeParse(op).success).toBe(true);
      const env = {
        mutationId: "mut_1",
        clientId: "cli_1",
        clientSeq: 1,
        partitionKey: "doc:doc_1",
        createdAt: "2026-12-23T00:00:00.000Z",
        op,
      };
      expect(validateSyncMutationEnvelopePure(env).ok).toBe(true);
      expect(syncMutationEnvelopeSchema.safeParse(env).success).toBe(true);
    }

    for (const op of invalidOps) {
      expect(validateSyncMutationOpPure(op).ok).toBe(false);
      expect(syncMutationOpSchema.safeParse(op).success).toBe(false);
    }

    const tooBig = validateSyncMutationOpPure({
      op: "outline.batch",
      entityId: "doc_1",
      operations: [{ op: "update", nodeId: "nod_1", noteMarkdown: "x".repeat(OUTLINE_NODE_MAX_MARKDOWN_LENGTH + 1) }],
    });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) {
      expect(tooBig.isPayloadTooLarge).toBe(true);
      expect(isSingleOutlineFieldPayloadTooLarge("outline.batch", tooBig.issues[0])).toBe(true);
      expect(isSingleOutlineFieldPayloadTooLarge("prose.patch", tooBig.issues[0])).toBe(false);
    }

    const badEnv = validateSyncMutationEnvelopePure({
      mutationId: "mut_1",
      clientId: "cli_1",
      clientSeq: 0,
      partitionKey: "doc:doc_1",
      createdAt: "2026-12-23T00:00:00.000Z",
      op: validOps[0],
    });
    expect(badEnv.ok).toBe(false);
  });
});
