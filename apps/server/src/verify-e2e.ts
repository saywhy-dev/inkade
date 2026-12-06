import { strict as assert } from "node:assert";
import { INKADE_MCP_TOOL_NAMES, type InkadeMcpToolName } from "@inkade/core";
import { createInkadeClient } from "@inkade/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startTestServer } from "./test/harness.ts";

function callMcpV2Tool(
  client: Client,
  name: InkadeMcpToolName,
  args: Record<string, unknown>,
) {
  return client.callTool({ name, arguments: args });
}

function readToolJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as Record<string, unknown>;
  }
  const items = Array.isArray(result.content) ? result.content : [];
  const first = items[0] as { text?: string } | undefined;
  return first?.text ? (JSON.parse(first.text) as Record<string, unknown>) : {};
}

async function runE2E(): Promise<void> {
  process.env.INKADE_LOG_LEVEL ??= "silent";
  const harness = await startTestServer({ prefix: "inkade-verify-e2e-" });
  const sdk = createInkadeClient({ baseUrl: harness.baseUrl });
  const mcpClient = new Client({ name: "inkade-verify-e2e", version: "1.0.0" });

  try {
    const bootstrapRes = await fetch(`${harness.baseUrl}/api/v1/bootstrap`);
    const bootstrap = (await bootstrapRes.json()) as Record<string, unknown>;
    assert.equal(typeof bootstrap.initialized, "boolean");

    const spaces = await sdk.spaces.list();
    assert.ok(spaces.length >= 1, "Expected seeded spaces");

    const { rawToken } = await sdk.tokens.create({
      name: "verify-e2e-agent",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const transport = new StreamableHTTPClientTransport(new URL(`${harness.baseUrl}/mcp`), {
      requestInit: {
        headers: {
          authorization: `Bearer ${rawToken}`,
        },
      },
    });
    await mcpClient.connect(transport);

    const listed = await mcpClient.listTools();
    assert.ok(
      listed.tools.length > 0 && listed.tools.length <= INKADE_MCP_TOOL_NAMES.length,
      `Unexpected MCP tool count: ${listed.tools.length}`,
    );

    const whoami = readToolJson(await callMcpV2Tool(mcpClient, "whoami_scope", {}));
    assert.equal((whoami.scope as { permission?: string } | undefined)?.permission, "write");
    assert.ok(Array.isArray(whoami.visibleSpaceIds));

    const spacePath = await callMcpV2Tool(mcpClient, "ensure_space_path", {
      path: ["Verify", "E2E"],
    });
    assert.equal(spacePath.isError, undefined);

    const upserted = readToolJson(
      await callMcpV2Tool(mcpClient, "upsert_document", {
        spaceId: "Verify/E2E",
        title: "MCP V2 Smoke Note",
        kind: "article",
        contentMarkdown: "# Hello\n\nMCP V2 live check.",
        tags: ["e2e"],
      }),
    );
    const docObj = upserted.document as { id?: string } | undefined;
    assert.ok(Boolean(docObj?.id), "upsert_document should return created document id");

    const fetched = readToolJson(
      await callMcpV2Tool(mcpClient, "get_document", {
        documentId: docObj!.id,
      }),
    );
    assert.equal((fetched.document as { id?: string } | undefined)?.id, docObj!.id);

    const search = readToolJson(
      await callMcpV2Tool(mcpClient, "search_documents", {
        q: "Smoke",
        mode: "keyword",
      }),
    );
    const hits = Array.isArray(search.hits) ? search.hits : [];
    assert.ok(hits.length >= 1, "search_documents should find created document");

    console.log("MCP V2 + REST E2E smoke verification passed.");
  } finally {
    try {
      await mcpClient.close();
    } catch {
      // ignore client transport teardown error on exit
    }
    await harness.cleanup();
  }
}

await runE2E();
