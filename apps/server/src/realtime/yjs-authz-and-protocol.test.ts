import { describe, expect, test } from "bun:test";
import * as encoding from "lib0/encoding";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import { writeSyncStep1 } from "y-protocols/sync";
import * as Y from "yjs";
import {
  asApiTokenId,
  asDocumentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  type DocumentRecord,
  type Space,
  type TokenScope,
} from "@inkade/core";
import type { Principal } from "../types.ts";
import { YjsAuthzService } from "./yjs-authz.ts";
import {
  decodeYjsSyncMessage,
  dispatchYjsPeerMessage,
  encodeYjsJsonUpdate,
  encodeYjsSyncMessage,
  MAX_YJS_FRAME_BYTES,
  MAX_YJS_JSON_MESSAGE_CHARS,
  parseSyncRouteDocumentId,
  parseYjsWsJsonMessage,
  sendInitialYjsSyncFrames,
  YJS_MSG_AWARENESS,
  YJS_MSG_ERROR,
  YJS_MSG_SYNC_STEP_1,
  YJS_MSG_SYNC_STEP_2,
  YJS_MSG_UPDATE,
} from "./yjs-protocol.ts";

const WS_ID = asWorkspaceId("ws_default");
const SPC_RES = asSpaceId("spc_research");
const SPC_INBOX = asSpaceId("spc_inbox");
const DOC_ID = asDocumentId("doc_yjs_unit_1");
const OTHER_DOC_ID = asDocumentId("doc_yjs_unit_2");
const TOK_ID = asApiTokenId("tok_yjs_unit_1");
const TOK_OTHER = asApiTokenId("tok_yjs_unit_2");

const FULL_SCOPE: TokenScope = {
  permission: "write",
  spaceIds: [SPC_RES],
  includeDescendants: true,
  denyHardDelete: true,
};

function makeSpace(id: ReturnType<typeof asSpaceId>): Space {
  return {
    id,
    workspaceId: WS_ID,
    parentId: null,
    name: id,
    slug: id,
    icon: undefined,
    color: undefined,
    defaultKind: "article",
    sortOrder: 0,
    archivedAt: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
  };
}

function makeDoc(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: DOC_ID,
    workspaceId: WS_ID,
    spaceId: SPC_RES,
    kind: "article",
    title: "Unit Doc",
    slug: "unit-doc",
    dailyDate: null,
    contentMarkdown: "hi",
    contentText: "hi",
    excerpt: "hi",
    tags: ["public"],
    properties: {},
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    ...overrides,
  };
}

function makeTokenPrincipal(tokenId = TOK_ID, scope: TokenScope = FULL_SCOPE): Principal {
  return {
    kind: "token",
    workspaceId: WS_ID,
    tokenId,
    tokenName: "unit-tok",
    actorType: "agent",
    actorId: tokenId,
    scope,
  };
}

function makeUserPrincipal(): Principal {
  return {
    kind: "user",
    workspaceId: WS_ID,
    userId: asUserId("usr_owner"),
    actorType: "human",
    actorId: asUserId("usr_owner"),
    scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
  };
}

