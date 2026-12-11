import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAuditBatchId,
  asUserId,
  createId,
  ID_PREFIXES,
  InkadeError,
  isReversibleEntityAuditEntry,
  resolveScopeForWorkspaceRole,
} from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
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

const bundles: SqliteDatabaseBundle[] = [];

afterEach(() => {
  while (bundles.length > 0) {
    bundles.pop()?.sqlite.close();
  }
});

async function setupAuditFixture() {
  const bundle = createSqliteDatabase(":memory:");
  bundles.push(bundle);
  const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
  await seedDefaultWorkspace(repos);
  const sseHub = new SseHub({ spaceRepo: repos.space });
  const auditService = new AuditService(repos.audit, repos.space);
  const documentService = new DocumentService(
    {
      tx: repos.tx,
      documentRepo: repos.document,
      outlineRepo: repos.outline,
      revisionRepo: repos.revision,
      entityLinkRepo: repos.entityLink,
      spaceRepo: repos.space,
      entityPropertyRepo: repos.entityProperty,
      attachmentRepo: repos.attachment,
      entityAttachmentRepo: repos.entityAttachment,
      ragIndexRepo: repos.ragIndex,
      searchFtsRepo: repos.searchFts,
    },
    sseHub,
    undefined,
    auditService,
  );
  const outlineStub = {
    restoreRevisionSnapshot: () => Promise.reject(new Error("Outline restore unused in article+task test")),
  } as unknown as OutlineService;

  const rollbackService = new AuditRollbackService({
    tx: repos.tx,
    auditRepo: repos.audit,
    documentRepo: repos.document,
    revisionRepo: repos.revision,
    spaceRepo: repos.space,
    entityPropertyRepo: repos.entityProperty,
    entityLinkRepo: repos.entityLink,
    entityCommentRepo: repos.entityComment,
    taskRepo: repos.task,
    projectRepo: repos.project,
    workflowStateRepo: repos.workflowState,
    entityTagRepo: repos.entityTag,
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

  return { repos, auditService, documentService, rollbackService, agent };
}

describe("AuditService + AuditRollbackService + patchSection", () => {
  test("uses explicit CREATED_ENTITY_ACTIONS allowlist and rejects get_* or non-allowlisted actions", async () => {
    const { repos, agent } = await setupAuditFixture();
    const dummyId = createId(ID_PREFIXES.task);

    expect(CREATED_ENTITY_ACTIONS.has("task.create")).toBe(true);
    const nonReversibleGet = await repos.audit.createAuditLog(DEFAULT_WORKSPACE_ID, {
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
    const { repos, auditService, rollbackService, agent } = await setupAuditFixture();
    const task = await repos.task.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Original title",
      priority: "p2",
    });
    const updatedTask = await repos.task.updateTask(DEFAULT_WORKSPACE_ID, task.id, {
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
    await repos.task.updateTask(DEFAULT_WORKSPACE_ID, task.id, { title: "External edit" });

    let conflictErr: unknown;
    try {
      await rollbackService.rollback(agent, recorded.id);
    } catch (err) {
      conflictErr = err;
    }
    expect(conflictErr).toMatchObject({ code: "VERSION_CONFLICT" });

    const forced = await rollbackService.rollback(agent, recorded.id, { force: true });
    expect(forced.target).toEqual({ entityType: "task", entityId: task.id });
    const restoredTask = await repos.task.getTaskById(DEFAULT_WORKSPACE_ID, task.id);
    expect(restoredTask?.title).toBe("Original title");
    expect(restoredTask?.priority).toBe("p2");
  });

  test("atomically rolls back multi-entity batch across document + task and validates patchSection typed fences", async () => {
    const { repos, auditService, documentService, rollbackService, agent } = await setupAuditFixture();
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
    const createdTask = await repos.task.createTask(DEFAULT_WORKSPACE_ID, {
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
    const postDoc = await repos.document.getDocumentById(DEFAULT_WORKSPACE_ID, doc.id);
    expect(postDoc?.contentMarkdown).toContain("Initial notes.");
    const deletedTask = await repos.task.getTaskById(DEFAULT_WORKSPACE_ID, createdTask.id);
    expect(deletedTask).toBeNull();
  });
});
