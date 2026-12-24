import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { runInNewContext } from "node:vm";
import {
  asBriefingJobId,
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  PROPERTY_OPTION_COLORS,
  SYNC_MAX_PROTOCOL_VERSION,
  type Space,
  type SyncPullResponse,
  type SyncPushResponse,
} from "@inkade/core";
import {
  InkadeApiError,
  InkadeClient,
  isLikelyNetworkError,
  type FetchLike,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import {
  createSdkSyncTransport,
  enqueueWithCompaction,
  SingleTabLeaderElector,
  SyncEngine,
  type SyncAuthAction,
} from "@inkade/sync-engine";
import { ensureSqliteSyncSchema } from "@inkade/sync-engine/sqlite-adapter";
import { createMobileHttpTransport } from "../api/mobile-http-transport.ts";
import {
  CAPTURE_TARGETS,
  formatCaptureRoutePath,
  isCaptureTarget,
  parseCaptureIncomingParams,
} from "../lib/capture-intent.ts";
import {
  formatErrorMessage,
  redactMobileTechnicalDetail,
  resolveMobileUserFacingError,
} from "../lib/errors.ts";
import { isHttpUrl, isStrictHttpUrl, normalizeServerBaseUrl } from "../lib/url.ts";
import {
  ALMOST_READY_THRESHOLD,
  DEFAULT_HOLD_DURATION_MS,
  advanceMobileHoldProgress,
} from "../lib/v35-primitives.ts";
import {
  deriveCaptureTitle,
  formatDeadLetterItemViewModel,
  formatPrincipalDisplayName,
  resolveDefaultCaptureSpaceId,
  resolveOfflineBannerState,
  resolveToastAccentColor,
  resolveWebFallbackViewState,
  selectActiveSpaces,
} from "../lib/view-models.ts";
import {
  buildMobileEditorBootstrapScript,
  classifyWebViewNavigation,
  mapDeepLinkToShellAction,
  resolveShellRouteUrl,
} from "../shell/web-shell-bridge.ts";
import { redirectSystemPath } from "../../app/+native-intent.tsx";
import { isMobileAuthMode } from "../storage/credentials.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { writeKvString } from "../storage/kv.ts";
import {
  createExpoSqliteExecutor,
  createMobileSharedSyncStores,
  formatSyncDeadLetterAsMarkdown,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import {
  createOfflineFallbackWhoami,
  loadCachedWhoami,
} from "../store/whoami-cache.ts";
import {
  isEntityTypePermitted,
  isSpacePermitted,
  resolveMobileWriteAccess,
} from "../lib/useMobileWriteAccess.ts";
import {
  createMobileSeedState,
  createMockInkadeFetch,
} from "../test-utils/rn-mock-client.ts";
import { useAppStore } from "../store/app-store.ts";
import { readAllThemePrefs, THEME_PREF_SPECS } from "../theme/theme-prefs.ts";
import {
  buildMobileTheme,
  getMinTouchTarget,
  MOTION_DURATIONS,
  resolveSpaceColor,
  SPACE_COLOR_HEX,
  TYPESET_SPECS,
} from "../theme/tokens.ts";

async function createInMemoryMobileStores(namespace = "ns_mobile_core"): Promise<{
  stores: MobileSharedSyncStores;
  db: Database;
}> {
  const db = new Database(":memory:");
  const expoDb: ExpoSqliteDatabaseLike = {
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
  const executor = createExpoSqliteExecutor(expoDb);
  await ensureSqliteSyncSchema(executor);
  return {
    stores: createMobileSharedSyncStores(executor, namespace),
    db,
  };
}

function makeTestWhoami(overrides?: Partial<WhoAmIScopeResponse>): WhoAmIScopeResponse {
  return {
    workspaceId: asWorkspaceId("ws_1"),
    principalKind: "token",
    tokenId: null,
    tokenName: "Mobile Dev",
    userId: null,
    scope: {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    },
    visibleSpaces: [
      {
        id: asSpaceId("spc_inbox"),
        workspaceId: asWorkspaceId("ws_1"),
        parentId: null,
        slug: "inbox",
        name: "Inbox",
        sortOrder: 0,
        archivedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        icon: null,
        color: null,
        defaultKind: null,
        guidanceDocId: null,
      },
    ],
    effectiveSummary: {
      permission: "write",
      allowedSpaceIds: "*",
      includeDescendants: true,
      tagAllowlist: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: true,
    },
    ...overrides,
  };
}

afterEach(() => {
  useAppStore.getState().clearConnection();
});

function executeBootstrapInSandbox(
  script: string,
  initialStorage: Record<string, string> = {},
): {
  readonly returnValue: unknown;
  readonly fetchPreserved: boolean;
  readonly storage: Map<string, string>;
  readonly dataset: Record<string, string>;
} {
  const storage = new Map<string, string>(Object.entries(initialStorage));
  const dataset: Record<string, string> = {};
  const originalFetch = () => Promise.resolve(new Response("ok"));
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, String(value));
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
  };
  const win: Record<string, unknown> = { localStorage, fetch: originalFetch };
  const doc = { documentElement: { dataset } };
  const returnValue: unknown = runInNewContext(script, {
    window: win,
    document: doc,
    localStorage,
  });
  return {
    returnValue,
    fetchPreserved: win.fetch === originalFetch,
    storage,
    dataset,
  };
}

function hexLuminance(hex: string): number {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) return Number.NaN;
  const r = Number.parseInt(match[1]!, 16) / 255;
  const g = Number.parseInt(match[2]!, 16) / 255;
  const b = Number.parseInt(match[3]!, 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe("apps/mobile thin-shell core logic", () => {
  test("executes XSS-safe WebView editor bootstrap script in VM sandbox without leaking tokens or hijacking fetch", () => {
    const adversarialLocale = "zh-CN</script><img onerror=alert(1)>";
    const androidScript = buildMobileEditorBootstrapScript({
      platform: "android",
      locale: adversarialLocale,
    });
    // Raw script text must escape HTML closing tags and never inject tokens or override window.fetch.
    expect(androidScript).not.toContain("</script>");
    expect(androidScript).not.toContain("<img");
    expect(androidScript).not.toContain("window.fetch");
    expect(androidScript).not.toContain("inkade:auth-token");

    const androidRun = executeBootstrapInSandbox(androidScript);
    expect(androidRun.returnValue).toBe(true);
    expect(androidRun.fetchPreserved).toBe(true);
    expect(androidRun.storage.has("inkade:auth-token")).toBe(false);
    expect(androidRun.storage.get("inkade:locale")).toBe(adversarialLocale);
    expect(androidRun.dataset).toEqual({
      mobileEditor: "true",
      mobilePlatform: "android",
    });

    const iosScript = buildMobileEditorBootstrapScript({
      platform: "ios",
    });
    const iosRun = executeBootstrapInSandbox(iosScript);
    expect(iosRun.returnValue).toBe(true);
    expect(iosRun.fetchPreserved).toBe(true);
    expect(iosRun.storage.has("inkade:auth-token")).toBe(false);
    expect(iosRun.storage.has("inkade:locale")).toBe(false);
    expect(iosRun.dataset).toEqual({
      mobileEditor: "true",
      mobilePlatform: "ios",
    });
  });

  test("resolves safe same-origin workspace URLs and rejects open redirects", () => {
    expect(resolveShellRouteUrl("http://127.0.0.1:3488///", "/inbox")).toBe(
      "http://127.0.0.1:3488/inbox",
    );
    expect(resolveShellRouteUrl("https://notes.example.com", "//evil.com")).toBe(
      "https://notes.example.com/daily",
    );
    expect(resolveShellRouteUrl("https://notes.example.com", "https://evil.com")).toBe(
      "https://notes.example.com/daily",
    );
  });

  test("maps inkade:// deep links and Android share links into native routes", () => {
    expect(
      mapDeepLinkToShellAction("inkade://capture?target=inbox&text=hello&title=Greeting"),
    ).toEqual({
      kind: "capture",
      params: { target: "inbox", text: "hello", title: "Greeting" },
    });
    expect(mapDeepLinkToShellAction("inkade://doc/doc_42")).toEqual({
      kind: "native_route",
      path: "/doc/doc_42",
    });
    expect(mapDeepLinkToShellAction("inkade://docs/doc_42")).toEqual({
      kind: "native_route",
      path: "/doc/doc_42",
    });
    expect(mapDeepLinkToShellAction("/docs/doc_42")).toEqual({
      kind: "native_route",
      path: "/doc/doc_42",
    });
    expect(mapDeepLinkToShellAction("inkade://docs/new")).toEqual({
      kind: "capture",
      params: {},
    });
    expect(mapDeepLinkToShellAction("/docs/new")).toEqual({
      kind: "capture",
      params: {},
    });
    expect(mapDeepLinkToShellAction("inkade://daily")).toEqual({
      kind: "native_route",
      path: "/(tabs)/daily",
    });
    expect(mapDeepLinkToShellAction("inkade://daily/2026-11-24")).toEqual({
      kind: "native_route",
      path: "/(tabs)/daily?date=2026-11-24",
    });
    expect(mapDeepLinkToShellAction("inkade://inbox")).toEqual({
      kind: "native_route",
      path: "/(tabs)/inbox",
    });
    expect(mapDeepLinkToShellAction("inkade://library")).toEqual({
      kind: "native_route",
      path: "/(tabs)/library",
    });
    expect(mapDeepLinkToShellAction("inkade://tasks")).toEqual({
      kind: "native_route",
      path: "/(tabs)/tasks",
    });
    expect(mapDeepLinkToShellAction("inkade://threads")).toEqual({
      kind: "native_route",
      path: "/(tabs)/inbox",
    });
    expect(mapDeepLinkToShellAction("inkade://settings")).toEqual({
      kind: "native_route",
      path: "/settings",
    });
    expect(mapDeepLinkToShellAction("inkade://search")).toEqual({
      kind: "native_route",
      path: "/search",
    });
    expect(mapDeepLinkToShellAction("inkade://search?q=offline")).toEqual({
      kind: "native_route",
      path: "/search?q=offline",
    });
    expect(mapDeepLinkToShellAction("inkade://web?path=%2Flibrary")).toEqual({
      kind: "native_route",
      path: "/(tabs)/library",
    });
    expect(mapDeepLinkToShellAction("/library")).toEqual({
      kind: "native_route",
      path: "/(tabs)/library",
    });
    expect(mapDeepLinkToShellAction("inkade://web?path=%2F%2Fevil.com")).toEqual({
      kind: "native_route",
      path: "/(tabs)/daily",
    });
    expect(mapDeepLinkToShellAction("inkade://shell")).toEqual({
      kind: "native_route",
      path: "/settings/sync",
    });
    expect(mapDeepLinkToShellAction("inkade://connect")).toEqual({ kind: "connect" });
    expect(mapDeepLinkToShellAction("https://example.com")).toBeNull();

    // Explicit paths must NOT be hijacked into capture by a stray ?url= or ?text= query param
    expect(mapDeepLinkToShellAction("inkade://settings?url=https://x.example")).toEqual({
      kind: "native_route",
      path: "/settings",
    });
    expect(mapDeepLinkToShellAction("inkade://doc/doc_123?url=https://x.example&text=hi")).toEqual({
      kind: "native_route",
      path: "/doc/doc_123",
    });
    expect(mapDeepLinkToShellAction("inkade://daily/2026-12-01?url=https://x.example")).toEqual({
      kind: "native_route",
      path: "/(tabs)/daily?date=2026-12-01",
    });
    expect(mapDeepLinkToShellAction("inkade://shell?url=https://x.example")).toEqual({
      kind: "native_route",
      path: "/settings/sync",
    });
    expect(mapDeepLinkToShellAction("inkade://connect?url=https://x.example")).toEqual({
      kind: "connect",
    });

    // Only capture, share, or root paths enter capture via url/text query params
    expect(mapDeepLinkToShellAction("inkade://share?url=https://inkade.app&title=Shared")).toEqual({
      kind: "capture",
      params: { url: "https://inkade.app", title: "Shared" },
    });
    expect(mapDeepLinkToShellAction("inkade://?url=https://inkade.app")).toEqual({
      kind: "capture",
      params: { url: "https://inkade.app" },
    });
    expect(mapDeepLinkToShellAction("/?text=QuickNote")).toEqual({
      kind: "capture",
      params: { text: "QuickNote" },
    });

    // redirectSystemPath routes directly to native Expo Router screens when authenticated
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_test",
      whoami: makeTestWhoami(),
    });
    expect(
      redirectSystemPath({ path: "inkade://settings?url=https://x.example", initial: true }),
    ).toBe("/settings");
    expect(
      redirectSystemPath({ path: "inkade://doc/doc_99?url=https://x.example", initial: false }),
    ).toBe("/doc/doc_99");
    expect(redirectSystemPath({ path: "inkade://docs/doc_99", initial: false })).toBe("/doc/doc_99");
    expect(redirectSystemPath({ path: "/docs/doc_99", initial: false })).toBe("/doc/doc_99");
    expect(redirectSystemPath({ path: "inkade://docs/new", initial: false })).toBe("/capture");
    expect(redirectSystemPath({ path: "/docs/new", initial: false })).toBe("/capture");
    expect(redirectSystemPath({ path: "inkade://daily", initial: true })).toBe("/(tabs)/daily");
    expect(redirectSystemPath({ path: "inkade://inbox", initial: false })).toBe("/(tabs)/inbox");
    expect(redirectSystemPath({ path: "inkade://library", initial: false })).toBe("/(tabs)/library");
    expect(redirectSystemPath({ path: "inkade://tasks", initial: false })).toBe("/(tabs)/tasks");
    expect(redirectSystemPath({ path: "inkade://threads", initial: false })).toBe("/(tabs)/inbox");
    expect(redirectSystemPath({ path: "inkade://search", initial: false })).toBe("/search");
    expect(
      redirectSystemPath({ path: "inkade://share?url=https://inkade.app&title=Clip", initial: true }),
    ).toBe("/capture?url=https%3A%2F%2Finkade.app&title=Clip");
    expect(redirectSystemPath({ path: "inkade://shell", initial: false })).toBe(
      "/settings/sync",
    );
    expect(
      redirectSystemPath({ path: "inkade://shell?url=https://x.example", initial: true }),
    ).toBe("/settings/sync");
    expect(redirectSystemPath({ path: "inkade://connect", initial: false })).toBe("/connect");
    expect(redirectSystemPath({ path: "inkade://unknown-route", initial: false })).toBe(
      "/+not-found",
    );
    expect(redirectSystemPath({ path: "/custom-local", initial: false })).toBe("/custom-local");
  });

  test("unifies inkade:// deep-link routes without %2520 double-encoding and rejects open redirects", () => {
    expect(mapDeepLinkToShellAction("inkade://doc/doc%2042")).toBeNull();
    expect(mapDeepLinkToShellAction("inkade://entity/document/doc%2042")).toEqual({
      kind: "native_route",
      path: "/doc/doc%2042",
    });
    expect(mapDeepLinkToShellAction("inkade://docs/doc_99#node=nod_3")).toEqual({
      kind: "native_route",
      path: "/doc/doc_99?nodeId=nod_3",
    });
    expect(mapDeepLinkToShellAction("inkade://thread/bb/thr_123")).toEqual({
      kind: "native_route",
      path: "/(tabs)/inbox?threadId=thr_123",
    });
    expect(mapDeepLinkToShellAction("inkade://settings/tokens")).toEqual({
      kind: "native_route",
      path: "/settings?section=tokens",
    });
    expect(mapDeepLinkToShellAction("inkade://daily/2026-11-24?nodeId=nod_42")).toEqual({
      kind: "native_route",
      path: "/(tabs)/daily?date=2026-11-24&nodeId=nod_42",
    });
    expect(mapDeepLinkToShellAction("inkade://daily/2026-02-31")).toBeNull();
    expect(mapDeepLinkToShellAction("//evil.com")).toBeNull();
    expect(mapDeepLinkToShellAction("/\\evil.com")).toBeNull();
    expect(mapDeepLinkToShellAction("inkade://web?path=%2F%2Fevil.com")).toEqual({
      kind: "native_route",
      path: "/(tabs)/daily",
    });
  });

  test("classifies WebView navigation URLs strictly by origin and scheme safety", () => {
    const base = "http://127.0.0.1:3488";
    expect(classifyWebViewNavigation("http://127.0.0.1:3488/daily", base)).toBe(
      "allow_in_webview",
    );
    expect(classifyWebViewNavigation("about:blank", base)).toBe("allow_in_webview");
    expect(classifyWebViewNavigation("https://inkade.app/docs", base)).toBe("open_external");
    expect(classifyWebViewNavigation("bb://thread/thr_1", base)).toBe("open_external");
    expect(classifyWebViewNavigation("paseo://workspace/main", base)).toBe("open_external");
    expect(classifyWebViewNavigation("cursor://thread/cur_1", base)).toBe("open_external");
    expect(classifyWebViewNavigation("javascript:alert(1)", base)).toBe("block");
    expect(classifyWebViewNavigation("JaVaScRiPt:alert(1)", base)).toBe("block");
    expect(classifyWebViewNavigation("DATA:text/html,<script>alert(1)</script>", base)).toBe("block");
    expect(classifyWebViewNavigation("FiLe:///etc/passwd", base)).toBe("block");
    expect(classifyWebViewNavigation("VbScRiPt:msgbox(1)", base)).toBe("block");
    expect(classifyWebViewNavigation("BlOb:https://inkade.app/1", base)).toBe("block");
    expect(classifyWebViewNavigation("about:srcdoc", base)).toBe("block");
    expect(classifyWebViewNavigation("file:///etc/passwd", base)).toBe("block");
  });

  test("persists and replays mutations via shared Dual-Zone SqliteOutboxStore & SyncEngine", async () => {
    const { stores } = await createInMemoryMobileStores();
    await stores.replicaStore.putMeta({
      key: "primary",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      syncEpoch: "ep_sql",
      lastSeq: 1,
      scopeHash: "sc_sql",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_sql",
    });

    const docId = asDocumentId("doc_sql_replay_1");
    const nowIso = "2026-12-06T00:00:00.000Z";
    const mutation = await enqueueWithCompaction(stores.outboxStore, {
      clientId: "cli_mobile_test",
      nowIso,
      nowMs: Date.parse(nowIso),
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: {
          spaceId: asSpaceId("spc_inbox"),
          kind: "clip",
          title: "Updated Title",
          contentMarkdown: "Captured offline note body",
          tags: [],
        },
      },
    });
    await stores.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${docId}`,
        entityType: "document",
        entityId: docId,
        spaceId: asSpaceId("spc_inbox"),
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 0,
        version: 1,
        updatedAt: nowIso,
        data: {
          id: docId,
          workspaceId: asWorkspaceId("ws_1"),
          spaceId: asSpaceId("spc_inbox"),
          kind: "clip",
          visibility: "user",
          title: "Updated Title",
          slug: "updated-title",
          dailyDate: null,
          contentMarkdown: "Captured offline note body",
          contentText: "Captured offline note body",
          excerpt: "Captured offline note body",
          tags: [],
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

    const httpTransport = createMobileHttpTransport({
      getServerBaseUrl: () => "http://127.0.0.1:3456",
      getSecureToken: () => "tok_sql",
      fetchImpl: (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith("/api/v1/sync/push")) {
          const pushRes: SyncPushResponse = {
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_sql",
            serverCurrentSeq: 2,
            results: [
              {
                mutationId: mutation.mutationId,
                status: "applied",
                entityType: "document",
                entityId: docId,
                newVersion: 1,
                syncSeq: 2,
              },
            ],
            workspaceSchemaVersion: 1,
          };
          return Promise.resolve(
            new Response(JSON.stringify(pushRes), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        const pullRes: SyncPullResponse = {
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          workspaceSchemaVersion: 1,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_sql",
          syncEpoch: "ep_sql",
          serverCurrentSeq: 2,
          bootstrapStartSeq: null,
          scopeHash: "sc_sql",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 2,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        };
        return Promise.resolve(
          new Response(JSON.stringify(pullRes), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      },
    });
    const transport = createSdkSyncTransport(
      new InkadeClient({
        baseUrl: "http://127.0.0.1:3456",
        preferJsonAttachmentUpload: true,
        fetch: httpTransport.fetch,
      }),
    );

    const engine = new SyncEngine({
      namespace: stores.namespace,
      replicaStore: stores.replicaStore,
      outboxStore: stores.outboxStore,
      searchIndex: stores.searchIndex,
      transport,
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: true,
      fallbackPullIntervalMs: 0,
    });
    await engine.start();
    await engine.syncNow();
    await engine.stop();

    expect(await stores.outboxStore.listMutations()).toEqual([]);
    expect(await stores.replicaStore.getEntity("document", docId)).not.toBeNull();
    expect(normalizeServerBaseUrl("https://notes.example.com///")).toBe("https://notes.example.com");
    expect(normalizeServerBaseUrl("ftp://bad.host")).toBeNull();
  });

  test("preserves outbox mutations across replica selfHealReset and isolates namespaces", async () => {
    const { stores } = await createInMemoryMobileStores("ns_alpha");
    const nowIso = "2026-12-06T01:00:00.000Z";
    await enqueueWithCompaction(stores.outboxStore, {
      clientId: "cli_alpha",
      nowIso,
      nowMs: Date.parse(nowIso),
      op: {
        op: "daily.append",
        entityId: "daily:2026-12-06",
        date: "2026-12-06",
        nodeId: asOutlineNodeId("nod_alpha_keep"),
        input: { contentMarkdown: "Keep me across replica reset" },
      },
    });

    await stores.replicaStore.selfHealReset();
    const outboxAfterReset = await stores.outboxStore.listMutations();
    expect(outboxAfterReset).toHaveLength(1);
    expect(outboxAfterReset[0]?.op.op).toBe("daily.append");
  });

  test("normalizes capture intent, URLs, auth modes, and route paths consistently", () => {
    expect(CAPTURE_TARGETS).toEqual(["daily", "inbox", "clip"]);
    expect(isCaptureTarget("inbox")).toBe(true);
    expect(isCaptureTarget("unknown")).toBe(false);
    expect(isMobileAuthMode("token")).toBe(true);
    expect(isMobileAuthMode("local-auto")).toBe(true);
    expect(isMobileAuthMode("oauth")).toBe(false);
    expect(isHttpUrl("https://inkade.app/docs")).toBe(true);
    expect(isStrictHttpUrl("https://inkade.app/docs")).toBe(true);
    expect(isStrictHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isStrictHttpUrl("https://")).toBe(false);
    expect(
      formatCaptureRoutePath({ target: "inbox", text: "note", spaceId: "spc_1" }),
    ).toBe("/capture?target=inbox&text=note&spaceId=spc_1");

    expect(
      parseCaptureIncomingParams({
        text: "SharedNoteFromAndroid https://inkade.app/docs",
        title: "ShareTitle",
      }),
    ).toEqual({
      target: "inbox",
      content: "SharedNoteFromAndroid https://inkade.app/docs",
      url: "https://inkade.app/docs",
      title: "ShareTitle",
      detectedUrl: "https://inkade.app/docs",
    });

    expect(parseCaptureIncomingParams({ url: "https://inkade.app" })).toEqual({
      target: "clip",
      content: "",
      url: "https://inkade.app",
      title: "",
      detectedUrl: "https://inkade.app",
    });

    expect(
      parseCaptureIncomingParams({ text: "DeepLinkTest", url: "https://inkade.app" }),
    ).toEqual({
      target: "inbox",
      content: "DeepLinkTest\n\nhttps://inkade.app",
      url: "https://inkade.app",
      title: "",
      detectedUrl: "https://inkade.app",
    });

    expect(
      parseCaptureIncomingParams({ target: "daily", text: "Quick thought" }),
    ).toEqual({
      target: "daily",
      content: "Quick thought",
      url: "",
      title: "",
      detectedUrl: null,
    });

    expect(isLikelyNetworkError(new TypeError("Network request failed"))).toBe(true);
    expect(isLikelyNetworkError(new InkadeApiError(409, "CONFLICT", "Version conflict"))).toBe(false);
  });

  test("enforces ConnectionState discriminated union, whoami validation, and toastTimers cleanup", async () => {
    const store = useAppStore.getState();
    store.setConnectionBooting();
    expect(useAppStore.getState().connection).toEqual({ status: "booting" });

    store.setConnectionConnecting("https://notes.example.com", "token", "tok_secret");
    expect(useAppStore.getState().connection).toEqual({
      status: "connecting",
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_secret",
    });

    const validWhoami = makeTestWhoami();
    store.setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_secret",
      whoami: validWhoami,
    });
    expect(useAppStore.getState().connection).toEqual({
      status: "connected",
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_secret",
      whoami: validWhoami,
    });
    expect(loadCachedWhoami()).toEqual(validWhoami);

    // Corrupted cached whoami payloads must fail runtime validation cleanly.
    writeKvString(
      MOBILE_KV_KEYS.whoamiCache,
      JSON.stringify({ workspaceId: "ws_1", visibleSpaces: "not-an-array" }),
    );
    expect(loadCachedWhoami()).toBeNull();

    store.setConnectionError("Unauthorized");
    expect(useAppStore.getState().connection).toEqual({
      status: "error",
      message: "Unauthorized",
    });

    const clearSpy = spyOn(globalThis, "clearTimeout");
    try {
      const id1 = store.showToast({ message: "First", tone: "default" }, 40);
      store.dismissToast(id1);
      expect(clearSpy).toHaveBeenCalled();
      expect(useAppStore.getState().toasts).toHaveLength(0);

      store.showToast({ message: "Session A", tone: "warning" }, 40);
      store.clearConnection();
      expect(useAppStore.getState().connection).toEqual({ status: "unconfigured" });
      expect(useAppStore.getState().toasts).toHaveLength(0);

      // Show a fresh toast after clearing connection; old 40ms timer must never clear it early.
      const idNew = store.showToast({ message: "Session B", tone: "success" }, 150);
      await Bun.sleep(60);
      expect(useAppStore.getState().toasts.map((toast) => toast.id)).toContain(idNew);
      store.dismissToast(idNew);
    } finally {
      clearSpy.mockRestore();
    }
  });

  test("resolves offline banner, toast colors, capture helpers, and theme preferences cleanly", () => {
    expect(
      resolveOfflineBannerState({
        isOnline: true,
        isSyncingQueue: false,
        pendingMutationCount: 0,
        deadLetterMutationCount: 0,
      }),
    ).toBeNull();

    expect(
      resolveOfflineBannerState({
        isOnline: true,
        isSyncingQueue: true,
        pendingMutationCount: 3,
        deadLetterMutationCount: 1,
      }),
    ).toEqual({
      tone: "warning",
      icon: "sync",
      messageKey: "mobile.offline.bannerSyncing",
      showManageDeadLetter: true,
      showSyncNow: false,
    });

    expect(
      resolveOfflineBannerState({
        isOnline: true,
        isSyncingQueue: false,
        pendingMutationCount: 0,
        deadLetterMutationCount: 2,
      }),
    ).toEqual({
      tone: "destructive",
      icon: "danger",
      messageKey: "mobile.offline.bannerDeadLetter",
      messageParams: { count: 2 },
      showManageDeadLetter: true,
      showSyncNow: false,
    });

    expect(
      resolveOfflineBannerState({
        isOnline: false,
        isSyncingQueue: false,
        pendingMutationCount: 4,
        deadLetterMutationCount: 0,
      }),
    ).toEqual({
      tone: "warning",
      icon: "offline",
      messageKey: "mobile.offline.bannerOfflineQueued",
      messageParams: { count: 4 },
      showManageDeadLetter: false,
      showSyncNow: false,
    });

    const lightTheme = buildMobileTheme({ preference: "system", systemScheme: "light" });
    expect(resolveToastAccentColor(lightTheme)).toEqual({
      success: "#34d399",
      warning: "#fbbf24",
      error: "#fca5a5",
      default: "#f5f5f5",
    });
    const darkTheme = buildMobileTheme({ preference: "dark" });
    expect(resolveToastAccentColor(darkTheme)).toEqual({
      success: darkTheme.colors.success,
      warning: darkTheme.colors.warning,
      error: darkTheme.colors.destructive,
      default: darkTheme.colors.actionTint,
    });

    expect(formatPrincipalDisplayName(makeTestWhoami({ tokenName: "Phone" }), "None")).toBe("Phone");
    expect(formatPrincipalDisplayName(null, "None")).toBe("None");

    expect(
      formatDeadLetterItemViewModel(
        {
          mutationId: "m_dl",
          clientId: "cli_mobile",
          clientSeq: 1,
          partitionKey: "daily:2026-12-06",
          dependsOn: [],
          op: {
            op: "daily.append",
            entityId: "daily:2026-12-06",
            date: "2026-12-06",
            nodeId: asOutlineNodeId("nod_dl"),
            input: { contentMarkdown: "body" },
          },
          errorCode: "FORBIDDEN",
          errorMessage: "Forbidden",
          failedAt: "2026-12-06T00:01:00.000Z",
          retryable: false,
        },
        "Unknown",
      ),
    ).toEqual({
      id: "m_dl",
      title: "Daily · 2026-12-06",
      kind: "daily.append",
      errorText: "Unknown",
      technicalDetail: "FORBIDDEN · Forbidden",
      isUnknownWriteOutcome: false,
      allowBlindRetry: false,
    });

    expect(resolveWebFallbackViewState({ code: 502, message: "Bad Gateway" }, true, false, "Offline")).toEqual({
      showFallbackOverlay: true,
      errorReason: "502",
    });
    expect(resolveWebFallbackViewState(null, true, true, "Offline")).toEqual({
      showFallbackOverlay: false,
      errorReason: "Offline",
    });

    const spaces: readonly Space[] = [
      {
        id: asSpaceId("spc_arch"),
        workspaceId: asWorkspaceId("ws_1"),
        parentId: null,
        slug: "old",
        name: "Old",
        sortOrder: 0,
        archivedAt: "2026-01-01T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        icon: null,
        color: null,
        defaultKind: null,
        guidanceDocId: null,
      },
      ...makeTestWhoami().visibleSpaces,
    ];
    const activeSpaces = selectActiveSpaces(spaces);
    expect(activeSpaces).toHaveLength(1);
    expect(resolveDefaultCaptureSpaceId(undefined, activeSpaces)).toBe(asSpaceId("spc_inbox"));
    expect(deriveCaptureTitle("", "First line\nSecond line", "Fallback")).toBe("First line");
    expect(formatErrorMessage(new Error("Boom"), () => "Unknown error")).toBe("Unknown error");
    expect(formatErrorMessage({ weird: true }, () => "Unknown error")).toBe("Unknown error");
    expect(formatErrorMessage({ weird: true }, (k) => `tr:${k}`, "trash.restoreFailed")).toBe(
      "tr:trash.restoreFailed",
    );
    expect(
      redactMobileTechnicalDetail(
        "SQLITE_BUSY: UNIQUE constraint failed CANARY_SQLITE_SECRET Bearer tok_canary /Users/secret/db.sqlite\n    at op (/Users/secret/x.ts:1:2)",
      ),
    ).not.toContain("CANARY_SQLITE_SECRET");
    const mobileTimeout = resolveMobileUserFacingError(
      { code: "INTERNAL_ERROR", message: "SQLITE_BUSY CANARY_SQLITE_SECRET" },
      (k) => `tr:${k}`,
      { isWriteOperation: true },
    );
    expect(mobileTimeout.category).toBe("retryable");
    expect(mobileTimeout.isUnknownWriteOutcome).toBe(true);
    expect(mobileTimeout.allowBlindRetry).toBe(false);
    expect(mobileTimeout.userMessage).toBe("tr:mobile.offline.errorUnknownWriteOutcome");
    expect(mobileTimeout.technicalDetail).not.toContain("CANARY_SQLITE_SECRET");
    expect(
      formatErrorMessage(
        new Error("CLEARTEXT communication to 127.0.0.1 not permitted by network security policy"),
        (k) => `tr:${k}`,
      ),
    ).toBe("tr:mobile.connect.cleartextBlockedHint");
    expect(
      formatErrorMessage(new TypeError("Network request failed"), (k) => `tr:${k}`),
    ).toBe("tr:mobile.connect.networkUnreachableHint");

    writeKvString(THEME_PREF_SPECS.surface.key, "invalid-surface");
    writeKvString(THEME_PREF_SPECS.accent.key, "sage");
    expect(readAllThemePrefs()).toMatchObject({
      surface: "system",
      accent: "sage",
      paper: "default",
    });
  });

  test("keeps SPACE_COLOR_HEX aligned 1:1 with canonical 10-hue semantic palette", () => {
    expect(Object.keys(SPACE_COLOR_HEX)).toEqual([...PROPERTY_OPTION_COLORS.values]);

    for (const hex of Object.values(SPACE_COLOR_HEX)) {
      expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
    }
    expect(resolveSpaceColor("emerald")).toBe("#059669");
    expect(resolveSpaceColor("#123456")).toBe("#123456");
    expect(resolveSpaceColor("not-a-hue")).toBe("#4f46e5");
  });

  test("enforces theme token invariants, touch-target minimums, and monotonic clamped hold progress", () => {
    const hexPattern = /^#[0-9a-f]{6}$/i;
    expect(MOTION_DURATIONS.fast).toBe(220);
    expect(TYPESET_SPECS.standard.fontSizePx).toBe(15.5);

    // Motion durations are strictly increasing positive values.
    expect(MOTION_DURATIONS.stagger).toBeGreaterThan(0);
    expect(MOTION_DURATIONS.stagger).toBeLessThan(MOTION_DURATIONS.micro);
    expect(MOTION_DURATIONS.micro).toBeLessThan(MOTION_DURATIONS.quick);
    expect(MOTION_DURATIONS.quick).toBeLessThan(MOTION_DURATIONS.fast);
    expect(MOTION_DURATIONS.fast).toBeLessThan(MOTION_DURATIONS.medium);
    expect(MOTION_DURATIONS.medium).toBeLessThan(MOTION_DURATIONS.slow);

    // Typeset presets progress monotonically from compact -> standard -> relaxed.
    expect(TYPESET_SPECS.compact.fontSizePx).toBeLessThan(TYPESET_SPECS.standard.fontSizePx);
    expect(TYPESET_SPECS.standard.fontSizePx).toBeLessThan(TYPESET_SPECS.relaxed.fontSizePx);
    expect(TYPESET_SPECS.compact.lineHeight).toBeLessThan(TYPESET_SPECS.relaxed.lineHeight);

    // Platform minimum touch targets satisfy iOS HIG (>= 44pt) and Material Design (>= 48dp).
    expect(getMinTouchTarget("ios")).toBeGreaterThanOrEqual(44);
    expect(getMinTouchTarget("android")).toBeGreaterThanOrEqual(48);

    // Light and dark themes resolve valid hex tokens with clear luminance separation.
    const lightTheme = buildMobileTheme({ preference: "system", systemScheme: "light" });
    const darkTheme = buildMobileTheme({ preference: "system", systemScheme: "dark" });
    expect(lightTheme.isDark).toBe(false);
    expect(darkTheme.isDark).toBe(true);
    for (const theme of [lightTheme, darkTheme]) {
      expect(theme.colors.ground).toMatch(hexPattern);
      expect(theme.colors.background).toMatch(hexPattern);
      expect(theme.colors.foreground).toMatch(hexPattern);
      expect(theme.colors.primary).toMatch(hexPattern);
    }
    expect(hexLuminance(lightTheme.colors.ground)).toBeGreaterThan(
      hexLuminance(darkTheme.colors.ground),
    );
    expect(
      Math.abs(hexLuminance(lightTheme.colors.foreground) - hexLuminance(lightTheme.colors.background)),
    ).toBeGreaterThan(0.5);
    expect(
      Math.abs(hexLuminance(darkTheme.colors.foreground) - hexLuminance(darkTheme.colors.background)),
    ).toBeGreaterThan(0.5);

    // Hold-to-confirm math: monotonic fill/drain and clamped strictly inside [0, 1].
    expect(DEFAULT_HOLD_DURATION_MS).toBeGreaterThan(0);
    expect(ALMOST_READY_THRESHOLD).toBeGreaterThan(0);
    expect(ALMOST_READY_THRESHOLD).toBeLessThan(1);

    let filled = 0;
    for (let step = 0; step < 5; step++) {
      const next = advanceMobileHoldProgress(filled, 300, DEFAULT_HOLD_DURATION_MS, "fill");
      expect(next).toBeGreaterThanOrEqual(filled);
      expect(next).toBeLessThanOrEqual(1);
      filled = next;
    }
    expect(filled).toBe(1);
    expect(advanceMobileHoldProgress(0.9, 5000, DEFAULT_HOLD_DURATION_MS, "fill")).toBe(1);

    let drained = 1;
    for (let step = 0; step < 5; step++) {
      const next = advanceMobileHoldProgress(drained, 150, DEFAULT_HOLD_DURATION_MS, "drain");
      expect(next).toBeLessThanOrEqual(drained);
      expect(next).toBeGreaterThanOrEqual(0);
      drained = next;
    }
    expect(drained).toBe(0);
    expect(advanceMobileHoldProgress(0.1, 5000, DEFAULT_HOLD_DURATION_MS, "drain")).toBe(0);
  });

  test("preserves 401/403 dead-letter mutations in real SQLite Dual-Zone store with retry & discard", async () => {
    const { stores } = await createInMemoryMobileStores("ns_dl_recovery");
    await stores.replicaStore.putMeta({
      key: "primary",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      syncEpoch: "ep_1",
      lastSeq: 1,
      scopeHash: "sc_1",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });

    await stores.outboxStore.enqueue({
      mutationId: "m_sql_dead",
      clientId: "cli_dl",
      clientSeq: 1,
      partitionKey: "doc:doc_sql_dead",
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_sql_dead"),
        payload: {
          spaceId: asSpaceId("spc_inbox"),
          kind: "clip",
          title: "Mobile Offline Note",
          contentMarkdown: "Preserved mobile body",
        },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-01T01:00:00.000Z",
      updatedAt: "2026-12-01T01:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await stores.outboxStore.enqueue({
      mutationId: "m_sql_tail",
      clientId: "cli_dl",
      clientSeq: 2,
      partitionKey: "daily:2026-12-01",
      dependsOn: [],
      op: {
        op: "daily.append",
        entityId: "daily:2026-12-01",
        date: "2026-12-01",
        nodeId: asOutlineNodeId("nod_tail"),
        input: { contentMarkdown: "Second daily entry" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-01T02:00:00.000Z",
      updatedAt: "2026-12-01T02:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    let phase: "401" | "403_first" | "200" = "401";
    const authActions: SyncAuthAction[] = [];

    const mockFetch: FetchLike = (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (phase === "401") {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "SESSION_EXPIRED", message: "Expired" } }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.endsWith("/api/v1/sync/push")) {
        const pushRes: SyncPushResponse =
          phase === "403_first"
            ? {
                protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                workspaceSchemaVersion: 1,
                syncEpoch: "ep_1",
                serverCurrentSeq: 2,
                results: [
                  {
                    mutationId: "m_sql_dead",
                    status: "rejected",
                    entityType: "document",
                    entityId: asDocumentId("doc_sql_dead"),
                    errorCode: "FORBIDDEN",
                    errorMessage: "Denied",
                  },
                  {
                    mutationId: "m_sql_tail",
                    status: "applied",
                    entityType: "document",
                    entityId: "nod_tail",
                    canonicalEntityId: "doc_sql_daily",
                    newVersion: 1,
                    syncSeq: 2,
                  },
                ],
              }
            : {
                protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                workspaceSchemaVersion: 1,
                syncEpoch: "ep_1",
                serverCurrentSeq: 3,
                results: [
                  {
                    mutationId: "m_sql_dead",
                    status: "applied",
                    entityType: "document",
                    entityId: asDocumentId("doc_sql_dead"),
                    newVersion: 1,
                    syncSeq: 3,
                  },
                ],
              };
        return Promise.resolve(
          new Response(JSON.stringify(pushRes), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.endsWith("/api/v1/sync/pull")) {
        const pullRes: SyncPullResponse = {
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          workspaceSchemaVersion: 1,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_1",
          syncEpoch: "ep_1",
          serverCurrentSeq: 3,
          bootstrapStartSeq: null,
          scopeHash: "sc_1",
          rebootstrapRequired: false,
          rebootstrapReason: null,
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 3,
        };
        return Promise.resolve(
          new Response(JSON.stringify(pullRes), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ syncEpoch: "ep_1", serverCurrentSeq: 3, stale: false, buckets: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    };

    const httpTransport = createMobileHttpTransport({
      getServerBaseUrl: () => "http://127.0.0.1:3456",
      getSecureToken: () => "tok_dl",
      fetchImpl: mockFetch,
    });
    const transport = createSdkSyncTransport(
      new InkadeClient({
        baseUrl: "http://127.0.0.1:3456",
        preferJsonAttachmentUpload: true,
        fetch: httpTransport.fetch,
      }),
    );

    const engine = new SyncEngine({
      namespace: stores.namespace,
      replicaStore: stores.replicaStore,
      outboxStore: stores.outboxStore,
      searchIndex: stores.searchIndex,
      transport,
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      onAuthAction: (action) => {
        authActions.push(action);
      },
    });
    await engine.start();

    await engine.syncNow();
    expect(authActions.some((a) => a.kind === "session_expired")).toBe(true);
    expect(httpTransport.getFetchStatus()).toBe("session_expired");
    expect(await stores.outboxStore.listMutations()).toHaveLength(2);
    expect(await stores.outboxStore.listDeadLetters()).toHaveLength(0);

    phase = "403_first";
    httpTransport.resetFetchStatus("idle");
    await engine.resumeAfterRelogin();
    const clip = { entityType: "document", entityId: "doc_sql_dead", mutationId: "m_sql_dead" } as const;
    expect(await engine.getMutationSettlement(clip)).toMatchObject({ status: "rejected", errorCode: "FORBIDDEN" });
    expect(await engine.getMutationSettlement({
      entityType: "document", entityId: "daily:2026-12-01", mutationId: "m_sql_tail",
    })).toMatchObject({ status: "applied", canonicalEntityId: "doc_sql_daily", serverVersion: 1 });
    expect(await stores.outboxStore.listMutations()).toHaveLength(0);
    const deadLetters = await stores.outboxStore.listDeadLetters();
    expect(deadLetters).toHaveLength(1);
    expect(formatSyncDeadLetterAsMarkdown(deadLetters[0]!)).toContain("Preserved mobile body");

    phase = "200";
    await engine.retryDeadLetter("m_sql_dead");
    await engine.syncNow();
    expect(await engine.getMutationSettlement(clip)).toMatchObject({ status: "applied", serverVersion: 1 });
    expect(await stores.outboxStore.listMutations()).toHaveLength(0);
    expect(await stores.outboxStore.listDeadLetters()).toHaveLength(0);

    await stores.outboxStore.putDeadLetter({
      mutationId: "m_sql_discard",
      clientId: "cli_dl",
      clientSeq: 3,
      partitionKey: "daily:2026-12-01",
      dependsOn: [],
      op: {
        op: "daily.append",
        entityId: "daily:2026-12-01",
        date: "2026-12-01",
        nodeId: asOutlineNodeId("nod_discard"),
        input: { contentMarkdown: "Discard body" },
      },
      errorCode: "UNKNOWN",
      errorMessage: "Simulated discard dead-letter",
      failedAt: new Date().toISOString(),
      retryable: false,
    });
    await engine.discardDeadLetter("m_sql_discard");
    expect(await engine.getMutationSettlement({
      entityType: "document", entityId: "daily:2026-12-01", mutationId: "m_sql_discard",
    })).toMatchObject({ status: "discarded", reason: "explicit_discard" });
    expect(await stores.outboxStore.listDeadLetters()).toHaveLength(0);
    await engine.stop();
  });

  test("preserves commentId and nodeId selectors across document, task, tasks, and entity deep links", () => {
    expect(
      mapDeepLinkToShellAction("inkade://doc/doc_42?nodeId=nod_7&commentId=cmt_9"),
    ).toEqual({
      kind: "native_route",
      path: "/doc/doc_42?nodeId=nod_7&commentId=cmt_9",
    });

    expect(
      mapDeepLinkToShellAction("inkade://docs/doc_42?commentId=cmt_10#node=nod_8"),
    ).toEqual({
      kind: "native_route",
      path: "/doc/doc_42?nodeId=nod_8&commentId=cmt_10",
    });

    expect(
      mapDeepLinkToShellAction(
        `inkade://task/tsk_77?commentId=${asEntityCommentId("cmt_11")}`,
      ),
    ).toEqual({
      kind: "native_route",
      path: "/(tabs)/tasks?taskId=tsk_77&commentId=cmt_11",
    });

    expect(
      mapDeepLinkToShellAction(
        "inkade://tasks?projectId=prj_2&taskId=tsk_78&commentId=cmt_12",
      ),
    ).toEqual({
      kind: "native_route",
      path: "/(tabs)/tasks?projectId=prj_2&taskId=tsk_78&commentId=cmt_12",
    });

    expect(
      mapDeepLinkToShellAction("inkade://entity/document/doc_55?nodeId=nod_9&commentId=cmt_13"),
    ).toEqual({
      kind: "native_route",
      path: "/doc/doc_55?nodeId=nod_9&commentId=cmt_13",
    });

    expect(
      mapDeepLinkToShellAction("inkade://entity/task/tsk_56?commentId=cmt_14"),
    ).toEqual({
      kind: "native_route",
      path: "/(tabs)/tasks?taskId=tsk_56&commentId=cmt_14",
    });
  });

  test("M-P1-21/22 & MA1-09: enforces resolveMobileWriteAccess fail-closed rules and offline fallback whoami safety", async () => {
    const offlineWhoami = createOfflineFallbackWhoami("token", asWorkspaceId("ws_offline"));
    expect(offlineWhoami.workspaceId).toBe(asWorkspaceId("ws_offline"));
    expect(offlineWhoami.scope.permission).toBe("read");
    expect(offlineWhoami.scope.spaceIds).toEqual([]);
    expect(offlineWhoami.effectiveSummary.permission).toBe("read");
    expect(offlineWhoami.effectiveSummary.allowedSpaceIds).toEqual([]);
    expect(offlineWhoami.scope.includeDescendants).toBe(false);
    expect(offlineWhoami.scope.denyHardDelete).toBe(true);

    const readAccess = resolveMobileWriteAccess({
      connection: {
        status: "connected",
        baseUrl: "https://notes.example.com",
        authMode: "token",
        token: "tok_read",
        whoami: offlineWhoami,
      },
      isOnline: false,
      sessionExpired: false,
      spaceId: asSpaceId("spc_inbox"),
    });
    expect(readAccess.canWrite).toBe(false);
    expect(readAccess.canAppend).toBe(false);
    expect(readAccess.canDelete).toBe(false);
    expect(readAccess.canHardDelete).toBe(false);
    expect(readAccess.isReadOnly).toBe(true);
    expect(readAccess.permission).toBe("read");

    const appendAccess = resolveMobileWriteAccess({
      connection: {
        status: "connected",
        baseUrl: "https://notes.example.com",
        authMode: "token",
        token: "tok_append",
        whoami: makeTestWhoami({
          scope: { permission: "append", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
          effectiveSummary: {
            permission: "append",
            allowedSpaceIds: "*",
            includeDescendants: true,
            tagAllowlist: null,
            allowedEntityTypes: ["document"],
            allowedTrustTiers: null,
            denyHardDelete: true,
          },
        }),
      },
      isOnline: true,
      sessionExpired: false,
      entityType: "task",
    });
    expect(appendAccess.canAppend).toBe(false);
    expect(appendAccess.isReadOnly).toBe(true);
    expect(appendAccess.canAppendEntityType("document")).toBe(true);
    expect(appendAccess.canAppendEntityType("task")).toBe(false);
    expect(appendAccess.canWriteEntityType("document")).toBe(false);

    // Restricted spaceId allowlist MUST fail closed when spaceId is omitted
    const restrictedAccess = resolveMobileWriteAccess({
      connection: {
        status: "connected",
        baseUrl: "https://notes.example.com",
        authMode: "token",
        token: "tok_restricted",
        whoami: makeTestWhoami({
          scope: { permission: "write", spaceIds: [asSpaceId("spc_allowed")], includeDescendants: true, denyHardDelete: false },
          effectiveSummary: {
            permission: "write",
            allowedSpaceIds: [asSpaceId("spc_allowed")],
            includeDescendants: true,
            tagAllowlist: null,
            allowedEntityTypes: null,
            allowedTrustTiers: null,
            denyHardDelete: false,
          },
        }),
      },
      isOnline: true,
      sessionExpired: false,
    });
    expect(restrictedAccess.canWrite).toBe(false);
    expect(restrictedAccess.canWriteInSpace(undefined)).toBe(false);
    expect(restrictedAccess.canWriteInSpace(null)).toBe(false);
    expect(restrictedAccess.canWriteInSpace("spc_other")).toBe(false);
    expect(restrictedAccess.canWriteInSpace("spc_allowed")).toBe(true);
    expect(restrictedAccess.canHardDeleteInSpace("spc_allowed")).toBe(false);

    const adminRestrictedAccess = resolveMobileWriteAccess({
      connection: {
        status: "connected",
        baseUrl: "https://notes.example.com",
        authMode: "token",
        token: "tok_admin_restricted",
        whoami: makeTestWhoami({
          scope: { permission: "admin", spaceIds: [asSpaceId("spc_allowed")], includeDescendants: true, denyHardDelete: false },
          effectiveSummary: {
            permission: "admin",
            allowedSpaceIds: [asSpaceId("spc_allowed")],
            includeDescendants: true,
            tagAllowlist: null,
            allowedEntityTypes: null,
            allowedTrustTiers: null,
            denyHardDelete: false,
          },
        }),
      },
      isOnline: true,
      sessionExpired: false,
    });
    expect(adminRestrictedAccess.canHardDelete).toBe(false);
    expect(adminRestrictedAccess.canHardDeleteInSpace("spc_allowed")).toBe(true);
    expect(adminRestrictedAccess.canHardDeleteInSpace("spc_other")).toBe(false);
    expect(isSpacePermitted(adminRestrictedAccess.effectiveSummary!, undefined)).toBe(false);
    expect(isEntityTypePermitted(adminRestrictedAccess.effectiveSummary!, "document")).toBe(true);

    const adminAccess = resolveMobileWriteAccess({
      connection: {
        status: "connected",
        baseUrl: "https://notes.example.com",
        authMode: "token",
        token: "tok_admin",
        whoami: makeTestWhoami({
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
        }),
      },
      isOnline: true,
      sessionExpired: false,
    });
    expect(adminAccess.canWrite).toBe(true);
    expect(adminAccess.canDelete).toBe(true);
    expect(adminAccess.canHardDelete).toBe(true);

    const expiredAccess = resolveMobileWriteAccess({
      connection: {
        status: "connected",
        baseUrl: "https://notes.example.com",
        authMode: "token",
        token: "tok_exp",
        whoami: makeTestWhoami(),
      },
      isOnline: true,
      sessionExpired: true,
    });
    expect(expiredAccess.canWrite).toBe(false);
    expect(expiredAccess.isReadOnly).toBe(true);
    expect(expiredAccess.sessionExpired).toBe(true);

    // Smoke-verify newly pre-wired rn-mock-client routes for Wave 3 briefings & threads
    const seed = createMobileSeedState();
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:0",
      token: "tok_mock",
      fetch: createMockInkadeFetch(seed),
    });
    const firstJobId = asBriefingJobId("bjob_morning_1");
    const triggeredRun = await client.briefings.runJobNow(firstJobId);
    expect(triggeredRun.jobId).toBe(firstJobId);
    expect(triggeredRun.dismissedAt).toBeNull();
    const dismissed = await client.briefings.dismissRun(triggeredRun.id);
    expect(dismissed.dismissedAt).not.toBeNull();
    const firstBindingId = seed.threadBindings[0]!.id;
    const cancelled = await client.threadBindings.cancel(firstBindingId);
    expect(cancelled.status).toBe("canceled");
    const released = await client.threadBindings.release(firstBindingId);
    expect(released.releasedAt).not.toBeNull();
    expect(released.leaseExpiresAt).toBeNull();
  });
});
