import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  createId,
  idSchema,
  ID_PREFIXES,
  isPrefixedId,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
} from "@inkade/core";
import { INKADE_EMBED_PROTOCOL } from "@inkade/core/pure";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { SyncBlobStore } from "../services/sync/sync-blob-store.ts";
import { createInkadeApp, type InkadeAppInstance } from "../app.ts";
import {
  authorizeEmbedMessageTarget,
  extractEmbedMessageTarget,
} from "../auth/embed-session-guard.ts";
import { expectInkadeError } from "../test/harness.ts";

async function mcpRpc(
  baseUrl: string,
  token: string,
  sessionId: string | null,
  body: Record<string, unknown>,
): Promise<{
  readonly status: number;
  readonly sessionId: string | null;
  readonly json: Record<string, unknown>;
}> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  const dataLine = text
    .split(/\r?\n/)
    .find((line) => line.startsWith("data:"))
    ?.slice(5)
    .trim();
  return {
    status: res.status,
    sessionId: res.headers.get("mcp-session-id") ?? sessionId,
    json: JSON.parse(dataLine ?? text) as Record<string, unknown>,
  };
}

describe("Pre-Launch Security & Protocol Regression Gates (L5-01..L5-07 & L4-01)", () => {
  let tmpDir: string;
  let inkade: InkadeAppInstance;
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  let researchToken: string;
  let researchDocId: string;
  let inboxDocId: string;

  beforeAll(async () => {
    tmpDir = join(tmpdir(), `inkade-prelaunch-gates-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    mkdirSync(tmpDir, { recursive: true });
    inkade = createInkadeApp({
      dbPath: join(tmpDir, "inkade.db"),
      dataDir: join(tmpDir, "data"),
      localAutoAuth: true,
      allowSignup: true,
      enableBriefingScheduler: false,
      authSecret: "inkade-prelaunch-gates-secret-0123456789abcdef0123456789",
    });
    await inkade.ready;
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => inkade.fetch(req),
    });
    baseUrl = `http://127.0.0.1:${server.port}`;

    const tokRes = await fetch(`${baseUrl}/api/v1/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "research-scoped-writer",
        scope: {
          permission: "write",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
      }),
    });
    researchToken = ((await tokRes.json()) as { rawToken: string }).rawToken;

    researchDocId = (
      (await (
        await fetch(`${baseUrl}/api/v1/documents`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Allowed Research Doc",
            contentMarkdown: "Research content for regression gates.",
          }),
        })
      ).json()) as { document: { id: string } }
    ).document.id;

    inboxDocId = (
      (await (
        await fetch(`${baseUrl}/api/v1/documents`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            spaceId: DEFAULT_SPACE_IDS.inbox,
            kind: "article",
            title: "Secret Inbox Doc",
            contentMarkdown: "TOP_SECRET_INBOX_BODY",
          }),
        })
      ).json()) as { document: { id: string } }
    ).document.id;
  });

  afterAll(async () => {
    await server?.stop(true);
    inkade?.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("L5-01: Public Share embeddedViews isolates cross-space unlisted shares and strips internal metadata", async () => {
    const inboxShare = (
      (await (
        await fetch(`${baseUrl}/api/v1/share-links`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ documentId: inboxDocId }),
        })
      ).json()) as { shareLink: { token: string } }
    ).shareLink;

    const hostDocId = (
      (await (
        await fetch(`${baseUrl}/api/v1/documents`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Public Dashboard Host",
            contentMarkdown: 'Overview\n\n```inkade-view\n{"limit": 50}\n```',
          }),
        })
      ).json()) as { document: { id: string } }
    ).document.id;

    const hostShare = (
      (await (
        await fetch(`${baseUrl}/api/v1/share-links`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ documentId: hostDocId }),
        })
      ).json()) as { shareLink: { token: string } }
    ).shareLink;

    const res = await fetch(`${baseUrl}/api/v1/public/shares/${hostShare.token}`);
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain(inboxShare.token);
    expect(raw).not.toContain(DEFAULT_SPACE_IDS.inbox);
    expect(raw).not.toContain('"workspaceId"');
    expect(raw).not.toContain('"trustTier"');
    expect(raw).not.toContain('"visibility"');
    expect(raw).not.toContain('"sourceMeta"');
  });

  test("L5-02: request_human_decision blocks cross-scope bindingId overwrite and mismatched documentId", async () => {
    const foreignBinding = (
      (await (
        await fetch(`${baseUrl}/api/v1/thread-bindings`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            target: { entityType: "document", entityId: inboxDocId },
            adeKind: "cursor",
            externalThreadId: "thr_foreign_gate",
            deepLink: "cursor://thread/foreign-gate",
            title: "FOREIGN_GATE_TITLE",
            status: "running",
            lastSummary: "UNCHANGED_SUMMARY",
          }),
        })
      ).json()) as { binding: { id: string } }
    ).binding;

    const sameSpaceOtherDocId = (
      (await (
        await fetch(`${baseUrl}/api/v1/documents`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Second Research Doc",
            contentMarkdown: "ok",
          }),
        })
      ).json()) as { document: { id: string } }
    ).document.id;

    const researchBinding = (
      (await (
        await fetch(`${baseUrl}/api/v1/thread-bindings`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            target: { entityType: "document", entityId: researchDocId },
            adeKind: "cursor",
            externalThreadId: "thr_research_gate",
            title: "RESEARCH_GATE_TITLE",
            status: "running",
          }),
        })
      ).json()) as { binding: { id: string } }
    ).binding;

    const init = await mcpRpc(baseUrl, researchToken, null, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "gate", version: "1" } },
    });
    const sid = init.sessionId;

    // 1) Cross-space bindingId + allowed documentId -> must reject without mutating or leaking
    const crossRes = await mcpRpc(baseUrl, researchToken, sid, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "request_human_decision",
        arguments: {
          targetType: "document",
          targetId: researchDocId,
          bindingId: foreignBinding.id,
          question: "HIJACKED_ATTEMPT",
        },
      },
    });
    const crossResult = crossRes.json.result as { isError?: boolean; content?: Array<{ text?: string }> } | undefined;
    expect(Boolean(crossRes.json.error) || Boolean(crossResult?.isError)).toBe(true);
    expect(crossResult?.content?.[0]?.text ?? "").not.toContain("FOREIGN_GATE_TITLE");

    const afterForeign = await (await fetch(`${baseUrl}/api/v1/thread-bindings/${foreignBinding.id}`)).text();
    expect(afterForeign).not.toContain("HIJACKED_ATTEMPT");
    expect(afterForeign).toContain("UNCHANGED_SUMMARY");

    // 2) Same-space bindingId belonging to a different documentId -> must also reject
    const mismatchRes = await mcpRpc(baseUrl, researchToken, sid, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "request_human_decision",
        arguments: {
          targetType: "document",
          targetId: sameSpaceOtherDocId,
          bindingId: researchBinding.id,
          question: "MISMATCH_DOC_ATTEMPT",
        },
      },
    });
    const mismatchResult = mismatchRes.json.result as { isError?: boolean } | undefined;
    expect(Boolean(mismatchRes.json.error) || Boolean(mismatchResult?.isError)).toBe(true);
  });

  test("L5-03: Context Pack slug access enforces space scope on REST, MCP tool, and MCP resource", async () => {
    await fetch(`${baseUrl}/api/v1/context-packs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Inbox Confidential Pack",
        slug: "gate-inbox-only-pack",
        description: "Hidden",
        rules: {
          spaceIds: [DEFAULT_SPACE_IDS.inbox],
          pinnedDocIds: [inboxDocId],
          tags: ["inbox-only"],
        },
        maxTokens: 1500,
      }),
    });

    const restRes = await fetch(`${baseUrl}/api/v1/context-packs/gate-inbox-only-pack`, {
      headers: { authorization: `Bearer ${researchToken}` },
    });
    expect(restRes.status).toBe(403);

    const init = await mcpRpc(baseUrl, researchToken, null, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "gate", version: "1" } },
    });
    const toolRes = await mcpRpc(baseUrl, researchToken, init.sessionId, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "get_context_pack", arguments: { slug: "gate-inbox-only-pack" } },
    });
    const toolResult = toolRes.json.result as { isError?: boolean; content?: Array<{ text?: string }> } | undefined;
    expect(Boolean(toolRes.json.error) || Boolean(toolResult?.isError)).toBe(true);
    expect(toolResult?.content?.[0]?.text ?? "").not.toContain(inboxDocId);

    const resRead = await mcpRpc(baseUrl, researchToken, init.sessionId, {
      jsonrpc: "2.0",
      id: 3,
      method: "resources/read",
      params: { uri: "inkade://pack/gate-inbox-only-pack" },
    });
    expect(resRead.json.error).toBeDefined();
  });

  test("L5-04: Embed bridge target parser and routes enforce space/path scope checks fail-closed", async () => {
    // Unit-level coverage for extractEmbedMessageTarget & authorizeEmbedMessageTarget (mutation targets)
    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.navigate",
        payload: { path: `/documents/${inboxDocId}?tab=edit#top` },
      }),
    ).toEqual({
      documentId: asDocumentId(inboxDocId),
      spaceId: null,
      target: { entityType: "document", entityId: asDocumentId(inboxDocId) },
    });

    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.navigate",
        payload: { path: `/docs/${researchDocId}` },
      }),
    ).toEqual({
      documentId: asDocumentId(researchDocId),
      spaceId: null,
      target: { entityType: "document", entityId: asDocumentId(researchDocId) },
    });

    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.navigate",
        payload: { path: `/spaces/${DEFAULT_SPACE_IDS.inbox}` },
      }),
    ).toEqual({
      documentId: null,
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
      target: { entityType: "space", entityId: asSpaceId(DEFAULT_SPACE_IDS.inbox) },
    });

    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.route_changed",
        payload: { path: "/daily", spaceId: DEFAULT_SPACE_IDS.research },
      }),
    ).toEqual({
      documentId: null,
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      target: { entityType: "space", entityId: asSpaceId(DEFAULT_SPACE_IDS.research) },
    });

    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_thread",
        requestId: "req_open_thread_1",
        payload: {
          binding: {
            id: "bnd_1",
            target: { entityType: "document", entityId: researchDocId },
            nodeId: null,
            adeKind: "cursor",
            externalThreadId: "thr_1",
            status: "running",
            title: "t",
          },
        },
      }),
    ).toEqual({
      documentId: asDocumentId(researchDocId),
      spaceId: null,
      target: { entityType: "document", entityId: asDocumentId(researchDocId) },
    });

    expect(() =>
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.navigate",
        payload: { path: "/documents/not_a_doc_id" },
      }),
    ).toThrow(/Invalid embed target documentId/);

    expect(() =>
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.navigate",
        payload: { path: "/spaces/bad_space_prefix" },
      }),
    ).toThrow(/Invalid embed target spaceId/);

    // Mismatched doc.spaceId vs explicit spaceId must throw FORBIDDEN
    let mismatchErr: unknown;
    try {
      await authorizeEmbedMessageTarget(
        {
          getDocument: () => Promise.resolve({ id: asDocumentId(researchDocId), spaceId: asSpaceId(DEFAULT_SPACE_IDS.research) } as never),
          getSpace: () => Promise.resolve({ id: asSpaceId(DEFAULT_SPACE_IDS.inbox) } as never),
        },
        { kind: "user", workspaceId: asWorkspaceId("ws_default") } as never,
        {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.route_changed",
          payload: { path: `/docs/${researchDocId}`, documentId: asDocumentId(researchDocId), spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox) },
        },
      );
    } catch (err) {
      mismatchErr = err;
    }
    expect(mismatchErr).toBeInstanceOf(Error);
    expect((mismatchErr as Error).message).toMatch(/does not match/);

    // Integration over /embed/command and /embed/shell-event
    const ticketRes = await fetch(`${baseUrl}/api/v1/auth/embed-ticket`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${researchToken}` },
      body: JSON.stringify({}),
    });
    const issued = (await ticketRes.json()) as { ticket: string; embedSessionId: string };
    const exRes = await fetch(`${baseUrl}/api/v1/auth/embed-ticket/exchange`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket: issued.ticket }),
    });
    const ex = (await exRes.json()) as { accessToken: string; embedSessionId: string };

    const navForeignDoc = await fetch(`${baseUrl}/api/v1/embed/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedSessionId: ex.embedSessionId,
        message: { protocol: INKADE_EMBED_PROTOCOL, type: "host.navigate", payload: { path: `/documents/${inboxDocId}` } },
      }),
    });
    expect(navForeignDoc.status).toBe(404);

    const navForeignSpace = await fetch(`${baseUrl}/api/v1/embed/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedSessionId: ex.embedSessionId,
        message: { protocol: INKADE_EMBED_PROTOCOL, type: "host.navigate", payload: { path: `/spaces/${DEFAULT_SPACE_IDS.inbox}` } },
      }),
    });
    expect(navForeignSpace.status).toBe(403);

    const navAllowedSpace = await fetch(`${baseUrl}/api/v1/embed/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedSessionId: ex.embedSessionId,
        message: { protocol: INKADE_EMBED_PROTOCOL, type: "host.navigate", payload: { path: `/spaces/${DEFAULT_SPACE_IDS.research}` } },
      }),
    });
    expect(navAllowedSpace.status).toBe(200);

    const routeForeignSpace = await fetch(`${baseUrl}/api/v1/embed/shell-event`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ex.accessToken}` },
      body: JSON.stringify({
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.route_changed",
          payload: { path: `/spaces/${DEFAULT_SPACE_IDS.inbox}`, spaceId: DEFAULT_SPACE_IDS.inbox },
        },
      }),
    });
    expect(routeForeignSpace.status).toBe(403);
  });

  test("L5-05: MCP tools and resources strip internal workspaceId and duplicate contentText/noteText", async () => {
    await fetch(`${baseUrl}/api/v1/property-schemas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        entityType: "document",
        scopeType: "space",
        scopeId: DEFAULT_SPACE_IDS.research,
        fields: [{ key: "stage", label: "Stage", type: "text", required: false }],
      }),
    });
    await fetch(`${baseUrl}/api/v1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        targetType: "document",
        targetId: researchDocId,
        anchorKind: "text_quote",
        anchor: { quote: "Research content" },
        color: "amber",
        bodyMarkdown: "Note",
      }),
    });

    const init = await mcpRpc(baseUrl, researchToken, null, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "gate", version: "1" } },
    });
    const sid = init.sessionId;

    for (const call of [
      { name: "whoami_scope", arguments: {} },
      { name: "discover_schema", arguments: { spaceId: DEFAULT_SPACE_IDS.research } },
      { name: "manage_comment", arguments: { action: "list", targetType: "document", targetId: researchDocId } },
    ]) {
      const r = await mcpRpc(baseUrl, researchToken, sid, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: call,
      });
      const text = ((r.json.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text) ?? "";
      expect(text).not.toContain('"workspaceId"');
    }

    for (const uri of ["inkade://scope", `inkade://doc/${researchDocId}`]) {
      const r = await mcpRpc(baseUrl, researchToken, sid, {
        jsonrpc: "2.0",
        id: 3,
        method: "resources/read",
        params: { uri },
      });
      const text = ((r.json.result as { contents?: Array<{ text?: string }> } | undefined)?.contents?.[0]?.text) ?? "";
      expect(text).not.toContain('"workspaceId"');
      expect(text).not.toContain('"contentText"');
    }
  });

  test("L5-07: idSchema enforces anchored safe charset & maxLength; multipart uploads reject invalid ID prefixes with 400", async () => {
    const docSchema = idSchema(ID_PREFIXES.document);
    expect(docSchema.safeParse("doc_valid-123_ABC").success).toBe(true);
    expect(docSchema.safeParse("doc_abc\nevil").success).toBe(false);
    expect(docSchema.safeParse("doc_abc\0evil").success).toBe(false);
    expect(docSchema.safeParse("doc_../etc/passwd").success).toBe(false);
    expect(docSchema.safeParse(`doc_${"a".repeat(200)}`).success).toBe(false);
    expect(isPrefixedId(ID_PREFIXES.document, "doc_abc\nevil")).toBe(false);
    expect(isPrefixedId(ID_PREFIXES.document, "doc_valid_1")).toBe(true);

    for (const badPath of [
      "/api/v1/documents/doc_abc%0Aevil",
      "/api/v1/documents/doc_abc%00evil",
      "/api/v1/documents/doc_..%2Fetc%2Fpasswd",
      `/api/v1/documents/doc_${"a".repeat(500)}`,
    ]) {
      const res = await fetch(`${baseUrl}${badPath}`);
      expect(res.status).toBe(400);
    }

    const pdfForm = new FormData();
    pdfForm.append("spaceId", "doc_wrong_prefix");
    pdfForm.append("file", new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "t.pdf", { type: "application/pdf" }));
    const pdfRes = await fetch(`${baseUrl}/api/v1/pdf/upload`, { method: "POST", body: pdfForm });
    expect(pdfRes.status).toBe(400);

    const attForm = new FormData();
    attForm.append("documentId", "spc_wrong_prefix");
    attForm.append("file", new File([new Uint8Array([1, 2, 3])], "a.bin", { type: "application/octet-stream" }));
    const attRes = await fetch(`${baseUrl}/api/v1/attachments`, { method: "POST", body: attForm });
    expect(attRes.status).toBe(400);
  });

  test("L4-01: ClipperService.ingestUrl forwards source-article Referer when mirroring hotlink-protected images", async () => {
    const clipDir = join(tmpdir(), `inkade-clipper-referer-gate-${Date.now()}`);
    mkdirSync(clipDir, { recursive: true });
    const observedReferers: Array<string | null> = [];
    const articleUrl = "https://mp.weixin.qq.com/s/gate-hotlink";
    const imgUrl = "https://mmbiz.qpic.cn/sz_mmbiz_png/gate/0";
    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);

    const clipApp = createInkadeApp({
      dbPath: join(clipDir, "inkade.db"),
      dataDir: join(clipDir, "data"),
      localAutoAuth: true,
      enableBriefingScheduler: false,
      clipperResolveDns: () => Promise.resolve(["93.184.216.34"]),
      clipperFetch: (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(init?.headers);
        if (url === articleUrl) {
          return Promise.resolve(
            new Response(
              `<!doctype html><html><body><h1 id="activity-name">WeChat Gate</h1><div id="js_content"><p>Body</p><img src="${imgUrl}" alt="img" /></div></body></html>`,
              { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
            ),
          );
        }
        if (url === imgUrl) {
          const ref = headers.get("referer");
          observedReferers.push(ref);
          if (!ref || !ref.startsWith("https://mp.weixin.qq.com/")) {
            return Promise.resolve(new Response("Forbidden", { status: 403 }));
          }
          return Promise.resolve(new Response(fakePng, { status: 200, headers: { "content-type": "image/png" } }));
        }
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      },
    });
    await clipApp.ready;
    try {
      const res = await clipApp.app.request("/api/v1/clips/ingest-url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: articleUrl, mirrorImages: true, saveHtmlSnapshot: false }),
      });
      expect(res.status).toBe(201);
      const payload = (await res.json()) as {
        mirroredImages: number;
        document: { contentMarkdown: string };
      };
      expect(payload.mirroredImages).toBe(1);
      expect(observedReferers[0]).toBe(articleUrl);
      expect(payload.document.contentMarkdown).not.toContain(imgUrl);
      expect(payload.document.contentMarkdown).toContain("/api/v1/attachments/");
    } finally {
      clipApp.close();
      rmSync(clipDir, { recursive: true, force: true });
    }
  });

  test("L5-SYNC-001..006 & L5-SYNC-R2-001..005 & Mode C REST IDs: server sync boundaries reject cross-doc IDOR, cache poison, zero-scope leaks, blob quota abuse, and lossy error mapping while accepting Mode C REST IDs", async () => {
    const pushAs = async (
      token: string | null,
      clientId: string,
      mutations: readonly Record<string, unknown>[],
    ) => {
      const res = await fetch(`${baseUrl}/api/v1/sync/push`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          clientId,
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: mutations.map((m, idx) => ({
            mutationId: `mut_gate_${clientId}_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
            clientId,
            clientSeq: idx + 1,
            createdAt: new Date().toISOString(),
            ...m,
          })),
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        results: Array<{ status: string; errorCode?: string; errorMessage?: string; entity?: unknown }>;
      };
    };

    const createScopedToken = async (name: string, scope: Record<string, unknown>) => {
      const res = await fetch(`${baseUrl}/api/v1/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, scope }),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { rawToken: string }).rawToken;
    };

    // L5-SYNC-001: pdf_annotation.upsert & delete collapse hidden companion doc to NOT_FOUND while keeping FORBIDDEN for visible cross-doc assets
    const inboxPdfAtt = await inkade.kernel.blob.createAttachment(asWorkspaceId("ws_default"), {
      id: createId(ID_PREFIXES.attachment),
      filename: "secret.pdf",
      mimeType: "application/pdf",
      byteSize: 4,
      sha256: sha256Hex("pdf0"),
      storageKey: "secret.pdf",
    });
    await inkade.kernel.blob.bindEntityAttachment(asWorkspaceId("ws_default"), {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
      entityType: "document",
      entityId: asDocumentId(inboxDocId),
      attachmentId: inboxPdfAtt.id,
      role: "source_pdf",
    });
    const inboxPdfAsset = await inkade.kernel.blob.createDocumentAsset(asWorkspaceId("ws_default"), {
      id: createId(ID_PREFIXES.documentAsset),
      attachmentId: inboxPdfAtt.id,
      companionDocumentId: asDocumentId(inboxDocId),
      assetKind: "pdf",
      pageCount: 1,
      annotations: [
        {
          id: createId(ID_PREFIXES.pdfAnnotation),
          page: 1,
          rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
          quote: "Secret PDF quote",
          color: "amber",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    const visibleOtherDoc = await inkade.kernel.proseTree.createDocument(asWorkspaceId("ws_default"), {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Second Research PDF Doc",
      contentMarkdown: "research pdf 2",
    });
    const visiblePdfAtt = await inkade.kernel.blob.createAttachment(asWorkspaceId("ws_default"), {
      id: createId(ID_PREFIXES.attachment),
      filename: "visible-other.pdf",
      mimeType: "application/pdf",
      byteSize: 4,
      sha256: sha256Hex("pdf1"),
      storageKey: "visible-other.pdf",
    });
    const visiblePdfAsset = await inkade.kernel.blob.createDocumentAsset(asWorkspaceId("ws_default"), {
      id: createId(ID_PREFIXES.documentAsset),
      attachmentId: visiblePdfAtt.id,
      companionDocumentId: visibleOtherDoc.id,
      assetKind: "pdf",
      pageCount: 1,
      annotations: [
        {
          id: createId(ID_PREFIXES.pdfAnnotation),
          page: 1,
          rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
          quote: "Visible other quote",
          color: "amber",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    const existingAnnId = inboxPdfAsset.annotations[0]!.id;
    const visibleAnnId = visiblePdfAsset.annotations[0]!.id;
    const pdfAttack = await pushAs(researchToken, "cli_pdf_idor", [
      {
        partitionKey: `doc:${researchDocId}`,
        op: {
          op: "object.upsert",
          entityType: "document_asset",
          entityId: inboxPdfAsset.id,
          payload: {
            annotationId: createId(ID_PREFIXES.pdfAnnotation),
            documentId: researchDocId,
            page: 1,
            rects: [{ x: 0, y: 0, width: 0.1, height: 0.1 }],
            quote: "Injected",
          },
        },
      },
      {
        partitionKey: `doc:${researchDocId}`,
        op: {
          op: "object.lifecycle",
          entityType: "document_asset",
          entityId: inboxPdfAsset.id,
          transition: "delete",
          transitionParams: {
            annotationId: existingAnnId,
            documentId: researchDocId,
          },
        },
      },
      {
        partitionKey: `doc:${researchDocId}`,
        op: {
          op: "object.upsert",
          entityType: "document_asset",
          entityId: visiblePdfAsset.id,
          payload: {
            annotationId: createId(ID_PREFIXES.pdfAnnotation),
            documentId: researchDocId,
            page: 1,
            rects: [{ x: 0, y: 0, width: 0.1, height: 0.1 }],
            quote: "Injected 2",
          },
        },
      },
      {
        partitionKey: `doc:${researchDocId}`,
        op: {
          op: "object.lifecycle",
          entityType: "document_asset",
          entityId: visiblePdfAsset.id,
          transition: "delete",
          transitionParams: {
            annotationId: visibleAnnId,
            documentId: researchDocId,
          },
        },
      },
    ]);
    expect(pdfAttack.results[0]?.status).toBe("rejected");
    expect(pdfAttack.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(pdfAttack.results[1]?.status).toBe("rejected");
    expect(pdfAttack.results[1]?.errorCode).toBe("NOT_FOUND");
    expect(pdfAttack.results[2]?.status).toBe("rejected");
    expect(pdfAttack.results[2]?.errorCode).toBe("FORBIDDEN");
    expect(pdfAttack.results[3]?.status).toBe("rejected");
    expect(pdfAttack.results[3]?.errorCode).toBe("FORBIDDEN");
    const survivedAsset = await inkade.kernel.blob.getDocumentAssetById(asWorkspaceId("ws_default"), inboxPdfAsset.id);
    expect(survivedAsset?.annotations.map((a) => a.id)).toEqual([existingAnnId]);

    // L5-SYNC-002: bindReferencedAttachments skips hidden attachments isomorphically (zero binding, 404 download) while rejecting visible cross-doc stealing with CONFLICT
    const hijackAtt = await inkade.kernel.blob.createAttachment(asWorkspaceId("ws_default"), {
      id: createId(ID_PREFIXES.attachment),
      filename: "bound.png",
      mimeType: "image/png",
      byteSize: 8,
      sha256: sha256Hex("img-bound"),
      storageKey: "bound.png",
    });
    await inkade.kernel.blob.bindEntityAttachment(asWorkspaceId("ws_default"), {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
      entityType: "document",
      entityId: asDocumentId(inboxDocId),
      attachmentId: hijackAtt.id,
      role: "inline",
    });
    const visibleBoundAtt = await inkade.kernel.blob.createAttachment(asWorkspaceId("ws_default"), {
      id: createId(ID_PREFIXES.attachment),
      filename: "visible-bound.png",
      mimeType: "image/png",
      byteSize: 8,
      sha256: sha256Hex("img-visible"),
      storageKey: "visible-bound.png",
    });
    await inkade.kernel.blob.bindEntityAttachment(asWorkspaceId("ws_default"), {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      entityType: "document",
      entityId: visibleOtherDoc.id,
      attachmentId: visibleBoundAtt.id,
      role: "inline",
    });
    const docWithHiddenRefId = createId(ID_PREFIXES.document);
    const hijackedDocId = createId(ID_PREFIXES.document);
    const stealRes = await pushAs(researchToken, "cli_att_hijack", [
      {
        partitionKey: `doc:${docWithHiddenRefId}`,
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: docWithHiddenRefId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Hidden Ref Doc",
            contentMarkdown: `![x](/api/v1/attachments/${hijackAtt.id}/file)`,
            tags: [],
            pinned: false,
            referencedAttachmentIds: [hijackAtt.id],
          },
        },
      },
      {
        partitionKey: `doc:${hijackedDocId}`,
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: hijackedDocId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Hijacker Doc",
            contentMarkdown: `![x](/api/v1/attachments/${visibleBoundAtt.id}/file)`,
            tags: [],
            pinned: false,
            referencedAttachmentIds: [visibleBoundAtt.id],
          },
        },
      },
    ]);
    expect(stealRes.results[0]?.status).toBe("applied");
    expect(
      (
        await inkade.kernel.blob.listBindingsForAttachment(
          asWorkspaceId("ws_default"),
          hijackAtt.id,
        )
      ).map((b) => b.entityId),
    ).toEqual([inboxDocId]);
    const hiddenDl = await fetch(`${baseUrl}/api/v1/attachments/${hijackAtt.id}/download`, {
      headers: { authorization: `Bearer ${researchToken}` },
    });
    expect(hiddenDl.status).toBe(404);
    expect(stealRes.results[1]?.status).toBe("rejected");
    expect(stealRes.results[1]?.errorCode).toBe("CONFLICT");
    expect(await inkade.kernel.proseTree.getDocumentById(asWorkspaceId("ws_default"), hijackedDocId)).toBeNull();

    // L5-SYNC-003: document.create against out-of-scope existing ID fails with neutral CONFLICT (no space/policy disclosure)
    const oracleRes = await pushAs(researchToken, "cli_oracle", [
      {
        partitionKey: `doc:${inboxDocId}`,
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: inboxDocId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Probe",
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        },
      },
    ]);
    expect(oracleRes.results[0]?.status).toBe("rejected");
    expect(oracleRes.results[0]?.errorCode).toBe("CONFLICT");
    expect(oracleRes.results[0]?.errorMessage).not.toContain(DEFAULT_SPACE_IDS.inbox);

    // L5-SYNC-R2-001 & R2-002: entity_comment.create idempotency collision & entity_comment.delete cross-target IDOR
    const inboxCmt = await inkade.kernel.object.createComment(asWorkspaceId("ws_default"), {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
      targetType: "document",
      targetId: asDocumentId(inboxDocId),
      anchorKind: "text_quote",
      anchor: { quote: "Secret Inbox Doc", prefixContext: "", suffixContext: "" },
      color: "amber",
      bodyMarkdown: "Victim comment",
      authorType: "human",
      authorId: "usr_owner",
      authorName: "Owner",
    });
    const cmtIdorRes = await pushAs(researchToken, "cli_cmt_idor", [
      {
        partitionKey: `doc:${researchDocId}`,
        op: {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: inboxCmt.id,
          targetType: "document",
          targetId: researchDocId,
          input: {
            targetType: "document",
            targetId: researchDocId,
            anchorKind: "text_quote",
            anchor: { quote: "Research content" },
            color: "amber",
          },
        },
      },
      {
        partitionKey: `doc:${inboxDocId}`,
        op: {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "delete",
          entityId: inboxCmt.id,
        },
      },
    ]);
    expect(cmtIdorRes.results[0]?.status).toBe("rejected");
    expect(cmtIdorRes.results[0]?.errorCode).toBe("CONFLICT");
    expect(cmtIdorRes.results[0]?.entity).toBeUndefined();
    expect(cmtIdorRes.results[1]?.status).toBe("rejected");
    expect(["FORBIDDEN", "NOT_FOUND"]).toContain(cmtIdorRes.results[1]?.errorCode ?? "");
    expect(await inkade.kernel.object.getCommentById(asWorkspaceId("ws_default"), inboxCmt.id)).not.toBeNull();

    // L5-SYNC-005 & R2-005: preserve HARD_DELETE_BLOCKED and INVALID_PARENT_CYCLE instead of INTERNAL_ERROR
    const denyHardAdminToken = await createScopedToken("deny-hard-admin", {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    });
    const errRes = await pushAs(denyHardAdminToken, "cli_err_codes", [
      {
        partitionKey: "topo:spaces",
        op: {
          op: "object.lifecycle",
          entityType: "space",
          entityId: DEFAULT_SPACE_IDS.research,
          transition: "delete",
        },
      },
      {
        partitionKey: "topo:spaces",
        op: {
          op: "object.upsert",
          entityType: "space",
          entityId: DEFAULT_SPACE_IDS.research,
          payload: { name: "Cycle", parentId: DEFAULT_SPACE_IDS.research },
        },
      },
    ]);
    expect(errRes.results[0]?.errorCode).toBe("HARD_DELETE_BLOCKED");
    expect(errRes.results[1]?.errorCode).toBe("INVALID_PARENT_CYCLE");

    // L5-SYNC-004 & L5-SYNC-006: zero-space token leaks 0 entities, 0 blobs, and per-principal blob quota enforced
    const zeroSpaceToken = await createScopedToken("zero-space-gate", {
      permission: "write",
      spaceIds: [],
      includeDescendants: true,
      denyHardDelete: true,
    });
    const zeroPull = await (
      await fetch(`${baseUrl}/api/v1/sync/pull`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${zeroSpaceToken}`,
        },
        body: JSON.stringify({
          clientId: "cli_zero_gate",
          minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mode: "bootstrap_full",
          lastSyncSeq: 0,
        }),
      })
    ).json() as { entries: unknown[] };
    expect(zeroPull.entries).toEqual([]);

    const blobSha = sha256Hex("zero-blob-attempt");
    const zeroBlobRes = await fetch(`${baseUrl}/api/v1/sync/blobs/${blobSha}/chunks/0?totalChunks=1`, {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        authorization: `Bearer ${zeroSpaceToken}`,
      },
      body: "zero-blob-attempt",
    });
    expect(zeroBlobRes.status).toBe(403);

    const quotaDir = join(tmpDir, "blob-quota");
    mkdirSync(quotaDir, { recursive: true });
    const quotaStore = new SyncBlobStore(quotaDir, {
      maxBlobsPerPrincipal: 1,
      maxBytesPerPrincipal: 32,
    });
    await quotaStore.putChunk(
      { workspaceId: asWorkspaceId("ws_default"), actorKey: "token:tok_a", sha256: sha256Hex("b1") },
      0,
      1,
      new TextEncoder().encode("b1"),
    );
    await expectInkadeError(
      quotaStore.putChunk(
        { workspaceId: asWorkspaceId("ws_default"), actorKey: "token:tok_a", sha256: sha256Hex("b2") },
        0,
        1,
        new TextEncoder().encode("b2"),
      ),
      { code: "RATE_LIMITED", status: 429 },
    );
    // Independent principal still has its own quota
    const otherPrincipalBlob = await quotaStore.putChunk(
      { workspaceId: "ws_default", actorKey: "token:tok_b", sha256: sha256Hex("b3") },
      0,
      1,
      new TextEncoder().encode("b3"),
    );
    expect(otherPrincipalBlob.complete).toBe(true);

    // L5-SYNC-R2-003 & R2-004: CVR plan cache binds principal + entity-type/tag-restricted delta fails closed on deletes
    const taskOnlyToken = await createScopedToken("entity-task-gate", {
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      allowedEntityTypes: ["task"],
      denyHardDelete: true,
    });
    const basePull = await (
      await fetch(`${baseUrl}/api/v1/sync/pull`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${taskOnlyToken}`,
        },
        body: JSON.stringify({
          clientId: "cli_kind_delta",
          minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mode: "delta",
          lastSyncSeq: 0,
        }),
      })
    ).json() as { serverCurrentSeq: number };
    await inkade.kernel.proseTree.trashDocument(asWorkspaceId("ws_default"), asDocumentId(researchDocId));
    const afterTrashDelta = await (
      await fetch(`${baseUrl}/api/v1/sync/pull`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${taskOnlyToken}`,
        },
        body: JSON.stringify({
          clientId: "cli_kind_delta",
          minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mode: "delta",
          lastSyncSeq: basePull.serverCurrentSeq,
        }),
      })
    ).json() as { entries: Array<{ op: string; entityId: string }> };
    expect(
      afterTrashDelta.entries.some((e) => e.op === "del" && e.entityId === researchDocId),
    ).toBe(false);

    // L5-SYNC-R2-003: paginated CVR cursor from wider principal is rejected/isolated for another principal
    const widerDoc1 = await (
      await fetch(`${baseUrl}/api/v1/documents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          spaceId: DEFAULT_SPACE_IDS.inbox,
          kind: "article",
          title: "CVR Page Doc 1",
          contentMarkdown: "P".repeat(12 * 1024),
        }),
      })
    ).json() as { document: { id: string } };
    const widerDoc2 = await (
      await fetch(`${baseUrl}/api/v1/documents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          spaceId: DEFAULT_SPACE_IDS.inbox,
          kind: "article",
          title: "CVR Page Doc 2",
          contentMarkdown: "Q".repeat(12 * 1024),
        }),
      })
    ).json() as { document: { id: string } };
    expect(widerDoc1.document.id).toBeTruthy();
    expect(widerDoc2.document.id).toBeTruthy();
    const cvrPage1 = await (
      await fetch(`${baseUrl}/api/v1/sync/pull`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "cli_cvr_owner",
          minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mode: "cvr_reconcile",
          lastSyncSeq: 0,
          maxBytes: 16 * 1024,
          cvrRoots: {
            roots: [],
          },
        }),
      })
    ).json() as { hasMore: boolean; nextCursor: string | null };
    expect(cvrPage1.hasMore).toBe(true);
    expect(cvrPage1.nextCursor).not.toBeNull();
    const replayRes = await fetch(`${baseUrl}/api/v1/sync/pull`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${researchToken}`,
      },
      body: JSON.stringify({
        clientId: "cli_cvr_attacker",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 0,
        cursor: cvrPage1.nextCursor,
      }),
    });
    expect(replayRes.status).toBe(400);

    // Mode C 12-char REST IDs + builtin spc_research/spc_projects migrate cleanly
    const modeCSpaceId = createId(ID_PREFIXES.space);
    const modeCDocId = createId(ID_PREFIXES.document);
    const modeCNodeId = createId(ID_PREFIXES.outlineNode);
    const modeCTplId = createId(ID_PREFIXES.template);
    const modeCRes = await pushAs(null, "cli_modec_gate", [
      {
        partitionKey: `space:${DEFAULT_SPACE_IDS.projects}`,
        op: {
          op: "object.upsert",
          entityType: "space",
          entityId: DEFAULT_SPACE_IDS.projects,
          payload: { name: "Projects", parentId: null },
        },
      },
      {
        partitionKey: `space:${modeCSpaceId}`,
        op: {
          op: "object.upsert",
          entityType: "space",
          entityId: modeCSpaceId,
          payload: { name: "ModeC Space", parentId: null },
        },
      },
      {
        partitionKey: `doc:${modeCDocId}`,
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: modeCDocId,
          payload: {
            spaceId: modeCSpaceId,
            kind: "outline",
            title: "ModeC Outline",
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        },
      },
      {
        partitionKey: `doc:${modeCDocId}`,
        op: {
          op: "outline.batch",
          entityId: modeCDocId,
          operations: [{ op: "create", id: modeCNodeId, parentNodeId: null, contentMarkdown: "N1" }],
        },
      },
      {
        partitionKey: `tpl:${modeCTplId}`,
        op: {
          op: "object.upsert",
          entityType: "document_template",
          entityId: modeCTplId,
          payload: { name: "ModeC Template", kind: "article", contentMarkdown: "Tpl" },
        },
      },
    ]);
    expect(modeCRes.results.every((r) => r.status === "applied")).toBe(true);

    // #19: Zero-scope write tokens (spaceIds: [] or allowedEntityTypes: []) must fail-closed on non-document uploads & write entrypoints
    const zeroScopeToken = await createScopedToken("Zero Scope Writer", {
      permission: "write",
      spaceIds: [],
      includeDescendants: true,
      denyHardDelete: true,
    });
    const zeroEntitiesToken = await createScopedToken("Zero EntityTypes Writer", {
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      allowedEntityTypes: [],
      includeDescendants: true,
      denyHardDelete: true,
    });

    for (const rawTok of [zeroScopeToken, zeroEntitiesToken]) {
      const uploadRes = await fetch(`${baseUrl}/api/v1/attachments`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${rawTok}`,
        },
        body: JSON.stringify({
          filename: "zero-scope.txt",
          mimeType: "text/plain",
          contentBase64: Buffer.from("should-not-upload").toString("base64"),
        }),
      });
      expect(uploadRes.status).toBe(403);

      const rewriteRes = await fetch(`${baseUrl}/api/v1/ai/rewrite/stream`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${rawTok}`,
        },
        body: JSON.stringify({
          action: "polish",
          selectedText: "zero-scope rewrite probe",
        }),
      });
      expect(rewriteRes.status).toBe(403);

      const healthApplyRes = await fetch(`${baseUrl}/api/v1/maintenance/health-apply`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${rawTok}`,
        },
        body: JSON.stringify({
          action: "archive_stale",
          spaceId: DEFAULT_SPACE_IDS.research,
          documentIds: [researchDocId],
        }),
      });
      expect(healthApplyRes.status).toBe(403);
    }
  });
});
