import { Database } from "bun:sqlite";
import { describe, expect, mock, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import {
  asAttachmentId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  sha256Hex,
  type AttachmentRecord,
  type DocumentId,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import { InkadeApiError, InkadeClient, type FetchLike } from "@inkade/sdk";
import { createSdkSyncTransport, enqueueWithCompaction } from "@inkade/sync-engine";
import { ensureSqliteSyncSchema } from "@inkade/sync-engine/sqlite-adapter";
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
import { parseCaptureIncomingParams } from "../lib/capture-intent.ts";
import { resolveFetchStatusTranslationKey } from "../lib/view-models.ts";
import { resolveAndroidKeyboardInset } from "../shell/keyboard-inset.ts";
import {
  buildMobileDocumentRoutePath,
  buildMobileEditorBootstrapScript,
  classifyWebViewNavigation,
  resolveWebViewShellEntry,
} from "../shell/web-shell-bridge.ts";
import {
  createExpoSqliteExecutor,
  createMobileSharedSyncStores,
  formatSyncDeadLetterAsMarkdown,
  getSharedMobileSyncStores,
  purgeAllMobileSyncStores,
  queryMobileOfflineSearch,
  resolveMobileSyncDbName,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type ExpoSqliteStatementTarget,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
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
      kind: "document.create",
      entityId: input.documentId,
      input: {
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
    const dailyNowIso = "2026-12-07T01:00:00.000Z";
    await enqueueWithCompaction(stores.outboxStore, {
      clientId: "cli_native_capture",
      nowIso: dailyNowIso,
      nowMs: Date.parse(dailyNowIso),
      op: {
        kind: "daily.append",
        entityId: "daily:2026-12-07",
        date: "2026-12-07",
        nodeId: asOutlineNodeId("nod_daily_offline_1"),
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
          contentMarkdown: "- Verify offline Daily entry indexing #offline",
          contentText: "Verify offline Daily entry indexing #offline",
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
    ]);

    const outboxList = await stores.outboxStore.listMutations();
    expect(outboxList.map((m) => m.op.kind)).toEqual(["document.create", "daily.append"]);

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
      { entityType: "entity_attachment", entityId: "eatt_idx_1", scopeRootType: "document", scopeRootId: inboxDocId },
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
        kind: "document.patch_meta",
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

  test("createExpoSqliteExecutor serializes concurrent exclusive transactions and supports nested reentrancy", async () => {
    const events: string[] = [];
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

    const expoDb: ExpoSqliteDatabaseLike = {
      ...target,
      async withExclusiveTransactionAsync(task) {
        if (inExclusiveTx) {
          throw new Error("database is locked (concurrent exclusive transactions overlapped)");
        }
        inExclusiveTx = true;
        db.exec("BEGIN IMMEDIATE");
        try {
          await task(target);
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
    await Promise.all([
      executor.transaction?.(async () => {
        events.push("tx1:start");
        await executor.run("INSERT INTO items (id) VALUES (?)", ["a"]);
        await Bun.sleep(15);
        // Nested transaction must reuse active exclusive handle without deadlocking
        await executor.transaction?.(async () => {
          events.push("tx1:nested");
          await executor.run("INSERT INTO items (id) VALUES (?)", ["b"]);
        });
        events.push("tx1:end");
      }),
      executor.transaction?.(async () => {
        events.push("tx2:start");
        await executor.run("INSERT INTO items (id) VALUES (?)", ["c"]);
        events.push("tx2:end");
      }),
    ]);

    expect(events).toEqual(["tx1:start", "tx1:nested", "tx1:end", "tx2:start", "tx2:end"]);
    const rows = await executor.all<{ id: string }>("SELECT id FROM items ORDER BY id ASC");
    expect(rows.map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  test("with-android-offline-webview plugin injects InkadeOfflineWebViewPackage idempotently", async () => {
    const pluginMod = (await import("../../plugins/with-android-offline-webview.js")) as unknown as {
      buildOfflineWebViewPackageKotlin: (pkg: string) => string;
      applyOfflineWebViewMainApplication: (src: string, pkg: string) => string;
    };

    const kotlinSource = pluginMod.buildOfflineWebViewPackageKotlin("app.inkade.mobile");
    expect(kotlinSource).toContain("class InkadeOfflineWebViewClient");
    expect(kotlinSource).toContain("class InkadeOfflineWebViewManager");
    expect(kotlinSource).toContain("override fun addEventEmitters");
    expect(kotlinSource).toContain("InkadeOfflineAssetHandler.getInstance");
    expect(kotlinSource).not.toContain("appassets.androidplatform.net/*");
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
        kind: "document.create",
        entityId: asDocumentId("doc_huge"),
        input: {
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
    const dbs = new Map<string, ExpoSqliteDatabaseLike>();
    const openMemoryExpoDb = (dbName: string): ExpoSqliteDatabaseLike => {
      const existing = dbs.get(dbName);
      if (existing) return existing;
      const db = new Database(":memory:");
      let txDepth = 0;
      const target: ExpoSqliteStatementTarget = {
        execAsync: (source) => {
          db.exec(source);
          return Promise.resolve();
        },
        runAsync: (source, params) => {
          const res = db.query(source).run(...params);
          return Promise.resolve({ changes: res.changes, lastInsertRowId: Number(res.lastInsertRowid) });
        },
        getFirstAsync: <T,>(source: string, params: ExpoSqliteBindValue[]) =>
          Promise.resolve((db.query(source).get(...params) as T | undefined) ?? null),
        getAllAsync: <T,>(source: string, params: ExpoSqliteBindValue[]) =>
          Promise.resolve(db.query(source).all(...params) as T[]),
      };
      const wrapped: ExpoSqliteDatabaseLike = {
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
      dbs.set(dbName, wrapped);
      return wrapped;
    };

    void mock.module("expo-sqlite", () => ({
      openDatabaseAsync: (dbName: string) => Promise.resolve(openMemoryExpoDb(dbName)),
    }));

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

    expect(await storesA.outboxStore.listMutations()).toEqual([]);
    expect(await storesA.replicaStore.getEntity("document", docIdA)).toBeNull();
    expect(await queryMobileOfflineSearch(storesA, "AlphaSecret99")).toEqual([]);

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
    expect(await prevStores.replicaStore.getEntity("document", prevDocId)).toBeNull();
    expect(await prevStores.outboxStore.listMutations()).toEqual([]);
    expect(await queryMobileOfflineSearch(prevStores, "RegistryPersistedSecret42")).toEqual([]);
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
  });
});