function makeAuthzHarness(opts?: {
  doc?: DocumentRecord | null;
  tokenActive?: boolean;
  tokenScope?: TokenScope;
  onUpgradeAudit?: (evt: unknown) => void | Promise<void>;
}) {
  let doc: DocumentRecord | null = opts?.doc !== undefined ? opts.doc : makeDoc();
  let tokenActive = opts?.tokenActive ?? true;
  let tokenScope: TokenScope = opts?.tokenScope ?? FULL_SCOPE;
  const spaces = [makeSpace(SPC_RES), makeSpace(SPC_INBOX)];
  const logs: Array<{ level: string; msg: string; payload: unknown }> = [];

  const tokenRuleRepo = {
    getApiTokenById: (_ws: unknown, id: string) => {
      if (!tokenActive) return Promise.resolve(null);
      return Promise.resolve({
        id,
        workspaceId: WS_ID,
        name: "tok",
        tokenPrefix: "ink_",
        scope: tokenScope,
        revokedAt: null,
        expiresAt: null,
        lastUsedAt: null,
        createdAt: "2026-12-06T00:00:00.000Z",
      });
    },
    getApiTokenByHash: () => Promise.resolve(null),
  };

  const svc = new YjsAuthzService({
    documentRepo: {
      getDocumentById: () => Promise.resolve(doc),
    } as never,
    spaceRepo: {
      listSpaces: () => Promise.resolve(spaces),
    } as never,
    tokenRuleRepo: tokenRuleRepo as never,
    principalDeps: {
      tokenRuleRepo: tokenRuleRepo as never,
      auth: {} as never,
      defaultWorkspaceId: WS_ID,
      localAutoAuth: false,
    },
    logger: {
      info: (payload: unknown, msg?: string) => logs.push({ level: "info", msg: msg ?? "", payload }),
      warn: (payload: unknown, msg?: string) => logs.push({ level: "warn", msg: msg ?? "", payload }),
      error: (payload: unknown, msg?: string) => logs.push({ level: "error", msg: msg ?? "", payload }),
    } as never,
    onUpgradeAudit: opts?.onUpgradeAudit,
  });

  return {
    svc,
    logs,
    setDoc: (next: DocumentRecord | null) => {
      doc = next;
    },
    setTokenActive: (next: boolean) => {
      tokenActive = next;
    },
    setTokenScope: (next: TokenScope) => {
      tokenScope = next;
    },
  };
}

