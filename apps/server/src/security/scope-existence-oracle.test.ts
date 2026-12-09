import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { cleanupAllTestServers, startTestServer } from "../test/harness.ts";

const HIDDEN_TITLE = "SCOPE_ORACLE_HIDDEN_TITLE";
const RANDOM_DOC_ID = "doc_zzzzzzzzzzzz9999";

afterEach(async () => {
  await cleanupAllTestServers();
});

interface HttpResult {
  readonly status: number;
  readonly code: string | undefined;
  readonly text: string;
}

describe("scoped token existence oracle", () => {
  test("hidden and nonexistent :id resources return indistinguishable 404 NOT_FOUND across REST and MCP", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-scope-oracle-" });
    const call = async (path: string, init: RequestInit = {}): Promise<HttpResult> => {
      const response = await fetch(`${baseUrl}${path}`, init);
      const text = await response.text();
      let code: string | undefined;
      try {
        const parsed = JSON.parse(text) as { readonly error?: { readonly code?: string } };
        code = parsed.error?.code;
      } catch {
        code = undefined;
      }
      return { status: response.status, code, text };
    };
    const headers = (token?: string): Record<string, string> => ({
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    });

    const hiddenDoc = await call("/api/v1/documents", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        spaceId: "spc_inbox",
        kind: "article",
        title: HIDDEN_TITLE,
        tags: ["secret"],
        contentMarkdown: "oracle body",
      }),
    });
    const hiddenId = (JSON.parse(hiddenDoc.text) as { readonly document: { readonly id: string } })
      .document.id;

    const highlight = await call(`/api/v1/documents/${hiddenId}/highlights`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ quote: "oracle", startOffset: 0, endOffset: 3 }),
    });
    const highlightId = (
      JSON.parse(highlight.text) as {
        readonly highlight?: { readonly id: string };
        readonly id?: string;
      }
    );
    const realHighlightId = highlightId.highlight?.id ?? highlightId.id;

    const task = await call("/api/v1/tasks", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ title: "oracle task", documentId: hiddenId }),
    });
    const taskBody = JSON.parse(task.text) as {
      readonly task?: { readonly id: string };
      readonly id?: string;
    };
    const taskId = taskBody.task?.id ?? taskBody.id;

    const attachment = await call("/api/v1/attachments", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        filename: "oracle.txt",
        mimeType: "text/plain",
        contentBase64: "aGVsbG8=",
        documentId: hiddenId,
      }),
    });
    const attachmentBody = JSON.parse(attachment.text) as {
      readonly attachment: { readonly id: string };
    };
    const attachmentId = attachmentBody.attachment.id;

    const binding = await call("/api/v1/thread-bindings", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        documentId: hiddenId,
        adeKind: "bb",
        externalThreadId: "oracle-thread",
        title: "oracle binding",
      }),
    });
    const bindingBody = JSON.parse(binding.text) as {
      readonly binding?: { readonly id: string };
      readonly threadBinding?: { readonly id: string };
    };
    const bindingId = bindingBody.binding?.id ?? bindingBody.threadBinding?.id;

    const minted = await call("/api/v1/tokens", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        name: "oracle-probe",
        scope: {
          permission: "read",
          spaceIds: ["spc_research"],
          denyHardDelete: true,
        },
      }),
    });
    const token = (JSON.parse(minted.text) as { readonly rawToken: string }).rawToken;

    type Probe = {
      readonly name: string;
      readonly path: (id: string) => string;
      readonly method: "GET" | "POST" | "PATCH";
      readonly realId: string;
      readonly randomId: string;
      readonly body?: unknown;
    };
    const probes: readonly Probe[] = [
      {
        name: "GET /documents/:id",
        path: (id) => `/api/v1/documents/${id}`,
        method: "GET",
        realId: hiddenId,
        randomId: RANDOM_DOC_ID,
      },
      {
        name: "GET /documents/:id/revisions",
        path: (id) => `/api/v1/documents/${id}/revisions`,
        method: "GET",
        realId: hiddenId,
        randomId: RANDOM_DOC_ID,
      },
      {
        name: "GET /documents/:id/nodes",
        path: (id) => `/api/v1/documents/${id}/nodes`,
        method: "GET",
        realId: hiddenId,
        randomId: RANDOM_DOC_ID,
      },
      {
        name: "GET /documents/:id/backlinks",
        path: (id) => `/api/v1/documents/${id}/backlinks`,
        method: "GET",
        realId: hiddenId,
        randomId: RANDOM_DOC_ID,
      },
      {
        name: "GET /documents/:id/artifacts",
        path: (id) => `/api/v1/documents/${id}/artifacts`,
        method: "GET",
        realId: hiddenId,
        randomId: RANDOM_DOC_ID,
      },
      {
        name: "GET /documents/:id/pdf-asset",
        path: (id) => `/api/v1/documents/${id}/pdf-asset`,
        method: "GET",
        realId: hiddenId,
        randomId: RANDOM_DOC_ID,
      },
      {
        name: "POST /documents/:id/trash",
        path: (id) => `/api/v1/documents/${id}/trash`,
        method: "POST",
        realId: hiddenId,
        randomId: RANDOM_DOC_ID,
      },
      {
        name: "GET /documents/:id/highlights",
        path: (id) => `/api/v1/documents/${id}/highlights`,
        method: "GET",
        realId: hiddenId,
        randomId: RANDOM_DOC_ID,
      },
      {
        name: "GET /highlights/:id/comments",
        path: (id) => `/api/v1/highlights/${id}/comments`,
        method: "GET",
        realId: realHighlightId ?? "hl_missing",
        randomId: "hl_zzzzzzzzzzzz9999",
      },
      {
        name: "PATCH /tasks/:taskId",
        path: (id) => `/api/v1/tasks/${id}`,
        method: "PATCH",
        realId: taskId ?? "tsk_missing",
        randomId: "tsk_zzzzzzzzzzzz9999",
        body: { title: "oracle mutation" },
      },
      {
        name: "GET /spaces/:id",
        path: (id) => `/api/v1/spaces/${id}`,
        method: "GET",
        realId: "spc_inbox",
        randomId: "spc_zzzzzzzzzzz9999",
      },
      {
        name: "GET /attachments/:id",
        path: (id) => `/api/v1/attachments/${id}`,
        method: "GET",
        realId: attachmentId,
        randomId: "att_zzzzzzzzzzzz9999",
      },
      {
        name: "GET /attachments/:id/download",
        path: (id) => `/api/v1/attachments/${id}/download`,
        method: "GET",
        realId: attachmentId,
        randomId: "att_zzzzzzzzzzzz9999",
      },
      {
        name: "GET /thread-bindings/:id",
        path: (id) => `/api/v1/thread-bindings/${id}`,
        method: "GET",
        realId: bindingId ?? "bnd_missing",
        randomId: "bnd_zzzzzzzzzzzz9999",
      },
    ];

    for (const probe of probes) {
      const request = async (id: string): Promise<HttpResult> =>
        call(probe.path(id), {
          method: probe.method,
          headers: headers(token),
          ...(probe.body !== undefined ? { body: JSON.stringify(probe.body) } : {}),
        });
      const hidden = await request(probe.realId);
      const absent = await request(probe.randomId);
      expect({ name: probe.name, status: hidden.status, code: hidden.code }).toEqual({
        name: probe.name,
        status: 404,
        code: "NOT_FOUND",
      });
      expect({ name: probe.name, status: absent.status, code: absent.code }).toEqual({
        name: probe.name,
        status: 404,
        code: "NOT_FOUND",
      });
      expect(hidden.status).toBe(absent.status);
      expect(hidden.code).toBe(absent.code);
      expect(hidden.text).not.toContain(HIDDEN_TITLE);
    }

    let mcpClient: Client | null = null;
    let transport: StreamableHTTPClientTransport | null = null;
    try {
      mcpClient = new Client({ name: "scope-oracle-probe", version: "1.0.0" });
      transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      });
      await mcpClient.connect(transport);
      const hiddenResult = await mcpClient.callTool({
        name: "get_document",
        arguments: { documentId: hiddenId },
      });
      const absentResult = await mcpClient.callTool({
        name: "get_document",
        arguments: { documentId: RANDOM_DOC_ID },
      });
      const hiddenText = JSON.stringify(hiddenResult);
      const absentText = JSON.stringify(absentResult);
      expect(hiddenResult.isError).toBe(true);
      expect(absentResult.isError).toBe(true);
      expect(hiddenText).toContain("NOT_FOUND");
      expect(absentText).toContain("NOT_FOUND");
      expect(hiddenText).not.toContain("FORBIDDEN");
      expect(hiddenText).not.toContain(HIDDEN_TITLE);
    } finally {
      await transport?.close().catch(() => undefined);
      await mcpClient?.close().catch(() => undefined);
    }
  });
});
