import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { asWorkspaceId, INKADE_TOOL_DEFINITIONS, type InkadeEvent } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient, subscribeInkadeEvents } from "@inkade/sdk";
import { REGISTERED_MCP_TOOL_NAMES } from "./mcp/server.ts";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";

const startPhase2Server = () =>
  startTestServer({ prefix: "inkade-mcp-realtime-test-" });

async function connectMcp(baseUrl: string, token?: string): Promise<Client> {
  const client = new Client({ name: "phase2-test-client", version: "1.0.0" });
  const transport = token
    ? new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      })
    : new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`));
  await client.connect(transport);
  return client;
}

afterEach(cleanupAllTestServers);

describe("Phase 2 MCP realtime SSE, claim/get tools, and tool catalog", () => {
  test("aligns INKADE_TOOL_DEFINITIONS 1:1 with REGISTERED_MCP_TOOL_NAMES and live MCP listTools", async () => {
    const { baseUrl } = await startPhase2Server();
    const mcp = await connectMcp(baseUrl);
    try {
      const listed = await mcp.listTools();
      const serverToolNames = listed.tools.map((t) => t.name).sort();
      const catalogMcpNames = INKADE_TOOL_DEFINITIONS.map((t) => t.mcpName).sort();
      const registeredConst = [...REGISTERED_MCP_TOOL_NAMES].sort();

      expect(serverToolNames).toEqual(registeredConst);
      expect(catalogMcpNames).toEqual(registeredConst);

      const listedByName = new Map(listed.tools.map((tool) => [tool.name, tool]));
      for (const catalogTool of INKADE_TOOL_DEFINITIONS) {
        const listedTool = listedByName.get(catalogTool.mcpName);
        expect(listedTool?.annotations).toMatchObject(catalogTool.annotations);
      }
    } finally {
      await mcp.close();
    }
  });

  test("emits transient scoped agent.tool.started/finished without polluting replay buffer or leaking cross-space", async () => {
    const { baseUrl, instance } = await startPhase2Server();
    const adminClient = createInkadeClient({ baseUrl });

    const researchDoc = await adminClient.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Private Research Paper",
      contentMarkdown: "# Findings\nConfidential notes.",
    });

    const restrictedToken = await adminClient.tokens.create({
      name: "Daily Only Token",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const researchToken = await adminClient.tokens.create({
      name: "Research Agent",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const adminEvents: InkadeEvent[] = [];
    const restrictedEvents: InkadeEvent[] = [];

    const adminSub = subscribeInkadeEvents(
      { baseUrl },
      { onEvent: (evt) => adminEvents.push(evt) },
    );
    const restrictedSub = subscribeInkadeEvents(
      { baseUrl, token: restrictedToken.rawToken },
      { onEvent: (evt) => restrictedEvents.push(evt) },
    );

    const mcp = await connectMcp(baseUrl, researchToken.rawToken);
    try {
      await new Promise((r) => setTimeout(r, 80));

      const res = await mcp.callTool({
        name: "get_document",
        arguments: { documentId: researchDoc.id },
      });
      expect(res.isError).toBeFalsy();

      await new Promise((r) => setTimeout(r, 80));

      const adminToolEvents = adminEvents.filter((e) => e.type.startsWith("agent.tool."));
      expect(adminToolEvents.some((e) => e.type === "agent.tool.started")).toBe(true);
      expect(adminToolEvents.some((e) => e.type === "agent.tool.finished")).toBe(true);

      const started = adminToolEvents.find((e) => e.type === "agent.tool.started");
      if (!started) {
        throw new Error("Expected agent.tool.started event");
      }
      expect(started.payload.toolName).toBe("get_document");
      expect(started.payload.tokenName).toBe("Research Agent");
      expect(started.payload.transport).toBe("mcp");
      expect(started.payload.mutating).toBe(false);

      const finished = adminToolEvents.find((e) => e.type === "agent.tool.finished");
      if (!finished) {
        throw new Error("Expected agent.tool.finished event");
      }
      expect(finished.payload.invocationId).toBe(started.payload.invocationId);
      expect(finished.payload.status).toBe("ok");

      // Restricted Daily token must NOT see Research Space agent.tool.* activity!
      expect(restrictedEvents.some((e) => e.type.startsWith("agent.tool."))).toBe(false);

      // Transient events must NOT enter SSE replay ring buffer!
      const replay = instance.sseHub.getEventsSince(0, asWorkspaceId("ws_default"));
      expect(replay.some((e) => e.type.startsWith("agent.tool."))).toBe(false);
    } finally {
      await mcp.close();
      adminSub.unsubscribe();
      restrictedSub.unsubscribe();
    }
  });

  test("manage_thread_binding(claim) and get_thread_binding complete headless MCP coordination loop", async () => {
    const { baseUrl } = await startPhase2Server();
    const adminClient = createInkadeClient({ baseUrl });
    const doc = await adminClient.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "MCP Claim Loop Spec",
      contentMarkdown: "# Loop",
    });

    const pending = await adminClient.threadBindings.upsert({
      documentId: doc.id,
      nodeId: null,
      adeKind: "any",
      externalThreadId: "thr_pending_mcp_1",
      title: "Queue via Web",
      status: "queued",
      unreadResult: false,
    });

    await adminClient.threadBindings.steer(pending.id, {
      text: "Check SQLite WAL constraints too",
      mode: "interrupt",
    });

    const mcp = await connectMcp(baseUrl);
    try {
      const claimRes = await mcp.callTool({
        name: "manage_thread_binding",
        arguments: {
          action: "claim",
          bindingId: pending.id,
          adeKind: "cursor",
          externalThreadId: "cur_thread_42",
          status: "running",
        },
      });
      expect(claimRes.isError).toBeFalsy();
      const claimParsed = JSON.parse(
        (claimRes.content as Array<{ text: string }>)[0]!.text,
      ) as { binding: { adeKind: string; externalThreadId: string } };
      expect(claimParsed.binding.adeKind).toBe("cursor");
      expect(claimParsed.binding.externalThreadId).toBe("cur_thread_42");

      const getRes = await mcp.callTool({
        name: "get_thread_binding",
        arguments: {
          bindingId: pending.id,
          consumeSteering: true,
        },
      });
      expect(getRes.isError).toBeFalsy();
      const getParsed = JSON.parse(
        (getRes.content as Array<{ text: string }>)[0]!.text,
      ) as { binding: { steeringQueue?: Array<{ deliveredAt: string | null }> } };
      expect(getParsed.binding.steeringQueue?.length).toBe(1);
      expect(getParsed.binding.steeringQueue?.[0]?.deliveredAt).not.toBeNull();
    } finally {
      await mcp.close();
    }
  });

  test("ensure_space_path & update_space over MCP enforce parent scope, cycles, and allow immediate child writes", async () => {
    const { baseUrl } = await startPhase2Server();
    const adminClient = createInkadeClient({ baseUrl });

    const researchWriteToken = await adminClient.tokens.create({
      name: "Research Space Manager",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const researchReadToken = await adminClient.tokens.create({
      name: "Research Read Only",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const writeMcp = await connectMcp(baseUrl, researchWriteToken.rawToken);
    const readMcp = await connectMcp(baseUrl, researchReadToken.rawToken);
    try {
      // Scoped token without '*' cannot create a top-level Space
      const rootDenied = await writeMcp.callTool({
        name: "ensure_space_path",
        arguments: { parentId: null, path: ["Unauthorized Root"] },
      });
      expect(rootDenied.isError).toBe(true);
      expect((rootDenied.content as Array<{ text: string }>)[0]!.text).toContain("FORBIDDEN");

      // Read-only token cannot create a nested Space under an authorized parent (hidden by scope + defense-in-depth)
      const readDenied = await readMcp.callTool({
        name: "ensure_space_path",
        arguments: { parentId: DEFAULT_SPACE_IDS.research, path: ["Read Only Denied"] },
      });
      expect(readDenied.isError).toBe(true);
      expect((readDenied.content as Array<{ text: string }>)[0]!.text).toContain("FORBIDDEN");

      // Scoped write token can create a nested Space under its authorized parent
      const createRes = await writeMcp.callTool({
        name: "ensure_space_path",
        arguments: {
          parentId: DEFAULT_SPACE_IDS.research,
          path: ["01-主线决策与看板"],
          slug: "side-hustle-board",
          icon: "BookOpen",
          color: "emerald",
          defaultKind: "article",
          sortOrder: 10,
        },
      });
      expect(createRes.isError).toBeFalsy();
      const created = JSON.parse(
        (createRes.content as Array<{ text: string }>)[0]!.text,
      ) as {
        leafSpace: {
          id: string;
          parentId: string | null;
          name: string;
          slug: string;
          sortOrder: number;
        };
        createdCount: number;
      };
      expect(created.createdCount).toBe(1);
      expect(created.leafSpace.id.startsWith("spc_")).toBe(true);
      expect(created.leafSpace.parentId).toBe(DEFAULT_SPACE_IDS.research);
      expect(created.leafSpace.name).toBe("01-主线决策与看板");
      expect(created.leafSpace.slug).toBe("side-hustle-board");
      expect(created.leafSpace.sortOrder).toBe(10);

      // Immediately creating a document in the newly created child Space succeeds (descendant inheritance)
      const docRes = await writeMcp.callTool({
        name: "upsert_document",
        arguments: {
          spaceId: created.leafSpace.id,
          kind: "article",
          title: "当前决策总览",
          contentMarkdown: "# 当前决策总览\n\n第一轮结论。",
        },
      });
      expect(docRes.isError).toBeFalsy();

      // Updating the child Space's name, sortOrder, and color succeeds
      const updateRes = await writeMcp.callTool({
        name: "update_space",
        arguments: {
          spaceId: created.leafSpace.id,
          name: "01-主线决策与天梯看板",
          sortOrder: 5,
          color: "blue",
        },
      });
      expect(updateRes.isError).toBeFalsy();
      const updated = JSON.parse(
        (updateRes.content as Array<{ text: string }>)[0]!.text,
      ) as { space: { name: string; sortOrder: number; color: string } };
      expect(updated.space.name).toBe("01-主线决策与天梯看板");
      expect(updated.space.sortOrder).toBe(5);
      expect(updated.space.color).toBe("blue");

      // Scoped token cannot promote child Space to root (requires '*' write scope)
      const promoteDenied = await writeMcp.callTool({
        name: "update_space",
        arguments: {
          spaceId: created.leafSpace.id,
          parentId: null,
        },
      });
      expect(promoteDenied.isError).toBe(true);
      expect((promoteDenied.content as Array<{ text: string }>)[0]!.text).toContain("FORBIDDEN");

      // Self-parenting cycle is rejected cleanly with INVALID_PARENT_CYCLE
      const cycleRes = await writeMcp.callTool({
        name: "update_space",
        arguments: {
          spaceId: created.leafSpace.id,
          parentId: created.leafSpace.id,
        },
      });
      expect(cycleRes.isError).toBe(true);
      expect((cycleRes.content as Array<{ text: string }>)[0]!.text).toContain(
        "INVALID_PARENT_CYCLE",
      );
    } finally {
      await Promise.all([writeMcp.close(), readMcp.close()]);
    }
  });
});
