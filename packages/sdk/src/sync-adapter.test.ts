import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { asDocumentId, asSpaceId, asWorkspaceId } from "@inkade/core";
import { InkadeClient } from "./client.ts";
import { MemoryOfflineCacheBackend } from "./offline.ts";
import {
  InkadeOfflineSyncAdapter,
  YJS_SYNC_MSG_STEP_1,
  YJS_SYNC_MSG_STEP_2,
  YJS_SYNC_MSG_UPDATE,
  YjsDocumentSyncClient,
} from "./sync-adapter.ts";
import { apiErrorResponse, jsonResponse, makeTestDocument, waitForCondition } from "./test-helpers.ts";

describe("packages/sdk SyncAdapter & YjsDocumentSyncClient", () => {
  test("InkadeOfflineSyncAdapter caches documents, applies optimistic updates, and delegates flush to offline queue", async () => {
    const adapter = new InkadeOfflineSyncAdapter(new MemoryOfflineCacheBackend());
    await adapter.connect(asWorkspaceId("ws_default"));
    expect(adapter.kind).toBe("yjs-indexeddb");
    expect(adapter.connectedWorkspaceId).toBe(asWorkspaceId("ws_default"));

    const doc1 = makeTestDocument({
      id: asDocumentId("doc_1"),
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Doc 1",
      version: 1,
    });
    const doc2 = makeTestDocument({
      id: asDocumentId("doc_2"),
      spaceId: asSpaceId("spc_inbox"),
      kind: "article",
      title: "Doc 2",
      version: 1,
    });
    await adapter.cacheDocuments([doc1, doc2]);
    expect(
      (await adapter.listCachedDocuments({ spaceId: asSpaceId("spc_research") })).map((d) => d.id),
    ).toEqual([asDocumentId("doc_1")]);

    await adapter.enqueueMutation({
      kind: "update_document",
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_1"),
      input: { contentMarkdown: "Updated offline", expectedVersion: 1 },
    });
    expect((await adapter.getCachedDocument(asDocumentId("doc_1")))?.contentMarkdown).toBe(
      "Updated offline",
    );
    expect(await adapter.listQueuedMutations()).toHaveLength(1);

    const fakeFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/v1/documents/doc_1") && method === "PATCH") {
        return Promise.resolve(
          jsonResponse({
            document: makeTestDocument({
              ...doc1,
              contentMarkdown: "Updated offline",
              version: 2,
            }),
          }),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    }) as typeof fetch;

    const client = new InkadeClient({ baseUrl: "http://127.0.0.1:9999", fetch: fakeFetch });
    const flushResult = await adapter.flushOfflineQueue(client);
    expect(flushResult.applied).toHaveLength(1);
    expect(flushResult.remaining).toBe(0);
    expect((await adapter.getCachedDocument(asDocumentId("doc_1")))?.version).toBe(2);

    await adapter.disconnect();
    expect(adapter.connectedWorkspaceId).toBeNull();
  });

  test("Two YjsDocumentSyncClient docs merge offline concurrent edits over paired WebSocket transport", async () => {
    const encoding = await import("lib0/encoding");
    const decoding = await import("lib0/decoding");
    const encodeVarUint8Frame = (type: number, payload: Uint8Array): Uint8Array => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, type);
      encoding.writeVarUint8Array(enc, payload);
      return encoding.toUint8Array(enc);
    };
    const decodeVarUint8Frame = (
      bytes: Uint8Array,
    ): { msgType: number; payload: Uint8Array } | null => {
      try {
        const dec = decoding.createDecoder(bytes);
        return {
          msgType: decoding.readVarUint(dec),
          payload: decoding.readVarUint8Array(dec),
        };
      } catch {
        return null;
      }
    };

    // In-memory WebSocket relay simulating `/api/v1/sync/:docId` room for two clients
    const serverDoc = new Y.Doc();
    type Listener = (evt: { data?: unknown; code?: number }) => void;
    const peers = new Set<FakeWebSocket>();
    const openedUrls: string[] = [];
    const ticketRequests: string[] = [];
    let ticketSeq = 0;

    const mockTicketFetch: typeof fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      ticketRequests.push(`${init?.method ?? "GET"} ${url}`);
      ticketSeq++;
      return Promise.resolve(
        jsonResponse(
          {
            ticket: `ytk_mock_${ticketSeq}`,
            expiresAt: "2026-12-01T00:00:30.000Z",
          },
          201,
        ),
      );
    }) as typeof fetch;

    class FakeWebSocket {
      binaryType = "arraybuffer";
      readyState = 0;
      private readonly listeners = new Map<string, Set<Listener>>();

      constructor(url: string) {
        openedUrls.push(url);
        peers.add(this);
        queueMicrotask(() => {
          this.readyState = 1;
          this.emit("open", {});
          // Server sends initial SyncStep2 + SyncStep1
          const state = Y.encodeStateAsUpdate(serverDoc);
          const sv = Y.encodeStateVector(serverDoc);
          this.emit("message", { data: encodeVarUint8Frame(YJS_SYNC_MSG_STEP_2, state).buffer });
          this.emit("message", { data: encodeVarUint8Frame(YJS_SYNC_MSG_STEP_1, sv).buffer });
        });
      }

      addEventListener(type: string, cb: Listener): void {
        const set = this.listeners.get(type) ?? new Set<Listener>();
        set.add(cb);
        this.listeners.set(type, set);
      }

      send(data: Uint8Array): void {
        const frame = decodeVarUint8Frame(data);
        if (!frame) return;
        if (frame.msgType === YJS_SYNC_MSG_STEP_1) {
          const diff = Y.encodeStateAsUpdate(serverDoc, frame.payload);
          this.emit("message", { data: encodeVarUint8Frame(YJS_SYNC_MSG_STEP_2, diff).buffer });
        } else if (
          frame.msgType === YJS_SYNC_MSG_STEP_2 ||
          frame.msgType === YJS_SYNC_MSG_UPDATE
        ) {
          Y.applyUpdate(serverDoc, frame.payload, this);
          const relay = encodeVarUint8Frame(YJS_SYNC_MSG_UPDATE, frame.payload).buffer;
          for (const other of peers) {
            if (other !== this && other.readyState === 1) {
              other.emit("message", { data: relay });
            }
          }
        }
      }

      close(): void {
        this.readyState = 3;
        peers.delete(this);
        this.emit("close", { code: 1000 });
      }

      private emit(type: string, evt: { data?: unknown; code?: number }): void {
        for (const cb of this.listeners.get(type) ?? []) {
          cb(evt);
        }
      }
    }

    const docA = new Y.Doc();
    const docB = new Y.Doc();
    docA.getText("markdown").insert(0, "Alpha ");
    docB.getText("markdown").insert(0, "Beta ");

    const clientA = new YjsDocumentSyncClient({
      docId: asDocumentId("doc_crdt_1"),
      baseUrl: "http://127.0.0.1:9999",
      fetch: mockTicketFetch,
      ydoc: docA,
      enableIndexedDb: false,
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    });
    const clientB = new YjsDocumentSyncClient({
      docId: asDocumentId("doc_crdt_1"),
      baseUrl: "http://127.0.0.1:9999",
      fetch: mockTicketFetch,
      ydoc: docB,
      enableIndexedDb: false,
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    });

    await clientA.connect();
    await clientB.connect();
    await waitForCondition(
      () =>
        clientA.getStatus() === "connected" &&
        clientB.getStatus() === "connected" &&
        docA.getText("markdown").toJSON() === docB.getText("markdown").toJSON() &&
        docA.getText("markdown").toJSON().includes("Alpha") &&
        docA.getText("markdown").toJSON().includes("Beta"),
      { label: "initial Yjs handshake convergence" },
    );

    expect(ticketRequests).toEqual([
      "POST http://127.0.0.1:9999/api/v1/sync/doc_crdt_1/ticket",
      "POST http://127.0.0.1:9999/api/v1/sync/doc_crdt_1/ticket",
    ]);
    expect(openedUrls).toEqual([
      "ws://127.0.0.1:9999/api/v1/sync/doc_crdt_1?ticket=ytk_mock_1",
      "ws://127.0.0.1:9999/api/v1/sync/doc_crdt_1?ticket=ytk_mock_2",
    ]);

    // Concurrent online edit after both joined
    docA.getText("markdown").insert(docA.getText("markdown").length, "Gamma");
    await waitForCondition(
      () =>
        docB.getText("markdown").toJSON() === docA.getText("markdown").toJSON() &&
        docB.getText("markdown").toJSON().includes("Gamma"),
      { label: "online Yjs update relay" },
    );

    const textA = docA.getText("markdown").toJSON();
    const textB = docB.getText("markdown").toJSON();
    expect(textA).toBe(textB);
    expect(textA).toContain("Alpha");
    expect(textA).toContain("Beta");
    expect(textA).toContain("Gamma");
    expect(clientA.getStatus()).toBe("connected");

    await clientA.disconnect();
    await clientB.disconnect();
    expect(clientA.getStatus()).toBe("disconnected");
  });

  test("InkadeOfflineSyncAdapter preserves strict same-ms FIFO order and forwards full FlushOfflineQueueOptions", async () => {
    const adapter = new InkadeOfflineSyncAdapter(new MemoryOfflineCacheBackend());
    const originalNow = Date.now;
    Date.now = () => 1_760_000_000_000;
    try {
      for (let i = 1; i <= 12; i++) {
        await adapter.enqueueMutation({
          kind: "daily_append",
          workspaceId: asWorkspaceId("ws_default"),
          date: "2026-12-01",
          input: { contentMarkdown: `Entry ${i}` },
        });
      }
    } finally {
      Date.now = originalNow;
    }

    const queued = await adapter.listQueuedMutations();
    expect(queued).toHaveLength(12);
    expect(queued.map((m) => (m.kind === "daily_append" ? m.input.contentMarkdown : ""))).toEqual(
      Array.from({ length: 12 }, (_, idx) => `Entry ${idx + 1}`),
    );
    // Lexicographical ID order also keeps 000002 before 000010
    expect(queued[1]!.id < queued[9]!.id).toBe(true);

    const deadLetters: string[] = [];
    const evicted: string[] = [];
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:9999",
      fetch: () => Promise.resolve(apiErrorResponse(400, "BAD_REQUEST", "Invalid daily entry")),
    });

    const result = await adapter.flushOfflineQueue(client, {
      respectBackoff: false,
      maxRetryAttempts: 2,
      maxDeadLetterItems: 3,
      onDeadLetter: (m) => deadLetters.push(m.id),
      onDeadLetterEvicted: (m) => evicted.push(m.id),
    });

    expect(result.remaining).toBe(0);
    expect(result.deadLetterCount).toBe(3);
    expect(deadLetters).toHaveLength(12);
    expect(evicted).toHaveLength(9);
  });

  test("YjsDocumentSyncClient never reconnects on WS close 4001/4003 or ticket 401/403/404", async () => {
    for (const closeCode of [4001, 4003] as const) {
      let ticketCalls = 0;
      let wsCreated = 0;

      class ClosingWebSocket {
        binaryType = "arraybuffer";
        readyState = 0;
        private readonly listeners = new Map<string, Set<(evt: { code?: number }) => void>>();

        constructor() {
          wsCreated += 1;
          queueMicrotask(() => {
            this.readyState = 1;
            for (const cb of this.listeners.get("open") ?? []) cb({});
            this.readyState = 3;
            for (const cb of this.listeners.get("close") ?? []) cb({ code: closeCode });
          });
        }

        addEventListener(type: string, cb: (evt: { code?: number }) => void): void {
          const set = this.listeners.get(type) ?? new Set();
          set.add(cb);
          this.listeners.set(type, set);
        }

        send(): void {}
        close(): void {}
      }

      const client = new YjsDocumentSyncClient({
        docId: asDocumentId("doc_revoked"),
        baseUrl: "http://127.0.0.1:9999",
        enableIndexedDb: false,
        initialRetryDelayMs: 10,
        maxRetryDelayMs: 20,
        fetch: () => {
          ticketCalls += 1;
          return Promise.resolve(jsonResponse({ ticket: "ytk_revoked" }, 201));
        },
        WebSocketImpl: ClosingWebSocket as unknown as typeof WebSocket,
      });

      await client.connect();
      await waitForCondition(() => client.getStatus() === "offline", {
        label: `WS close ${closeCode} -> offline`,
      });
      // Wait well past initialRetryDelayMs to prove no reconnect timer was scheduled
      await new Promise((r) => setTimeout(r, 45));
      expect(ticketCalls).toBe(1);
      expect(wsCreated).toBe(1);
      expect(client.getStatus()).toBe("offline");
      await client.disconnect();
    }

    for (const status of [401, 403, 404] as const) {
      let ticketCalls = 0;
      let wsCreated = 0;
      const errors: Array<{ code: string; message: string }> = [];

      class UnusedWebSocket {
        constructor() {
          wsCreated += 1;
        }
      }

      const client = new YjsDocumentSyncClient({
        docId: asDocumentId("doc_denied"),
        baseUrl: "http://127.0.0.1:9999",
        enableIndexedDb: false,
        initialRetryDelayMs: 10,
        maxRetryDelayMs: 20,
        fetch: () => {
          ticketCalls += 1;
          return Promise.resolve(apiErrorResponse(status, `ERR_${status}`, `Denied ${status}`));
        },
        WebSocketImpl: UnusedWebSocket as unknown as typeof WebSocket,
        onError: (err) => errors.push(err),
      });

      await client.connect();
      await new Promise((r) => setTimeout(r, 45));
      expect(ticketCalls).toBe(1);
      expect(wsCreated).toBe(0);
      expect(client.getStatus()).toBe("offline");
      expect(errors).toEqual([{ code: `ERR_${status}`, message: `Denied ${status}` }]);
      await client.disconnect();
    }
  });

  test("YjsDocumentSyncClient reconnects after 503 ticket error and sends SyncStep1 once connected", async () => {
    const decoding = await import("lib0/decoding");
    let ticketAttempt = 0;
    const sentFrames: Uint8Array[] = [];

    class ReconnectWebSocket {
      binaryType = "arraybuffer";
      readyState = 0;
      private readonly listeners = new Map<string, Set<(evt: { code?: number }) => void>>();

      constructor() {
        queueMicrotask(() => {
          this.readyState = 1;
          for (const cb of this.listeners.get("open") ?? []) cb({});
        });
      }

      addEventListener(type: string, cb: (evt: { code?: number }) => void): void {
        const set = this.listeners.get(type) ?? new Set();
        set.add(cb);
        this.listeners.set(type, set);
      }

      send(data: Uint8Array): void {
        sentFrames.push(data);
      }

      close(): void {
        this.readyState = 3;
      }
    }

    const client = new YjsDocumentSyncClient({
      docId: asDocumentId("doc_retry_503"),
      baseUrl: "http://127.0.0.1:9999",
      enableIndexedDb: false,
      initialRetryDelayMs: 10,
      maxRetryDelayMs: 20,
      fetch: () => {
        ticketAttempt += 1;
        if (ticketAttempt === 1) {
          return Promise.resolve(apiErrorResponse(503, "UNAVAILABLE", "Try again"));
        }
        return Promise.resolve(jsonResponse({ ticket: "ytk_retry_ok" }, 201));
      },
      WebSocketImpl: ReconnectWebSocket as unknown as typeof WebSocket,
    });

    await client.connect();
    await waitForCondition(() => client.getStatus() === "connected", {
      label: "503 retry -> connected",
    });

    expect(ticketAttempt).toBe(2);
    expect(sentFrames).toHaveLength(1);
    const dec = decoding.createDecoder(sentFrames[0]!);
    expect(decoding.readVarUint(dec)).toBe(YJS_SYNC_MSG_STEP_1);

    await client.disconnect();
  });

  test("YjsDocumentSyncClient disconnect() aborts opening socket when ticket request is still in-flight", async () => {
    let resolveTicket!: (res: Response) => void;
    let wsCreated = 0;

    class NeverOpenedWebSocket {
      constructor() {
        wsCreated += 1;
      }
    }

    const client = new YjsDocumentSyncClient({
      docId: asDocumentId("doc_abort_ticket"),
      baseUrl: "http://127.0.0.1:9999",
      enableIndexedDb: false,
      fetch: () =>
        new Promise<Response>((resolve) => {
          resolveTicket = resolve;
        }),
      WebSocketImpl: NeverOpenedWebSocket as unknown as typeof WebSocket,
    });

    const connectPromise = client.connect();
    await waitForCondition(() => client.getStatus() === "connecting", {
      label: "connecting before ticket resolves",
    });

    await client.disconnect();
    resolveTicket(jsonResponse({ ticket: "ytk_late" }, 201));
    await connectPromise;

    expect(wsCreated).toBe(0);
    expect(client.getStatus()).toBe("disconnected");
  });
});
