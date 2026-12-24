import { Database } from "bun:sqlite";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { zipSync } from "fflate";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import {
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asObjectId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  sha256Hex,
  type AttachmentRecord,
  type CustomEntityType,
  type DocumentId,
  type ObjectBlobRecord,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import { InkadeApiError, InkadeClient, type FetchLike } from "@inkade/sdk";
import { createSdkSyncTransport, enqueueWithCompaction } from "@inkade/sync-engine";
import { ensureSqliteSyncSchema, runInSqliteTransaction } from "@inkade/sync-engine/sqlite-adapter";
import {
  clearOfflineShellWebViewStorage,
  decodeBase64ToUint8Array,
  isAllowedOfflineSchemeMethod,
  isOfflineShellPathAllowed,
  OFFLINE_SHELL_ANDROID_ORIGIN,
  OFFLINE_SHELL_IOS_ORIGIN,
  resolveOfflineShellOrigin,
} from "../../modules/inkade-offline-shell/index.ts";
import { syncWebDistDirectory } from "../../scripts/sync-web-dist.ts";
import {
  createMobileHttpTransport,
  type MobileBridgeAuthError,
  type MobileFetchStatus,
} from "../api/mobile-http-transport.ts";
import {
  getMobileSessionLifecycleController,
  resetMobileSessionLifecycleForTesting,
} from "../api/mobile-session-lifecycle.ts";
import { parseCaptureIncomingParams } from "../lib/capture-intent.ts";
import { resolveFetchStatusTranslationKey } from "../lib/view-models.ts";
import {
  resolveAndroidKeyboardInset,
  resolveConnectScrollBottomPadding,
} from "../shell/keyboard-inset.ts";
import {
  buildMobileDocumentRoutePath,
  buildMobileEditorBootstrapScript,
  classifyWebViewNavigation,
  resolveWebViewShellEntry,
} from "../shell/web-shell-bridge.ts";
import {
  createExpoSqliteExecutor,
  createMobileSharedSyncStores,
  deleteMobileSyncNamespacePhysically,
  formatSyncDeadLetterAsMarkdown,
  getSharedMobileSyncStores,
  inspectAllMobileSyncUnsyncedData,
  purgeAllMobileSyncStores,
  queryMobileOfflineSearch,
  registerMobileSyncInterrupter,
  resolveMobileSyncDbName,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type ExpoSqliteStatementTarget,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import {
  createMobileDraftSafetyController,
  getMobileDraftSafetyController,
  setMobileDraftSafetyControllerForTesting,
} from "../storage/draft-safety-store.ts";
import {
  DEFAULT_MOBILE_ZIP_LIMITS,
  mobileZipArchiveCodec,
  unzipMobileZipArchive,
} from "../storage/zip-archive-codec.ts";
import { MOBILE_KV_KEYS, MOBILE_KV_PREFIXES } from "../storage/keys.ts";
import { removeKvKeysByPrefix, writeKvString } from "../storage/kv.ts";
import {
  deleteInMemoryExpoSqlite,
  getMockOfflineShellState,
  installExpoSqliteMock,
  installOfflineShellNativeMock,
  openInMemoryExpoSqlite,
  resetMockOfflineShellState,
  resetMockSqliteDbs,
} from "../test-utils/rn-module-mocks.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  clearCachedWhoami,
  loadCachedWhoami,
  saveCachedWhoami,
  validateWhoAmIScopeResponse,
} from "../store/whoami-cache.ts";

async function createSharedBunStores(
  namespace = "ns_mobile_offline_shell",
): Promise<MobileSharedSyncStores> {
  const db = new Database(":memory:");
  let txDepth = 0;

  const target: ExpoSqliteStatementTarget = {
    execAsync(source) {
      db.exec(source);
      return Promise.resolve();
    },
    runAsync(source, params) {
      const res = db.query(source).run(...params);
      return Promise.resolve({
        changes: res.changes,
        lastInsertRowId: Number(res.lastInsertRowid),
      });
    },
    getFirstAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T | null> {
      return Promise.resolve((db.query(source).get(...params) as T | undefined) ?? null);
    },
    getAllAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T[]> {
      return Promise.resolve(db.query(source).all(...params) as T[]);
    },
  };

  const expoDb: ExpoSqliteDatabaseLike = {
    ...target,
    async withExclusiveTransactionAsync(task) {
      if (txDepth > 0) {
        await task(target);
        return;
      }
      txDepth += 1;
      db.exec("BEGIN IMMEDIATE");
      try {
        await task(target);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      } finally {
        txDepth -= 1;
      }
    },
  };

  const executor = createExpoSqliteExecutor(expoDb);
  await ensureSqliteSyncSchema(executor);
  return createMobileSharedSyncStores(executor, namespace);
}

async function seedLocalFirstInboxDoc(
  stores: MobileSharedSyncStores,
  input: {
    readonly documentId: DocumentId;
    readonly clientId: string;
    readonly workspaceId: WorkspaceId;
    readonly spaceId: SpaceId;
    readonly title: string;
    readonly contentMarkdown: string;
    readonly tags?: readonly string[] | undefined;
    readonly sourceUrl?: string | undefined;
  },
): Promise<DocumentId> {
  const nowIso = "2026-12-07T00:00:00.000Z";
  const tags = input.tags ? [...input.tags] : [];
  await enqueueWithCompaction(stores.outboxStore, {
    clientId: input.clientId,
    nowIso,
    nowMs: Date.parse(nowIso),
    op: {
      op: "object.upsert",
      entityType: "document",
      entityId: input.documentId,
      payload: {
        spaceId: input.spaceId,
        kind: "clip",
        title: input.title,
        contentMarkdown: input.contentMarkdown,
        tags,
        ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
      },
    },
  });
  await stores.replicaStore.applyEntriesMonotonic([
    {
      key: `document:${input.documentId}`,
      entityType: "document",
      entityId: input.documentId,
      spaceId: input.spaceId,
      scopeRootType: "document",
      scopeRootId: input.documentId,
      syncSeq: 0,
      version: 1,
      updatedAt: nowIso,
      data: {
        id: input.documentId,
        workspaceId: input.workspaceId,
        spaceId: input.spaceId,
        kind: "clip",
        visibility: "user",
        title: input.title,
        slug: input.documentId,
        dailyDate: null,
        contentMarkdown: input.contentMarkdown,
        contentText: input.contentMarkdown,
        excerpt: input.contentMarkdown.slice(0, 240),
        tags,
        ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    },
  ]);
  return input.documentId;
}

async function expectRejectsMatching(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    expect(message).toMatch(pattern);
    return;
  }
  throw new Error(`Expected promise to reject matching ${String(pattern)}`);
}

describe("Wave 4B M4 Mobile Offline Shell & Dual-Zone SQLite", () => {
  test("shared Dual-Zone expo-sqlite shares local-first writes, replica reads, and CJK/English/camelCase FTS5 search", async () => {
    const stores = await createSharedBunStores();

    const inboxDocId = await seedLocalFirstInboxDoc(stores, {
      documentId: asDocumentId("doc_offline_bridge_1"),
      clientId: "cli_native_capture",
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_research"),
      title: "MobileOfflineBridge 离线同步架构",
      contentMarkdown:
        "Implement offline shell WKURLSchemeHandler and native FTS5 fulltext search in airplane mode.",
      tags: ["mobile", "sync"],
      sourceUrl: "https://example.com/mobile-offline",
    });

    const dailyDocId = asDocumentId("doc_daily_20261207");
    const dailyNodeId = asOutlineNodeId("nod_daily_offline_1");
    const dailyNowIso = "2026-12-07T01:00:00.000Z";
    await enqueueWithCompaction(stores.outboxStore, {
      clientId: "cli_native_capture",
      nowIso: dailyNowIso,
      nowMs: Date.parse(dailyNowIso),
      op: {
        op: "daily.append",
        entityId: "daily:2026-12-07",
        date: "2026-12-07",
        nodeId: dailyNodeId,
        input: { contentMarkdown: "Verify offline Daily entry indexing #offline", checked: false },
      },
    });
    await stores.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${dailyDocId}`,
        entityType: "document",
        entityId: dailyDocId,
        spaceId: asSpaceId("spc_daily"),
        scopeRootType: "document",
        scopeRootId: dailyDocId,
        syncSeq: 0,
        version: 1,
        updatedAt: dailyNowIso,
        data: {
          id: dailyDocId,
          workspaceId: asWorkspaceId("ws_1"),
          spaceId: asSpaceId("spc_daily"),
          kind: "outline",
          visibility: "user",
          title: "2026-12-07",
          slug: "daily-2026-12-07",
          dailyDate: "2026-12-07",
          contentMarkdown: "",
          contentText: "",
          excerpt: "Verify offline Daily entry indexing #offline",
          tags: [],
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: dailyNowIso,
          updatedAt: dailyNowIso,
        },
      },
      {
        key: `outline_node:${dailyNodeId}`,
        entityType: "outline_node",
        entityId: dailyNodeId,
        spaceId: asSpaceId("spc_daily"),
        scopeRootType: "document",
        scopeRootId: dailyDocId,
        syncSeq: 0,
        version: 1,
        updatedAt: dailyNowIso,
        data: {
          id: dailyNodeId,
          documentId: dailyDocId,
          orderKey: "a0",
          contentText: "Verify offline Daily entry indexing #offline",
          deletedAt: null,
        },
      },
    ]);

    const outboxList = await stores.outboxStore.listMutations();
    expect(outboxList.map((m) => m.op.op)).toEqual(["object.upsert", "daily.append"]);

    // Replica immediately exposes local-first documents with zero network.
    const replicaDoc = await stores.replicaStore.getEntity("document", inboxDocId);
    expect(replicaDoc).toMatchObject({
      entityId: inboxDocId,
      spaceId: "spc_research",
    });

    // CJK, English, and camelCase token FTS5 search.
    const cjkHits = await queryMobileOfflineSearch(stores, "离线同步");
    expect(cjkHits.map((h) => h.id)).toContain(inboxDocId);
    expect(cjkHits[0]?.title).toContain("MobileOfflineBridge");

    const camelHits = await queryMobileOfflineSearch(stores, "Bridge");
    expect(camelHits.map((h) => h.id)).toContain(inboxDocId);

    const englishHits = await queryMobileOfflineSearch(stores, "WKURLSchemeHandler");
    expect(englishHits.map((h) => h.id)).toContain(inboxDocId);

    const dailyHits = await queryMobileOfflineSearch(stores, "airplane");
    expect(dailyHits.map((h) => h.id)).toContain(inboxDocId);
    expect(
      (await queryMobileOfflineSearch(stores, "Daily")).map((h) => h.id),
    ).toContain(dailyDocId);
    expect(sha256Hex("HypernovaKeyword")).toHaveLength(64);

    // Secondary-index replica reads across all V2 Class A entity types using scopeRootType/scopeRootId.
    const classAEntities = [
      { entityType: "workflow_state", entityId: "wst_idx_1", scopeRootType: "space", scopeRootId: "spc_research" },
      { entityType: "project", entityId: "prj_idx_1", scopeRootType: "project", scopeRootId: "prj_idx_1" },
      { entityType: "project_milestone", entityId: "ms_idx_1", scopeRootType: "project", scopeRootId: "prj_idx_1" },
      { entityType: "task", entityId: "tsk_idx_1", scopeRootType: "project", scopeRootId: "prj_idx_1" },
      { entityType: "task_reminder", entityId: "rem_idx_1", scopeRootType: "task", scopeRootId: "tsk_idx_1" },
      { entityType: "entity_comment", entityId: "cmt_idx_1", scopeRootType: "document", scopeRootId: inboxDocId },
      { entityType: "entity_link", entityId: "lnk_idx_1", scopeRootType: "document", scopeRootId: inboxDocId },
      { entityType: "entity_tag", entityId: "etag_idx_1", scopeRootType: "task", scopeRootId: "tsk_idx_1" },
      { entityType: "object_blob", entityId: "eat_idx_1", scopeRootType: "document", scopeRootId: inboxDocId },
      { entityType: "entity_property_schema", entityId: "psch_idx_1", scopeRootType: "space", scopeRootId: "spc_research" },
    ] as const;

    await stores.replicaStore.applyEntriesMonotonic(
      classAEntities.map((entry, idx) => ({
        key: `${entry.entityType}:${entry.entityId}`,
        entityType: entry.entityType,
        entityId: entry.entityId,
        spaceId: asSpaceId("spc_research"),
        scopeRootType: entry.scopeRootType,
        scopeRootId: entry.scopeRootId,
        syncSeq: idx + 1,
        version: 1,
        updatedAt: dailyNowIso,
        data: { id: entry.entityId },
      })),
    );
    const projectTasks = await stores.replicaStore.listEntities("task", {
      scopeRootType: "project",
      scopeRootId: "prj_idx_1",
    });
    expect(projectTasks.map((item) => item.entityId)).toEqual(["tsk_idx_1"]);
    const docComments = await stores.replicaStore.listEntities("entity_comment", {
      scopeRootType: "document",
      scopeRootId: inboxDocId,
    });
    expect(docComments.map((item) => item.entityId)).toEqual(["cmt_idx_1"]);
  });

  test("replicaStore.selfHealReset() rebuilds replica & FTS5 while preserving Outbox intact", async () => {
    const stores = await createSharedBunStores("ns_self_heal");

    const docId = await seedLocalFirstInboxDoc(stores, {
      documentId: asDocumentId("doc_self_heal_1"),
      clientId: "cli_capture",
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_inbox"),
      title: "Precious Offline Capture",
      contentMarkdown: "Never drop this offline note during replica selfHealReset",
    });

    const fakeBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    await stores.outboxStore.putPendingBlob({
      attachmentId: asAttachmentId("att_offline_1"),
      documentId: docId,
      filename: "diagram.png",
      mimeType: "image/png",
      byteSize: fakeBytes.byteLength,
      sha256: "sha_dummy",
      bytes: fakeBytes,
      status: "pending_upload",
      createdAt: "2026-12-07T00:00:00.000Z",
      orphanedAt: null,
    });

    await stores.outboxStore.putDeadLetter({
      mutationId: "mut_dead_keep",
      clientId: "cli_capture",
      clientSeq: 9,
      partitionKey: `doc:${docId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: docId,
        patch: { title: "Conflict Metadata" },
      },
      errorCode: "FORBIDDEN",
      errorMessage: "Preserved dead letter",
      failedAt: "2026-12-07T00:01:00.000Z",
      retryable: false,
    });

    expect(await queryMobileOfflineSearch(stores, "Precious")).toHaveLength(1);

    await stores.replicaStore.selfHealReset();

    // Replica & FTS5 are reset cleanly for fresh pull, while Outbox / DeadLetters / PendingBlobs survive 100%.
    expect(await stores.replicaStore.getEntity("document", docId)).toBeNull();
    expect(await queryMobileOfflineSearch(stores, "Precious")).toEqual([]);
    expect(await stores.outboxStore.listMutations()).toHaveLength(1);
    expect(await stores.outboxStore.listDeadLetters()).toHaveLength(1);
    expect(await stores.outboxStore.listPendingBlobs()).toHaveLength(1);
  });

  test("unified MobileHttpTransport + createSdkSyncTransport drives fetchStatus, Keychain Bearer, binary chunks, and Hermes-safe JSON uploads", async () => {
    const statuses: MobileFetchStatus[] = [];
    const authErrors: MobileBridgeAuthError[] = [];
    const capturedRequests: Array<{ url: string; auth: string | null; method: string }> = [];

    let mode: "ok" | "net_fail" | "expired" | "revoked" = "ok";
    const mockFetch: FetchLike = (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      capturedRequests.push({
        url,
        auth: headers.get("authorization"),
        method: init?.method ?? "GET",
      });

      if (mode === "net_fail") {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      if (mode === "expired") {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: "SESSION_EXPIRED", message: "Session expired" } }),
            { status: 401, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (mode === "revoked") {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: "TOKEN_REVOKED", message: "Token revoked" } }),
            { status: 401, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.includes("/sync/blobs/")) {
        expect(headers.get("content-type")).toBe("application/octet-stream");
        expect(headers.get("x-inkade-total-chunks")).toBe("2");
        expect(init?.body).toBeInstanceOf(Uint8Array);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              sha256: "abc",
              chunkIndex: 0,
              totalChunks: 2,
              receivedChunks: 1,
              complete: false,
              byteSize: 4,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.endsWith("/api/v1/attachments")) {
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        const parsed = JSON.parse(rawBody) as Record<string, unknown>;
        expect(parsed.id).toBe("att_det_1");
        expect(parsed.contentBase64).toBe("AQID");
        const attachment: AttachmentRecord = {
          id: asAttachmentId("att_det_1"),
          workspaceId: asWorkspaceId("ws_1"),
          filename: "test.bin",
          mimeType: "application/octet-stream",
          byteSize: 3,
          sha256: "sha_123",
          storageKey: "attachments/att_det_1.bin",
          createdAt: "2026-12-07T00:00:00.000Z",
          extractedText: null,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        };
        return Promise.resolve(
          new Response(JSON.stringify({ attachment }), {
            status: 201,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            workspaceId: asWorkspaceId("ws_1"),
            serverInstanceId: "srv_1",
            principalKind: "token",
            tokenId: "tok_1",
            userId: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    };

    const httpTransport = createMobileHttpTransport({
      getServerBaseUrl: () => "https://notes.example.com/",
      getSecureToken: () => Promise.resolve("kc_secret_token"),
      fetchImpl: mockFetch,
      offlinePauseThreshold: 2,
      onFetchStatusChange: (next) => {
        statuses.push(next);
      },
      onAuthError: (err) => {
        authErrors.push(err);
      },
    });
    const transport = createSdkSyncTransport(
      new InkadeClient({
        baseUrl: "https://notes.example.com/",
        preferJsonAttachmentUpload: true,
        fetch: httpTransport.fetch,
      }),
    );

    expect(httpTransport.getFetchStatus()).toBe("idle");
    const whoami = await transport.whoami?.();
    expect(whoami?.actorKey).toBe("token:tok_1");
    expect(capturedRequests[0]?.auth).toBe("Bearer kc_secret_token");
    expect(statuses.slice(0, 2)).toEqual(["fetching", "idle"]);

    // Binary chunk & JSON-encoded deterministic attachment upload bypass httpBodyStream loss.
    await transport.uploadBlobChunk("abc", 0, 2, new Uint8Array([1, 2, 3, 4]));
    const uploaded = await transport.uploadAttachment({
      id: asAttachmentId("att_det_1"),
      filename: "test.bin",
      mimeType: "application/octet-stream",
      bytes: new Uint8Array([1, 2, 3]),
      sha256: "sha_123",
    });
    expect(uploaded.attachment.id).toBe(asAttachmentId("att_det_1"));

    // Consecutive network failures transition retrying -> offline_paused.
    mode = "net_fail";
    const netErr1 = await transport.whoami?.().catch((err: unknown) => err);
    expect(netErr1).toBeInstanceOf(Error);
    expect(httpTransport.getFetchStatus()).toBe("retrying");
    const netErr2 = await transport.whoami?.().catch((err: unknown) => err);
    expect(netErr2).toBeInstanceOf(Error);
    expect(httpTransport.getFetchStatus()).toBe("offline_paused");

    // 401 SESSION_EXPIRED -> session_expired
    mode = "expired";
    const expiredErr = await transport.whoami?.().catch((err: unknown) => err);
    expect(expiredErr).toBeInstanceOf(InkadeApiError);
    expect(httpTransport.getFetchStatus()).toBe("session_expired");
    expect(authErrors.at(-1)?.kind).toBe("session_expired");

    // 401 TOKEN_REVOKED -> revoked
    mode = "revoked";
    const revokedErr = await transport.whoami?.().catch((err: unknown) => err);
    expect(revokedErr).toBeInstanceOf(InkadeApiError);
    expect(httpTransport.getFetchStatus()).toBe("revoked");
    expect(authErrors.at(-1)?.kind).toBe("token_revoked");

    expect(decodeBase64ToUint8Array("AQID")).toEqual(new Uint8Array([1, 2, 3]));
    expect(resolveFetchStatusTranslationKey("idle")).toBe("sync.statusIdle");
    expect(resolveFetchStatusTranslationKey("fetching")).toBe("sync.statusSyncing");
    expect(resolveFetchStatusTranslationKey("offline_paused")).toBe("sync.statusOffline");
    expect(resolveFetchStatusTranslationKey("session_expired")).toBe("sync.statusSessionExpired");
    expect(resolveFetchStatusTranslationKey("revoked")).toBe("sync.statusRevoked");
  });

  test("native scheme policy guard enforces GET/HEAD allowlist, blocks path traversal & /api/v1/sync/push, and keeps editor bootstrap token-free", () => {
    expect(resolveOfflineShellOrigin("ios")).toBe(OFFLINE_SHELL_IOS_ORIGIN);
    expect(resolveOfflineShellOrigin("android")).toBe(OFFLINE_SHELL_ANDROID_ORIGIN);

    expect(isAllowedOfflineSchemeMethod("GET")).toBe(true);
    expect(isAllowedOfflineSchemeMethod("head")).toBe(true);
    expect(isAllowedOfflineSchemeMethod("POST")).toBe(false);
    expect(isAllowedOfflineSchemeMethod("PUT")).toBe(false);
    expect(isAllowedOfflineSchemeMethod("PATCH")).toBe(false);
    expect(isAllowedOfflineSchemeMethod("DELETE")).toBe(false);

    expect(isOfflineShellPathAllowed("/index.html")).toBe(true);
    expect(isOfflineShellPathAllowed("/assets/app.js")).toBe(true);
    expect(isOfflineShellPathAllowed("/daily")).toBe(true);
    expect(isOfflineShellPathAllowed("/api/v1/attachments/att_123/download")).toBe(true);

    expect(isOfflineShellPathAllowed("/../secret")).toBe(false);
    expect(isOfflineShellPathAllowed("/%2e%2e/secret")).toBe(false);
    expect(isOfflineShellPathAllowed("/%252e%252e/secret")).toBe(false);
    expect(isOfflineShellPathAllowed("/assets\\secret")).toBe(false);
    expect(isOfflineShellPathAllowed("/api/v1/sync/push")).toBe(false);
    expect(isOfflineShellPathAllowed("/api/v1/documents")).toBe(false);
    expect(isOfflineShellPathAllowed("/api/v1/attachments/att_123/metadata")).toBe(false);

    const iosEntry = resolveWebViewShellEntry({
      serverBaseUrl: "https://notes.example.com",
      platform: "ios",
      bundledShellOrigin: OFFLINE_SHELL_IOS_ORIGIN,
      initialPath: "/daily",
    });
    expect(iosEntry).toEqual({
      uri: "inkade-app://localhost/daily",
      isBundledOffline: true,
      bundledOrigin: "inkade-app://localhost",
    });
    expect(
      classifyWebViewNavigation("inkade-app://localhost/inbox", "https://notes.example.com", {
        bundledOrigin: OFFLINE_SHELL_IOS_ORIGIN,
      }),
    ).toBe("allow_in_webview");
    expect(
      classifyWebViewNavigation(
        "https://appassets.androidplatform.net/assets/index.js",
        "https://notes.example.com",
        { bundledOrigin: OFFLINE_SHELL_ANDROID_ORIGIN },
      ),
    ).toBe("allow_in_webview");
    expect(
      classifyWebViewNavigation("https://example.com/article", "https://notes.example.com", {
        bundledOrigin: OFFLINE_SHELL_IOS_ORIGIN,
      }),
    ).toBe("open_external");

    // Editor bootstrap script MUST NEVER inject Bearer tokens, mount __INKADE_MOBILE_BRIDGE__, or override window.fetch.
    const script = buildMobileEditorBootstrapScript({
      platform: "ios",
      locale: "zh-CN",
    });
    expect(script).not.toContain("inkade:auth-token");
    expect(script).not.toContain("window.fetch");
    expect(script).not.toContain("__INKADE_MOBILE_BRIDGE__");
    expect(script).not.toContain("__INKADE_MOBILE_SHELL__");

    const storage = new Map<string, string>();
    const originalFetch = () => Promise.resolve(new Response("ok"));
    const mockWindow: {
      fetch: typeof originalFetch;
      __INKADE_MOBILE_SHELL__?: Record<string, unknown>;
      __INKADE_MOBILE_BRIDGE__?: Record<string, unknown>;
      localStorage: {
        getItem(k: string): string | null;
        setItem(k: string, v: string): void;
        removeItem(k: string): void;
      };
    } = {
      fetch: originalFetch,
      localStorage: {
        getItem: (k) => storage.get(k) ?? null,
        setItem: (k, v) => {
          storage.set(k, v);
        },
        removeItem: (k) => {
          storage.delete(k);
        },
      },
    };
    const mockDoc = { documentElement: { dataset: {} as Record<string, string> } };
    runInNewContext(script, { window: mockWindow, document: mockDoc });
    expect(storage.get("inkade:auth-token")).toBeUndefined();
    expect(storage.get("inkade:locale")).toBe("zh-CN");
    expect(mockWindow.fetch).toBe(originalFetch);
    expect(mockWindow.__INKADE_MOBILE_SHELL__).toBeUndefined();
    expect(mockWindow.__INKADE_MOBILE_BRIDGE__).toBeUndefined();
    expect(mockDoc.documentElement.dataset.mobileEditor).toBe("true");
    expect(mockDoc.documentElement.dataset.mobilePlatform).toBe("ios");
  });

  test("syncWebDistDirectory deterministically copies built static shell and legacy storage/bridge files are deleted", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "inkade-mobile-dist-"));
    try {
      const sourceDir = join(tempRoot, "web-dist");
      const targetDir = join(tempRoot, "mobile-dist");

      expect(() => syncWebDistDirectory({ sourceDir, targetDir })).toThrow(
        "Missing built web shell",
      );

      mkdirSync(join(sourceDir, "assets"), { recursive: true });
      writeFileSync(
        join(sourceDir, "index.html"),
        '<!doctype html><html><body><script src="./mobile-editor-init.js"></script></body></html>',
      );
      writeFileSync(join(sourceDir, "mobile-editor-init.js"), "document.documentElement.dataset.mobileEditor='true';");
      writeFileSync(join(sourceDir, "assets/app.js"), "console.log('inkade');");

      mkdirSync(targetDir, { recursive: true });
      writeFileSync(join(targetDir, "stale.txt"), "remove me");

      const result = syncWebDistDirectory({ sourceDir, targetDir });
      expect(result.copiedFiles).toBe(3);
      expect(existsSync(join(targetDir, "index.html"))).toBe(true);
      expect(existsSync(join(targetDir, "assets/app.js"))).toBe(true);
      expect(existsSync(join(targetDir, "stale.txt"))).toBe(false);

      // Fail-closed: a full Web PWA source (service worker) must never be bundled into the app.
      writeFileSync(join(sourceDir, "sw.js"), "self.addEventListener('fetch', () => {});");
      expect(() => syncWebDistDirectory({ sourceDir, targetDir })).toThrow(/Refusing to use/);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }

    const legacyFile = join(import.meta.dir, "..", "storage", ["sqlite-offline", "backend.ts"].join("-"));
    expect(existsSync(legacyFile)).toBe(false);
    const legacyBridge = join(import.meta.dir, "..", "api", ["native-http", "bridge.ts"].join("-"));
    expect(existsSync(legacyBridge)).toBe(false);
  });

  test("createExpoSqliteExecutor queues concurrent exclusive transactions FIFO and routes statements through the tx handle", async () => {
    const events: string[] = [];
    const txStatements: string[] = [];
    let inExclusiveTx = false;
    const db = new Database(":memory:");
    db.exec("CREATE TABLE items (id TEXT PRIMARY KEY);");

    const target: ExpoSqliteStatementTarget = {
      execAsync: (source) => {
        db.exec(source);
        return Promise.resolve();
      },
      runAsync: (source, params) => {
        const res = db.query(source).run(...params);
        return Promise.resolve({ changes: res.changes, lastInsertRowId: Number(res.lastInsertRowid) });
      },
      getFirstAsync: <T>(source: string, params: ExpoSqliteBindValue[]) =>
        Promise.resolve((db.query(source).get(...params) as T | undefined) ?? null),
      getAllAsync: <T>(source: string, params: ExpoSqliteBindValue[]) =>
        Promise.resolve(db.query(source).all(...params) as T[]),
    };

    // The exclusive handle is a distinct object: only statements routed to it are recorded.
    const txnTarget: ExpoSqliteStatementTarget = {
      execAsync: (source) => {
        txStatements.push(source);
        db.exec(source);
        return Promise.resolve();
      },
      runAsync: (source, params) => {
        txStatements.push(source);
        const res = db.query(source).run(...params);
        return Promise.resolve({ changes: res.changes, lastInsertRowId: Number(res.lastInsertRowid) });
      },
      getFirstAsync: <T>(source: string, params: ExpoSqliteBindValue[]) => {
        txStatements.push(source);
        return Promise.resolve((db.query(source).get(...params) as T | undefined) ?? null);
      },
      getAllAsync: <T>(source: string, params: ExpoSqliteBindValue[]) => {
        txStatements.push(source);
        return Promise.resolve(db.query(source).all(...params) as T[]);
      },
    };

    const expoDb: ExpoSqliteDatabaseLike = {
      ...target,
      async withExclusiveTransactionAsync(task) {
        if (inExclusiveTx) {
          throw new Error("database is locked (concurrent exclusive transactions overlapped)");
        }
        inExclusiveTx = true;
        db.exec("BEGIN IMMEDIATE");
        try {
          await task(txnTarget);
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        } finally {
          inExclusiveTx = false;
        }
      },
    };

    const executor = createExpoSqliteExecutor(expoDb);
    let signalFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      signalFirstStarted = resolve;
    });

    const first = executor
      .transaction?.(async (tx) => {
        events.push("tx1:start");
        await tx.run("INSERT INTO items (id) VALUES (?)", ["a"]);
        signalFirstStarted();
        await Bun.sleep(15);
        events.push("tx1:throw");
        throw new Error("tx1 failure");
      })
      .catch((err: unknown) => err);

    await firstStarted;
    const second = executor.transaction?.(async (tx) => {
      events.push("tx2:start");
      await tx.run("INSERT INTO items (id) VALUES (?)", ["b"]);
      events.push("tx2:end");
    });

    const firstError = await first;
    expect(firstError).toBeInstanceOf(Error);
    expect((firstError as Error).message).toBe("tx1 failure");
    await second;

    // tx2 never auto-joined tx1, so tx1's rollback cannot discard tx2's commit.
    expect(events).toEqual(["tx1:start", "tx1:throw", "tx2:start", "tx2:end"]);
    const rows = await executor.all<{ id: string }>("SELECT id FROM items ORDER BY id ASC");
    expect(rows.map((r) => r.id)).toEqual(["b"]);

    // Every in-transaction statement went through the dedicated tx handle, never the database.
    expect(txStatements.filter((sql) => sql.includes("INSERT INTO items"))).toHaveLength(2);
  });

  test("with-android-offline-webview plugin injects InkadeOfflineWebViewPackage idempotently", async () => {
    const pluginMod = (await import("../../plugins/with-android-offline-webview.js")) as unknown as {
      buildOfflineWebViewPackageKotlin: (pkg: string) => string;
      buildSystemBarsModuleKotlin: (pkg: string) => string;
      applyOfflineWebViewMainApplication: (src: string, pkg: string) => string;
    };

    const kotlinSource = pluginMod.buildOfflineWebViewPackageKotlin("app.inkade.mobile");
    expect(kotlinSource).toContain("class InkadeOfflineWebViewClient");
    expect(kotlinSource).toContain("class InkadeOfflineWebViewManager");
    expect(kotlinSource).toContain("override fun addEventEmitters");
    expect(kotlinSource).toContain("InkadeOfflineAssetHandler.getInstance");
    expect(kotlinSource).toContain("listOf(InkadeSystemBarsModule(reactContext))");
    expect(kotlinSource).not.toContain("appassets.androidplatform.net/*");

    const systemBarsSource = pluginMod.buildSystemBarsModuleKotlin("app.inkade.mobile");
    expect(systemBarsSource).toContain("class InkadeSystemBarsModule");
    expect(systemBarsSource).toContain("ExtraWindowEventListener");
    expect(systemBarsSource).toContain("addExtraWindowEventListener(this)");
    expect(systemBarsSource).toContain("removeExtraWindowEventListener(this)");
    expect(systemBarsSource).toContain("Collections.newSetFromMap(WeakHashMap<Window, Boolean>())");
    expect(systemBarsSource).toContain("WindowCompat.getInsetsController(window, window.decorView)");
    expect(systemBarsSource).toContain("controller.isAppearanceLightNavigationBars = !isDark");
    expect(systemBarsSource).toContain("fun syncAppearance(isDark: Boolean)");
    expect(systemBarsSource).toContain("fun setModalBlurEnabled(enabled: Boolean)");
    expect(systemBarsSource).toContain("Build.VERSION_CODES.S");
    expect(systemBarsSource).toContain("windowManager.isCrossWindowBlurEnabled");
    expect(systemBarsSource).toContain("WindowManager.LayoutParams.FLAG_BLUR_BEHIND");
    expect(systemBarsSource).toContain("blurBehindRadius = blurRadiusPx");
    expect(systemBarsSource).toContain("window.setBackgroundBlurRadius(0)");
    expect(systemBarsSource).toContain("25f");
    expect(systemBarsSource).toContain("25dp");
    expect(systemBarsSource).toContain("UiThreadUtil.runOnUiThread { applyModalBlur(window) }");
    const checkedInKotlinPath = join(
      import.meta.dir,
      "../../android/app/src/main/java/app/inkade/mobile/InkadeSystemBarsModule.kt",
    );
    // `apps/mobile/android/` is gitignored, so local prebuild parity is only asserted when present.
    if (existsSync(checkedInKotlinPath)) {
      expect(systemBarsSource).toBe(await Bun.file(checkedInKotlinPath).text());
    }
    const systemBarsOpenComments = systemBarsSource.match(/\/\*/g) ?? [];
    const systemBarsCloseComments = systemBarsSource.match(/\*\//g) ?? [];
    expect(systemBarsOpenComments.length).toBe(systemBarsCloseComments.length);
    // Ensure KDoc block comment markers stay balanced (Kotlin nests /* inside /** ... */)
    const openComments = kotlinSource.match(/\/\*/g) ?? [];
    const closeComments = kotlinSource.match(/\*\//g) ?? [];
    expect(openComments.length).toBe(closeComments.length);

    const sampleMainApplication = `package app.inkade.mobile

class MainApplication : Application(), ReactApplication {
  override val reactHost: ReactHost by lazy {
    ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
        }
    )
  }
}`;
    const once = pluginMod.applyOfflineWebViewMainApplication(
      sampleMainApplication,
      "app.inkade.mobile",
    );
    expect(once).toContain("add(InkadeOfflineWebViewPackage())");
    const twice = pluginMod.applyOfflineWebViewMainApplication(once, "app.inkade.mobile");
    expect(twice).toBe(once);

    const iosPluginMod = (await import("../../plugins/with-ios-web-dist.js")) as unknown as {
      buildIosWebDistShellScript: () => string;
    };
    const iosScript = iosPluginMod.buildIosWebDistShellScript();
    expect(iosScript).toContain("assets/web-dist");
    expect(iosScript).toContain("${BUILT_PRODUCTS_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/web-dist");
    expect(iosScript).not.toContain("\n");
  });

  test("with-android-offline-webview plugin writes deterministic Kotlin sources into a clean Android project", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pluginMod = require("../../plugins/with-android-offline-webview.js") as {
      (config: Record<string, unknown>): {
        mods?: {
          android?: {
            dangerous?: (mod: Record<string, unknown>) => Promise<Record<string, unknown>>;
          };
        };
      };
      buildOfflineWebViewPackageKotlin: (pkg: string) => string;
      buildSystemBarsModuleKotlin: (pkg: string) => string;
    };
    const tempRoot = mkdtempSync(join(tmpdir(), "inkade-android-plugin-"));
    try {
      const configured = pluginMod({
        name: "Inkade",
        slug: "inkade",
        android: { package: "app.inkade.mobile" },
      });
      const dangerousMod = configured.mods?.android?.dangerous;
      if (typeof dangerousMod !== "function") {
        throw new Error("with-android-offline-webview did not register an Android dangerous mod");
      }
      const modInput = {
        modRequest: {
          projectRoot: tempRoot,
          platformProjectRoot: tempRoot,
          projectName: "Inkade",
        },
        modResults: undefined,
        modRawConfig: { name: "Inkade", slug: "inkade" },
      };
      await dangerousMod(modInput);

      const packageDir = join(
        tempRoot,
        "app",
        "src",
        "main",
        "java",
        "app",
        "inkade",
        "mobile",
      );
      const systemBarsPath = join(packageDir, "InkadeSystemBarsModule.kt");
      const webViewPackagePath = join(packageDir, "InkadeOfflineWebViewPackage.kt");
      const firstSystemBars = await Bun.file(systemBarsPath).text();
      const firstWebViewPackage = await Bun.file(webViewPackagePath).text();
      expect(firstSystemBars).toBe(pluginMod.buildSystemBarsModuleKotlin("app.inkade.mobile"));
      expect(firstWebViewPackage).toBe(
        pluginMod.buildOfflineWebViewPackageKotlin("app.inkade.mobile"),
      );

      // Re-running prebuild must rewrite both generated Kotlin files byte-identically.
      await dangerousMod(modInput);
      expect(await Bun.file(systemBarsPath).text()).toBe(firstSystemBars);
      expect(await Bun.file(webViewPackagePath).text()).toBe(firstWebViewPackage);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("pre-release mobile isolation, share-intent sanitization, whoami binding, and offline routing", () => {
    // 1. Namespace-scoped SQLite filenames isolate accounts/servers cleanly
    expect(resolveMobileSyncDbName("default")).toBe("inkade-mobile-sync.db");
    expect(resolveMobileSyncDbName("ns_user_a")).not.toBe(resolveMobileSyncDbName("ns_user_b"));

    // 2. capture-intent strips javascript:/data: URLs even when target is explicit
    const dangerousIntent = parseCaptureIncomingParams({
      target: "clip",
      url: "javascript:alert(1)",
      text: "body note",
    });
    expect(dangerousIntent.url).toBe("");
    expect(dangerousIntent.detectedUrl).toBeNull();

    // 3. whoami cache preserves serverInstanceId and rejects mismatched server/authMode bindings
    const sampleWhoami = validateWhoAmIScopeResponse({
      workspaceId: "ws_1",
      serverInstanceId: "srv_prod_01",
      principalKind: "user",
      tokenId: null,
      tokenName: "Alice",
      userId: "usr_alice",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "write",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        allowedTrustTiers: null,
        denyHardDelete: false,
      },
    });
    expect(sampleWhoami?.serverInstanceId).toBe("srv_prod_01");
    if (sampleWhoami) {
      saveCachedWhoami(sampleWhoami, { baseUrl: "https://server-a.example.com", authMode: "token" });
      expect(
        loadCachedWhoami({ baseUrl: "https://server-a.example.com", authMode: "token" })
          ?.serverInstanceId,
      ).toBe("srv_prod_01");
      expect(
        loadCachedWhoami({ baseUrl: "https://server-b.example.com", authMode: "token" }),
      ).toBeNull();
      expect(
        loadCachedWhoami({ baseUrl: "https://server-a.example.com", authMode: "local-auto" }),
      ).toBeNull();
      clearCachedWhoami();
    }

    // 4. Oversize dead-letter markdown formatting adds truncation notice without blowing clipboard
    const hugeMarkdown = formatSyncDeadLetterAsMarkdown({
      mutationId: "mut_huge",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: "doc:doc_huge",
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_huge"),
        payload: {
          spaceId: asSpaceId("spc_1"),
          kind: "article",
          title: "Huge",
          contentMarkdown: "x".repeat(70_000),
          tags: [],
        },
      },
      errorCode: "PAYLOAD_TOO_LARGE",
      errorMessage: "Too big",
      failedAt: "2026-12-01T00:00:00.000Z",
      retryable: false,
    });
    expect(hugeMarkdown.length).toBeLessThan(70_000);
    expect(hugeMarkdown).toContain("truncated");

    // 5. Offline search navigation path routes to native /doc/:id and bundled mobile-editor stays in WebView
    const docRoute = buildMobileDocumentRoutePath("doc_offline_01");
    expect(docRoute).toBe("/doc/doc_offline_01");
    expect(docRoute.startsWith("/documents/")).toBe(false);
    expect(
      classifyWebViewNavigation(
        `${OFFLINE_SHELL_ANDROID_ORIGIN}/mobile-editor/doc_offline_01`,
        "http://192.168.1.50:3456",
        { bundledOrigin: OFFLINE_SHELL_ANDROID_ORIGIN },
      ),
    ).toBe("allow_in_webview");
  });

  test("Android Release config plugin pins HTTPS-only network security config and registers InkadeOfflineWebViewPackage", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require("../../plugins/with-android-offline-webview.js") as ((
      cfg: Record<string, unknown>,
    ) => {
      mods?: {
        android?: {
          manifest?: (
            mod: Record<string, unknown>,
          ) =>
            | Promise<{ modResults: { manifest: { application: Array<{ $: Record<string, string> }> } } }>
            | { modResults: { manifest: { application: Array<{ $: Record<string, string> }> } } };
        };
      };
    }) & {
      applyOfflineWebViewMainApplication: (contents: string, pkg: string) => string;
    };

    const configured = plugin({
      name: "Inkade",
      slug: "inkade",
      android: { package: "app.inkade.mobile" },
    });
    const manifestMod = configured.mods?.android?.manifest;
    expect(typeof manifestMod).toBe("function");
    const modInput = {
      modResults: { manifest: { application: [{ $: {} as Record<string, string> }] } },
      modRequest: { platformProjectRoot: "/tmp/unused" },
    };
    modInput.modResults.manifest.application[0]!.$["android:usesCleartextTraffic"] = "true";
    const updated = await manifestMod!(modInput);
    const applicationAttributes = updated.modResults.manifest.application[0]?.$ ?? {};
    expect(applicationAttributes["android:usesCleartextTraffic"]).toBeUndefined();
    expect(applicationAttributes["android:networkSecurityConfig"]).toBe(
      "@xml/network_security_config",
    );

    const securityXmlPlugin = plugin as unknown as {
      buildNetworkSecurityConfigXml: (options?: { cleartextDomains?: string[] }) => string;
    };
    const securityXml = securityXmlPlugin.buildNetworkSecurityConfigXml();
    expect(securityXml).toContain('<base-config cleartextTrafficPermitted="false">');
    expect(securityXml).toContain(">10.0.2.2</domain>");

    const sampleMainApp = [
      "package app.inkade.mobile",
      "class MainApplication : Application() {",
      "  override fun getPackages() = PackageList(this).packages.apply {",
      "  }",
      "}",
    ].join("\n");
    const patched = plugin.applyOfflineWebViewMainApplication(sampleMainApp, "app.inkade.mobile");
    expect(patched).toContain("add(InkadeOfflineWebViewPackage())");
  });

  test("purgeAllMobileSyncStores wipes Account A replica, outbox, and FTS5 hits so switching to Account B has zero cross-account bleed", async () => {
    resetMockSqliteDbs();
    resetMockOfflineShellState();
    installOfflineShellNativeMock();
    installExpoSqliteMock();

    const nsA = "ns_purge_account_a";
    const storesA = await getSharedMobileSyncStores(nsA);
    const docIdA = await seedLocalFirstInboxDoc(storesA, {
      documentId: asDocumentId("doc_account_a_secret"),
      clientId: "cli_mobile_a",
      workspaceId: asWorkspaceId("ws_a"),
      spaceId: asSpaceId("spc_a"),
      title: "Account A Confidential Outbox",
      contentMarkdown: "Confidential payload AlphaSecret99",
      tags: ["secret"],
    });
    expect((await storesA.outboxStore.listMutations()).length).toBeGreaterThanOrEqual(1);
    expect(await storesA.replicaStore.getEntity("document", docIdA)).not.toBeNull();
    expect((await queryMobileOfflineSearch(storesA, "AlphaSecret99")).length).toBeGreaterThanOrEqual(1);

    // Purge all mobile sync stores as invoked on signOutMobileSession / server switch
    await purgeAllMobileSyncStores([nsA]);

    // Closed handle rejects subsequent reads/writes; reopening yields an empty fresh DB.
    await expectRejectsMatching(storesA.outboxStore.listMutations(), /closed/i);
    await expectRejectsMatching(storesA.replicaStore.getEntity("document", docIdA), /closed/i);
    await expectRejectsMatching(queryMobileOfflineSearch(storesA, "AlphaSecret99"), /closed/i);

    const reopenedA = await getSharedMobileSyncStores(nsA);
    expect(await reopenedA.outboxStore.listMutations()).toEqual([]);
    expect(await reopenedA.replicaStore.getEntity("document", docIdA)).toBeNull();
    expect(await queryMobileOfflineSearch(reopenedA, "AlphaSecret99")).toEqual([]);

    // Persisted registry purge: even if caller only passes Account B's namespace, Account A's
    // previously recorded SQLite DB is discovered from the registry and wiped.
    const nsPrev = "ns_registry_prev_account";
    const nsNext = "ns_registry_next_account";
    const prevStores = await getSharedMobileSyncStores(nsPrev);
    const prevDocId = await seedLocalFirstInboxDoc(prevStores, {
      documentId: asDocumentId("doc_prev_account_secret"),
      clientId: "cli_prev",
      workspaceId: asWorkspaceId("ws_prev"),
      spaceId: asSpaceId("spc_prev"),
      title: "Prev Account Secret",
      contentMarkdown: "RegistryPersistedSecret42",
      tags: [],
    });
    expect(await queryMobileOfflineSearch(prevStores, "RegistryPersistedSecret42")).toHaveLength(1);

    await purgeAllMobileSyncStores([nsNext]);
    await expectRejectsMatching(prevStores.replicaStore.getEntity("document", prevDocId), /closed/i);
    await expectRejectsMatching(prevStores.outboxStore.listMutations(), /closed/i);
    await expectRejectsMatching(queryMobileOfflineSearch(prevStores, "RegistryPersistedSecret42"), /closed/i);

    const reopenedPrev = await getSharedMobileSyncStores(nsPrev);
    expect(await reopenedPrev.replicaStore.getEntity("document", prevDocId)).toBeNull();
    expect(await reopenedPrev.outboxStore.listMutations()).toEqual([]);
    expect(await queryMobileOfflineSearch(reopenedPrev, "RegistryPersistedSecret42")).toEqual([]);

    await purgeAllMobileSyncStores([nsA, nsPrev, nsNext]);
    resetMockSqliteDbs();
  });

  test("clearOfflineShellWebViewStorage reports boolean outcome and setConnectionError clears whoamiCache", async () => {
    let clearedCount = 0;
    expect(
      await clearOfflineShellWebViewStorage({
        hasBundledWebDist: () => Promise.resolve(true),
        configure: () => Promise.resolve(),
        performHttpRequest: () => Promise.reject(new Error("unused")),
        clearWebViewStorage: () => {
          clearedCount += 1;
          return Promise.resolve(true);
        },
      }),
    ).toBe(true);
    expect(clearedCount).toBe(1);
    expect(await clearOfflineShellWebViewStorage(null)).toBe(false);

    // setConnectionError (bootstrap 401/403 endpoint) must wipe cached whoami identity
    const validWhoami = validateWhoAmIScopeResponse({
      workspaceId: "ws_err",
      principalKind: "user",
      tokenId: null,
      tokenName: "Alice",
      userId: "usr_alice",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "write",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        allowedTrustTiers: null,
        denyHardDelete: false,
      },
    });
    expect(validWhoami).not.toBeNull();
    saveCachedWhoami(validWhoami!, { baseUrl: "https://err.example.com", authMode: "token" });
    expect(loadCachedWhoami({ baseUrl: "https://err.example.com", authMode: "token" })).not.toBeNull();
    useAppStore.getState().setConnectionError("Token revoked");
    expect(loadCachedWhoami({ baseUrl: "https://err.example.com", authMode: "token" })).toBeNull();
    clearCachedWhoami();
  });

  test("Android 15 edge-to-edge IME inset calculation includes bottom safe area and safety margin", () => {
    // Android 15 edge-to-edge (1080x2400 @ 420dpi => 914.3dp height):
    // endCoordinates.height (312dp) omits the 24dp gesture navigation bar, while real IME top is 577.9dp.
    const inset = resolveAndroidKeyboardInset({
      endCoordinatesHeight: 312,
      endCoordinatesScreenY: 578,
      screenHeight: 914,
      bottomSafeAreaInset: 24,
    });
    // Must cover at least the full distance from screen bottom to IME top (914 - 578 = 336dp)
    expect(inset).toBeGreaterThanOrEqual(336);
    expect(
      resolveAndroidKeyboardInset({
        endCoordinatesHeight: 0,
        endCoordinatesScreenY: 914,
        screenHeight: 914,
        bottomSafeAreaInset: 24,
      }),
    ).toBe(0);

    expect(resolveConnectScrollBottomPadding({ keyboardInset: 336, bottomSafeAreaInset: 24 })).toBe(48);
    expect(resolveConnectScrollBottomPadding({ keyboardInset: 0, bottomSafeAreaInset: 24 })).toBe(48);
    expect(resolveConnectScrollBottomPadding({ keyboardInset: 336, bottomSafeAreaInset: 0 })).toBe(40);
  });
});

