import { describe, expect, test } from "bun:test";
import {
  asDocumentArtifactId,
  asDocumentId,
  asSpaceId,
  InkadeError,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createServerLogger } from "../logger.ts";
import { AuditService } from "../services/audit-service.ts";
import { fixtureRegistry } from "../test/command-pipeline-fixture.ts";
import {
  buildAllowedPrincipalAuditEvent,
  buildFailurePrincipalAuditEvent,
  buildSinkAuditFields,
  extractAuditTargetIds,
  isAccessDeniedError,
  recordAuditOutcomeSafe,
  resolveDefaultAuditResource,
  resolveDynamicMutatingOp,
  runAuditedUseCase,
  type DeferredFailureAudit,
} from "./audit-runner.ts";
import { createExecutionContext, type AuditSink } from "./execution-context.ts";

const fixtures = fixtureRegistry();

function capturingLogger() {
  const chunks: string[] = [];
  const logger = createServerLogger({
    level: "debug",
    destination: {
      write(chunk: string) {
        chunks.push(chunk);
        return true;
      },
    },
  });
  return {
    logger,
    entries: (): Record<string, unknown>[] =>
      chunks
        .join("")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe("audit-runner", () => {
  test("extractAuditTargetIds extracts raw and prefixed IDs accurately", () => {
    const spaceId = DEFAULT_SPACE_IDS.research;
    const documentId = asDocumentId("doc_abc123");
    const artifactId = asDocumentArtifactId("art_xyz789");

    expect(extractAuditTargetIds({ spaceId, documentId, artifactId })).toEqual({
      spaceId,
      documentId,
      artifactId,
    });
    expect(extractAuditTargetIds({ parentId: spaceId })).toEqual({
      spaceId,
      documentId: null,
      artifactId: null,
    });
    expect(
      extractAuditTargetIds(
        { spaceId: "not-prefixed", documentId: "bad-doc", artifactId: "bad-art" },
        { requirePrefixed: true },
      ),
    ).toEqual({
      spaceId: null,
      documentId: null,
      artifactId: null,
    });
    expect(
      extractAuditTargetIds({ spaceId, documentId, artifactId }, { requirePrefixed: true }),
    ).toEqual({ spaceId, documentId, artifactId });
  });

  test("resolveDynamicMutatingOp handles dynamic read/write controls", () => {
    expect(resolveDynamicMutatingOp("get_thread_binding", {}, false)).toBe(false);
    expect(resolveDynamicMutatingOp("get_thread_binding", { consumeSteering: true }, false)).toBe(
      true,
    );
    expect(resolveDynamicMutatingOp("poll_wake_events", {}, false)).toBe(true);
    expect(resolveDynamicMutatingOp("poll_wake_events", { markDelivered: false }, false)).toBe(
      false,
    );
    expect(resolveDynamicMutatingOp("manage_object_type", { action: "list" }, true)).toBe(false);
    expect(resolveDynamicMutatingOp("manage_object_type", { action: "get" }, true)).toBe(false);
    expect(resolveDynamicMutatingOp("manage_object_type", { action: "upsert" }, true)).toBe(true);
    expect(resolveDynamicMutatingOp("manage_object", { action: "list" }, true)).toBe(false);
    expect(resolveDynamicMutatingOp("manage_object", { action: "get" }, true)).toBe(false);
    expect(resolveDynamicMutatingOp("manage_object", { action: "create" }, true)).toBe(true);
    expect(resolveDynamicMutatingOp("upsert_document", {}, true)).toBe(true);
    expect(resolveDynamicMutatingOp("list_documents", {}, false)).toBe(false);
  });

  test("resolveDefaultAuditResource prioritizes document, artifact, space, then op", () => {
    const spaceId = asSpaceId("spc_1");
    const documentId = asDocumentId("doc_1");
    const artifactId = asDocumentArtifactId("art_1");

    expect(resolveDefaultAuditResource("op", { spaceId, documentId, artifactId })).toBe(
      "document:doc_1",
    );
    expect(resolveDefaultAuditResource("op", { spaceId, documentId: null, artifactId })).toBe(
      "artifact:art_1",
    );
    expect(resolveDefaultAuditResource("op", { spaceId, documentId: null, artifactId: null })).toBe(
      "space:spc_1",
    );
    expect(
      resolveDefaultAuditResource("list_spaces", {
        spaceId: null,
        documentId: null,
        artifactId: null,
      }),
    ).toBe("op:list_spaces");
  });

  test("isAccessDeniedError matches only FORBIDDEN and HARD_DELETE_BLOCKED", () => {
    expect(isAccessDeniedError(new InkadeError("FORBIDDEN", "no"))).toBe(true);
    expect(isAccessDeniedError(new InkadeError("HARD_DELETE_BLOCKED", "no"))).toBe(true);
    expect(isAccessDeniedError(new InkadeError("NOT_FOUND", "no"))).toBe(false);
    expect(isAccessDeniedError(new Error("boom"))).toBe(false);
  });

  test("buildSinkAuditFields, allowed and failure event builders preserve sink overrides", () => {
    const sink: AuditSink = {
      action: "custom.action",
      resource: "custom:res",
      spaceId: DEFAULT_SPACE_IDS.research,
      documentId: asDocumentId("doc_override"),
      summary: "custom summary",
      reversible: true,
      irreversibleReason: null,
    };
    const targetIds = {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      documentId: null,
      artifactId: null,
    };
    const batchMeta = { batchId: null, executionMode: "autonomous" as const };

    expect(
      buildSinkAuditFields({
        transport: "mcp",
        action: "fallback.action",
        defaultResource: "op:fallback",
        targetIds,
        sink,
        batchMeta,
      }),
    ).toEqual({
      transport: "mcp",
      action: "custom.action",
      resource: "custom:res",
      spaceId: DEFAULT_SPACE_IDS.research,
      documentId: asDocumentId("doc_override"),
      batchId: null,
      executionMode: "autonomous",
    });

    expect(
      buildAllowedPrincipalAuditEvent({
        transport: "mcp",
        action: "fallback.action",
        defaultResource: "op:fallback",
        targetIds,
        sink,
        batchMeta,
      }),
    ).toMatchObject({
      decision: "allowed",
      summary: "custom summary",
      reversible: true,
      irreversibleReason: null,
    });

    expect(
      buildFailurePrincipalAuditEvent({
        transport: "rest",
        action: "doc.delete",
        defaultResource: "op:doc.delete",
        targetIds,
        sink: {},
        batchMeta,
        denied: true,
        error: new InkadeError("FORBIDDEN", "blocked"),
      }),
    ).toMatchObject({
      decision: "denied",
      reason: "blocked",
      summary: "doc.delete failed",
      reversible: false,
      irreversibleReason: "Access denied",
    });

    expect(
      buildFailurePrincipalAuditEvent({
        transport: "rest",
        action: "doc.update",
        defaultResource: "op:doc.update",
        targetIds,
        sink: {},
        batchMeta,
        denied: false,
        error: "string failure",
      }),
    ).toMatchObject({
      decision: "failed",
      reason: "string failure",
      irreversibleReason: "Operation failed",
    });
  });

  test("recordAuditOutcomeSafe returns true on success and emits structured error alert on failure", async () => {
    const f = await fixtures.next();
    const auditService = new AuditService(f.kernel);
    const { logger, entries } = capturingLogger();
    const ctx = createExecutionContext({ transport: "rest" });
    const event = buildAllowedPrincipalAuditEvent({
      transport: "rest",
      action: "test.safe",
      defaultResource: "op:test.safe",
      targetIds: { spaceId: null, documentId: null, artifactId: null },
      sink: {},
      batchMeta: auditService.ensureActiveBatchContext(f.principal, ctx),
    });

    expect(await recordAuditOutcomeSafe(auditService, f.principal, event, ctx, logger)).toBe(true);
    expect(entries()).toHaveLength(0);

    auditService.recordPrincipalEvent = () => Promise.reject(new Error("disk full"));
    expect(await recordAuditOutcomeSafe(auditService, f.principal, event, ctx, logger)).toBe(false);
    expect(entries()).toHaveLength(1);
    expect(entries()[0]).toMatchObject({
      level: 50,
      alert: "audit_persistence_failed",
      workspaceId: f.principal.workspaceId,
      action: "test.safe",
      transport: "rest",
      decision: "allowed",
      resource: "op:test.safe",
      msg: "Failed to persist audit event",
    });
  });

  test("runAuditedUseCase honors suppressAudit, deferFailureAudit, and non-masking denied alerts", async () => {
    const f = await fixtures.next();
    const auditService = new AuditService(f.kernel);
    const emptyTargets = { spaceId: null, documentId: null, artifactId: null };

    // suppressAudit writes nothing
    await runAuditedUseCase(
      {
        auditService,
        principal: f.principal,
        action: "test.suppressed",
        transport: "mcp",
        mutating: true,
        targetIds: emptyTargets,
        execCtx: createExecutionContext({ transport: "mcp", suppressAudit: true }),
      },
      () => Promise.resolve("ok"),
    );
    expect(
      (await f.kernel.syncAudit.listAuditLogs(f.workspaceId, { limit: 20 })).filter(
        (row) => row.action === "test.suppressed",
      ),
    ).toHaveLength(0);

    // mutating success writes one allowed row
    await runAuditedUseCase(
      {
        auditService,
        principal: f.principal,
        action: "test.allowed_direct",
        transport: "mcp",
        mutating: true,
        targetIds: emptyTargets,
      },
      () => Promise.resolve("ok"),
    );
    const allowedRows = (await f.kernel.syncAudit.listAuditLogs(f.workspaceId, { limit: 20 })).filter(
      (row) => row.action === "test.allowed_direct",
    );
    expect(allowedRows).toHaveLength(1);
    expect(allowedRows[0]?.decision).toBe("allowed");

    // deferFailureAudit captures without writing or setting sink.recorded
    const deferred: DeferredFailureAudit[] = [];
    const deferredSink: AuditSink = {};
    const deferredErr = await runAuditedUseCase(
      {
        auditService,
        principal: f.principal,
        action: "test.deferred",
        transport: "rest",
        mutating: true,
        targetIds: emptyTargets,
        execCtx: createExecutionContext({ transport: "rest", auditSink: deferredSink }),
        deferFailureAudit: (entry) => {
          deferred.push(entry);
        },
      },
      () => Promise.reject(new InkadeError("FORBIDDEN", "deferred denial")),
    ).then(
      () => {
        throw new Error("Expected deferred run to reject");
      },
      (err: unknown) => err,
    );
    expect(deferredErr instanceof Error ? deferredErr.message : String(deferredErr)).toContain(
      "deferred denial",
    );
    expect(deferred).toHaveLength(1);
    expect(deferred[0]?.event.decision).toBe("denied");
    expect(deferredSink.recorded).toBeUndefined();

    // non-tx denied audit write failure logs structured alert without masking FORBIDDEN
    const { logger, entries } = capturingLogger();
    auditService.recordPrincipalEvent = () => Promise.reject(new Error("audit write crashed"));
    const deniedErr = await runAuditedUseCase(
      {
        auditService,
        principal: f.principal,
        action: "test.denied_unmasked",
        transport: "mcp",
        mutating: false,
        targetIds: emptyTargets,
        logger,
      },
      () => Promise.reject(new InkadeError("FORBIDDEN", "primary denied error")),
    ).then(
      () => {
        throw new Error("Expected denied run to reject");
      },
      (err: unknown) => err,
    );
    expect(deniedErr instanceof Error ? deniedErr.message : String(deniedErr)).toContain(
      "primary denied error",
    );
    expect(entries()).toHaveLength(1);
    expect(entries()[0]).toMatchObject({
      level: 50,
      alert: "audit_persistence_failed",
      action: "test.denied_unmasked",
      decision: "denied",
    });

    fixtures.closeAll();
  });
});
