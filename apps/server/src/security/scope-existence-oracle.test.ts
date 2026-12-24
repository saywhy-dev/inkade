import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import {
  buildMinimalPdfBytes,
  cleanupAllTestServers,
  startTestServer,
} from "../test/harness.ts";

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

    const comment = await call("/api/v1/comments", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        targetType: "document",
        targetId: hiddenId,
        anchorKind: "text_quote",
        anchor: { quote: "oracle" },
        bodyMarkdown: "oracle note",
      }),
    });
    const commentBody = JSON.parse(comment.text) as {
      readonly comment?: { readonly id: string };
      readonly id?: string;
    };
    const realCommentId = commentBody.comment?.id ?? commentBody.id;

    const task = await call("/api/v1/tasks", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ spaceId: "spc_inbox", title: "oracle task" }),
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
        target: { entityType: "document", entityId: hiddenId },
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
        name: "GET /comments/:id",
        path: (id) => `/api/v1/comments/${id}`,
        method: "GET",
        realId: realCommentId ?? "cmt_missing",
        randomId: "cmt_zzzzzzzzzzzz9999",
      },
      {
        name: "GET /tasks/:taskId",
        path: (id) => `/api/v1/tasks/${id}`,
        method: "GET",
        realId: taskId ?? "tsk_missing",
        randomId: "tsk_zzzzzzzzzzzz9999",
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

describe("scoped token existence oracle · secondary resource families", () => {
  test("every sibling endpoint hides a hidden document exactly like an absent one (28 endpoint families)", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-scope-oracle-2-" });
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
    const headers = (token?: string, withBody = true): Record<string, string> => ({
      ...(withBody ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    });
    const json = (path: string, method: string, body?: unknown): Promise<HttpResult> =>
      call(path, {
        method,
        headers: headers(),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

    // A private space that the constrained token below cannot read at all.
    const hiddenArticle = (
      await json("/api/v1/documents", "POST", {
        spaceId: "spc_inbox",
        kind: "article",
        title: "ORACLE ARTICLE",
        tags: ["secret"],
        contentMarkdown: "# ORACLE ARTICLE\n\noracle body with a section",
      })
    ).text;
    const hiddenDocId = (JSON.parse(hiddenArticle) as { readonly document: { id: string } })
      .document.id;

    const hiddenOutlineId = (
      JSON.parse(
        (
          await json("/api/v1/documents", "POST", {
            spaceId: "spc_inbox",
            kind: "outline",
            title: "ORACLE OUTLINE",
            tags: ["secret"],
            contentMarkdown: "",
          })
        ).text,
      ) as { readonly document: { id: string } }
    ).document.id;

    const nodeText = (
      await json("/api/v1/outline-nodes", "POST", {
        documentId: hiddenOutlineId,
        contentMarkdown: "oracle node",
      })
    ).text;
    const nodeBody = JSON.parse(nodeText) as {
      readonly node?: { readonly id: string };
      readonly result?: { readonly node?: { readonly id: string } };
    };
    const nodeId = nodeBody.node?.id ?? nodeBody.result?.node?.id;

    const artifactText = (
      await json(`/api/v1/documents/${hiddenDocId}/artifacts`, "POST", {
        title: "oracle artifact",
        htmlSource:
          "<html><head><title>oracle</title></head><body><div id='x'>oracle</div></body></html>",
        fallbackMarkdown: "oracle",
      })
    ).text;
    const artifactBody = JSON.parse(artifactText) as {
      readonly artifact?: { readonly id: string };
      readonly id?: string;
    };
    const artifactId = artifactBody.artifact?.id ?? artifactBody.id;

    const commentText = (
      await json("/api/v1/comments", "POST", {
        targetType: "document",
        targetId: hiddenDocId,
        anchorKind: "text_quote",
        anchor: { quote: "oracle" },
        bodyMarkdown: "oracle note",
      })
    ).text;
    const commentBody = JSON.parse(commentText) as {
      readonly comment?: { readonly id: string };
      readonly id?: string;
    };
    const commentId = commentBody.comment?.id ?? commentBody.id;

    const bindingText = (
      await json("/api/v1/thread-bindings", "POST", {
        target: { entityType: "document", entityId: hiddenDocId },
        adeKind: "bb",
        externalThreadId: "oracle-thread-families",
        title: "oracle binding",
      })
    ).text;
    const bindingBody = JSON.parse(bindingText) as {
      readonly binding?: { readonly id: string };
      readonly threadBinding?: { readonly id: string };
    };
    const bindingId = bindingBody.binding?.id ?? bindingBody.threadBinding?.id;

    const attachmentText = (
      await json("/api/v1/attachments", "POST", {
        filename: "oracle.txt",
        mimeType: "text/plain",
        contentBase64: "aGVsbG8=",
        documentId: hiddenDocId,
      })
    ).text;
    const attachmentId = (JSON.parse(attachmentText) as { readonly attachment: { id: string } })
      .attachment.id;

    const pdfForm = new FormData();
    pdfForm.append("documentId", hiddenOutlineId);
    pdfForm.append(
      "file",
      new File([new Uint8Array(buildMinimalPdfBytes("oracle"))], "oracle.pdf", {
        type: "application/pdf",
      }),
    );
    const pdfText = await (
      await fetch(`${baseUrl}/api/v1/pdf/upload`, { method: "POST", body: pdfForm })
    ).text();
    const pdfBody = JSON.parse(pdfText) as {
      readonly asset?: { readonly id: string };
      readonly assets?: ReadonlyArray<{ readonly id: string }>;
      readonly id?: string;
    };
    const pdfAssetId = pdfBody.asset?.id ?? pdfBody.assets?.[0]?.id ?? pdfBody.id;

    const briefingText = (
      await json("/api/v1/briefings/jobs", "POST", {
        name: "oracle briefing",
        cronExpr: "0 9 * * *",
        timezone: "UTC",
        promptTemplate: "summarize {{date}}",
        target: { mode: "space_article", targetSpaceId: "spc_inbox" },
      })
    ).text;
    const briefingJobId = (JSON.parse(briefingText) as { readonly job?: { readonly id: string } })
      .job?.id;

    const secretTaskBody = JSON.parse(
      (
        await json("/api/v1/tasks", "POST", {
          spaceId: "spc_inbox",
          title: "oracle secret task",
        })
      ).text,
    ) as {
      readonly task?: { readonly id: string };
      readonly id?: string;
    };
    const secretTaskId = secretTaskBody.task?.id ?? secretTaskBody.id;

    // Visible source document for the link-target oracle.
    const allowedDocId = (
      JSON.parse(
        (
          await json("/api/v1/documents", "POST", {
            spaceId: "spc_research",
            kind: "article",
            title: "ORACLE ALLOWED",
            contentMarkdown: "allowed body",
          })
        ).text,
      ) as { readonly document: { readonly id: string } }
    ).document.id;

    const token = (
      JSON.parse(
        (
          await json("/api/v1/tokens", "POST", {
            name: "oracle-probe-families",
            scope: {
              permission: "write",
              spaceIds: ["spc_research"],
              includeDescendants: true,
              denyHardDelete: true,
            },
          })
        ).text,
      ) as { readonly rawToken: string }
    ).rawToken;

    expect(nodeId).toBeDefined();
    expect(artifactId).toBeDefined();
    expect(commentId).toBeDefined();
    expect(secretTaskId).toBeDefined();
    expect(bindingId).toBeDefined();
    expect(pdfAssetId).toBeDefined();
    expect(briefingJobId).toBeDefined();

    type Family = {
      readonly name: string;
      readonly method: string;
      readonly path: (id: string) => string;
      readonly realId: string;
      readonly absentId: string;
      readonly body?: unknown;
      /** Body that embeds the probed id (create/link/annotation style endpoints). */
      readonly bodyFor?: ((id: string) => unknown) | undefined;
    };
    const randomAbsent = {
      artifact: "art_zzzzzzzzzzzz9999",
      comment: "cmt_zzzzzzzzzzzz9999",
      binding: "bnd_zzzzzzzzzzzz9999",
      attachment: "att_zzzzzzzzzzzz9999",
      pdf: "ast_zzzzzzzzzzzz9999",
      node: "nod_zzzzzzzzzzzz9999",
      task: "tsk_zzzzzzzzzzzz9999",
    };
    const families: readonly Family[] = [
      {
        name: "GET /tasks/:id",
        method: "GET",
        path: (id) => `/api/v1/tasks/${id}`,
        realId: secretTaskId as string,
        absentId: randomAbsent.task,
      },
      {
        name: "PATCH /tasks/:id",
        method: "PATCH",
        path: (id) => `/api/v1/tasks/${id}`,
        realId: secretTaskId as string,
        absentId: randomAbsent.task,
        body: { title: "oracle task patched" },
      },
      {
        name: "DELETE /tasks/:id",
        method: "DELETE",
        path: (id) => `/api/v1/tasks/${id}`,
        realId: secretTaskId as string,
        absentId: randomAbsent.task,
      },
      {
        name: "PATCH /documents/:id",
        method: "PATCH",
        path: (id) => `/api/v1/documents/${id}`,
        realId: hiddenDocId,
        absentId: RANDOM_DOC_ID,
        body: { title: "oracle mutation" },
      },
      {
        name: "POST /documents/:id/revisions/1/restore",
        method: "POST",
        path: (id) => `/api/v1/documents/${id}/revisions/1/restore`,
        realId: hiddenDocId,
        absentId: RANDOM_DOC_ID,
      },
      {
        name: "POST /documents/:id/patch-section",
        method: "POST",
        path: (id) => `/api/v1/documents/${id}/patch-section`,
        realId: hiddenDocId,
        absentId: RANDOM_DOC_ID,
        body: { headingPath: "Intro", markdown: "oracle section" },
      },
      {
        name: "POST /documents/:source/link-target (hidden target)",
        method: "POST",
        path: () => `/api/v1/documents/${allowedDocId}/link-target`,
        realId: hiddenDocId,
        absentId: RANDOM_DOC_ID,
        bodyFor: (id) => ({ targetDocumentId: id }),
      },
      ...["nodes", "backlinks", "revisions", "artifacts"].map(
        (suffix): Family => ({
          name: `GET /documents/:id/${suffix}`,
          method: "GET",
          path: (id) => `/api/v1/documents/${id}/${suffix}`,
          realId: hiddenDocId,
          absentId: RANDOM_DOC_ID,
        }),
      ),
      {
        name: "POST /outline-nodes (hidden documentId)",
        method: "POST",
        path: () => "/api/v1/outline-nodes",
        realId: hiddenOutlineId,
        absentId: RANDOM_DOC_ID,
        bodyFor: (id) => ({ documentId: id, contentMarkdown: "oracle node", parentNodeId: null }),
      },
      {
        name: "PATCH /outline-nodes/:id",
        method: "PATCH",
        path: (id) => `/api/v1/outline-nodes/${id}`,
        realId: nodeId as string,
        absentId: randomAbsent.node,
        body: { contentMarkdown: "oracle patched" },
      },
      {
        name: "DELETE /outline-nodes/:id",
        method: "DELETE",
        path: (id) => `/api/v1/outline-nodes/${id}`,
        realId: nodeId as string,
        absentId: randomAbsent.node,
      },
      {
        name: "POST /outline-nodes/:id/move",
        method: "POST",
        path: (id) => `/api/v1/outline-nodes/${id}/move`,
        realId: nodeId as string,
        absentId: randomAbsent.node,
        body: { parentNodeId: null },
      },
      {
        name: "GET /artifacts/:id",
        method: "GET",
        path: (id) => `/api/v1/artifacts/${id}`,
        realId: artifactId as string,
        absentId: randomAbsent.artifact,
      },
      {
        name: "PATCH /artifacts/:id",
        method: "PATCH",
        path: (id) => `/api/v1/artifacts/${id}`,
        realId: artifactId as string,
        absentId: randomAbsent.artifact,
        body: { title: "oracle patched" },
      },
      {
        name: "DELETE /artifacts/:id",
        method: "DELETE",
        path: (id) => `/api/v1/artifacts/${id}`,
        realId: artifactId as string,
        absentId: randomAbsent.artifact,
      },
      {
        name: "POST /artifacts/:id/sandbox-ticket",
        method: "POST",
        path: (id) => `/api/v1/artifacts/${id}/sandbox-ticket`,
        realId: artifactId as string,
        absentId: randomAbsent.artifact,
      },
      {
        name: "POST /artifacts/:id/comments",
        method: "POST",
        path: (id) => `/api/v1/artifacts/${id}/comments`,
        realId: artifactId as string,
        absentId: randomAbsent.artifact,
        body: { handoffNote: "oracle" },
      },
      {
        name: "GET /comments/:id",
        method: "GET",
        path: (id) => `/api/v1/comments/${id}`,
        realId: commentId as string,
        absentId: randomAbsent.comment,
      },
      {
        name: "POST /comments/:id/replies",
        method: "POST",
        path: (id) => `/api/v1/comments/${id}/replies`,
        realId: commentId as string,
        absentId: randomAbsent.comment,
        body: { bodyMarkdown: "oracle comment" },
      },
      {
        name: "PATCH /comments/:id",
        method: "PATCH",
        path: (id) => `/api/v1/comments/${id}`,
        realId: commentId as string,
        absentId: randomAbsent.comment,
        body: { color: "sky" },
      },
      {
        name: "DELETE /comments/:id",
        method: "DELETE",
        path: (id) => `/api/v1/comments/${id}`,
        realId: commentId as string,
        absentId: randomAbsent.comment,
      },
      {
        name: "POST /comments/:id/dispatch",
        method: "POST",
        path: (id) => `/api/v1/comments/${id}/dispatch`,
        realId: commentId as string,
        absentId: randomAbsent.comment,
        body: {},
      },
      {
        name: "PATCH /thread-bindings/:id",
        method: "PATCH",
        path: (id) => `/api/v1/thread-bindings/${id}`,
        realId: bindingId as string,
        absentId: randomAbsent.binding,
        body: { title: "oracle patched" },
      },
      {
        name: "GET /attachments/:id",
        method: "GET",
        path: (id) => `/api/v1/attachments/${id}`,
        realId: attachmentId,
        absentId: randomAbsent.attachment,
      },
      {
        name: "GET /attachments/:id/download",
        method: "GET",
        path: (id) => `/api/v1/attachments/${id}/download`,
        realId: attachmentId,
        absentId: randomAbsent.attachment,
      },
      {
        name: "POST /attachments/:id/extract-text",
        method: "POST",
        path: (id) => `/api/v1/attachments/${id}/extract-text`,
        realId: attachmentId,
        absentId: randomAbsent.attachment,
        body: { extractedText: "oracle extract" },
      },
      {
        name: "GET /pdf-assets/:id",
        method: "GET",
        path: (id) => `/api/v1/pdf-assets/${id}`,
        realId: pdfAssetId as string,
        absentId: randomAbsent.pdf,
      },
      {
        name: "GET /pdf-assets/:id/file",
        method: "GET",
        path: (id) => `/api/v1/pdf-assets/${id}/file`,
        realId: pdfAssetId as string,
        absentId: randomAbsent.pdf,
      },
      {
        name: "POST /pdf-assets/:id/annotations",
        method: "POST",
        path: (id) => `/api/v1/pdf-assets/${id}/annotations`,
        realId: pdfAssetId as string,
        absentId: randomAbsent.pdf,
        body: {
          page: 1,
          rects: [{ x: 0, y: 0, width: 0.5, height: 0.1 }],
          quote: "oracle",
          createCompanionNode: false,
        },
      },
      {
        name: "POST /pdf-assets/:id/distill-page",
        method: "POST",
        path: (id) => `/api/v1/pdf-assets/${id}/distill-page`,
        realId: pdfAssetId as string,
        absentId: randomAbsent.pdf,
        body: { page: 1 },
      },
      {
        name: "GET /briefings/jobs/:id",
        method: "GET",
        path: (id) => `/api/v1/briefings/jobs/${id}`,
        realId: briefingJobId as string,
        absentId: "brj_zzzzzzzzzzzz9999",
      },
      {
        name: "PATCH /briefings/jobs/:id",
        method: "PATCH",
        path: (id) => `/api/v1/briefings/jobs/${id}`,
        realId: briefingJobId as string,
        absentId: "brj_zzzzzzzzzzzz9999",
        body: { name: "oracle renamed" },
      },
      {
        name: "DELETE /briefings/jobs/:id",
        method: "DELETE",
        path: (id) => `/api/v1/briefings/jobs/${id}`,
        realId: briefingJobId as string,
        absentId: "brj_zzzzzzzzzzzz9999",
      },
      {
        name: "POST /briefings/jobs/:id/run",
        method: "POST",
        path: (id) => `/api/v1/briefings/jobs/${id}/run`,
        realId: briefingJobId as string,
        absentId: "brj_zzzzzzzzzzzz9999",
      },
    ];

    const failures: string[] = [];
    const bodyOf = (family: Family, id: string): unknown =>
      family.bodyFor ? family.bodyFor(id) : family.body;
    // Body shapes are compared after normalising the caller-supplied id, so echoing the id the
    // caller already knows is fine while echoing anything else (e.g. the hidden `doc_*`) is not.
    const shape = (text: string, ids: readonly string[]): string => {
      let shaped = text;
      for (const id of ids) shaped = shaped.split(id).join("<ID>");
      return shaped;
    };
    for (const family of families) {
      const request = (id: string): Promise<HttpResult> => {
        const body = bodyOf(family, id);
        return call(family.path(id), {
          method: family.method,
          headers: headers(token, body !== undefined),
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
      };
      const hidden = await request(family.realId);
      const absent = await request(family.absentId);
      if (hidden.status !== 404 || absent.status !== 404) {
        failures.push(
          `${family.name}: hidden=${hidden.status} (${hidden.code}) absent=${absent.status} (${absent.code})`,
        );
        continue;
      }
      if (hidden.code !== "NOT_FOUND" || absent.code !== "NOT_FOUND") {
        failures.push(
          `${family.name}: hidden code=${String(hidden.code)} absent code=${String(absent.code)}`,
        );
        continue;
      }
      if (
        shape(hidden.text, [family.realId]) !== shape(absent.text, [family.absentId])
      ) {
        failures.push(
          `${family.name}: distinguishable bodies hidden="${hidden.text.slice(0, 120)}" absent="${absent.text.slice(0, 120)}"`,
        );
      }
    }
    expect(failures).toEqual([]);
  });

  test("F-P2-22: target 404s pass through for entity links, attachment bind, and projects; dstType updates; hidden source/target stay oracle-safe", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-link-target-oracle-", localAutoAuth: true });
    const jsonCall = (path: string, method: string, body?: unknown, token?: string) =>
      fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    const readJson = async <T,>(res: Response): Promise<T> => (await res.json()) as T;

    const docA = (
      await readJson<{ document: { id: string } }>(
        await jsonCall("/api/v1/documents", "POST", {
          spaceId: "spc_research",
          kind: "article",
          title: "Visible Source Doc",
          contentMarkdown: "source",
        }),
      )
    ).document;
    const docA2 = (
      await readJson<{ document: { id: string } }>(
        await jsonCall("/api/v1/documents", "POST", {
          spaceId: "spc_research",
          kind: "article",
          title: "Visible Target Doc",
          contentMarkdown: "target",
        }),
      )
    ).document;
    const hiddenB = (
      await readJson<{ document: { id: string } }>(
        await jsonCall("/api/v1/documents", "POST", {
          spaceId: "spc_inbox",
          kind: "article",
          title: HIDDEN_TITLE,
          contentMarkdown: "hidden",
        }),
      )
    ).document;
    const hiddenC = (
      await readJson<{ document: { id: string } }>(
        await jsonCall("/api/v1/documents", "POST", {
          spaceId: "spc_inbox",
          kind: "article",
          title: "HIDDEN_TARGET_TITLE",
          contentMarkdown: "hidden2",
        }),
      )
    ).document;
    const task = (
      await readJson<{ task: { id: string } }>(
        await jsonCall("/api/v1/tasks", "POST", { spaceId: "spc_research", title: "Link Target Task" }),
      )
    ).task;

    const linkRes = await jsonCall("/api/v1/entity-links", "POST", {
      srcType: "document",
      srcId: docA.id,
      dstType: "task",
      dstId: task.id,
      relationKind: "relates_to",
    });
    expect(linkRes.status).toBe(201);
    const link = (await readJson<{ link: { id: string } }>(linkRes)).link;
    const retargeted = await jsonCall(`/api/v1/entity-links/${link.id}`, "PATCH", {
      dstType: "document",
      dstId: docA2.id,
    });
    expect(retargeted.status).toBe(200);
    const retargetedBody = await readJson<{ link: { dstType: string; dstId: string } }>(retargeted);
    expect(retargetedBody.link.dstType).toBe("document");
    expect(retargetedBody.link.dstId).toBe(docA2.id);

    const missingTargetDoc = "doc_missing999";
    const linkMissing = await jsonCall(`/api/v1/entity-links/${link.id}`, "PATCH", {
      dstType: "document",
      dstId: missingTargetDoc,
    });
    expect(linkMissing.status).toBe(404);
    const linkMissingText = await linkMissing.text();
    expect(linkMissingText).toContain("NOT_FOUND");
    expect(linkMissingText).toContain(missingTargetDoc);
    expect(linkMissingText).not.toContain(link.id);

    const attachment = (
      await readJson<{ attachment: { id: string } }>(
        await jsonCall("/api/v1/attachments", "POST", {
          filename: "oracle-bind.txt",
          mimeType: "text/plain",
          contentBase64: "aGVsbG8=",
          documentId: docA.id,
        }),
      )
    ).attachment;
    const bindMissing = await jsonCall(`/api/v1/attachments/${attachment.id}/bind`, "POST", {
      entityType: "document",
      entityId: missingTargetDoc,
      role: "inline",
    });
    expect(bindMissing.status).toBe(404);
    const bindMissingText = await bindMissing.text();
    expect(bindMissingText).toContain(missingTargetDoc);
    expect(bindMissingText).not.toContain(attachment.id);

    const project = (
      await readJson<{ project: { id: string } }>(
        await jsonCall("/api/v1/projects", "POST", {
          spaceId: "spc_research",
          name: "Oracle Target Project",
        }),
      )
    ).project;
    const projectMissing = await jsonCall(`/api/v1/projects/${project.id}`, "PATCH", {
      spaceId: "spc_missing999",
    });
    expect(projectMissing.status).toBe(404);
    const projectMissingText = await projectMissing.text();
    expect(projectMissingText).toContain("spc_missing999");
    expect(projectMissingText).not.toContain(project.id);

    const token = (
      await readJson<{ rawToken: string }>(
        await jsonCall("/api/v1/tokens", "POST", {
          name: "link-target-oracle-token",
          scope: {
            permission: "write",
            spaceIds: ["spc_research"],
            includeDescendants: true,
            denyHardDelete: true,
          },
        }),
      )
    ).rawToken;

    const hiddenTarget = await jsonCall(
      `/api/v1/entity-links/${link.id}`,
      "PATCH",
      { dstType: "document", dstId: hiddenB.id },
      token,
    );
    const absentTarget = await jsonCall(
      `/api/v1/entity-links/${link.id}`,
      "PATCH",
      { dstType: "document", dstId: RANDOM_DOC_ID },
      token,
    );
    expect(hiddenTarget.status).toBe(404);
    expect(absentTarget.status).toBe(404);
    const hiddenTargetText = await hiddenTarget.text();
    const absentTargetText = await absentTarget.text();
    expect(hiddenTargetText).not.toContain(HIDDEN_TITLE);
    expect(hiddenTargetText.split(hiddenB.id).join("<ID>")).toBe(
      absentTargetText.split(RANDOM_DOC_ID).join("<ID>"),
    );

    const hiddenLink = (
      await readJson<{ link: { id: string } }>(
        await jsonCall("/api/v1/entity-links", "POST", {
          srcType: "document",
          srcId: hiddenB.id,
          dstType: "document",
          dstId: hiddenC.id,
          relationKind: "relates_to",
        }),
      )
    ).link;
    const absentLinkId = "lnk_zzzzzzzzzzzz9999";
    const hiddenSource = await jsonCall(
      `/api/v1/entity-links/${hiddenLink.id}`,
      "PATCH",
      { dstType: "document", dstId: docA.id },
      token,
    );
    const absentLink = await jsonCall(
      `/api/v1/entity-links/${absentLinkId}`,
      "PATCH",
      { dstType: "document", dstId: docA.id },
      token,
    );
    expect(hiddenSource.status).toBe(404);
    expect(absentLink.status).toBe(404);
    const hiddenSourceText = await hiddenSource.text();
    const absentLinkText = await absentLink.text();
    expect(hiddenSourceText).not.toContain(HIDDEN_TITLE);
    expect(hiddenSourceText.split(hiddenLink.id).join("<ID>")).toBe(
      absentLinkText.split(absentLinkId).join("<ID>"),
    );
  });

  test("F-P1-16: single audit rollback returns the same blinded 404 for hidden and absent entries", async () => {
    const server = await startTestServer({ prefix: "inkade-audit-rollback-oracle-", localAutoAuth: true });
    const hiddenLog = await server.instance.kernel.syncAudit.createAuditLog(DEFAULT_WORKSPACE_ID, {
      principalKind: "user",
      transport: "rest",
      action: "entity_link.create",
      resource: "entity_link:lnk_hidden_oracle",
      spaceId: DEFAULT_SPACE_IDS.inbox,
      entityType: "entity_link",
      entityId: "lnk_hidden_oracle",
      decision: "allowed",
      reversible: false,
      irreversibleReason: "entity_link.create is not reversible",
    });
    const tokenRes = await fetch(`${server.baseUrl}/api/v1/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "oracle-rollback-token",
        scope: {
          permission: "admin",
          spaceIds: ["spc_research"],
          includeDescendants: true,
          denyHardDelete: false,
        },
      }),
    });
    expect(tokenRes.status).toBe(201);
    const token = ((await tokenRes.json()) as { rawToken: string }).rawToken;
    const absentId = "aud_zzzzzzzzzzzz9999";
    const request = (id: string) =>
      fetch(`${server.baseUrl}/api/v1/audit-logs/${id}/rollback`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
    const hiddenRes = await request(hiddenLog.id);
    const absentRes = await request(absentId);
    expect(hiddenRes.status).toBe(404);
    expect(absentRes.status).toBe(404);
    const hiddenText = await hiddenRes.text();
    const absentText = await absentRes.text();
    expect(hiddenText).toContain("NOT_FOUND");
    expect(absentText).toContain("NOT_FOUND");
    expect(hiddenText).not.toContain("entity_link.create");
    expect(hiddenText.split(hiddenLog.id).join("<ID>")).toBe(
      absentText.split(absentId).join("<ID>"),
    );
  });
});
