import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  SYNC_MAX_PROTOCOL_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  type SyncMutationOp,
} from "@inkade/core";
import { createInkadeClient, inkadeQueryKeys, queryCollectionKey, type InvalidationSink } from "@inkade/sdk";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  type OutboxEscapeBundle,
} from "@inkade/sync-engine";
import { SyncNamespaceRegistry } from "@inkade/sync-engine/browser";
import {
  SqliteFtsSearchIndex,
} from "@inkade/sync-engine/sqlite-adapter";
import { createInMemorySqliteWorkerPortFactory } from "../test-utils/sqlite-test-harness.ts";
import { strToU8, unzipSync } from "fflate";
import { installWebDomHarness } from "../test-utils/dom-harness.ts";
import {
  DESKTOP_SERVER_URL_KEY,
  getEffectiveServerBaseUrl,
  getInkadeClient,
  getSidecarSecret,
  resetInkadeClient,
  setRemoteServerBaseUrl,
  setSidecarSecret,
  SIDECAR_SECRET_HEADER,
} from "./api.ts";
import { buildEscapeMarkdownText, buildEscapeZipBytes } from "./escape-export.ts";
import {
  applySafePwaUpdate,
  discoverEditorPrewarmUrls,
  getPwaUpdateSnapshot,
  postSwNamespace,
  purgeSwAttachmentCache,
  registerSafePwa,
  resetPwaUpdateStateForTesting,
  resolveAppRootAssetUrl,
  type ServiceWorkerContainerLike,
  type ServiceWorkerRegistrationLike,
} from "./pwa-update.ts";
import { collectPrewarmManifestUrls } from "./pwa-prewarm-manifest.ts";
import { createWebSyncRuntime, detectSafariItpRisk } from "./sync-runtime.ts";

function toUtf8Text(bytes: Uint8Array | undefined): string {
  return bytes ? new TextDecoder().decode(bytes) : "";
}

function makeMockServiceWorkerContainer(): {
  readonly sw: ServiceWorkerContainerLike;
  readonly postedToWaiting: unknown[];
  readonly postedToController: unknown[];
  readonly registeredCalls: Array<{ readonly url: string; readonly scope?: string | undefined }>;
  emitUpdateFound: () => void;
  emitControllerChange: () => void;
} {
  const postedToWaiting: unknown[] = [];
  const postedToController: unknown[] = [];
  const registeredCalls: Array<{ readonly url: string; readonly scope?: string | undefined }> = [];
  const controllerChangeListeners = new Set<() => void>();
  const updateFoundListeners = new Set<() => void>();
  const stateChangeListeners = new Set<() => void>();

  let waitingWorker: { postMessage(message: unknown): void } | null = null;
  let installingWorker: {
    state: string;
    addEventListener(type: "statechange", listener: () => void): void;
  } | null = null;

  const registration: ServiceWorkerRegistrationLike = {
    get waiting() {
      return waitingWorker;
    },
    get installing() {
      return installingWorker;
    },
    active: {
      postMessage(msg, transfer?: Transferable[]) {
        postedToController.push(msg);
        const port = transfer?.[0];
        if (port && typeof MessagePort !== "undefined" && port instanceof MessagePort) {
          port.postMessage({ ok: true });
        }
      },
    },
    update() {
      return Promise.resolve();
    },
    addEventListener(type, listener) {
      if (type === "updatefound") {
        updateFoundListeners.add(listener);
      }
    },
  };

  const sw: ServiceWorkerContainerLike = {
    controller: {
      postMessage(msg, transfer?: Transferable[]) {
        postedToController.push(msg);
        const port = transfer?.[0];
        if (port && typeof MessagePort !== "undefined" && port instanceof MessagePort) {
          port.postMessage({ ok: true });
        }
      },
    },
    ready: Promise.resolve({
      active: {
        postMessage(msg, transfer?: Transferable[]) {
          postedToController.push(msg);
          const port = transfer?.[0];
          if (port && typeof MessagePort !== "undefined" && port instanceof MessagePort) {
            port.postMessage({ ok: true });
          }
        },
      },
    }),
    register(scriptURL, options) {
      registeredCalls.push({ url: scriptURL, scope: options?.scope });
      return Promise.resolve(registration);
    },
    getRegistration() {
      return Promise.resolve(registration);
    },
    addEventListener(type, listener) {
      if (type === "controllerchange") controllerChangeListeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === "controllerchange") controllerChangeListeners.delete(listener);
    },
  };

  return {
    sw,
    postedToWaiting,
    postedToController,
    registeredCalls,
    emitUpdateFound() {
      installingWorker = {
        state: "installing",
        addEventListener(type, listener) {
          if (type === "statechange") stateChangeListeners.add(listener);
        },
      };
      for (const listener of updateFoundListeners) listener();
      installingWorker.state = "installed";
      waitingWorker = {
        postMessage(msg) {
          postedToWaiting.push(msg);
        },
      };
      for (const listener of stateChangeListeners) listener();
    },
    emitControllerChange() {
      for (const listener of controllerChangeListeners) listener();
    },
  };
}

