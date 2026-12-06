import { Writable } from "node:stream";
import { describe, expect, test } from "bun:test";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  asAuditBatchId,
  asBriefingJobId,
  asBriefingRunId,
  asEventId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  INKADE_EMBED_PROTOCOL,
  summarizeEffectiveScope,
  type InkadeEvent,
} from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_SPACE_IDS,
  seedDefaultWorkspace,
} from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { YjsDocumentSyncClient } from "@inkade/sdk/sync";
import { createInkadeAuth } from "../auth/better-auth.ts";
import { createServerLogger } from "../logger.ts";
import { isEventVisibleToScope } from "../realtime/sse-hub.ts";
import {
  YJS_MSG_AWARENESS,
  YJS_MSG_SYNC_STEP_1,
  YJS_MSG_SYNC_STEP_2,
  YJS_MSG_UPDATE,
  YjsSyncHub,
} from "../realtime/yjs-sync.ts";
import {
  createCookieFetch,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
  subscribeSseUntil,
  waitForCondition,
} from "../test/harness.ts";
import { connectYjsWsClient } from "../test/yjs-client.ts";

registerAutoCleanup();

describe("Security: Realtime SSE & Yjs isolation, revocation, origin/ticket guards", () => {
  test("SSE preferences events never broadcast principalKey to foreign subscribers and isolate Last-Event-ID replay", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sec-prefs-sse-" });
    const ownerSdk = createInkadeClient({ baseUrl });

    const { token: tokenARecord, rawToken: tokenA } = await ownerSdk.tokens.create({
      name: "prefs-agent-a",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: tokenB } = await ownerSdk.tokens.create({
      name: "prefs-agent-b",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const tokenASdk = createInkadeClient({ baseUrl, token: tokenA });
    const [sseOwner, sseA, sseB] = await Promise.all([
      subscribeSseUntil({ baseUrl }),
      subscribeSseUntil({ baseUrl, token: tokenA }),
      subscribeSseUntil({ baseUrl, token: tokenB }),
    ]);

    try {
      await ownerSdk.preferences.update({ tasks: { viewMode: "board" } });
      await sseOwner.waitForEvent(
        (e) => e.type === "entity.changed" && e.payload.entity === "preferences",
        "owner preferences invalidation",
      );

      // Flush both foreign SSE streams deterministically via canary document events
      const canaryA1 = await ownerSdk.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Canary Research 1",
        contentMarkdown: "canary",
      });
      const canaryB1 = await ownerSdk.documents.create({
        spaceId: DEFAULT_SPACE_IDS.daily,
        kind: "article",
        title: "Canary Daily 1",
        contentMarkdown: "canary",
      });
      await Promise.all([
        sseA.waitForEvent((e) => e.documentId === canaryA1.id, "canaryA1 on sseA"),
        sseB.waitForEvent((e) => e.documentId === canaryB1.id, "canaryB1 on sseB"),
      ]);

      const ownerPrefEvents = sseOwner.events.filter(
        (e): e is InkadeEvent<"entity.changed"> =>
          e.type === "entity.changed" && e.payload.entity === "preferences",
      );
      expect(ownerPrefEvents).toHaveLength(1);
      expect(ownerPrefEvents[0]!.payload.entityId).toBeUndefined();

      expect(
        sseA.events.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toBe(false);
      expect(
        sseB.events.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toBe(false);

      // Token A updates its own preferences -> only Token A receives it
      await tokenASdk.preferences.update({ threads: { viewMode: "conflicts" } });
      await sseA.waitForEvent(
        (e) => e.type === "entity.changed" && e.payload.entity === "preferences",
        "tokenA preferences invalidation",
      );

      // Flush owner & tokenB SSE streams deterministically via canary doc in Daily
      const canaryB2 = await ownerSdk.documents.create({
        spaceId: DEFAULT_SPACE_IDS.daily,
        kind: "article",
        title: "Canary Daily 2",
        contentMarkdown: "canary",
      });
      await Promise.all([
        sseOwner.waitForEvent((e) => e.documentId === canaryB2.id, "canaryB2 on sseOwner"),
        sseB.waitForEvent((e) => e.documentId === canaryB2.id, "canaryB2 on sseB"),
      ]);

      const tokenAPrefEvents = sseA.events.filter(
        (e): e is InkadeEvent<"entity.changed"> =>
          e.type === "entity.changed" && e.payload.entity === "preferences",
      );
      expect(tokenAPrefEvents).toHaveLength(1);
      expect(tokenAPrefEvents[0]!.payload.entityId).toBeUndefined();
      expect(
        sseOwner.events.filter((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toHaveLength(1);
      expect(
        sseB.events.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toBe(false);

      // Last-Event-ID replay isolates preferences events per principal
      const missed = instance.sseHub.getEventsSince(0, asWorkspaceId("ws_default"));
      const visibleToB = await instance.sseHub.filterEventsForScope(
        missed,
        asWorkspaceId("ws_default"),
        { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
        { tokenId: "tok_other" as never, userId: null, embedSessionId: null },
      );
      expect(
        visibleToB.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toBe(false);

      // Legacy entityId principalKey is also gated by isEventVisibleToScope
      const legacyEvent: InkadeEvent<"entity.changed"> = {
        seq: 99,
        eventId: asEventId("evt_legacy"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: null,
        actorType: "agent",
        timestamp: new Date().toISOString(),
        type: "entity.changed",
        payload: {
          entity: "preferences",
          action: "updated",
          entityId: `token:${tokenARecord.id}`,
        },
      };
      expect(
        isEventVisibleToScope(
          legacyEvent,
          { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
          [],
          { tokenId: tokenARecord.id, userId: null },
        ),
      ).toBe(true);
      expect(
        isEventVisibleToScope(
          legacyEvent,
          { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
          [],
          { tokenId: null, userId: asUserId("usr_local_owner") },
        ),
      ).toBe(false);
    } finally {
      sseOwner.close();
      sseA.close();
      sseB.close();
    }
  });

  test("Yjs enforces AWARENESS auth, REST/DB token revocation & narrowing, space-move eviction, and zero post-revocation broadcast", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sec-yjs-evict-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const wsBase = baseUrl.replace("http://", "ws://");

    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Yjs Awareness & Broadcast Security",
      contentMarkdown: "# Initial",
    });

    const { token: peerARecord, rawToken: peerAToken } = await adminSdk.tokens.create({
      name: "yjs-peer-a",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: peerBToken } = await adminSdk.tokens.create({
      name: "yjs-peer-b",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: observerToken } = await adminSdk.tokens.create({
      name: "yjs-observer",
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const sdkA = createInkadeClient({ baseUrl, token: peerAToken });
    const sdkB = createInkadeClient({ baseUrl, token: peerBToken });
    const sdkObserver = createInkadeClient({ baseUrl, token: observerToken });

    const [{ ticket: ticketA }, { ticket: ticketB }] = await Promise.all([
      sdkA.realtime.requestSyncTicket(doc.id),
      sdkB.realtime.requestSyncTicket(doc.id),
    ]);
    const wsA = await connectYjsWsClient(`${wsBase}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(ticketA)}`);
    const wsB = await connectYjsWsClient(`${wsBase}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(ticketB)}`);
    const observerClient = new YjsDocumentSyncClient({
      docId: doc.id,
      baseUrl,
      token: observerToken,
      enableIndexedDb: false,
    });
    await observerClient.connect();
    await Promise.all([
      wsA.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2),
      wsB.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2),
      waitForCondition(() => observerClient.synced, { label: "observer synced" }),
    ]);

    const awarenessDoc = new Y.Doc();
    const awareness = new Awareness(awarenessDoc);
    awareness.setLocalState({ user: { name: "Revoked Attacker" } });
    const awarenessPayload = encodeAwarenessUpdate(awareness, [awarenessDoc.clientID]);

    const makeDeltaUpdate = (text: string): Uint8Array => {
      const scratch = new Y.Doc();
      scratch.getText("markdown").insert(0, text);
      const update = Y.encodeStateAsUpdate(scratch);
      scratch.destroy();
      return update;
    };

    try {
      // 1. Revoke Peer A directly in DB -> Peer A sends AWARENESS -> Peer A closes 4001, Peer B receives NO AWARENESS
      await instance.repos.tokenRule.revokeApiToken(asWorkspaceId("ws_default"), peerARecord.id);
      const bCountBefore = wsB.binaryMessages.length;
      wsA.sendFrame(YJS_MSG_AWARENESS, awarenessPayload);
      const closeA = await wsA.closed;
      expect(closeA.code).toBe(4001);

      // Flush room broadcast queue via a legitimate update from Peer B observed by observerClient
      wsB.sendFrame(YJS_MSG_UPDATE, makeDeltaUpdate("CANARY_AFTER_A "));
      await waitForCondition(
        () => observerClient.ydoc.getText("markdown").toJSON().includes("CANARY_AFTER_A "),
        { label: "observer received CANARY_AFTER_A" },
      );
      expect(
        wsB.binaryMessages.slice(bCountBefore).some((m) => m.msgType === YJS_MSG_AWARENESS),
      ).toBe(false);

      // 2. REST token revoke + REST token scope narrowing immediately evict read peers with 4001 and zero post-revocation frames
      const { token: restRevokeRec, rawToken: restRevokeTok } = await adminSdk.tokens.create({
        name: "yjs-rest-revoke",
        scope: {
          permission: "read",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      const { token: restNarrowRec, rawToken: restNarrowTok } = await adminSdk.tokens.create({
        name: "yjs-rest-narrow",
        scope: {
          permission: "read",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      const { ticket: tRevoke } = await createInkadeClient({
        baseUrl,
        token: restRevokeTok,
      }).realtime.requestSyncTicket(doc.id);
      const { ticket: tNarrow } = await createInkadeClient({
        baseUrl,
        token: restNarrowTok,
      }).realtime.requestSyncTicket(doc.id);
      const wsRevoke = await connectYjsWsClient(
        `${wsBase}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(tRevoke)}`,
      );
      const wsNarrow = await connectYjsWsClient(
        `${wsBase}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(tNarrow)}`,
      );
      await Promise.all([
        wsRevoke.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2),
        wsNarrow.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2),
      ]);

      const revokeCountBefore = wsRevoke.binaryMessages.length;
      await adminSdk.tokens.revoke(restRevokeRec.id);
      wsB.sendFrame(YJS_MSG_UPDATE, makeDeltaUpdate("AFTER_REST_REVOKE "));
      const [closeRevoke] = await Promise.all([
        wsRevoke.closed,
        waitForCondition(
          () => observerClient.ydoc.getText("markdown").toJSON().includes("AFTER_REST_REVOKE "),
          { label: "observer received AFTER_REST_REVOKE" },
        ),
      ]);
      expect(closeRevoke.code).toBe(4001);
      expect(wsRevoke.binaryMessages.slice(revokeCountBefore)).toHaveLength(0);

      const narrowCountBefore = wsNarrow.binaryMessages.length;
      await adminSdk.tokens.update(restNarrowRec.id, {
        scope: {
          permission: "read",
          spaceIds: [DEFAULT_SPACE_IDS.inbox],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      wsB.sendFrame(YJS_MSG_UPDATE, makeDeltaUpdate("AFTER_REST_NARROW "));
      const [closeNarrow] = await Promise.all([
        wsNarrow.closed,
        waitForCondition(
          () => observerClient.ydoc.getText("markdown").toJSON().includes("AFTER_REST_NARROW "),
          { label: "observer received AFTER_REST_NARROW" },
        ),
      ]);
      expect(closeNarrow.code).toBe(4001);
      expect(wsNarrow.binaryMessages.slice(narrowCountBefore)).toHaveLength(0);

      // 3. Direct DB scope narrowing (bypassing TokenService) evicts Peer C on next broadcast with ZERO leaked frames
      const { token: peerCRecord, rawToken: peerCToken } = await adminSdk.tokens.create({
        name: "yjs-peer-c",
        scope: {
          permission: "read",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      const { ticket: ticketC } = await createInkadeClient({
        baseUrl,
        token: peerCToken,
      }).realtime.requestSyncTicket(doc.id);
      const wsC = await connectYjsWsClient(
        `${wsBase}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(ticketC)}`,
      );
      await wsC.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2);
      await wsC.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_1);

      await instance.repos.tokenRule.updateApiToken(asWorkspaceId("ws_default"), peerCRecord.id, {
        scope: {
          permission: "read",
          spaceIds: [DEFAULT_SPACE_IDS.inbox],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      const cCountBefore = wsC.binaryMessages.length;
      wsB.sendFrame(YJS_MSG_UPDATE, makeDeltaUpdate("SECRET_AFTER_DB_NARROW "));
      wsB.sendFrame(YJS_MSG_AWARENESS, awarenessPayload);

      const [closeC] = await Promise.all([
        wsC.closed,
        waitForCondition(
          () => observerClient.ydoc.getText("markdown").toJSON().includes("SECRET_AFTER_DB_NARROW "),
          { label: "observer received SECRET_AFTER_DB_NARROW" },
        ),
      ]);
      expect(closeC.code).toBe(4001);
      expect(wsC.binaryMessages.slice(cCountBefore)).toHaveLength(0);

      // 4. Document moved out of authorized space immediately evicts live Peer D with 4001
      const { rawToken: peerDToken } = await adminSdk.tokens.create({
        name: "yjs-peer-d",
        scope: {
          permission: "write",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      const { ticket: ticketD } = await createInkadeClient({
        baseUrl,
        token: peerDToken,
      }).realtime.requestSyncTicket(doc.id);
      const wsD = await connectYjsWsClient(
        `${wsBase}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(ticketD)}`,
      );
      await wsD.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2);

      await adminSdk.documents.update(doc.id, { spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox) });
      const closeD = await wsD.closed;
      expect(closeD.code).toBe(4001);

      // 5. Write peer narrowed out of read+write directly in DB sending UPDATE is evicted (4001) and doc stays unchanged
      const doc2 = await adminSdk.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Yjs Write Eviction",
        contentMarkdown: "# Start",
      });
      const { token: peerERecord, rawToken: peerEToken } = await adminSdk.tokens.create({
        name: "yjs-peer-e",
        scope: {
          permission: "write",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      const { ticket: ticketE } = await createInkadeClient({
        baseUrl,
        token: peerEToken,
      }).realtime.requestSyncTicket(doc2.id);
      const wsE = await connectYjsWsClient(
        `${wsBase}/api/v1/sync/${doc2.id}?ticket=${encodeURIComponent(ticketE)}`,
      );
      await wsE.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2);

      await instance.repos.tokenRule.updateApiToken(asWorkspaceId("ws_default"), peerERecord.id, {
        scope: {
          permission: "write",
          spaceIds: [DEFAULT_SPACE_IDS.inbox],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      wsE.sendFrame(YJS_MSG_UPDATE, makeDeltaUpdate("UNAUTHORIZED_WRITE"));
      const closeE = await wsE.closed;
      expect(closeE.code).toBe(4001);
      const persistedDoc2 = await adminSdk.documents.get(doc2.id);
      expect(persistedDoc2.contentMarkdown).toBe("# Start");

      // Keep sdkObserver reference cleanly used
      expect(sdkObserver).toBeDefined();
    } finally {
      wsB.close();
      await observerClient.disconnect();
      awareness.destroy();
      awarenessDoc.destroy();
    }
  });

  test("Yjs Origin guard (403 CSWSH), single-use ticket replay/mismatch/0ms-expiry (401), ?token= blocked, audit & logger redaction", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-sec-yjs-ticket-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const wsBase = baseUrl.replace("http://", "ws://");

    const docA = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Ticket Guard A",
      contentMarkdown: "A",
    });
    const docB = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Ticket Guard B",
      contentMarkdown: "B",
    });
    const { rawToken: writeToken } = await adminSdk.tokens.create({
      name: "ws-ticket-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const sdk = createInkadeClient({ baseUrl, token: writeToken });
    const issued = await sdk.realtime.requestSyncTicket(docA.id);
    expect(issued.ticket.length).toBeGreaterThan(10);
    expect(Date.parse(issued.expiresAt)).toBeGreaterThan(Date.now());

    // 1. Cross-origin CSWSH & null origin rejected 403
    const evilOriginRes = await fetch(
      `${baseUrl}/api/v1/sync/${docA.id}?ticket=${encodeURIComponent(issued.ticket)}`,
      { headers: { origin: "https://evil.example", upgrade: "websocket" } },
    );
    expect(evilOriginRes.status).toBe(403);

    const nullOriginRes = await fetch(
      `${baseUrl}/api/v1/sync/${docA.id}?ticket=${encodeURIComponent(issued.ticket)}`,
      { headers: { origin: "null", upgrade: "websocket" } },
    );
    expect(nullOriginRes.status).toBe(403);

    // 2. Direct ?token= rejected 401
    const legacyTokenRes = await fetch(
      `${baseUrl}/api/v1/sync/${docA.id}?token=${encodeURIComponent(writeToken)}`,
      { headers: { upgrade: "websocket" } },
    );
    expect(legacyTokenRes.status).toBe(401);

    // 3. First WS upgrade with single-use ticket + allowed localhost origin succeeds
    const ws1 = await connectYjsWsClient(
      `${wsBase}/api/v1/sync/${docA.id}?ticket=${encodeURIComponent(issued.ticket)}`,
      { headers: { origin: "http://localhost:5173" } },
    );
    ws1.close();

    // 4. Replaying the same ticket returns 401
    const replayRes = await fetch(
      `${baseUrl}/api/v1/sync/${docA.id}?ticket=${encodeURIComponent(issued.ticket)}`,
      { headers: { upgrade: "websocket" } },
    );
    expect(replayRes.status).toBe(401);

    // 5. Using a docA ticket against docB returns 401
    const mismatchIssued = await sdk.realtime.requestSyncTicket(docA.id);
    const mismatchRes = await fetch(
      `${baseUrl}/api/v1/sync/${docB.id}?ticket=${encodeURIComponent(mismatchIssued.ticket)}`,
      { headers: { upgrade: "websocket" } },
    );
    expect(mismatchRes.status).toBe(401);

    // 6. Audit record written for allowed WS upgrade
    const logs = await adminSdk.auditLogs.list({ documentId: docA.id, limit: 20 });
    expect(
      logs.some((entry) => entry.action.includes("/api/v1/sync/") && entry.decision === "allowed"),
    ).toBe(true);

    // 7. 0ms deterministic expired ticket via injectable clock (no sleep)
    let fakeNow = 1_700_000_000_000;
    const bundle = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
      await seedDefaultWorkspace(repos);
      const auth = createInkadeAuth({ db: bundle.db });
      const spaceDoc = await repos.document.createDocument(asWorkspaceId("ws_default"), {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Expiry Doc",
        contentMarkdown: "",
        tags: [],
        pinned: false,
      });
      const hub = new YjsSyncHub({
        documentRepo: repos.document,
        yjsStateRepo: repos.yjsState,
        spaceRepo: repos.space,
        tokenRuleRepo: repos.tokenRule,
        principalDeps: {
          tokenRuleRepo: repos.tokenRule,
          auth,
          defaultWorkspaceId: asWorkspaceId("ws_default"),
          localAutoAuth: true,
        },
        syncTicketTtlMs: 30,
        now: () => fakeNow,
      });
      try {
        const { ticket: shortTicket } = await hub.issueSyncTicket(
          makeOwnerPrincipal({ userId: "usr_local_owner" }),
          spaceDoc.id,
        );
        fakeNow += 31;
        const expiredRes = await hub.handleHttpUpgrade(
          new Request(
            `http://127.0.0.1/api/v1/sync/${spaceDoc.id}?ticket=${encodeURIComponent(shortTicket)}`,
            { headers: { upgrade: "websocket" } },
          ),
        );
        expect(expiredRes?.status).toBe(401);
      } finally {
        await hub.close();
      }
    } finally {
      bundle.sqlite.close();
    }

    // 8. Logger redacts req.headers.cookie, authorization, and URL query token/ticket
    const logChunks: string[] = [];
    const sinkStream = new Writable({
      write(chunk: Buffer | Uint8Array | string, _encoding, cb) {
        logChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
        cb();
      },
    });
    const testLogger = createServerLogger({ level: "info", destination: sinkStream });
    testLogger.info(
      {
        url: "ws://127.0.0.1/api/v1/sync/doc_1?token=ink_secret_token&ticket=ytk_secret_ticket&ok=1",
        req: {
          url: "/api/v1/sync/doc_1?ticket=ytk_nested_ticket",
          headers: {
            cookie: "better-auth.session_token=super_secret_cookie",
            authorization: "Bearer ink_secret_bearer",
          },
        },
      },
      "ws audit test",
    );
    const loggedText = logChunks.join("");
    expect(loggedText).not.toContain("ink_secret_token");
    expect(loggedText).not.toContain("ytk_secret_ticket");
    expect(loggedText).not.toContain("ytk_nested_ticket");
    expect(loggedText).not.toContain("super_secret_cookie");
    expect(loggedText).not.toContain("ink_secret_bearer");
    expect(loggedText).toContain("[REDACTED]");
  });

  test("YJS_MSG_SYNC_STEP_1 closes (4001) after direct DB revocation, and periodic revalidation cleans up", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sec-yjs-step1-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const wsBase = baseUrl.replace("http://", "ws://");

    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Step1 Revoke Doc",
      contentMarkdown: "# Initial Content",
    });

    const { token: readTokenRecord, rawToken: readToken } = await adminSdk.tokens.create({
      name: "ws-step1-readonly",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const { ticket } = await createInkadeClient({
      baseUrl,
      token: readToken,
    }).realtime.requestSyncTicket(doc.id);
    const ws = await connectYjsWsClient(
      `${wsBase}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(ticket)}`,
    );
    await ws.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2);

    // Bypass TokenService directly in DB so ws stays open until YJS_MSG_SYNC_STEP_1 triggers re-check
    await instance.repos.tokenRule.revokeApiToken(asWorkspaceId("ws_default"), readTokenRecord.id);
    const countBefore = ws.binaryMessages.length;

    const freshClientDoc = new Y.Doc();
    ws.sendFrame(YJS_MSG_SYNC_STEP_1, Y.encodeStateVector(freshClientDoc));
    const closeEv = await ws.closed;
    expect(closeEv.code).toBe(4001);
    expect(
      ws.binaryMessages.slice(countBefore).filter((m) => m.msgType === YJS_MSG_SYNC_STEP_2),
    ).toHaveLength(0);
    freshClientDoc.destroy();

    // Periodic revalidation fallback on isolated in-memory YjsSyncHub
    const bundle = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
      await seedDefaultWorkspace(repos);
      const auth = createInkadeAuth({ db: bundle.db });
      const pDoc = await repos.document.createDocument(asWorkspaceId("ws_default"), {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Periodic Doc",
        contentMarkdown: "",
        tags: [],
        pinned: false,
      });
      const dbTok = await repos.tokenRule.createApiToken(asWorkspaceId("ws_default"), {
        name: "periodic-peer",
        tokenHash: "hash_periodic_peer",
        tokenPrefix: "ink_periodic",
        scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      });
      const periodicHub = new YjsSyncHub({
        documentRepo: repos.document,
        yjsStateRepo: repos.yjsState,
        spaceRepo: repos.space,
        tokenRuleRepo: repos.tokenRule,
        principalDeps: {
          tokenRuleRepo: repos.tokenRule,
          auth,
          defaultWorkspaceId: asWorkspaceId("ws_default"),
          localAutoAuth: false,
        },
        revalidationIntervalMs: 35,
      });
      try {
        let resolveClose!: (code: number | undefined) => void;
        const closedPromise = new Promise<number | undefined>((resolve) => {
          resolveClose = resolve;
        });
        await periodicHub.connectProgrammaticPeer(
          {
            kind: "token",
            tokenId: dbTok.id,
            tokenName: dbTok.name,
            workspaceId: asWorkspaceId("ws_default"),
            scope: dbTok.scope,
            actorType: "agent",
            actorId: dbTok.id,
          },
          pDoc.id,
          {
            onBinary: () => {},
            onText: () => {},
            onClose: (code) => {
              resolveClose(code);
            },
          },
        );
        await repos.tokenRule.revokeApiToken(asWorkspaceId("ws_default"), dbTok.id);
        const periodicCloseCode = await closedPromise;
        expect(periodicCloseCode).toBe(4001);
      } finally {
        await periodicHub.close();
      }
    } finally {
      bundle.sqlite.close();
    }
  });

  test("YjsDocumentSyncClient works with cookie-authenticated session (no bearer token)", async () => {
    const harness = await startTestServer({
      prefix: "inkade-sec-yjs-cookie-",
      localAutoAuth: false,
    });
    const cookieFetch = createCookieFetch();

    const ownerSdk = createInkadeClient({ baseUrl: harness.baseUrl, fetch: cookieFetch });
    await ownerSdk.bootstrap.setupOwner({
      name: "Cookie Owner",
      email: "cookie-owner@inkade.local",
      password: "inkade-strong-password-2026",
    });

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Cookie Session Sync Doc",
      contentMarkdown: "",
    });

    const client1 = new YjsDocumentSyncClient({
      docId: doc.id,
      baseUrl: harness.baseUrl,
      fetch: cookieFetch,
      enableIndexedDb: false,
    });
    const { rawToken: writerToken } = await ownerSdk.tokens.create({
      name: "cookie-test-writer",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
    });
    const client2 = new YjsDocumentSyncClient({
      docId: doc.id,
      baseUrl: harness.baseUrl,
      token: writerToken,
      enableIndexedDb: false,
    });

    try {
      await client1.connect();
      await client2.connect();
      await waitForCondition(() => client1.synced && client2.synced, { label: "cookie sync ready" });

      client1.ydoc.getText("markdown").insert(0, "CookieSync!");
      await waitForCondition(() => client2.ydoc.getText("markdown").toJSON() === "CookieSync!", {
        label: "cookie update propagated",
      });
    } finally {
      await client1.disconnect();
      await client2.disconnect();
    }
  });

  test("Yjs JSON protocol (sync-step-1, update, read-only FORBIDDEN, malformed JSON/base64) and malformed binary frames return VALIDATION_ERROR cleanly", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-sec-yjs-json-malformed-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const wsBase = baseUrl.replace("http://", "ws://");

    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "JSON & Malformed Frame Doc",
      contentMarkdown: "Initial JSON content",
    });

    const { rawToken: writerToken } = await adminSdk.tokens.create({
      name: "json-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: readerToken } = await adminSdk.tokens.create({
      name: "json-reader",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const writerSdk = createInkadeClient({ baseUrl, token: writerToken });
    const readerSdk = createInkadeClient({ baseUrl, token: readerToken });

    const [{ ticket: writerTicket }, { ticket: readerTicket }, { ticket: binaryTicket }] =
      await Promise.all([
        writerSdk.realtime.requestSyncTicket(doc.id),
        readerSdk.realtime.requestSyncTicket(doc.id),
        writerSdk.realtime.requestSyncTicket(doc.id),
      ]);

    const wsWriter = await connectYjsWsClient(
      `${wsBase}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(writerTicket)}`,
    );
    const wsReader = await connectYjsWsClient(
      `${wsBase}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(readerTicket)}`,
    );
    const wsBinary = await connectYjsWsClient(
      `${wsBase}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(binaryTicket)}`,
    );

    try {
      await Promise.all([
        wsWriter.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2),
        wsReader.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2),
        wsBinary.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2),
      ]);

      // 1. JSON update writes into room Y.Doc, then JSON sync-step-1 returns JSON sync-step-2 containing it
      const seedDoc = new Y.Doc();
      seedDoc.getText("markdown").insert(0, "Seeded JSON content");
      const seedUpdateB64 = Buffer.from(Y.encodeStateAsUpdate(seedDoc)).toString("base64");
      seedDoc.destroy();
      wsWriter.sendJson({ type: "update", updateBase64: seedUpdateB64 });
      await wsBinary.waitForBinary((m) => m.msgType === YJS_MSG_UPDATE);

      wsReader.sendJson({ type: "sync-step-1" });
      await waitForCondition(
        () => wsReader.textMessages.some((t) => t.includes('"type":"sync-step-2"')),
        { label: "reader JSON sync-step-2" },
      );
      const step2Msg = JSON.parse(
        wsReader.textMessages.find((t) => t.includes('"type":"sync-step-2"'))!,
      ) as { readonly type: string; readonly updateBase64: string };
      expect(step2Msg.type).toBe("sync-step-2");
      const readerDoc = new Y.Doc();
      Y.applyUpdate(readerDoc, new Uint8Array(Buffer.from(step2Msg.updateBase64, "base64")));
      expect(readerDoc.getText("markdown").toJSON()).toContain("Seeded JSON content");
      readerDoc.destroy();

      // 2. Read-only peer sending JSON update gets FORBIDDEN error frame
      const forgedDoc = new Y.Doc();
      forgedDoc.getText("markdown").insert(0, "FORGED_JSON ");
      const forgedUpdateB64 = Buffer.from(Y.encodeStateAsUpdate(forgedDoc)).toString("base64");
      forgedDoc.destroy();

      wsReader.sendJson({ type: "update", updateBase64: forgedUpdateB64 });
      const forbiddenErr = await wsReader.waitForError();
      expect(forbiddenErr).toContain("FORBIDDEN");

      // 3. Malformed JSON syntax returns VALIDATION_ERROR
      wsWriter.ws.send("{not-valid-json");
      const badJsonErr = await wsWriter.waitForError();
      expect(badJsonErr).toContain("VALIDATION_ERROR");

      // 4. Malformed base64 in JSON update returns VALIDATION_ERROR (no uncaught exception)
      const errCountAfterBadJson = wsWriter.textMessages.length;
      wsWriter.sendJson({ type: "update", updateBase64: "!!!" });
      await waitForCondition(
        () =>
          wsWriter.textMessages
            .slice(errCountAfterBadJson)
            .some((t) => t.includes("VALIDATION_ERROR")),
        { label: "malformed base64 VALIDATION_ERROR" },
      );

      // 5. Valid base64 carrying corrupt Yjs binary payload triggers Y.applyUpdate catch -> VALIDATION_ERROR
      const errCountAfterBadB64 = wsWriter.textMessages.length;
      wsWriter.sendJson({
        type: "update",
        updateBase64: Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]).toString("base64"),
      });
      await waitForCondition(
        () =>
          wsWriter.textMessages
            .slice(errCountAfterBadB64)
            .some((t) => t.includes("VALIDATION_ERROR")),
        { label: "corrupt Yjs updateBase64 VALIDATION_ERROR" },
      );

      // 6. Malformed binary frames (single byte 0xff & corrupt YJS_MSG_UPDATE) return YJS_MSG_ERROR VALIDATION_ERROR
      wsBinary.ws.send(Uint8Array.from([0xff]));
      const singleByteErr = await wsBinary.waitForError();
      expect(singleByteErr).toContain("VALIDATION_ERROR");

      const binCountBeforeCorrupt = wsBinary.binaryMessages.length;
      wsBinary.sendFrame(YJS_MSG_UPDATE, Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff]));
      await waitForCondition(
        () =>
          wsBinary.binaryMessages
            .slice(binCountBeforeCorrupt)
            .some((m) => new TextDecoder().decode(m.payload).includes("VALIDATION_ERROR")),
        { label: "corrupt binary YJS_MSG_UPDATE VALIDATION_ERROR" },
      );

      // 7. Room stays completely healthy after malformed frames: legitimate JSON update propagates to JSON reader
      const validDoc = new Y.Doc();
      validDoc.getText("markdown").insert(0, "HEALTHY_AFTER_MALFORMED ");
      const validUpdateB64 = Buffer.from(Y.encodeStateAsUpdate(validDoc)).toString("base64");
      validDoc.destroy();

      const readerTextBefore = wsReader.textMessages.length;
      wsWriter.sendJson({ type: "update", updateBase64: validUpdateB64 });
      await waitForCondition(
        () =>
          wsReader.textMessages.slice(readerTextBefore).some((t) => t.includes('"type":"update"')),
        { label: "healthy JSON broadcast after malformed frames" },
      );
      const propagated = JSON.parse(
        wsReader.textMessages.slice(readerTextBefore).find((t) => t.includes('"type":"update"'))!,
      ) as { readonly updateBase64: string };
      const checkDoc = new Y.Doc();
      Y.applyUpdate(checkDoc, new Uint8Array(Buffer.from(propagated.updateBase64, "base64")));
      expect(checkDoc.getText("markdown").toJSON()).toContain("HEALTHY_AFTER_MALFORMED");
      checkDoc.destroy();
    } finally {
      wsWriter.close();
      wsReader.close();
      wsBinary.close();
    }
  });

  test("Yjs immediately evicts peers with 4001 when tagAllowlist tag is removed or document is trashed", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-sec-yjs-tag-trash-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const wsBase = baseUrl.replace("http://", "ws://");

    const taggedDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tagged Sync Doc",
      contentMarkdown: "Public tag body",
      tags: ["public", "team"],
    });
    const trashDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Trashable Sync Doc",
      contentMarkdown: "Will be trashed",
      tags: ["public"],
    });

    const { rawToken: tagScopedToken } = await adminSdk.tokens.create({
      name: "tag-allowlist-reader",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        tagAllowlist: ["public"],
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: tagScopedToken });

    const [{ ticket: tagTicket }, { ticket: trashTicket }] = await Promise.all([
      scopedSdk.realtime.requestSyncTicket(taggedDoc.id),
      scopedSdk.realtime.requestSyncTicket(trashDoc.id),
    ]);

    const wsTag = await connectYjsWsClient(
      `${wsBase}/api/v1/sync/${taggedDoc.id}?ticket=${encodeURIComponent(tagTicket)}`,
    );
    const wsTrash = await connectYjsWsClient(
      `${wsBase}/api/v1/sync/${trashDoc.id}?ticket=${encodeURIComponent(trashTicket)}`,
    );

    try {
      await Promise.all([
        wsTag.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2),
        wsTrash.waitForBinary((m) => m.msgType === YJS_MSG_SYNC_STEP_2),
      ]);

      // 1. Admin removes "public" tag -> peer is immediately evicted with 4001
      await adminSdk.documents.update(taggedDoc.id, { tags: ["internal-only"] });
      const tagClose = await wsTag.closed;
      expect(tagClose.code).toBe(4001);

      // 2. Admin trashes trashDoc -> peer is immediately evicted with 4001
      await adminSdk.documents.trash(trashDoc.id);
      const trashClose = await wsTrash.closed;
      expect(trashClose.code).toBe(4001);
    } finally {
      wsTag.close();
      wsTrash.close();
    }
  });

  test("SSE rejects revoked token on connect (401), closes active stream via onRevoked, and filters Last-Event-ID replay for embed.shell_event & briefing.wakeup", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sec-sse-revoked-replay-" });
    const adminSdk = createInkadeClient({ baseUrl });

    // 1. Revoked token initial connect -> 401
    const { token: revokedRec, rawToken: revokedRaw } = await adminSdk.tokens.create({
      name: "sse-initial-revoked",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    await adminSdk.tokens.revoke(revokedRec.id);
    const initialRevokedRes = await fetch(`${baseUrl}/api/v1/events`, {
      headers: { authorization: `Bearer ${revokedRaw}` },
    });
    expect(initialRevokedRes.status).toBe(401);

    // 2. Active SSE stream closed immediately via onRevoked when token is revoked mid-stream
    const { token: liveRec, rawToken: liveRaw } = await adminSdk.tokens.create({
      name: "sse-midstream-revoke",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const controller = new AbortController();
    const liveRes = await fetch(`${baseUrl}/api/v1/events`, {
      headers: { authorization: `Bearer ${liveRaw}` },
      signal: controller.signal,
    });
    expect(liveRes.status).toBe(200);
    const reader = liveRes.body!.getReader();
    const decoder = new TextDecoder();

    // Wait for ": connected" banner
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    expect(decoder.decode(firstChunk.value)).toContain(": connected");

    // Revoke token mid-stream, then publish an event to trigger dispatch -> onRevoked -> stream.close()
    await adminSdk.tokens.revoke(liveRec.id);
    const postRevokeDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "SECRET_POST_REVOKE_SSE",
      contentMarkdown: "Must never reach revoked SSE subscriber",
    });

    const receivedAfterRevoke: string[] = [];
    await waitForCondition(
      async () => {
        const next = await reader.read();
        if (next.value) {
          receivedAfterRevoke.push(decoder.decode(next.value));
        }
        return next.done;
      },
      { label: "SSE stream closed after token revocation" },
    );
    const tailText = receivedAfterRevoke.join("");
    expect(tailText).not.toContain("SECRET_POST_REVOKE_SSE");
    expect(tailText).not.toContain(postRevokeDoc.id);
    controller.abort();

    // 3. Last-Event-ID replay filters embed.shell_event (by embedSessionId/targetTokenId) and briefing.wakeup (by space)
    const { token: tokARec, rawToken: tokARaw } = await adminSdk.tokens.create({
      name: "sse-replay-a",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { token: tokBRec, rawToken: tokBRaw } = await adminSdk.tokens.create({
      name: "sse-replay-b",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const sdkA = createInkadeClient({ baseUrl, token: tokARaw });
    const sdkB = createInkadeClient({ baseUrl, token: tokBRaw });
    const ticketA = await sdkA.auth.createEmbedTicket();
    const sessionA = await createInkadeClient({ baseUrl }).auth.exchangeEmbedTicket(ticketA.ticket);
    const ticketB = await sdkB.auth.createEmbedTicket();
    const sessionB = await createInkadeClient({ baseUrl }).auth.exchangeEmbedTicket(ticketB.ticket);

    const beforeSeq = instance.sseHub.currentSeq;

    // Publish targeted embed.shell_event for Token A & Session A
    instance.sseHub.publish({
      type: "embed.shell_event",
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: DEFAULT_SPACE_IDS.research,
      actorType: "agent",
      payload: {
        direction: "host_to_inkade",
        embedSessionId: sessionA.embedSessionId!,
        targetTokenId: tokARec.id,
        targetUserId: null,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: { documentId: postRevokeDoc.id },
        },
      },
    });
    // Publish briefing.wakeup in Research (authorized for A, forbidden for B)
    const allSpaces = await instance.repos.space.listSpaces(asWorkspaceId("ws_default"), {
      includeArchived: true,
    });
    const researchScopeSummary = summarizeEffectiveScope(tokARec.scope, allSpaces);
    const inboxScopeSummary = summarizeEffectiveScope(tokBRec.scope, allSpaces);
    instance.sseHub.publish({
      type: "briefing.wakeup",
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: DEFAULT_SPACE_IDS.research,
      actorType: "agent",
      payload: {
        jobId: asBriefingJobId("job_research_replay"),
        runId: asBriefingRunId("run_research_replay"),
        jobName: "Research Replay Briefing",
        batchId: asAuditBatchId("bat_research_replay"),
        bindingId: null,
        prompt: "Summarize research",
        allowedDocumentIds: [],
        contextPackSlugs: [],
        target: {
          mode: "space_article",
          sectionHeading: "Briefing",
          targetSpaceId: DEFAULT_SPACE_IDS.research,
          titleTemplate: "Research Briefing {{date}}",
          tags: [],
        },
        scopeSummary: researchScopeSummary,
      },
    });
    // Publish briefing.wakeup in Inbox (authorized for B, forbidden for A)
    instance.sseHub.publish({
      type: "briefing.wakeup",
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: DEFAULT_SPACE_IDS.inbox,
      actorType: "agent",
      payload: {
        jobId: asBriefingJobId("job_inbox_replay"),
        runId: asBriefingRunId("run_inbox_replay"),
        jobName: "Inbox Replay Briefing",
        batchId: asAuditBatchId("bat_inbox_replay"),
        bindingId: null,
        prompt: "Summarize inbox",
        allowedDocumentIds: [],
        contextPackSlugs: [],
        target: {
          mode: "space_article",
          sectionHeading: "Briefing",
          targetSpaceId: DEFAULT_SPACE_IDS.inbox,
          titleTemplate: "Inbox Briefing {{date}}",
          tags: [],
        },
        scopeSummary: inboxScopeSummary,
      },
    });

    const readReplayedSseEvents = async (
      token: string,
      useQueryParam: boolean,
    ): Promise<InkadeEvent[]> => {
      const abort = new AbortController();
      const url = useQueryParam
        ? `${baseUrl}/api/v1/events?lastEventId=${beforeSeq}`
        : `${baseUrl}/api/v1/events`;
      const res = await fetch(url, {
        headers: {
          authorization: `Bearer ${token}`,
          ...(useQueryParam ? {} : { "last-event-id": String(beforeSeq) }),
        },
        signal: abort.signal,
      });
      expect(res.status).toBe(200);
      const r = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      const events: InkadeEvent[] = [];
      // Publish a workspace canary so we know replay + flush finished deterministically
      const readLoop = (async () => {
        while (true) {
          const chunk = await r.read();
          if (chunk.done) break;
          buf += dec.decode(chunk.value, { stream: true });
          const frames = buf.split("\n\n");
          buf = frames.pop() ?? "";
          for (const frame of frames) {
            const dataLine = frame
              .split("\n")
              .find((line) => line.startsWith("data:"));
            if (dataLine) {
              events.push(JSON.parse(dataLine.slice(5).trim()) as InkadeEvent);
            }
          }
          if (events.some((e) => e.type === "briefing.wakeup")) {
            break;
          }
        }
      })();
      await waitForCondition(() => events.some((e) => e.type === "briefing.wakeup"), {
        label: "replayed SSE briefing.wakeup received",
      });
      abort.abort();
      await readLoop.catch(() => {});
      return events;
    };

    const replayedForA = await readReplayedSseEvents(sessionA.accessToken, false);
    expect(
      replayedForA.some(
        (e) =>
          e.type === "embed.shell_event" &&
          e.payload.embedSessionId === sessionA.embedSessionId,
      ),
    ).toBe(true);
    expect(
      replayedForA.some(
        (e) => e.type === "briefing.wakeup" && e.payload.jobName === "Research Replay Briefing",
      ),
    ).toBe(true);
    expect(
      replayedForA.some(
        (e) => e.type === "briefing.wakeup" && e.payload.jobName === "Inbox Replay Briefing",
      ),
    ).toBe(false);

    const replayedForB = await readReplayedSseEvents(sessionB.accessToken, true);
    expect(replayedForB.some((e) => e.type === "embed.shell_event")).toBe(false);
    expect(
      replayedForB.some(
        (e) => e.type === "briefing.wakeup" && e.payload.jobName === "Inbox Replay Briefing",
      ),
    ).toBe(true);
    expect(
      replayedForB.some(
        (e) => e.type === "briefing.wakeup" && e.payload.jobName === "Research Replay Briefing",
      ),
    ).toBe(false);
    expect(tokBRec.id).not.toBe(tokARec.id);
  });
});
