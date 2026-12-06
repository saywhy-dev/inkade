import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  INKADE_EMBED_PROTOCOL,
  idSchema,
  ID_PREFIXES,
  isPrefixedId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeApp, type InkadeAppInstance } from "../app.ts";
import {
  authorizeEmbedMessageTarget,
  extractEmbedMessageTarget,
} from "../auth/embed-session-guard.ts";
import {
  dispatchYjsPeerMessage,
  MAX_YJS_FRAME_BYTES,
  MAX_YJS_JSON_MESSAGE_CHARS,
  MAX_YJS_WS_PAYLOAD_BYTES,
  YJS_MSG_ERROR,
  YJS_MSG_UPDATE,
  decodeYjsSyncMessage,
} from "../realtime/yjs-protocol.ts";
import { Awareness } from "y-protocols/awareness";

function encodeBinaryMsg(msgType: number, payload: Uint8Array): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, msgType);
  encoding.writeVarUint8Array(enc, payload);
  return encoding.toUint8Array(enc);
}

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
      fetch: (req, srv) => inkade.fetch(req, srv),
      websocket: inkade.websocket,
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
            documentId: inboxDocId,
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
            documentId: researchDocId,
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
          documentId: researchDocId,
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
          documentId: sameSpaceOtherDocId,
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
    ).toEqual({ documentId: asDocumentId(inboxDocId), spaceId: null });

    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.navigate",
        payload: { path: `/docs/${researchDocId}` },
      }),
    ).toEqual({ documentId: asDocumentId(researchDocId), spaceId: null });

    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.navigate",
        payload: { path: `/spaces/${DEFAULT_SPACE_IDS.inbox}` },
      }),
    ).toEqual({ documentId: null, spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox) });

    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.route_changed",
        payload: { path: "/daily", spaceId: DEFAULT_SPACE_IDS.research },
      }),
    ).toEqual({ documentId: null, spaceId: asSpaceId(DEFAULT_SPACE_IDS.research) });

    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_thread",
        requestId: "req_open_thread_1",
        payload: {
          binding: {
            id: "bnd_1",
            documentId: researchDocId,
            nodeId: null,
            adeKind: "cursor",
            externalThreadId: "thr_1",
            status: "running",
            title: "t",
          },
        },
      }),
    ).toEqual({ documentId: asDocumentId(researchDocId), spaceId: null });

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
    expect(navForeignDoc.status).toBe(403);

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
    await fetch(`${baseUrl}/api/v1/spaces/${DEFAULT_SPACE_IDS.research}/schema`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fields: [{ key: "stage", label: "Stage", type: "text", required: false }] }),
    });
    await fetch(`${baseUrl}/api/v1/documents/${researchDocId}/highlights`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quote: "Research content", color: "amber", noteMarkdown: "Note" }),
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
      { name: "get_space_schema", arguments: { spaceId: DEFAULT_SPACE_IDS.research } },
      { name: "list_highlights", arguments: { documentId: researchDocId } },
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

  test("L5-06: Yjs protocol rejects oversized JSON and binary frames cleanly without mutating ydoc", async () => {
    expect(inkade.websocket.maxPayloadLength).toBe(MAX_YJS_WS_PAYLOAD_BYTES);

    const ydoc = new Y.Doc();
    const awareness = new Awareness(ydoc);
    const texts: string[] = [];
    const binaries: Uint8Array[] = [];
    const target = {
      peerId: "peer_size_guard",
      ydoc,
      awareness,
      ensureCanRead: () => Promise.resolve(true),
      ensureCanWrite: () => Promise.resolve(true),
      awaitBroadcast: () => Promise.resolve(),
      sendText: (t: string) => { texts.push(t); },
      sendBinary: (b: Uint8Array) => { binaries.push(b); },
      markPrefersJson: () => {},
    };

    // 1) Oversized JSON envelope (> MAX_YJS_JSON_MESSAGE_CHARS)
    await dispatchYjsPeerMessage(target, "x".repeat(MAX_YJS_JSON_MESSAGE_CHARS + 1));
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("VALIDATION_ERROR");

    // 2) Oversized JSON base64 update (> MAX_YJS_FRAME_BYTES decoded)
    const oversizedBytes = new Uint8Array(MAX_YJS_FRAME_BYTES + 16);
    const oversizedJson = JSON.stringify({
      type: "update",
      updateBase64: Buffer.from(oversizedBytes).toString("base64"),
    });
    await dispatchYjsPeerMessage(target, oversizedJson);
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain("VALIDATION_ERROR");

    // 3) Oversized binary frame (> MAX_YJS_FRAME_BYTES)
    const oversizedBinary = encodeBinaryMsg(YJS_MSG_UPDATE, oversizedBytes);
    await dispatchYjsPeerMessage(target, oversizedBinary);
    expect(binaries).toHaveLength(1);
    const decodedErr = decodeYjsSyncMessage(binaries[0]!);
    expect(decodedErr?.msgType).toBe(YJS_MSG_ERROR);
    expect(ydoc.getText("markdown").toJSON()).toBe("");
    ydoc.destroy();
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
});