describe("YjsAuthzService unit & boundary coverage", () => {
  test("default same-origin policy rejects null, empty, userinfo, non-http, path/port mismatches, and accepts exact origin", async () => {
    const { svc } = makeAuthzHarness();
    const principal = makeTokenPrincipal();
    const ticket = (await svc.issueSyncTicket(principal, DOC_ID)).ticket;

    const badOrigins = [
      "",
      "   ",
      "null",
      "NULL",
      "not-a-url",
      "ftp://127.0.0.1:3456",
      "file:///etc/passwd",
      "http://user@127.0.0.1:3456",
      "http://user:pass@127.0.0.1:3456",
      "http://127.0.0.1:3456/",
      "http://127.0.0.1:9999",
      "https://127.0.0.1:3456",
    ];
    for (const origin of badOrigins) {
      const res = await svc.handleHttpUpgrade(
        new Request(`http://127.0.0.1:3456/api/v1/sync/${DOC_ID}?ticket=${ticket}`, {
          headers: { origin, upgrade: "websocket" },
        }),
      );
      expect(res?.status).toBe(403);
    }

    // Valid exact HTTP and HTTPS origins both pass origin guard (reach 426 without Bun server)
    const okOriginRes = await svc.handleHttpUpgrade(
      new Request(`http://127.0.0.1:3456/api/v1/sync/${DOC_ID}?ticket=${ticket}`, {
        headers: { origin: "HTTP://127.0.0.1:3456", "x-request-id": "req-custom-1", upgrade: "websocket" },
      }),
    );
    expect(okOriginRes?.status).toBe(426);
    expect(okOriginRes?.headers.get("x-request-id")).toBe("req-custom-1");

    const httpsTicket = (await svc.issueSyncTicket(principal, DOC_ID)).ticket;
    const okHttpsOriginRes = await svc.handleHttpUpgrade(
      new Request(`https://inkade.example.com/api/v1/sync/${DOC_ID}?ticket=${httpsTicket}`, {
        headers: { origin: "https://inkade.example.com", upgrade: "websocket" },
      }),
    );
    expect(okHttpsOriginRes?.status).toBe(426);
  });

  test("handleHttpUpgrade enforces route matching, query token ban, ticket matching, authz codes, upgrade failures, and audit resilience", async () => {
    const audits: unknown[] = [];
    const { svc, setDoc, setTokenActive, setTokenScope } = makeAuthzHarness({
      onUpgradeAudit: (evt) => {
        audits.push(evt);
        return Promise.reject(new Error("audit sink down"));
      },
    });
    const principal = makeTokenPrincipal();

    const wsHeaders = { upgrade: "websocket" };

    // Non-sync route returns undefined
    expect(await svc.handleHttpUpgrade(new Request("http://127.0.0.1:3456/api/v1/health", { headers: wsHeaders }))).toBeUndefined();
    // Non-GET or missing upgrade header returns undefined (prevents hijacking /api/v1/sync/push etc.)
    expect(await svc.handleHttpUpgrade(new Request(`http://127.0.0.1:3456/api/v1/sync/${DOC_ID}`))).toBeUndefined();
    expect(
      await svc.handleHttpUpgrade(new Request("http://127.0.0.1:3456/api/v1/sync/push", { method: "POST", headers: wsHeaders })),
    ).toBeUndefined();

    // ?token= query param always 401
    const qTokRes = await svc.handleHttpUpgrade(
      new Request(`http://127.0.0.1:3456/api/v1/sync/${DOC_ID}?token=secret`, { headers: wsHeaders }),
    );
    expect(qTokRes?.status).toBe(401);

    // Empty / invalid / mismatched ticket -> 401
    expect(
      (await svc.handleHttpUpgrade(new Request(`http://127.0.0.1:3456/api/v1/sync/${DOC_ID}?ticket=`, { headers: wsHeaders })))?.status,
    ).toBe(401);
    expect(
      (await svc.handleHttpUpgrade(new Request(`http://127.0.0.1:3456/api/v1/sync/${DOC_ID}?ticket=unknown`, { headers: wsHeaders })))?.status,
    ).toBe(401);

    const mismatchTicket = (await svc.issueSyncTicket(principal, DOC_ID)).ticket;
    expect(
      (await svc.handleHttpUpgrade(new Request(`http://127.0.0.1:3456/api/v1/sync/${OTHER_DOC_ID}?ticket=${mismatchTicket}`, { headers: wsHeaders })))
        ?.status,
    ).toBe(401);

    // Missing auth header without ticket -> 401
    expect(
      (await svc.handleHttpUpgrade(new Request(`http://127.0.0.1:3456/api/v1/sync/${DOC_ID}`, { headers: wsHeaders })))?.status,
    ).toBe(401);

    // server.upgrade returns false -> 400 (must log warn, not info)
    const tFailUpgrade = (await svc.issueSyncTicket(principal, DOC_ID)).ticket;
    const failedUpgradeRes = await svc.handleHttpUpgrade(
      new Request(`http://127.0.0.1:3456/api/v1/sync/${DOC_ID}?ticket=${tFailUpgrade}`, { headers: wsHeaders }),
      { upgrade: () => false },
    );
    expect(failedUpgradeRes?.status).toBe(400);

    // User session ticket + server.upgrade returns true -> undefined + audit emitted
    const userSessionTicket = (await svc.issueSyncTicket(makeUserPrincipal(), DOC_ID)).ticket;
    expect(userSessionTicket.startsWith("ytk_")).toBe(true);
    const tOk = (await svc.issueSyncTicket(principal, DOC_ID)).ticket;
    const upgraded = await svc.handleHttpUpgrade(
      new Request(`http://127.0.0.1:3456/api/v1/sync/${DOC_ID}?ticket=${tOk}`, { headers: wsHeaders }),
      { upgrade: () => true },
    );
    expect(upgraded).toBeUndefined();
    expect(audits.some((a) => (a as { decision?: string }).decision === "allowed")).toBe(true);

    // Scope narrowed -> 403 + denied audit emitted
    const tForbid = (await svc.issueSyncTicket(principal, DOC_ID)).ticket;
    setTokenScope({ ...FULL_SCOPE, spaceIds: [SPC_INBOX] });
    const forbidRes = await svc.handleHttpUpgrade(
      new Request(`http://127.0.0.1:3456/api/v1/sync/${DOC_ID}?ticket=${tForbid}`, { headers: wsHeaders }),
    );
    expect(forbidRes?.status).toBe(403);
    expect(audits.some((a) => (a as { decision?: string }).decision === "denied")).toBe(true);
    setTokenScope(FULL_SCOPE);

    // Trashed doc -> 404
    const tTrash = (await svc.issueSyncTicket(principal, DOC_ID)).ticket;
    setDoc(makeDoc({ trashedAt: "2026-12-06T01:00:00.000Z" }));
    const trashRes = await svc.handleHttpUpgrade(
      new Request(`http://127.0.0.1:3456/api/v1/sync/${DOC_ID}?ticket=${tTrash}`, { headers: wsHeaders }),
    );
    expect(trashRes?.status).toBe(404);
    setDoc(makeDoc());

    // Revoked token -> 401
    const tRevoke = (await svc.issueSyncTicket(principal, DOC_ID)).ticket;
    setTokenActive(false);
    const revRes = await svc.handleHttpUpgrade(
      new Request(`http://127.0.0.1:3456/api/v1/sync/${DOC_ID}?ticket=${tRevoke}`, { headers: wsHeaders }),
    );
    expect(revRes?.status).toBe(401);
  });

  test("issueSyncTicket, revalidatePeerAccess, and filterAuthorizedBroadcastPeers enforce revocation, caching, and filters", async () => {
    const { svc, setDoc, setTokenActive, setTokenScope } = makeAuthzHarness({
      onUpgradeAudit: () => {
        throw new Error("sync throw");
      },
    });
    const tokPrincipal = makeTokenPrincipal(TOK_ID);
    const otherTokPrincipal = makeTokenPrincipal(TOK_OTHER);
    const userPrincipal = makeUserPrincipal();

    // issueSyncTicket error branches
    setTokenActive(false);
    let errCode = "";
    try {
      await svc.issueSyncTicket(tokPrincipal, DOC_ID);
    } catch (e) {
      errCode = (e as { code?: string }).code ?? "";
    }
    expect(errCode).toBe("UNAUTHORIZED");

    setTokenActive(true);
    setDoc(null);
    try {
      await svc.issueSyncTicket(tokPrincipal, DOC_ID);
    } catch (e) {
      errCode = (e as { code?: string }).code ?? "";
    }
    expect(errCode).toBe("NOT_FOUND");

    setDoc(makeDoc({ spaceId: SPC_INBOX }));
    try {
      await svc.issueSyncTicket(tokPrincipal, DOC_ID);
    } catch (e) {
      errCode = (e as { code?: string }).code ?? "";
    }
    expect(errCode).toBe("FORBIDDEN");

    // revalidatePeerAccess honors filterTokenId
    const revokedIds: string[] = [];
    await svc.revalidatePeerAccess(
      [
        { id: "p1", principal: tokPrincipal, documentId: DOC_ID },
        { id: "p2", principal: otherTokPrincipal, documentId: DOC_ID },
        { id: "p3", principal: userPrincipal, documentId: DOC_ID },
      ],
      (peer) => {
        revokedIds.push(peer.id);
        return Promise.resolve();
      },
      TOK_ID,
    );
    expect(revokedIds).toEqual(["p1"]);

    // filterAuthorizedBroadcastPeers skips inactive, caches token scope, and revokes on trashed doc
    setDoc(makeDoc());
    const allowedPeers: string[] = [];
    const revokedBroadcast: string[] = [];
    await svc.filterAuthorizedBroadcastPeers(
      WS_ID,
      DOC_ID,
      [
        { peerId: "a1", principal: tokPrincipal },
        { peerId: "a2", principal: tokPrincipal },
        { peerId: "inactive", principal: tokPrincipal },
        { peerId: "u1", principal: userPrincipal },
      ],
      (p) => p.peerId !== "inactive",
      (p) => {
        revokedBroadcast.push(p.peerId);
        return Promise.resolve();
      },
      (p) => {
        allowedPeers.push(p.peerId);
      },
    );
    expect(allowedPeers).toEqual(["a1", "a2", "u1"]);
    expect(revokedBroadcast).toEqual([]);

    setTokenScope({ ...FULL_SCOPE, spaceIds: [SPC_INBOX] });
    setDoc(makeDoc({ trashedAt: "2026-12-06T02:00:00.000Z" }));
    await svc.filterAuthorizedBroadcastPeers(
      WS_ID,
      DOC_ID,
      [{ peerId: "u1", principal: userPrincipal }],
      () => true,
      (p) => {
        revokedBroadcast.push(p.peerId);
        return Promise.resolve();
      },
      () => {
        throw new Error("should not authorize trashed doc");
      },
    );
    expect(revokedBroadcast).toEqual(["u1"]);
  });
});

