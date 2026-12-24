import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAuditBatchId,
  asAuditLogId,
  asEntityCommentId,
  asSpaceId,
  asUserId,
  InkadeError,
  resolveScopeForWorkspaceRole,
} from "@inkade/core";
import {
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
  type SqliteDatabaseBundle,
} from "@inkade/db";
import { createExecutionContext } from "../../application/execution-context.ts";
import { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import { AuditRollbackService } from "../audit-rollback-service.ts";
import { AuditService } from "../audit-service.ts";
import { DocumentService } from "../document-service.ts";
import type { OutlineService } from "../outline-service.ts";

const bundles: SqliteDatabaseBundle[] = [];

afterEach(() => {
  while (bundles.length > 0) {
    bundles.pop()?.sqlite.close();
  }
});

async function setupFixture() {
  const bundle = createSqliteDatabase(":memory:");
  bundles.push(bundle);
  const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
  await seedDefaultWorkspace(kernel);
  const sseHub = new SseHub({ spaces: kernel });
  const auditService = new AuditService(kernel);
  const documentService = new DocumentService(kernel, sseHub, undefined, auditService);
  const outlineStub = {
    restoreRevisionSnapshot: () => Promise.reject(new Error("unused")),
  } as unknown as OutlineService;
  const rollbackService = new AuditRollbackService({
    kernel,
    auditService,
    documentService,
    outlineService: outlineStub,
    sseHub,
  });

  const owner: Principal = {
    kind: "user",
    userId: asUserId("usr_local_owner"),
    workspaceId: DEFAULT_WORKSPACE_ID,
    workspaceRole: "owner",
    scope: resolveScopeForWorkspaceRole("owner"),
    actorType: "human",
    actorId: asUserId("usr_local_owner"),
  };

  const spaceA = await kernel.workspaceAuth.createSpace(DEFAULT_WORKSPACE_ID, { name: "Space A" });
  const spaceB = await kernel.workspaceAuth.createSpace(DEFAULT_WORKSPACE_ID, { name: "Space B" });

  const makeToken = (id: string, spaceIds: readonly ReturnType<typeof asSpaceId>[], permission: "read" | "write" | "admin", denyHardDelete = true): Principal => ({
    kind: "token",
    tokenId: asApiTokenId(id),
    tokenName: `Token ${id}`,
    workspaceId: DEFAULT_WORKSPACE_ID,
    scope: { permission, spaceIds: [...spaceIds], includeDescendants: true, denyHardDelete },
    actorType: "agent",
    actorId: asApiTokenId(id),
  });

  return { kernel, auditService, documentService, rollbackService, owner, spaceA, spaceB, makeToken };
}

describe("S5.1 blind-review adversarial security & preview parity regressions", () => {
  test("Seat2 P1-1: soft-deleted comment in Space B returns 404 (not 409 oracle), preview redacts actorNames, zero-space/all-redacted returns 404", async () => {
    const { kernel, rollbackService, spaceA, spaceB, makeToken } = await setupFixture();
    const docB = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: spaceB.id,
      kind: "article",
      title: "Secret Doc B",
      contentMarkdown: "secret",
    });
    const commentB = await kernel.object.createComment(DEFAULT_WORKSPACE_ID, {
      targetType: "document",
      targetId: docB.id,
      spaceId: spaceB.id,
      bodyMarkdown: "SECRET_COMMENT_B",
      authorType: "human",
      authorId: "usr_local_owner",
      authorName: "Owner",
    });
    await kernel.object.deleteComment(DEFAULT_WORKSPACE_ID, commentB.id);

    const batchId = asAuditBatchId(`bat_comment_b_${Date.now()}`);
    const commentLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "token",
      tokenId: asApiTokenId("tok_secret_b_actor"),
      tokenName: "SECRET_ACTOR_B_DO_NOT_LEAK",
      transport: "mcp",
      action: "entity_comment.update",
      resource: `entity_comment:${commentB.id}`,
      spaceId: spaceB.id,
      entityType: "entity_comment",
      entityId: commentB.id,
      batchId,
      decision: "allowed",
      reversible: true,
      undoPayload: {
        kind: "entity_comment_restore",
        commentId: commentB.id,
        spaceId: spaceB.id,
        targetType: "document",
        targetId: docB.id,
        parentId: null,
        anchorKind: commentB.anchorKind,
        color: commentB.color,
        bodyMarkdown: "prior secret comment",
        status: "open",
        version: commentB.version,
      },
      summary: "SECRET_SUMMARY_B",
    });

    const readOnlyA = makeToken("tok_read_a", [spaceA.id], "read");
    const zeroSpace = makeToken("tok_zero", [], "read");

    // Single rollback on Space B soft-deleted comment must return 404 NOT_FOUND (no 409 oracle).
    let singleErr: unknown;
    try {
      await rollbackService.rollback(readOnlyA, commentLog.id);
    } catch (err) {
      singleErr = err;
    }
    expect(singleErr).toBeInstanceOf(InkadeError);
    expect((singleErr as InkadeError).code).toBe("NOT_FOUND");

    // Zero-space token calling previewBatchRollback must fail closed with 404.
    let zeroErr: unknown;
    try {
      await rollbackService.previewBatchRollback(zeroSpace, batchId);
    } catch (err) {
      zeroErr = err;
    }
    expect(zeroErr).toBeInstanceOf(InkadeError);
    expect((zeroErr as InkadeError).code).toBe("NOT_FOUND");

    // Scoped token where ALL entries in batch are redacted must fail closed with 404.
    let allRedactedErr: unknown;
    try {
      await rollbackService.previewBatchRollback(readOnlyA, batchId);
    } catch (err) {
      allRedactedErr = err;
    }
    expect(allRedactedErr).toBeInstanceOf(InkadeError);
    expect((allRedactedErr as InkadeError).code).toBe("NOT_FOUND");

    // When a visible entry in Space A coexists with redacted Space B entry, actorNames/action/objectType MUST NOT leak Space B.
    const docA = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: spaceA.id,
      kind: "article",
      title: "Visible Doc A",
      contentMarkdown: "ok",
    });
    await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "token",
      tokenId: asApiTokenId("tok_actor_a"),
      tokenName: "Actor A",
      transport: "mcp",
      action: "document.create",
      resource: `document:${docA.id}`,
      spaceId: spaceA.id,
      documentId: docA.id,
      entityType: "document",
      entityId: docA.id,
      batchId,
      decision: "allowed",
      reversible: true,
    });
    const writeA = makeToken("tok_write_a", [spaceA.id], "write");
    const mixedPreview = await rollbackService.previewBatchRollback(writeA, batchId);
    expect(mixedPreview.redactedCount).toBe(1);
    expect(mixedPreview.actorNames).toEqual(["Actor A"]);
    expect(mixedPreview.actorNames).not.toContain("SECRET_ACTOR_B_DO_NOT_LEAK");
    const serialized = JSON.stringify(mixedPreview);
    expect(serialized).not.toContain("SECRET_ACTOR_B_DO_NOT_LEAK");
    expect(serialized).not.toContain(commentB.id);
    expect(serialized).not.toContain("entity_comment");
    expect(mixedPreview.canExecuteBatch).toBe(false);
    expect(mixedPreview.blockingReasonCode).toBe("PERMISSION_NARROWED");
  });

  test("Seat2 P1-2: doc created in Space B then moved to Space A blocks writeA on both preview and rollbackBatch", async () => {
    const { kernel, documentService, auditService, rollbackService, owner, spaceA, spaceB, makeToken } = await setupFixture();
    const doc = await documentService.createDocument(owner, {
      spaceId: spaceB.id,
      kind: "article",
      title: "Moved Secret Doc",
      contentMarkdown: "v1",
    });
    const batchId = asAuditBatchId(`bat_moved_${Date.now()}`);
    const ctx = createExecutionContext({ transport: "mcp", batchId, executionMode: "autonomous" });
    await auditService.recordCapturedEvent(
      owner,
      {
        action: "document.create",
        resource: `document:${doc.id}`,
        spaceId: spaceB.id,
        documentId: doc.id,
        entityType: "document",
        entityId: doc.id,
        entityVersionBefore: null,
        entityVersionAfter: doc.version,
        reversible: true,
        summary: "Created in B",
      },
      ctx,
    );
    await kernel.proseTree.updateDocument(DEFAULT_WORKSPACE_ID, doc.id, { spaceId: spaceA.id });

    const writeA = makeToken("tok_move_write_a", [spaceA.id], "write");
    let previewErr: unknown;
    try {
      await rollbackService.previewBatchRollback(writeA, batchId);
    } catch (err) {
      previewErr = err;
    }
    expect(previewErr).toBeInstanceOf(InkadeError);
    expect((previewErr as InkadeError).code).toBe("NOT_FOUND");

    let rollbackErr: unknown;
    try {
      await rollbackService.rollbackBatch(writeA, batchId);
    } catch (err) {
      rollbackErr = err;
    }
    expect(rollbackErr).toBeInstanceOf(InkadeError);
    expect((rollbackErr as InkadeError).code).toBe("NOT_FOUND");

    // Trashed created document is classified as ENTITY_TRASHED + canExecuteBatch: false by owner preview.
    await kernel.proseTree.trashDocument(DEFAULT_WORKSPACE_ID, doc.id);
    const ownerPreview = await rollbackService.previewBatchRollback(owner, batchId);
    expect(ownerPreview.irreversible.some((i) => i.reasonCode === "ENTITY_TRASHED")).toBe(true);
    expect(ownerPreview.canExecuteBatch).toBe(false);
    expect(ownerPreview.blockingReasonCode).toBe("ENTITY_TRASHED");
  });

  test("Seat1 P1-1 & P2-1: non-empty space preview returns NON_EMPTY_SPACE and rollbackBatch throws CONFLICT; missing readable entity returns ENTITY_NOT_FOUND", async () => {
    const { kernel, rollbackService, owner, spaceA } = await setupFixture();
    const createdSpace = await kernel.workspaceAuth.createSpace(DEFAULT_WORKSPACE_ID, {
      name: "Non-Empty Created Space",
    });
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: createdSpace.id,
      kind: "article",
      title: "Blocker Doc",
      contentMarkdown: "keeps space non-empty",
    });

    const nonEmptyBatch = asAuditBatchId(`bat_nonempty_space_${Date.now()}`);
    await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "space.create",
      resource: `space:${createdSpace.id}`,
      spaceId: createdSpace.id,
      entityType: "space",
      entityId: createdSpace.id,
      batchId: nonEmptyBatch,
      decision: "allowed",
      reversible: true,
    });

    const spacePreview = await rollbackService.previewBatchRollback(owner, nonEmptyBatch);
    expect(spacePreview.irreversible.some((i) => i.reasonCode === "NON_EMPTY_SPACE")).toBe(true);
    expect(spacePreview.canExecuteBatch).toBe(false);
    expect(spacePreview.blockingReasonCode).toBe("NON_EMPTY_SPACE");

    let rollbackErr: unknown;
    try {
      await rollbackService.rollbackBatch(owner, nonEmptyBatch);
    } catch (err) {
      rollbackErr = err;
    }
    expect(rollbackErr).toBeInstanceOf(InkadeError);
    expect((rollbackErr as InkadeError).code).toBe("CONFLICT");

    // Seat1 P2-1: deleted comment inside readable Space A reports ENTITY_NOT_FOUND (not PERMISSION_NARROWED).
    const missingCommentId = asEntityCommentId("cmt_already_gone_1");
    const missingBatch = asAuditBatchId(`bat_missing_cmt_${Date.now()}`);
    await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "entity_comment.create",
      resource: `entity_comment:${missingCommentId}`,
      spaceId: spaceA.id,
      entityType: "entity_comment",
      entityId: missingCommentId,
      batchId: missingBatch,
      decision: "allowed",
      reversible: true,
      undoPayload: {
        kind: "entity_comment_delete",
        commentId: missingCommentId,
      },
    });
    const missingPreview = await rollbackService.previewBatchRollback(owner, missingBatch);
    expect(missingPreview.redactedCount).toBe(0);
    expect(missingPreview.irreversible.some((i) => i.reasonCode === "ENTITY_NOT_FOUND")).toBe(true);
    expect(missingPreview.canExecuteBatch).toBe(false);
    expect(DEFAULT_SPACE_IDS.research).toBeTruthy();
  });

  test("r2 blind-review P1s: wildcard+empty deny-all tokens return 404, and hidden unsupported/denied entries redact actor & action", async () => {
    const { kernel, documentService, auditService, rollbackService, owner, spaceA, spaceB, makeToken } =
      await setupFixture();
    const docA = await documentService.createDocument(owner, {
      spaceId: spaceA.id,
      kind: "article",
      title: "Visible Doc A",
      contentMarkdown: "hello A",
    });

    // 1. Batch containing ONLY an unsupported/denied Space B entry -> Space A token must get 404 (not 200 leaking actor/action).
    const hiddenOnlyBatch = asAuditBatchId(`bat_hidden_unsupported_${Date.now()}`);
    await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "token",
      tokenId: asApiTokenId("tok_secret_unsupported"),
      tokenName: "SECRET_ACTOR_UNSUPPORTED",
      transport: "mcp",
      action: "secret.custom_action",
      resource: "document:doc_secret_b_1",
      spaceId: spaceB.id,
      entityType: "document",
      entityId: "doc_secret_b_1",
      batchId: hiddenOnlyBatch,
      decision: "denied",
      reversible: false,
    });
    const readOnlyA = makeToken("tok_read_only_a_r2", [spaceA.id], "read");
    let hiddenErr: unknown;
    try {
      await rollbackService.previewBatchRollback(readOnlyA, hiddenOnlyBatch);
    } catch (err) {
      hiddenErr = err;
    }
    expect(hiddenErr).toBeInstanceOf(InkadeError);
    expect((hiddenErr as InkadeError).code).toBe("NOT_FOUND");

    // 2. Mixed batch: visible Doc A + hidden Space B unsupported entry -> Space A token sees Doc A, hidden entry redacted with zero actor/action leak.
    const mixedUnsupportedBatch = asAuditBatchId(`bat_mixed_unsupported_${Date.now()}`);
    const ctx = createExecutionContext({ transport: "mcp", batchId: mixedUnsupportedBatch, executionMode: "autonomous" });
    await auditService.recordCapturedEvent(
      owner,
      {
        action: "document.create",
        resource: `document:${docA.id}`,
        spaceId: spaceA.id,
        documentId: docA.id,
        entityType: "document",
        entityId: docA.id,
        entityVersionBefore: null,
        entityVersionAfter: docA.version,
        reversible: true,
        summary: "Created A",
      },
      ctx,
    );
    await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "token",
      tokenId: asApiTokenId("tok_secret_unsupported"),
      tokenName: "SECRET_ACTOR_UNSUPPORTED",
      transport: "mcp",
      action: "secret.custom_action",
      resource: "document:doc_secret_b_2",
      spaceId: spaceB.id,
      entityType: "document",
      entityId: "doc_secret_b_2",
      batchId: mixedUnsupportedBatch,
      decision: "allowed",
      reversible: false,
    });
    const writeA = makeToken("tok_write_a_r2", [spaceA.id], "write");
    const mixedPreview = await rollbackService.previewBatchRollback(writeA, mixedUnsupportedBatch);
    expect(mixedPreview.reversible).toHaveLength(1);
    expect(mixedPreview.redactedCount).toBe(1);
    expect(mixedPreview.actorNames).not.toContain("SECRET_ACTOR_UNSUPPORTED");
    const redactedItem = mixedPreview.irreversible.find((i) => i.reasonCode === "PERMISSION_NARROWED");
    expect(redactedItem).toBeDefined();
    expect(redactedItem?.actorName).toBeNull();
    expect(redactedItem?.action).toBe("redacted");
    expect(redactedItem?.objectType).toBeNull();

    // 3. Wildcard spaceIds:"*" combined with empty tagAllowlist:[] or allowedEntityTypes:[] must fail closed with 404.
    const starEmptyTagId = asApiTokenId("tok_star_empty_tag");
    const starEmptyTag: Principal = {
      kind: "token",
      workspaceId: DEFAULT_WORKSPACE_ID,
      tokenId: starEmptyTagId,
      tokenName: "star-empty-tag",
      actorType: "agent",
      actorId: starEmptyTagId,
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        tagAllowlist: [],
        denyHardDelete: true,
      },
    };
    const starEmptyTypeId = asApiTokenId("tok_star_empty_type");
    const starEmptyType: Principal = {
      kind: "token",
      workspaceId: DEFAULT_WORKSPACE_ID,
      tokenId: starEmptyTypeId,
      tokenName: "star-empty-type",
      actorType: "agent",
      actorId: starEmptyTypeId,
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        allowedEntityTypes: [],
        denyHardDelete: true,
      },
    };
    for (const deniedToken of [starEmptyTag, starEmptyType]) {
      let err: unknown;
      try {
        await rollbackService.previewBatchRollback(deniedToken, mixedUnsupportedBatch);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(InkadeError);
      expect((err as InkadeError).code).toBe("NOT_FOUND");
    }
  });

  test("historical entry.spaceId authorization blocks task rollback after a space move and redacts hidden Conflict entries", async () => {
    const { kernel, documentService, auditService, rollbackService, owner, spaceA, spaceB, makeToken } =
      await setupFixture();

    const task = await kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: spaceB.id,
      title: "Moved task",
    });
    const updatedTask = await kernel.work.updateTask(DEFAULT_WORKSPACE_ID, task.id, {
      title: "Updated in B",
    });
    const taskBatch = asAuditBatchId(`bat_task_move_${Date.now()}`);
    await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "task.update",
      resource: `task:${task.id}`,
      spaceId: spaceB.id,
      entityType: "task",
      entityId: task.id,
      entityVersionBefore: task.version,
      entityVersionAfter: updatedTask.version,
      batchId: taskBatch,
      decision: "allowed",
      reversible: true,
      undoPayload: {
        kind: "task_restore",
        taskId: task.id,
        spaceId: spaceB.id,
        priorTrashedAt: null,
        priorFields: { title: task.title },
      },
    });
    await kernel.work.updateTask(DEFAULT_WORKSPACE_ID, task.id, { spaceId: spaceA.id });
    const writeA = makeToken("tok_hist_write_a", [spaceA.id], "write");
    let previewErr: unknown;
    try {
      await rollbackService.previewBatchRollback(writeA, taskBatch);
    } catch (err) {
      previewErr = err;
    }
    expect(previewErr).toBeInstanceOf(InkadeError);
    expect((previewErr as InkadeError).code).toBe("NOT_FOUND");
    let rollbackErr: unknown;
    try {
      await rollbackService.rollbackBatch(writeA, taskBatch);
    } catch (err) {
      rollbackErr = err;
    }
    expect(rollbackErr).toBeInstanceOf(InkadeError);
    expect((rollbackErr as InkadeError).code).toBe("NOT_FOUND");

    const docA = await documentService.createDocument(owner, {
      spaceId: spaceA.id,
      kind: "article",
      title: "Visible Doc A",
      contentMarkdown: "body A",
    });
    const docB = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: spaceA.id,
      kind: "article",
      title: "Comment host A",
      contentMarkdown: "body",
    });
    const comment = await kernel.object.createComment(DEFAULT_WORKSPACE_ID, {
      targetType: "document",
      targetId: docB.id,
      spaceId: spaceA.id,
      bodyMarkdown: "soft-deleted owner comment",
      authorType: "human",
      authorId: "usr_local_owner",
      authorName: "Owner",
    });
    await kernel.object.deleteComment(DEFAULT_WORKSPACE_ID, comment.id);
    const conflictBatch = asAuditBatchId(`bat_conflict_redact_${Date.now()}`);
    const ctx = createExecutionContext({
      transport: "mcp",
      batchId: conflictBatch,
      executionMode: "autonomous",
    });
    await auditService.recordCapturedEvent(
      owner,
      {
        action: "document.create",
        resource: `document:${docA.id}`,
        spaceId: spaceA.id,
        documentId: docA.id,
        entityType: "document",
        entityId: docA.id,
        entityVersionBefore: null,
        entityVersionAfter: docA.version,
        reversible: true,
        summary: "Visible A",
      },
      ctx,
    );
    await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "entity_comment.create",
      resource: `entity_comment:${comment.id}`,
      spaceId: spaceA.id,
      entityType: "entity_comment",
      entityId: comment.id,
      batchId: conflictBatch,
      decision: "allowed",
      reversible: true,
      undoPayload: {
        kind: "entity_comment_restore",
        commentId: comment.id,
        spaceId: spaceA.id,
        targetType: "document",
        targetId: docB.id,
        parentId: null,
        anchorKind: comment.anchorKind,
        color: comment.color,
        bodyMarkdown: comment.bodyMarkdown,
        status: "open",
        version: comment.version,
      },
    });
    const trustScoped: Principal = {
      ...writeA,
      scope: { ...writeA.scope, allowedTrustTiers: ["owner_authored"] },
    };
    const preview = await rollbackService.previewBatchRollback(trustScoped, conflictBatch);
    expect(preview.redactedCount).toBeGreaterThanOrEqual(1);
    expect(
      preview.irreversible.some(
        (item) => item.reasonCode === "ENTITY_TRASHED" && item.target?.entityId === comment.id,
      ),
    ).toBe(false);
  });

  test("EXT-29: inspectLinkUndo and inspectWorkflowStateUndo return 404 for both existing and missing hidden-space entities", async () => {
    const { kernel, rollbackService, spaceA, spaceB, makeToken } = await setupFixture();
    const docB = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: spaceB.id,
      kind: "article",
      title: "Hidden Doc EXT29",
      contentMarkdown: "secret",
    });
    const linkB = await kernel.object.createLink(DEFAULT_WORKSPACE_ID, {
      srcType: "document",
      srcId: docB.id,
      srcSpaceId: spaceB.id,
      dstType: "document",
      dstId: docB.id,
      dstSpaceId: spaceB.id,
      relationKind: "relates_to",
    });
    const wfStateB = await kernel.work.createWorkflowState(DEFAULT_WORKSPACE_ID, {
      scopeType: "space",
      scopeId: spaceB.id,
      name: "Hidden Stage",
      category: "started",
    });

    const existingLinkLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "entity_link.create",
      resource: `entity_link:${linkB.id}`,
      spaceId: spaceB.id,
      entityType: "entity_link",
      entityId: linkB.id,
      decision: "allowed",
      reversible: true,
      undoPayload: { kind: "entity_link_delete", linkId: linkB.id },
    });
    const missingLinkLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "entity_link.create",
      resource: "entity_link:lnk_does_not_exist",
      spaceId: spaceB.id,
      entityType: "entity_link",
      entityId: "lnk_does_not_exist",
      decision: "allowed",
      reversible: true,
      undoPayload: { kind: "entity_link_delete", linkId: "lnk_does_not_exist" as typeof linkB.id },
    });
    const existingWfLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "workflow_state.create",
      resource: `workflow_state:${wfStateB.id}`,
      spaceId: spaceB.id,
      entityType: "workflow_state",
      entityId: wfStateB.id,
      decision: "allowed",
      reversible: true,
      undoPayload: {
        kind: "workflow_state_delete",
        stateId: wfStateB.id,
        fallbackStateId: wfStateB.id,
      },
    });
    const missingWfLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "workflow_state.create",
      resource: "workflow_state:wst_does_not_exist",
      spaceId: spaceB.id,
      entityType: "workflow_state",
      entityId: "wst_does_not_exist",
      decision: "allowed",
      reversible: true,
      undoPayload: {
        kind: "workflow_state_delete",
        stateId: "wst_does_not_exist" as typeof wfStateB.id,
        fallbackStateId: wfStateB.id,
      },
    });

    const writeA = makeToken("tok_write_a_ext29", [spaceA.id], "write");
    for (const log of [existingLinkLog, missingLinkLog, existingWfLog, missingWfLog]) {
      let caught: unknown;
      try {
        await rollbackService.rollback(writeA, log.id);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(InkadeError);
      expect((caught as InkadeError).code).toBe("NOT_FOUND");
    }
  });

  test("F-P1-16: single rollback blinds cross-space irreversible/reversible audit entries before reversible checks", async () => {
    const { kernel, rollbackService, spaceA, spaceB, makeToken } = await setupFixture();
    const docB = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: spaceB.id,
      kind: "article",
      title: "Hidden Rollback Doc B",
      contentMarkdown: "hidden",
    });
    const irreversibleLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "entity_link.create",
      resource: "entity_link:lnk_secret_b",
      spaceId: spaceB.id,
      entityType: "entity_link",
      entityId: "lnk_secret_b",
      decision: "allowed",
      reversible: false,
      irreversibleReason: "entity_link.create is not reversible",
    });
    const reversibleDocLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "document.create",
      resource: `document:${docB.id}`,
      spaceId: spaceB.id,
      documentId: docB.id,
      entityType: "document",
      entityId: docB.id,
      decision: "allowed",
      reversible: true,
    });
    const tokenA = makeToken("tok_fp116_read_a", [spaceA.id], "read");
    for (const logId of [irreversibleLog.id, reversibleDocLog.id, asAuditLogId("aud_zzzzzzzzzzzz9999")]) {
      let caught: unknown;
      try {
        await rollbackService.rollback(tokenA, logId);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(InkadeError);
      const inkadeErr = caught as InkadeError;
      expect(inkadeErr.code).toBe("NOT_FOUND");
      expect(inkadeErr.message).toBe(`Audit log "${logId}" not found`);
      expect(inkadeErr.message).not.toContain("entity_link.create");
    }
  });
});
