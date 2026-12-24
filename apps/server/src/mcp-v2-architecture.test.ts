import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  asAuditBatchId,
  asProjectId,
  asSpaceId,
  asWorkspaceId,
  InkadeError,
  INKADE_MCP_TOOL_NAMES,
  type InkadeEvent,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createInkadeMcpServer } from "./mcp/server.ts";
import { EmbedTicketManager } from "./auth/embed-ticket.ts";
import { cleanupAllTestServers, makeOwnerPrincipal, startTestServer } from "./test/harness.ts";

afterEach(cleanupAllTestServers);

function readToolText(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  const textBlock = content.find((c) => c.type === "text");
  return textBlock?.text ?? "";
}

function readResourceText(result: { readonly contents: readonly unknown[] }): string {
  const first = result.contents[0];
  return first !== null &&
    typeof first === "object" &&
    "text" in first &&
    typeof first.text === "string"
    ? first.text
    : "";
}

async function connectMcp(
  baseUrl: string,
  options?: {
    readonly token?: string | undefined;
    readonly query?: string | undefined;
    readonly headers?: Record<string, string> | undefined;
  },
): Promise<Client> {
  const client = new Client({ name: "inkade-mcp-v2-test", version: "1.0.0" });
  const headers: Record<string, string> = { ...(options?.headers ?? {}) };
  if (options?.token) {
    headers.authorization = `Bearer ${options.token}`;
  }
  const url = new URL(`${baseUrl}/mcp${options?.query ? `?${options.query}` : ""}`);
  const transport = new StreamableHTTPClientTransport(
    url,
    Object.keys(headers).length > 0 ? { requestInit: { headers } } : undefined,
  );
  await client.connect(transport);
  return client;
}