describe("yjs-protocol unit & boundary coverage", () => {
  test("parseSyncRouteDocumentId, parseYjsWsJsonMessage, and sendInitialYjsSyncFrames handle edge cases", () => {
    expect(parseSyncRouteDocumentId("/api/v1/sync/doc_abc123")).toBe(asDocumentId("doc_abc123"));
    expect(parseSyncRouteDocumentId("/api/v1/sync/doc%5Fencoded")).toBe(asDocumentId("doc_encoded"));
    expect(parseSyncRouteDocumentId("/api/v1/sync/%20%20")).toBeNull();
    expect(parseSyncRouteDocumentId("/api/v1/documents/doc_abc123")).toBeNull();

    expect(parseYjsWsJsonMessage("{bad").ok).toBe(false);
    expect(parseYjsWsJsonMessage(JSON.stringify({ type: "nope" })).ok).toBe(false);
    expect(parseYjsWsJsonMessage(JSON.stringify({ type: "sync-step-1" })).ok).toBe(true);

    const ydoc = new Y.Doc();
    const awareness = new Awareness(ydoc);
    const framesEmpty: Uint8Array[] = [];
    // Clear local awareness state so awarenessClients.length === 0
    awareness.setLocalState(null);
    sendInitialYjsSyncFrames({ sendBinary: (b) => framesEmpty.push(b) }, ydoc, awareness);
    expect(framesEmpty).toHaveLength(2);

    awareness.setLocalState({ user: "Alice" });
    const framesWithAwareness: Uint8Array[] = [];
    sendInitialYjsSyncFrames({ sendBinary: (b) => framesWithAwareness.push(b) }, ydoc, awareness);
    expect(framesWithAwareness).toHaveLength(3);
    ydoc.destroy();
  });

  test("dispatchYjsPeerMessage covers JSON and binary sync/update/awareness/error and exact size limits", async () => {
    const ydoc = new Y.Doc();
    const awareness = new Awareness(ydoc);
    let canRead = true;
    let canWrite = true;
    let broadcasts = 0;
    const texts: string[] = [];
    const binaries: Uint8Array[] = [];

    const target = {
      peerId: "peer_proto_1",
      ydoc,
      awareness,
      ensureCanRead: () => Promise.resolve(canRead),
      ensureCanWrite: () => Promise.resolve(canWrite),
      awaitBroadcast: () => {
        broadcasts += 1;
        return Promise.resolve();
      },
      sendText: (t: string) => {
        texts.push(t);
      },
      sendBinary: (b: Uint8Array) => {
        binaries.push(b);
      },
      markPrefersJson: () => {},
    };

    // JSON sync-step-1 with empty sv, valid sv, invalid base64 sv, invalid Yjs sv, and denied read
    await dispatchYjsPeerMessage(target, JSON.stringify({ type: "sync-step-1", stateVectorBase64: "" }));
    expect(texts.at(-1)).toContain('"sync-step-2"');
    const svB64 = Buffer.from(Y.encodeStateVector(ydoc)).toString("base64");
    await dispatchYjsPeerMessage(target, JSON.stringify({ type: "sync-step-1", stateVectorBase64: svB64 }));
    expect(texts.at(-1)).toContain('"sync-step-2"');
    await dispatchYjsPeerMessage(target, JSON.stringify({ type: "sync-step-1", stateVectorBase64: "not-b64!" }));
    expect(texts.at(-1)).toContain("Malformed base64 state vector");
    await dispatchYjsPeerMessage(
      target,
      JSON.stringify({ type: "sync-step-1", stateVectorBase64: Buffer.from([255, 255, 255]).toString("base64") }),
    );
    expect(texts.at(-1)).toContain("Malformed Yjs state vector");
    canRead = false;
    const prevTextsLen = texts.length;
    await dispatchYjsPeerMessage(target, JSON.stringify({ type: "sync-step-1" }));
    expect(texts.length).toBe(prevTextsLen);
    canRead = true;

    // JSON update: empty base64, bad base64, corrupt update, denied write, valid update, unsupported type
    await dispatchYjsPeerMessage(target, JSON.stringify({ type: "update", updateBase64: "" }));
    expect(texts.at(-1)).toContain("Malformed base64 Yjs update");
    await dispatchYjsPeerMessage(target, JSON.stringify({ type: "update", updateBase64: "abc" }));
    expect(texts.at(-1)).toContain("Malformed base64 Yjs update");
    await dispatchYjsPeerMessage(
      target,
      JSON.stringify({ type: "sync-step-2", updateBase64: Buffer.from([255, 255, 255]).toString("base64") }),
    );
    expect(texts.at(-1)).toContain("Malformed Yjs update payload");

    const srcDoc = new Y.Doc();
    srcDoc.getText("content").insert(0, "hello");
    const validUpdate = Y.encodeStateAsUpdate(srcDoc);
    srcDoc.destroy();

    canWrite = false;
    await dispatchYjsPeerMessage(target, encodeYjsJsonUpdate("update", validUpdate));
    expect(ydoc.getText("content").toJSON()).toBe("");
    canWrite = true;

    await dispatchYjsPeerMessage(target, encodeYjsJsonUpdate("update", validUpdate));
    expect(ydoc.getText("content").toJSON()).toBe("hello");
    expect(broadcasts).toBe(1);

    await dispatchYjsPeerMessage(target, JSON.stringify({ type: "error", code: "X", message: "m" }));
    expect(texts.at(-1)).toContain("Unsupported JSON sync message type");

    // Exact boundary for MAX_YJS_JSON_MESSAGE_CHARS (exact length allowed; +1 rejected)
    const baseValidJson = JSON.stringify({ type: "sync-step-1" });
    const exactMaxJson = baseValidJson + " ".repeat(MAX_YJS_JSON_MESSAGE_CHARS - baseValidJson.length);
    await dispatchYjsPeerMessage(target, exactMaxJson);
    expect(texts.at(-1)).toContain('"sync-step-2"');

    const exactOversize = "x".repeat(MAX_YJS_JSON_MESSAGE_CHARS + 1);
    await dispatchYjsPeerMessage(target, exactOversize);
    expect(texts.at(-1)).toContain("exceeds maximum allowed size");

    // Exact boundary for MAX_YJS_FRAME_BYTES on binary frame (exact byteLength allowed to decode; +1 rejected as size error)
    const exactMaxBinary = new Uint8Array(MAX_YJS_FRAME_BYTES);
    exactMaxBinary[0] = 99; // unknown msgType -> reaches decode instead of size error
    exactMaxBinary[1] = 0;
    await dispatchYjsPeerMessage(target, exactMaxBinary);
    expect(new TextDecoder().decode(decodeYjsSyncMessage(binaries.at(-1)!)?.payload)).toContain(
      "Unsupported binary Yjs message type",
    );

    // Binary messages: malformed frame, awareness (valid/corrupt/denied), sync-step-1 (valid/corrupt/denied),
    // sync-step-2/update (valid/corrupt/denied/exact oversize), unknown msgType, ArrayBuffer input
    await dispatchYjsPeerMessage(target, new Uint8Array([0xff, 0xff]));
    expect(decodeYjsSyncMessage(binaries.at(-1)!)?.msgType).toBe(YJS_MSG_ERROR);

    const awDoc = new Y.Doc();
    const awOther = new Awareness(awDoc);
    awOther.setLocalState({ name: "Bob" });
    const awUpdate = encodeAwarenessUpdate(awOther, [awOther.clientID]);
    awDoc.destroy();

    canRead = false;
    const prevBinLen = binaries.length;
    await dispatchYjsPeerMessage(target, encodeYjsSyncMessage(YJS_MSG_AWARENESS, awUpdate));
    expect(binaries.length).toBe(prevBinLen);
    const s1DeniedEnc = encoding.createEncoder();
    writeSyncStep1(s1DeniedEnc, new Y.Doc());
    await dispatchYjsPeerMessage(target, encoding.toUint8Array(s1DeniedEnc));
    expect(binaries.length).toBe(prevBinLen);
    canRead = true;

    const awMsg = encodeYjsSyncMessage(YJS_MSG_AWARENESS, awUpdate);
    const awArrayBuf = awMsg.buffer.slice(awMsg.byteOffset, awMsg.byteOffset + awMsg.byteLength) as ArrayBuffer;
    await dispatchYjsPeerMessage(target, awArrayBuf);
    expect(broadcasts).toBe(2);

    await dispatchYjsPeerMessage(target, encodeYjsSyncMessage(YJS_MSG_AWARENESS, new Uint8Array([0xff, 0xff])));
    expect(decodeYjsSyncMessage(binaries.at(-1)!)?.msgType).toBe(YJS_MSG_ERROR);

    // Binary sync-step-1
    const s1Enc = encoding.createEncoder();
    writeSyncStep1(s1Enc, new Y.Doc());
    await dispatchYjsPeerMessage(target, encoding.toUint8Array(s1Enc));
    expect(binaries.length).toBeGreaterThan(prevBinLen);

    await dispatchYjsPeerMessage(target, encodeYjsSyncMessage(YJS_MSG_SYNC_STEP_1, new Uint8Array([0xff, 0xff])));
    expect(decodeYjsSyncMessage(binaries.at(-1)!)?.msgType).toBe(YJS_MSG_ERROR);

    // Binary update + exact boundary check (> MAX_YJS_FRAME_BYTES rejected)
    const srcDoc2 = new Y.Doc();
    srcDoc2.getText("content").insert(0, "!");
    const upd2 = Y.encodeStateAsUpdate(srcDoc2);
    srcDoc2.destroy();
    await dispatchYjsPeerMessage(target, encodeYjsSyncMessage(YJS_MSG_SYNC_STEP_2, upd2));
    expect(broadcasts).toBe(3);

    await dispatchYjsPeerMessage(target, encodeYjsSyncMessage(YJS_MSG_UPDATE, new Uint8Array([0xff, 0xff])));
    expect(decodeYjsSyncMessage(binaries.at(-1)!)?.msgType).toBe(YJS_MSG_ERROR);

    await dispatchYjsPeerMessage(target, encodeYjsSyncMessage(99, new Uint8Array([1])));
    expect(decodeYjsSyncMessage(binaries.at(-1)!)?.msgType).toBe(YJS_MSG_ERROR);

    await dispatchYjsPeerMessage(target, new Uint8Array(MAX_YJS_FRAME_BYTES + 1));
    expect(decodeYjsSyncMessage(binaries.at(-1)!)?.msgType).toBe(YJS_MSG_ERROR);

    ydoc.destroy();
  });
});
