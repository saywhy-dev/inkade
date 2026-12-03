import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  ADMIN_USER_SCOPE,
  asAuditBatchId,
  asUserId,
  InkadeError,
  todayLocalDateString,
  type AuditLogRecord,
  type DocumentId,
  type DocumentRecord,
  type MutationBatchRecord,
  type OutlineNode,
} from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
  type AuditRepo,
} from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createInkadeApp, type InkadeAppInstance } from "./app.ts";
import { extractRegistrableSite, validateDualOriginConfig } from "./lib/sandbox-origin.ts";
import { assertSafeExternalUrl, isPrivateOrReservedIp } from "./lib/ssrf-fetch.ts";
import type { McpStructuredErrorPayload } from "./mcp/server.ts";
import { AuditRollbackService } from "./services/audit-rollback-service.ts";
import { WorkspaceStatsService } from "./services/workspace-stats-service.ts";
import type { Principal } from "./types.ts";

interface Phase3Harness {
  readonly baseUrl: string;
  readonly dbPath: string;
  readonly tempDir: string;
  readonly instance: InkadeAppInstance;
  readonly server: ReturnType<typeof Bun.serve>;
}

const VALID_ARTIFACT_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Phase 3 Parity Widget</title>
</head>
<body>
  <div id="app">Parity OK</div>