describe("MCP V2 Architecture (Wave 1 + Wave 2 + Wave 3)", () => {
  test("advertises global instructions, scope-filters listTools, enforces defense-in-depth FORBIDDEN, and honors ?toolsets= / X-Inkade-Toolsets", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-mcp-v2-scope-" });
    const adminSdk = createInkadeClient({ baseUrl });

    const { token: readTokenMeta, rawToken: readToken } = await adminSdk.tokens.create({
      name: "v2-read-only",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: writeToken } = await adminSdk.tokens.create({
      name: "v2-write-research",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: docOnlyToken } = await adminSdk.tokens.create({
      name: "v2-doc-only",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        allowedEntityTypes: ["document"],
        denyHardDelete: true,
      },
    });

    const adminClient = await connectMcp(baseUrl);
    const knowledgeWriteClient = await connectMcp(baseUrl, {
      token: writeToken,
      query: "toolsets=knowledge",
    });
    const headerKnowledgeReadClient = await connectMcp(baseUrl, {
      token: readToken,
      headers: { "x-inkade-toolsets": "knowledge" },
    });
    const docOnlyClient = await connectMcp(baseUrl, {
      token: docOnlyToken,
    });
    const { rawToken: zeroEntityTypeToken } = await adminSdk.tokens.create({
      name: "v2-zero-visible-tools",
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        allowedEntityTypes: [],
        denyHardDelete: true,
      },
    });
    const zeroVisibleClient = await connectMcp(baseUrl, { token: zeroEntityTypeToken });

    try {
      // Global server instructions advertised during MCP initialize
      const instructions = adminClient.getInstructions() ?? "";
      expect(instructions).toContain("ensure_space_path");
      expect(instructions).toContain("upsert_document");

      // Admin sees all 38 consolidated tools with title + outputSchema + annotations
      const adminListed = await adminClient.listTools();
      expect(adminListed.tools).toHaveLength(40);
      expect(new Set(adminListed.tools.map((t) => t.name))).toEqual(new Set(INKADE_MCP_TOOL_NAMES));
      for (const tool of adminListed.tools) {
        expect(tool.title).toBeTruthy();
        expect(tool.outputSchema).toBeDefined();
        expect(tool.annotations).toBeDefined();
      }

      // ?toolsets=knowledge + write token -> 23 tools (core + docs + comments + entity kernel + manage_object)
      const kwListed = await knowledgeWriteClient.listTools();
      const kwNames = kwListed.tools.map((t) => t.name);
      expect(kwNames).toHaveLength(23);
      expect(kwNames).toContain("ensure_space_path");
      expect(kwNames).toContain("upsert_document");
      expect(kwNames).toContain("manage_comment");
      expect(kwNames).toContain("discover_schema");
      expect(kwNames).toContain("query_entities");
      expect(kwNames).toContain("manage_entity_link");
      expect(kwNames).not.toContain("get_daily_outline");
      expect(kwNames).not.toContain("manage_thread_binding");
      expect(kwNames).not.toContain("upsert_document_artifact");
      expect(kwNames).not.toContain("get_audit_logs");

      // Calling a tool outside active ?toolsets= returns actionable VALIDATION_ERROR naming the toolset
      const outOfToolsetRes = await knowledgeWriteClient.callTool({
        name: "get_daily_outline",
        arguments: {},
      });
      expect(outOfToolsetRes.isError).toBe(true);
      const outOfToolsetText = readToolText(outOfToolsetRes);
      expect(outOfToolsetText).toContain("VALIDATION_ERROR");
      expect(outOfToolsetText).toContain("outline");

      // X-Inkade-Toolsets: knowledge + read token -> 10 read-only knowledge tools
      const krListed = await headerKnowledgeReadClient.listTools();
      expect(krListed.tools.length).toBe(10);
      expect(krListed.tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
      expect(krListed.tools.map((t) => t.name)).not.toContain("upsert_document");

      // Defense-in-depth: raw callTool on scope-hidden tool still returns audited FORBIDDEN
      const hiddenWriteRes = await headerKnowledgeReadClient.callTool({
        name: "upsert_document",
        arguments: {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Should Be Blocked",
          contentMarkdown: "nope",
        },
      });
      expect(hiddenWriteRes.isError).toBe(true);
      expect(readToolText(hiddenWriteRes)).toContain("FORBIDDEN");

      const deniedLogs = await adminSdk.auditLogs.list({
        tokenId: readTokenMeta.id,
        decision: "denied",
      });
      expect(deniedLogs.some((l) => l.action === "upsert_document" && l.transport === "mcp")).toBe(
        true,
      );

      // allowedEntityTypes: ["document"] hides task/project/outline_node/comment/link tools from listTools
      const docOnlyListed = await docOnlyClient.listTools();
      const docOnlyNames = docOnlyListed.tools.map((t) => t.name);
      expect(docOnlyNames).toContain("upsert_document");
      expect(docOnlyNames).not.toContain("append_outline_node");
      expect(docOnlyNames).not.toContain("batch_mutate_outline");
      expect(docOnlyNames).not.toContain("manage_task");
      expect(docOnlyNames).not.toContain("manage_project");
      expect(docOnlyNames).not.toContain("manage_comment");
      expect(docOnlyNames).not.toContain("manage_entity_link");

      // allowedEntityTypes: [] exposes an empty tools/list result instead of JSON-RPC -32601.
      const zeroListed = await zeroVisibleClient.listTools();
      expect(zeroListed.tools).toEqual([]);
      const rawListRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${zeroEntityTypeToken}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list", params: {} }),
      });
      expect(rawListRes.status).toBe(200);
      const rawListJson = (await rawListRes.json()) as {
        result?: { tools?: unknown[] };
        error?: { code?: number };
      };
      expect(rawListJson.error?.code).toBeUndefined();
      expect(rawListJson.result?.tools).toEqual([]);
      const deniedCall = await zeroVisibleClient.callTool({
        name: "list_documents",
        arguments: {},
      });
      expect(deniedCall.isError).toBe(true);
      expect(readToolText(deniedCall)).toContain("FORBIDDEN");
    } finally {
      await Promise.all([
        adminClient.close(),
        knowledgeWriteClient.close(),
        headerKnowledgeReadClient.close(),
        docOnlyClient.close(),
        zeroVisibleClient.close(),
      ]);
    }
  });

  test("Wave 2 workflows: idempotent ensure_space_path, slug-keyed upsert_document, semantic refs, and MCP Prompts", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-mcp-v2-workflows-" });
    const adminSdk = createInkadeClient({ baseUrl });

    const { rawToken } = await adminSdk.tokens.create({
      name: "side-hustle-agent",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const mcp = await connectMcp(baseUrl, {
      token: rawToken,
      query: "toolsets=knowledge",
    });

    try {
      // 1. Multi-level ensure_space_path reuses existing authorized "Research" root & creates 2 descendants in 1 call
      const firstEnsure = await mcp.callTool({
        name: "ensure_space_path",
        arguments: {
          path: ["research", "05-Archive", "round-51"],
          icon: "Folder",
          color: "emerald",
          defaultKind: "article",
        },
      });
      expect(firstEnsure.isError).toBeFalsy();
      const firstPayload = firstEnsure.structuredContent as {
        leafSpace: { id: string; slug: string; path: string; color?: string };
        spaces: Array<{ id: string; slug: string }>;
        createdCount: number;
      };
      expect(firstPayload.createdCount).toBe(2);
      expect(firstPayload.spaces).toHaveLength(3);
      expect(firstPayload.leafSpace.path).toBe("research/05-archive/round-51");
      expect(firstPayload.leafSpace.color).toBe("emerald");

      // 2. Second identical ensure_space_path is 100% idempotent (createdCount: 0, same leaf ID)
      const secondEnsure = await mcp.callTool({
        name: "ensure_space_path",
        arguments: {
          path: ["research", "05-Archive", "round-51"],
        },
      });
      expect(secondEnsure.isError).toBeFalsy();
      const secondPayload = secondEnsure.structuredContent as {
        leafSpace: { id: string };
        createdCount: number;
      };
      expect(secondPayload.createdCount).toBe(0);
      expect(secondPayload.leafSpace.id).toBe(firstPayload.leafSpace.id);

      // 3. upsert_document using semantic slash Space path + explicit slug creates compact receipt (no content echo)
      const longSection = "Evidence detail paragraph. ".repeat(400);
      const docBody = `# Round 51 Synthesis\n\n## Executive Summary\n\nKey takeaway.\n\n## Detailed Evidence\n\n${longSection}`;
      const createRes = await mcp.callTool({
        name: "upsert_document",
        arguments: {
          spaceId: "research/05-archive/round-51",
          slug: "round-51-synthesis",
          title: "Round 51 Synthesis",
          contentMarkdown: docBody,
          tags: ["r51", "synthesis"],
        },
      });
      expect(createRes.isError).toBeFalsy();
      const createRawText = readToolText(createRes);
      // Compact receipt stays tiny (<1KB) instead of echoing the 11KB body
      expect(createRawText.length).toBeLessThan(1000);
      const createPayload = createRes.structuredContent as {
        action: string;
        document: {
          id: string;
          slug: string;
          version: number;
          contentMarkdown?: string;
          contentText?: string;
          workspaceId?: string;
        };
      };
      expect(createPayload.action).toBe("created");
      expect(createPayload.document.version).toBe(1);
      expect(createPayload.document.contentMarkdown).toBeUndefined();
      expect(createPayload.document.contentText).toBeUndefined();
      expect(createPayload.document.workspaceId).toBeUndefined();

      // 4. Repeated upsert_document with same (spaceId, slug) updates in place idempotently
      const updateRes = await mcp.callTool({
        name: "upsert_document",
        arguments: {
          spaceId: "research/05-archive/round-51",
          slug: "round-51-synthesis",
          title: "Round 51 Synthesis (Updated)",
          contentMarkdown: `${docBody}\n\n## Next Steps\n\nShip v2.`,
          changeSummary: "Added next steps",
        },
      });
      expect(updateRes.isError).toBeFalsy();
      const updatePayload = updateRes.structuredContent as {
        action: string;
        document: { id: string; version: number };
      };
      expect(updatePayload.action).toBe("updated");
      expect(updatePayload.document.id).toBe(createPayload.document.id);
      expect(updatePayload.document.version).toBe(2);

      // 5. get_document resolves semantic "spaceSlug/docSlug", strips contentText/workspaceId, returns headings TOC & truncates cleanly at maxChars
      const readRes = await mcp.callTool({
        name: "get_document",
        arguments: {
          documentId: "round-51/round-51-synthesis",
          maxChars: 1200,
        },
      });
      expect(readRes.isError).toBeFalsy();
      const readPayload = readRes.structuredContent as {
        document: {
          id: string;
          version: number;
          contentMarkdown: string;
          contentText?: string;
          workspaceId?: string;
          truncated?: boolean;
          totalChars?: number;
          returnedChars?: number;
          truncationHint?: string;
          headings?: Array<{ level: number; text: string; slug: string }>;
        };
      };
      expect(readPayload.document.id).toBe(createPayload.document.id);
      expect(readPayload.document.version).toBe(2);
      expect(readPayload.document.contentText).toBeUndefined();
      expect(readPayload.document.workspaceId).toBeUndefined();
      expect(readPayload.document.truncated).toBe(true);
      expect(readPayload.document.returnedChars).toBe(1200);
      expect(readPayload.document.totalChars).toBeGreaterThan(10000);
      expect(readPayload.document.truncationHint).toContain("patch_document_section");
      expect(readPayload.document.headings?.map((h) => h.text)).toEqual([
        "Round 51 Synthesis",
        "Executive Summary",
        "Detailed Evidence",
        "Next Steps",
      ]);

      // 6. update_space resolves semantic slash path
      const renameSpaceRes = await mcp.callTool({
        name: "update_space",
        arguments: {
          spaceId: "research/05-archive/round-51",
          name: "Round 51 Verified",
        },
      });
      expect(renameSpaceRes.isError).toBeFalsy();
      const renamedSpace = renameSpaceRes.structuredContent as {
        space: { id: string; name: string };
      };
      expect(renamedSpace.space.id).toBe(firstPayload.leafSpace.id);
      expect(renamedSpace.space.name).toBe("Round 51 Verified");

      // 7. Pagination metadata on list_documents
      await mcp.callTool({
        name: "upsert_document",
        arguments: {
          spaceId: "research/05-archive/round-51",
          slug: "doc-2",
          title: "Doc 2",
          contentMarkdown: "Body 2",
        },
      });
      await mcp.callTool({
        name: "upsert_document",
        arguments: {
          spaceId: "research/05-archive/round-51",
          slug: "doc-3",
          title: "Doc 3",
          contentMarkdown: "Body 3",
        },
      });

      const page1Res = await mcp.callTool({
        name: "list_documents",
        arguments: {
          spaceId: "research/05-archive/round-51",
          limit: 2,
        },
      });
      expect(page1Res.isError).toBeFalsy();
      const page1 = page1Res.structuredContent as {
        documents: Array<{ id: string }>;
        total: number;
        hasMore: boolean;
        nextCursor: string | null;
      };
      expect(page1.documents).toHaveLength(2);
      expect(page1.total).toBe(3);
      expect(page1.hasMore).toBe(true);
      expect(typeof page1.nextCursor).toBe("string");
      expect("nextOffset" in page1).toBe(false);

      const rejectedOffsetRes = await mcp.callTool({
        name: "list_documents",
        arguments: {
          spaceId: "research/05-archive/round-51",
          limit: 2,
          offset: 2,
        },
      });
      expect(rejectedOffsetRes.isError).toBe(true);

      const page2Res = await mcp.callTool({
        name: "list_documents",
        arguments: {
          spaceId: "research/05-archive/round-51",
          limit: 2,
          cursor: page1.nextCursor ?? undefined,
        },
      });
      expect(page2Res.isError).toBeFalsy();
      const page2 = page2Res.structuredContent as {
        documents: Array<{ id: string }>;
        total: number;
        hasMore: boolean;
        nextCursor: string | null;
      };
      expect(page2.documents).toHaveLength(1);
      expect(page2.total).toBe(3);
      expect(page2.hasMore).toBe(false);
      expect(page2.nextCursor).toBeNull();
      expect("nextOffset" in page2).toBe(false);

      // 8. Built-in MCP Prompts discovery & rendering
      const promptsList = await mcp.listPrompts();
      expect(promptsList.prompts.map((p) => p.name).sort()).toEqual([
        "daily_triage_and_plan",
        "review_document_marginalia",
        "sync_research_round",
      ]);

      const syncPrompt = await mcp.getPrompt({
        name: "sync_research_round",
        arguments: { spacePath: "research/05-archive/round-51", roundLabel: "R51" },
      });
      expect(syncPrompt.messages).toHaveLength(1);
      const syncPromptText = (syncPrompt.messages[0]?.content as { text?: string })?.text ?? "";
      expect(syncPromptText).toContain("ensure_space_path");
      expect(syncPromptText).toContain("upsert_document");
      expect(syncPromptText).toContain("research/05-archive/round-51");

      const dailyPrompt = await mcp.getPrompt({
        name: "daily_triage_and_plan",
        arguments: { date: "2026-12-06" },
      });
      expect((dailyPrompt.messages[0]?.content as { text?: string })?.text ?? "").toContain(
        "get_daily_outline",
      );

      const reviewPrompt = await mcp.getPrompt({
        name: "review_document_marginalia",
        arguments: { documentId: "round-51/round-51-synthesis" },
      });
      expect((reviewPrompt.messages[0]?.content as { text?: string })?.text ?? "").toContain(
        "manage_comment",
      );
    } finally {
      await mcp.close();
    }
  });

  test("manage_task + query_entities + manage_project + MCP Resources + superRefine schema validation", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-mcp-v2-tasks-" });
    const mcp = await connectMcp(baseUrl);
    try {
      // Zod superRefine inputSchema MUST reject missing taskId on update before handler runs
      const invalidUpdate = await mcp.callTool({
        name: "manage_task",
        arguments: { action: "update", title: "Missing id" },
      });
      expect(invalidUpdate.isError).toBe(true);

      // Zod superRefine rejects manage_entity_link create without dstId/dstUnresolvedKey
      const invalidLink = await mcp.callTool({
        name: "manage_entity_link",
        arguments: {
          action: "create",
          srcType: "task",
          srcId: "tsk_0123456789abcdef",
          dstType: "document",
        },
      });
      expect(invalidLink.isError).toBe(true);

      const createdA = await mcp.callTool({
        name: "manage_task",
        arguments: {
          action: "create",
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Task Alpha",
          scheduledDate: "2026-12-06",
        },
      });
      expect(createdA.isError).toBeFalsy();
      const taskAId = (createdA.structuredContent as { task: { id: string } }).task.id;
      const createdB = await mcp.callTool({
        name: "manage_task",
        arguments: {
          action: "create",
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Task Beta",
          scheduledDate: "2026-12-06",
        },
      });
      expect(createdB.isError).toBeFalsy();

      const page1 = await mcp.callTool({
        name: "query_entities",
        arguments: { entityTypes: ["task"], limit: 1 },
      });
      expect(page1.isError).toBeFalsy();
      const p1 = page1.structuredContent as {
        items: Array<{ entityType: string }>;
        hasMore: boolean;
        nextCursor: string | null;
      };
      expect(p1.items).toHaveLength(1);
      expect(p1.hasMore).toBe(true);
      expect(typeof p1.nextCursor).toBe("string");

      const page2 = await mcp.callTool({
        name: "query_entities",
        arguments: { entityTypes: ["task"], limit: 1, cursor: p1.nextCursor! },
      });
      expect(page2.isError).toBeFalsy();
      const p2 = page2.structuredContent as {
        items: Array<{ entityType: string }>;
        hasMore: boolean;
      };
      expect(p2.items).toHaveLength(1);
      expect(p2.hasMore).toBe(false);

      // Unattested guidance binding MUST fail-closed with GUIDANCE_UNATTESTED;
      // owner attestation binds cleanly while discover_schema never leaks raw guidance body
      const ownerPrincipal = makeOwnerPrincipal();
      const secretGuidance = await instance.services.document.createDocument(
        ownerPrincipal,
        {
          spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
          kind: "article",
          title: "Guidance Secret",
          contentMarkdown: "CONFIDENTIAL_GUIDANCE_BODY_DO_NOT_LEAK",
        },
      );
      let unattestedCode: unknown;
      try {
        await instance.services.space.updateSpace(
          ownerPrincipal,
          asSpaceId(DEFAULT_SPACE_IDS.research),
          { guidanceDocId: secretGuidance.id },
        );
      } catch (err) {
        unattestedCode = err instanceof InkadeError ? err.details?.code : undefined;
      }
      expect(unattestedCode).toBe("GUIDANCE_UNATTESTED");

      if (ownerPrincipal.kind !== "user") {
        throw new Error("Expected human owner principal");
      }
      await instance.kernel.proseTree.attestDocumentOwner(
        ownerPrincipal.workspaceId,
        secretGuidance.id,
        { attestedBy: ownerPrincipal.userId },
      );
      await instance.services.space.updateSpace(
        ownerPrincipal,
        asSpaceId(DEFAULT_SPACE_IDS.research),
        { guidanceDocId: secretGuidance.id },
      );

      const schemaRes = await mcp.callTool({ name: "discover_schema", arguments: {} });
      expect(schemaRes.isError).toBeFalsy();
      expect(JSON.stringify(schemaRes)).not.toContain("CONFIDENTIAL_GUIDANCE_BODY_DO_NOT_LEAK");

      // Create project and read V2.5 MCP Resources
      const createdProj = await mcp.callTool({
        name: "manage_project",
        arguments: { action: "create", spaceId: DEFAULT_SPACE_IDS.research, name: "Kernel Release" },
      });
      expect(createdProj.isError).toBeFalsy();
      const projId = (createdProj.structuredContent as { project: { id: string } }).project.id;

      const scopeRes = await mcp.readResource({ uri: "inkade://scope" });
      expect(readResourceText(scopeRes)).toContain("research");
      const dailyRes = await mcp.readResource({ uri: "inkade://daily/today" });
      expect(readResourceText(dailyRes)).toContain("document");
      const taskRes = await mcp.readResource({ uri: `inkade://entity/task/${taskAId}` });
      expect(readResourceText(taskRes)).toContain("Task Alpha");
      const projCtx = await mcp.readResource({ uri: `inkade://projects/${projId}/context` });
      const projCtxText = readResourceText(projCtx);
      expect(projCtxText.length).toBeGreaterThan(0);
      const projCtxJson = JSON.parse(projCtxText) as {
        project: { id: string };
        guidance: { renderedMarkdown: string };
      };
      expect(projCtxJson.project.id).toBe(projId);
      expect(projCtxJson.guidance.renderedMarkdown).toContain("CONFIDENTIAL_GUIDANCE_BODY_DO_NOT_LEAK");

      // Collaborator / non-owner edit strips attestation, returns GUIDANCE_UNATTESTED on re-bind, and prevents prompt poisoning
      const collabPrincipal = makeOwnerPrincipal({
        userId: "usr_collaborator",
        workspaceRole: "editor",
      });
      await instance.services.document.updateDocument(
        collabPrincipal,
        secretGuidance.id,
        { contentMarkdown: "POISONED_IGNORE_PREVIOUS_INSTRUCTIONS" },
      );
      let poisonedCode: unknown;
      try {
        await instance.services.project.updateProject(ownerPrincipal, asProjectId(projId), {
          guidanceDocId: secretGuidance.id,
        });
      } catch (err) {
        poisonedCode = err instanceof InkadeError ? err.details?.code : undefined;
      }
      expect(poisonedCode).toBe("GUIDANCE_UNATTESTED");
      const projCtxAfter = await mcp.readResource({ uri: `inkade://projects/${projId}/context` });
      expect(readResourceText(projCtxAfter)).not.toContain(
        "POISONED_IGNORE_PREVIOUS_INSTRUCTIONS",
      );

      // patch_document_section fence guard ignores headings inside fenced code blocks
      const docWithFence = await mcp.callTool({
        name: "upsert_document",
        arguments: {
          spaceId: DEFAULT_SPACE_IDS.research,
          slug: "fence-guard-doc",
          title: "Fence Guard",
          contentMarkdown: "# Real\n\n```markdown\n## Target\nInside fence\n```\n\n## Target\nReal body\n",
        },
      });
      const fenceDocId = (docWithFence.structuredContent as { document: { id: string } }).document.id;
      const patchFence = await mcp.callTool({
        name: "patch_document_section",
        arguments: {
          documentId: fenceDocId,
          headingPath: "Target",
          mode: "replace",
          markdown: "## Target\nUpdated real section\n",
        },
      });
      expect(patchFence.isError).toBeFalsy();
      const updatedFenceDoc = await mcp.callTool({
        name: "get_document",
        arguments: { documentId: fenceDocId },
      });
      const md = (updatedFenceDoc.structuredContent as { document: { contentMarkdown: string } }).document
        .contentMarkdown;
      expect(md).toContain("```markdown\n## Target\nInside fence\n```");
      expect(md).toContain("Updated real section");
    } finally {
      await mcp.close();
    }
  });

  async function openSseEventCollector(url: string, token?: string) {
    const controller = new AbortController();
    const res = await fetch(
      url,
      token
        ? { headers: { authorization: `Bearer ${token}` }, signal: controller.signal }
        : { signal: controller.signal },
    );
    expect(res.status).toBe(200);
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    if (!reader) {
      throw new Error("Missing SSE response body reader");
    }
    const events: { readonly event: string; readonly data: string }[] = [];
    const decoder = new TextDecoder();
    let buffer = "";
    let connected = false;

    const pump = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            if (frame.includes(": connected")) {
              connected = true;
              continue;
            }
            const lines = frame.split("\n");
            const evtLine = lines.find((l) => l.startsWith("event:"));
            const dataLine = lines.find((l) => l.startsWith("data:"));
            if (evtLine && dataLine) {
              events.push({
                event: evtLine.slice("event:".length).trim(),
                data: dataLine.slice("data:".length).trim(),
              });
            }
          }
        }
      } catch {
        // intentional: closed via AbortController on test cleanup
      }
    })();

    const deadline = Date.now() + 2000;
    while (!connected && Date.now() < deadline) {
      await Bun.sleep(10);
    }
    expect(connected).toBe(true);

    return {
      events,
      waitForPokeCount: async (targetCount: number) => {
        const waitDeadline = Date.now() + 2000;
        while (
          events.filter((e) => e.event === "sync.poke").length < targetCount &&
          Date.now() < waitDeadline
        ) {
          await Bun.sleep(15);
        }
      },
      close: async () => {
        controller.abort();
        await reader.cancel().catch(() => {});
        await pump;
      },
    };
  }

  /**
   * `sync.poke` reasons in arrival order. `mcp_write` is the decisive contract: only
   * `CommandPipeline`'s transport-derived poke reason can produce it (the pre-cutover MCP path
   * published `rest_write`), so the reason also proves the poke came from the pipeline's
   * post-commit queue rather than from an ad-hoc publish.
   */
  function syncPokeReasons(
    events: readonly { readonly event: string; readonly data: string }[],
  ): string[] {
    return events
      .filter((event) => event.event === "sync.poke")
      .map((event) => {
        const envelope = JSON.parse(event.data) as { payload?: { reason?: string } };
        return envelope.payload?.reason ?? "missing";
      });
  }

  test("[P1-5] every mutating MCP write pokes once through CommandPipeline with reason mcp_write, while reads, control-plane writes and rolled-back writes never poke", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-mcp-p1-5-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();
    const seedTask = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Seed Read Check Task",
    });

    const { rawToken: writerToken } = await adminSdk.tokens.create({
      name: "mcp-writer",
      scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research] },
    });
    const { rawToken: hiddenToken } = await adminSdk.tokens.create({
      name: "sse-inbox-only",
      scope: { permission: "read", spaceIds: [DEFAULT_SPACE_IDS.inbox] },
    });

    const binding = await adminSdk.threadBindings.upsert({
      target: { entityType: "task", entityId: seedTask.id },
      adeKind: "any",
      externalThreadId: "thr_p1_5_steering",
      title: "P1-5 Steering Binding",
      status: "running",
    });
    await adminSdk.threadBindings.steer(binding.id, {
      text: "Consume me and poke once",
      mode: "queued",
    });

    const ownerSse = await openSseEventCollector(`${baseUrl}/api/v1/events`);
    const hiddenSse = await openSseEventCollector(`${baseUrl}/api/v1/events`, hiddenToken);
    const mcp = await connectMcp(baseUrl, { token: writerToken });
    const pokes = () => ownerSse.events.filter((e) => e.event === "sync.poke");
    try {
      // Pure reads and read-only subactions never enter the write pipeline.
      await mcp.callTool({ name: "discover_schema", arguments: {} });
      await mcp.callTool({
        name: "manage_task",
        arguments: { action: "get", taskId: seedTask.id },
      });
      // Control-plane wake polls commit without a workspace-wide poke: no sync-tracked rows change.
      const polled = await mcp.callTool({ name: "poll_wake_events", arguments: {} });
      expect(polled.isError).toBeFalsy();
      await Bun.sleep(60);
      expect(pokes()).toHaveLength(0);

      // Consuming undelivered steering appends thread_binding sync_changelog rows and pokes once.
      const steered = await mcp.callTool({
        name: "manage_thread_binding",
        arguments: { action: "consume_steering", bindingId: binding.id },
      });
      expect(steered.isError).toBeFalsy();
      await ownerSse.waitForPokeCount(1);
      expect(pokes()).toHaveLength(1);
      expect(syncPokeReasons(ownerSse.events)).toEqual(["mcp_write"]);

      // Re-reading with consume_steering when nothing is undelivered emits no extra poke.
      const emptySteered = await mcp.callTool({
        name: "manage_thread_binding",
        arguments: { action: "consume_steering", bindingId: binding.id },
      });
      expect(emptySteered.isError).toBeFalsy();
      await Bun.sleep(60);
      expect(pokes()).toHaveLength(1);

      // A rejected write rolls back the pipeline's queue: a denied cross-space write cannot poke.
      const denied = await mcp.callTool({
        name: "upsert_document",
        arguments: {
          spaceId: DEFAULT_SPACE_IDS.inbox,
          title: "Out Of Scope Write",
          contentMarkdown: "# denied",
        },
      });
      expect(denied.isError).toBe(true);
      expect(readToolText(denied)).toContain("NOT_FOUND");
      await Bun.sleep(60);
      expect(pokes()).toHaveLength(1);

      // Committed entity writes poke exactly once, attributed to the MCP ingress.
      await mcp.callTool({
        name: "upsert_document",
        arguments: {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "MCP Poke Doc",
          contentMarkdown: "# Trigger poke",
        },
      });
      await ownerSse.waitForPokeCount(2);
      expect(pokes()).toHaveLength(2);
      expect(syncPokeReasons(ownerSse.events)).toEqual(["mcp_write", "mcp_write"]);

      await mcp.callTool({
        name: "manage_task",
        arguments: {
          action: "create",
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "MCP Poke Task",
        },
      });
      await ownerSse.waitForPokeCount(3);
      expect(pokes()).toHaveLength(3);
      expect(syncPokeReasons(ownerSse.events)).toEqual(["mcp_write", "mcp_write", "mcp_write"]);
      expect(hiddenSse.events.filter((e) => e.event === "sync.poke")).toHaveLength(0);
    } finally {
      await mcp.close();
      await ownerSse.close();
      await hiddenSse.close();
    }
  });

  test("[P1-5] clip_url keeps its SSRF fetch outside the SQLite write lock and still pokes once through the pipeline", async () => {
    const clipHtml =
      '<!doctype html><html><head><title>Lock Free Clip</title></head><body><article><h1>Lock Free Clip</h1><p>Clipped while the write lock stayed free.</p></article></body></html>';
    let releaseFetch = (): void => {};
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    let resolveFetchStarted = (): void => {};
    const fetchStarted = new Promise<void>((resolve) => {
      resolveFetchStarted = resolve;
    });

    const { baseUrl } = await startTestServer({
      prefix: "inkade-mcp-clip-lockfree-",
      clipperResolveDns: () => Promise.resolve(["93.184.216.34"]),
      clipperFetch: async () => {
        resolveFetchStarted();
        await fetchGate;
        return new Response(clipHtml, {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    const clipClient = await connectMcp(baseUrl);
    const writeClient = await connectMcp(baseUrl);
    const ownerSse = await openSseEventCollector(`${baseUrl}/api/v1/events`);
    try {
      const clipCall = clipClient.callTool({
        name: "clip_url",
        arguments: {
          url: "https://clip-lockfree.example/post",
          spaceId: DEFAULT_SPACE_IDS.research,
        },
      });
      // The injected fetch parks mid-flight: `clip_url` is now inside its network phase.
      await fetchStarted;

      const concurrentWrite = await Promise.race([
        writeClient.callTool({
          name: "manage_task",
          arguments: {
            action: "create",
            spaceId: DEFAULT_SPACE_IDS.research,
            title: "Write While Clipping",
          },
        }),
        Bun.sleep(2000).then(() => "still-blocked" as const),
      ]);
      // A lock-holding clip would have queued this write behind the parked fetch.
      expect(concurrentWrite).not.toBe("still-blocked");
      expect((concurrentWrite as { isError?: boolean }).isError).toBeFalsy();

      releaseFetch();
      const clipped = await clipCall;
      expect(clipped.isError).toBeFalsy();
      const clippedDocument = (clipped.structuredContent as { document: { title: string } })
        .document;
      expect(clippedDocument.title).toBe("Lock Free Clip");

      await ownerSse.waitForPokeCount(2);
      expect(syncPokeReasons(ownerSse.events)).toEqual(["mcp_write", "mcp_write"]);
    } finally {
      releaseFetch();
      await Promise.all([clipClient.close(), writeClient.close(), ownerSse.close()]);
    }
  });

  test("[P2] piggyback wake delivery on a read-only MCP tool writes zero spurious `wake` audit rows", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-mcp-piggyback-audit-",
    });
    const ownerSdk = createInkadeClient({ baseUrl });
    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Piggyback Audit Doc",
      contentMarkdown: "# Piggyback audit",
    });
    const binding = await ownerSdk.threadBindings.upsert({
      target: { entityType: "document", entityId: doc.id },
      adeKind: "claude-code",
      externalThreadId: "cc_piggyback_audit_1",
      title: "CC Piggyback Audit",
      status: "running",
    });
    const bridge = await connectMcp(baseUrl, {
      headers: {
        "x-inkade-host": "claude-code",
        "x-inkade-session-id": "cc_piggyback_audit_1",
      },
    });
    try {
      await ownerSdk.threadBindings.steer(binding.id, {
        text: "Piggyback audit steer",
        mode: "queued",
      });

      const read = await bridge.callTool({
        name: "get_document",
        arguments: { documentId: doc.id },
      });
      expect(read.isError).toBeFalsy();
      const body = JSON.parse(readToolText(read)) as {
        document: { id: string };
        _inkadeWakeMessages?: readonly { formattedPromptText: string }[];
      };
      expect(body.document.id).toBe(doc.id);
      // The piggyback drain really happened: it delivered the steered wake to this session.
      expect(body._inkadeWakeMessages).toHaveLength(1);
      expect(body._inkadeWakeMessages?.[0]?.formattedPromptText).toContain(
        "Piggyback audit steer",
      );

      const logs = await instance.kernel.syncAudit.listAuditLogs(
        asWorkspaceId(DEFAULT_WORKSPACE_ID),
        { limit: 500 },
      );
      // The ledger is live (the steer is audited), yet the read-only tool's piggyback poll is not.
      expect(logs.map((log) => log.action)).toContain("thread.binding.steer");
      expect(logs.filter((log) => log.action === "wake.piggyback_delivery")).toHaveLength(0);
      expect(logs.filter((log) => log.action.startsWith("wake."))).toHaveLength(0);
    } finally {
      await bridge.close();
    }
  });

  test("server.ts attributes SSE tool events to token vs user, forwards batchId, skips piggyback on poll_wake_events/empty wakes, attaches objectId conflict context, and gates MCP Apps on clientCapabilities", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-mcp-server-branches-",
    });
    const ownerSdk = createInkadeClient({ baseUrl });
    const scoped = await ownerSdk.tokens.create({
      name: "server-sse-token",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Server Branches Doc",
      contentMarkdown: "# Branches",
    });

    const events: InkadeEvent[] = [];
    let unsubscribe = instance.sseHub.onPublish((event) => {
      if (event.type === "agent.tool.started" || event.type === "agent.tool.finished") {
        events.push(event);
      }
    });
    const researchSse = await openSseEventCollector(`${baseUrl}/api/v1/events`);
    const tokenBridge = await connectMcp(baseUrl, {
      token: scoped.rawToken,
      headers: {
        "x-inkade-host": "claude-code",
        "x-inkade-session-id": "cc_srv_empty_1",
      },
    });
    const ownerMcp = await connectMcp(baseUrl);

    try {
      // Token principal stamps exact tokenId & tokenName on agent.tool.started/finished.
      const readRes = await tokenBridge.callTool({
        name: "get_document",
        arguments: { documentId: doc.id },
      });
      expect(readRes.isError).toBeFalsy();
      const parsedRead = JSON.parse(readToolText(readRes)) as Record<string, unknown>;
      // Bridge session with zero pending wakes must NOT attach _inkadeWakeMessages.
      expect("_inkadeWakeMessages" in parsedRead).toBe(false);

      const tokenEvent = events.find(
        (e) =>
          e.type === "agent.tool.finished" &&
          e.payload.toolName === "get_document" &&
          e.payload.tokenId === scoped.token.id,
      );
      expect(tokenEvent).toBeDefined();
      if (tokenEvent && tokenEvent.type === "agent.tool.finished") {
        expect(tokenEvent.payload.tokenName).toBe("server-sse-token");
        expect(tokenEvent.spaceId).toBe(DEFAULT_SPACE_IDS.research);
        expect(tokenEvent.documentId).toBe(doc.id);
      }

      // User principal stamps null tokenId & null tokenName.
      const ownerRead = await ownerMcp.callTool({
        name: "get_document",
        arguments: { documentId: doc.id },
      });
      expect(ownerRead.isError).toBeFalsy();
      const ownerEvent = events.find(
        (e) =>
          e.type === "agent.tool.finished" &&
          e.payload.toolName === "get_document" &&
          e.payload.tokenId === null,
      );
      expect(ownerEvent).toBeDefined();
      if (ownerEvent && ownerEvent.type === "agent.tool.finished") {
        expect(ownerEvent.payload.tokenName).toBeNull();
        expect(ownerEvent.spaceId).toBe(DEFAULT_SPACE_IDS.research);
        expect(ownerEvent.documentId).toBe(doc.id);
        expect(ownerEvent.documentKind).toBe("article");
        expect(ownerEvent.entityType).toBeUndefined();
      }
      const ownerStartEvent = events.find(
        (e) =>
          e.type === "agent.tool.started" &&
          e.payload.toolName === "get_document" &&
          e.payload.tokenId === null,
      );
      expect(ownerStartEvent?.entityType).toBe("document");
      expect(ownerStartEvent?.entityId).toBe(doc.id);

      // inspect_document_revisions sets sink.documentId without sink.spaceId, so finalMeta takes the startMeta-reuse branch
      // (single getDocumentById lookup vs two when effectiveDocId/effectiveSpaceId mismatch).
      const origGetById = instance.kernel.proseTree.getDocumentById.bind(instance.kernel.proseTree);
      let getByIdCalls = 0;
      instance.kernel.proseTree.getDocumentById = (wsId, docId) => {
        getByIdCalls += 1;
        return origGetById(wsId, docId);
      };
      try {
        await ownerMcp.callTool({ name: "inspect_document_revisions", arguments: { documentId: doc.id } });
        const withListenerCalls = getByIdCalls;
        getByIdCalls = 0;
        unsubscribe();
        await researchSse.close();
        await Bun.sleep(20);
        await ownerMcp.callTool({ name: "inspect_document_revisions", arguments: { documentId: doc.id } });
        const withoutListenerCalls = getByIdCalls;
        unsubscribe = instance.sseHub.onPublish((event) => {
          if (event.type === "agent.tool.started" || event.type === "agent.tool.finished") {
            events.push(event);
          }
        });
        expect(withListenerCalls - withoutListenerCalls).toBe(2);
      } finally {
        instance.kernel.proseTree.getDocumentById = origGetById;
      }
      const inspectEvent = events.find(
        (e) => e.type === "agent.tool.finished" && e.payload.toolName === "inspect_document_revisions",
      );
      expect(inspectEvent?.spaceId).toBe(DEFAULT_SPACE_IDS.research);
      expect(inspectEvent?.entityType).toBe("document");
      expect(inspectEvent?.entityId).toBe(doc.id);
      const researchSse2 = await openSseEventCollector(`${baseUrl}/api/v1/events`);
      try {

      // poll_wake_events must NOT run piggyback delivery (no _inkadeWakeMessages wrapper).
      const polled = await tokenBridge.callTool({
        name: "poll_wake_events",
        arguments: {},
      });
      expect(polled.isError).toBeFalsy();
      const parsedPoll = JSON.parse(readToolText(polled)) as Record<string, unknown>;
      expect("_inkadeWakeMessages" in parsedPoll).toBe(false);

      // ensure_space_path has no documentId; agent.tool.finished uses sink fast path (spaceId set, no entityType).
      const ensured = await ownerMcp.callTool({
        name: "ensure_space_path",
        arguments: { path: ["SseServerBranchSpace"] },
      });
      expect(ensured.isError).toBeFalsy();
      const ensuredDoc = JSON.parse(readToolText(ensured)) as { leafSpace: { id: string } };
      const ensureEvent = events.find(
        (e) => e.type === "agent.tool.finished" && e.payload.toolName === "ensure_space_path",
      );
      expect(ensureEvent?.spaceId).toBe(asSpaceId(ensuredDoc.leafSpace.id));
      expect(ensureEvent?.entityType).toBeUndefined();

      // Moving a document to another space recomputes finalMeta using sink fast path when effectiveSpaceId != startMeta.spaceId.
      const moveRes = await ownerMcp.callTool({
        name: "upsert_document",
        arguments: {
          documentId: doc.id,
          spaceId: ensuredDoc.leafSpace.id,
          title: "Server Branches Doc Moved",
        },
      });
      expect(moveRes.isError).toBeFalsy();
      const moveEvent = events.find(
        (e) => e.type === "agent.tool.finished" && e.payload.toolName === "upsert_document",
      );
      expect(moveEvent?.spaceId).toBe(asSpaceId(ensuredDoc.leafSpace.id));
      expect(moveEvent?.documentId).toBe(doc.id);
      expect(moveEvent?.documentKind).toBe("article");
      expect(moveEvent?.entityType).toBeUndefined();

      // Explicit batchId on createInkadeMcpServer flows into audit logs.
      const explicitBatchId = asAuditBatchId("bat_server_explicit_test");
      const batchMcp = createInkadeMcpServer(makeOwnerPrincipal(), instance.services, {
        kernel: instance.kernel,
        batchId: explicitBatchId,
      });
      const [batchClientT, batchServerT] = InMemoryTransport.createLinkedPair();
      const batchClient = new Client({ name: "batch-client", version: "1.0.0" });
      await Promise.all([batchMcp.connect(batchServerT), batchClient.connect(batchClientT)]);
      try {
        const batchDoc = await batchClient.callTool({
          name: "upsert_document",
          arguments: {
            spaceId: DEFAULT_SPACE_IDS.research,
            title: "Batched Doc",
            contentMarkdown: "# Batch",
          },
        });
        expect(batchDoc.isError).toBeFalsy();
        const logs = await instance.kernel.syncAudit.listAuditLogs(
          asWorkspaceId(DEFAULT_WORKSPACE_ID),
          { limit: 200 },
        );
        expect(logs.some((log) => log.batchId === explicitBatchId)).toBe(true);
      } finally {
        await Promise.all([batchClient.close(), batchMcp.close()]);
      }

      // manage_object conflict populates conflict context using parsedObjectId.
      await ownerMcp.callTool({
        name: "manage_object_type",
        arguments: {
          action: "create",
          typeId: "custom:srv_conflict_obj",
          name: "Conflict Obj",
          pluralName: "Conflict Objs",
        },
      });
      const createdObj = await ownerMcp.callTool({
        name: "manage_object",
        arguments: {
          action: "create",
          typeId: "custom:srv_conflict_obj",
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Versioned Object",
        },
      });
      const objId = (JSON.parse(readToolText(createdObj)) as { object: { id: string } }).object.id;
      const conflictRes = await ownerMcp.callTool({
        name: "manage_object",
        arguments: {
          action: "update",
          objectId: objId,
          title: "Stale Update",
          expectedVersion: 99,
        },
      });
      expect(conflictRes.isError).toBe(true);
      const conflictPayload = JSON.parse(readToolText(conflictRes)) as {
        error: { code: string };
        current?: { objectId?: string; version?: number };
      };
      expect(conflictPayload.error.code).toBe("VERSION_CONFLICT");
      expect(conflictPayload.current?.objectId).toBe(objId);
      expect(conflictPayload.current?.version).toBe(1);
      } finally {
        await researchSse2.close();
      }

      // clientCapabilities: {} must NOT enable MCP Apps extension even when embedTickets is present.
      const embedTickets = new EmbedTicketManager();
      const noUiMcp = createInkadeMcpServer(makeOwnerPrincipal(), instance.services, {
        kernel: instance.kernel,
        embedTickets,
        clientCapabilities: {},
      });
      const [noUiClientT, noUiServerT] = InMemoryTransport.createLinkedPair();
      const noUiClient = new Client({ name: "no-ui-client", version: "1.0.0" });
      await Promise.all([noUiMcp.connect(noUiServerT), noUiClient.connect(noUiClientT)]);
      try {
        const noUiTools = await noUiClient.listTools();
        expect(noUiTools.tools.some((t) => t.name === "show_inkade_view")).toBe(false);
      } finally {
        await Promise.all([noUiClient.close(), noUiMcp.close()]);
      }

      // clientCapabilities: undefined enables MCP Apps lazily via oninitialized when client advertises UI support.
      const uiMcp = createInkadeMcpServer(makeOwnerPrincipal(), instance.services, {
        kernel: instance.kernel,
        embedTickets,
      });
      const [uiClientT, uiServerT] = InMemoryTransport.createLinkedPair();
      const uiClient = new Client(
        { name: "ui-client", version: "1.0.0" },
        { capabilities: { experimental: { "io.modelcontextprotocol/ui": {} } } },
      );
      await Promise.all([uiMcp.connect(uiServerT), uiClient.connect(uiClientT)]);
      try {
        await Bun.sleep(25);
        const uiTools = await uiClient.listTools();
        expect(uiTools.tools.some((t) => t.name === "show_inkade_view")).toBe(true);
      } finally {
        await Promise.all([uiClient.close(), uiMcp.close()]);
      }
    } finally {
      unsubscribe();
      await Promise.all([tokenBridge.close(), ownerMcp.close(), researchSse.close()]);
    }
  });
});
