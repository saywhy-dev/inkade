import { afterEach, describe, expect, test } from "bun:test";
import { cleanupAllTestServers, startTestServer } from "../test/harness.ts";

const ACCEPT = "application/json, text/event-stream";

interface McpCallResult {
  readonly status: number;
  readonly sessionId: string | null;
  readonly text: string;
}

afterEach(async () => {
  await cleanupAllTestServers();
});

describe("MCP streamable HTTP session termination", () => {
  test("DELETE /mcp revokes the session id while legitimate new sessions keep working", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-mcp-session-" });

    const post = async (body: unknown, sessionId?: string): Promise<McpCallResult> => {
      const response = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          accept: ACCEPT,
          "content-type": "application/json",
          ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        },
        body: JSON.stringify(body),
      });
      return {
        status: response.status,
        sessionId: response.headers.get("mcp-session-id"),
        text: await response.text(),
      };
    };

    const initialize = async (): Promise<string> => {
      const result = await post({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "session-revocation-test", version: "1" },
        },
      });
      expect(result.status).toBe(200);
      expect(result.sessionId).not.toBeNull();
      return result.sessionId as string;
    };

    const callWhoami = (sessionId: string): Promise<McpCallResult> =>
      post(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "whoami_scope", arguments: {} },
        },
        sessionId,
      );

    const doomedSessionId = await initialize();
    const bystanderSessionId = await initialize();

    // The session is live before termination.
    expect((await callWhoami(doomedSessionId)).status).toBe(200);

    const deleteResponse = await fetch(`${baseUrl}/mcp`, {
      method: "DELETE",
      headers: { accept: ACCEPT, "mcp-session-id": doomedSessionId },
    });
    expect(deleteResponse.status).toBe(200);
    await deleteResponse.text();

    // A stale session id can no longer execute a tool call.
    const staleCall = await callWhoami(doomedSessionId);
    expect(staleCall.status).toBe(404);
    expect(staleCall.text).not.toContain("principalKind");

    // Termination is per-session: a concurrent, unterminated session is unaffected.
    const bystanderCall = await callWhoami(bystanderSessionId);
    expect(bystanderCall.status).toBe(200);
    expect(bystanderCall.text).toContain("principalKind");

    // A client that reconnects always starts from `initialize`, which mints a fresh session.
    const reconnectedSessionId = await initialize();
    expect(reconnectedSessionId).not.toBe(doomedSessionId);
    const reconnectedCall = await callWhoami(reconnectedSessionId);
    expect(reconnectedCall.status).toBe(200);
    expect(reconnectedCall.text).toContain("principalKind");

    // Terminating an unknown session id is inert and never creates a tombstone.
    const unknownDelete = await fetch(`${baseUrl}/mcp`, {
      method: "DELETE",
      headers: { accept: ACCEPT, "mcp-session-id": "ink_mcp_unknown_session" },
    });
    expect(unknownDelete.status).toBe(200);
    await unknownDelete.text();
    expect((await callWhoami(bystanderSessionId)).status).toBe(200);
  });
});