describe("Wave 3B Web Runtime Infrastructure", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    resetPwaUpdateStateForTesting();
    setSidecarSecret(null);
    resetInkadeClient();
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  test("buildEscapeZipBytes produces a valid unzippable archive with manifest, drafts, and attachments", () => {
    const docCreateId = asDocumentId("doc_01JTESTESCAPE000001");
    const docUpdateId = asDocumentId("doc_01JTESTESCAPE000002");
    const docDeadId = asDocumentId("doc_01JTESTESCAPE000003");
    const attId = asAttachmentId("att_01JTESTESCAPE000004");
    const rawPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const base64Png = Buffer.from(rawPng).toString("base64");

    const bundle: OutboxEscapeBundle = {
      exportedAt: "2026-12-07T01:00:00.000Z",
      namespace: "ns_escape_test",
      mutations: [
        {
          mutationId: "mut_1",
          clientId: "cli_1",
          clientSeq: 1,
          partitionKey: `doc:${docCreateId}`,
          dependsOn: [],
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: docCreateId,
            payload: {
              spaceId: asSpaceId("spc_inbox"),
              kind: "article",
              title: "Flight Notes",
              contentMarkdown: "Draft created on plane",
            },
          },
          status: "pending",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: "2026-12-07T00:10:00.000Z",
          updatedAt: "2026-12-07T00:10:00.000Z",
          groupId: null,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          conflictDetail: null,
        },
        {
          mutationId: "mut_2",
          clientId: "cli_1",
          clientSeq: 2,
          partitionKey: `doc:${docUpdateId}`,
          dependsOn: [],
          op: {
            op: "prose.patch",
            documentId: docUpdateId,
            baseVersion: 4,
            baseContentSha256: sha256Hex("Base paragraph"),
            contentMarkdown: "Local conflicted edit",
            contentSha256: sha256Hex("Local conflicted edit"),
            referencedAttachmentIds: [],
          },
          status: "conflict",
          retryCount: 1,
          nextRetryAt: 0,
          createdAt: "2026-12-07T00:20:00.000Z",
          updatedAt: "2026-12-07T00:25:00.000Z",
          conflictDetail: {
            entityId: docUpdateId,
            serverVersion: 5,
            serverContentMarkdown: "Server edit",
            localContentMarkdown: "Local conflicted edit",
            baseVersion: 4,
            reason: "overlapping_changes",
            detectedAt: "2026-12-07T00:25:00.000Z",
          },
          groupId: null,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          lastErrorMessage: null,
        },
      ],
      deadLetters: [
        {
          mutationId: "mut_dl_3",
          clientId: "cli_1",
          clientSeq: 3,
          partitionKey: `doc:${docDeadId}`,
          dependsOn: [],
          op: {
            op: "prose.patch",
            documentId: docDeadId,
            baseVersion: 2,
            baseContentSha256: sha256Hex("Base dead"),
            contentMarkdown: "Dead-lettered draft body",
            contentSha256: sha256Hex("Dead-lettered draft body"),
            referencedAttachmentIds: [],
          },
          errorCode: "FORBIDDEN",
          errorMessage: "Token scope removed",
          failedAt: "2026-12-07T00:30:00.000Z",
          retryable: false,
        },
      ],
      pendingBlobs: [
        {
          attachmentId: attId,
          documentId: docCreateId,
          filename: "../../diagram?.png",
          mimeType: "image/png",
          byteSize: rawPng.byteLength,
          sha256: "sha_png",
          status: "pending_upload",
          createdAt: "2026-12-07T00:15:00.000Z",
          orphanedAt: null,
          base64: base64Png,
        },
      ],
    };

    const zipBytes = buildEscapeZipBytes(bundle);
    const unzipped = unzipSync(zipBytes);

    expect(toUtf8Text(unzipped["README.txt"])).toContain("Inkade Offline Outbox Escape Export");
    const manifest = JSON.parse(toUtf8Text(unzipped["outbox-manifest.json"])) as {
      readonly namespace: string;
      readonly mutations: readonly unknown[];
      readonly deadLetters: readonly unknown[];
    };
    expect(manifest.namespace).toBe("ns_escape_test");
    expect(manifest.mutations).toHaveLength(2);
    expect(manifest.deadLetters).toHaveLength(1);

    expect(toUtf8Text(unzipped[`drafts/1-${docCreateId}.md`])).toContain("# Flight Notes");
    expect(toUtf8Text(unzipped[`drafts/1-${docCreateId}.md`])).toContain("Draft created on plane");
    expect(toUtf8Text(unzipped[`drafts/2-${docUpdateId}.md`])).toContain("Local conflicted edit");
    expect(toUtf8Text(unzipped[`drafts/2-${docUpdateId}.md`])).toContain("Server edit");
    expect(toUtf8Text(unzipped[`drafts/3-${docDeadId}.md`])).toContain("Dead-lettered draft body");

    const extractedPng = unzipped[`attachments/${attId}-____diagram_.png`];
    expect(extractedPng).toEqual(rawPng);

    const mdFallback = buildEscapeMarkdownText(bundle);
    expect(mdFallback).toContain("Flight Notes");
    expect(mdFallback).toContain("Dead-lettered draft body");
  });

  test("createWebSyncRuntime({ embed: true }) strictly uses MemoryLocalStore and never opens IndexedDB", async () => {
    const harness = installWebDomHarness({ url: "http://localhost:3456/?embed=1" });
    cleanups.push(() => harness.cleanup());

    let indexedDbOpenCount = 0;
    const prevIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value: {
        open() {
          indexedDbOpenCount += 1;
          throw new Error("IndexedDB must never be opened in ?embed=1 mode");
        },
      },
    });
    cleanups.push(() => {
      if (prevIdb) Object.defineProperty(globalThis, "indexedDB", prevIdb);
      else delete (globalThis as Record<string, unknown>)["indexedDB"];
    });

    const initialStorageLen = harness.window.localStorage.length;
    const client = createInkadeClient({ baseUrl: "http://localhost:3456" });
    const runtime = createWebSyncRuntime({
      client,
      embed: true,
      initialOnline: false,
      localDebounceMs: 10,
    });
    cleanups.push(() => runtime.dispose());

    expect(runtime.embed).toBe(true);
    expect(Object.getPrototypeOf(runtime.replicaStore)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(runtime.outboxStore)).toBe(Object.prototype);
    expect((await runtime.inspectDiagnostics()).storageBackend).toBe("memory");
    await runtime.start();

    const docId = asDocumentId("doc_01JEMBEDMEMORY000001");
    runtime.engine.enqueueDraftContent({
      documentId: docId,
      baseVersion: 1,
      contentMarkdown: "Embed memory-only draft",
    });
    const zipBytes = await runtime.exportEscapeZip({ download: false });
    const unzipped = unzipSync(zipBytes);
    expect(toUtf8Text(unzipped[`drafts/1-${docId}.md`])).toContain("Embed memory-only draft");
    expect(indexedDbOpenCount).toBe(0);
    expect(harness.window.localStorage.length).toBe(initialStorageLen);
  });

  test("createWebSyncRuntime({ embed: false }) uses 0ms cold boot, handles 401 layers, domain migration, and flushes before PWA update", async () => {
    const harness = installWebDomHarness({ url: "https://new.inkade.test/" });
    cleanups.push(() => harness.cleanup());

    const wsId = asWorkspaceId("ws_default");
    const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
    registry.setActiveNamespace({
      namespace: "ns_cold_boot_001",
      serverInstanceId: "srv_prod_1",
      serverOrigin: "https://old.inkade.test",
      workspaceId: wsId,
      principalId: "usr_alice",
      updatedAt: "2026-12-07T00:00:00.000Z",
    });

    const client = createInkadeClient({ baseUrl: "https://new.inkade.test" });

    // 1a. Graceful fallback when indexedDB is unavailable (e.g. private browsing / Bun),
    // and never inheriting a previous principal's namespace before workspaceId/principalId are verified.
    const idbMissingRuntime = createWebSyncRuntime({
      client,
      embed: false,
      initialOnline: false,
      webLocks: null,
    });
    expect(idbMissingRuntime.namespace).not.toBe("ns_cold_boot_001");
    expect(Object.getPrototypeOf(idbMissingRuntime.replicaStore)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(idbMissingRuntime.outboxStore)).toBe(Object.prototype);
    expect((await idbMissingRuntime.inspectDiagnostics()).storageBackend).toBe("memory");
    await idbMissingRuntime.dispose();

    // 1b. With SQLite Worker present and verified identity, embed: false uses SQLite stores & 0ms lazy cold boot
    const workerFactory = createInMemorySqliteWorkerPortFactory();
    cleanups.push(() => workerFactory.disposeAll());
    let workerPortsCreated = 0;
    const coldRuntime = createWebSyncRuntime({
      client,
      embed: false,
      initialOnline: false,
      workspaceId: wsId,
      principalId: "usr_alice",
      serverInstanceId: "srv_prod_1",
      webLocks: null,
      workerPortFactory: () => {
        workerPortsCreated += 1;
        return workerFactory.createPort();
      },
    });
    expect(coldRuntime.namespace).not.toBe("ns_cold_boot_001");
    expect(Object.getPrototypeOf(coldRuntime.replicaStore)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(coldRuntime.outboxStore)).toBe(Object.prototype);
    expect(coldRuntime.searchIndex).toBeInstanceOf(SqliteFtsSearchIndex);
    // Synchronous runtime creation must not eagerly open the Worker/SQLite database before start().
    expect(workerPortsCreated).toBe(0);

    await coldRuntime.start();
    // start() lazily opens the Worker for the active namespace and inspects dormant persisted namespaces.
    expect(workerPortsCreated).toBeGreaterThanOrEqual(1);
    const diag = await coldRuntime.inspectDiagnostics();
    expect(diag.storageBackend).toBe("sqlite-worker");
    expect(diag.sqlite?.vfsKind).toBe("opfs");
    expect(diag.sqlite?.pragmas.cacheSize).toBe(-8000);
    expect(diag.sqlite?.counts.entities).toBe(0);
    const inspected = await harness.window.__INKADE_SYNC_DIAGNOSTICS__?.inspect(coldRuntime.namespace);
    expect(inspected).toEqual(diag);
    expect(Object.isFrozen(inspected)).toBe(true);
    expect(Object.isFrozen(inspected?.sqlite)).toBe(true);
    expect(Object.isFrozen(inspected?.sqlite?.pragmas)).toBe(true);
    expect(Object.isFrozen(inspected?.sqlite?.outboxMutations)).toBe(true);
    const inspectedAll = await harness.window.__INKADE_SYNC_DIAGNOSTICS__?.inspectAll();
    expect(Object.isFrozen(inspectedAll)).toBe(true);
    await coldRuntime.dispose();

    // 2. Domain migration + 401 SESSION_EXPIRED vs TOKEN_REVOKED + safe PWA flush ordering
    const oldStore = new MemoryOutboxStore("ns_cold_boot_001");
    await oldStore.enqueue({
      mutationId: "mut_old_1",
      clientId: "cli_old",
      clientSeq: await oldStore.nextClientSeq(),
      partitionKey: "doc:doc_01JOLDMIGRATION00001",
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: asDocumentId("doc_01JOLDMIGRATION00001"),
        baseVersion: 1,
        baseContentSha256: sha256Hex("Base across domain change"),
        contentMarkdown: "Preserved across domain change",
        contentSha256: sha256Hex("Preserved across domain change"),
        referencedAttachmentIds: [],
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-07T00:00:00.000Z",
      updatedAt: "2026-12-07T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    let authFailureCode: "SESSION_EXPIRED" | "TOKEN_REVOKED" | null = "SESSION_EXPIRED";
    const deletedCacheNames: string[] = [];
    const prevCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
    Object.defineProperty(globalThis, "caches", {
      configurable: true,
      writable: true,
      value: {
        delete(name: string) {
          deletedCacheNames.push(name);
          return Promise.resolve(true);
        },
      },
    });
    cleanups.push(() => {
      if (prevCaches) Object.defineProperty(globalThis, "caches", prevCaches);
      else delete (globalThis as Record<string, unknown>)["caches"];
    });

    const prevFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/sync/pull")) {
        if (authFailureCode !== null) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ error: { code: authFailureCode, message: authFailureCode } }),
              { status: 401, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
              workspaceSchemaVersion: 1,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              serverInstanceId: "srv_prod_1",
              syncEpoch: "ep_1",
              serverCurrentSeq: 1,
              bootstrapStartSeq: 1,
              scopeHash: "scope_1",
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: 1,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_1",
            serverCurrentSeq: 1,
            results: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }) as typeof fetch;
    cleanups.push(() => {
      globalThis.fetch = prevFetch;
    });

    const memoryOutboxes = new Map<string, MemoryOutboxStore>([["ns_cold_boot_001", oldStore]]);
    const memoryReplicas = new Map<string, MemoryReplicaStore>();
    let closeCount = 0;

    const runtime = createWebSyncRuntime({
      client,
      embed: false,
      workspaceId: wsId,
      principalId: "usr_alice",
      serverInstanceId: "srv_prod_1",
      serverOrigin: "https://new.inkade.test",
      webLocks: null,
      localDebounceMs: 1_000,
      storeFactory(ns) {
        const replica = new MemoryReplicaStore(ns);
        const outbox = new MemoryOutboxStore(ns);
        const origClose = outbox.close.bind(outbox);
        outbox.close = () => {
          closeCount += 1;
          return origClose();
        };
        memoryReplicas.set(ns, replica);
        memoryOutboxes.set(ns, outbox);
        return { replicaStore: replica, outboxStore: outbox };
      },
      outboxFactory(ns) {
        return memoryOutboxes.get(ns) ?? new MemoryOutboxStore(ns);
      },
    });
    cleanups.push(() => runtime.dispose());

    expect(runtime.domainMigrationCandidate).not.toBeNull();
    expect(runtime.domainMigrationCandidate?.previousOrigin).toBe("https://old.inkade.test");
    const migrated = await runtime.migrateFromPreviousNamespace();
    expect(migrated.movedMutations).toBe(1);
    expect(runtime.domainMigrationCandidate).toBeNull();

    await runtime.start();
    const docKeepId = asDocumentId("doc_01JAUTHSURVIVE000001");
    await runtime.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${docKeepId}`,
        entityType: "document",
        entityId: docKeepId,
        spaceId: asSpaceId("spc_inbox"),
        scopeRootType: "document",
        scopeRootId: docKeepId,
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-12-07T00:00:00.000Z",
        data: { id: docKeepId, title: "Keep during expired session" },
      },
    ]);

    // SESSION_EXPIRED pauses while preserving replica & outbox, then resumes on relogin
    await runtime.engine.syncNow();
    expect(runtime.getSnapshot().authAction?.kind).toBe("session_expired");
    expect(runtime.getSnapshot().syncState.phase).toBe("paused_session_expired");
    expect(await runtime.replicaStore.getEntity("document", docKeepId)).not.toBeNull();

    authFailureCode = null;
    await runtime.resumeAfterRelogin();
    expect(runtime.getSnapshot().authAction).toBeNull();
    expect(runtime.getSnapshot().syncState.phase).toBe("idle");

    // TOKEN_REVOKED wipes replica + SW attachment cache while preserving outbox for escape export
    authFailureCode = "TOKEN_REVOKED";
    await runtime.engine.syncNow();
    expect(runtime.getSnapshot().authAction?.kind).toBe("token_revoked");
    expect(runtime.getSnapshot().syncState.phase).toBe("revoked");
    expect(await runtime.replicaStore.getEntity("document", docKeepId)).toBeNull();
    expect(deletedCacheNames).toContain(`inkade-att-${runtime.namespace}`);
    expect((await runtime.outboxStore.listMutations()).length).toBeGreaterThanOrEqual(1);

    // Unflushed 250ms draft is flushed & stores closed BEFORE INKADE_SKIP_WAITING
    const draftDocId = asDocumentId("doc_01JPWAFLUSH000000001");
    runtime.engine.enqueueDraftContent({
      documentId: draftDocId,
      baseVersion: 1,
      contentMarkdown: "Tail keystroke before PWA update",
    });

    const swMock = makeMockServiceWorkerContainer();
    registerSafePwa({ isProd: true, embed: false, serviceWorker: swMock.sw });
    if (harness.document.readyState !== "complete") {
      harness.window.dispatchEvent(new harness.window.Event("load"));
    }
    await Promise.resolve();
    await Promise.resolve();
    swMock.emitUpdateFound();
    expect(getPwaUpdateSnapshot().updateAvailable).toBe(true);

    let reloaded = false;
    const updatePromise = applySafePwaUpdate({
      serviceWorker: swMock.sw,
      locationReload: () => {
        reloaded = true;
      },
      flushAndCloseStores: async () => {
        await runtime.flushAndCloseForUpdate();
        expect(swMock.postedToWaiting).toHaveLength(0);
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closeCount).toBeGreaterThanOrEqual(1);
    expect(swMock.postedToWaiting).toEqual([{ type: "INKADE_SKIP_WAITING" }]);
    expect(reloaded).toBe(false);

    const flushed = await runtime.outboxStore.listMutations();
    expect(
      flushed.some(
        (m) =>
          m.op.op === "prose.patch" &&
          m.op.documentId === draftDocId &&
          m.op.baseVersion === 1 &&
          m.op.baseContentSha256.length === 64 &&
          m.op.contentMarkdown === "Tail keystroke before PWA update",
      ),
    ).toBe(true);

    swMock.emitControllerChange();
    await updatePromise;
    expect(reloaded).toBe(true);
  });

  test("detectSafariItpRisk identifies non-standalone Safari/WebKit only", () => {
    expect(
      detectSafariItpRisk({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
        navigatorStandalone: false,
        displayModeStandalone: false,
        isTauri: false,
      }),
    ).toBe(true);
    expect(
      detectSafariItpRisk({
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        navigatorStandalone: false,
        displayModeStandalone: false,
        isTauri: false,
      }),
    ).toBe(true);
    expect(
      detectSafariItpRisk({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
        navigatorStandalone: true,
        isTauri: false,
      }),
    ).toBe(false);
    expect(
      detectSafariItpRisk({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        isTauri: false,
      }),
    ).toBe(false);
    expect(
      detectSafariItpRisk({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
        isTauri: true,
      }),
    ).toBe(false);
  });

  test("api.ts supports remote serverBaseUrl persistence and in-memory X-Inkade-Sidecar-Secret injection", async () => {
    const harness = installWebDomHarness({ url: "http://tauri.localhost/" });
    cleanups.push(() => harness.cleanup());

    expect(getEffectiveServerBaseUrl()).toBe("");
    setRemoteServerBaseUrl("https://remote.inkade.example///");
    expect(harness.window.localStorage.getItem(DESKTOP_SERVER_URL_KEY)).toBe(
      "https://remote.inkade.example",
    );
    expect(getEffectiveServerBaseUrl()).toBe("https://remote.inkade.example");
    expect(() => setRemoteServerBaseUrl("javascript:alert(1)")).toThrow();

    setSidecarSecret("  sec_256_secret_token  ");
    expect(getSidecarSecret()).toBe("sec_256_secret_token");
    expect(harness.window.localStorage.getItem("sec_256_secret_token")).toBeNull();
    expect(harness.window.sessionStorage.length).toBe(0);

    const capturedHeaders: Array<{ readonly url: string; readonly secret: string | null }> = [];
    const prevFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      capturedHeaders.push({ url, secret: headers.get(SIDECAR_SECRET_HEADER) });
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, service: "inkade", dialect: "sqlite", timestamp: "now" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }) as typeof fetch;
    cleanups.push(() => {
      globalThis.fetch = prevFetch;
    });

    await getInkadeClient().bootstrap.health();
    expect(capturedHeaders).toEqual([
      {
        url: "https://remote.inkade.example/api/v1/health",
        secret: "sec_256_secret_token",
      },
    ]);

    setRemoteServerBaseUrl(null);
    expect(getEffectiveServerBaseUrl()).toBe("");
    setSidecarSecret(null);
    expect(getSidecarSecret()).toBeNull();
  });

  test("registerSafePwa works on sub-path deployments, avoids auto-reload, and handles vite:preloadError", async () => {
    const harness = installWebDomHarness({ url: "https://host.example/inkade/spaces" });
    cleanups.push(() => harness.cleanup());

    harness.window.__INKADE_BASE_PATH__ = "/inkade";
    cleanups.push(() => {
      delete harness.window.__INKADE_BASE_PATH__;
    });

    const swMock = makeMockServiceWorkerContainer();
    const dispose = registerSafePwa({ isProd: true, embed: false, serviceWorker: swMock.sw });
    cleanups.push(dispose);
    if (harness.document.readyState !== "complete") {
      harness.window.dispatchEvent(new harness.window.Event("load"));
    }
    await Promise.resolve();
    await Promise.resolve();

    expect(swMock.registeredCalls).toEqual([{ url: "/inkade/sw.js", scope: "/inkade/" }]);
    swMock.emitControllerChange();
    expect(getPwaUpdateSnapshot().preloadErrorDetected).toBe(false);

    postSwNamespace("ns_subpath", swMock.sw);
    expect(swMock.postedToController).toContainEqual({
      type: "INKADE_SW_SET_NAMESPACE",
      namespace: "ns_subpath",
    });

    await purgeSwAttachmentCache("ns_subpath", swMock.sw);
    expect(swMock.postedToController).toContainEqual({
      type: "INKADE_SW_PURGE_NAMESPACE",
      namespace: "ns_subpath",
    });

    harness.window.dispatchEvent(new harness.window.Event("vite:preloadError"));
    expect(getPwaUpdateSnapshot().preloadErrorDetected).toBe(true);
    expect(getPwaUpdateSnapshot().updateAvailable).toBe(true);
  });

  test("createWebSyncRuntime attaches window online/offline listeners and cleans them up on dispose", async () => {
    const harness = installWebDomHarness({ url: "http://localhost:3456/" });
    cleanups.push(() => harness.cleanup());

    const client = createInkadeClient({ baseUrl: "http://localhost:3456" });
    const runtime = createWebSyncRuntime({
      client,
      embed: true,
      initialOnline: true,
    });
    await runtime.start();

    harness.window.dispatchEvent(new harness.window.Event("offline"));
    expect(runtime.engine.getState().online).toBe(false);

    harness.window.dispatchEvent(new harness.window.Event("online"));
    expect(runtime.engine.getState().online).toBe(true);

    await runtime.dispose();
    harness.window.dispatchEvent(new harness.window.Event("offline"));
    expect(runtime.engine.getState().online).toBe(true);
  });

  test("discoverEditorPrewarmUrls resolves ./assets/... from app root on nested /docs/* and /settings/* routes", async () => {
    const prevFetch = globalThis.fetch;
    cleanups.push(() => {
      globalThis.fetch = prevFetch;
    });

    for (const routeUrl of [
      "https://host.example/docs/doc_01ARZ3NDEKTSV4RRFFQ69G5FA1",
      "https://host.example/settings/sync",
    ]) {
      const harness = installWebDomHarness({ url: routeUrl });
      globalThis.fetch = ((input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        expect(url).toBe("https://host.example/prewarm-manifest.json");
        return Promise.resolve(
          new Response(
            JSON.stringify({
              urls: ["./assets/vendor-tiptap-ABC123.js", "./assets/vendor-markdown-DEF456.js"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }) as typeof fetch;

      expect(resolveAppRootAssetUrl("./assets/vendor-tiptap-ABC123.js").href).toBe(
        "https://host.example/assets/vendor-tiptap-ABC123.js",
      );
      const urls = await discoverEditorPrewarmUrls();
      expect(urls).toEqual([
        "https://host.example/assets/vendor-tiptap-ABC123.js",
        "https://host.example/assets/vendor-markdown-DEF456.js",
      ]);
      harness.cleanup();
    }
  });

  test("fflate roundtrip helper sanity for empty string", () => {
    const u8 = strToU8("ok");
    expect(u8.byteLength).toBe(2);
  });

  test("createWebSyncRuntime never falls back to a previous principal's lastActive namespace when workspaceId/principalId are absent", () => {
    const harness = installWebDomHarness({ url: "https://switch-guard.test/" });
    cleanups.push(() => harness.cleanup());

    const aliceMeta = {
      namespace: "ns_alice_previous_principal",
      serverInstanceId: "srv_corp",
      serverOrigin: "https://switch-guard.test",
      workspaceId: asWorkspaceId("ws_alice"),
      principalId: "user:usr_alice",
      updatedAt: "2026-12-07T00:00:00.000Z",
    };
    new SyncNamespaceRegistry().setActiveNamespace(aliceMeta);

    const openedNamespaces: string[] = [];
    const runtime = createWebSyncRuntime({
      client: createInkadeClient({ baseUrl: "https://switch-guard.test", token: "tok_bob" }),
      embed: false,
      initialOnline: false,
      storeFactory: (ns) => {
        openedNamespaces.push(ns);
        return {
          replicaStore: new MemoryReplicaStore(ns),
          outboxStore: new MemoryOutboxStore(ns),
        };
      },
      webLocks: null,
    });
    cleanups.push(() => runtime.dispose());

    expect(runtime.namespace).not.toBe(aliceMeta.namespace);
    expect(openedNamespaces).not.toContain(aliceMeta.namespace);
  });

  test("[W3D P1-4b] Web runtime stamps protocolVersion and reports inactive legacy V2 outbox mutations as non-blocking diagnostics", async () => {
    const harness = installWebDomHarness({ url: "https://v3-guard.test/" });
    cleanups.push(() => harness.cleanup());

    const wsId = asWorkspaceId("ws_default");
    const legacyNs = "ns_web_inactive_v2_legacy";
    const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
    registry.setActiveNamespace({
      namespace: legacyNs,
      serverInstanceId: "srv_prod_1",
      serverOrigin: "https://v3-guard.test",
      workspaceId: wsId,
      principalId: "usr_legacy",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });

    const legacyOp: SyncMutationOp = JSON.parse(
      JSON.stringify({
        kind: "document.update_content",
        entityId: asDocumentId("doc_web_legacy"),
        baseVersion: 1,
        contentMarkdown: "unsynced V2 prose",
        contentSha256: sha256Hex("unsynced V2 prose"),
      }),
    ) as SyncMutationOp;

    const inactiveOutbox = new MemoryOutboxStore(legacyNs);
    await inactiveOutbox.enqueue({
      mutationId: "mut_web_legacy_v2",
      clientId: "cli_web_v2",
      clientSeq: 1,
      partitionKey: "doc:doc_web_legacy",
      dependsOn: [],
      op: legacyOp,
      status: "pending",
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
    });

    const runtime = createWebSyncRuntime({
      client: createInkadeClient({ baseUrl: "https://v3-guard.test", token: "tok_v3_owner" }),
      embed: false,
      workspaceId: wsId,
      principalId: "usr_v3_active",
      serverInstanceId: "srv_prod_1",
      initialOnline: false,
      webLocks: null,
      storeFactory: (ns) => ({
        replicaStore: new MemoryReplicaStore(ns),
        outboxStore: new MemoryOutboxStore(ns),
      }),
      outboxFactory: (ns) => (ns === legacyNs ? inactiveOutbox : new MemoryOutboxStore(ns)),
    });
    cleanups.push(() => runtime.dispose());

    const activeMeta = new SyncNamespaceRegistry({ storage: harness.window.localStorage })
      .getLastActiveNamespace();
    expect(activeMeta?.namespace).toBe(runtime.namespace);
    expect(activeMeta?.protocolVersion).toBe(LOCAL_SYNC_STORAGE_VERSION);

    await runtime.start();
    const state = runtime.engine.getState();
    // D5 namespace isolation: inactive namespaces are diagnostics-only and never block the active namespace.
    expect(state.protocolMismatchBlocked).toBe(false);
    expect(state.blockedReason).toBeNull();
    expect(state.inactiveNamespaceDiagnostics?.map((entry) => entry.namespace)).toContain(legacyNs);
    expect(state.inactiveNamespaceDiagnostics?.[0]?.blockedReasons).toContain(
      "legacy_outbox_mutations",
    );
  });

  test("[P1-6] Web replicaStore.selfHealReset() triggers business prefix invalidations on ObjectReplicaController", async () => {
    const harness = installWebDomHarness({ url: "https://self-heal-web.test/" });
    cleanups.push(() => harness.cleanup());

    const runtime = createWebSyncRuntime({
      client: createInkadeClient({ baseUrl: "https://self-heal-web.test", token: "tok_heal" }),
      embed: false,
      workspaceId: asWorkspaceId("ws_heal"),
      principalId: "usr_heal",
      serverInstanceId: "srv_heal",
      initialOnline: false,
      webLocks: null,
      storeFactory: (ns) => ({
        replicaStore: new MemoryReplicaStore(ns),
        outboxStore: new MemoryOutboxStore(ns),
      }),
    });
    cleanups.push(() => runtime.dispose());

    const keys: string[] = [];
    const sink: InvalidationSink = {
      invalidateQueries: (opts) => {
        keys.push(JSON.stringify(opts.queryKey));
      },
    };
    const detach = runtime.objectReplica.attachInvalidationSink(sink);
    cleanups.push(detach);

    await runtime.replicaStore.selfHealReset();

    expect(keys).toContain(JSON.stringify(inkadeQueryKeys.documentsPrefix()));
    expect(keys).toContain(JSON.stringify(inkadeQueryKeys.tasksPrefix()));
    expect(keys).toContain(JSON.stringify(inkadeQueryKeys.projectsPrefix()));
    expect(keys).toContain(JSON.stringify(queryCollectionKey("custom-object")));

    // Unsettled optimistic entries (syncSeq === 0) must not fire premature invalidations
    keys.length = 0;
    await runtime.replicaStore.applyEntriesMonotonic([
      {
        key: "task:tsk_optimistic_only",
        entityType: "task",
        entityId: "tsk_optimistic_only",
        spaceId: asSpaceId("spc_heal"),
        scopeRootType: "task",
        scopeRootId: "tsk_optimistic_only",
        syncSeq: 0,
        version: 1,
        updatedAt: "2026-12-10T00:00:00.000Z",
        data: { id: "tsk_optimistic_only", title: "Optimistic" },
      },
    ]);
    expect(keys).toEqual([]);
  });

  test("start() rolls back started=false, writes SyncEngineState.lastError, classifies OpfsNamespaceLockedError, and allows retry", async () => {
    const harness = installWebDomHarness({ url: "https://start-rollback.test/" });
    cleanups.push(() => harness.cleanup());

    let failAttempt = true;
    const workerFactory = createInMemorySqliteWorkerPortFactory();
    cleanups.push(() => workerFactory.disposeAll());

    const lockedPortFactory = () => {
      if (failAttempt) {
        return {
          onmessage: null as ((event: { readonly data: unknown }) => void) | null,
          postMessage(msg: unknown) {
            const req = msg as { readonly id: number; readonly kind: string };
            queueMicrotask(() => {
              this.onmessage?.({
                data: {
                  id: req.id,
                  ok: false,
                  error: {
                    name: "OpfsNamespaceLockedError",
                    message: 'OPFS storage for namespace "ns_locked" is held by another tab',
                  },
                },
              });
            });
          },
          close() {},
        };
      }
      return workerFactory.createPort();
    };

    const runtime = createWebSyncRuntime({
      client: createInkadeClient({ baseUrl: "https://start-rollback.test", token: "tok_locked" }),
      embed: false,
      workspaceId: asWorkspaceId("ws_locked"),
      principalId: "usr_locked",
      serverInstanceId: "srv_locked",
      initialOnline: false,
      webLocks: null,
      workerPortFactory: lockedPortFactory,
    });
    cleanups.push(() => runtime.dispose());

    let caught: unknown = null;
    try {
      await runtime.start();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe("OpfsNamespaceLockedError");
    expect(runtime.engine.getState().lastError).toContain("held by another tab");
    const degradedSnap = runtime.getSnapshot();
    expect(degradedSnap.syncState.lastError).toContain("held by another tab");
    expect(degradedSnap.degradedState.degraded).toBe(true);
    expect(degradedSnap.degradedState.kind).toBe("opfs_locked");
    expect(degradedSnap.degradedState.directOnlineFallback).toBe(true);

    // Retry must NOT be skipped due to stale started=true!
    failAttempt = false;
    await runtime.start();
    const recoveredSnap = runtime.getSnapshot();
    expect(recoveredSnap.degradedState.degraded).toBe(false);
    expect(recoveredSnap.syncState.lastError).toBeNull();
  });

  test("sync-sqlite.worker attaches its ?url WASM locate wrapper even when wa-sqlite-worker already set self.onmessage", async () => {
    class FakeWorkerGlobalScope {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      readonly location = { href: "https://app.inkade.test/assets/sync-sqlite.worker-abc.js" };
      postMessage(_msg: unknown): void {}
    }
    const fakeSelf = new FakeWorkerGlobalScope();
    const priorOnMessage = () => {};
    fakeSelf.onmessage = priorOnMessage;

    const prevScopeDesc = Object.getOwnPropertyDescriptor(globalThis, "WorkerGlobalScope");
    const prevSelfDesc = Object.getOwnPropertyDescriptor(globalThis, "self");
    Object.defineProperty(globalThis, "WorkerGlobalScope", {
      configurable: true,
      writable: true,
      value: FakeWorkerGlobalScope,
    });
    Object.defineProperty(globalThis, "self", {
      configurable: true,
      writable: true,
      value: fakeSelf,
    });
    try {
      await import(`./sync-sqlite.worker.ts?worker_attach_test=${Date.now()}`);
      expect(fakeSelf.onmessage).not.toBeNull();
      expect(fakeSelf.onmessage).not.toBe(priorOnMessage);
    } finally {
      if (prevScopeDesc) Object.defineProperty(globalThis, "WorkerGlobalScope", prevScopeDesc);
      else Reflect.deleteProperty(globalThis, "WorkerGlobalScope");
      if (prevSelfDesc) Object.defineProperty(globalThis, "self", prevSelfDesc);
      else Reflect.deleteProperty(globalThis, "self");
    }
  });

  test("prewarm manifest rules exclude heavy on-demand/settings chunks, retain markdown/structured, and built manifest satisfies invariants", async () => {
    const manifestUrls = collectPrewarmManifestUrls({
      "assets/AppShell-1111aaaa.js": {
        type: "chunk",
        imports: [
          "assets/vendor-react-2222bbbb.js",
          "assets/vendor-markdown-3333cccc.js",
          "assets/vendor-structured-4444dddd.js",
          "assets/vendor-mermaid-5555eeee.js",
          "assets/vendor-katex-6666ffff.js",
          "assets/vendor-calendar-7777gggg.js",
          "assets/vendor-temporal-8888hhhh.js",
          "assets/SettingsPage-9999iiii.js",
          "assets/OfflineSyncSettings-0000jjjj.js",
        ],
        viteMetadata: {
          importedCss: new Set([
            "assets/AppShell-1111aaaa.css",
            "assets/vendor-katex-6666ffff.css",
            "assets/index-aaaabbbb.css",
          ]),
        },
      },
      "assets/vendor-markdown-3333cccc.js": { type: "chunk", imports: [] },
      "assets/vendor-structured-4444dddd.js": { type: "chunk", imports: [] },
      "assets/vendor-tiptap-1234abcd.js": { type: "chunk", imports: [] },
      "assets/vendor-mermaid-5555eeee.js": { type: "chunk", imports: [] },
      "assets/vendor-katex-6666ffff.js": { type: "chunk", imports: [] },
      "assets/vendor-calendar-7777gggg.js": { type: "chunk", imports: [] },
      "assets/vendor-temporal-8888hhhh.js": { type: "chunk", imports: [] },
      "assets/SettingsPage-9999iiii.js": { type: "chunk", imports: [] },
      "assets/OfflineSyncSettings-0000jjjj.js": { type: "chunk", imports: [] },
      "assets/SyncAndMirrorSettings-1111kkkk.js": { type: "chunk", imports: [] },
      "assets/vendor-react-2222bbbb.js": { type: "chunk", imports: [] },
    });

    expect(manifestUrls).toContain("./assets/vendor-markdown-3333cccc.js");
    expect(manifestUrls).toContain("./assets/vendor-structured-4444dddd.js");
    expect(manifestUrls).toContain("./assets/vendor-tiptap-1234abcd.js");
    for (const forbidden of [
      "vendor-mermaid",
      "vendor-katex",
      "vendor-calendar",
      "vendor-temporal",
      "SettingsPage",
      "OfflineSyncSettings",
      "SyncAndMirrorSettings",
      "vendor-react",
      "assets/index-",
    ]) {
      expect(manifestUrls.some((url) => url.includes(forbidden))).toBe(false);
    }

    const builtManifestPath = resolve(import.meta.dir, "../../dist/prewarm-manifest.json");
    if (existsSync(builtManifestPath)) {
      const parsed = (await Bun.file(builtManifestPath).json()) as {
        readonly urls?: readonly string[];
      };
      const builtUrls = parsed.urls ?? [];
      expect(builtUrls.some((url) => url.includes("assets/vendor-markdown-"))).toBe(true);
      expect(builtUrls.some((url) => url.includes("assets/vendor-structured-"))).toBe(true);
      for (const forbidden of [
        "vendor-mermaid",
        "vendor-katex",
        "vendor-calendar",
        "vendor-temporal",
        "Settings",
      ]) {
        expect(builtUrls.some((url) => url.includes(forbidden))).toBe(false);
      }
    }
  });

  test("discoverEditorPrewarmUrls degrades silently on 404 and malformed prewarm-manifest.json", async () => {
    const prevFetch = globalThis.fetch;
    cleanups.push(() => {
      globalThis.fetch = prevFetch;
    });

    const harness = installWebDomHarness({ url: "https://host.example/daily" });
    cleanups.push(() => harness.cleanup());

    globalThis.fetch = Object.assign(
      () => Promise.resolve(new Response("Not Found", { status: 404 })),
      { preconnect: prevFetch.preconnect },
    );
    expect(await discoverEditorPrewarmUrls()).toEqual([]);

    globalThis.fetch = Object.assign(
      () =>
        Promise.resolve(
          new Response("{not-valid-json", {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      { preconnect: prevFetch.preconnect },
    );
    expect(await discoverEditorPrewarmUrls()).toEqual([]);
  });
});