</body>
</html>`;

function readToolText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content.find((c) => c.type === "text")?.text ?? "";
}

function escapePdfLiteral(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function buildMinimalPdfBytes(pagesText: readonly string[]): Uint8Array {
  const pageCount = Math.max(1, pagesText.length);
  const objects: string[] = [];

  const kidRefs = pagesText.map((_, idx) => `${4 + idx * 2} 0 R`).join(" ");
  objects[1] = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  objects[2] = `2 0 obj\n<< /Type /Pages /Count ${pageCount} /Kids [${kidRefs}] >>\nendobj\n`;
  objects[3] =
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n";

  pagesText.forEach((rawText, idx) => {
    const pageObjId = 4 + idx * 2;
    const streamObjId = 5 + idx * 2;
    const streamBody = `BT\n/F1 12 Tf\n72 720 Td\n(${escapePdfLiteral(rawText)}) Tj\nET\n`;
    objects[pageObjId] =
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamObjId} 0 R >>\nendobj\n`;
    objects[streamObjId] =
      `${streamObjId} 0 obj\n<< /Length ${Buffer.byteLength(streamBody, "utf8")} >>\nstream\n${streamBody}endstream\nendobj\n`;
  });

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = Buffer.byteLength(pdf, "utf8");
    pdf += objects[id]!;
  }
  const xrefPos = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length}\n`;
  pdf += "0000000000 65535 f \n";
  for (let id = 1; id < objects.length; id++) {
    pdf += `${String(offsets[id]!).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

function buildOwnerPrincipal(): Principal {
  const ownerId = asUserId("usr_local_owner");
  return {
    kind: "user",
    userId: ownerId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    scope: ADMIN_USER_SCOPE,
    actorType: "human",
    actorId: ownerId,
  };
}

function localDateMinusDays(todayIso: string, daysAgo: number): string {
  const [yStr, mStr, dStr] = todayIso.split("-");
  const date = new Date(Number(yStr), Number(mStr) - 1, Number(dStr) - daysAgo);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

describe("Phase 3 refactor verification suite", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  async function startPhase3Server(): Promise<Phase3Harness> {
    const tempDir = mkdtempSync(join(tmpdir(), "inkade-phase3-test-"));
    const dbPath = join(tempDir, "inkade.db");
    const instance = createInkadeApp({
      dbPath,
      dataDir: join(tempDir, "data"),
      localAutoAuth: true,
      authSecret: "test-secret-key-for-inkade-phase3-suite-32bytes",
    });
    await instance.ready;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req, s) => instance.fetch(req, s),
      websocket: instance.websocket,
      idleTimeout: 30,
    });
    const baseUrl = `http://127.0.0.1:${server.port}`;
    cleanups.push(async () => {
      await server.stop(true);
      instance.close();
      rmSync(tempDir, { recursive: true, force: true });
    });
    return { baseUrl, dbPath, tempDir, instance, server };
  }

  test("UseCaseDispatcher enforces unified REST & MCP scope denial, audit logging, DTO shapes, and ifMatchSha256 lock", async () => {
    const { baseUrl, instance } = await startPhase3Server();
    const ownerSdk = createInkadeClient({ baseUrl });

    const secretInboxDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Secret Inbox Doc",
      contentMarkdown: "Private inbox payload",
    });
    const researchOutline = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Shared Research Outline",
    });

    const issued = await ownerSdk.tokens.create({
      name: "phase3-parity-agent",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const authHeaders = {
      authorization: `Bearer ${issued.rawToken}`,
      "content-type": "application/json",
    };

    const mcpClient = new Client({ name: "phase3-parity-mcp", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: {
          authorization: `Bearer ${issued.rawToken}`,
        },
      },
    });
    await mcpClient.connect(transport);
    cleanups.push(async () => {
      await mcpClient.close();
    });

    // 1. create_document parity
    const restCreateRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "REST Parity Article",
        contentMarkdown: "# Created via REST",
      }),
    });
    expect(restCreateRes.status).toBe(201);
    const restCreateJson = (await restCreateRes.json()) as { document: DocumentRecord };

    const mcpCreateRes = await mcpClient.callTool({
      name: "create_document",
      arguments: {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "MCP Parity Article",
        contentMarkdown: "# Created via MCP",
      },
    });
    expect(mcpCreateRes.isError).toBeFalsy();
    const mcpCreateJson = JSON.parse(readToolText(mcpCreateRes)) as { document: DocumentRecord };

    expect(Object.keys(restCreateJson).sort()).toEqual(Object.keys(mcpCreateJson).sort());
    expect(restCreateJson.document.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(mcpCreateJson.document.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(restCreateJson.document.version).toBe(1);
    expect(mcpCreateJson.document.version).toBe(1);

    // 2. append_outline_node & update_outline_node parity
    const restAppendRes = await fetch(`${baseUrl}/api/v1/outline-nodes`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        documentId: researchOutline.id,
        parentNodeId: null,
        contentMarkdown: "REST node initial",
      }),
    });
    expect(restAppendRes.status).toBe(201);
    const restAppendJson = (await restAppendRes.json()) as {
      node: OutlineNode;
    };

    const mcpAppendRes = await mcpClient.callTool({
      name: "append_outline_node",
      arguments: {
        documentId: researchOutline.id,
        parentNodeId: null,
        contentMarkdown: "MCP node initial",
      },
    });
    expect(mcpAppendRes.isError).toBeFalsy();
    const mcpAppendJson = JSON.parse(readToolText(mcpAppendRes)) as {
      node: OutlineNode;
    };

    expect(restAppendJson.node.id).toBeTruthy();
    expect(mcpAppendJson.node.id).toBeTruthy();
    expect(restAppendJson.node.documentId).toBe(researchOutline.id);
    expect(mcpAppendJson.node.documentId).toBe(researchOutline.id);
    expect(Object.keys(restAppendJson).sort()).toEqual(Object.keys(mcpAppendJson).sort());

    const restUpdateNodeRes = await fetch(
      `${baseUrl}/api/v1/outline-nodes/${restAppendJson.node.id}`,
      {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ contentMarkdown: "REST node updated" }),
      },
    );
    expect(restUpdateNodeRes.status).toBe(200);
    const restUpdateNodeJson = (await restUpdateNodeRes.json()) as {
      node: OutlineNode;
    };

    const mcpUpdateNodeRes = await mcpClient.callTool({
      name: "update_outline_node",
      arguments: {
        nodeId: mcpAppendJson.node.id,
        contentMarkdown: "MCP node updated",
      },
    });
    expect(mcpUpdateNodeRes.isError).toBeFalsy();
    const mcpUpdateNodeJson = JSON.parse(readToolText(mcpUpdateNodeRes)) as {
      node: OutlineNode;
    };

    expect(Object.keys(restUpdateNodeJson).sort()).toEqual(Object.keys(mcpUpdateNodeJson).sort());
    expect(restUpdateNodeJson.node.contentMarkdown).toBe("REST node updated");
    expect(mcpUpdateNodeJson.node.contentMarkdown).toBe("MCP node updated");
    expect(restUpdateNodeJson.node.documentId).toBe(researchOutline.id);
    expect(mcpUpdateNodeJson.node.documentId).toBe(researchOutline.id);

    // 3. update_document_artifact ifMatchSha256 optimistic lock parity
    const restArtCreate = await fetch(
      `${baseUrl}/api/v1/documents/${restCreateJson.document.id}/artifacts`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          title: "Parity Artifact",
          htmlSource: VALID_ARTIFACT_HTML,
          capabilities: { theme: true, network: "none" },
          fallbackMarkdown: "Fallback",
        }),
      },
    );
    expect(restArtCreate.status).toBe(201);
    const createdArtifact = (await restArtCreate.json()) as {
      artifact: { id: string; sha256: string; heightPx: number };
    };

    const restMissingMatch = await fetch(`${baseUrl}/api/v1/artifacts/${createdArtifact.artifact.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ heightPx: 500 }),
    });
    expect(restMissingMatch.status).toBe(400);

    const restStaleMatch = await fetch(`${baseUrl}/api/v1/artifacts/${createdArtifact.artifact.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ ifMatchSha256: "stale_sha_rest", heightPx: 500 }),
    });
    expect(restStaleMatch.status).toBe(409);
    const restConflictBody = (await restStaleMatch.json()) as {
      error: { code: string };
      current?: { sha256?: string };
    };
    expect(restConflictBody.error.code).toBe("VERSION_CONFLICT");

    const mcpStaleMatch = await mcpClient.callTool({
      name: "update_document_artifact",
      arguments: {
        artifactId: createdArtifact.artifact.id,
        ifMatchSha256: "stale_sha_mcp",
        heightPx: 540,
      },
    });
    expect(mcpStaleMatch.isError).toBe(true);
    const mcpConflictBody = JSON.parse(readToolText(mcpStaleMatch)) as McpStructuredErrorPayload & {
      current?: { sha256?: string };
    };
    expect(mcpConflictBody.error.code).toBe("VERSION_CONFLICT");
    expect(mcpConflictBody.current?.sha256).toBe(createdArtifact.artifact.sha256);

    const restArtOk = await fetch(`${baseUrl}/api/v1/artifacts/${createdArtifact.artifact.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({
        ifMatchSha256: createdArtifact.artifact.sha256,
        heightPx: 510,
      }),
    });
    expect(restArtOk.status).toBe(200);
    const restArtOkJson = (await restArtOk.json()) as {
      artifact: { sha256: string; heightPx: number; version: number };
    };
    expect(restArtOkJson.artifact.heightPx).toBe(510);

    const mcpArtOk = await mcpClient.callTool({
      name: "update_document_artifact",
      arguments: {
        artifactId: createdArtifact.artifact.id,
        ifMatchSha256: restArtOkJson.artifact.sha256,
        heightPx: 540,
      },
    });
    expect(mcpArtOk.isError).toBeFalsy();
    const mcpArtOkJson = JSON.parse(readToolText(mcpArtOk)) as {
      artifact: { heightPx: number; version: number };
    };
    expect(mcpArtOkJson.artifact.heightPx).toBe(540);
    expect(mcpArtOkJson.artifact.version).toBe(restArtOkJson.artifact.version + 1);

    // 4. Unified scope denial on secretInboxDoc
    const restDenied = await fetch(`${baseUrl}/api/v1/documents/${secretInboxDoc.id}`, {
      headers: { authorization: `Bearer ${issued.rawToken}` },
    });
    expect(restDenied.status).toBe(403);
    const restDeniedBody = (await restDenied.json()) as { error: { code: string } };
    expect(restDeniedBody.error.code).toBe("FORBIDDEN");

    const mcpDenied = await mcpClient.callTool({
      name: "get_document",
      arguments: { documentId: secretInboxDoc.id },
    });
    expect(mcpDenied.isError).toBe(true);
    const mcpDeniedBody = JSON.parse(readToolText(mcpDenied)) as McpStructuredErrorPayload;
    expect(mcpDeniedBody.error.code).toBe("FORBIDDEN");

    // 5. Canonical audit_logs parity across REST and MCP
    const logs = await instance.repos.audit.listAuditLogs(DEFAULT_WORKSPACE_ID, {
      tokenId: issued.token.id,
      limit: 100,
    });
    const byTransportAndAction = (transportName: "rest" | "mcp", action: string): AuditLogRecord[] =>
      logs.filter((l) => l.transport === transportName && l.action === action);

    for (const opAction of [
      "create_document",
      "append_outline_node",
      "update_outline_node",
      "update_document_artifact",
      "get_document",
    ]) {
      const restLogs = byTransportAndAction("rest", opAction);
      const mcpLogs = byTransportAndAction("mcp", opAction);
      expect(restLogs.length).toBeGreaterThanOrEqual(1);
      expect(mcpLogs.length).toBeGreaterThanOrEqual(1);
      expect(restLogs[0]!.decision).toBe(mcpLogs[0]!.decision);
      if (opAction !== "create_document" && opAction !== "append_outline_node") {
        expect(restLogs[0]!.resource.split(":")[0]).toBe(mcpLogs[0]!.resource.split(":")[0]);
      }
    }
  });

  test("AuditRollbackService.rollbackBatch rolls back all writes atomically on mid-transaction failure", async () => {
    const { baseUrl, instance } = await startPhase3Server();
    const ownerSdk = createInkadeClient({ baseUrl });
    const ownerPrincipal = buildOwnerPrincipal();

    const docA = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Batch Doc A",
      contentMarkdown: "Doc A v1",
    });
    const docB = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Batch Doc B",
      contentMarkdown: "Doc B v1",
    });

    const issued = await ownerSdk.tokens.create({
      name: "phase3-batch-agent",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const rawBatchId = "bat_phase3_tx_fault";
    const batchId = asAuditBatchId(rawBatchId);
    const headers = {
      authorization: `Bearer ${issued.rawToken}`,
      "content-type": "application/json",
      "x-inkade-batch-id": rawBatchId,
    };

    const updA = await fetch(`${baseUrl}/api/v1/documents/${docA.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ contentMarkdown: "Doc A v2" }),
    });
    expect(updA.status).toBe(200);
    const updB = await fetch(`${baseUrl}/api/v1/documents/${docB.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ contentMarkdown: "Doc B v2" }),
    });
    expect(updB.status).toBe(200);

    const beforeDocA = await instance.repos.document.getDocumentById(DEFAULT_WORKSPACE_ID, docA.id);
    const beforeDocB = await instance.repos.document.getDocumentById(DEFAULT_WORKSPACE_ID, docB.id);
    expect(beforeDocA?.version).toBe(2);
    expect(beforeDocA?.contentMarkdown).toBe("Doc A v2");
    expect(beforeDocB?.version).toBe(2);
    expect(beforeDocB?.contentMarkdown).toBe("Doc B v2");

    // Inject fault on the 2nd markAuditLogsReversed call inside rollbackBatch's tx (after docA was restored)
    let markCalls = 0;
    const realAuditRepo = instance.repos.audit;
    const faultAuditRepo: AuditRepo = {
      ...realAuditRepo,
      createAuditLog: realAuditRepo.createAuditLog.bind(realAuditRepo),
      getAuditLogById: realAuditRepo.getAuditLogById.bind(realAuditRepo),
      listAuditLogs: realAuditRepo.listAuditLogs.bind(realAuditRepo),
      listAuditLogsByBatch: realAuditRepo.listAuditLogsByBatch.bind(realAuditRepo),
      ensureMutationBatch: realAuditRepo.ensureMutationBatch.bind(realAuditRepo),
      getMutationBatchById: realAuditRepo.getMutationBatchById.bind(realAuditRepo),
      listMutationBatches: realAuditRepo.listMutationBatches.bind(realAuditRepo),
      markMutationBatchReversed: realAuditRepo.markMutationBatchReversed.bind(realAuditRepo),
      async markAuditLogsReversed(workspaceId, auditLogIds, reversedByAuditId) {
        markCalls += 1;
        if (markCalls === 2) {
          throw new Error("Injected batch rollback fault");
        }
        return realAuditRepo.markAuditLogsReversed(workspaceId, auditLogIds, reversedByAuditId);
      },
    };

    const failingRollback = new AuditRollbackService({
      tx: instance.repos.tx,
      auditRepo: faultAuditRepo,
      documentRepo: instance.repos.document,
      revisionLinkRepo: instance.repos.revisionLink,
      spaceRepo: instance.repos.space,
      propertySchemaRepo: instance.repos.propertySchema,
      auditService: instance.services.audit,
      documentService: instance.services.document,
      outlineService: instance.services.outline,
      sseHub: instance.sseHub,
    });

    let injectedErr: unknown;
    try {
      await failingRollback.rollbackBatch(ownerPrincipal, batchId);
    } catch (err) {
      injectedErr = err;
    }
    expect(injectedErr).toBeInstanceOf(Error);
    expect((injectedErr as Error).message).toContain("Injected batch rollback fault");
    expect(markCalls).toBe(2);

    // First doc restore + revision + audit log MUST have been completely rolled back by SQLite tx
    const afterFaultA = await instance.repos.document.getDocumentById(DEFAULT_WORKSPACE_ID, docA.id);
    const afterFaultB = await instance.repos.document.getDocumentById(DEFAULT_WORKSPACE_ID, docB.id);
    expect(afterFaultA?.version).toBe(2);
    expect(afterFaultA?.contentMarkdown).toBe("Doc A v2");
    expect(afterFaultB?.version).toBe(2);
    expect(afterFaultB?.contentMarkdown).toBe("Doc B v2");

    const batchLogsAfterFault = await instance.repos.audit.listAuditLogsByBatch(
      DEFAULT_WORKSPACE_ID,
      batchId,
    );
    expect(batchLogsAfterFault.length).toBeGreaterThanOrEqual(2);
    expect(batchLogsAfterFault.every((entry) => entry.reversedByAuditId === null)).toBe(true);

    const rollbackLogsAfterFault = await instance.repos.audit.listAuditLogs(DEFAULT_WORKSPACE_ID, {
      action: "audit.batch_rollback",
    });
    expect(rollbackLogsAfterFault).toHaveLength(0);

    const batchRowAfterFault: MutationBatchRecord | null =
      await instance.repos.audit.getMutationBatchById(DEFAULT_WORKSPACE_ID, batchId);
    expect(batchRowAfterFault?.status).toBe("active");

    // Verify healthy rollback succeeds cleanly afterwards
    const rolled = await instance.services.auditRollback.rollbackBatch(ownerPrincipal, batchId);
    expect(rolled.rolledBackCount).toBe(2);
    const restoredA = await instance.repos.document.getDocumentById(DEFAULT_WORKSPACE_ID, docA.id);
    const restoredB = await instance.repos.document.getDocumentById(DEFAULT_WORKSPACE_ID, docB.id);
    expect(restoredA?.contentMarkdown).toBe("Doc A v1");
    expect(restoredB?.contentMarkdown).toBe("Doc B v1");
  });

  test("SSRF filter (ipaddr.js) and dual-origin PSL isolation (tldts) block edge-case bypasses", async () => {
    const blockedIps = [
      "64:ff9b::10.0.0.1",
      "64:ff9b::7f00:1",
      "64:ff9b:1::c0a8:0101",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.5",
      "100.64.0.1",
      "100.127.255.254",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1%en0",
    ];
    for (const ip of blockedIps) {
      expect(isPrivateOrReservedIp(ip)).toBe(true);
    }

    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
    expect(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);

    for (const url of [
      "https://[64:ff9b::10.0.0.1]/secret",
      "https://[::ffff:127.0.0.1]/admin",
      "http://100.64.0.1/metrics",
    ]) {
      let caught: unknown;
      try {
        await assertSafeExternalUrl(url, () => Promise.resolve(["93.184.216.34"]));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(InkadeError);
      expect((caught as InkadeError).code).toBe("FORBIDDEN");
    }

    let rebindErr: unknown;
    try {
      await assertSafeExternalUrl("https://rebind.example/feed", () =>
        Promise.resolve(["::ffff:127.0.0.1"]),
      );
    } catch (err) {
      rebindErr = err;
    }
    expect(rebindErr).toBeInstanceOf(InkadeError);
    expect((rebindErr as InkadeError).code).toBe("FORBIDDEN");

    const okUrl = await assertSafeExternalUrl(
      "https://example.com/feed.xml",
      () => Promise.resolve(["93.184.216.34"]),
    );
    expect(okUrl.hostname).toBe("example.com");

    // Multi-tenant PSL checks via tldts (allowPrivateDomains: true)
    expect(extractRegistrableSite("a.github.io")).toBe("a.github.io");
    expect(extractRegistrableSite("b.github.io")).toBe("b.github.io");
    expect(extractRegistrableSite("sub1.app.pages.dev")).toBe("app.pages.dev");
    expect(extractRegistrableSite("app.example.co.uk")).toBe("example.co.uk");

    const githubCross = validateDualOriginConfig({
      appOrigin: "https://a.github.io",
      sandboxOrigin: "https://b.github.io",
    });
    expect(githubCross.isCrossSite).toBe(true);

    expect(() =>
      validateDualOriginConfig({
        appOrigin: "https://sub1.a.github.io",
        sandboxOrigin: "https://sub2.a.github.io",
      }),
    ).toThrow(InkadeError);

    const pagesCross = validateDualOriginConfig({
      appOrigin: "https://app.pages.dev",
      sandboxOrigin: "https://sandbox.pages.dev",
    });
    expect(pagesCross.isCrossSite).toBe(true);

    expect(() =>
      validateDualOriginConfig({
        appOrigin: "https://v1.app.pages.dev",
        sandboxOrigin: "https://v2.app.pages.dev",
      }),
    ).toThrow(InkadeError);

    expect(() =>
      validateDualOriginConfig({
        appOrigin: "https://app.example.co.uk",
        sandboxOrigin: "https://sandbox.example.co.uk",
      }),
    ).toThrow(InkadeError);

    const coUkCross = validateDualOriginConfig({
      appOrigin: "https://foo.co.uk",
      sandboxOrigin: "https://bar.co.uk",
    });
    expect(coUkCross.isCrossSite).toBe(true);
  });

  test("WorkspaceStatsService.getSummary executes <= 3 SQL statements across 90 daily outlines", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "inkade-phase3-stats-"));
    const dbPath = join(tempDir, "stats.sqlite");
    const bundle = createSqliteDatabase(dbPath);
    const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
    cleanups.push(() => {
      bundle.sqlite.close();
      rmSync(tempDir, { recursive: true, force: true });
    });

    await seedDefaultWorkspace(repos);
    const todayIso = todayLocalDateString();

    await repos.tx.runInTx(async () => {
      for (let idx = 0; idx < 90; idx++) {
        const dailyDate = localDateMinusDays(todayIso, 89 - idx);
        const existingId = await repos.document.findActiveDailyDocumentId(
          DEFAULT_WORKSPACE_ID,
          dailyDate,
        );
        const docId =
          existingId ??
          (
            await repos.document.createDocument(
              DEFAULT_WORKSPACE_ID,
              {
                spaceId: DEFAULT_SPACE_IDS.daily,
                kind: "outline",
                title: dailyDate,
                dailyDate,
                tags: idx % 2 === 0 ? ["daily", "focus"] : ["daily"],
              },
              {
                unreadAgentUpdate: idx < 5,
              },
            )
          ).id;
        if (!existingId) {
          await repos.outline.createOutlineNode(DEFAULT_WORKSPACE_ID, {
            documentId: docId,
            parentNodeId: null,
            contentMarkdown: `Open task for ${dailyDate}`,
            checked: false,
          });
          await repos.outline.createOutlineNode(DEFAULT_WORKSPACE_ID, {
            documentId: docId,
            parentNodeId: null,
            contentMarkdown: `Done task for ${dailyDate}`,
            checked: true,
          });
        }
      }
    });

    const statsService = new WorkspaceStatsService({
      documentRepo: repos.document,
      threadBindingRepo: repos.threadBinding,
      briefingRepo: repos.briefing,
      storageStatsRepo: repos.storageStats,
      spaceRepo: repos.space,
    });

    let sqlCount = 0;
    let wrapDepth = 0;
    const origPrepare = bundle.sqlite.prepare.bind(bundle.sqlite);
    const origQuery = bundle.sqlite.query.bind(bundle.sqlite);

    (bundle.sqlite as { prepare: typeof bundle.sqlite.prepare }).prepare = (
      ...args: Parameters<typeof bundle.sqlite.prepare>
    ) => {
      if (wrapDepth === 0) sqlCount += 1;
      wrapDepth += 1;
      try {
        return origPrepare(...args);
      } finally {
        wrapDepth -= 1;
      }
    };

    (bundle.sqlite as { query: typeof bundle.sqlite.query }).query = (
      ...args: Parameters<typeof bundle.sqlite.query>
    ) => {
      if (wrapDepth === 0) sqlCount += 1;
      wrapDepth += 1;
      try {
        return origQuery(...args);
      } finally {
        wrapDepth -= 1;
      }
    };

    let summary;
    try {
      summary = await statsService.getSummary(buildOwnerPrincipal());
    } finally {
      (bundle.sqlite as { prepare: typeof bundle.sqlite.prepare }).prepare = origPrepare;
      (bundle.sqlite as { query: typeof bundle.sqlite.query }).query = origQuery;
    }

    expect(sqlCount).toBeGreaterThanOrEqual(1);
    expect(sqlCount).toBeLessThanOrEqual(3);
    expect(summary.unreadDigestDocsCount).toBe(5);
    const populatedDays = summary.dailyActivity.filter((day) => day.documentId !== null);
    expect(populatedDays).toHaveLength(90);
    expect(populatedDays[0]!.openTaskCount).toBe(1);
    expect(populatedDays[0]!.completedTaskCount).toBe(1);
  });

  test("Hard deleting a PDF companion document removes every pdf:<assetId>:* row from search_fts", async () => {
    const { baseUrl, dbPath } = await startPhase3Server();
    const ownerSdk = createInkadeClient({ baseUrl });

    const pdfBytes = buildMinimalPdfBytes([
      "Phase3FtsCleanupSentinel9942 architectural verification text",
    ]);
    const uploadRes = await fetch(`${baseUrl}/api/v1/pdf/upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "phase3-cleanup.pdf",
        contentBase64: Buffer.from(pdfBytes).toString("base64"),
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Phase 3 PDF Cleanup Doc",
      }),
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as {
      asset: { id: string };
      document: { id: DocumentId };
    };
    const assetPrefix = `pdf:${uploaded.asset.id}:%`;

    const roDb = new Database(dbPath, { readonly: true });
    cleanups.push(() => {
      roDb.close();
    });

    const countBefore = roDb
      .query<{ cnt: number }, [string]>("SELECT COUNT(*) AS cnt FROM search_fts WHERE entity_key LIKE ?")
      .get(assetPrefix);
    expect(countBefore?.cnt ?? 0).toBeGreaterThanOrEqual(1);

    const searchBefore = await fetch(
      `${baseUrl}/api/v1/search?q=Phase3FtsCleanupSentinel9942`,
    );
    expect(searchBefore.status).toBe(200);
    const hitsBefore = (await searchBefore.json()) as { hits: unknown[] };
    expect(hitsBefore.hits.length).toBeGreaterThanOrEqual(1);

    await ownerSdk.documents.delete(uploaded.document.id, { hard: true });

    const countAfter = roDb
      .query<{ cnt: number }, [string]>("SELECT COUNT(*) AS cnt FROM search_fts WHERE entity_key LIKE ?")
      .get(assetPrefix);
    expect(countAfter?.cnt).toBe(0);

    const searchAfter = await fetch(
      `${baseUrl}/api/v1/search?q=Phase3FtsCleanupSentinel9942`,
    );
    expect(searchAfter.status).toBe(200);
    const hitsAfter = (await searchAfter.json()) as { hits: unknown[] };
    expect(hitsAfter.hits).toHaveLength(0);
  });
});