describe("P0-01 mobile multi-namespace unsynced inspection", () => {
  const INSPECT_DOC_ID = asDocumentId("doc_inspect_unsynced");

  function makePendingMutation(mutationId: string) {
    return {
      mutationId,
      clientId: "cli_inspect",
      clientSeq: 1,
      partitionKey: `doc:${INSPECT_DOC_ID}`,
      dependsOn: [],
      op: {
        op: "prose.patch" as const,
        documentId: INSPECT_DOC_ID,
        baseVersion: 1,
        baseContentSha256: "f".repeat(64),
        contentMarkdown: `${mutationId} pending body`,
        contentSha256: "0".repeat(64),
        referencedAttachmentIds: [],
      },
      status: "pending" as const,
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
  }

  test("inspects every persisted namespace, clears to zero, and fails closed when a known store is unreadable", async () => {
    resetMockSqliteDbs();
    resetMockOfflineShellState();
    installOfflineShellNativeMock();

    const unreadableDbName = "inkade-sync-ns_inspect_unreadable.db";
    try {
      void mock.module("expo-sqlite", () => ({
        openDatabaseAsync: (dbName: string) =>
          dbName === unreadableDbName
            ? Promise.reject(new Error(`SQLite database is unreadable: ${dbName}`))
            : Promise.resolve(openInMemoryExpoSqlite(dbName)),
        deleteDatabaseAsync: (dbName: string) => deleteInMemoryExpoSqlite(dbName),
      }));

      const activeNs = "ns_inspect_active";
      const historyNs = "ns_inspect_history";
      const active = await getSharedMobileSyncStores(activeNs);
      // A namespace the current session never opens, only remembered from a previous run.
      const history = await getSharedMobileSyncStores(historyNs);

      await active.outboxStore.enqueue(makePendingMutation("mut_inspect_active_1"));
      await history.outboxStore.putDeadLetter({
        mutationId: "mut_inspect_history_dead_1",
        clientId: "cli_inspect",
        clientSeq: 2,
        partitionKey: `doc:${INSPECT_DOC_ID}`,
        dependsOn: [],
        op: {
          op: "prose.patch",
          documentId: INSPECT_DOC_ID,
          baseVersion: 1,
          baseContentSha256: "f".repeat(64),
          contentMarkdown: "historical dead letter body",
          contentSha256: "1".repeat(64),
          referencedAttachmentIds: [],
        },
        errorCode: "VALIDATION_FAILED",
        errorMessage: "rejected",
        failedAt: "2026-12-01T00:00:00.000Z",
        retryable: false,
        groupId: null,
        derivedFromMutationId: null,
      });
      await history.outboxStore.putPendingBlob({
        attachmentId: asAttachmentId("att_inspect_history_1"),
        documentId: INSPECT_DOC_ID,
        filename: "history.png",
        mimeType: "image/png",
        byteSize: 2,
        sha256: "3".repeat(64),
        bytes: new Uint8Array([9, 8]),
        status: "pending_upload",
        createdAt: "2026-12-01T00:00:00.000Z",
        orphanedAt: null,
      });

      const blockedReport = await inspectAllMobileSyncUnsyncedData([activeNs]);
      expect(blockedReport).toMatchObject({
        blocked: true,
        pendingCount: 1,
        conflictCount: 0,
        deadLetterCount: 1,
        pendingBlobCount: 1,
        mergeReviewCount: 0,
        inspectionErrors: 0,
        totalCount: 3,
      });

      // Clearing every namespace flips the same inspection back to a clean, non-blocking report.
      await purgeAllMobileSyncStores([activeNs]);
      const clearedReport = await inspectAllMobileSyncUnsyncedData([activeNs]);
      expect(clearedReport.blocked).toBe(false);
      expect(clearedReport.totalCount).toBe(0);
      expect(clearedReport.inspectionErrors).toBe(0);

      // A known persisted namespace whose SQLite handle cannot be opened must fail closed.
      writeKvString(MOBILE_KV_KEYS.syncKnownNamespaces, JSON.stringify([unreadableDbName]));
      const failedReport = await inspectAllMobileSyncUnsyncedData([activeNs]);
      expect(failedReport.blocked).toBe(true);
      expect(failedReport.inspectionErrors).toBeGreaterThanOrEqual(1);
      expect(failedReport.totalCount).toBe(failedReport.inspectionErrors);

      // The same purge path also drops the unreadable registry entry, so later sessions stay clean.
      await purgeAllMobileSyncStores([activeNs]);
      const recoveredReport = await inspectAllMobileSyncUnsyncedData([activeNs]);
      expect(recoveredReport.blocked).toBe(false);
      expect(recoveredReport.inspectionErrors).toBe(0);
    } finally {
      installExpoSqliteMock();
    }
  });

  test("preserves V3 prose.patch semantics, canonical object_blob blobId, and custom:* replica entries cleanly", async () => {
    const stores = await createSharedBunStores("ns_v3_mobile_boundaries");
    const docId = asDocumentId("doc_v3_prose_1");
    const attId = asAttachmentId("att_v3_blob_1");
    const baseBody = "# Base Revision\n\nOriginal copy.";
    const nextBody = "# Base Revision\n\nOffline updated paragraph.";
    const nowIso = "2026-12-09T09:00:00.000Z";

    const proseRecord = await enqueueWithCompaction(stores.outboxStore, {
      clientId: "cli_mobile_v3",
      nowIso,
      nowMs: Date.parse(nowIso),
      op: {
        op: "prose.patch",
        documentId: docId,
        baseVersion: 4,
        baseContentSha256: sha256Hex(baseBody),
        contentMarkdown: nextBody,
        contentSha256: sha256Hex(nextBody),
        referencedAttachmentIds: [attId],
      },
    });
    expect(proseRecord.op.op).toBe("prose.patch");
    if (proseRecord.op.op === "prose.patch") {
      expect(proseRecord.op.baseVersion).toBe(4);
      expect(proseRecord.op.baseContentSha256).toBe(sha256Hex(baseBody));
      expect(proseRecord.op.referencedAttachmentIds).toEqual([attId]);
    }

    const customType: CustomEntityType = "custom:field_log";
    const blobRecord: ObjectBlobRecord = {
      id: asEntityAttachmentId("eat_v3_mobile_1"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_research"),
      objectType: customType,
      objectId: asObjectId("obj_v3_mobile_1"),
      blobId: attId,
      role: "inline",
      source: "explicit",
      sourceRefId: "",
      createdAt: nowIso,
      deletedAt: null,
    };
    const blobMut = await enqueueWithCompaction(stores.outboxStore, {
      clientId: "cli_mobile_v3",
      nowIso,
      nowMs: Date.parse(nowIso) + 10,
      op: {
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: blobRecord.id,
        blobId: blobRecord.blobId,
        targetType: blobRecord.objectType,
        targetId: blobRecord.objectId,
        role: "inline",
      },
    });
    expect(blobMut.op.op).toBe("relation.mutate");

    await stores.replicaStore.applyEntriesMonotonic([
      {
        key: `object_blob:${blobRecord.id}`,
        entityType: "object_blob",
        entityId: blobRecord.id,
        spaceId: blobRecord.spaceId,
        scopeRootType: customType,
        scopeRootId: blobRecord.objectId,
        syncSeq: 1,
        version: null,
        updatedAt: nowIso,
        data: blobRecord,
      },
      {
        key: `${customType}:${blobRecord.objectId}`,
        entityType: customType,
        entityId: blobRecord.objectId,
        spaceId: blobRecord.spaceId,
        scopeRootType: customType,
        scopeRootId: blobRecord.objectId,
        syncSeq: 2,
        version: 1,
        updatedAt: nowIso,
        data: { id: blobRecord.objectId, title: "Field Observation" },
      },
    ]);

    const storedBlob = await stores.replicaStore.getEntity<ObjectBlobRecord>("object_blob", blobRecord.id);
    expect(storedBlob?.data.blobId).toBe(attId);
    expect(storedBlob?.data.objectType).toBe(customType);
    const customList = await stores.replicaStore.listEntities(customType);
    expect(customList.map((entry) => entry.entityId)).toEqual([blobRecord.objectId]);
  });

  test("forced token revocation enforces exact 5-step teardown (0 VACUUM), isolates owner standalone drafts only, and serializes configure vs releaseSqliteDbPath", async () => {
    resetMockSqliteDbs();
    resetMockOfflineShellState();
    resetMobileSessionLifecycleForTesting();
    removeKvKeysByPrefix(MOBILE_KV_PREFIXES.crashDraft);
    removeKvKeysByPrefix(MOBILE_KV_PREFIXES.isolatedPersonalDraft);
    setMobileDraftSafetyControllerForTesting(createMobileDraftSafetyController({ debounceMs: 10_000 }));

    const sequence: string[] = [];
    const seenSql: string[] = [];
    let releasePause!: () => void;
    let queryPaused = false;
    const targetNs = "ns_revocation_order_check";
    const targetDbName = resolveMobileSyncDbName(targetNs);

    installOfflineShellNativeMock({
      onReleaseSqliteDbPath: () => {
        sequence.push("releaseSqliteDbPath");
      },
    });
    installExpoSqliteMock({
      onSql: (_dbName, sql) => {
        seenSql.push(sql);
      },
      beforeQuery: async (dbName, sql) => {
        if (dbName === targetDbName && sql.includes("DELAYED_INFLIGHT_CHECK")) {
          queryPaused = true;
          await new Promise<void>((resolve) => {
            releasePause = resolve;
          });
          sequence.push("settleInFlight");
        }
      },
      onClose: (dbName) => {
        if (dbName === targetDbName) sequence.push("closeAsync");
      },
      onDelete: (dbName) => {
        if (dbName === targetDbName) sequence.push("deleteDatabaseAsync");
      },
    });

    const unregisterInterrupter = registerMobileSyncInterrupter(targetNs, {
      interruptSync: () => {
        sequence.push("interruptSync");
        releasePause();
      },
    });

    try {
      const stores = await getSharedMobileSyncStores(targetNs);
      await stores.outboxStore.enqueue({
        mutationId: "mut_revoked_order_1",
        clientId: "cli_rev_1",
        clientSeq: 1,
        partitionKey: "doc:doc_rev_order",
        dependsOn: [],
        op: {
          op: "prose.patch",
          documentId: asDocumentId("doc_rev_order"),
          baseVersion: 1,
          baseContentSha256: "f".repeat(64),
          contentMarkdown: "secret synced draft",
          contentSha256: "a".repeat(64),
          referencedAttachmentIds: [],
        },
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-12-08T00:00:00.000Z",
        updatedAt: "2026-12-08T00:00:00.000Z",
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });

      const inFlightQuery = stores.executor.all("SELECT 1 /* DELAYED_INFLIGHT_CHECK */");
      while (!queryPaused) {
        await new Promise((r) => setTimeout(r, 2));
      }

      await deleteMobileSyncNamespacePhysically(targetNs, { persisted: true });
      await inFlightQuery;

      expect(sequence).toEqual([
        "releaseSqliteDbPath",
        "interruptSync",
        "settleInFlight",
        "closeAsync",
        "deleteDatabaseAsync",
      ]);
      expect(seenSql.some((sql) => /\bVACUUM\b|secure_delete/i.test(sql))).toBe(false);
      await expectRejectsMatching(stores.outboxStore.listMutations(), /closed/i);

      const reopened = await getSharedMobileSyncStores(targetNs);
      expect(await reopened.outboxStore.listMutations()).toEqual([]);

      // Verify configureOfflineShellNativeConfig slow IPC vs releaseSqliteDbPath serialization
      await purgeAllMobileSyncStores([targetNs]);
      let unblockConfigure!: () => void;
      let configureStarted = false;
      installOfflineShellNativeMock({
        onConfigure: async () => {
          configureStarted = true;
          await new Promise<void>((resolve) => {
            unblockConfigure = resolve;
          });
        },
        onReleaseSqliteDbPath: () => {
          sequence.push("serializedRelease");
        },
      });
      installExpoSqliteMock();
      const slowOpenPromise = getSharedMobileSyncStores("ns_race_ipc");
      while (!configureStarted) {
        await new Promise((r) => setTimeout(r, 2));
      }
      const wipePromise = purgeAllMobileSyncStores(["ns_race_ipc"]);
      unblockConfigure();
      await expectRejectsMatching(slowOpenPromise, /closed/i);
      await wipePromise;
      expect(getMockOfflineShellState().sqliteDbPath).toBeNull();

      // Verify SessionLifecycleController isolates ONLY owner local_standalone drafts and rejects server_replica_edit
      resetMockSqliteDbs();
      resetMockOfflineShellState();
      installOfflineShellNativeMock();
      installExpoSqliteMock();
      resetMobileSessionLifecycleForTesting();

      const ownerEndpoint = "https://notes.example.com";
      useAppStore.getState().setConnectionReady({
        baseUrl: ownerEndpoint,
        authMode: "token",
        token: "tok_owner_revoked",
        whoami: {
          workspaceId: asWorkspaceId("ws_1"),
          principalKind: "token",
          tokenId: "tok_owner_id" as never,
          tokenName: "Mobile",
          userId: null,
          scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
          effectiveSummary: {
            permission: "admin",
            allowedSpaceIds: "*",
            includeDescendants: true,
            tagAllowlist: null,
            allowedEntityTypes: null,
            allowedTrustTiers: null,
            denyHardDelete: false,
          },
          visibleSpaces: [],
        },
      });

      const ownerKey = `${ownerEndpoint}::token:tok_owner_id`;
      getMobileDraftSafetyController().markDirty({
        entityType: "document",
        entityId: "tmp_personal_1",
        ownerKey,
        payload: {
          docId: "tmp_personal_1",
          baseVersion: 0,
          markdown: "# Private Local Scratch",
          title: "Private Local Scratch",
          updatedAt: 1_700_000_005_000,
          origin: "local_standalone",
          derivedFromServerReplica: false,
          serverEntityId: null,
          ownerKey,
        },
      });
      getMobileDraftSafetyController().markDirty({
        entityType: "document",
        entityId: "doc_server_replica_9",
        ownerKey,
        payload: {
          docId: "doc_server_replica_9",
          baseVersion: 4,
          markdown: "# Server Replica Secret Edit",
          title: "Server Replica Secret Edit",
          updatedAt: 1_700_000_006_000,
          origin: "server_replica_edit",
          derivedFromServerReplica: true,
          serverEntityId: "doc_server_replica_9",
          ownerKey,
        },
      });

      const controller = getMobileSessionLifecycleController();
      const identity = controller.getSnapshot().identity!;
      const revOutcome = await controller.handleAuthEvent({
        kind: "token_revoked",
        code: "TOKEN_REVOKED",
        generation: controller.getGeneration(),
        identity: {
          endpoint: identity.endpoint,
          accountId: identity.accountId,
          sessionId: identity.sessionId,
        },
      });

      expect(revOutcome.action).toBe("token_revoked");
      expect(revOutcome.localCleared).toBe(true);
      expect(revOutcome.isolatedDraftIds).toEqual(["tmp_personal_1"]);
      expect(revOutcome.rejectedCandidateCount).toBeGreaterThanOrEqual(1);
      expect((await controller.listIsolatedPersonalDrafts(ownerKey)).map((d) => d.id)).toEqual(["tmp_personal_1"]);
      expect(await controller.listIsolatedPersonalDrafts("https://other.example::token:other")).toEqual([]);

      // Verify Hermes-safe Store ZIP codec roundtrip & corruption detection
      const zipBytes = mobileZipArchiveCodec.zip({
        "manifest.json": new TextEncoder().encode('{"ok":true}'),
      });
      const decoded = mobileZipArchiveCodec.unzip(zipBytes);
      expect(new TextDecoder().decode(decoded["manifest.json"])).toBe('{"ok":true}');
      zipBytes[zipBytes.length - 25] = (zipBytes[zipBytes.length - 25] ?? 0) ^ 0xff;
      expect(() => mobileZipArchiveCodec.unzip(zipBytes)).toThrow();
    } finally {
      unregisterInterrupter();
      useAppStore.getState().clearConnection();
      setMobileDraftSafetyControllerForTesting(null);
      resetMobileSessionLifecycleForTesting();
      resetMockOfflineShellState();
      resetMockSqliteDbs();
      removeKvKeysByPrefix(MOBILE_KV_PREFIXES.crashDraft);
      removeKvKeysByPrefix(MOBILE_KV_PREFIXES.isolatedPersonalDraft);
    }
  });

  test("[P2-1] mobileZipArchiveCodec rejects trailing EOCD bytes, truncated central directory, CRC/size tampering, duplicates, and __proto__ pollution", () => {
    const valid = mobileZipArchiveCodec.zip({
      "hello.txt": new TextEncoder().encode("hello zip world"),
    });

    // 1. Trailing garbage after EOCD (commentLen mismatch)
    const withTrailingGarbage = new Uint8Array(valid.length + 4);
    withTrailingGarbage.set(valid, 0);
    expect(() => mobileZipArchiveCodec.unzip(withTrailingGarbage)).toThrow();

    // 2. Central directory entry exceeds centralDirSize (corrupt filename length)
    const overflowCentralDir = valid.slice();
    const eocdOffset = overflowCentralDir.length - 22;
    const viewOverflow = new DataView(overflowCentralDir.buffer, overflowCentralDir.byteOffset, overflowCentralDir.byteLength);
    const cdOffset = viewOverflow.getUint32(eocdOffset + 16, true);
    viewOverflow.setUint16(cdOffset + 28, 999, true);
    expect(() => mobileZipArchiveCodec.unzip(overflowCentralDir)).toThrow();

    // 3. Local header CRC / size tampering
    const tamperedLocalHeader = valid.slice();
    const viewLocal = new DataView(tamperedLocalHeader.buffer, tamperedLocalHeader.byteOffset, tamperedLocalHeader.byteLength);
    viewLocal.setUint32(14, 0x12345678, true);
    expect(() => mobileZipArchiveCodec.unzip(tamperedLocalHeader)).toThrow();

    // 4. Unsafe __proto__ filename rejected (use computed property so __proto__ is an own property)
    const protoFiles = Object.defineProperty({}, "__proto__", {
      value: new Uint8Array([1, 2, 3]),
      enumerable: true,
      configurable: true,
      writable: true,
    }) as Record<string, Uint8Array>;
    const protoArchive = mobileZipArchiveCodec.zip(protoFiles);
    expect(() => mobileZipArchiveCodec.unzip(protoArchive)).toThrow();

    // 5. Duplicate filename rejected
    const payload = new Uint8Array([42]);
    const twoA = mobileZipArchiveCodec.zip({
      "a.txt": payload,
      "b.txt": payload,
    });
    const viewDup = new DataView(twoA.buffer, twoA.byteOffset, twoA.byteLength);
    const dupEocd = twoA.length - 22;
    const dupCdOffset = viewDup.getUint32(dupEocd + 16, true);
    const firstCdNameLen = viewDup.getUint16(dupCdOffset + 28, true);
    const firstCdExtraLen = viewDup.getUint16(dupCdOffset + 30, true);
    const firstCdCommentLen = viewDup.getUint16(dupCdOffset + 32, true);
    const secondCdOffset = dupCdOffset + 46 + firstCdNameLen + firstCdExtraLen + firstCdCommentLen;
    // Rename second entry from 'b.txt' -> 'a.txt' in both local header and central directory
    const secondLocalOffset = viewDup.getUint32(secondCdOffset + 42, true);
    twoA[secondCdOffset + 46] = "a".charCodeAt(0);
    twoA[secondLocalOffset + 30] = "a".charCodeAt(0);
    expect(() => mobileZipArchiveCodec.unzip(twoA)).toThrow(/duplicate entry/i);

    // 6. Valid decoded object uses null prototype
    const ok = mobileZipArchiveCodec.unzip(valid);
    expect(Object.getPrototypeOf(ok)).toBeNull();
  });

  test("[P1-ZIP] mobileZipArchiveCodec defends against DEFLATE zip bombs, forged/0x0008 streaming overflows, entry/size caps, and __proto__ payload corruption", () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    expect(DEFAULT_MOBILE_ZIP_LIMITS.maxCompressedBytes).toBe(64 * 1024 * 1024);
    expect(DEFAULT_MOBILE_ZIP_LIMITS.maxEntries).toBe(2_000);
    expect(DEFAULT_MOBILE_ZIP_LIMITS.maxEntryBytes).toBe(32 * 1024 * 1024);
    expect(DEFAULT_MOBILE_ZIP_LIMITS.maxTotalBytes).toBe(64 * 1024 * 1024);
    expect(DEFAULT_MOBILE_ZIP_LIMITS.maxCompressionRatio).toBe(1_000);

    // 1. Valid DEFLATE (level 6) and empty archive round-trip via streaming Unzip
    const deflated = zipSync(
      {
        "notes/a.md": encoder.encode("Hello deflated mobile backup ".repeat(20)),
        "empty.txt": new Uint8Array(0),
      },
      { level: 6 },
    );
    const unzippedDeflated = mobileZipArchiveCodec.unzip(deflated);
    expect(decoder.decode(unzippedDeflated["notes/a.md"])).toBe(
      "Hello deflated mobile backup ".repeat(20),
    );
    expect(unzippedDeflated["empty.txt"]?.byteLength).toBe(0);
    expect(mobileZipArchiveCodec.unzip(mobileZipArchiveCodec.zip({}))).toEqual({});

    // 2. Central-directory declared size overflow + high compression ratio bomb rejection
    const zeroBomb = zipSync({ "bomb.bin": new Uint8Array(2 * 1024 * 1024) }, { level: 6 });
    expect(() =>
      unzipMobileZipArchive(zeroBomb, { maxEntryBytes: 512 * 1024, maxTotalBytes: 4 * 1024 * 1024 }),
    ).toThrow(/exceeds .* byte limit/i);
    expect(() =>
      unzipMobileZipArchive(zeroBomb, {
        maxEntryBytes: 4 * 1024 * 1024,
        maxTotalBytes: 4 * 1024 * 1024,
        maxCompressionRatio: 10,
      }),
    ).toThrow(/compression ratio/i);

    // 3. Forged header + localFlags 0x0008 (data descriptor) streaming overflow abort
    const forgeSizesAndOptionalDataDescriptor = (
      archive: Uint8Array,
      declaredSize: number,
      withDataDescriptor: boolean,
      omitDescriptorBytes = false,
    ): Uint8Array => {
      const base = archive.slice();
      const baseView = new DataView(base.buffer, base.byteOffset, base.byteLength);
      let cdOffset = -1;
      let eocdOffset = -1;
      for (let i = 0; i + 4 <= base.byteLength; i += 1) {
        const sig = baseView.getUint32(i, true);
        if (cdOffset < 0 && sig === 0x02014b50) cdOffset = i;
        if (sig === 0x06054b50) eocdOffset = i;
      }
      if (cdOffset < 0 || eocdOffset < 0) {
        throw new Error("missing central directory");
      }
      if (!withDataDescriptor) {
        baseView.setUint32(22, declaredSize, true);
        baseView.setUint32(cdOffset + 24, declaredSize, true);
        return base;
      }
      const flags = baseView.getUint16(6, true);
      baseView.setUint16(6, flags | 0x0008, true);
      baseView.setUint32(14, 0, true);
      baseView.setUint32(18, 0, true);
      baseView.setUint32(22, 0, true);
      if (omitDescriptorBytes) {
        baseView.setUint32(cdOffset + 24, declaredSize, true);
        return base;
      }
      const expectedCrc = baseView.getUint32(cdOffset + 16, true);
      const compressedSize = baseView.getUint32(cdOffset + 20, true);
      const out = new Uint8Array(base.byteLength + 16);
      out.set(base.subarray(0, cdOffset), 0);
      out.set(base.subarray(cdOffset), cdOffset + 16);
      const outView = new DataView(out.buffer, out.byteOffset, out.byteLength);
      outView.setUint32(cdOffset, 0x08074b50, true);
      outView.setUint32(cdOffset + 4, expectedCrc, true);
      outView.setUint32(cdOffset + 8, compressedSize, true);
      outView.setUint32(cdOffset + 12, declaredSize, true);
      outView.setUint32(cdOffset + 16 + 24, declaredSize, true);
      outView.setUint32(eocdOffset + 16 + 16, cdOffset + 16, true);
      return out;
    };

    const forgedNoDdBomb = forgeSizesAndOptionalDataDescriptor(zeroBomb, 64, false);
    expect(() =>
      unzipMobileZipArchive(forgedNoDdBomb, {
        maxEntryBytes: 4 * 1024 * 1024,
        maxTotalBytes: 4 * 1024 * 1024,
      }),
    ).toThrow(/inflated past declared uncompressed size/i);

    const truncatedDdBomb = forgeSizesAndOptionalDataDescriptor(zeroBomb, 64, true, true);
    expect(() =>
      unzipMobileZipArchive(truncatedDdBomb, {
        maxEntryBytes: 4 * 1024 * 1024,
        maxTotalBytes: 4 * 1024 * 1024,
      }),
    ).toThrow(/truncated data descriptor/i);

    const forgedDdBomb = forgeSizesAndOptionalDataDescriptor(zeroBomb, 64, true);
    expect(() =>
      unzipMobileZipArchive(forgedDdBomb, {
        maxEntryBytes: 4 * 1024 * 1024,
        maxTotalBytes: 4 * 1024 * 1024,
      }),
    ).toThrow(/inflated past declared uncompressed size/i);

    const ddBudgetBomb = forgeSizesAndOptionalDataDescriptor(zeroBomb, 2 * 1024 * 1024, true);
    expect(() =>
      unzipMobileZipArchive(ddBudgetBomb, {
        maxEntryBytes: 512 * 1024,
        maxTotalBytes: 4 * 1024 * 1024,
      }),
    ).toThrow(/exceeds .* byte limit/i);

    // 4. Entry-count, compressed-size, and cumulative total-size caps
    const multiEntry = zipSync(
      {
        "1.txt": new Uint8Array(600).fill(0x41),
        "2.txt": new Uint8Array(600).fill(0x42),
        "3.txt": new Uint8Array(600).fill(0x43),
      },
      { level: 0 },
    );
    expect(() => unzipMobileZipArchive(multiEntry, { maxEntries: 2 })).toThrow(/entry count/i);
    expect(() =>
      unzipMobileZipArchive(multiEntry, { maxCompressedBytes: multiEntry.byteLength - 1 }),
    ).toThrow(/compressed size/i);
    expect(() =>
      unzipMobileZipArchive(multiEntry, { maxEntryBytes: 1024, maxTotalBytes: 1024 }),
    ).toThrow(/total uncompressed size/i);

    // 5. zip() with __proto__ entry ONLY rewrites header filename offsets, never file payload bytes containing "__p_r_o__"
    const markerContent = 'payload keeps "__p_r_o__" verbatim inside file body';
    const mixedFiles = Object.defineProperty(
      { "safe.txt": encoder.encode(markerContent) },
      "__proto__",
      {
        value: new Uint8Array([9, 8, 7]),
        enumerable: true,
        configurable: true,
        writable: true,
      },
    ) as Record<string, Uint8Array>;
    const mixedZip = mobileZipArchiveCodec.zip(mixedFiles);
    expect(() => mobileZipArchiveCodec.unzip(mixedZip)).toThrow(/unsafe entry name "__proto__"/i);

    // Inspect raw ZIP bytes for safe.txt payload and verify "__p_r_o__" was NOT overwritten by "__proto__"
    const mixedView = new DataView(mixedZip.buffer, mixedZip.byteOffset, mixedZip.byteLength);
    const mixedCdOffset = mixedView.getUint32(mixedZip.length - 22 + 16, true);
    const mixedCdCount = mixedView.getUint16(mixedZip.length - 22 + 10, true);
    let safeLocalOffset = -1;
    let cursor = mixedCdOffset;
    for (let idx = 0; idx < mixedCdCount; idx += 1) {
      const nameLen = mixedView.getUint16(cursor + 28, true);
      const extraLen = mixedView.getUint16(cursor + 30, true);
      const commentLen = mixedView.getUint16(cursor + 32, true);
      const entryName = decoder.decode(mixedZip.subarray(cursor + 46, cursor + 46 + nameLen));
      if (entryName === "safe.txt") {
        safeLocalOffset = mixedView.getUint32(cursor + 42, true);
        break;
      }
      cursor += 46 + nameLen + extraLen + commentLen;
    }
    expect(safeLocalOffset).toBeGreaterThanOrEqual(0);
    const safeNameLen = mixedView.getUint16(safeLocalOffset + 26, true);
    const safeExtraLen = mixedView.getUint16(safeLocalOffset + 28, true);
    const safeCompSize = mixedView.getUint32(safeLocalOffset + 18, true);
    const safeDataStart = safeLocalOffset + 30 + safeNameLen + safeExtraLen;
    const rawSafePayload = decoder.decode(mixedZip.subarray(safeDataStart, safeDataStart + safeCompSize));
    expect(rawSafePayload).toBe(markerContent);
  });
});

describe("Task 2.1 Mobile ExpoSqlite double-layer batch & close-race safety", () => {
  test("tx.batch reuses active txn without nested transaction deadlock and top-level batch rolls back atomically", async () => {
    const db = new Database(":memory:");
    let txEntryCount = 0;
    let beginSqlCount = 0;

    const target: ExpoSqliteStatementTarget = {
      execAsync(source) {
        if (/BEGIN|COMMIT|ROLLBACK/i.test(source)) beginSqlCount += 1;
        db.exec(source);
        return Promise.resolve();
      },
      runAsync(source, params) {
        const res = db.query(source).run(...params);
        return Promise.resolve({
          changes: res.changes,
          lastInsertRowId: Number(res.lastInsertRowid),
        });
      },
      getFirstAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T | null> {
        return Promise.resolve((db.query(source).get(...params) as T | undefined) ?? null);
      },
      getAllAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T[]> {
        return Promise.resolve(db.query(source).all(...params) as T[]);
      },
    };

    const expoDb: ExpoSqliteDatabaseLike = {
      ...target,
      async withExclusiveTransactionAsync(task) {
        if (txEntryCount > 0) {
          throw new Error("Simulated nested transaction deadlock");
        }
        txEntryCount += 1;
        db.exec("BEGIN IMMEDIATE");
        try {
          await task(target);
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        } finally {
          txEntryCount -= 1;
        }
      },
    };

    const executor = createExpoSqliteExecutor(expoDb);
    try {
      await executor.batch?.([
        { kind: "exec", sql: "CREATE TABLE m_items (id TEXT PRIMARY KEY, val INTEGER NOT NULL)" },
        { kind: "run", sql: "INSERT INTO m_items (id, val) VALUES (?, ?)", params: ["m1", 1] },
      ]);

      // Mid-batch error rolls back cleanly
      await expectRejectsMatching(
        executor.batch?.([
          { kind: "run", sql: "INSERT INTO m_items (id, val) VALUES (?, ?)", params: ["m2", 2] },
          { kind: "run", sql: "INSERT INTO m_items (id, val) VALUES (?, ?)", params: ["m1", 99] },
        ]) ?? Promise.resolve(),
        /UNIQUE/i,
      );
      expect(await executor.all("SELECT id FROM m_items")).toEqual([{ id: "m1" }]);

      // In-transaction tx.batch NEVER re-enters withExclusiveTransactionAsync or calls BEGIN/COMMIT
      const batchOut = await runInSqliteTransaction(executor, async (tx) => {
        expect(txEntryCount).toBe(1);
        return tx.batch?.([
          { kind: "run", sql: "INSERT INTO m_items (id, val) VALUES (?, ?)", params: ["m_tx", 10] },
          { kind: "get", sql: "SELECT val FROM m_items WHERE id = ?", params: ["m_tx"] },
        ]);
      });
      expect(batchOut?.[1]?.row).toEqual({ val: 10 });
      expect(beginSqlCount).toBe(0);
    } finally {
      db.close();
    }
  });

  test("wrapManagedSqliteExecutor tracks active batch and waits before closing SQLite handle", async () => {
    resetMockSqliteDbs();
    resetMockOfflineShellState();
    const targetNs = "ns_mobile_batch_close_race";
    const targetDbName = resolveMobileSyncDbName(targetNs);
    const sequence: string[] = [];
    let batchPaused = false;
    let releasePause!: () => void;

    installOfflineShellNativeMock({
      onReleaseSqliteDbPath: () => {
        sequence.push("releaseSqliteDbPath");
      },
    });
    installExpoSqliteMock({
      beforeQuery: async (dbName, sql) => {
        if (dbName === targetDbName && sql.includes("DELAYED_BATCH_RACE")) {
          batchPaused = true;
          await new Promise<void>((resolve) => {
            releasePause = resolve;
          });
          sequence.push("settleBatch");
        }
      },
      onClose: (dbName) => {
        if (dbName === targetDbName) sequence.push("closeAsync");
      },
      onDelete: (dbName) => {
        if (dbName === targetDbName) sequence.push("deleteDatabaseAsync");
      },
    });

    const unregisterInterrupter = registerMobileSyncInterrupter(targetNs, {
      interruptSync: () => {
        sequence.push("interruptSync");
        releasePause();
      },
    });

    try {
      const stores = await getSharedMobileSyncStores(targetNs);
      const inFlightBatch =
        stores.executor.batch?.([{ kind: "all", sql: "SELECT 1 AS ok /* DELAYED_BATCH_RACE */" }]) ??
        Promise.resolve([]);
      while (!batchPaused) {
        await new Promise((r) => setTimeout(r, 2));
      }

      await deleteMobileSyncNamespacePhysically(targetNs, { persisted: true });
      const res = await inFlightBatch;
      expect(res[0]?.rows).toEqual([{ ok: 1 }]);
      expect(sequence).toEqual([
        "releaseSqliteDbPath",
        "interruptSync",
        "settleBatch",
        "closeAsync",
        "deleteDatabaseAsync",
      ]);

      await expectRejectsMatching(
        stores.executor.batch?.([{ kind: "all", sql: "SELECT 1" }]) ?? Promise.resolve(),
        /closed/i,
      );
    } finally {
      unregisterInterrupter();
    }
  });
});

afterEach(() => {
  resetMockSqliteDbs();
  resetMockOfflineShellState();
  resetMobileSessionLifecycleForTesting();
});
