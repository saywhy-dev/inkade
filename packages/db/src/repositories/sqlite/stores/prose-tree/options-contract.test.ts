import { describe, expect, test } from "bun:test";
import {
  asUserId,
  computeGuidanceContentHash,
  type ActorType,
  type ApiTokenId,
  type AuditBatchId,
  type ContentTrustTier,
  type ExecutionMode,
  type ParsedMarkdownDocument,
  type UserId,
} from "@inkade/core";
import type { ObjectsListQuery } from "@inkade/core/contracts";
import { createInkadeDbKernel } from "../../kernel.ts";
import { DEFAULT_SPACE_IDS, seedDefaultWorkspace } from "../../../../seed.ts";
import { withTestDb } from "../../../../test-helpers/sqlite-harness.ts";
import type { SyncChangeRecordInput, SyncWorkspaceStateRecord } from "../sync-audit/types.ts";
import type { CreateApiTokenRecordInput } from "../workspace-auth.store.ts";
import type { UpdateTaskRepoOptions } from "../work.store.ts";
import type {
  CreateDocumentOptions,
  ListDocumentsOptions,
  UpdateDocumentOptions,
} from "./types.ts";

type NullableKeys<T> = {
  [K in keyof T]-?: null extends T[K] ? K : never;
}[keyof T];

type SharedDocumentWriteFields = {
  readonly actorType?: ActorType | undefined;
  readonly actorId?: UserId | ApiTokenId | string | null | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly parsedDocument?: ParsedMarkdownDocument | undefined;
};

type AssertTrue<T extends true> = T;

// Compile-time contract: ObjectsListQuery must not admit `null` on any filter field.
type _ObjectsListQueryHasNoNull = AssertTrue<
  [NullableKeys<ObjectsListQuery>] extends [never] ? true : false
>;

// Compile-time contract: create/update document options share the 6 base write fields.
type _CreateExtendsBase = AssertTrue<
  CreateDocumentOptions extends SharedDocumentWriteFields ? true : false
>;
type _UpdateExtendsBase = AssertTrue<
  UpdateDocumentOptions extends SharedDocumentWriteFields ? true : false
>;

// Compile-time contract: PATCH null-clearing tri-state and limit: null must stay intact.
type _UpdateDocAttestationNullable = AssertTrue<
  "ownerAttestedAt" | "ownerAttestedBy" | "ownerAttestedHash" extends NullableKeys<UpdateDocumentOptions>
    ? true
    : false
>;
type _CreateDocChangeSummaryNullable = AssertTrue<
  "changeSummary" extends NullableKeys<CreateDocumentOptions> ? true : false
>;
type _ListDocsLimitNullable = AssertTrue<
  "limit" extends NullableKeys<ListDocumentsOptions> ? true : false
>;
type _UpdateTaskTriStateNullable = AssertTrue<
  "completedAt" | "canceledAt" | "cancelRevertStatusId" | "spawnedNextTaskId" extends NullableKeys<UpdateTaskRepoOptions>
    ? true
    : false
>;
type _CreateApiTokenIssuerNullable = AssertTrue<
  "issuerRef" extends NullableKeys<CreateApiTokenRecordInput> ? true : false
>;

