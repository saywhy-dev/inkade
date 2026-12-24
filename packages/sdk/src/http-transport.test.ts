import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asWakeEventId,
  asWorkspaceId,
  SYNC_WIRE_PROTOCOL_VERSION,
  type AttachmentRecord,
} from "@inkade/core";
import { createInkadeClient } from "./client.ts";
import { InkadeApiError, isAbortError, isInkadeApiError, isTimeoutError, isUnknownWriteOutcome } from "./errors.ts";
import {
  buildQuery,
  DEFAULT_REQUEST_TIMEOUT_MS,
  encodeUint8ArrayToBase64,
  InkadeHttpTransport,
  type FetchLike,
} from "./http-transport.ts";
import { apiErrorResponse, jsonResponse } from "./test-helpers/index.ts";

describe("packages/sdk http-transport", () => {
  test("buildQuery preserves false and 0 while omitting undefined entries", () => {
    expect(buildQuery({})).toBe("");
    expect(buildQuery({ a: undefined, b: undefined })).toBe("");
    expect(
      buildQuery({
        includeArchived: false,
        offset: 0,
        limit: 20,
        tag: "ai",
        ignored: undefined,
      }),
    ).toBe("?includeArchived=false&offset=0&limit=20&tag=ai");
  });

  test("strips trailing slashes from baseUrl and exposes normalized connection config", async () => {
    const requestedUrls: string[] = [];
    const fetchFn: FetchLike = (input) => {
      requestedUrls.push(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      return Promise.resolve(jsonResponse({ ok: true }));
    };

    const transport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311///",
      token: "tok_default",
      credentials: "include",
      fetch: fetchFn,
    });

    const cfg = transport.getConnectionConfig();
    expect(cfg.baseUrl).toBe("http://127.0.0.1:4311");
    expect(cfg.token).toBe("tok_default");
    expect(cfg.credentials).toBe("include");

    await transport.requestJson("/api/v1/health");
    expect(requestedUrls).toEqual(["http://127.0.0.1:4311/api/v1/health"]);
  });

  test("preserves explicit Authorization header without overwriting it with default token", async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const seenCredentials: Array<RequestCredentials | undefined> = [];
    const fetchFn: FetchLike = (_input, init) => {
      seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
      seenCredentials.push(init?.credentials);
      return Promise.resolve(jsonResponse({ ok: true }));
    };

    const transport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      token: "tok_default",
      credentials: "include",
      fetch: fetchFn,
    });

    await transport.requestJson("/api/v1/default-auth");
    await transport.requestJson("/api/v1/custom-auth", {
      headers: { Authorization: "Bearer tok_override" },
      credentials: "omit",
    });

    expect(seenHeaders[0]?.authorization).toBe("Bearer tok_default");
    expect(seenCredentials[0]).toBe("include");
    expect(seenHeaders[1]?.authorization).toBe("Bearer tok_override");
    expect(seenCredentials[1]).toBe("omit");
  });

  test("omits content-type for FormData bodies while defaulting JSON bodies to application/json", async () => {
    const seenContentTypes: Array<string | null> = [];
    const fetchFn: FetchLike = (_input, init) => {
      seenContentTypes.push(new Headers(init?.headers).get("content-type"));
      return Promise.resolve(jsonResponse({ uploaded: true }));
    };

    const transport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      fetch: fetchFn,
    });

    const form = new FormData();
    form.append("file", new Blob(["hello"], { type: "text/plain" }), "note.txt");

    await transport.requestJson("/api/v1/attachments", { method: "POST", body: form });
    await transport.requestJson("/api/v1/documents", {
      method: "POST",
      body: JSON.stringify({ title: "Hello" }),
    });
    await transport.requestJson("/api/v1/raw", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "plain",
    });

    expect(seenContentTypes).toEqual([null, "application/json", "text/plain"]);
  });

  test("converts structured JSON, flat message JSON, and plain-text HTTP errors to InkadeApiError", async () => {
    const cases = [
      {
        response: () =>
          apiErrorResponse(409, "VERSION_CONFLICT", "Document version mismatch", { expected: 2 }),
        status: 409,
        code: "VERSION_CONFLICT",
        message: "Document version mismatch",
        details: { expected: 2 },
      },
      {
        response: () => jsonResponse({ message: "Rate limit hit" }, 429),
        status: 429,
        code: "HTTP_ERROR",
        message: "Rate limit hit",
        details: undefined,
      },
      {
        response: () =>
          new Response("Upstream gateway error", {
            status: 502,
            headers: { "content-type": "text/plain" },
          }),
        status: 502,
        code: "HTTP_ERROR",
        message: "Request failed with status 502",
        details: undefined,
      },
    ];

    for (const entry of cases) {
      const transport = new InkadeHttpTransport({
        baseUrl: "http://127.0.0.1:4311",
        fetch: () => Promise.resolve(entry.response()),
      });

      let caught: unknown;
      try {
        await transport.requestRaw("/api/v1/test");
      } catch (err) {
        caught = err;
      }

      expect(isInkadeApiError(caught)).toBe(true);
      expect(caught).toBeInstanceOf(InkadeApiError);
      const apiErr = caught as InkadeApiError;
      expect(apiErr.status).toBe(entry.status);
      expect(apiErr.code).toBe(entry.code);
      expect(apiErr.message).toBe(entry.message);
      expect(apiErr.details).toEqual(entry.details);
    }
  });

  test("setMutationGuard blocks mutating synced domain routes with PROTOCOL_MISMATCH_BLOCKED while exempting sync, auth, diagnostic, and read-only POST endpoints", async () => {
    const guardCalls: Array<readonly [string, string]> = [];
    const fetchedPaths: string[] = [];
    const fetchFn: FetchLike = (input) => {
      fetchedPaths.push(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      return Promise.resolve(jsonResponse({ ok: true }));
    };
    const transport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      fetch: fetchFn,
    });
    transport.setMutationGuard((method, path) => {
      guardCalls.push([method, path]);
      throw new InkadeApiError(409, "PROTOCOL_MISMATCH_BLOCKED", "blocked by D5 guard");
    });

    const blockedMutations: ReadonlyArray<readonly [string, string]> = [
      ["POST", "/api/v1/documents"],
      ["PATCH", "/api/v1/documents/doc_1"],
      ["DELETE", "/api/v1/outline-nodes/nd_1"],
      ["POST", "/api/v1/tasks"],
      ["POST", "/api/v1/projects"],
      ["POST", "/api/v1/spaces"],
      ["POST", "/api/v1/objects"],
      ["POST", "/api/v1/object-types"],
      ["POST", "/api/v1/comments"],
      ["POST", "/api/v1/entity-links"],
      ["PUT", "/api/v1/entity-tags/replace"],
      ["PATCH", "/api/v1/milestones/ms_1"],
      ["PUT", "/api/v1/property-schemas"],
      ["PATCH", "/api/v1/preferences"],
      ["POST", "/api/v1/saved-views"],
      ["POST", "/api/v1/clips/ingest-url"],
      ["POST", "/api/v1/calendar-subscriptions"],
      ["POST", "/api/v1/workflow-states"],
      ["POST", "/api/v1/templates"],
      ["PATCH", "/api/v1/artifacts/art_1"],
      ["PATCH", "/api/v1/workspaces/ws_1"],
      ["POST", "/api/v1/context-packs"],
      ["POST", "/api/v1/pdf/upload"],
      ["POST", "/api/v1/pdf-assets/ast_1/annotations"],
      ["POST", "/api/v1/pdf-assets/ast_1/distill-page"],
      ["POST", "/api/v1/thread-bindings"],
      ["POST", "/api/v1/import/commit"],
      ["POST", "/api/v1/audit-logs/aud_1/rollback"],
      ["POST", "/api/v1/audit/batches/bat_1/rollback"],
    ];
    for (const [method, path] of blockedMutations) {
      const beforeFetch = fetchedPaths.length;
      const err = await transport.requestJson(path, { method, body: "{}" }).catch((e: unknown) => e);
      expect(isInkadeApiError(err)).toBe(true);
      expect((err as InkadeApiError).status).toBe(409);
      expect((err as InkadeApiError).code).toBe("PROTOCOL_MISMATCH_BLOCKED");
      expect(fetchedPaths.length).toBe(beforeFetch);
    }
    expect(guardCalls).toHaveLength(blockedMutations.length);
    expect(guardCalls[0]).toEqual(["POST", "/api/v1/documents"]);

    // GET reads and explicitly exempt endpoints never consult the guard.
    guardCalls.length = 0;
    const exemptRequests: ReadonlyArray<readonly [string, string]> = [
      ["GET", "/api/v1/documents"],
      ["POST", "/api/v1/sync/push"],
      ["POST", "/api/v1/sync/blobs/sha/chunks/0"],
      ["POST", "/api/v1/attachments"],
      ["POST", "/api/v1/attachments/att_1/bind"],
      ["POST", "/api/auth/sign-out"],
      ["POST", "/api/v1/auth/embed-ticket"],
      ["DELETE", "/api/v1/whoami"],
      ["POST", "/api/v1/session/boot"],
      ["POST", "/api/v1/maintenance/health-scan"],
      ["POST", "/api/v1/search/reindex"],
      ["POST", "/api/v1/embed/command"],
      ["POST", "/api/v1/ai/test-embedding"],
    ];
    for (const [method, path] of exemptRequests) {
      await transport.requestJson(path, { method, body: "{}" });
    }
    expect(guardCalls).toEqual([]);
    expect(fetchedPaths.length).toBe(exemptRequests.length);

    // Negative boundaries: read-only POST endpoints stay unblocked under D5.
    for (const path of [
      "/api/v1/views/query",
      "/api/v1/artifacts/validate",
      "/api/v1/artifacts/art_123/sandbox-ticket",
      "/api/v1/import/preview",
      "/api/v1/context-packs/render-adhoc",
    ]) {
      const result = await transport.requestJson(path, { method: "POST", body: "{}" });
      expect(result).toEqual({ ok: true });
    }
    expect(guardCalls).toEqual([]);

    // Non-POST methods on the read-only paths are not exempt from the synced domain guard.
    const nonPostErr = await transport
      .requestJson("/api/v1/views/query", { method: "PATCH", body: "{}" })
      .catch((e: unknown) => e);
    expect(isInkadeApiError(nonPostErr)).toBe(true);
    expect((nonPostErr as InkadeApiError).code).toBe("PROTOCOL_MISMATCH_BLOCKED");

    transport.setMutationGuard(null);
    await transport.requestJson("/api/v1/documents", { method: "POST", body: "{}" });
  });

  test("encodeUint8ArrayToBase64 encodes binary payloads accurately without Buffer/btoa", () => {
    expect(encodeUint8ArrayToBase64(new Uint8Array([]))).toBe("");
    expect(encodeUint8ArrayToBase64(new Uint8Array([0x4d]))).toBe("TQ==");
    expect(encodeUint8ArrayToBase64(new Uint8Array([0x4d, 0x61]))).toBe("TWE=");
    expect(encodeUint8ArrayToBase64(new Uint8Array([1, 2, 3]))).toBe("AQID");
    const sample = new Uint8Array([0x00, 0x7f, 0x80, 0xfe, 0xff, 0x89, 0x50, 0x4e, 0x47]);
    expect(encodeUint8ArrayToBase64(sample)).toBe(Buffer.from(sample).toString("base64"));
  });

  test("preferJsonAttachmentUpload sends Hermes-safe JSON contentBase64 with id & sha256", async () => {
    const requests: Array<{
      readonly url: string;
      readonly method: string;
      readonly contentType: string | null;
      readonly body: unknown;
    }> = [];

    const stubAttachment: AttachmentRecord = {
      id: asAttachmentId("att_hermes_1"),
      workspaceId: asWorkspaceId("ws_1"),
      filename: "diagram.png",
      mimeType: "image/png",
      byteSize: 4,
      sha256: "sha256_deadbeef",
      storageKey: "attachments/att_hermes_1.png",
      createdAt: "2026-12-08T00:00:00.000Z",
      extractedText: null,
      extractionStatus: "none",
      uploadedByActorKey: null,
      draftLeaseExpiresAt: null,
      deletedAt: null,
    };

    const fetchFn: FetchLike = (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requests.push({
        url,
        method: init?.method ?? "GET",
        contentType: new Headers(init?.headers).get("content-type"),
        body: init?.body,
      });
      return Promise.resolve(
        jsonResponse({ attachment: stubAttachment, downloadUrl: "/api/v1/attachments/att_hermes_1/download" }, 201),
      );
    };

    const jsonClient = createInkadeClient({
      baseUrl: "https://notes.example.com",
      token: "tok_hermes",
      preferJsonAttachmentUpload: true,
      fetch: fetchFn,
    });
    expect(jsonClient.getConnectionConfig().preferJsonAttachmentUpload).toBe(true);

    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const directRes = await jsonClient.attachments.upload({
      id: asAttachmentId("att_hermes_1"),
      sha256: "sha256_deadbeef",
      documentId: asDocumentId("doc_1"),
      filename: "diagram.png",
      mimeType: "image/png",
      extractedText: "architecture chart",
      data: bytes,
    });
    expect(directRes.attachment.id).toBe(asAttachmentId("att_hermes_1"));
    expect(requests[0]?.url).toBe("https://notes.example.com/api/v1/attachments");
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.contentType).toBe("application/json");
    expect(typeof requests[0]?.body).toBe("string");
    expect(JSON.parse(requests[0]?.body as string)).toEqual({
      id: "att_hermes_1",
      sha256: "sha256_deadbeef",
      documentId: "doc_1",
      filename: "diagram.png",
      mimeType: "image/png",
      extractedText: "architecture chart",
      contentBase64: "iVBORw==",
    });

    // Default client (preferJsonAttachmentUpload unset) continues using multipart FormData.
    const multipartClient = createInkadeClient({
      baseUrl: "https://notes.example.com",
      fetch: fetchFn,
    });
    await multipartClient.attachments.upload({
      filename: "diagram.png",
      mimeType: "image/png",
      data: bytes,
    });
    expect(requests[1]?.body).toBeInstanceOf(FormData);
  });

  test("enforces requestTimeoutMs across hanging headers and hanging response.json() body, distinguishing caller AbortError", async () => {
    expect(DEFAULT_REQUEST_TIMEOUT_MS).toBe(30_000);

    // 1. Headers hang -> TimeoutError with outcomeMayBeUnknown on POST
    let headerSignalAborted = false;
    const hangingHeadersTransport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      requestTimeoutMs: 35,
      fetch: (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            headerSignalAborted = true;
            reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        }),
    });
    const headerErr = await hangingHeadersTransport
      .requestJson("/api/v1/tasks", { method: "POST", body: "{}" })
      .catch((e: unknown) => e);
    expect(isTimeoutError(headerErr)).toBe(true);
    expect(isUnknownWriteOutcome(headerErr)).toBe(true);
    expect((headerErr as { outcomeMayBeUnknown?: boolean }).outcomeMayBeUnknown).toBe(true);
    expect(headerSignalAborted).toBe(true);

    // 2. Headers return 200 immediately, body json() stalls -> TimeoutError and body stream cancelled
    let bodyCancelled = false;
    const hangingBodyTransport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      requestTimeoutMs: 40,
      fetch: () =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              pull() {
                return new Promise<void>(() => {});
              },
              cancel() {
                bodyCancelled = true;
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
    });
    const bodyErr = await hangingBodyTransport.requestJson("/api/v1/health").catch((e: unknown) => e);
    expect(isTimeoutError(bodyErr)).toBe(true);
    expect(bodyCancelled).toBe(true);

    // 3. Caller AbortSignal produces AbortError (not TimeoutError)
    const callerAc = new AbortController();
    const abortTransport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      requestTimeoutMs: 5_000,
      fetch: (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        }),
    });
    const pending = abortTransport.requestJson("/api/v1/health", { signal: callerAc.signal });
    callerAc.abort(new DOMException("cancelled by caller", "AbortError"));
    const abortErr = await pending.catch((e: unknown) => e);
    expect(isAbortError(abortErr)).toBe(true);
    expect(isTimeoutError(abortErr)).toBe(false);

    // 4. Thread wake methods and sync methods forward signal & timeoutMs
    const seenSignals: Array<AbortSignal | undefined> = [];
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      requestTimeoutMs: 5_000,
      fetch: (_input: string | URL | Request, init?: RequestInit) => {
        seenSignals.push(init?.signal ?? undefined);
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        });
      },
    });
    const hbErr = await client.threadBindings
      .heartbeatBridgeSession(
        {
          harnessName: "codex",
          adeKind: "codex",
          externalThreadId: "thr_1",
          status: "online",
        },
        { timeoutMs: 25 },
      )
      .catch((e: unknown) => e);
    const ackErr = await client.threadBindings
      .ackWakeEvent(asWakeEventId("wke_1"), { status: "acked" }, { timeoutMs: 25 })
      .catch((e: unknown) => e);
    const syncPushErr = await client.sync
      .push(
        { protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, clientId: "cli_t", mutations: [] },
        { timeoutMs: 25 },
      )
      .catch((e: unknown) => e);
    expect(isTimeoutError(hbErr)).toBe(true);
    expect(isTimeoutError(ackErr)).toBe(true);
    expect(isTimeoutError(syncPushErr)).toBe(true);
    expect(seenSignals.every((s) => s?.aborted === true)).toBe(true);
  });

  test("pre-aborted AbortSignal handles the underlying rejection and a fresh Bun process exits 0", async () => {
    let unhandled = false;
    const onUnhandled = (): void => {
      unhandled = true;
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const ac = new AbortController();
      ac.abort();
      const transport = new InkadeHttpTransport({
        baseUrl: "http://127.0.0.1:4311",
        fetch: (_input: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            const rejectAbort = (): void => {
              reject(new DOMException("pre-aborted", "AbortError"));
            };
            if (init?.signal?.aborted) rejectAbort();
            else init?.signal?.addEventListener("abort", rejectAbort, { once: true });
          }),
      });
      const err = await transport
        .requestJson("/api/v1/health", { signal: ac.signal })
        .catch((e: unknown) => e);
      expect(isAbortError(err)).toBe(true);
      await Bun.sleep(30);
      expect(unhandled).toBe(false);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }

    const transportPath = JSON.stringify(`${import.meta.dir}/http-transport.ts`);
    const errorsPath = JSON.stringify(`${import.meta.dir}/errors.ts`);
    const script = [
      `import { InkadeHttpTransport } from ${transportPath};`,
      `import { isAbortError } from ${errorsPath};`,
      "const ac = new AbortController(); ac.abort();",
      "const t = new InkadeHttpTransport({ baseUrl: 'http://127.0.0.1:4311', fetch: (_i, init) => new Promise((_res, rej) => { const s = init?.signal; const fail = () => rej(new DOMException('aborted', 'AbortError')); if (s?.aborted) fail(); else s?.addEventListener('abort', fail, { once: true }); }) });",
      "let caught; try { await t.requestJson('/api/v1/health', { signal: ac.signal }); } catch (err) { caught = err; }",
      "await Bun.sleep(30);",
      "console.log('isAbort:' + isAbortError(caught));",
      "process.exit(isAbortError(caught) ? 0 : 1);",
    ].join("\n");
    const child = Bun.spawnSync([process.execPath, "-e", script], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(child.exitCode).toBe(0);
  });
});
