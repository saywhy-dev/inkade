import { afterEach, describe, expect, test } from "bun:test";
import { asWorkspaceId, INKADE_TOOL_DEFINITIONS, type InkadeEvent } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { REGISTERED_MCP_TOOL_NAMES } from "./mcp/server.ts";
import {
  cleanupAllTestServers,
  connectMcpClient,
  readMcpToolText,
  startTestServer,
  subscribeSseUntil,
} from "./test/harness.ts";

const startPhase2Server = () =>
  startTestServer({ prefix: "inkade-mcp-realtime-test-" });

afterEach(cleanupAllTestServers);

describe("Phase 2 MCP realtime SSE, claim/get tools, and tool catalog", () => {
  test("aligns INKADE_TOOL_DEFINITIONS 1:1 with REGISTERED_MCP_TOOL_NAMES and live MCP listTools", async () => {
    const { baseUrl } = await startPhase2Server();
    const mcpConn = await connectMcpClient(baseUrl, { name: "phase2-test-client" });
    try {
      const listed = await mcpConn.client.listTools();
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
      await mcpConn.close();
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

    const [adminSse, restrictedSse, mcpConn] = await Promise.all([
      subscribeSseUntil({ baseUrl }),
      subscribeSseUntil({ baseUrl, token: restrictedToken.rawToken }),
      connectMcpClient(baseUrl, { name: "phase2-test-client", token: researchToken.rawToken }),
    ]);

    try {
      const res = await mcpConn.client.callTool({
        name: "get_document",
        arguments: { documentId: researchDoc.id },
      });
      expect(res.isError).toBeFalsy();

      const started = (await adminSse.waitForEvent(
        (e) => e.type === "agent.tool.started",
        "agent.tool.started",
      )) as InkadeEvent<"agent.tool.started">;
      const finished = (await adminSse.waitForEvent(
        (e) => e.type === "agent.tool.finished",
        "agent.tool.finished",
      )) as InkadeEvent<"agent.tool.finished">;

      expect(started.payload.toolName).toBe("get_document");
      expect(started.payload.tokenName).toBe("Research Agent");
      expect(started.payload.transport).toBe("mcp");
      expect(started.payload.mutating).toBe(false);

      expect(finished.payload.invocationId).toBe(started.payload.invocationId);
      expect(finished.payload.status).toBe("ok");

      // Emit a canary sentinel event in Daily space to flush restrictedSse without sleeping
      const canaryDoc = await adminClient.documents.create({
        spaceId: DEFAULT_SPACE_IDS.daily,
        kind: "article",
        title: "Daily Canary Sentinel",
        contentMarkdown: "flush",
      });
      await restrictedSse.waitForEvent(
        (e) => e.type === "entity.changed" && e.documentId === canaryDoc.id,
        "daily canary sentinel",
      );

      // Restricted Daily token must NOT see Research Space agent.tool.* activity!
      expect(restrictedSse.events.some((e) => e.type.startsWith("agent.tool."))).toBe(false);

      // Transient events must NOT enter SSE replay ring buffer!
      const replay = instance.sseHub.getEventsSince(0, asWorkspaceId("ws_default"));
      expect(replay.some((e) => e.type.startsWith("agent.tool."))).toBe(false);
    } finally {
      await mcpConn.close();
      adminSse.close();
      restrictedSse.close();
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
      target: { entityType: "document", entityId: doc.id },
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

    const mcpConn = await connectMcpClient(baseUrl, { name: "phase2-test-client" });
    try {
      const claimRes = await mcpConn.client.callTool({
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
      const claimParsed = JSON.parse(readMcpToolText(claimRes)) as {
        binding: { adeKind: string; externalThreadId: string };
      };
      expect(claimParsed.binding.adeKind).toBe("cursor");
      expect(claimParsed.binding.externalThreadId).toBe("cur_thread_42");

      const readToken = await adminClient.tokens.create({
        name: "Read-only Binding Inspector",
        scope: {
          permission: "read",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      const readMcpConn = await connectMcpClient(baseUrl, {
        name: "phase2-read-client",
        token: readToken.rawToken,
      });
      try {
        const readTools = await readMcpConn.client.listTools();
        expect(readTools.tools.some((tool) => tool.name === "get_thread_binding")).toBe(true);
        expect(readTools.tools.some((tool) => tool.name === "manage_thread_binding")).toBe(false);
        const readGetRes = await readMcpConn.client.callTool({
          name: "get_thread_binding",
          arguments: { bindingId: pending.id },
        });
        expect(readGetRes.isError).toBeFalsy();
        const readParsed = JSON.parse(readMcpToolText(readGetRes)) as {
          binding: { steeringQueue?: Array<{ mode: string; deliveredAt: string | null }> };
        };
        expect(readParsed.binding.steeringQueue?.length).toBe(1);
        expect(readParsed.binding.steeringQueue?.[0]?.mode).toBe("queued");
        expect(readParsed.binding.steeringQueue?.[0]?.deliveredAt).toBeNull();
      } finally {
        await readMcpConn.close();
      }

      const consumeRes = await mcpConn.client.callTool({
        name: "manage_thread_binding",
        arguments: {
          action: "consume_steering",
          bindingId: pending.id,
        },
      });
      expect(consumeRes.isError).toBeFalsy();
      const getParsed = JSON.parse(readMcpToolText(consumeRes)) as {
        binding: { steeringQueue?: Array<{ deliveredAt: string | null }> };
      };
      expect(getParsed.binding.steeringQueue?.length).toBe(1);
      expect(getParsed.binding.steeringQueue?.[0]?.deliveredAt).not.toBeNull();
    } finally {
      await mcpConn.close();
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

    const [writeMcpConn, readMcpConn] = await Promise.all([
      connectMcpClient(baseUrl, {
        name: "phase2-write-client",
        token: researchWriteToken.rawToken,
      }),
      connectMcpClient(baseUrl, {
        name: "phase2-read-client",
        token: researchReadToken.rawToken,
      }),
    ]);
    const writeMcp = writeMcpConn.client;
    const readMcp = readMcpConn.client;
    try {
      // Scoped token without '*' cannot create a top-level Space
      const rootDenied = await writeMcp.callTool({
        name: "ensure_space_path",
        arguments: { parentId: null, path: ["Unauthorized Root"] },
      });
      expect(rootDenied.isError).toBe(true);
      expect(readMcpToolText(rootDenied)).toContain("FORBIDDEN");

      // Read-only token cannot create a nested Space under an authorized parent (hidden by scope + defense-in-depth)
      const readDenied = await readMcp.callTool({
        name: "ensure_space_path",
        arguments: { parentId: DEFAULT_SPACE_IDS.research, path: ["Read Only Denied"] },
      });
      expect(readDenied.isError).toBe(true);
      expect(readMcpToolText(readDenied)).toContain("FORBIDDEN");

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
      const created = JSON.parse(readMcpToolText(createRes)) as {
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
      const updated = JSON.parse(readMcpToolText(updateRes)) as {
        space: { name: string; sortOrder: number; color: string };
      };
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
      expect(readMcpToolText(promoteDenied)).toContain("FORBIDDEN");

      // Self-parenting cycle is rejected cleanly with INVALID_PARENT_CYCLE
      const cycleRes = await writeMcp.callTool({
        name: "update_space",
        arguments: {
          spaceId: created.leafSpace.id,
          parentId: created.leafSpace.id,
        },
      });
      expect(cycleRes.isError).toBe(true);
      expect(readMcpToolText(cycleRes)).toContain("INVALID_PARENT_CYCLE");
    } finally {
      await Promise.all([writeMcpConn.close(), readMcpConn.close()]);
    }
  });
});
