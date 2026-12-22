import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import {
  asAttachmentId,
  asSpaceId,
  asWorkspaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  type InkadeEvent,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID, type ProseTreeStore } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createInkadeApp } from "../../app.ts";
import {
  buildCorsOriginAllowlist,
  isAllowedCorsOrigin,
  isTrustedNativeShellOrigin,
  TRUSTED_NATIVE_SHELL_ORIGINS,
} from "../../auth/origin-policy.ts";
import {
  createCookieFetch,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "../../test/harness.ts";
import { resolveOrCreateServerInstanceId } from "./server-instance-id.ts";
import { SyncBlobStore } from "./sync-blob-store.ts";

registerAutoCleanup();

const extraTempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  extraTempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of extraTempDirs.splice(0).reverse()) {
    try {
      chmodSync(dir, 0o755);
    } catch {
      // ignore permission restore error if already removed
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Wave 1C · M1 Sync Infra, Attachments Half-State, Import Yield & Auth/Origin Hardening", () => {
  test("SyncBlobStore: chunks out-of-order + concurrent assembly, idempotent retry, UTF-8 read, tamper reject, bounds & 24h prune", async () => {
    const dataDir = makeTempDir("inkade-blob-store-");
    const store = new SyncBlobStore(dataDir);
    const workspaceId = "ws_default";
    const actorKey = "user:usr_sync_infra";
    const actorDigest = sha256Hex(actorKey);
    const blobKey = (sha256: string, ws = workspaceId, actor = actorKey) => ({
      workspaceId: ws,
      actorKey: actor,
      sha256,
    });

    // Build a >450KB UTF-8 markdown document with CJK and emojis across chunk boundaries
    const unit = "# 离线同步大文档 🚀\n正文段落包含中文与 Emoji ✨ and ASCII padding 0123456789.\n\n";
    const largeMarkdown = unit.repeat(Math.ceil((460 * 1024) / Buffer.byteLength(unit, "utf8")));
    const fullBytes = new TextEncoder().encode(largeMarkdown);
    const expectedSha = sha256Hex(fullBytes);

    const chunkSize = 180 * 1024;
    const chunks: Uint8Array[] = [];
    for (let offset = 0; offset < fullBytes.byteLength; offset += chunkSize) {
      chunks.push(fullBytes.subarray(offset, Math.min(offset + chunkSize, fullBytes.byteLength)));
    }
    expect(chunks.length).toBe(3);

    // Out-of-order upload: chunk 2 first, then chunk 0, then idempotent retry of chunk 0
    const r2 = await store.putChunk(blobKey(expectedSha), 2, chunks.length, chunks[2]!);
    expect(r2.complete).toBe(false);
    expect(r2.receivedChunks).toBe(1);
    expect(await store.readAssembledUtf8(blobKey(expectedSha))).toBeNull();

    const r0 = await store.putChunk(blobKey(expectedSha), 0, chunks.length, chunks[0]!);
    expect(r0.complete).toBe(false);
    expect(r0.receivedChunks).toBe(2);

    const r0Dup = await store.putChunk(blobKey(expectedSha), 0, chunks.length, chunks[0]!);
    expect(r0Dup.complete).toBe(false);
    expect(r0Dup.receivedChunks).toBe(2);

    // Final chunk triggers streaming assembly + SHA-256 verification
    const r1 = await store.putChunk(blobKey(expectedSha), 1, chunks.length, chunks[1]!);
    expect(r1.complete).toBe(true);
    expect(r1.receivedChunks).toBe(3);
    expect(r1.byteSize).toBe(fullBytes.byteLength);

    const readBeforeRetry = await store.readAssembledUtf8(blobKey(expectedSha));
    expect(readBeforeRetry?.markdown).toBe(largeMarkdown);

    // Post-completion idempotent retry stays complete AND renews generation
    const r2Again = await store.putChunk(blobKey(expectedSha), 2, chunks.length, chunks[2]!);
    expect(r2Again.complete).toBe(true);
    expect(r2Again.byteSize).toBe(fullBytes.byteLength);

    const readAfterRetry = await store.readAssembledUtf8(blobKey(expectedSha));
    expect(readAfterRetry?.markdown).toBe(largeMarkdown);
    expect(readAfterRetry?.receipt.generation).not.toBe(readBeforeRetry?.receipt.generation);
    expect(await store.releaseAssembledBlob(readBeforeRetry!.receipt)).toBe(false);

    // Concurrent out-of-order upload for a second blob
    const concurrentText = "并发分片测试 ".repeat(20_000);
    const concurrentBytes = new TextEncoder().encode(concurrentText);
    const concurrentSha = sha256Hex(concurrentBytes);
    const half = Math.floor(concurrentBytes.byteLength / 2);
    const concurrentResults = await Promise.all([
      store.putChunk(blobKey(concurrentSha), 1, 2, concurrentBytes.subarray(half)),
      store.putChunk(blobKey(concurrentSha), 0, 2, concurrentBytes.subarray(0, half)),
    ]);
    expect(concurrentResults.some((r) => r.complete)).toBe(true);
    expect((await store.readAssembledUtf8(blobKey(concurrentSha)))?.markdown).toBe(concurrentText);

    // Tampered chunk fails SHA-256 verification and cleans up directory immediately
    const tamperedExpectedSha = sha256Hex("authentic-content-that-does-not-match");
    await store.putChunk(blobKey(tamperedExpectedSha), 0, 2, new TextEncoder().encode("part-a-"));
    await expectInkadeError(
      store.putChunk(blobKey(tamperedExpectedSha), 1, 2, new TextEncoder().encode("tampered-b")),
      { status: 400, code: "VALIDATION_ERROR", messageIncludes: "Assembled blob SHA-256 mismatch" },
    );
    expect(await store.readAssembledUtf8(blobKey(tamperedExpectedSha))).toBeNull();
    expect(existsSync(join(dataDir, "sync-staging", workspaceId, actorDigest, tamperedExpectedSha))).toBe(false);

    // Validation & path traversal guards (including missing/untyped actor and uppercase digest)
    await expectInkadeError(
      store.putChunk(blobKey(expectedSha, "../escape"), 0, 1, new Uint8Array([1, 2])),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      store.putChunk(blobKey("../../etc/passwd".padEnd(64, "a")), 0, 1, new Uint8Array([1, 2])),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      store.putChunk(blobKey(expectedSha, workspaceId, "untyped-actor"), 0, 1, new Uint8Array([1, 2])),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      store.putChunk(blobKey(expectedSha.toUpperCase()), 0, 1, new Uint8Array([1, 2])),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      store.putChunk(blobKey(expectedSha), 0, 1, new Uint8Array(SYNC_BLOB_CHUNK_MAX_BYTES + 1)),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      store.putChunk(blobKey(expectedSha), 2, 2, new Uint8Array([1, 2])),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    // Total size > 32MB guard across chunks
    const hugeTargetSha = "f".repeat(64);
    const maxChunk = new Uint8Array(SYNC_BLOB_CHUNK_MAX_BYTES);
    // 86 * 384KB = 33,816,576 bytes > 32MB (33,554,432 bytes)
    for (let i = 0; i < 85; i += 1) {
      await store.putChunk(blobKey(hugeTargetSha), i, 86, maxChunk);
    }
    await expectInkadeError(
      store.putChunk(blobKey(hugeTargetSha), 85, 86, maxChunk),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    // Expiration pruning (>24h old blob removed, fresh blob preserved)
    const oldBlobDir = join(dataDir, "sync-staging", workspaceId, actorDigest, concurrentSha);
    const oldTime = new Date(Date.now() - 25 * 60 * 60 * 1000);
    utimesSync(join(oldBlobDir, "assembled.bin"), oldTime, oldTime);
    utimesSync(join(oldBlobDir, "meta.json"), oldTime, oldTime);
    utimesSync(oldBlobDir, oldTime, oldTime);

    const pruned = await store.pruneExpiredBlobs();
    expect(pruned).toBeGreaterThanOrEqual(1);
    expect(await store.readAssembledUtf8(blobKey(concurrentSha))).toBeNull();
    expect((await store.readAssembledUtf8(blobKey(expectedSha)))?.markdown).toBe(largeMarkdown);
  });

  test("serverInstanceId persists across restarts, falls back on :memory:/unwritable dirs, and is returned by /api/v1/whoami", async () => {
    const dataDir = makeTempDir("inkade-srv-id-");
    const id1 = resolveOrCreateServerInstanceId(dataDir);
    expect(id1.startsWith("srv_")).toBe(true);
    expect(id1.length).toBeGreaterThanOrEqual(20);
    expect((await readFile(join(dataDir, "server-instance-id"), "utf8")).trim()).toBe(id1);

    const id2 = resolveOrCreateServerInstanceId(dataDir);
    expect(id2).toBe(id1);

    const mem1 = resolveOrCreateServerInstanceId(":memory:");
    const mem2 = resolveOrCreateServerInstanceId(":memory:");
    const emptyId = resolveOrCreateServerInstanceId("   ");
    expect(mem1.startsWith("srv_")).toBe(true);
    expect(mem1).toBe(mem2);
    expect(emptyId).toBe(mem1);

    const readOnlyDir = makeTempDir("inkade-srv-ro-");
    chmodSync(readOnlyDir, 0o555);
    const ro1 = resolveOrCreateServerInstanceId(readOnlyDir);
    const ro2 = resolveOrCreateServerInstanceId(readOnlyDir);
    expect(ro1.startsWith("srv_")).toBe(true);
    expect(ro1).toBe(ro2);

    // Full app restart on the same dataDir preserves serverInstanceId in /api/v1/whoami
    const sharedDir = makeTempDir("inkade-srv-restart-");
    const dbPath = join(sharedDir, "inkade.db");
    const app1 = createInkadeApp({ dbPath, dataDir: sharedDir, localAutoAuth: true });
    await app1.ready;
    const res1 = await app1.app.request("http://localhost/api/v1/whoami");
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as { readonly serverInstanceId?: string };
    expect(body1.serverInstanceId).toBe(resolveOrCreateServerInstanceId(sharedDir));
    app1.close();

    const app2 = createInkadeApp({ dbPath, dataDir: sharedDir, localAutoAuth: true });
    await app2.ready;
    const res2 = await app2.app.request("http://localhost/api/v1/whoami");
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { readonly serverInstanceId?: string };
    expect(body2.serverInstanceId).toBe(body1.serverInstanceId);
    app2.close();
  });

  test("Attachment deterministic ID idempotent upload (multipart & JSON), SHA-256 mismatch/CONFLICT, and half-state uploading 404 with scope isolation", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-att-halfstate-" });
    const ownerSdk = createInkadeClient({ baseUrl });
    const attSha = sha256Hex(TINY_PNG_BYTES);

    // 1. Deterministic client ID multipart upload -> idempotent retry -> SHA conflict -> invalid sha/id
    const detId = createClientDeterministicId(ID_PREFIXES.attachment);
    const doc = await ownerSdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Offline Attachment Doc",
      contentMarkdown: `# Media\n\n![Photo](/api/v1/attachments/${detId}/download)`,
    });

    const form = new FormData();
    form.set("id", detId);
    form.set("sha256", attSha);
    form.set("documentId", doc.id);
    form.set("file", new File([new Uint8Array(TINY_PNG_BYTES)], "photo.png", { type: "image/png" }));
    const firstUpload = await fetch(`${baseUrl}/api/v1/attachments`, { method: "POST", body: form });
    expect(firstUpload.status).toBe(201);
    const firstJson = (await firstUpload.json()) as { readonly attachment: { readonly id: string; readonly sha256: string } };
    expect(firstJson.attachment.id).toBe(detId);
    expect(firstJson.attachment.sha256).toBe(attSha);

    // Idempotent retry via JSON body with same id & sha256
    const retryUpload = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: detId,
        sha256: attSha,
        documentId: doc.id,
        filename: "photo.png",
        mimeType: "image/png",
        contentBase64: Buffer.from(TINY_PNG_BYTES).toString("base64"),
      }),
    });
    expect([200, 201]).toContain(retryUpload.status);
    const retryJson = (await retryUpload.json()) as { readonly attachment: { readonly id: string } };
    expect(retryJson.attachment.id).toBe(detId);

    // Same id with different bytes -> 409 CONFLICT
    const otherBytes = new TextEncoder().encode("different-payload");
    const conflictUpload = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: detId,
        sha256: sha256Hex(otherBytes),
        documentId: doc.id,
        filename: "other.bin",
        mimeType: "application/octet-stream",
        contentBase64: Buffer.from(otherBytes).toString("base64"),
      }),
    });
    expect(conflictUpload.status).toBe(409);

    // Mismatched sha256 vs bytes -> 400 VALIDATION_ERROR
    const badShaUpload = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: createClientDeterministicId(ID_PREFIXES.attachment),
        sha256: "0".repeat(64),
        filename: "bad-sha.png",
        mimeType: "image/png",
        contentBase64: Buffer.from(TINY_PNG_BYTES).toString("base64"),
      }),
    });
    expect(badShaUpload.status).toBe(400);

    // Non-deterministic short ID -> 400 VALIDATION_ERROR
    const badIdUpload = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "att_short123",
        filename: "bad-id.png",
        mimeType: "image/png",
        contentBase64: Buffer.from(TINY_PNG_BYTES).toString("base64"),
      }),
    });
    expect(badIdUpload.status).toBe(400);

    // 2. Half-state 404: document exists (<24h, active) referencing pendingId before blob arrives
    const pendingId = createClientDeterministicId(ID_PREFIXES.attachment);
    await ownerSdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Pending Attachment Doc",
      contentMarkdown: `Pending image: ![wait](/api/v1/attachments/${pendingId}/download)`,
    });

    const halfStateRes = await fetch(`${baseUrl}/api/v1/attachments/${pendingId}/download`);
    expect(halfStateRes.status).toBe(404);
    expect(halfStateRes.headers.get("x-inkade-attachment-status")).toBe("uploading");
    expect(halfStateRes.headers.get("cache-control")).toBe("no-store");

    // Scoped token restricted to Inbox must NOT observe Research doc's uploading half-state
    const { rawToken: inboxToken } = await ownerSdk.tokens.create({
      name: "inbox-scoped-reader",
      scope: {
        permission: "read",
        spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.inbox)],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const crossScopeHalfRes = await fetch(`${baseUrl}/api/v1/attachments/${pendingId}/download`, {
      headers: { authorization: `Bearer ${inboxToken}` },
    });
    expect(crossScopeHalfRes.status).toBe(404);
    expect(crossScopeHalfRes.headers.get("x-inkade-attachment-status")).toBeNull();

    // Unreferenced nonexistent attachment -> plain 404 without uploading header
    const unreferencedId = createClientDeterministicId(ID_PREFIXES.attachment);
    const plainMissingRes = await fetch(`${baseUrl}/api/v1/attachments/${unreferencedId}/download`);
    expect(plainMissingRes.status).toBe(404);
    expect(plainMissingRes.headers.get("x-inkade-attachment-status")).toBeNull();

    // Trashed referencing doc -> plain 404 without uploading header
    const trashedPendingId = createClientDeterministicId(ID_PREFIXES.attachment);
    const trashedDoc = await ownerSdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Trashed Pending Doc",
      contentMarkdown: `![trashed](/api/v1/attachments/${trashedPendingId}/download)`,
    });
    await ownerSdk.documents.trash(trashedDoc.id);
    const trashedHalfRes = await fetch(`${baseUrl}/api/v1/attachments/${trashedPendingId}/download`);
    expect(trashedHalfRes.status).toBe(404);
    expect(trashedHalfRes.headers.get("x-inkade-attachment-status")).toBeNull();

    // Once pendingId is uploaded, download returns 200 with exact bytes
    const completeForm = new FormData();
    completeForm.set("id", pendingId);
    completeForm.set("file", new File([new Uint8Array(TINY_PNG_BYTES)], "arrived.png", { type: "image/png" }));
    const arrivedRes = await fetch(`${baseUrl}/api/v1/attachments`, { method: "POST", body: completeForm });
    expect(arrivedRes.status).toBe(201);
    const nowReadyRes = await fetch(`${baseUrl}/api/v1/attachments/${pendingId}/download`);
    expect(nowReadyRes.status).toBe(200);
    expect(new Uint8Array(await nowReadyRes.arrayBuffer())).toEqual(TINY_PNG_BYTES);

    // >24h old referencing doc must NOT trigger uploading half-state
    const staleId = createClientDeterministicId(ID_PREFIXES.attachment);
    const staleCreatedAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    const { AttachmentService } = await import("../attachment-service.ts");
    // The stale-upload probe only reads `contentMarkdown`, `trashedAt` and the summary `createdAt`,
    // so it narrows the kernel's prose-tree surface instead of faking a whole repository bundle.
    const fakeProseTree = {
      listDocumentSummaries: () =>
        Promise.resolve([
          {
            id: doc.id,
            workspaceId: asWorkspaceId(DEFAULT_WORKSPACE_ID),
            spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
            kind: "article",
            visibility: "user",
            trustTier: "owner_authored",
            title: "Stale Doc",
            slug: "stale-doc",
            dailyDate: null,
            excerpt: "",
            sourceUrl: null,
            sourceMeta: null,
            properties: null,
            version: 1,
            pinned: false,
            unreadAgentUpdate: false,
            lastEditedByType: "human",
            trashedAt: null,
            createdAt: staleCreatedAt,
            updatedAt: staleCreatedAt,
            tags: [],
          },
        ]),
      getDocumentById: () =>
        Promise.resolve({
          id: doc.id,
          contentMarkdown: `![stale](/api/v1/attachments/${staleId}/download)`,
          trashedAt: null,
        }),
    } as unknown as Pick<ProseTreeStore, "listDocumentSummaries" | "getDocumentById">;
    const staleAttSvc = new AttachmentService({
      kernel: { ...instance.kernel, proseTree: { ...instance.kernel.proseTree, ...fakeProseTree } },
      blobStorageDir: makeTempDir("inkade-att-stale-"),
    });
    const staleErr = await expectInkadeError(
      staleAttSvc.downloadAttachment(makeOwnerPrincipal(), asAttachmentId(staleId)),
      { status: 404, code: "NOT_FOUND" },
    );
    expect(staleErr.details?.attachmentStatus).toBeUndefined();
  });

  test("Import hub: wikilink rebind creates matching latest revision (no skipRevision) & >100-doc import yields per 50 docs while coalescing import and REST pokes", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-import-yield-" });
    const sdk = createInkadeClient({ baseUrl });

    // 1. Wikilink rebind preserves matching revision in document_revisions for 3-way merge
    const vaultFiles: Record<string, Uint8Array> = {
      "Notes/Hub.md": new TextEncoder().encode("# Hub\n\nLinks to [[Notes/Target Note]].\n"),
      "Notes/Target Note.md": new TextEncoder().encode("# Target Note\n\nBody.\n"),
    };
    const vaultZip = zipSync(vaultFiles);
    const rebindCommit = await sdk.importHub.commit({
      format: "obsidian",
      filename: "rebind.zip",
      payloadBase64: Buffer.from(vaultZip).toString("base64"),
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    });
    expect(rebindCommit.wikilinksReboundCount).toBeGreaterThanOrEqual(1);

    const docs = await sdk.documents.list({ limit: 50 });
    const hubSummary = docs.find((d) => d.title === "Hub")!;
    const hubDoc = await sdk.documents.get(hubSummary.id);
    expect(hubDoc.contentMarkdown).toContain("[[Target Note]]");
    expect(hubDoc.version).toBe(2);

    const latestRev = await instance.kernel.proseTree.getRevision(hubDoc.id, hubDoc.version);
    expect(latestRev).not.toBeNull();
    expect(latestRev!.version).toBe(hubDoc.version);
    expect(latestRev!.contentMarkdown).toBe(hubDoc.contentMarkdown);

    // 2. >100-doc batch import yields every 50 docs so concurrent requests/timers interleave and emits 1 sync.poke
    const bulkFiles: Record<string, Uint8Array> = {};
    for (let i = 0; i < 125; i += 1) {
      bulkFiles[`Bulk/Doc ${String(i).padStart(3, "0")}.md`] = new TextEncoder().encode(
        `# Doc ${i}\n\nParagraph ${i}.\n`,
      );
    }
    const bulkZip = zipSync(bulkFiles);
    const publishedEvents: InkadeEvent[] = [];
    const unsubscribe = instance.sseHub.onPublish((evt) => {
      publishedEvents.push(evt);
    });

    let immediateTicksDuringImport = 0;
    let stopTicking = false;
    const pumpImmediates = () => {
      if (stopTicking) return;
      immediateTicksDuringImport += 1;
      setImmediate(pumpImmediates);
    };
    setImmediate(pumpImmediates);

    try {
      const importPromise = sdk.importHub.commit({
        format: "obsidian",
        filename: "bulk-125.zip",
        payloadBase64: Buffer.from(bulkZip).toString("base64"),
        targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      });
      // Concurrent write while 125-doc import is in flight must complete promptly (no 8s starvation)
      const concurrentDocPromise = sdk.documents.create({
        spaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
        kind: "article",
        title: "Concurrent Write During Import",
        contentMarkdown: "Did not starve.",
      });
      const [bulkResult, concurrentDoc] = await Promise.all([importPromise, concurrentDocPromise]);
      stopTicking = true;

      expect(bulkResult.createdDocumentIds).toHaveLength(125);
      expect(concurrentDoc.title).toBe("Concurrent Write During Import");
      // 125 docs / 50 per chunk = at least 2 inter-chunk setImmediate yields
      expect(immediateTicksDuringImport).toBeGreaterThanOrEqual(2);

      const syncPokes = publishedEvents.filter((e) => e.type === "sync.poke");
      const importPokes = syncPokes.filter(
        (e) => (e.payload as { reason?: string }).reason === "import.committed",
      );
      const restPokes = syncPokes.filter(
        (e) => (e.payload as { reason?: string }).reason === "rest_write",
      );
      const docCreatedEvents = publishedEvents.filter(
        (e) =>
          e.type === "entity.changed" &&
          e.payload.entity === "document" &&
          e.payload.action === "created" &&
          e.payload.entityId !== concurrentDoc.id,
      );
      // 125-doc import coalesces to exactly one import poke; the concurrent REST create adds one
      // request-scoped REST poke (REST writes must now wake peer clients).
      expect(importPokes).toHaveLength(1);
      expect(restPokes).toHaveLength(1);
      expect(syncPokes).toHaveLength(2);
      expect(docCreatedEvents).toHaveLength(0);
    } finally {
      stopTicking = true;
      unsubscribe();
    }
  });

  test("401 strict layering: SESSION_EXPIRED vs TOKEN_REVOKED vs anonymous UNAUTHORIZED", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-401-layering-",
      localAutoAuth: false,
    });
    const cookies = new Map<string, string>();
    const cookieFetch = createCookieFetch(cookies);
    const anonSdk = createInkadeClient({ baseUrl, fetch: cookieFetch });

    // 1. Pure anonymous request without credentials -> UNAUTHORIZED
    const anonRes = await fetch(`${baseUrl}/api/v1/whoami`);
    expect(anonRes.status).toBe(401);
    const anonBody = (await anonRes.json()) as { readonly error: { readonly code: string } };
    expect(anonBody.error.code).toBe("UNAUTHORIZED");

    // 2. Request carrying an expired/invalid session cookie -> SESSION_EXPIRED
    const expiredCookieRes = await fetch(`${baseUrl}/api/v1/whoami`, {
      headers: { cookie: "inkade.session_token=expired-invalid-session-token" },
    });
    expect(expiredCookieRes.status).toBe(401);
    const expiredCookieBody = (await expiredCookieRes.json()) as {
      readonly error: { readonly code: string };
    };
    expect(expiredCookieBody.error.code).toBe("SESSION_EXPIRED");

    // 3. Valid owner setup + API token -> revoke API token -> TOKEN_REVOKED
    await anonSdk.bootstrap.setupOwner({
      name: "Auth Tester",
      email: "auth-tester@example.com",
      password: "strong-password-123456",
    });
    const issued = await anonSdk.tokens.create({
      name: "revocable-sync-token",
      scope: {
        permission: "write",
        spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    await anonSdk.tokens.revoke(issued.token.id);

    const revokedRes = await fetch(`${baseUrl}/api/v1/whoami`, {
      headers: { authorization: `Bearer ${issued.rawToken}` },
    });
    expect(revokedRes.status).toBe(401);
    const revokedBody = (await revokedRes.json()) as { readonly error: { readonly code: string } };
    expect(revokedBody.error.code).toBe("TOKEN_REVOKED");

    // Unknown bearer token still returns UNAUTHORIZED
    const unknownRes = await fetch(`${baseUrl}/api/v1/whoami`, {
      headers: { authorization: "Bearer ink_nonexistent_token_123" },
    });
    expect(unknownRes.status).toBe(401);
    const unknownBody = (await unknownRes.json()) as { readonly error: { readonly code: string } };
    expect(unknownBody.error.code).toBe("UNAUTHORIZED");
  });

  test("Native shell Origin allowlist, CORS, sameSite sandbox mutation policy & CSP frame-ancestors", async () => {
    // 1. Unit origin-policy checks
    const allowlist = buildCorsOriginAllowlist({});
    for (const trustedOrigin of TRUSTED_NATIVE_SHELL_ORIGINS) {
      expect(isTrustedNativeShellOrigin(trustedOrigin)).toBe(true);
      expect(isAllowedCorsOrigin(trustedOrigin, allowlist)).toBe(true);
    }

    for (const untrustedOrigin of [
      "tauri://evil.com",
      "tauri://localhost:1420",
      "tauri://localhost/path",
      "tauri://user@localhost",
      "inkade-app://evil.com",
      "inkade-app://localhost:8080",
      "https://tauri.localhost",
      "http://appassets.androidplatform.net",
      "https://appassets.androidplatform.net.evil.com",
      "https://evil.example.com",
      "null",
      "",
    ]) {
      expect(isTrustedNativeShellOrigin(untrustedOrigin)).toBe(false);
      expect(isAllowedCorsOrigin(untrustedOrigin, allowlist)).toBe(false);
    }

    // 2. Real sameSite server enforcing Bearer + native shell Origin, URLSession/OkHttp, evil blocking & CSP frame-ancestors
    const { baseUrl } = await startTestServer({
      prefix: "inkade-native-shell-samesite-",
      appOrigin: "https://notes.example.com",
      sandboxOrigin: "https://sandbox.notes.example.com",
      sandboxSameSite: true,
    });
    const adminSdk = createInkadeClient({ baseUrl });
    const { rawToken } = await adminSdk.tokens.create({
      name: "native-shell-client",
      scope: {
        permission: "write",
        spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    // Trusted native shell origins + Bearer token + Sec-Fetch-Site: cross-site -> ALLOWED (201)
    for (const shellOrigin of TRUSTED_NATIVE_SHELL_ORIGINS) {
      const preflight = await fetch(`${baseUrl}/api/v1/documents`, {
        method: "OPTIONS",
        headers: {
          origin: shellOrigin,
          "access-control-request-method": "POST",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe(shellOrigin);

      const res = await fetch(`${baseUrl}/api/v1/documents`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${rawToken}`,
          origin: shellOrigin,
          "sec-fetch-site": "cross-site",
        },
        body: JSON.stringify({
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: `Created from ${shellOrigin}`,
          contentMarkdown: "Native shell mutation.",
        }),
      });
      expect(res.status).toBe(201);
      expect(res.headers.get("access-control-allow-origin")).toBe(shellOrigin);
    }

    // Native URLSession/OkHttp (Bearer, NO Origin, NO Sec-Fetch-Site) -> ALLOWED (201)
    const nativeHttpRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${rawToken}`,
      },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Created from Native URLSession",
        contentMarkdown: "Native bridge mutation.",
      }),
    });
    expect(nativeHttpRes.status).toBe(201);

    // Malicious third-party web Origin (even with Bearer) -> 403 FORBIDDEN
    const evilWebWithBearer = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${rawToken}`,
        origin: "https://evil.example.com",
        "sec-fetch-site": "cross-site",
      },
      body: "{}",
    });
    expect(evilWebWithBearer.status).toBe(403);

    // Cross-site browser without Origin (Sec-Fetch-Site: cross-site + Bearer) -> 403 FORBIDDEN
    const crossSiteNoOrigin = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${rawToken}`,
        "sec-fetch-site": "cross-site",
      },
      body: "{}",
    });
    expect(crossSiteNoOrigin.status).toBe(403);

    // Cookie-only CSRF pretending native shell Origin without Bearer -> 403 FORBIDDEN
    const cookieNoBearer = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "tauri://localhost",
        cookie: "__Host-inkade.session_token=forged",
      },
      body: "{}",
    });
    expect(cookieNoBearer.status).toBe(403);

    // Sandbox HTML CSP frame-ancestors includes all 4 native shell origins
    const artDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Artifact Host Doc",
      contentMarkdown: "# Artifact",
    });
    const art = await adminSdk.artifacts.create(artDoc.id, {
      title: "Native Frame Artifact",
      htmlSource: "<!DOCTYPE html><html><head><title>Native</title></head><body><p>OK</p></body></html>",
      fallbackMarkdown: "OK",
      capabilities: { network: "none" },
    });
    const ticket = await adminSdk.artifacts.issueSandboxTicket(art.artifact.id);
    const sandboxRes = await fetch(`${baseUrl}/sandbox/${ticket.ticket}`, {
      headers: { host: "sandbox.notes.example.com" },
    });
    expect(sandboxRes.status).toBe(200);
    const csp = sandboxRes.headers.get("content-security-policy") ?? "";
    for (const shellOrigin of TRUSTED_NATIVE_SHELL_ORIGINS) {
      expect(csp).toContain(shellOrigin);
    }
  });
});
