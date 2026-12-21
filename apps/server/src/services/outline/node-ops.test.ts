import { describe, expect, spyOn, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";
import { createNodeOp } from "./node-ops.ts";
import type { OutlineServiceDeps } from "./types.ts";

registerAutoCleanup();

describe("outline createNodeOp revision audit snapshot", () => {
  test("reads authoritative pre-mutation version inside transaction so concurrent writes do not skew beforeRevisionId", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-outline-node-audit-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Audit Version Outline",
      contentMarkdown: "",
    });
    expect(doc.version).toBe(1);

    // First node: baseline v1 -> v2.
    await instance.services.outline.createNode(owner, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "Initial node",
    });
    const revV2 = await instance.kernel.proseTree.getRevision(doc.id, 2);
    expect(revV2).not.toBeNull();

    // Simulate a concurrent write bumping doc version v2 -> v3 after createNodeOp reads doc
    // outside the transaction but before entering tx.runInTx.
    let injectedConcurrentBump = false;
    const origRunInTx = instance.kernel.tx.runInTx.bind(instance.kernel.tx);
    const txSpy = spyOn(instance.kernel.tx, "runInTx").mockImplementation(async (fn) => {
      if (!injectedConcurrentBump) {
        injectedConcurrentBump = true;
        await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
          documentId: doc.id,
          parentNodeId: null,
          contentMarkdown: "Concurrent outsider node",
        });
      }
      return origRunInTx(fn);
    });
    const deps: OutlineServiceDeps = {
      kernel: instance.kernel,
      sseHub: instance.sseHub,
      auditService: instance.services.audit,
    };

    const created = await (async () => {
      try {
        return await createNodeOp(deps, owner, {
          documentId: doc.id,
          parentNodeId: null,
          contentMarkdown: "Target audited node",
        });
      } finally {
        txSpy.mockRestore();
      }
    })();

    expect(injectedConcurrentBump).toBe(true);
    const revV3 = await instance.kernel.proseTree.getRevision(doc.id, 3);
    const revV4 = await instance.kernel.proseTree.getRevision(doc.id, 4);
    expect(revV3).not.toBeNull();
    expect(revV4).not.toBeNull();

    const logs = await instance.kernel.syncAudit.listAuditLogs(owner.workspaceId, { limit: 20 });
    const targetLog = logs.find(
      (entry) =>
        entry.documentId === doc.id && Boolean(entry.summary?.includes(created.id)),
    );
    expect(targetLog).toBeDefined();
    expect(targetLog?.beforeRevisionId).toBe(revV3?.id ?? null);
    expect(targetLog?.beforeRevisionId).not.toBe(revV2?.id ?? null);
    expect(targetLog?.afterRevisionId).toBe(revV4?.id ?? null);
    expect(targetLog?.reversible).toBe(true);
    expect(targetLog?.diffPreview?.oldSnippet).not.toContain("Initial node");
    expect(targetLog?.diffPreview?.newSnippet).toContain("Target audited node");
    expect(targetLog?.diffPreview?.newSnippet).not.toContain("Initial node");
  });
});
