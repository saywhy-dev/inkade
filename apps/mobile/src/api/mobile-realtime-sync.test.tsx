import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asEventId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  type InkadeEvent,
} from "@inkade/core";
import { InkadeClient, type FetchLike } from "@inkade/sdk";
import { act } from "react";
import {
  ensureRnModuleMocks,
  installExpoSqliteMock,
  resetMockSqliteDbs,
} from "../test-utils/rn-module-mocks.ts";
import {
  createRoot,
  installMobileJsdomSession,
} from "../test-utils/rn-dom-queries.ts";
import { createOfflineFallbackWhoami } from "../store/whoami-cache.ts";
import { useAppStore } from "../store/app-store.ts";
import { getSharedMobileSyncStores } from "../storage/sync-sqlite-store.ts";
import {
  createMobileRealtimeSyncController,
  type MobileRealtimeSyncEvent,
} from "./mobile-realtime-sync.ts";
import { createMobileSseFetch } from "./mobile-sse-transport.ts";
import { refreshPendingMutationCount } from "./client.ts";

let MobileSdkSyncProvider: typeof import("../providers/MobileSdkSyncProvider.tsx").MobileSdkSyncProvider;

const waitUntil = async (pred: () => boolean, label: string, timeoutMs = 2_500): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for: ${label}`);
    }
    await new Promise((r) => setTimeout(r, 12));
  }
};

function makeEntityChangedEvent(seq: number, entityId = "doc_remote_1"): InkadeEvent<"entity.changed"> {
  return {
    seq,
    eventId: asEventId(`evt_${seq}`),
    workspaceId: asWorkspaceId("ws_a"),
    spaceId: asSpaceId("spc_1"),
    actorType: "human",
    timestamp: "2026-12-20T01:00:00.000Z",
    type: "entity.changed",
    payload: {
      entity: "document",
      action: "updated",
      entityId,
      entitySubtype: null,
      target: null,
      relatedDocumentId: null,
      commentId: null,
      taskId: null,
      projectId: null,
      targetTokenId: null,
      targetUserId: null,
      meta: null,
    },
  };
}

class FakeProgressiveXhr {
  static instances: FakeProgressiveXhr[] = [];
  readyState = 0;
  status = 0;
  statusText = "";
  responseText = "";
  aborted = false;
  requestHeaders: Record<string, string> = {};
  url = "";
  method = "";
  onreadystatechange: (() => void) | null = null;
  onprogress: (() => void) | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;

  constructor() {
    FakeProgressiveXhr.instances.push(this);
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
    this.readyState = 1;
  }

  setRequestHeader(key: string, value: string): void {
    this.requestHeaders[key.toLowerCase()] = value;
  }

  getAllResponseHeaders(): string {
    return "content-type: text/event-stream\r\nretry-after: 3\r\n";
  }

  send(): void {
    // Emit headers progressively before EOF.
    queueMicrotask(() => {
      if (this.aborted) return;
      this.status = 200;
      this.readyState = 2;
      this.onreadystatechange?.();
    });
  }

  emitChunk(text: string): void {
    if (this.aborted) return;
    this.responseText += text;
    this.readyState = 3;
    this.onprogress?.();
  }

  finish(): void {
    if (this.aborted) return;
    this.readyState = 4;
    this.onload?.();
  }

  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({ MobileSdkSyncProvider } = await import("../providers/MobileSdkSyncProvider.tsx"));
});

afterEach(() => {
  FakeProgressiveXhr.instances.length = 0;
  resetMockSqliteDbs();
  useAppStore.getState().clearConnection();
  useAppStore.getState().setIsOnline(true);
});

describe("Mobile SSE progressive transport, lifecycle, and SQLite startup lock safety", () => {
  test("createMobileSseFetch uses progressive XHR with auth/workspace headers and AbortSignal when Web Streams are unavailable", async () => {
    const authErrors: string[] = [];
    const controller = new AbortController();
    const sseFetch = createMobileSseFetch({
      getServerBaseUrl: () => "https://notes.example.com",
      getAuthToken: () => Promise.resolve("tok_sse_live"),
      getWorkspaceId: () => "ws_alpha",
      isOnline: () => true,
      onAuthError: (err) => {
        authErrors.push(err.kind);
      },
      useExpoFetch: false,
      xmlHttpRequestFactory: () => new FakeProgressiveXhr() as unknown as XMLHttpRequest,
    });

    const resp = await sseFetch("https://notes.example.com/api/v1/events", {
      method: "GET",
      headers: {
        accept: "text/event-stream",
        "last-event-id": "12",
      },
      signal: controller.signal,
    });

    expect(resp.status).toBe(200);
    expect(resp.headers.get("content-type")).toBe("text/event-stream");
    const xhr = FakeProgressiveXhr.instances[0]!;
    expect(xhr.requestHeaders.authorization).toBe("Bearer tok_sse_live");
    expect(xhr.requestHeaders["x-inkade-workspace"]).toBe("ws_alpha");
    expect(xhr.requestHeaders["last-event-id"]).toBe("12");
    expect(xhr.requestHeaders.accept).toBe("text/event-stream");

    const reader = resp.body!.getReader();
    const read1 = reader.read();
    xhr.emitChunk("id: 13\ndata: {\"ok\":1}\n\n");
    const chunk1 = await read1;
    expect(chunk1.done).toBe(false);
    expect(new TextDecoder().decode(chunk1.value)).toBe("id: 13\ndata: {\"ok\":1}\n\n");

    const read2 = reader.read();
    xhr.emitChunk("id: 14\ndata: {\"ok\":2}\n\n");
    const chunk2 = await read2;
    expect(new TextDecoder().decode(chunk2.value)).toBe("id: 14\ndata: {\"ok\":2}\n\n");

    controller.abort("unsubscribed");
    expect(xhr.aborted).toBe(true);
    expect(authErrors).toEqual([]);
  });

  test("enforces strictly one live SSE subscription across rapid foreground/background toggles, network flaps, reconnect gap catchup, and session switch", async () => {
    let activeStreams = 0;
    let maxActiveStreams = 0;
    let openCalls = 0;
    const syncTriggers: string[] = [];
    const seenLastEventIds: Array<string | null> = [];
    const streamControllers: Array<ReadableStreamDefaultController<Uint8Array>> = [];
    const releaseStream: Array<() => void> = [];
    const abortedFlags: boolean[] = [];

    const sseFetch: FetchLike = (_input, init) => {
      const idx = openCalls++;
      const headers = new Headers(init?.headers);
      seenLastEventIds.push(headers.get("last-event-id"));
      activeStreams += 1;
      maxActiveStreams = Math.max(maxActiveStreams, activeStreams);
      abortedFlags[idx] = false;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        activeStreams -= 1;
      };
      releaseStream[idx] = release;
      init?.signal?.addEventListener("abort", () => {
        abortedFlags[idx] = true;
        release();
      });

      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          streamControllers[idx] = ctrl;
        },
        cancel() {
          release();
        },
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
    };

    const events: MobileRealtimeSyncEvent[] = [];
    const ctrl = createMobileRealtimeSyncController({
      fetch: sseFetch,
      debounceMs: 20,
      connectTimeoutMs: 500,
      idleTimeoutMs: 500,
      initialRetryDelayMs: 10,
      onEvent: (event) => {
        events.push({ kind: "event", event });
      },
      onRequestSync: (reason) => {
        syncTriggers.push(reason);
      },
    });

    try {
      // 1. Active + online + connected opens strictly 1 stream
      ctrl.update({
        sessionKey: "sess_A",
        baseUrl: "https://notes.example.com",
        token: "tok_a",
        workspaceId: "ws_a",
        appActive: true,
        online: true,
        connected: true,
        sessionExpired: false,
      });
      await waitUntil(() => openCalls === 1, "first SSE open");
      expect(maxActiveStreams).toBe(1);

      // 2. Remote entity.changed triggers debounced single-flight sync
      const enc = new TextEncoder();
      streamControllers[0]!.enqueue(
        enc.encode(`id: 7\ndata: ${JSON.stringify(makeEntityChangedEvent(7))}\n\n`),
      );
      streamControllers[0]!.enqueue(
        enc.encode(`id: 8\ndata: ${JSON.stringify(makeEntityChangedEvent(8))}\n\n`),
      );
      await waitUntil(() => syncTriggers.length === 1, "debounced remote entity sync");
      expect(events).toHaveLength(2);
      expect(syncTriggers).toEqual(["event"]);

      // 3. Disconnect (EOF) -> reconnects with Last-Event-ID=8 and triggers catchup on reconnect open
      releaseStream[0]?.();
      streamControllers[0]!.close();
      await waitUntil(() => openCalls === 2 && syncTriggers.length === 2, "reconnect catchup");
      expect(abortedFlags[0]).toBe(false);
      expect(seenLastEventIds[1]).toBe("8");
      expect(syncTriggers[1]).toBe("reconnect");
      expect(maxActiveStreams).toBe(1);

      // 4. Rapid foreground/background & offline flaps never leave duplicate subscriptions
      for (let i = 0; i < 4; i += 1) {
        ctrl.update({
          sessionKey: "sess_A",
          baseUrl: "https://notes.example.com",
          token: "tok_a",
          workspaceId: "ws_a",
          appActive: false,
          online: true,
          connected: true,
          sessionExpired: false,
        });
        ctrl.update({
          sessionKey: "sess_A",
          baseUrl: "https://notes.example.com",
          token: "tok_a",
          workspaceId: "ws_a",
          appActive: true,
          online: false,
          connected: true,
          sessionExpired: false,
        });
        ctrl.update({
          sessionKey: "sess_A",
          baseUrl: "https://notes.example.com",
          token: "tok_a",
          workspaceId: "ws_a",
          appActive: true,
          online: true,
          connected: true,
          sessionExpired: false,
        });
      }
      await waitUntil(() => activeStreams === 1, "single active stream after flaps");
      expect(maxActiveStreams).toBe(1);

      // 5. Workspace/account switch immediately aborts old stream and clears lastEventId
      const opensBeforeSwitch = openCalls;
      ctrl.update({
        sessionKey: "sess_B",
        baseUrl: "https://notes.example.com",
        token: "tok_b",
        workspaceId: "ws_b",
        appActive: true,
        online: true,
        connected: true,
        sessionExpired: false,
      });
      await waitUntil(() => openCalls > opensBeforeSwitch, "new session stream opened");
      expect(seenLastEventIds[openCalls - 1]).toBeNull();
      expect(abortedFlags.slice(1, openCalls - 1).every(Boolean)).toBe(true);
      expect(maxActiveStreams).toBe(1);

      // 6. Session expired or sign-out immediately closes stream
      const latestIdx = openCalls - 1;
      ctrl.update({
        sessionKey: "sess_B",
        baseUrl: "https://notes.example.com",
        token: "tok_b",
        workspaceId: "ws_b",
        appActive: true,
        online: true,
        connected: true,
        sessionExpired: true,
      });
      expect(abortedFlags[latestIdx]).toBe(true);
      expect(activeStreams).toBe(0);
    } finally {
      ctrl.dispose();
    }
  });

  test("MobileSdkSyncProvider aborts old SSE stream immediately when workspace/user switches or session expires", async () => {
    const jsdom = installMobileJsdomSession();
    const seenSessions: Array<{
      readonly ws: string | null;
      readonly lastEventId: string | null;
      readonly aborted: () => boolean;
    }> = [];
    const realtimeFetch: FetchLike = (_input, init) => {
      const headers = new Headers(init?.headers);
      const signal = init?.signal;
      seenSessions.push({
        ws: headers.get("x-inkade-workspace"),
        lastEventId: headers.get("last-event-id"),
        aborted: () => Boolean(signal?.aborted),
      });
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          signal?.addEventListener("abort", () => {
            try {
              ctrl.close();
            } catch {
              // stream already closed
            }
          });
        },
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
    };

    const flushCalls: boolean[] = [];
    const mockController = {
      flushOfflineQueueNow: (silent = false) => {
        flushCalls.push(silent);
        return Promise.resolve();
      },
      resumeAfterRelogin: () => Promise.resolve(),
      isFlushing: () => false,
      getActiveSession: () => null,
      ensureActiveSession: () => Promise.resolve(null),
      subscribeSession: () => () => undefined,
      setOnline: () => undefined,
      interruptSync: () => undefined,
      disposeSession: () => Promise.resolve(),
    };

    const whoamiA = {
      ...createOfflineFallbackWhoami("token"),
      workspaceId: asWorkspaceId("ws_one"),
      principalKind: "user" as const,
      userId: asUserId("usr_one"),
    };
    const whoamiB = {
      ...whoamiA,
      workspaceId: asWorkspaceId("ws_two"),
      userId: asUserId("usr_two"),
    };

    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_same",
      whoami: whoamiA,
    });
    useAppStore.getState().setIsOnline(true);
    useAppStore.getState().setSessionExpired(false);

    const root = createRoot(jsdom.container);
    try {
      act(() => {
        root.render(
          <MobileSdkSyncProvider
            controller={mockController}
            createClient={(baseUrl, _mode, token) => new InkadeClient({ baseUrl, ...(token ? { token } : {}) })}
            realtimeFetch={realtimeFetch}
          >
            <span>probe</span>
          </MobileSdkSyncProvider>,
        );
      });

      await waitUntil(() => seenSessions.length >= 1, "initial SSE open");
      expect(seenSessions[0]?.aborted()).toBe(false);

      // Switch user/workspace even when baseUrl/token match
      act(() => {
        useAppStore.getState().setConnectionReady({
          baseUrl: "https://notes.example.com",
          authMode: "token",
          token: "tok_same",
          whoami: whoamiB,
        });
      });

      await waitUntil(() => seenSessions.length >= 2, "second SSE open after user switch");
      expect(seenSessions[0]?.aborted()).toBe(true);

      // Session expired stops SSE without leaking open stream
      act(() => {
        useAppStore.getState().setSessionExpired(true, "expired");
      });
      await waitUntil(() => Boolean(seenSessions[1]?.aborted()), "SSE aborted on session expiry");
    } finally {
      act(() => {
        root.unmount();
      });
      jsdom.restore();
    }
  });

  test("startup SQLite open sets busy_timeout before WAL and runs schema init exactly once across concurrent callers", async () => {
    const sqlLog: string[] = [];
    installExpoSqliteMock({
      onSql: (_dbName, sql) => {
        sqlLog.push(sql);
      },
    });

    const results = await Promise.all([
      getSharedMobileSyncStores("ns_startup_lock_test"),
      getSharedMobileSyncStores("ns_startup_lock_test"),
      getSharedMobileSyncStores("ns_startup_lock_test"),
      refreshPendingMutationCount(() => getSharedMobileSyncStores("ns_startup_lock_test")),
    ]);

    expect(results).toHaveLength(4);
    const allSql = sqlLog.join("\n");
    const busyTimeoutIdx = allSql.indexOf("busy_timeout");
    const journalModeIdx = allSql.indexOf("journal_mode");
    expect(busyTimeoutIdx).toBeGreaterThanOrEqual(0);
    expect(journalModeIdx).toBeGreaterThan(busyTimeoutIdx);
    expect(allSql).toContain("PRAGMA auto_vacuum = INCREMENTAL");
    expect(allSql).toContain("PRAGMA cache_size = -8000");
    expect(allSql).toContain("PRAGMA wal_autocheckpoint = 1000");

    const contractReads = sqlLog.filter((s) => s.includes("SELECT value_text FROM local_outbox_meta"));
    expect(contractReads).toHaveLength(1);
  });
});