describe("B5-DB option contracts and PATCH tri-state null preservation", () => {
  test("prose-tree create/update/list options preserve changeSummary: null, attestation null clearing, and limit: null", async () => {
    await withTestDb(async ({ sqlite, db }) => {
      const kernel = createInkadeDbKernel(sqlite, db, { slowThresholdMs: 60_000 });
      const { workspace } = await seedDefaultWorkspace(kernel, { mode: "structure_only" });
      const ownerId = asUserId("usr_opts_owner");

      const doc = await kernel.proseTree.createDocument(
        workspace.id,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Tri-state Doc",
          contentMarkdown: "Initial body",
        },
        {
          actorType: "human",
          actorId: ownerId,
          trustTier: "owner_authored",
          changeSummary: null,
        },
      );
      const revRow = sqlite
        .query<{ change_summary: string | null }, [string]>(
          "SELECT change_summary FROM document_revisions WHERE document_id = ? ORDER BY version DESC LIMIT 1",
        )
        .get(doc.id);
      expect(revRow?.change_summary).toBe("Initial version");

      const attestedAt = "2026-07-01T00:00:00.000Z";
      const attestedHash = computeGuidanceContentHash(doc.title, doc.contentMarkdown);
      const attested = await kernel.proseTree.updateDocument(
        workspace.id,
        doc.id,
        { pinned: true },
        {
          actorType: "human",
          actorId: ownerId,
          trustTier: "owner_authored",
          ownerAttestedAt: attestedAt,
          ownerAttestedBy: ownerId,
          ownerAttestedHash: attestedHash,
        },
      );
      expect(attested.ownerAttestedAt).toBe(attestedAt);
      expect(attested.ownerAttestedBy).toBe(ownerId);
      expect(attested.ownerAttestedHash).toBe(attestedHash);

      // Omitting attestation fields preserves them.
      const preserved = await kernel.proseTree.updateDocument(
        workspace.id,
        doc.id,
        { icon: "book" },
        {
          actorType: "human",
          actorId: ownerId,
          trustTier: "owner_authored",
        },
      );
      expect(preserved.ownerAttestedAt).toBe(attestedAt);
      expect(preserved.ownerAttestedBy).toBe(ownerId);
      expect(preserved.ownerAttestedHash).toBe(attestedHash);

      // Explicit null clears attestation fields.
      const cleared = await kernel.proseTree.updateDocument(
        workspace.id,
        doc.id,
        { icon: null },
        {
          actorType: "human",
          actorId: ownerId,
          trustTier: "owner_authored",
          ownerAttestedAt: null,
          ownerAttestedBy: null,
          ownerAttestedHash: null,
        },
      );
      expect(cleared.icon).toBeUndefined();
      expect(cleared.ownerAttestedAt).toBeUndefined();
      expect(cleared.ownerAttestedBy).toBeUndefined();
      expect(cleared.ownerAttestedHash).toBeUndefined();
      const clearedRow = sqlite
        .query<
          {
            icon: string | null;
            owner_attested_at: string | null;
            owner_attested_by: string | null;
            owner_attested_hash: string | null;
          },
          [string]
        >(
          "SELECT icon, owner_attested_at, owner_attested_by, owner_attested_hash FROM documents WHERE id = ?",
        )
        .get(doc.id);
      expect(clearedRow).toEqual({
        icon: null,
        owner_attested_at: null,
        owner_attested_by: null,
        owner_attested_hash: null,
      });

      // ListDocumentsOptions.limit: null returns every matching row without default 100 cap.
      const unlimited = await kernel.proseTree.listDocuments(workspace.id, { limit: null });
      expect(unlimited.some((item) => item.id === doc.id)).toBe(true);
    });
  });

  test("work UpdateTaskRepoOptions and workspace-auth CreateApiTokenRecordInput preserve explicit null semantics", async () => {
    await withTestDb(async ({ sqlite, db }) => {
      const kernel = createInkadeDbKernel(sqlite, db, { slowThresholdMs: 60_000 });
      const { workspace } = await seedDefaultWorkspace(kernel, { mode: "structure_only" });
      const states = await kernel.work.listWorkflowStates(workspace.id);
      const completedState = states.find((s) => s.category === "completed");
      const todoState = states.find((s) => s.category === "unstarted") ?? states[0];
      expect(completedState).toBeDefined();
      expect(todoState).toBeDefined();

      const first = await kernel.work.createTask(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Task One",
      });
      const second = await kernel.work.createTask(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Task Two",
      });

      const ts = "2026-07-02T00:00:00.000Z";
      const populated = await kernel.work.updateTask(
        workspace.id,
        first.id,
        {},
        {
          statusId: completedState!.id,
          completedAt: ts,
          canceledAt: ts,
          cancelRevertStatusId: todoState!.id,
          spawnedNextTaskId: second.id,
        },
      );
      expect(populated.completedAt).toBe(ts);
      expect(populated.canceledAt).toBe(ts);
      expect(populated.cancelRevertStatusId).toBe(todoState!.id);
      expect(populated.spawnedNextTaskId).toBe(second.id);

      const kept = await kernel.work.updateTask(workspace.id, first.id, { title: "Task One v2" }, {});
      expect(kept.completedAt).toBe(ts);
      expect(kept.cancelRevertStatusId).toBe(todoState!.id);
      expect(kept.spawnedNextTaskId).toBe(second.id);

      const cleared = await kernel.work.updateTask(
        workspace.id,
        first.id,
        {},
        {
          completedAt: null,
          canceledAt: null,
          cancelRevertStatusId: null,
          spawnedNextTaskId: null,
        },
      );
      expect(cleared.completedAt).toBeNull();
      expect(cleared.canceledAt).toBeNull();
      expect(cleared.cancelRevertStatusId).toBeNull();
      expect(cleared.spawnedNextTaskId).toBeNull();

      const tokenWithNullIssuer = await kernel.workspaceAuth.createApiToken(workspace.id, {
        name: "null-issuer",
        tokenHash: "hash_null_issuer_b5db",
        tokenPrefix: "ink_b5a",
        issuerRef: null,
        scope: {
          permission: "read",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      const tokenWithIssuer = await kernel.workspaceAuth.createApiToken(workspace.id, {
        name: "set-issuer",
        tokenHash: "hash_set_issuer_b5db",
        tokenPrefix: "ink_b5b",
        issuerRef: "cli:local",
        scope: {
          permission: "read",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      const nullIssuerRow = sqlite
        .query<{ issuer_ref: string | null }, [string]>(
          "SELECT issuer_ref FROM api_tokens WHERE id = ?",
        )
        .get(tokenWithNullIssuer.id);
      const setIssuerRow = sqlite
        .query<{ issuer_ref: string | null }, [string]>(
          "SELECT issuer_ref FROM api_tokens WHERE id = ?",
        )
        .get(tokenWithIssuer.id);
      expect(nullIssuerRow?.issuer_ref).toBeNull();
      expect(tokenWithNullIssuer.issuerRef).toBeUndefined();
      expect(setIssuerRow?.issuer_ref).toBe("cli:local");
      expect(tokenWithIssuer.issuerRef).toBe("cli:local");
    });
  });

  test("object comment, link, and sync-tracker emit changelog entries using canonical sync-audit types", async () => {
    await withTestDb(async ({ sqlite, db }) => {
      const kernel = createInkadeDbKernel(sqlite, db, { slowThresholdMs: 60_000 });
      const { workspace } = await seedDefaultWorkspace(kernel, { mode: "structure_only" });
      const doc = await kernel.proseTree.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Sync Type Source Doc",
        contentMarkdown: "hello",
      });
      const comment = await kernel.object.createComment(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        targetType: "document",
        targetId: doc.id,
        authorType: "human",
        authorName: "Owner",
        bodyMarkdown: "Comment body",
      });
      const link = await kernel.object.createLink(workspace.id, {
        srcType: "document",
        srcId: doc.id,
        srcSpaceId: DEFAULT_SPACE_IDS.research,
        dstType: "document",
        dstUnresolvedKey: "future-doc",
      });

      const state: SyncWorkspaceStateRecord | null = await kernel.syncAudit.getWorkspaceState(
        workspace.id,
      );
      expect(state).not.toBeNull();
      expect(state!.currentSeq).toBeGreaterThan(0);

      const commentEntry: SyncChangeRecordInput = {
        entityType: "entity_comment",
        entityId: comment.id,
        op: "put",
        scopeRootType: "document",
        scopeRootId: doc.id,
        spaceId: DEFAULT_SPACE_IDS.research,
      };
      const linkEntry: SyncChangeRecordInput = {
        entityType: "entity_link",
        entityId: link.id,
        op: "put",
        scopeRootType: "document",
        scopeRootId: doc.id,
        spaceId: DEFAULT_SPACE_IDS.research,
      };
      expect(commentEntry.entityType).toBe("entity_comment");
      expect(linkEntry.entityType).toBe("entity_link");

      const changes = sqlite
        .query<{ entity_type: string; entity_id: string }, [string]>(
          "SELECT entity_type, entity_id FROM sync_changelog WHERE workspace_id = ?",
        )
        .all(workspace.id);
      expect(changes.some((c) => c.entity_type === "entity_comment" && c.entity_id === comment.id)).toBe(
        true,
      );
      expect(changes.some((c) => c.entity_type === "entity_link" && c.entity_id === link.id)).toBe(
        true,
      );
    });
  });
});

// Keep type-only assertion aliases referenced so strict unused-locals checks remain happy.
export type _B5DbOptionContractProofs = readonly [
  _ObjectsListQueryHasNoNull,
  _CreateExtendsBase,
  _UpdateExtendsBase,
  _UpdateDocAttestationNullable,
  _CreateDocChangeSummaryNullable,
  _ListDocsLimitNullable,
  _UpdateTaskTriStateNullable,
  _CreateApiTokenIssuerNullable,
];
