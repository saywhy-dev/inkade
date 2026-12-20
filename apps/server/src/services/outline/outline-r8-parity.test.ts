import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asAuditBatchId,
  asOutlineNodeId,
  createClientDeterministicId,
  ID_PREFIXES,
  renderOutlineNodesToMarkdown,
  SYNC_MAX_PROTOCOL_VERSION,
  type InkadeEvent,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { isEventVisibleToScope } from "../../realtime/scope-filter.ts";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

async function createSeededApp(prefix: string) {
  return createTestApp({ prefix, inMemory: true });
}

describe("R8 outline three-entry parity, trustTier visibility, VERSION_CONFLICT, audit, and MCP redaction", () => {
  test("R8-GAP-01: rejects non-outline documents across REST, MCP, OutlineService, and Sync V3 without existence oracle", async () => {
    const { instance } = await createSeededApp("inkade-r8-kind-");
    const owner = makeOwnerPrincipal();
    const article = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Article Not Outline",
      contentMarkdown: "# Body",
    });
    const outline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Real Outline",
      contentMarkdown: "",
    });
    const validNode = await instance.services.outline.createNode(owner, {
      documentId: outline.id,
      parentNodeId: null,
      contentMarkdown: "Valid node",
    });

    // REST POST /api/v1/outline-nodes
    const restRes = await instance.fetch(
      new Request("http://inkade.test/api/v1/outline-nodes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          documentId: article.id,
          parentNodeId: null,
          contentMarkdown: "illegal node",
        }),
      }),
    );
    expect(restRes.status).toBe(400);
    const restBody = (await restRes.json()) as { error?: { code?: string } };
    expect(restBody.error?.code).toBe("VALIDATION_ERROR");

    // MCP append_outline_node & batch_mutate_outline via /mcp JSON-RPC (respects server-services -> server-mcp boundary)
    const callMcp = async (name: string, args: Record<string, unknown>) => {
      const res = await instance.fetch(
        new Request("http://inkade.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        }),
      );
      const body = (await res.json()) as {
        result?: { isError?: boolean; content?: Array<{ text?: string }> };
      };
      const rawText = body.result?.content?.[0]?.text;
      const parsed: unknown = typeof rawText === "string" ? JSON.parse(rawText) : {};
      const errObj =
        typeof parsed === "object" && parsed !== null && "error" in parsed
          ? (parsed as { error?: { code?: string } }).error
          : undefined;
      return { isError: body.result?.isError === true, code: errObj?.code };
    };
    const mcpAppend = await callMcp("append_outline_node", {
      documentId: article.id,
      parentNodeId: null,
      contentMarkdown: "illegal mcp node",
      checked: null,
      collapsed: false,
    });
    expect(mcpAppend.isError).toBe(true);
    expect(mcpAppend.code).toBe("VALIDATION_ERROR");
    const mcpBatch = await callMcp("batch_mutate_outline", {
      documentId: article.id,
      operations: [
        {
          op: "create",
          parentNodeId: null,
          contentMarkdown: "illegal batch node",
          checked: null,
          collapsed: false,
        },
      ],
    });
    expect(mcpBatch.isError).toBe(true);
    expect(mcpBatch.code).toBe("VALIDATION_ERROR");

    // Sync V3 outline.batch
    const syncNodeId = asOutlineNodeId(createClientDeterministicId(ID_PREFIXES.outlineNode));
    const syncRes = await instance.services.syncPush.push(owner, {
      clientId: "cli_r8_kind",
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_r8_kind",
          clientId: "cli_r8_kind",
          clientSeq: 1,
          partitionKey: `doc:${article.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: article.id,
            operations: [
              {
                op: "create",
                id: syncNodeId,
                parentNodeId: null,
                contentMarkdown: "illegal sync node",
                checked: null,
                collapsed: false,
              },
            ],
          },
        },
      ],
    });
    expect(syncRes.results[0]?.status).toBe("rejected");
    expect(syncRes.results[0]?.errorCode).toBe("VALIDATION_ERROR");

    // Direct OutlineService calls including list, createMirrorNode (target/source), rollover (from/to), restoreRevisionSnapshot
    await expectInkadeError(instance.services.outline.listNodes(owner, article.id), {
      status: 400,
      code: "VALIDATION_ERROR",
    });
    await expectInkadeError(
      instance.services.outline.createMirrorNode(owner, validNode.id, {
        targetDocumentId: article.id,
        parentNodeId: null,
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      instance.services.outline.rolloverUncheckedNodes(owner, article.id, outline.id),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      instance.services.outline.rolloverUncheckedNodes(owner, outline.id, article.id),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    const articleRev = await instance.kernel.proseTree.getLatestRevision(article.id);
    expect(articleRev).not.toBeNull();
    if (articleRev) {
      await expectInkadeError(
        instance.services.outline.restoreRevisionSnapshot(owner, article.id, articleRev.id),
        { status: 400, code: "VALIDATION_ERROR" },
      );
    }

    // Seed a legacy node directly on the article via kernel to verify mutation guards
    const seededArticleNode = await instance.kernel.proseTree.createOutlineNode(
      owner.workspaceId,
      {
        documentId: article.id,
        parentNodeId: null,
        contentMarkdown: "seeded",
      },
    );
    await expectInkadeError(
      instance.services.outline.updateNode(
        owner,
        seededArticleNode.id,
        { contentMarkdown: "updated" },
        article.id,
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      instance.services.outline.moveNode(
        owner,
        seededArticleNode.id,
        { parentNodeId: null },
        article.id,
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      instance.services.outline.softDeleteNode(owner, seededArticleNode.id, article.id),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      instance.services.outline.createMirrorNode(owner, seededArticleNode.id, {
        targetDocumentId: outline.id,
        parentNodeId: null,
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    // Zero existence oracle: unauthorized caller on article gets 404 NOT_FOUND, not VALIDATION_ERROR
    const hiddenPrincipal = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.inbox],
      includeDescendants: true,
      denyHardDelete: true,
    });
    await expectInkadeError(instance.services.outline.listNodes(hiddenPrincipal, article.id), {
      status: 404,
      code: "NOT_FOUND",
    });
    await expectInkadeError(
      instance.services.outline.createNode(hiddenPrincipal, {
        documentId: article.id,
        parentNodeId: null,
        contentMarkdown: "probe",
      }),
      { status: 404, code: "NOT_FOUND" },
    );

    // Only the kernel-seeded node exists; all three entries persisted 0 nodes.
    const articleNodesAfter = await instance.kernel.proseTree.listOutlineNodes(article.id);
    expect(articleNodesAfter).toHaveLength(1);
    expect(articleNodesAfter[0]?.id).toBe(seededArticleNode.id);
  });

  test("R8-GAP-02: trustTier flows into outline SSE events and outline revision restore scope check", async () => {
    const { instance } = await createSeededApp("inkade-r8-trust-");
    const owner = makeOwnerPrincipal();
    const ownerOutline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Owner Authored Outline",
      contentMarkdown: "",
    });
    const clipOutline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "External Clip Outline",
      contentMarkdown: "",
      sourceUrl: "https://example.com/post",
    });
    expect(ownerOutline.trustTier).toBe("owner_authored");
    expect(clipOutline.trustTier).toBe("external_clip");

    const trustedEvents: InkadeEvent[] = [];
    const unsubscribe = instance.sseHub.onPublish((ev) => {
      trustedEvents.push(ev);
    });
    try {
      const ownerNode = await instance.services.outline.createNode(owner, {
        documentId: ownerOutline.id,
        parentNodeId: null,
        contentMarkdown: "v1 owner",
      });
      await instance.services.outline.updateNode(
        owner,
        ownerNode.id,
        { contentMarkdown: "v2 owner" },
        ownerOutline.id,
      );
      await instance.services.outline.createNode(owner, {
        documentId: clipOutline.id,
        parentNodeId: null,
        contentMarkdown: "v1 clip",
      });
    } finally {
      unsubscribe();
    }

    const spaces = await instance.kernel.workspaceAuth.listSpaces(owner.workspaceId, {
      includeArchived: true,
    });
    const ownerTierToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      allowedTrustTiers: ["owner_authored"],
      includeDescendants: true,
      denyHardDelete: true,
    });

    const outlineEvents = trustedEvents.filter(
      (ev) => ev.type === "entity.changed" && ev.entityType === "outline_node",
    );
    expect(outlineEvents.length).toBeGreaterThanOrEqual(3);
    const visibleToTier = outlineEvents.filter((ev) =>
      isEventVisibleToScope(ev, ownerTierToken.scope, spaces),
    );
    expect(
      visibleToTier.some((ev) => ev.documentId === ownerOutline.id && ev.trustTier === "owner_authored"),
    ).toBe(true);
    expect(visibleToTier.some((ev) => ev.documentId === clipOutline.id)).toBe(false);

    // Owner-tier token can restore owner_authored outline revision and cannot restore external_clip revision.
    const ownerRev1 = await instance.kernel.proseTree.getRevision(ownerOutline.id, 1);
    const clipRev1 = await instance.kernel.proseTree.getRevision(clipOutline.id, 1);
    expect(ownerRev1).not.toBeNull();
    expect(clipRev1).not.toBeNull();
    if (ownerRev1 && clipRev1) {
      const restored = await instance.services.outline.restoreRevisionSnapshot(
        ownerTierToken,
        ownerOutline.id,
        ownerRev1.id,
      );
      expect(restored.document.id).toBe(ownerOutline.id);

      await expectInkadeError(
        instance.services.outline.restoreRevisionSnapshot(
          ownerTierToken,
          clipOutline.id,
          clipRev1.id,
        ),
        { status: 404, code: "NOT_FOUND" },
      );
    }
  });

  test("R8-GAP-03 (D2 Option A): rejects mirror cycles and explicit self-parent cycles while detaching concurrent ancestor cycles", async () => {
    const { instance } = await createSeededApp("inkade-r8-cycle-");
    const owner = makeOwnerPrincipal();
    const docA = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Cycle A",
      contentMarkdown: "",
    });
    const docB = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Cycle B",
      contentMarkdown: "",
    });
    const nodeA = await instance.services.outline.createNode(owner, {
      documentId: docA.id,
      parentNodeId: null,
      contentMarkdown: "A",
    });
    const nodeB = await instance.services.outline.createNode(owner, {
      documentId: docB.id,
      parentNodeId: null,
      contentMarkdown: "B",
      mirrorOfNodeId: nodeA.id,
    });
    const childOfA = await instance.services.outline.createNode(owner, {
      documentId: docA.id,
      parentNodeId: nodeA.id,
      contentMarkdown: "A child",
    });

    // 1. Sync V3 indirect mirror cycle A -> B -> A rejected with INVALID_PARENT_CYCLE
    const mirrorCycleRes = await instance.services.syncPush.push(owner, {
      clientId: "cli_r8_mirror_cycle",
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_r8_mirror_cycle",
          clientId: "cli_r8_mirror_cycle",
          clientSeq: 1,
          partitionKey: `doc:${docA.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: docA.id,
            operations: [{ op: "update", nodeId: nodeA.id, mirrorOfNodeId: nodeB.id }],
          },
        },
      ],
    });
    expect(mirrorCycleRes.results[0]?.status).toBe("rejected");
    expect(mirrorCycleRes.results[0]?.errorCode).toBe("INVALID_PARENT_CYCLE");
    expect(
      (await instance.kernel.proseTree.getOutlineNodeById(docA.id, nodeA.id))?.mirrorOfNodeId ?? null,
    ).toBeNull();

    // 2. Sync V3 explicit self-parent cycle rejected with INVALID_PARENT_CYCLE
    const selfParentRes = await instance.services.syncPush.push(owner, {
      clientId: "cli_r8_self_parent",
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_r8_self_parent",
          clientId: "cli_r8_self_parent",
          clientSeq: 1,
          partitionKey: `doc:${docA.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: docA.id,
            operations: [{ op: "move", nodeId: nodeA.id, parentNodeId: nodeA.id }],
          },
        },
      ],
    });
    expect(selfParentRes.results[0]?.status).toBe("rejected");
    expect(selfParentRes.results[0]?.errorCode).toBe("INVALID_PARENT_CYCLE");

    // 3. Cross-device concurrent ancestor cycle (move nodeA under childOfA) converges: applied + warning + root
    const ancestorCycleRes = await instance.services.syncPush.push(owner, {
      clientId: "cli_r8_ancestor_cycle",
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_r8_ancestor_cycle",
          clientId: "cli_r8_ancestor_cycle",
          clientSeq: 1,
          partitionKey: `doc:${docA.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: docA.id,
            operations: [{ op: "move", nodeId: nodeA.id, parentNodeId: childOfA.id }],
          },
        },
      ],
    });
    expect(ancestorCycleRes.results[0]?.status).toBe("applied");
    expect((ancestorCycleRes.results[0]?.warnings ?? []).length).toBeGreaterThan(0);
    expect(
      (await instance.kernel.proseTree.getOutlineNodeById(docA.id, nodeA.id))?.parentNodeId,
    ).toBeNull();
  });

  test("R8-GAP-04: expectedVersion mismatch uniformly returns 409 VERSION_CONFLICT with expectedVersion/actualVersion", async () => {
    const { instance } = await createSeededApp("inkade-r8-ver-");
    const owner = makeOwnerPrincipal();
    const article = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Ver Article",
      contentMarkdown: "v1",
    });
    const articleV2 = await instance.services.document.updateDocument(owner, article.id, {
      contentMarkdown: "v2",
    });
    const outline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Ver Outline",
      contentMarkdown: "",
    });
    await instance.services.outline.createNode(owner, {
      documentId: outline.id,
      parentNodeId: null,
      contentMarkdown: "n1",
    });
    const outlineAfter = await instance.kernel.proseTree.getDocumentById(
      owner.workspaceId,
      outline.id,
    );
    const outlineRev1 = await instance.kernel.proseTree.getRevision(outline.id, 1);
    expect(outlineAfter).not.toBeNull();
    expect(outlineRev1).not.toBeNull();

    const errArticle = await expectInkadeError(
      instance.services.document.restoreRevision(owner, article.id, 1, { expectedVersion: 1 }),
      { status: 409, code: "VERSION_CONFLICT" },
    );
    expect(errArticle.details).toMatchObject({
      expectedVersion: 1,
      actualVersion: articleV2.version,
    });

    if (outlineAfter && outlineRev1) {
      const errOutlineDoc = await expectInkadeError(
        instance.services.document.restoreRevision(owner, outline.id, 1, { expectedVersion: 1 }),
        { status: 409, code: "VERSION_CONFLICT" },
      );
      expect(errOutlineDoc.details).toMatchObject({
        expectedVersion: 1,
        actualVersion: outlineAfter.version,
      });

      const errOutlineSnap = await expectInkadeError(
        instance.services.outline.restoreRevisionSnapshot(owner, outline.id, outlineRev1.id, undefined, {
          expectedVersion: 1,
        }),
        { status: 409, code: "VERSION_CONFLICT" },
      );
      expect(errOutlineSnap.details).toMatchObject({
        expectedVersion: 1,
        actualVersion: outlineAfter.version,
      });
    }
  });

  test("R8-GAP-05: outline rollover/move/delete audit inside tx, mirror sibling sync_changelog, batch tie-break, and outline live diff", async () => {
    const { instance, dbPath } = await createTestApp({ prefix: "inkade-r8-audit-" });
    const owner = makeOwnerPrincipal();
    const fromDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Rollover From",
      contentMarkdown: "",
    });
    const toDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Rollover To",
      contentMarkdown: "",
    });
    const unchecked = await instance.services.outline.createNode(owner, {
      documentId: fromDoc.id,
      parentNodeId: null,
      contentMarkdown: "todo rollover",
      checked: false,
    });
    const parentNode = await instance.services.outline.createNode(owner, {
      documentId: fromDoc.id,
      parentNodeId: null,
      contentMarkdown: "parent target",
    });

    await instance.services.outline.moveNode(
      owner,
      unchecked.id,
      { parentNodeId: parentNode.id },
      fromDoc.id,
    );
    const rolled = await instance.services.outline.rolloverUncheckedNodes(owner, fromDoc.id, toDoc.id);
    expect(rolled.length).toBeGreaterThanOrEqual(1);
    await instance.services.outline.softDeleteNode(owner, parentNode.id, fromDoc.id);

    const logs = await instance.kernel.syncAudit.listAuditLogs(owner.workspaceId, { limit: 100 });
    expect(logs.some((log) => log.action === "outline.move" && log.documentId === fromDoc.id)).toBe(true);
    expect(logs.some((log) => log.action === "outline.delete" && log.documentId === fromDoc.id)).toBe(true);
    expect(logs.some((log) => log.action === "outline.rollover" && log.documentId === toDoc.id)).toBe(true);

    // Deterministic batch summary tie-break when updatedAt matches
    const sameTs = "2026-08-01T12:00:00.000Z";
    await instance.kernel.syncAudit.createAuditLog(owner.workspaceId, {
      principalKind: "user",
      transport: "rest",
      action: "document.update",
      resource: `document:${fromDoc.id}`,
      spaceId: fromDoc.spaceId,
      documentId: fromDoc.id,
      entityType: "document",
      entityId: fromDoc.id,
      decision: "allowed",
      batchId: asAuditBatchId("bat_alpha"),
      reversible: false,
      summary: "alpha",
    });
    await instance.kernel.syncAudit.createAuditLog(owner.workspaceId, {
      principalKind: "user",
      transport: "rest",
      action: "document.update",
      resource: `document:${fromDoc.id}`,
      spaceId: fromDoc.spaceId,
      documentId: fromDoc.id,
      entityType: "document",
      entityId: fromDoc.id,
      decision: "allowed",
      batchId: asAuditBatchId("bat_zeta"),
      reversible: false,
      summary: "zeta",
    });
    const prepDb = new Database(dbPath);
    try {
      prepDb
        .prepare("UPDATE audit_logs SET created_at = ? WHERE batch_id IN (?, ?)")
        .run(sameTs, "bat_alpha", "bat_zeta");
    } finally {
      prepDb.close();
    }
    const batchSummaries = await instance.services.audit.listBatchSummaries(owner, 10);
    const alphaIdx = batchSummaries.findIndex((b) => b.batchId === "bat_alpha");
    const zetaIdx = batchSummaries.findIndex((b) => b.batchId === "bat_zeta");
    expect(zetaIdx).toBeGreaterThanOrEqual(0);
    expect(alphaIdx).toBeGreaterThanOrEqual(0);
    expect(zetaIdx).toBeLessThan(alphaIdx);

    // Outline metadata-only version bump: diff against live doc.version must reflect live outline nodes
    const liveDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Live Diff Outline",
      contentMarkdown: "",
    });
    await instance.services.outline.createNode(owner, {
      documentId: liveDoc.id,
      parentNodeId: null,
      contentMarkdown: "Keep this outline line",
    });
    const renamed = await instance.services.document.updateDocument(owner, liveDoc.id, {
      title: "Live Diff Outline Renamed",
    });
    const activeNodes = await instance.kernel.proseTree.listOutlineNodes(liveDoc.id);
    const expectedMd = renderOutlineNodesToMarkdown(activeNodes);
    expect(expectedMd).toContain("Keep this outline line");
    const diffRes = await instance.services.document.getRevisionDiff(
      owner,
      liveDoc.id,
      1,
      renamed.version,
    );
    expect(diffRes.diff.unifiedPatch).toContain("Keep this outline line");
    expect(diffRes.diff.additions).toBeGreaterThan(0);

    // Sync V3 mirror sibling update records sync_changelog for sibling while writing 0 audit_logs
    const srcDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Sync Mirror Src",
      contentMarkdown: "",
    });
    const sibDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Sync Mirror Sib",
      contentMarkdown: "",
    });
    const srcNode = await instance.services.outline.createNode(owner, {
      documentId: srcDoc.id,
      parentNodeId: null,
      contentMarkdown: "before mirror",
    });
    await instance.services.outline.createMirrorNode(owner, srcNode.id, {
      targetDocumentId: sibDoc.id,
      parentNodeId: null,
    });
    const auditBeforeSync = (
      await instance.kernel.syncAudit.listAuditLogs(owner.workspaceId, { limit: 500 })
    ).length;
    const stateBeforeSync = await instance.kernel.syncAudit.ensureWorkspaceState(owner.workspaceId);
    const pushRes = await instance.services.syncPush.push(owner, {
      clientId: "cli_r8_mirror_chg",
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_r8_mirror_chg",
          clientId: "cli_r8_mirror_chg",
          clientSeq: 1,
          partitionKey: `doc:${srcDoc.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "outline.batch",
            entityId: srcDoc.id,
            operations: [
              { op: "update", nodeId: srcNode.id, contentMarkdown: "after mirror" },
            ],
          },
        },
      ],
    });
    expect(pushRes.results[0]?.status).toBe("applied");
    const auditAfterSync = (
      await instance.kernel.syncAudit.listAuditLogs(owner.workspaceId, { limit: 500 })
    ).length;
    expect(auditAfterSync).toBe(auditBeforeSync);
    const changes = await instance.kernel.syncAudit.listChangelogSince(
      owner.workspaceId,
      stateBeforeSync.currentSeq,
      { limit: 50 },
    );
    expect(changes.some((c) => c.entityType === "document" && c.entityId === srcDoc.id)).toBe(true);
    expect(changes.some((c) => c.entityType === "document" && c.entityId === sibDoc.id)).toBe(true);
  });

  test("R8-B8-01: allowedTrustTiers token syncs permitted owner_authored mirror sibling while skipping external_clip sibling", async () => {
    const { instance } = await createSeededApp("inkade-r8-b8-mirror-trust-");
    const owner = makeOwnerPrincipal();
    const srcDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Mirror Trust Src",
      contentMarkdown: "",
    });
    const ownerSibDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Mirror Trust Owner Sib",
      contentMarkdown: "",
    });
    const clipSibDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Mirror Trust Clip Sib",
      contentMarkdown: "",
      sourceUrl: "https://example.com/clip-sib",
    });
    expect(srcDoc.trustTier).toBe("owner_authored");
    expect(ownerSibDoc.trustTier).toBe("owner_authored");
    expect(clipSibDoc.trustTier).toBe("external_clip");

    const srcNode = await instance.services.outline.createNode(owner, {
      documentId: srcDoc.id,
      parentNodeId: null,
      contentMarkdown: "initial mirror content",
    });
    const ownerMirror = await instance.services.outline.createMirrorNode(owner, srcNode.id, {
      targetDocumentId: ownerSibDoc.id,
      parentNodeId: null,
    });
    const clipMirror = await instance.services.outline.createMirrorNode(owner, srcNode.id, {
      targetDocumentId: clipSibDoc.id,
      parentNodeId: null,
    });

    const ownerTierToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      allowedTrustTiers: ["owner_authored"],
      includeDescendants: true,
      denyHardDelete: true,
    });
    await instance.services.outline.updateNode(
      ownerTierToken,
      srcNode.id,
      { contentMarkdown: "updated via owner tier" },
      srcDoc.id,
    );

    const ownerMirrorAfter = await instance.kernel.proseTree.getOutlineNodeById(
      ownerSibDoc.id,
      ownerMirror.node.id,
    );
    const clipMirrorAfter = await instance.kernel.proseTree.getOutlineNodeById(
      clipSibDoc.id,
      clipMirror.node.id,
    );
    expect(ownerMirrorAfter?.contentMarkdown).toBe("updated via owner tier");
    expect(clipMirrorAfter?.contentMarkdown).toBe("initial mirror content");
  });

  test("R8-B8-02: updateNode and batchMutate(op: update) enforce read scope and outline kind on mirrorOfNodeId", async () => {
    const { instance } = await createSeededApp("inkade-r8-b8-update-mirror-");
    const owner = makeOwnerPrincipal();
    const allowedOutline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Allowed Outline",
      contentMarkdown: "",
    });
    const hiddenOutline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "Hidden Outline",
      contentMarkdown: "",
    });
    const articleDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Non-Outline Article",
      contentMarkdown: "# Article",
    });
    const editableNode = await instance.services.outline.createNode(owner, {
      documentId: allowedOutline.id,
      parentNodeId: null,
      contentMarkdown: "editable",
    });
    const hiddenNode = await instance.services.outline.createNode(owner, {
      documentId: hiddenOutline.id,
      parentNodeId: null,
      contentMarkdown: "secret",
    });
    const seededArticleNode = await instance.kernel.proseTree.createOutlineNode(
      owner.workspaceId,
      {
        documentId: articleDoc.id,
        parentNodeId: null,
        contentMarkdown: "article node",
      },
    );

    const researchOnlyToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: true,
    });

    await expectInkadeError(
      instance.services.outline.updateNode(
        researchOnlyToken,
        editableNode.id,
        { mirrorOfNodeId: hiddenNode.id },
        allowedOutline.id,
      ),
      { status: 404, code: "NOT_FOUND" },
    );
    await expectInkadeError(
      instance.services.outline.updateNode(
        researchOnlyToken,
        editableNode.id,
        { mirrorOfNodeId: seededArticleNode.id },
        allowedOutline.id,
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      instance.services.outline.batchMutate(researchOnlyToken, {
        documentId: allowedOutline.id,
        operations: [{ op: "update", nodeId: editableNode.id, mirrorOfNodeId: hiddenNode.id }],
      }),
      { status: 404, code: "NOT_FOUND" },
    );
    await expectInkadeError(
      instance.services.outline.batchMutate(researchOnlyToken, {
        documentId: allowedOutline.id,
        operations: [{ op: "update", nodeId: editableNode.id, mirrorOfNodeId: seededArticleNode.id }],
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    const after = await instance.kernel.proseTree.getOutlineNodeById(allowedOutline.id, editableNode.id);
    expect(after?.mirrorOfNodeId ?? null).toBeNull();
  });
});
