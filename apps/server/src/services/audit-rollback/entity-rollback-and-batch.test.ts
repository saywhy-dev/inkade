import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAuditBatchId,
  asDocumentId,
  asUserId,
  createId,
  ID_PREFIXES,
  InkadeError,
  isReversibleEntityAuditEntry,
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
import { AuditRollbackService, CREATED_ENTITY_ACTIONS } from "../audit-rollback-service.ts";
import { AuditService } from "../audit-service.ts";
import { DocumentService } from "../document-service.ts";
import type { OutlineService } from "../outline-service.ts";
import { TaskService } from "../task-service.ts";

const bundles: SqliteDatabaseBundle[] = [];

afterEach(() => {
  while (bundles.length > 0) {
    bundles.pop()?.sqlite.close();
  }
});

async function setupAuditFixture() {
  const bundle = createSqliteDatabase(":memory:");
  bundles.push(bundle);
  const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
  await seedDefaultWorkspace(kernel);
  const sseHub = new SseHub({ spaces: kernel });
  const auditService = new AuditService(kernel);
  const documentService = new DocumentService(kernel, sseHub, undefined, auditService);
  const outlineStub = {
    restoreRevisionSnapshot: () => Promise.reject(new Error("Outline restore unused in article+task test")),
  } as unknown as OutlineService;

  const rollbackService = new AuditRollbackService({
    kernel,
    auditService,
    documentService,
    outlineService: outlineStub,
    sseHub,
  });

  const tokenId = asApiTokenId("tok_rollback_agent");
  const agent: Principal = {
    kind: "token",
    tokenId,
    tokenName: "Rollback Agent",
    workspaceId: DEFAULT_WORKSPACE_ID,
    scope: resolveScopeForWorkspaceRole("editor"),
    actorType: "agent",
    actorId: tokenId,
  };

  return { kernel, auditService, documentService, rollbackService, agent };
}

