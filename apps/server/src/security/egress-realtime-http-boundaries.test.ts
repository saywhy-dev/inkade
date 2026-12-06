import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import {
  ADMIN_USER_SCOPE,
  asUserId,
  InkadeError,
} from "@inkade/core";
import { createSqliteDatabase, createSqliteRepositories, DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID, seedDefaultWorkspace } from "@inkade/db";
import { createInkadeApp } from "../app.ts";
import { createInkadeAuth } from "../auth/better-auth.ts";
import { SlidingWindowRateLimiter } from "../lib/rate-limiter.ts";
import { YjsSyncHub } from "../realtime/yjs-sync.ts";
import { SseHub } from "../realtime/sse-hub.ts";
import { buildDownloadHeaders, parseOptionalJsonBody } from "../routes/http-io.ts";
import { validateAiEndpointUrl } from "../services/ai-provider-factory.ts";
import { CalendarService } from "../services/calendar-service.ts";
import { hasScopeAccess } from "../services/scope-guard.ts";

describe("server egress, realtime sync & HTTP boundary hardening", () => {
  const cleanups: Array<() => void | Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  test("calendar-service uses safeFetchExternal: enforces redirect SSRF check and streaming 5MB cap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-w0b-cal-"));
    const bundle = createSqliteDatabase(join(dir, "cal.db"));
    const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(repos);
    cleanups.push(() => {
      bundle.sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const sseHub = new SseHub({ spaceRepo: repos.space });
    const ownerId = asUserId("usr_local_owner");
    const principal = {
      kind: "user" as const,
      userId: ownerId,
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: ADMIN_USER_SCOPE,
      actorType: "human" as const,
      actorId: ownerId,
    };

    const fetchedUrls: string[] = [];
    const dnsLookups: string[] = [];
    const calendar = new CalendarService(
      { calendarRepo: repos.calendar, spaceRepo: repos.space },
      sseHub,
      {
        resolveDns: (host) => {
          dnsLookups.push(host);
          if (host === "evil-internal.example") {
            return Promise.resolve(["127.0.0.1"]);
          }
          return Promise.resolve(["93.184.216.34"]);
        },
        fetchFn: (url) => {
          const target = String(url);
          fetchedUrls.push(target);
          if (target.includes("redirect-ssrf.ics")) {
            return Promise.resolve(
              new Response(null, {
                status: 302,
                headers: { location: "https://evil-internal.example/secret.ics" },
              }),
            );
          }
          if (target.includes("oversize.ics")) {
            // 6 MB chunked stream exceeds 5 MB MAX_ICS_BYTES limit
            const bigChunk = new Uint8Array(6 * 1024 * 1024);
            return Promise.resolve(
              new Response(
                new ReadableStream({
                  start(controller) {
                    controller.enqueue(bigChunk);
                    controller.close();
                  },
                }),
                { status: 200, headers: { "content-type": "text/calendar" } },
              ),
            );
          }
          return Promise.resolve(
            new Response(
              "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nEND:VCALENDAR",
              { status: 200, headers: { "content-type": "text/calendar" } },
            ),
          );
        },
      },
    );

    // 1) Redirect to private-IP host is blocked by safeFetchExternal before fetching target hop
    const redirectSub = await calendar.createSubscription(principal, {
      name: "Redirect SSRF",
      url: "https://calendar.example.com/redirect-ssrf.ics",
    });
    expect(redirectSub.subscription.lastError).toMatch(/blocked IP|SSRF/i);
    expect(dnsLookups).toContain("evil-internal.example");
    expect(fetchedUrls.some((u) => u.includes("evil-internal.example"))).toBe(false);

    // 2) Streaming >5MB response is rejected by readBytesWithLimit
    const bigSub = await calendar.createSubscription(principal, {
      name: "Oversize ICS",
      url: "https://calendar.example.com/oversize.ics",
    });
    expect(bigSub.subscription.lastError).toContain("exceeds maximum allowed size");
  });

  test("validateAiEndpointUrl reuses ssrf-fetch metadata blocklist even with allowPrivateLoopback", async () => {
    const allowedUrl = await validateAiEndpointUrl("http://127.0.0.1:11434/v1", {
      allowPrivateLoopback: true,
      allowLocalForTest: false,
      resolveDns: () => Promise.resolve(["127.0.0.1"]),
    });
    expect(allowedUrl).toBe("http://127.0.0.1:11434/v1");

    for (const blocked of [
      "http://169.254.169.254/latest",
      "http://[::ffff:169.254.169.254]/latest",
      "http://metadata.google.internal/computeMetadata/v1",
      "http://0.0.0.0:11434",
    ]) {
      let thrown: unknown = null;
      try {
        await validateAiEndpointUrl(blocked, {
          allowPrivateLoopback: true,
          allowLocalForTest: false,
          resolveDns: () => Promise.resolve(["169.254.169.254"]),
        });
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(InkadeError);
    }
  });

  test("SlidingWindowRateLimiter bounds maxKeys and prunes expired buckets", () => {
    let nowMs = 1_000;
    const limiter = new SlidingWindowRateLimiter({
      maxRequests: 2,
      windowMs: 500,
      maxKeys: 3,
      pruneIntervalMs: 1_000,
      now: () => nowMs,
      errorCode: "FORBIDDEN",
      message: "Limit reached",
    });

    limiter.consume("k1");
    limiter.consume("k2");
    limiter.consume("k3");
    expect(limiter.size).toBe(3);

    // Adding a 4th key within window evicts oldest key k1 to stay bounded at maxKeys=3
    limiter.consume("k4");
    expect(limiter.size).toBe(3);
    expect(limiter.count("k1")).toBe(0);

    // Rate limit throws configured InkadeError
    limiter.consume("k4");
    expect(() => limiter.consume("k4")).toThrow(InkadeError);

    // Advance past window and pruneInterval -> expired buckets are cleaned automatically
    nowMs += 2_000;
    limiter.consume("k5");
    expect(limiter.size).toBe(1);
    expect(limiter.count("k5")).toBe(1);
  });

  test("hasScopeAccess returns pure boolean and does not swallow DB/unexpected errors", async () => {
    const restrictedScope = {
      permission: "read" as const,
      spaceIds: [DEFAULT_SPACE_IDS.inbox],
      includeDescendants: false,
      denyHardDelete: true,
    };
    expect(
      hasScopeAccess(
        restrictedScope,
        "read",
        { spaceId: DEFAULT_SPACE_IDS.inbox, resourceType: "space" },
        [],
      ),
    ).toBe(true);
    expect(
      hasScopeAccess(
        restrictedScope,
        "read",
        { spaceId: DEFAULT_SPACE_IDS.research, resourceType: "space" },
        [],
      ),
    ).toBe(false);

    // Verify IngestService.listFeeds surfaces unexpected repo/space errors rather than swallowing them
    const { IngestService } = await import("../services/ingest-service.ts");
    const brokenIngest = new IngestService({
      spaceRepo: {
        listSpaces: () => Promise.reject(new Error("SQLITE_CORRUPT: simulated DB failure")),
      } as never,
      ingestRepo: {} as never,
      aiConfigRepo: {} as never,
      attachmentRepo: {} as never,
      documentRepo: {} as never,
      documentService: {} as never,
      outlineService: {} as never,
      attachmentService: {} as never,
      auditService: {} as never,
      sseHub: {} as never,
    });
    const ownerId = asUserId("usr_local_owner");
    let feedErr: unknown = null;
    try {
      await brokenIngest.listFeeds({
        kind: "user",
        userId: ownerId,
        workspaceId: DEFAULT_WORKSPACE_ID,
        scope: restrictedScope,
        actorType: "human",
        actorId: ownerId,
      });
    } catch (err) {
      feedErr = err;
    }
    expect(feedErr).toBeInstanceOf(Error);
    expect((feedErr as Error).message).toContain("SQLITE_CORRUPT");
  });

  test("YjsSyncHub retries flushRoom after transient DB failure and emits VALIDATION_ERROR on malformed WS JSON", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-w0b-yjs-"));
    const bundle = createSqliteDatabase(join(dir, "yjs.db"));
    const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(repos);
    const auth = createInkadeAuth({ db: bundle.db });

    const doc = await repos.document.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Yjs Retry & Validation Doc",
      contentMarkdown: "",
      tags: [],
      pinned: false,
    });

    let failFirstPersist = true;
    let persistAttempts = 0;
    let persistedCount = 0;
    const errorLogs: unknown[] = [];

    const flakeyYjsRepo = {
      ...repos.yjsState,
      getDocumentYjsState: (wsId: string, docId: string) =>
        repos.yjsState.getDocumentYjsState(wsId, docId),
      upsertDocumentYjsState: async (wsId: string, docId: string, stateBase64: string) => {
        persistAttempts++;
        if (failFirstPersist) {
          failFirstPersist = false;
          throw new Error("SQLITE_BUSY: transient write failure");
        }
        persistedCount++;
        await repos.yjsState.upsertDocumentYjsState(wsId, docId, stateBase64);
      },
    };

    const yjsHub = new YjsSyncHub({
      documentRepo: repos.document,
      yjsStateRepo: flakeyYjsRepo,
      spaceRepo: repos.space,
      tokenRuleRepo: repos.tokenRule,
      principalDeps: {
        tokenRuleRepo: repos.tokenRule,
        auth,
        defaultWorkspaceId: DEFAULT_WORKSPACE_ID,
        localAutoAuth: true,
      },
      logger: {
        error: (...args: unknown[]) => errorLogs.push(args),
        warn: () => {},
        info: () => {},
        debug: () => {},
      } as never,
      persistDebounceMs: 25,
      persistMaxWaitMs: 60,
    });

    cleanups.push(async () => {
      await yjsHub.close();
      bundle.sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const ownerId = asUserId("usr_local_owner");
    const ownerPrincipal = {
      kind: "user" as const,
      userId: ownerId,
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: ADMIN_USER_SCOPE,
      actorType: "human" as const,
      actorId: ownerId,
    };

    const receivedTexts: string[] = [];
    const peer = await yjsHub.connectProgrammaticPeer(ownerPrincipal, doc.id, {
      onBinary: () => {},
      onText: (t) => receivedTexts.push(t),
    });

    // 1) Malformed JSON and schema-invalid JSON return VALIDATION_ERROR without throwing
    await peer.send("{not-valid-json");
    await peer.send(JSON.stringify({ type: "update" })); // missing required updateBase64
    await peer.send(JSON.stringify({ type: "unknown-frame", payload: 123 }));

    expect(receivedTexts).toHaveLength(3);
    for (const raw of receivedTexts) {
      const parsed = JSON.parse(raw) as { type: string; code: string };
      expect(parsed.type).toBe("error");
      expect(parsed.code).toBe("VALIDATION_ERROR");
    }

    // 2) Valid update triggers flushRoom -> fails once, logs error, reschedules retry, and succeeds
    const clientDoc = new Y.Doc();
    clientDoc.getText("markdown").insert(0, "RETRY_PERSIST_OK");
    const updateB64 = Buffer.from(Y.encodeStateAsUpdate(clientDoc)).toString("base64");
    clientDoc.destroy();

    await peer.send(JSON.stringify({ type: "update", updateBase64: updateB64 }));

    const deadline = Date.now() + 2000;
    while (persistedCount === 0 && Date.now() < deadline) {
      await Bun.sleep(20);
    }

    expect(persistAttempts).toBeGreaterThanOrEqual(2);
    expect(persistedCount).toBe(1);
    expect(errorLogs.length).toBeGreaterThanOrEqual(1);

    const saved = await repos.yjsState.getDocumentYjsState(DEFAULT_WORKSPACE_ID, doc.id);
    expect(saved).toBeTruthy();
    const verifyDoc = new Y.Doc();
    Y.applyUpdate(verifyDoc, Buffer.from(saved!, "base64"));
    expect(verifyDoc.getText("markdown").toJSON()).toBe("RETRY_PERSIST_OK");
    verifyDoc.destroy();
  });

  test("ensurePeerCanWrite does not perform a second DB read query on write rejection for read-only peer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-w0b-ro-"));
    const bundle = createSqliteDatabase(join(dir, "ro.db"));
    const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(repos);
    const auth = createInkadeAuth({ db: bundle.db });

    const doc = await repos.document.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Readonly Peer Doc",
      contentMarkdown: "",
      tags: [],
      pinned: false,
    });

    const token = await repos.tokenRule.createApiToken(DEFAULT_WORKSPACE_ID, {
      name: "readonly-yjs-peer",
      tokenHash: "hash_ro_peer_test",
      tokenPrefix: "ink_ro",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    let getDocCalls = 0;
    const countedDocRepo = {
      ...repos.document,
      getDocumentById: async (wsId: typeof DEFAULT_WORKSPACE_ID, docId: typeof doc.id) => {
        getDocCalls++;
        return repos.document.getDocumentById(wsId, docId);
      },
    };

    const yjsHub = new YjsSyncHub({
      documentRepo: countedDocRepo,
      yjsStateRepo: repos.yjsState,
      spaceRepo: repos.space,
      tokenRuleRepo: repos.tokenRule,
      principalDeps: {
        tokenRuleRepo: repos.tokenRule,
        auth,
        defaultWorkspaceId: DEFAULT_WORKSPACE_ID,
        localAutoAuth: false,
      },
    });

    cleanups.push(async () => {
      await yjsHub.close();
      bundle.sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const texts: string[] = [];
    const peer = await yjsHub.connectProgrammaticPeer(
      {
        kind: "token",
        tokenId: token.id,
        tokenName: token.name,
        workspaceId: DEFAULT_WORKSPACE_ID,
        scope: token.scope,
        actorType: "agent",
        actorId: token.id,
      },
      doc.id,
      {
        onBinary: () => {},
        onText: (t) => texts.push(t),
      },
    );

    const callsAfterConnect = getDocCalls;
    // connectProgrammaticPeer + handlePeerOpen should issue 2 authz checks (not 3)
    expect(callsAfterConnect).toBe(2);

    const clientDoc = new Y.Doc();
    clientDoc.getText("markdown").insert(0, "FORBIDDEN_WRITE");
    const updateB64 = Buffer.from(Y.encodeStateAsUpdate(clientDoc)).toString("base64");
    clientDoc.destroy();

    await peer.send(JSON.stringify({ type: "update", updateBase64: updateB64 }));

    // Write rejection reuses in-memory scope/doc: exactly 1 DB getDocumentById call (not 2)
    expect(getDocCalls - callsAfterConnect).toBe(1);
    expect(texts).toHaveLength(1);
    const errFrame = JSON.parse(texts[0]!) as { type: string; code: string };
    expect(errFrame.type).toBe("error");
    expect(errFrame.code).toBe("FORBIDDEN");
  });

  test("buildDownloadHeaders strips CR/LF injection chars and encodes UTF-8 filename per RFC 5987", () => {
    const headers = buildDownloadHeaders({
      filename: '中文报告\r\nX-Injected: evil"\x00.pdf',
      mimeType: "application/pdf\r\nX-Bad: 1",
      byteLength: 42,
      disposition: "attachment",
      fallbackFilename: "fallback.pdf",
    });

    expect(headers["content-type"]).toBe("application/pdfX-Bad: 1");
    expect(headers["content-length"]).toBe("42");
    const cd = headers["content-disposition"]!;
    expect(cd).not.toMatch(/[\r\n\x00]/);
    expect(cd).toContain('attachment; filename="__');
    expect(cd).toContain("filename*=UTF-8''");
    expect(cd).toContain(encodeURIComponent("中文报告X-Injected: evil.pdf"));
  });

  test("parseOptionalJsonBody distinguishes empty body from malformed JSON", async () => {
    expect(await parseOptionalJsonBody({ text: () => Promise.resolve("   ") })).toEqual({});
    let thrown: unknown = null;
    try {
      await parseOptionalJsonBody({ text: () => Promise.resolve("{bad json") });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(InkadeError);
  });

  test("explicit yjsHub injection works without WeakMap and /embed/command enforces underlying token revocation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-w0b-app-"));
    const instance = createInkadeApp({
      dbPath: join(dir, "app.db"),
      dataDir: dir,
      localAutoAuth: false,
      skipSeed: false,
    });
    cleanups.push(() => {
      instance.close();
      rmSync(dir, { recursive: true, force: true });
    });

    await instance.ready;

    // 1) Confirm WeakMap global bindings are completely removed from yjs-sync module
    const yjsModule = await import("../realtime/yjs-sync.ts");
    expect("bindYjsSyncHub" in yjsModule).toBe(false);
    expect("resolveYjsSyncHub" in yjsModule).toBe(false);

    const ownerId = asUserId("usr_local_owner");
    const adminPrincipal = {
      kind: "user" as const,
      userId: ownerId,
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: ADMIN_USER_SCOPE,
      actorType: "human" as const,
      actorId: ownerId,
    };

    const doc = await instance.services.document.createDocument(adminPrincipal, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Explicit YjsHub Doc",
      contentMarkdown: "# Hi",
    });

    const { token, rawToken } = await instance.services.token.createToken(adminPrincipal, {
      name: "embed-revoke-probe",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    // 2) Explicit yjsHub issues sync ticket via REST route
    const ticketRes = await instance.app.request(`/api/v1/sync/${doc.id}/ticket`, {
      method: "POST",
      headers: { authorization: `Bearer ${rawToken}` },
    });
    expect(ticketRes.status).toBe(201);

    // 3) Create embed session, then revoke underlying token -> POST /embed/command must return 401
    const embedTicketRes = await instance.app.request("/api/v1/auth/embed-ticket", {
      method: "POST",
      headers: { authorization: `Bearer ${rawToken}` },
    });
    expect(embedTicketRes.status).toBe(201);
    const { ticket } = (await embedTicketRes.json()) as { ticket: string };

    const exchangeRes = await instance.app.request("/api/v1/auth/embed-ticket/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
    expect(exchangeRes.status).toBe(200);
    const { embedSessionId } = (await exchangeRes.json()) as { embedSessionId: string };

    await instance.services.token.revokeToken(adminPrincipal, token.id);

    const revokedCmdRes = await instance.app.request("/api/v1/embed/command", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedSessionId,
        message: {
          protocol: "inkade.embed.v1",
          type: "host.goto_anchor",
          payload: { documentId: doc.id },
        },
      }),
    });
    expect(revokedCmdRes.status).toBe(401);

    // 4) Malformed JSON on POST /audit/batches/:batchId/rollback returns 400 VALIDATION_ERROR
    const badBatchRes = await instance.app.request("/api/v1/audit/batches/bat_123/rollback", {
      method: "POST",
      headers: {
        authorization: `Bearer ${rawToken}`,
        "content-type": "application/json",
      },
      body: "{bad-json",
    });
    // Note rawToken was revoked above; create a quick active admin token or check 401 vs 400
    expect(badBatchRes.status).toBe(401);

    const { rawToken: adminTok } = await instance.services.token.createToken(adminPrincipal, {
      name: "admin-batch-probe",
      scope: ADMIN_USER_SCOPE,
    });
    const badBatchAdminRes = await instance.app.request("/api/v1/audit/batches/bat_123/rollback", {
      method: "POST",
      headers: {
        authorization: `Bearer ${adminTok}`,
        "content-type": "application/json",
      },
      body: "{bad-json",
    });
    expect(badBatchAdminRes.status).toBe(400);
    const badBatchJson = (await badBatchAdminRes.json()) as { error: { code: string } };
    expect(badBatchJson.error.code).toBe("VALIDATION_ERROR");
  });
});
