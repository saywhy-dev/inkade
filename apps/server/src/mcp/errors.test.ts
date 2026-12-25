import { describe, expect, test } from "bun:test";
import {
  asDocumentArtifactId,
  asDocumentId,
  ERROR_METADATA,
  InkadeError,
  type InkadeErrorCode,
} from "@inkade/core";
import {
  MCP_ERROR_POLICY,
  mcpFailure,
  resolveMcpConflictContext,
  type McpStructuredErrorPayload,
} from "./errors.ts";
import { ComputeJobError } from "../services/compute/compute-job-runner.ts";
import { COMPUTE_ERROR_CODES } from "../services/compute/job-protocol.ts";
import type { InkadeServices } from "../services/index.ts";
import type { Principal } from "../types.ts";

function parsePayload(result: ReturnType<typeof mcpFailure>): McpStructuredErrorPayload {
  expect(result.isError).toBe(true);
  const text = result.content[0]?.text ?? "";
  return JSON.parse(text) as McpStructuredErrorPayload;
}

describe("MCP structured error projection", () => {
  test("masks hiddenResource errors to NOT_FOUND while preserving space FORBIDDEN", () => {
    const hiddenDoc = parsePayload(
      mcpFailure(
        new InkadeError("FORBIDDEN", "Secret doc inside hidden space", {
          hiddenResource: true,
          hiddenResourceType: "document",
        }),
        { current: { title: "MUST_NOT_LEAK" } },
      ),
    );
    expect(hiddenDoc.error.code).toBe("NOT_FOUND");
    expect(hiddenDoc.error.message).toBe("Resource not found");
    expect(hiddenDoc.executionStatus).toBe("not_executed");
    expect(hiddenDoc.error.message).not.toContain("Secret doc");
    expect(hiddenDoc.current).toBeUndefined();

    const visibleWithCurrent = parsePayload(
      mcpFailure(new InkadeError("VERSION_CONFLICT", "stale"), {
        current: { version: 3 },
      }),
    );
    expect(visibleWithCurrent.current).toEqual({ version: 3 });

    const hiddenSpace = parsePayload(
      mcpFailure(
        new InkadeError("FORBIDDEN", "Space denied", {
          hiddenResource: true,
          hiddenResourceType: "space",
        }),
      ),
    );
    expect(hiddenSpace.error.code).toBe("FORBIDDEN");
    expect(hiddenSpace.error.message).toBe("Space denied");
  });

  test("redacts non-InkadeError messages so internal SQL/secret details never leak", () => {
    const leaked = parsePayload(mcpFailure(new Error("SQLITE CANARY_SECRET constraint failed")));
    expect(leaked.error.code).toBe("INTERNAL_ERROR");
    expect(leaked.error.message).toBe("Internal server error");
    expect(leaked.error.message).not.toContain("CANARY_SECRET");
    expect(leaked.error.message).not.toContain("SQLITE");
    expect(leaked.executionStatus).toBe("unknown");
  });

  test("MCP_ERROR_POLICY aligns categories with core ERROR_METADATA and references manage_object trash", () => {
    const codes = Object.keys(ERROR_METADATA) as InkadeErrorCode[];
    for (const code of codes) {
      expect(MCP_ERROR_POLICY[code].category).toBe(ERROR_METADATA[code].category);
    }
    expect(MCP_ERROR_POLICY.HARD_DELETE_BLOCKED.fix).toContain("trash_document");
    expect(MCP_ERROR_POLICY.HARD_DELETE_BLOCKED.fix).toContain("manage_object(action:'trash')");
  });

  test("resolveMcpConflictContext never echoes hidden resource details or leaks object snapshot when hidden", async () => {
    const fakeServices = {
      artifact: { getArtifact: () => Promise.resolve(null) },
      document: { getDocument: () => Promise.resolve(null) },
      objects: {
        getObject: () =>
          Promise.reject(
            new InkadeError("FORBIDDEN", "Resource not found", {
              hiddenResource: true,
              hiddenResourceType: "custom:secret",
            }),
          ),
      },
    } as unknown as InkadeServices;
    const dummyPrincipal = { workspaceId: "ws_1" } as unknown as Principal;

    const hiddenConflict = await resolveMcpConflictContext(
      fakeServices,
      dummyPrincipal,
      new InkadeError("CONFLICT", "conflict", { secretTitle: "CANARY_SECRET" }),
      { documentId: null, artifactId: null, objectId: "obj_hidden" },
    );
    expect(JSON.stringify(hiddenConflict)).not.toContain("CANARY_SECRET");

    const hiddenForbidden = await resolveMcpConflictContext(
      fakeServices,
      dummyPrincipal,
      new InkadeError("FORBIDDEN", "hidden", {
        hiddenResource: true,
        hiddenResourceType: "document",
        secretTitle: "CANARY_SECRET",
      }),
      { documentId: null, artifactId: null },
    );
    expect(hiddenForbidden).toEqual({});
  });

  test("resolveMcpConflictContext resolves artifact, document, pending-block, object, non-conflict, and non-InkadeError cases", async () => {
    const dummyPrincipal = { workspaceId: "ws_1" } as unknown as Principal;
    const artifact = {
      id: "art_1",
      documentId: "doc_1",
      title: "Chart",
      sha256: "abc",
      version: 2,
      heightPx: 300,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const doc = {
      id: "doc_1",
      title: "Spec",
      kind: "article",
      version: 4,
      updatedAt: "2026-01-02T00:00:00.000Z",
      lastEditedByType: "human",
      trashedAt: null,
      contentMarkdown: "# Hi\n\n```inkade-pending\nid: p1\nlabel: Review\nstatus: open\n```\n",
    };
    const obj = {
      id: "obj_1",
      typeId: "custom:card",
      title: "Card",
      version: 5,
      updatedAt: "2026-01-03T00:00:00.000Z",
      trashedAt: null,
    };
    const services = {
      artifact: {
        getArtifact: (_p: Principal, id: string) => Promise.resolve(id === "art_1" ? artifact : null),
      },
      document: {
        getDocument: (_p: Principal, id: string) => Promise.resolve(id === "doc_1" ? doc : null),
      },
      objects: {
        getObject: (_p: Principal, id: string) => Promise.resolve(id === "obj_1" ? obj : null),
      },
    } as unknown as InkadeServices;

    expect(
      await resolveMcpConflictContext(services, dummyPrincipal, new Error("boom"), {
        documentId: asDocumentId("doc_1"),
        artifactId: null,
      }),
    ).toEqual({});
    expect(
      await resolveMcpConflictContext(
        services,
        dummyPrincipal,
        new InkadeError("VALIDATION_ERROR", "bad"),
        { documentId: asDocumentId("doc_1"), artifactId: null },
      ),
    ).toEqual({});

    const artCtx = await resolveMcpConflictContext(
      services,
      dummyPrincipal,
      new InkadeError("VERSION_CONFLICT", "sha mismatch", { expected: "old" }),
      { documentId: null, artifactId: asDocumentArtifactId("art_1") },
    );
    expect(artCtx.current).toMatchObject({ artifactId: "art_1", sha256: "abc", details: { expected: "old" } });
    expect(artCtx.fix).toContain("ifMatchSha256");

    const artMissing = await resolveMcpConflictContext(
      services,
      dummyPrincipal,
      new InkadeError("CONFLICT", "missing", { secret: "x" }),
      { documentId: null, artifactId: asDocumentArtifactId("art_missing") },
    );
    expect(artMissing).toEqual({});

    const docNormal = await resolveMcpConflictContext(
      services,
      dummyPrincipal,
      new InkadeError("VERSION_CONFLICT", "stale"),
      { documentId: asDocumentId("doc_1"), artifactId: null },
    );
    expect(docNormal.current).toMatchObject({ documentId: "doc_1", version: 4 });
    expect((docNormal.current as Record<string, unknown>).pendingBlocks).toBeUndefined();
    expect(docNormal.fix).toBeUndefined();

    const docPending = await resolveMcpConflictContext(
      services,
      dummyPrincipal,
      new InkadeError("CONFLICT", "pending gone", { reason: "PENDING_BLOCK_NOT_FOUND" }),
      { documentId: asDocumentId("doc_1"), artifactId: null },
    );
    expect((docPending.current as Record<string, unknown>).contentMarkdown).toBeDefined();
    expect((docPending.current as Record<string, unknown>).pendingBlocks).toEqual([
      { id: "p1", label: "Review", status: "generating" },
    ]);
    expect(docPending.fix).toContain("pending block");

    const docMissing = await resolveMcpConflictContext(
      services,
      dummyPrincipal,
      new InkadeError("CONFLICT", "missing", { secret: "x" }),
      { documentId: asDocumentId("doc_missing"), artifactId: null },
    );
    expect(docMissing).toEqual({});

    const objCtx = await resolveMcpConflictContext(
      services,
      dummyPrincipal,
      new InkadeError("VERSION_CONFLICT", "stale", { expectedVersion: 1 }),
      { documentId: null, artifactId: null, objectId: "obj_1" },
    );
    expect(objCtx.current).toMatchObject({ objectId: "obj_1", version: 5, details: { expectedVersion: 1 } });
  });

  test("resolveMcpConflictContext logs unexpected database errors instead of classifying them as expected misses", async () => {
    const warnings: Array<{ readonly obj: Record<string, unknown>; readonly msg: string }> = [];
    const logger = {
      warn: (obj: Record<string, unknown>, msg: string) => {
        warnings.push({ obj, msg });
      },
    };
    const services = {
      artifact: { getArtifact: () => Promise.resolve(null) },
      document: {
        getDocument: () => Promise.reject(new Error("SQLITE_BUSY database failure")),
      },
      objects: {
        getObject: () => Promise.reject(new InkadeError("NOT_FOUND", "missing")),
      },
    } as unknown as InkadeServices;
    const principal = { workspaceId: "ws_1" } as unknown as Principal;
    const result = await resolveMcpConflictContext(
      services,
      principal,
      new InkadeError("VERSION_CONFLICT", "stale"),
      { documentId: asDocumentId("doc_1"), artifactId: null, objectId: "obj_1" },
      logger,
    );
    expect(result).toEqual({});
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.msg).toContain("unexpected error");
    expect(warnings[0]?.obj.snapshot).toBe("document");
    expect((warnings[0]?.obj.err as Error).message).toContain("SQLITE_BUSY");
  });

  test("[P1-1 v5.2] maps ComputeJobError explicitly with executionStatus not_executed and retryable preserved", () => {
    const retryableCodes = [
      COMPUTE_ERROR_CODES.ResourceLimit,
      COMPUTE_ERROR_CODES.Busy,
      COMPUTE_ERROR_CODES.QueueTimeout,
      COMPUTE_ERROR_CODES.ExecTimeout,
      COMPUTE_ERROR_CODES.Aborted,
    ] as const;
    for (const code of retryableCodes) {
      const payload = parsePayload(mcpFailure(new ComputeJobError(code, `detail for ${code}`, { retryable: true })));
      expect(payload.error.code).toBe("SERVICE_UNAVAILABLE");
      expect(payload.error.message).toContain(code);
      expect(payload.error.details).toEqual({ computeErrorCode: code, retryable: true });
      expect(payload.executionStatus).toBe("not_executed");
      expect(payload.retryable).toBe(true);
    }

    const oom = parsePayload(mcpFailure(new ComputeJobError(COMPUTE_ERROR_CODES.Oom, "child oom", { retryable: false, exitCode: 137 })));
    expect(oom.error.code).toBe("SERVICE_UNAVAILABLE");
    expect(oom.error.details).toEqual({ computeErrorCode: COMPUTE_ERROR_CODES.Oom, retryable: false });
    expect(oom.executionStatus).toBe("not_executed");
    expect(oom.retryable).toBe(false);

    const invalidReq = parsePayload(mcpFailure(new ComputeJobError(COMPUTE_ERROR_CODES.InvalidRequest, "bad req")));
    expect(invalidReq.error.code).toBe("VALIDATION_ERROR");
    expect(invalidReq.error.details).toEqual({ computeErrorCode: COMPUTE_ERROR_CODES.InvalidRequest, retryable: false });
    expect(invalidReq.executionStatus).toBe("not_executed");
    expect(invalidReq.retryable).toBe(false);
  });
});
