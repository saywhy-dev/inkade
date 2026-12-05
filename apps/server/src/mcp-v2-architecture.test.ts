import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";

afterEach(cleanupAllTestServers);

function readToolText(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  const textBlock = content.find((c) => c.type === "text");
  return textBlock?.text ?? "";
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
    const { rawToken: articleOnlyToken } = await adminSdk.tokens.create({
      name: "v2-article-only",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        allowedKinds: ["article"],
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
    const articleOnlyClient = await connectMcp(baseUrl, {
      token: articleOnlyToken,
    });

    try {
      // Global server instructions advertised during MCP initialize
      const instructions = adminClient.getInstructions() ?? "";
      expect(instructions).toContain("ensure_space_path");
      expect(instructions).toContain("upsert_document");

      // Admin sees all 36 consolidated tools with title + outputSchema + annotations
      const adminListed = await adminClient.listTools();
      expect(adminListed.tools).toHaveLength(36);
      for (const tool of adminListed.tools) {
        expect(tool.title).toBeTruthy();
        expect(tool.outputSchema).toBeDefined();
        expect(tool.annotations).toBeDefined();
      }

      // ?toolsets=knowledge + write token -> 22 tools (core + docs + highlights only)
      const kwListed = await knowledgeWriteClient.listTools();
      const kwNames = kwListed.tools.map((t) => t.name);
      expect(kwNames).toHaveLength(22);
      expect(kwNames).toContain("ensure_space_path");
      expect(kwNames).toContain("upsert_document");
      expect(kwNames).toContain("list_highlights");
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

      // allowedKinds: ["article"] hides outline-only and clip-only tools from listTools
      const articleOnlyListed = await articleOnlyClient.listTools();
      const articleOnlyNames = articleOnlyListed.tools.map((t) => t.name);
      expect(articleOnlyNames).toContain("upsert_document");
      expect(articleOnlyNames).not.toContain("get_daily_outline");
      expect(articleOnlyNames).not.toContain("append_outline_node");
      expect(articleOnlyNames).not.toContain("batch_mutate_outline");
      expect(articleOnlyNames).not.toContain("clip_url");
    } finally {
      await Promise.all([
        adminClient.close(),
        knowledgeWriteClient.close(),
        headerKnowledgeReadClient.close(),
        articleOnlyClient.close(),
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
          offset: 0,
        },
      });
      expect(page1Res.isError).toBeFalsy();
      const page1 = page1Res.structuredContent as {
        documents: Array<{ id: string }>;
        total: number;
        hasMore: boolean;
        nextOffset: number | null;
      };
      expect(page1.documents).toHaveLength(2);
      expect(page1.total).toBe(3);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextOffset).toBe(2);

      const page2Res = await mcp.callTool({
        name: "list_documents",
        arguments: {
          spaceId: "research/05-archive/round-51",
          limit: 2,
          offset: 2,
        },
      });
      const page2 = page2Res.structuredContent as {
        documents: Array<{ id: string }>;
        total: number;
        hasMore: boolean;
        nextOffset: number | null;
      };
      expect(page2.documents).toHaveLength(1);
      expect(page2.total).toBe(3);
      expect(page2.hasMore).toBe(false);
      expect(page2.nextOffset).toBeNull();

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
        "list_highlights",
      );
    } finally {
      await mcp.close();
    }
  });

  test("list_tasks returns paginated structuredContent with total, hasMore, and nextOffset", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-mcp-v2-tasks-" });
    const mcp = await connectMcp(baseUrl, { query: "toolsets=daily" });
    try {
      await mcp.callTool({
        name: "upsert_task",
        arguments: { title: "Task Alpha", scheduledDate: "2026-12-06" },
      });
      await mcp.callTool({
        name: "upsert_task",
        arguments: { title: "Task Beta", scheduledDate: "2026-12-06" },
      });

      const page1 = await mcp.callTool({
        name: "list_tasks",
        arguments: { status: "open", limit: 1, offset: 0 },
      });
      expect(page1.isError).toBeFalsy();
      const p1 = page1.structuredContent as {
        tasks: Array<{ title: string }>;
        total: number;
        hasMore: boolean;
        nextOffset: number | null;
      };
      expect(p1.tasks).toHaveLength(1);
      expect(p1.total).toBe(2);
      expect(p1.hasMore).toBe(true);
      expect(p1.nextOffset).toBe(1);
    } finally {
      await mcp.close();
    }
  });
});
