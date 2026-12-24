import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asDocumentId,
  computeScopeHash,
  createClientDeterministicId,
  ID_PREFIXES,
  LEGACY_WIRE_PROTOCOL_VERSION,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type TokenScope,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
import { createInkadeApp, type InkadeAppInstance } from "../../app.ts";

describe("HTTP /api/v1/sync/* end-to-end protocol integration (SDK <-> Server)", () => {
  const tempDirs: string[] = [];
  const apps: InkadeAppInstance[] = [];

  afterEach(() => {
    while (apps.length > 0) {
      apps.pop()?.close();
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function startInProcessApp() {
    const dir = mkdtempSync(join(tmpdir(), "inkade-sync-http-"));
    tempDirs.push(dir);
    const instance = createInkadeApp({
      dbPath: join(dir, "inkade.db"),
      dataDir: dir,
      localAutoAuth: true,
    });
    apps.push(instance);
    const client = createInkadeClient({
      baseUrl: "http://inkade.test",
      fetch: (input: string | URL | Request, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        return instance.fetch(req);
      },
    });
    return { instance, client };
  }

  test("HTTP /api/v1/sync/* push, pull bootstrap/delta/CVR, checksums, and oversize blob chunks work end-to-end", async () => {
    const { instance, client } = startInProcessApp();
    await instance.ready;

    // 1. /whoami returns stable serverInstanceId
    const whoami = await client.auth.whoami();
    expect(whoami.serverInstanceId).toBeTruthy();

    // 2. Push deterministic Space + Document via SDK client.sync.push
    const spaceId = createClientDeterministicId(ID_PREFIXES.space);
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const pushRes = await client.sync.push({
      clientId: "cli_http_test",
      mutations: [
        {
          mutationId: "mut_space_1",
          clientId: "cli_http_test",
          clientSeq: 1,
          partitionKey: "topo:spaces",
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "space",
            entityId: spaceId,
            payload: { name: "Offline Notes" },
          },
        },
        {
          mutationId: "mut_doc_1",
          clientId: "cli_http_test",
          clientSeq: 2,
          partitionKey: `doc:${docId}`,
          dependsOn: ["mut_space_1"],
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: {
              spaceId,
              kind: "article",
              title: "Flight Draft",
              contentMarkdown: "# Section 1\nHello\n\n# Section 2\nWorld",
              tags: ["offline"],
              pinned: false,
            },
          },
        },
      ],
    });
    expect(pushRes.results).toHaveLength(2);
    expect(pushRes.results[0]?.status).toBe("applied");
    expect(pushRes.results[1]?.status).toBe("applied");

    // 3. Upload >400KB document markdown via chunked /api/v1/sync/blobs/:sha256/chunks/:index
    const hugeBody = `${"# Large Clip\n\n"}${"x".repeat(450 * 1024)}`;
    const hugeBytes = new TextEncoder().encode(hugeBody);
    const hugeSha = sha256Hex(hugeBytes);
    const chunk0 = hugeBytes.slice(0, SYNC_BLOB_CHUNK_MAX_BYTES);
    const chunk1 = hugeBytes.slice(SYNC_BLOB_CHUNK_MAX_BYTES);

    const up0 = await client.sync.uploadBlobChunk(hugeSha, 0, 2, chunk0);
    expect(up0.complete).toBe(false);
    const up1 = await client.sync.uploadBlobChunk(hugeSha, 1, 2, chunk1);
    expect(up1.complete).toBe(true);

    const hugeDocId = createClientDeterministicId(ID_PREFIXES.document);
    const hugePush = await client.sync.push({
      clientId: "cli_http_test",
      mutations: [
        {
          mutationId: "mut_huge_doc",
          clientId: "cli_http_test",
          clientSeq: 3,
          partitionKey: `doc:${hugeDocId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: hugeDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Huge Document",
              contentBlobSha256: hugeSha,
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });
    expect(hugePush.results[0]?.status).toBe("applied");

    // 4. Pull bootstrap_full returns oversize pointer for hugeDocId, then getOversizeEntity fetches full content
    const allEntries = [];
    let cursor: string | null | undefined = undefined;
    let lastEpoch = "";
    let serverSeq = 0;
    do {
      const page = await client.sync.pull({
        clientId: "cli_puller",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "bootstrap_full",
        lastSyncSeq: 0,
        cursor: cursor ?? undefined,
      });
      allEntries.push(...page.entries);
      cursor = page.hasMore ? page.nextCursor : null;
      lastEpoch = page.syncEpoch;
      serverSeq = page.serverCurrentSeq;
    } while (cursor);

    const oversizeEntry = allEntries.find(
      (e) => e.entityType === "document" && e.entityId === hugeDocId,
    );
    expect(oversizeEntry?.op).toBe("put");
    if (oversizeEntry?.op === "put") {
      expect(oversizeEntry.oversize).toBe(true);
    }

    const fetchedOversize = await client.sync.getOversizeEntity("document", hugeDocId);
    expect((fetchedOversize.data as { contentMarkdown: string }).contentMarkdown).toBe(hugeBody);

    // 5. Checksums match when seq is up-to-date
    const checksumRes = await client.sync.checksums({
      clientId: "cli_puller",
      clientSyncSeq: serverSeq,
      syncEpoch: lastEpoch,
    });
    expect(checksumRes.stale).toBe(false);
    expect(checksumRes.buckets.length).toBeGreaterThan(0);
  });

  test("computeScopeHash distinguishes spaceIds, tagAllowlist, and allowedEntityTypes across wildcard and distinct sets", async () => {
    const { instance } = startInProcessApp();
    await instance.ready;
    const adminClient = createInkadeClient({
      baseUrl: "http://inkade.test",
      fetch: (input: string | URL | Request, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        return instance.fetch(req);
      },
    });

    const baseScope: TokenScope = {
      permission: "read",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    };
    const spaceResearchScope: TokenScope = {
      ...baseScope,
      spaceIds: [DEFAULT_SPACE_IDS.research],
    };
    const spaceInboxScope: TokenScope = {
      ...baseScope,
      spaceIds: [DEFAULT_SPACE_IDS.inbox],
    };
    const tagAlphaScope: TokenScope = {
      ...baseScope,
      tagAllowlist: ["alpha"],
    };
    const tagBetaScope: TokenScope = {
      ...baseScope,
      tagAllowlist: ["beta"],
    };
    const entityDocScope: TokenScope = {
      ...baseScope,
      allowedEntityTypes: ["document"],
    };
    const entityTaskScope: TokenScope = {
      ...baseScope,
      allowedEntityTypes: ["task"],
    };

    expect(computeScopeHash(baseScope)).not.toBe(computeScopeHash(spaceResearchScope));
    expect(computeScopeHash(spaceResearchScope)).not.toBe(computeScopeHash(spaceInboxScope));
    expect(computeScopeHash(baseScope)).not.toBe(computeScopeHash(tagAlphaScope));
    expect(computeScopeHash(tagAlphaScope)).not.toBe(computeScopeHash(tagBetaScope));
    expect(computeScopeHash(baseScope)).not.toBe(computeScopeHash(entityDocScope));
    expect(computeScopeHash(entityDocScope)).not.toBe(computeScopeHash(entityTaskScope));

    const [{ rawToken: tokA }, { rawToken: tokB }] = await Promise.all([
      adminClient.tokens.create({ name: "scope-hash-a", scope: spaceResearchScope }),
      adminClient.tokens.create({ name: "scope-hash-b", scope: spaceInboxScope }),
    ]);

    const makePullClient = (token: string) =>
      createInkadeClient({
        baseUrl: "http://inkade.test",
        token,
        fetch: (input: string | URL | Request, init?: RequestInit) => {
          const req = input instanceof Request ? input : new Request(input, init);
          return instance.fetch(req);
        },
      });

    const [pullA, pullB] = await Promise.all([
      makePullClient(tokA).sync.pull({
        clientId: "cli_scope_a",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "delta",
        lastSyncSeq: 0,
      }),
      makePullClient(tokB).sync.pull({
        clientId: "cli_scope_b",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "delta",
        lastSyncSeq: 0,
      }),
    ]);

    expect(pullA.scopeHash).toBe(computeScopeHash(spaceResearchScope));
    expect(pullB.scopeHash).toBe(computeScopeHash(spaceInboxScope));
    expect(pullA.scopeHash).not.toBe(pullB.scopeHash);
  });

  test("HTTP /api/v1/sync/push enforces the 16-char deterministic suffix floor for document.create", async () => {
    const { instance, client } = startInProcessApp();
    await instance.ready;

    const exact16Id = asDocumentId("doc_0123456789abcdef");
    const short15Id = asDocumentId("doc_0123456789abcde");
    const now = new Date().toISOString();

    const res = await client.sync.push({
      clientId: "cli_det_id_boundary",
      mutations: [
        {
          mutationId: "mut_det_exact_16",
          clientId: "cli_det_id_boundary",
          clientSeq: 1,
          partitionKey: `doc:${exact16Id}`,
          createdAt: now,
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: exact16Id,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.inbox,
              kind: "clip",
              title: "Exact 16-char suffix",
              contentMarkdown: "Valid deterministic ID boundary",
              tags: [],
              pinned: false,
            },
          },
        },
        {
          mutationId: "mut_det_short_15",
          clientId: "cli_det_id_boundary",
          clientSeq: 2,
          partitionKey: `doc:${short15Id}`,
          createdAt: now,
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: short15Id,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.inbox,
              kind: "clip",
              title: "Short 15-char suffix",
              contentMarkdown: "Rejected deterministic ID boundary",
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });

    expect(res.results).toHaveLength(2);
    expect(res.results[0]).toMatchObject({
      mutationId: "mut_det_exact_16",
      status: "applied",
    });
    expect(res.results[1]).toMatchObject({
      mutationId: "mut_det_short_15",
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
    });
  });

  test("chunk count endpoints are inclusive and malformed counts fail before reading bytes", async () => {
    const { instance } = startInProcessApp();
    await instance.ready;
    const put = (text: string, count: string) => instance.app.request(
      `http://inkade.test/api/v1/sync/blobs/${sha256Hex(text)}/chunks/0?totalChunks=${count}`,
      { method: "POST", body: text, headers: { "content-type": "application/octet-stream" } },
    );
    expect((await put("one", "1")).status).toBe(201);
    const upper = await put("first", "4096");
    expect(upper.status).toBe(200);
    expect(await upper.json()).toMatchObject({ complete: false, totalChunks: 4096, receivedChunks: 1 });
    for (const count of ["0", "4097", "invalid"]) {
      const rejection = await put("x".repeat(SYNC_BLOB_CHUNK_MAX_BYTES + 1), count);
      expect(rejection.status).toBe(400);
      expect(await rejection.json()).toMatchObject({
        error: { code: "VALIDATION_ERROR", message: "Invalid totalChunks parameter" },
      });
    }
  });

  test("oversized sync blob Content-Length is rejected with Connection: close", async () => {
    const { instance } = startInProcessApp();
    await instance.ready;

    const res = await instance.app.request(
      `http://inkade.test/api/v1/sync/blobs/${`f`.repeat(64)}/chunks/0?totalChunks=1`,
      {
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(SYNC_BLOB_CHUNK_MAX_BYTES + 1),
        },
      },
    );

    expect(res.status).toBe(413);
    expect(res.headers.get("connection")?.toLowerCase()).toBe("close");
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(body.error.message).toContain("exceeds maximum");
  });

  test("SyncEngine unifies oversize document baseContentSha256 to Markdown SHA-256 across pull and prose.patch push", async () => {
    const { instance, client } = startInProcessApp();
    await instance.ready;

    const hugeBody = `${"# Oversize Sync Body\n\n"}${"a".repeat(450 * 1024)}`;
    const hugeSha = sha256Hex(hugeBody);
    const hugeBytes = new TextEncoder().encode(hugeBody);
    const chunk0 = hugeBytes.slice(0, SYNC_BLOB_CHUNK_MAX_BYTES);
    const chunk1 = hugeBytes.slice(SYNC_BLOB_CHUNK_MAX_BYTES);
    await client.sync.uploadBlobChunk(hugeSha, 0, 2, chunk0);
    await client.sync.uploadBlobChunk(hugeSha, 1, 2, chunk1);

    const hugeDocId = createClientDeterministicId(ID_PREFIXES.document);
    const seedRes = await client.sync.push({
      clientId: "cli_seed_oversize",
      mutations: [
        {
          mutationId: "mut_seed_oversize",
          clientId: "cli_seed_oversize",
          clientSeq: 1,
          partitionKey: `doc:${hugeDocId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: hugeDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Oversize Note",
              contentBlobSha256: hugeSha,
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });
    expect(seedRes.results[0]?.status).toBe("applied");

    const replicaStore = new MemoryReplicaStore("test_oversize_pull_push");
    const outboxStore = new MemoryOutboxStore("test_oversize_pull_push");
    const engine = new SyncEngine({
      namespace: "test_oversize_pull_push",
      clientId: "cli_oversize_worker",
      replicaStore,
      outboxStore,
      transport: createSdkSyncTransport(client),
      fallbackPullIntervalMs: 60_000,
    });

    await engine.start();
    try {
      await engine.syncNow();
      const stored = await replicaStore.getEntity<{ contentMarkdown: string }>("document", hugeDocId);
      expect(stored?.oversize).toBe(true);
      expect(stored?.contentSha256).toBe(hugeSha);

      const updatedHugeBody = `${"# Oversize Sync Body Edited\n\n"}${"b".repeat(450 * 1024)}`;
      engine.enqueueDraftContent({
        documentId: hugeDocId,
        baseVersion: stored!.version ?? 1,
        contentMarkdown: updatedHugeBody,
      });
      await engine.syncNow();

      const state = engine.getState();
      expect(state.pendingCount).toBe(0);
      expect(state.conflictCount).toBe(0);
      expect(state.deadLetterCount).toBe(0);

      const live = await client.documents.get(hugeDocId);
      expect(live.contentMarkdown).toBe(updatedHugeBody);
      expect(live.version).toBe(2);
    } finally {
      await engine.stop();
    }
  });

  test("GET /documents/:id/revisions paginates and /revisions/diff falls back to live doc when doc.version has no revision row", async () => {
    const { instance, client } = startInProcessApp();
    await instance.ready;

    const created = await client.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Metadata Version Gap Doc",
      contentMarkdown: "# Heading\n\nBody v1.",
      tags: [],
    });
    const v2 = await client.documents.update(created.id, {
      contentMarkdown: "# Heading\n\nBody v2.",
      expectedVersion: 1,
    });
    expect(v2.version).toBe(2);

    // Metadata-only update bumps version to 3 without creating a v3 row in document_revisions
    const v3 = await client.documents.update(created.id, {
      tags: ["meta-only"],
      expectedVersion: 2,
    });
    expect(v3.version).toBe(3);

    const page1 = await client.documents.listRevisionsPage(created.id, { limit: 1 });
    const page2 = await client.documents.listRevisionsPage(created.id, {
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page1.revisions).toHaveLength(1);
    expect(page1.revisions[0]?.version).toBe(2);
    expect(page1.hasMore).toBe(true);
    expect(page2.revisions).toHaveLength(1);
    expect(page2.revisions[0]?.version).toBe(1);
    expect(page2.hasMore).toBe(false);

    const diffForward = await client.documents.getRevisionDiff(created.id, 1, 3);
    expect(diffForward.fromVersion).toBe(1);
    expect(diffForward.toVersion).toBe(3);
    expect(diffForward.diff.additions).toBeGreaterThan(0);

    const diffReverse = await client.documents.getRevisionDiff(created.id, 3, 1);
    expect(diffReverse.fromVersion).toBe(3);
    expect(diffReverse.toVersion).toBe(1);
    expect(diffReverse.diff.deletions).toBeGreaterThan(0);
  });

  test("POST /api/v1/sync/{pull,checksums,push} honor contract defaults, manual cooldown bypass, and boundary validation", async () => {
    const { instance, client } = startInProcessApp();
    await instance.ready;

    // Pull with defaulted protocol bounds, mode, and lastSyncSeq works via SDK and raw HTTP.
    const pulled = await client.sync.pull({ clientId: "cli_sync_defaults" });
    expect(pulled.protocolVersion).toBe(SYNC_WIRE_PROTOCOL_VERSION);
    expect(pulled.appliedSeq).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(pulled.entries)).toBe(true);

    const rawPullRes = await instance.app.request("http://inkade.test/api/v1/sync/pull", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "cli_sync_defaults_raw" }),
    });
    expect(rawPullRes.status).toBe(200);

    // Automatic checksum scan activates per-client auto cooldown, while `manual: true` uses the separate manual bucket.
    const autoCheck = await client.sync.checksums({
      clientId: "cli_manual_checksum",
      clientSyncSeq: pulled.serverCurrentSeq,
      syncEpoch: pulled.syncEpoch,
    });
    expect(autoCheck.stale).toBe(false);

    const autoCooldownRes = await instance.app.request("http://inkade.test/api/v1/sync/checksums", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "cli_manual_checksum",
        clientSyncSeq: pulled.serverCurrentSeq,
        syncEpoch: pulled.syncEpoch,
      }),
    });
    expect(autoCooldownRes.status).toBe(429);

    const manualCheck = await client.sync.checksums({
      clientId: "cli_manual_checksum",
      clientSyncSeq: pulled.serverCurrentSeq,
      syncEpoch: pulled.syncEpoch,
      manual: true,
    });
    expect(manualCheck.stale).toBe(false);

    // Invalid boundary inputs fail closed with 400 VALIDATION_ERROR.
    const badChecksumsRes = await instance.app.request("http://inkade.test/api/v1/sync/checksums", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "cli_manual_checksum",
        clientSyncSeq: 0,
        syncEpoch: pulled.syncEpoch,
        manual: "yes",
      }),
    });
    expect(badChecksumsRes.status).toBe(400);
    expect(((await badChecksumsRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );

    const badPullRes = await instance.app.request("http://inkade.test/api/v1/sync/pull", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "cli_sync_defaults", mode: "invalid_mode" }),
    });
    expect(badPullRes.status).toBe(400);
    expect(((await badPullRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );

    const badPushRes = await instance.app.request("http://inkade.test/api/v1/sync/push", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "cli_sync_defaults", mutations: "not_an_array" }),
    });
    expect(badPushRes.status).toBe(400);
    expect(((await badPushRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
  });

  test("POST /api/v1/sync/blobs and /push normalize mixed-case SHA-256 digests end-to-end", async () => {
    const { instance, client } = startInProcessApp();
    await instance.ready;

    const body = `# Mixed Case HTTP Upload\n${"m".repeat(128)}`;
    const lowerSha = sha256Hex(body);
    const mixedSha = lowerSha.slice(0, 32).toUpperCase() + lowerSha.slice(32);
    const upperSha = lowerSha.toUpperCase();
    const bytes = new TextEncoder().encode(body);
    const split = Math.floor(bytes.byteLength / 2);

    const chunk0Res = await instance.app.request(
      `http://inkade.test/api/v1/sync/blobs/${mixedSha}/chunks/0?totalChunks=2`,
      {
        method: "POST",
        body: bytes.slice(0, split),
        headers: { "content-type": "application/octet-stream" },
      },
    );
    expect(chunk0Res.status).toBe(200);
    expect(await chunk0Res.json()).toMatchObject({ sha256: lowerSha, complete: false });

    const chunk1Res = await instance.app.request(
      `http://inkade.test/api/v1/sync/blobs/${upperSha}/chunks/1?totalChunks=2`,
      {
        method: "POST",
        body: bytes.slice(split),
        headers: { "content-type": "application/octet-stream" },
      },
    );
    expect(chunk1Res.status).toBe(201);
    expect(await chunk1Res.json()).toMatchObject({ sha256: lowerSha, complete: true });

    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const pushRes = await client.sync.push({
      clientId: "cli_mixed_http",
      mutations: [
        {
          mutationId: "mut_mixed_http_doc",
          clientId: "cli_mixed_http",
          clientSeq: 1,
          partitionKey: `doc:${docId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Mixed Case HTTP Doc",
              contentBlobSha256: mixedSha,
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });
    expect(pushRes.results[0]?.status).toBe("applied");

    const saved = await client.documents.get(docId);
    expect(saved.contentMarkdown).toBe(body);
  });

  test("prioritizes auth (401), then protocol mismatch (400 PROTOCOL_VERSION_MISMATCH), then full schema validation (400 VALIDATION_ERROR)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-sync-proto-priority-"));
    tempDirs.push(dir);
    const instance = createInkadeApp({
      dbPath: join(dir, "inkade.db"),
      dataDir: dir,
      localAutoAuth: false,
    });
    apps.push(instance);
    await instance.ready;

    // (b) Unauthenticated requests MUST fail with 401 before protocol version checks (no oracle).
    for (const [path, body] of [
      ["/api/v1/sync/push", { protocolVersion: 2, mutations: [{ kind: "legacy" }] }],
      ["/api/v1/sync/pull", { minProtocolVersion: 1, maxProtocolVersion: 2, mode: "legacy_full" }],
      ["/api/v1/sync/checksums", { protocolVersion: 2, entityTypes: ["legacy_foo"] }],
    ] as const) {
      const res = await instance.app.request(`http://inkade.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status, `unauth ${path}`).toBe(401);
      const errBody = (await res.json()) as { error?: { code?: string } };
      expect(errBody.error?.code).not.toBe("PROTOCOL_VERSION_MISMATCH");
    }

    // Create an authenticated owner token via direct app with localAutoAuth: true for Stage 3/4 checks.
    const authApp = startInProcessApp();
    await authApp.instance.ready;
    const postJson = async (path: string, payload: unknown) => {
      const res = await authApp.instance.app.request(`http://inkade.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as {
        error?: { code?: string; message?: string; details?: Record<string, unknown> };
      };
      return { status: res.status, json };
    };

    const legacyVersion = LEGACY_WIRE_PROTOCOL_VERSION;
    const futureVersion = SYNC_WIRE_PROTOCOL_VERSION + 1;

    // (a1) /push old protocolVersion + legacy envelope / legacy op -> PROTOCOL_VERSION_MISMATCH
    for (const [payload, expectedVersion] of [
      [{ clientId: "c1", protocolVersion: legacyVersion, mutations: [{ kind: "legacy.doc.update" }] }, legacyVersion],
      [{ protocolVersion: 1, ops: [] }, 1],
      [{ clientId: "c1", protocolVersion: futureVersion, mutations: [{ kind: "future.op" }] }, futureVersion],
    ] as const) {
      const out = await postJson("/api/v1/sync/push", payload);
      expect(out.status).toBe(400);
      expect(out.json.error?.code).toBe("PROTOCOL_VERSION_MISMATCH");
      expect(out.json.error?.details).toMatchObject({
        protocolVersion: expectedVersion,
        supportedMinProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        supportedMaxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      });
    }

    // (a2) /pull old range / max-only / min-only + legacy body -> PROTOCOL_VERSION_MISMATCH
    for (const [payload, expectedDetails, expectedMessage] of [
      [
        { clientId: "c1", minProtocolVersion: 1, maxProtocolVersion: legacyVersion, mode: "legacy_full" },
        { minProtocolVersion: 1, maxProtocolVersion: legacyVersion, supportedMinProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION, supportedMaxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION },
        `Unsupported sync protocol version range [1, ${legacyVersion}]`,
      ],
      [
        { maxProtocolVersion: legacyVersion, mode: "legacy_full" },
        { maxProtocolVersion: legacyVersion, supportedMinProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION, supportedMaxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION },
        `Unsupported sync protocol version range (.., ${legacyVersion}]`,
      ],
      [
        { minProtocolVersion: futureVersion, mode: "legacy_full" },
        { minProtocolVersion: futureVersion, supportedMinProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION, supportedMaxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION },
        `Unsupported sync protocol version range [${futureVersion}, ..)`,
      ],
    ] as const) {
      const out = await postJson("/api/v1/sync/pull", payload);
      expect(out.status).toBe(400);
      expect(out.json.error?.code).toBe("PROTOCOL_VERSION_MISMATCH");
      expect(out.json.error?.message).toBe(expectedMessage);
      expect(out.json.error?.details).toMatchObject(expectedDetails);
    }

    // (a3) /checksums old/future protocolVersion + legacy entityTypes -> PROTOCOL_VERSION_MISMATCH
    for (const [payload, expectedVersion] of [
      [{ clientId: "c1", protocolVersion: legacyVersion, entityTypes: ["legacy_foo"] }, legacyVersion],
      [{ clientId: "c1", protocolVersion: futureVersion, clientSyncSeq: 0, syncEpoch: "ep_1" }, futureVersion],
    ] as const) {
      const out = await postJson("/api/v1/sync/checksums", payload);
      expect(out.status).toBe(400);
      expect(out.json.error?.code).toBe("PROTOCOL_VERSION_MISMATCH");
      expect(out.json.error?.details).toMatchObject({
        protocolVersion: expectedVersion,
        supportedMinProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        supportedMaxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      });
    }

    // (c) Valid/default version + bad op/mode/entityTypes, non-positive-int protocolVersion, min > max -> VALIDATION_ERROR
    const invalidPushMutation = {
      mutationId: "mut_bad_op",
      clientId: "c1",
      clientSeq: 1,
      partitionKey: "doc:doc_01ARZ3NDEKTSV4RRFFQ69G5FA1",
      createdAt: new Date().toISOString(),
      op: { op: "legacy.unknown" },
    };
    const malformedOpOut = await postJson("/api/v1/sync/push", {
      clientId: "c1",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [{ ...invalidPushMutation, op: { op: null } }],
    });
    expect(malformedOpOut.status).toBe(400);
    expect(malformedOpOut.json.error?.code).toBe("VALIDATION_ERROR");
    const malformedOpMessage = String(
      (malformedOpOut.json.error as { details?: { issues?: Array<{ message?: string }> } })
        ?.details?.issues?.[0]?.message ?? "",
    );
    expect(malformedOpMessage).toContain("Sync V4");
    expect(malformedOpMessage).not.toContain("Sync V3");
    for (const [path, payload] of [
      ["/api/v1/sync/push", { clientId: "c1", protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mutations: [invalidPushMutation] }],
      ["/api/v1/sync/push", { clientId: "c1", mutations: [invalidPushMutation] }],
      ["/api/v1/sync/push", { clientId: "c1", protocolVersion: 0, mutations: [] }],
      ["/api/v1/sync/push", { clientId: "c1", protocolVersion: -1, mutations: [] }],
      ["/api/v1/sync/push", { clientId: "c1", protocolVersion: SYNC_WIRE_PROTOCOL_VERSION + 0.5, mutations: [] }],
      ["/api/v1/sync/push", { clientId: "c1", protocolVersion: "2", mutations: [] }],
      ["/api/v1/sync/pull", { clientId: "c1", minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION, maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mode: "legacy_full" }],
      ["/api/v1/sync/pull", { clientId: "c1", minProtocolVersion: futureVersion, maxProtocolVersion: legacyVersion }],
      ["/api/v1/sync/pull", { clientId: "c1", minProtocolVersion: 0 }],
      ["/api/v1/sync/checksums", { clientId: "c1", protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, clientSyncSeq: 0, syncEpoch: "ep_1", entityTypes: ["legacy_foo"] }],
      ["/api/v1/sync/checksums", { clientId: "c1", clientSyncSeq: 0, syncEpoch: "ep_1", entityTypes: ["legacy_foo"] }],
      ["/api/v1/sync/checksums", { clientId: "c1", protocolVersion: 0, clientSyncSeq: 0, syncEpoch: "ep_1" }],
      ["/api/v1/sync/push", ["not", "an", "object"]],
      ["/api/v1/sync/pull", "not-an-object"],
      ["/api/v1/sync/checksums", null],
    ] as const) {
      const out = await postJson(path, payload);
      expect(out.status, `${path} ${JSON.stringify(payload)}`).toBe(400);
      expect(out.json.error?.code, `${path} ${JSON.stringify(payload)}`).toBe("VALIDATION_ERROR");
    }

    // Raw wireBytes honesty check: extra padding on a multi-mutation /push still triggers
    // VALIDATION_ERROR against the 512 KiB batch budget even when stripped schema is small.
    const validTaskOpA = {
      mutationId: "mut_pad_honest_a",
      clientId: "c1",
      clientSeq: 1,
      partitionKey: "task:tsk_01ARZ3NDEKTSV4RRFFQ69G5FA1",
      createdAt: new Date().toISOString(),
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: "tsk_01ARZ3NDEKTSV4RRFFQ69G5FA1",
        payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Small task A" },
      },
    };
    const validTaskOpB = {
      mutationId: "mut_pad_honest_b",
      clientId: "c1",
      clientSeq: 2,
      partitionKey: "task:tsk_01ARZ3NDEKTSV4RRFFQ69G5FA2",
      createdAt: new Date().toISOString(),
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: "tsk_01ARZ3NDEKTSV4RRFFQ69G5FA2",
        payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Small task B" },
      },
    };
    const padded = await postJson("/api/v1/sync/push", {
      clientId: "c1",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [validTaskOpA, validTaskOpB],
      extraPadding: "p".repeat(520 * 1024),
    });
    expect(padded.status).toBe(400);
    expect(padded.json.error?.code).toBe("VALIDATION_ERROR");
  });
});