describe("AuditService + AuditRollbackService + patchSection", () => {
  test("uses explicit CREATED_ENTITY_ACTIONS allowlist and rejects get_* or non-allowlisted actions", async () => {
    const { kernel, agent } = await setupAuditFixture();
    const dummyId = createId(ID_PREFIXES.task);

    expect(CREATED_ENTITY_ACTIONS.has("task.create")).toBe(true);
    const nonReversibleGet = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "token",
      tokenId: agent.tokenId,
      tokenName: agent.tokenName,
      transport: "mcp",
      action: "non_reversible_probe",
      resource: `task:${dummyId}`,
      entityType: "task",
      entityId: dummyId,
      decision: "allowed",
      reversible: true,
    });
    expect(isReversibleEntityAuditEntry(nonReversibleGet)).toBe(false);
  });

  test("rolls back single task update, detects version conflict radar, and supports force override", async () => {
    const { kernel, auditService, rollbackService, agent } = await setupAuditFixture();
    const task = await kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Original title",
      priority: "p2",
    });
    const updatedTask = await kernel.work.updateTask(DEFAULT_WORKSPACE_ID, task.id, {
      title: "Agent title",
      priority: "p1",
    });

    const recorded = await auditService.recordCapturedEvent(agent, {
      action: "task.update",
      resource: `task:${task.id}`,
      spaceId: task.spaceId,
      entityType: "task",
      entityId: task.id,
      entityVersionBefore: task.version,
      entityVersionAfter: updatedTask.version,
      reversible: true,
      undoPayload: {
        kind: "task_restore",
        taskId: task.id,
        spaceId: task.spaceId,
        priorTrashedAt: null,
        priorFields: {
          title: task.title,
          priority: task.priority,
        },
      },
      summary: "Agent updated task",
    });
    expect(recorded).toBeTruthy();

    // External conflicting mutation bumps version past entityVersionAfter
    await kernel.work.updateTask(DEFAULT_WORKSPACE_ID, task.id, { title: "External edit" });

    let conflictErr: unknown;
    try {
      await rollbackService.rollback(agent, recorded.id);
    } catch (err) {
      conflictErr = err;
    }
    expect(conflictErr).toMatchObject({ code: "VERSION_CONFLICT" });

    const forced = await rollbackService.rollback(agent, recorded.id, { force: true });
    expect(forced.target).toEqual({ entityType: "task", entityId: task.id });
    const restoredTask = await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, task.id);
    expect(restoredTask?.title).toBe("Original title");
    expect(restoredTask?.priority).toBe("p2");
  });

  test("atomically rolls back multi-entity batch across document + task and validates patchSection typed fences", async () => {
    const { kernel, auditService, documentService, rollbackService, agent } = await setupAuditFixture();
    const owner: Principal = {
      kind: "user",
      userId: asUserId("usr_local_owner"),
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "owner",
      scope: resolveScopeForWorkspaceRole("owner"),
      actorType: "human",
      actorId: asUserId("usr_local_owner"),
    };

    const doc = await documentService.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Batch Rollback Spec",
      contentMarkdown: [
        "# Spec",
        "",
        "```inkade-task",
        '{"id":"tsk_demo_1","title":"Check fence"}',
        "```",
        "",
        "## Notes",
        "",
        "Initial notes.",
      ].join("\n"),
    });

    // Patching malformed inkade-view fence must fail with VALIDATION_ERROR
    let fenceErr: unknown;
    try {
      await documentService.patchDocumentSection(owner, doc.id, {
        headingPath: "Notes",
        markdown: "Updated\n\n```inkade-view\nnot-valid-json\n```",
      });
    } catch (err) {
      fenceErr = err;
    }
    expect(fenceErr).toBeInstanceOf(InkadeError);

    // Valid section patch preserves inkade-task fence
    const batchId = asAuditBatchId(`batch_${createId(ID_PREFIXES.auditBatch)}`);
    const ctx = createExecutionContext({ transport: "mcp", batchId, executionMode: "autonomous" });
    await documentService.patchDocumentSection(
      agent,
      doc.id,
      { headingPath: "Notes", markdown: "Agent notes inside batch." },
      ctx,
    );
    const createdTask = await kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Created inside batch",
    });
    await auditService.recordCapturedEvent(
      agent,
      {
        action: "task.create",
        resource: `task:${createdTask.id}`,
        spaceId: createdTask.spaceId,
        entityType: "task",
        entityId: createdTask.id,
        entityVersionBefore: null,
        entityVersionAfter: createdTask.version,
        reversible: true,
        undoPayload: { kind: "task_delete", taskId: createdTask.id },
        summary: "Created task inside batch",
      },
      ctx,
    );

    // Agent with denyHardDelete cannot purge newly created tasks in rollback; owner performs 1-click batch rollback
    let hardDeleteErr: unknown;
    try {
      await rollbackService.rollbackBatch(agent, batchId);
    } catch (err) {
      hardDeleteErr = err;
    }
    expect(hardDeleteErr).toMatchObject({ code: "HARD_DELETE_BLOCKED" });

    const rolledBatch = await rollbackService.rollbackBatch(owner, batchId);
    expect(rolledBatch.rolledBackCount).toBeGreaterThanOrEqual(2);
    expect(rolledBatch.items.length).toBeGreaterThanOrEqual(2);
    const postDoc = await kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, doc.id);
    expect(postDoc?.contentMarkdown).toContain("Initial notes.");
    const deletedTask = await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, createdTask.id);
    expect(deletedTask).toBeNull();
  });

  test("records reversible task_delete/task_restore undoPayloads across TaskService write paths and atomically rolls back batchUpdateTasks", async () => {
    const { kernel, auditService, rollbackService, agent, sseHub } = await (async () => {
      const base = await setupAuditFixture();
      const extraSse = new SseHub({ spaces: base.kernel });
      return { ...base, sseHub: extraSse };
    })();
    const taskService = new TaskService({
      kernel,
      sseHub,
      auditService,
    });

    const ownerId = asUserId("usr_local_owner");
    const owner: Principal = {
      kind: "user",
      userId: ownerId,
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "owner",
      scope: resolveScopeForWorkspaceRole("owner"),
      actorType: "human",
      actorId: ownerId,
    };

    const batchCreateId = asAuditBatchId(`bat_task_create_${Date.now()}`);
    const t1 = await taskService.createTask(
      agent,
      { spaceId: DEFAULT_SPACE_IDS.inbox, title: "Batch Rollback One", priority: "p1", scheduledDate: "2026-12-15" },
      createExecutionContext({ transport: "mcp", batchId: batchCreateId }),
    );
    const t2 = await taskService.createTask(
      agent,
      { spaceId: DEFAULT_SPACE_IDS.inbox, title: "Batch Rollback Two", priority: "p2", scheduledDate: null },
      createExecutionContext({ transport: "mcp", batchId: batchCreateId }),
    );

    const createLogs = await kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, { batchId: batchCreateId });
    expect(createLogs.filter((l) => l.entityType === "task" && l.undoPayload?.kind === "task_delete")).toHaveLength(2);

    const batchUpdateId = asAuditBatchId(`bat_task_multi_${Date.now()}`);
    const batchResult = await taskService.batchUpdateTasks(
      agent,
      { taskIds: [t1.id, t2.id], priority: "p4", scheduledDate: "2026-12-22" },
      createExecutionContext({ transport: "rest", batchId: batchUpdateId }),
    );
    expect(batchResult.updated).toHaveLength(2);

    const batchUpdateLogs = await kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, { batchId: batchUpdateId });
    expect(batchUpdateLogs).toHaveLength(2);
    expect(
      batchUpdateLogs.every(
        (l) => l.entityType === "task" && l.reversible === true && l.undoPayload?.kind === "task_restore",
      ),
    ).toBe(true);

    const rolledMulti = await rollbackService.rollbackBatch(agent, batchUpdateId);
    expect(rolledMulti.rolledBackCount).toBe(2);
    const afterT1 = await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, t1.id);
    const afterT2 = await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, t2.id);
    expect(afterT1?.priority).toBe("p1");
    expect(afterT1?.scheduledDate).toBe("2026-12-15");
    expect(afterT2?.priority).toBe("p2");
    expect(afterT2?.scheduledDate).toBeNull();

    const rescheduleBatchId = asAuditBatchId(`bat_task_resched_${Date.now()}`);
    await taskService.rescheduleTask(
      agent,
      { taskId: t1.id, scheduledDate: "2026-12-30" },
      createExecutionContext({ transport: "rest", batchId: rescheduleBatchId }),
    );
    await rollbackService.rollbackBatch(agent, rescheduleBatchId);
    expect((await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, t1.id))?.scheduledDate).toBe("2026-12-15");

    const trashBatchId = asAuditBatchId(`bat_task_trash_${Date.now()}`);
    await taskService.deleteTask(agent, t2.id, undefined, createExecutionContext({ transport: "rest", batchId: trashBatchId }));
    expect((await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, t2.id))?.trashedAt).not.toBeNull();
    await rollbackService.rollbackBatch(agent, trashBatchId);
    expect((await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, t2.id))?.trashedAt).toBeNull();

    const driftGuard = await rollbackService.rollbackBatch(owner, batchCreateId);
    expect(driftGuard.conflicts).toHaveLength(2);

    const forcedCreateRollback = await rollbackService.rollbackBatch(owner, batchCreateId, {
      force: true,
    });
    expect(forcedCreateRollback.rolledBackCount).toBe(2);
    expect(await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, t1.id)).toBeNull();
    expect(await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, t2.id)).toBeNull();
  });

  test("B1 visibility-first rollback: hidden task/project/space return NOT_FOUND even with denyHardDelete=true, while visible document_purge enforces HARD_DELETE_BLOCKED", async () => {
    const { kernel, rollbackService } = await setupAuditFixture();
    const ownerId = asUserId("usr_local_owner");
    const owner: Principal = {
      kind: "user",
      userId: ownerId,
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "owner",
      scope: resolveScopeForWorkspaceRole("owner"),
      actorType: "human",
      actorId: ownerId,
    };
    const secretSpace = await kernel.workspaceAuth.createSpace(DEFAULT_WORKSPACE_ID, {
      name: "Hidden Rollback Space",
    });
    const hiddenTask = await kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: secretSpace.id,
      title: "Secret task",
      priority: "p2",
    });
    const hiddenProject = await kernel.work.createProject(DEFAULT_WORKSPACE_ID, {
      spaceId: secretSpace.id,
      name: "Secret project",
      slug: "secret-project-b1",
      keyPrefix: "SECB1",
    });
    const visibleDoc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Visible Created Doc",
      contentMarkdown: "hello",
    });
    const taskLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "task.create",
      resource: `task:${hiddenTask.id}`,
      spaceId: secretSpace.id,
      entityType: "task",
      entityId: hiddenTask.id,
      decision: "allowed",
      reversible: true,
      undoPayload: { kind: "task_delete", taskId: hiddenTask.id },
    });
    const projectLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "project.create",
      resource: `project:${hiddenProject.id}`,
      spaceId: secretSpace.id,
      entityType: "project",
      entityId: hiddenProject.id,
      decision: "allowed",
      reversible: true,
      undoPayload: { kind: "project_delete", projectId: hiddenProject.id },
    });
    const spaceLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "space.create",
      resource: `space:${secretSpace.id}`,
      spaceId: secretSpace.id,
      entityType: "space",
      entityId: secretSpace.id,
      decision: "allowed",
      reversible: true,
    });
    const docLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "document.create",
      resource: `document:${visibleDoc.id}`,
      spaceId: DEFAULT_SPACE_IDS.research,
      documentId: visibleDoc.id,
      entityType: "document",
      entityId: visibleDoc.id,
      decision: "allowed",
      reversible: true,
    });

    const scopedDeny: Principal = {
      kind: "token",
      tokenId: asApiTokenId("tok_rollback_scoped_deny"),
      tokenName: "scoped-deny",
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
      actorType: "agent",
      actorId: asApiTokenId("tok_rollback_scoped_deny"),
    };
    const scopedWriteDenyHard: Principal = {
      ...scopedDeny,
      tokenId: asApiTokenId("tok_rollback_write_deny_hard"),
      actorId: asApiTokenId("tok_rollback_write_deny_hard"),
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    };
    const scopedWriteAllowHard: Principal = {
      ...scopedDeny,
      tokenId: asApiTokenId("tok_rollback_write_allow_hard"),
      actorId: asApiTokenId("tok_rollback_write_allow_hard"),
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: false,
      },
    };

    for (const log of [taskLog, projectLog, spaceLog]) {
      let err: unknown;
      try {
        await rollbackService.rollback(scopedDeny, log.id);
      } catch (caught) {
        err = caught;
      }
      expect(err).toBeInstanceOf(InkadeError);
      expect((err as InkadeError).code).toBe("NOT_FOUND");
    }

    // Default rollback uses soft-delete compensation (write permission, never requires hard_delete).
    let docReadOnlyErr: unknown;
    try {
      await rollbackService.rollback(scopedDeny, docLog.id);
    } catch (caught) {
      docReadOnlyErr = caught;
    }
    expect(docReadOnlyErr).toMatchObject({ code: "FORBIDDEN" });

    // Explicit purgeCreated: true still enforces HARD_DELETE_BLOCKED / FORBIDDEN.
    let docDenyPurgeErr: unknown;
    try {
      await rollbackService.rollback(scopedDeny, docLog.id, { purgeCreated: true });
    } catch (caught) {
      docDenyPurgeErr = caught;
    }
    expect(docDenyPurgeErr).toMatchObject({ code: "HARD_DELETE_BLOCKED" });

    let docAllowNonAdminPurgeErr: unknown;
    try {
      await rollbackService.rollback(scopedWriteAllowHard, docLog.id, { purgeCreated: true });
    } catch (caught) {
      docAllowNonAdminPurgeErr = caught;
    }
    expect(docAllowNonAdminPurgeErr).toMatchObject({ code: "FORBIDDEN" });

    // Regular write token with denyHardDelete: true safely moves created document to Trash and keeps it restorable.
    const softRolled = await rollbackService.rollback(scopedWriteDenyHard, docLog.id);
    expect(softRolled.compensationMode).toBe("move_to_trash");
    expect(softRolled.trashedDocumentId).toBe(visibleDoc.id);
    const trashedDoc = await kernel.proseTree.getDocumentById(owner.workspaceId, visibleDoc.id);
    expect(trashedDoc?.trashedAt).not.toBeNull();
    const restoredDoc = await kernel.proseTree.restoreDocument(owner.workspaceId, visibleDoc.id);
    expect(restoredDoc.trashedAt).toBeNull();

    expect((await kernel.work.getTaskById(owner.workspaceId, hiddenTask.id))?.id).toBe(hiddenTask.id);
  });

  test("previewBatchRollback classifies reversible, needs_comparison, irreversible, and redacts out-of-scope entries", async () => {
    const { kernel, auditService, documentService, rollbackService, agent } = await setupAuditFixture();
    const ownerId = asUserId("usr_local_owner");
    const owner: Principal = {
      kind: "user",
      userId: ownerId,
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "owner",
      scope: resolveScopeForWorkspaceRole("owner"),
      actorType: "human",
      actorId: ownerId,
    };
    const secretSpace = await kernel.workspaceAuth.createSpace(DEFAULT_WORKSPACE_ID, {
      name: "Top Secret Space",
    });
    const secretDoc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: secretSpace.id,
      kind: "article",
      title: "SECRET_TITLE_DO_NOT_LEAK",
      contentMarkdown: "top secret",
    });
    const createdDoc = await documentService.createDocument(agent, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Agent Created Draft",
      contentMarkdown: "draft body",
    });
    const updatedDoc = await documentService.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Doc With Human Followup",
      contentMarkdown: "# Intro\n\nOriginal paragraph.",
    });
    const missingRevDoc = await documentService.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Doc Missing Revision",
      contentMarkdown: "initial",
    });

    const batchId = asAuditBatchId(`bat_preview_${Date.now()}`);
    const ctx = createExecutionContext({ transport: "mcp", batchId, executionMode: "autonomous" });

    // Created doc entry (reversible via move_to_trash even when denyHardDelete: true)
    await auditService.recordCapturedEvent(
      agent,
      {
        action: "document.create",
        resource: `document:${createdDoc.id}`,
        spaceId: createdDoc.spaceId,
        documentId: createdDoc.id,
        entityType: "document",
        entityId: createdDoc.id,
        entityVersionBefore: null,
        entityVersionAfter: createdDoc.version,
        reversible: true,
        summary: "Created draft in batch",
      },
      ctx,
    );

    // Updated doc entry inside batch + subsequent human edit outside batch
    await documentService.updateDocument(
      agent,
      updatedDoc.id,
      { contentMarkdown: "# Intro\n\nAgent paragraph." },
      ctx,
    );
    await documentService.updateDocument(owner, updatedDoc.id, {
      contentMarkdown: "# Intro\n\nHuman follow-up edit.",
    });

    // Missing revision evidence entry
    await auditService.recordCapturedEvent(
      agent,
      {
        action: "document.update",
        resource: `document:${missingRevDoc.id}`,
        spaceId: missingRevDoc.spaceId,
        documentId: missingRevDoc.id,
        entityType: "document",
        entityId: missingRevDoc.id,
        entityVersionBefore: 1,
        entityVersionAfter: 2,
        beforeRevisionId: null,
        reversible: true,
        summary: "Update without beforeRevisionId",
      },
      ctx,
    );

    // Out-of-scope secret entry
    await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "document.create",
      resource: `document:${secretDoc.id}`,
      spaceId: secretSpace.id,
      documentId: secretDoc.id,
      entityType: "document",
      entityId: secretDoc.id,
      batchId,
      decision: "allowed",
      reversible: true,
      summary: "SECRET_SUMMARY_DO_NOT_LEAK",
    });

    // Already reversed entry
    const alreadyReversed = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "token",
      tokenId: agent.tokenId,
      tokenName: agent.tokenName,
      transport: "mcp",
      action: "document.create",
      resource: `document:${createdDoc.id}`,
      spaceId: createdDoc.spaceId,
      documentId: createdDoc.id,
      entityType: "document",
      entityId: createdDoc.id,
      batchId,
      decision: "allowed",
      reversible: true,
      summary: "Duplicate already reversed",
    });
    const marker = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "audit.rollback",
      resource: `audit:${alreadyReversed.id}`,
      entityType: "document",
      entityId: createdDoc.id,
      decision: "allowed",
      reversible: false,
      summary: "Prior rollback marker",
    });
    await kernel.syncAudit.markAuditLogsReversed(DEFAULT_WORKSPACE_ID, [alreadyReversed.id], marker.id);

    const researchWriterDenyHard: Principal = {
      kind: "token",
      tokenId: asApiTokenId("tok_preview_writer"),
      tokenName: "Preview Writer",
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
      actorType: "agent",
      actorId: asApiTokenId("tok_preview_writer"),
    };

    const preview = await rollbackService.previewBatchRollback(researchWriterDenyHard, batchId);
    expect(preview.hasCreatedDocuments).toBe(true);
    expect(preview.createdDocumentCompensation).toBe("move_to_trash");
    expect(preview.callerDenyHardDelete).toBe(true);
    expect(preview.skippedAlreadyReversedCount).toBe(1);
    expect(preview.redactedCount).toBe(1);

    expect(
      preview.reversible.some(
        (item) => item.target?.entityId === createdDoc.id && item.compensation === "move_to_trash",
      ),
    ).toBe(true);

    const conflictItem = preview.needsComparison.find(
      (item) => item.target?.entityId === updatedDoc.id,
    );
    expect(conflictItem).toBeDefined();
    expect(conflictItem?.compensation).toBe("restore_revision");
    expect(conflictItem?.latestHumanEditAt).not.toBeNull();
    expect(conflictItem?.conflictReason).toBeTruthy();

    expect(
      preview.irreversible.some(
        (item) => item.target?.entityId === missingRevDoc.id && item.reasonCode === "REVISION_MISSING",
      ),
    ).toBe(true);
    expect(
      preview.irreversible.some((item) => item.reasonCode === "ALREADY_REVERSED"),
    ).toBe(true);

    // Zero secret title/space/ID leakage in redacted item
    const serialized = JSON.stringify(preview);
    expect(serialized).not.toContain("SECRET_TITLE_DO_NOT_LEAK");
    expect(serialized).not.toContain(secretDoc.id);
    expect(serialized).not.toContain(secretSpace.id);
    const redactedItem = preview.irreversible.find(
      (item) => item.reasonCode === "PERMISSION_NARROWED",
    );
    expect(redactedItem?.target).toBeNull();
    expect(redactedItem?.targetTitle).toBeNull();
    expect(redactedItem?.actorName).toBeNull();
    expect(redactedItem?.action).toBe("redacted");
    expect(redactedItem?.objectType).toBeNull();
    expect(preview.canExecuteBatch).toBe(false);
    expect(preview.blockingReasonCode).not.toBeNull();

    // Non-forced rollback preserves human edits (no overwrite)
    const noOverwrite = await rollbackService.rollbackBatch(owner, batchId);
    expect(noOverwrite.conflicts.some((c) => c.target.entityId === updatedDoc.id)).toBe(true);
    const preservedDoc = await kernel.proseTree.getDocumentById(owner.workspaceId, updatedDoc.id);
    expect(preservedDoc?.contentMarkdown).toContain("Human follow-up edit.");

    // Soft-delete rollback of created doc alone succeeds for write+denyHardDelete token and stays restorable
    const softBatchId = asAuditBatchId(`bat_soft_doc_${Date.now()}`);
    const softCtx = createExecutionContext({ transport: "mcp", batchId: softBatchId, executionMode: "autonomous" });
    const softDoc = await documentService.createDocument(
      researchWriterDenyHard,
      { spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Soft Undo Doc", contentMarkdown: "keep in trash" },
      softCtx,
    );
    await auditService.recordCapturedEvent(
      researchWriterDenyHard,
      {
        action: "document.create",
        resource: `document:${softDoc.id}`,
        spaceId: softDoc.spaceId,
        documentId: softDoc.id,
        entityType: "document",
        entityId: softDoc.id,
        entityVersionBefore: null,
        entityVersionAfter: softDoc.version,
        reversible: true,
        summary: "Created soft undo doc",
      },
      softCtx,
    );
    const softRes = await rollbackService.rollbackBatch(researchWriterDenyHard, softBatchId);
    expect(softRes.trashedDocumentIds).toContain(softDoc.id);
    expect(softRes.deletedDocumentIds).toBeUndefined();
    expect((await kernel.proseTree.getDocumentById(owner.workspaceId, softDoc.id))?.trashedAt).not.toBeNull();
    // Repeat rollback is idempotent and skips already reversed entries
    const repeatRes = await rollbackService.rollbackBatch(researchWriterDenyHard, softBatchId);
    expect(repeatRes.rolledBackCount).toBe(0);
    expect(repeatRes.skippedAlreadyReversedCount).toBeGreaterThanOrEqual(1);
    // Recoverable from Trash
    const recovered = await kernel.proseTree.restoreDocument(owner.workspaceId, softDoc.id);
    expect(recovered.trashedAt).toBeNull();
  });

  test("F-P1-22: batch rollback purges batch-created docs in created spaces by default, stays atomic on external blockers, and honors hard_delete scope", async () => {
    const { kernel, rollbackService } = await setupAuditFixture();
    const owner: Principal = {
      kind: "user",
      userId: asUserId("usr_local_owner"),
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "owner",
      scope: resolveScopeForWorkspaceRole("owner"),
      actorType: "human",
      actorId: asUserId("usr_local_owner"),
    };
    const makeBatch = async (name: string) => {
      const space = await kernel.workspaceAuth.createSpace(DEFAULT_WORKSPACE_ID, { name });
      const doc1 = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: space.id,
        kind: "article",
        title: `${name} Doc 1`,
        contentMarkdown: "one",
      });
      const doc2 = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: space.id,
        kind: "article",
        title: `${name} Doc 2`,
        contentMarkdown: "two",
      });
      const batchId = asAuditBatchId(`bat_fp122_${name}_${Date.now()}_${Math.random()}`);
      await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
        principalKind: "user",
        transport: "rest",
        action: "space.create",
        resource: `space:${space.id}`,
        spaceId: space.id,
        entityType: "space",
        entityId: space.id,
        batchId,
        decision: "allowed",
        reversible: true,
      });
      for (const doc of [doc1, doc2]) {
        await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
          principalKind: "user",
          transport: "rest",
          action: "document.create",
          resource: `document:${doc.id}`,
          spaceId: space.id,
          documentId: doc.id,
          entityType: "document",
          entityId: doc.id,
          batchId,
          decision: "allowed",
          reversible: true,
        });
      }
      return { space, doc1, doc2, batchId };
    };

    const clean = await makeBatch("Vault");
    const preview = await rollbackService.previewBatchRollback(owner, clean.batchId);
    expect(preview.irreversible.some((i) => i.reasonCode === "NON_EMPTY_SPACE")).toBe(false);
    expect(preview.canExecuteBatch).toBe(true);
    const rolled = await rollbackService.rollbackBatch(owner, clean.batchId);
    expect(rolled.deletedSpaceIds).toContain(clean.space.id);
    const deletedDocIds = rolled.deletedDocumentIds ?? [];
    expect(deletedDocIds).toContain(clean.doc1.id);
    expect(deletedDocIds).toContain(clean.doc2.id);
    expect(await kernel.workspaceAuth.getSpaceById(DEFAULT_WORKSPACE_ID, clean.space.id)).toBeNull();
    expect(await kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, clean.doc1.id)).toBeNull();
    expect(await kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, clean.doc2.id)).toBeNull();

    const denied = await makeBatch("DeniedVault");
    const writeDenyHard: Principal = {
      kind: "token",
      tokenId: asApiTokenId("tok_fp122_write_deny"),
      tokenName: "write-deny-hard",
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: {
        permission: "write",
        spaceIds: [denied.space.id],
        includeDescendants: true,
        denyHardDelete: true,
      },
      actorType: "agent",
      actorId: asApiTokenId("tok_fp122_write_deny"),
    };
    const deniedErr = await rollbackService.rollbackBatch(writeDenyHard, denied.batchId).catch(
      (err: unknown) => err,
    );
    expect(deniedErr).toBeInstanceOf(InkadeError);
    expect((deniedErr as InkadeError).code).toBe("HARD_DELETE_BLOCKED");
    expect(await kernel.workspaceAuth.getSpaceById(DEFAULT_WORKSPACE_ID, denied.space.id)).not.toBeNull();

    const mixed = await makeBatch("MixedVault");
    const externalDoc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: mixed.space.id,
      kind: "article",
      title: "External Blocker",
      contentMarkdown: "outside batch",
    });
    const mixedPreview = await rollbackService.previewBatchRollback(owner, mixed.batchId);
    expect(mixedPreview.irreversible.some((i) => i.reasonCode === "NON_EMPTY_SPACE")).toBe(true);
    const mixedErr = await rollbackService.rollbackBatch(owner, mixed.batchId).catch(
      (err: unknown) => err,
    );
    expect(mixedErr).toBeInstanceOf(InkadeError);
    expect((mixedErr as InkadeError).code).toBe("CONFLICT");
    expect(await kernel.workspaceAuth.getSpaceById(DEFAULT_WORKSPACE_ID, mixed.space.id)).not.toBeNull();
    expect(await kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, mixed.doc1.id)).not.toBeNull();
    expect(await kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, externalDoc.id)).not.toBeNull();
  });

  test("F-P1-22: pure document import batch keeps soft-delete rollback for denyHardDelete Editor tokens", async () => {
    const { kernel, auditService, documentService, rollbackService } = await setupAuditFixture();
    const batchId = asAuditBatchId(`bat_fp122_puredoc_${Date.now()}`);
    const parent: Principal = {
      kind: "token",
      tokenId: asApiTokenId("tok_fp122_editor"),
      tokenName: "editor",
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
      actorType: "agent",
      actorId: asApiTokenId("tok_fp122_editor"),
    };
    const ctx = createExecutionContext({ transport: "rest", batchId, executionMode: "autonomous" });
    const doc = await documentService.createDocument(
      parent,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Pure Doc Batch Rollback",
        contentMarkdown: "soft delete",
      },
      ctx,
    );
    await auditService.recordCapturedEvent(
      parent,
      {
        action: "document.create",
        resource: `document:${doc.id}`,
        spaceId: doc.spaceId,
        documentId: doc.id,
        entityType: "document",
        entityId: doc.id,
        entityVersionBefore: null,
        entityVersionAfter: doc.version,
        reversible: true,
        summary: "Created pure doc batch rollback",
      },
      ctx,
    );
    const rolled = await rollbackService.rollbackBatch(parent, batchId);
    expect(rolled.trashedDocumentIds ?? []).toContain(doc.id);
    const trashed = await kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, doc.id);
    expect(trashed?.trashedAt).not.toBeNull();
  });

  test("B1 blind-review P1: rollbackBatch fails closed with NOT_FOUND on pure-hidden and mixed created-doc batches without silent skip", async () => {
    const { kernel, rollbackService } = await setupAuditFixture();
    const secretSpace = await kernel.workspaceAuth.createSpace(DEFAULT_WORKSPACE_ID, {
      name: "Batch Hidden Space",
    });
    const visibleDoc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Visible Import Doc",
      contentMarkdown: "keep visible",
    });
    const hiddenDoc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: secretSpace.id,
      kind: "article",
      title: "Hidden Import Doc",
      contentMarkdown: "keep hidden",
    });
    const hiddenOnlyBatch = asAuditBatchId(`bat_hidden_only_${Date.now()}`);
    const mixedBatch = asAuditBatchId(`bat_mixed_${Date.now()}`);
    const absentHiddenBatch = asAuditBatchId(`bat_absent_hidden_${Date.now()}`);

    const hiddenOnlyLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "document.create",
      resource: `document:${hiddenDoc.id}`,
      spaceId: secretSpace.id,
      documentId: hiddenDoc.id,
      entityType: "document",
      entityId: hiddenDoc.id,
      batchId: hiddenOnlyBatch,
      decision: "allowed",
      reversible: true,
    });
    const mixedVisLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "document.create",
      resource: `document:${visibleDoc.id}`,
      spaceId: DEFAULT_SPACE_IDS.research,
      documentId: visibleDoc.id,
      entityType: "document",
      entityId: visibleDoc.id,
      batchId: mixedBatch,
      decision: "allowed",
      reversible: true,
    });
    const mixedHidLog = await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "document.create",
      resource: `document:${hiddenDoc.id}`,
      spaceId: secretSpace.id,
      documentId: hiddenDoc.id,
      entityType: "document",
      entityId: hiddenDoc.id,
      batchId: mixedBatch,
      decision: "allowed",
      reversible: true,
    });
    await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "document.create",
      resource: "document:doc_missing_in_hidden_space",
      spaceId: secretSpace.id,
      documentId: "doc_missing_in_hidden_space" as typeof hiddenDoc.id,
      entityType: "document",
      entityId: "doc_missing_in_hidden_space",
      batchId: absentHiddenBatch,
      decision: "allowed",
      reversible: true,
    });

    const researchAdmin: Principal = {
      kind: "token",
      tokenId: asApiTokenId("tok_research_admin_b1"),
      tokenName: "research-admin",
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: {
        permission: "admin",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: false,
      },
      actorType: "agent",
      actorId: asApiTokenId("tok_research_admin_b1"),
    };

    for (const batchId of [hiddenOnlyBatch, mixedBatch, absentHiddenBatch]) {
      let caught: unknown;
      try {
        await rollbackService.rollbackBatch(researchAdmin, batchId);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(InkadeError);
      expect((caught as InkadeError).code).toBe("NOT_FOUND");
    }

    // Both documents survive and no audit log in either batch was marked reversed.
    expect((await kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, visibleDoc.id))?.id).toBe(visibleDoc.id);
    expect((await kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, hiddenDoc.id))?.id).toBe(hiddenDoc.id);
    expect((await kernel.syncAudit.getAuditLogById(DEFAULT_WORKSPACE_ID, hiddenOnlyLog.id))?.reversedByAuditId).toBeNull();
    expect((await kernel.syncAudit.getAuditLogById(DEFAULT_WORKSPACE_ID, mixedVisLog.id))?.reversedByAuditId).toBeNull();
    expect((await kernel.syncAudit.getAuditLogById(DEFAULT_WORKSPACE_ID, mixedHidLog.id))?.reversedByAuditId).toBeNull();
  });

  test("AuditService captures sink fields and summarizes batches deterministically", async () => {
    const { kernel, auditService, agent } = await setupAuditFixture();
    const ownerId = asUserId("usr_local_owner");
    const owner: Principal = {
      kind: "user",
      userId: ownerId,
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "owner",
      scope: resolveScopeForWorkspaceRole("owner"),
      actorType: "human",
      actorId: ownerId,
    };

    const sink: NonNullable<ReturnType<typeof createExecutionContext>["auditSink"]> = {};
    const sinkCtx = createExecutionContext({ transport: "mcp", auditSink: sink });
    const sinkBatchId = asAuditBatchId(`bat_sink_${Date.now()}`);
    await auditService.captureOrRecord(
      agent,
      {
        batchId: sinkBatchId,
        reversible: true,
        documentId: asDocumentId("doc_sink_1"),
        fallbackAction: "document.update",
        fallbackResource: "document:doc_sink_1",
        summary: "sink update",
      },
      sinkCtx,
    );
    expect(sink.batchId).toBe(sinkBatchId);
    expect(sink.reversible).toBe(true);
    expect((sink as { entityType?: string }).entityType).toBe("document");
    expect((sink as { entityId?: string }).entityId).toBe("doc_sink_1");

    const summaryBatchId = asAuditBatchId(`bat_summary_${Date.now()}`);
    await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "document.update",
      resource: "document:doc_sum_1",
      entityType: "document",
      entityId: "doc_sum_1",
      batchId: summaryBatchId,
      decision: "allowed",
      reversible: false,
      summary: "summary line",
    });
    const nonEntityBatchId = asAuditBatchId(`bat_skip_${Date.now()}`);
    await kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "system.noop",
      resource: "system",
      batchId: nonEntityBatchId,
      decision: "allowed",
      reversible: false,
      summary: "should be skipped",
    });
    const summaries = await auditService.listBatchSummaries(owner, 20);
    expect(summaries.some((s) => s.batchId === summaryBatchId && s.summary === "summary line")).toBe(true);
    expect(summaries.some((s) => s.batchId === nonEntityBatchId)).toBe(false);
  });
});
