import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  asApiTokenId,
  asAttachmentId,
  asDocumentId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
  type AttachmentRecord,
} from "@inkade/core";
import {
  encodeUint8ArrayToBase64,
  InkadeApiError,
  InkadeClient,
  type FetchLike,
} from "@inkade/sdk";
import { createSdkSyncTransport } from "@inkade/sync-engine";
import { decodeBase64ToUint8Array } from "../../modules/inkade-offline-shell/index.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { useAppStore } from "../store/app-store.ts";
import { createOfflineFallbackWhoami } from "../store/whoami-cache.ts";
import {
  installExpoSecureStoreMock,
  setMockSecureStoreValue,
} from "../test-utils/rn-module-mocks.ts";
import {
  registerMobileLifecycleGenerationProvider,
  resetSharedMobileHttpTransport,
  setMobileProtocolMismatchBlocked,
} from "./mobile-client-factory.ts";
import {
  createMobileHttpTransport,
  type MobileBridgeAuthError,
  type MobileFetchStatus,
} from "./mobile-http-transport.ts";
import {
  createActiveMobileSyncTransport,
  createConfiguredInkadeClient,
  getSharedMobileHttpTransport,
  purgeMobileLocalSessionData,
} from "./mobile-sync-runtime.ts";

afterEach(async () => {
  setMobileProtocolMismatchBlocked(false);
  await purgeMobileLocalSessionData();
  useAppStore.getState().clearConnection();
  useAppStore.getState().setIsOnline(true);
});

describe("@inkade/mobile unified mobile-http-transport", () => {
  test("shares ONE transport instance across InkadeClient and createSdkSyncTransport with Keychain Bearer & X-Inkade-Workspace", async () => {
    const seen: Array<{
      readonly url: string;
      readonly method: string;
      readonly auth: string | null;
      readonly workspace: string | null;
      readonly contentType: string | null;
      readonly body: unknown;
    }> = [];

    const mockFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      seen.push({
        url,
        method: init?.method ?? "GET",
        auth: headers.get("authorization"),
        workspace: headers.get("x-inkade-workspace"),
        contentType: headers.get("content-type"),
        body: init?.body,
      });

      if (url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaceId: asWorkspaceId("ws_team_7"),
              serverInstanceId: "srv_unified",
              principalKind: "token",
              tokenId: "tok_kc_1",
              userId: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.endsWith("/api/v1/attachments")) {
        const attachment: AttachmentRecord = {
          id: asAttachmentId("att_sync_1"),
          workspaceId: asWorkspaceId("ws_team_7"),
          filename: "photo.png",
          mimeType: "image/png",
          byteSize: 4,
          sha256: "sha_photo_1",
          storageKey: "attachments/att_sync_1.png",
          createdAt: "2026-12-08T00:00:00.000Z",
          extractedText: null,
          extractionStatus: "none",
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        };
        return Promise.resolve(
          new Response(JSON.stringify({ attachment, downloadUrl: "/api/v1/attachments/att_sync_1/download" }), {
            status: 201,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.endsWith("/api/v1/sync/pull")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
              workspaceSchemaVersion: 1,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              serverInstanceId: "srv_unified",
              syncEpoch: "ep_1",
              serverCurrentSeq: 4,
              bootstrapStartSeq: null,
              scopeHash: "sc_1",
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: 4,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    };

    const transport = createMobileHttpTransport({
      getServerBaseUrl: () => "https://notes.example.com",
      getSecureToken: () => Promise.resolve("kc_token_live"),
      getWorkspaceId: () => "ws_team_7",
      fetchImpl: mockFetch,
    });

    const client = new InkadeClient({
      baseUrl: "https://notes.example.com",
      preferJsonAttachmentUpload: true,
      fetch: transport.fetch,
    });
    const syncTransport = createSdkSyncTransport(client);

    const whoami = await syncTransport.whoami?.();
    expect(whoami).toEqual({
      workspaceId: asWorkspaceId("ws_team_7"),
      serverInstanceId: "srv_unified",
      actorKey: "token:tok_kc_1",
    });

    await syncTransport.pull({
      clientId: "cli_mobile_test",
      minProtocolVersion: 1,
      maxProtocolVersion: 1,
      mode: "delta",
      lastSyncSeq: 0,
    });

    const uploaded = await syncTransport.uploadAttachment({
      id: asAttachmentId("att_sync_1"),
      sha256: "sha_photo_1",
      documentId: asDocumentId("doc_1"),
      filename: "photo.png",
      mimeType: "image/png",
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    expect(uploaded.attachment.id).toBe(asAttachmentId("att_sync_1"));

    // All calls share Keychain Bearer + X-Inkade-Workspace, and attachment upload uses Hermes-safe JSON base64.
    expect(seen).toHaveLength(3);
    for (const req of seen) {
      expect(req.auth).toBe("Bearer kc_token_live");
      expect(req.workspace).toBe("ws_team_7");
    }
    expect(seen[2]?.contentType).toBe("application/json");
    expect(JSON.parse(seen[2]?.body as string)).toEqual({
      id: "att_sync_1",
      sha256: "sha_photo_1",
      documentId: "doc_1",
      filename: "photo.png",
      mimeType: "image/png",
      contentBase64: "iVBORw==",
    });

    // 204 No Content returns a standards-compliant null-body Response.
    const noContent = await transport.fetch("/api/v1/noop", { method: "DELETE" });
    expect(noContent.status).toBe(204);
    expect(noContent.body).toBeNull();
  });

  test("enforces offline fast-fail, timeout, Lie-Fi circuit breaker transitions, and recovery", async () => {
    const statuses: MobileFetchStatus[] = [];
    let online = false;
    let baseUrl: string | null = null;
    let mode: "fail" | "slow" | "ok" | "503" = "fail";

    const transport = createMobileHttpTransport({
      getServerBaseUrl: () => baseUrl,
      getSecureToken: () => "tok_liefi",
      isOnline: () => online,
      requestTimeoutMs: 40,
      offlinePauseThreshold: 2,
      onFetchStatusChange: (status) => {
        statuses.push(status);
      },
      fetchImpl: (_input, init) => {
        if (mode === "fail") {
          return Promise.reject(new TypeError("Network request failed"));
        }
        if (mode === "503") {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "UNAVAILABLE", message: "Down" } }), {
              status: 503,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        if (mode === "slow") {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const err = new Error("Aborted by timeout");
              err.name = "AbortError";
              reject(err);
            });
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      },
    });

    // Unconfigured baseUrl -> fast OFFLINE error + offline_paused
    const unconfiguredErr = await transport.fetch("/api/v1/health").catch((err: unknown) => err);
    expect(unconfiguredErr).toBeInstanceOf(InkadeApiError);
    expect((unconfiguredErr as InkadeApiError).code).toBe("OFFLINE");
    expect(transport.getFetchStatus()).toBe("offline_paused");

    // Configured but offline -> fast OFFLINE error
    baseUrl = "https://notes.example.com";
    const offlineErr = await transport.fetch("/api/v1/health").catch((err: unknown) => err);
    expect(offlineErr).toBeInstanceOf(InkadeApiError);
    expect((offlineErr as InkadeApiError).code).toBe("OFFLINE");
    expect(transport.getFetchStatus()).toBe("offline_paused");

    // Online Lie-Fi failures: fetching -> retrying -> offline_paused
    online = true;
    transport.resetFetchStatus("idle");
    statuses.length = 0;

    await transport.fetch("https://notes.example.com/api/v1/health").catch(() => undefined);
    expect(transport.getFetchStatus()).toBe("retrying");

    // Timeout counts as second failure -> transitions to offline_paused
    mode = "slow";
    const timeoutErr = await transport
      .fetch("https://notes.example.com/api/v1/health")
      .catch((err: unknown) => err);
    expect(timeoutErr).toBeInstanceOf(Error);
    expect(transport.getFetchStatus()).toBe("offline_paused");
    expect(statuses).toEqual(["fetching", "retrying", "fetching", "offline_paused"]);

    // Successful recovery resets failure counter and transitions back to idle.
    mode = "ok";
    const okRes = await transport.fetch("https://notes.example.com/api/v1/health");
    expect(okRes.status).toBe(200);
    expect(transport.getFetchStatus()).toBe("idle");

    // Server 503 also drives retrying -> offline_paused while returning standard Response to InkadeClient.
    mode = "503";
    const r1 = await transport.fetch("https://notes.example.com/api/v1/health");
    expect(r1.status).toBe(503);
    expect(transport.getFetchStatus()).toBe("retrying");
    const r2 = await transport.fetch("https://notes.example.com/api/v1/health");
    expect(r2.status).toBe(503);
    expect(transport.getFetchStatus()).toBe("offline_paused");
  });

  test("stratifies HTTP 401 TOKEN_REVOKED vs SESSION_EXPIRED while letting InkadeClient throw InkadeApiError", async () => {
    const authErrors: MobileBridgeAuthError[] = [];
    let authCode = "SESSION_EXPIRED";

    const transport = createMobileHttpTransport({
      getServerBaseUrl: () => "https://notes.example.com",
      getSecureToken: () => "tok_expired",
      onAuthError: (err) => {
        authErrors.push(err);
      },
      fetchImpl: () =>
        Promise.resolve(
          new Response(JSON.stringify({ error: { code: authCode, message: `Auth: ${authCode}` } }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
        ),
    });

    const client = new InkadeClient({
      baseUrl: "https://notes.example.com",
      fetch: transport.fetch,
    });

    const expiredErr = await client.auth.whoami().catch((err: unknown) => err);
    expect(expiredErr).toBeInstanceOf(InkadeApiError);
    expect((expiredErr as InkadeApiError).status).toBe(401);
    expect((expiredErr as InkadeApiError).code).toBe("SESSION_EXPIRED");
    expect(transport.getFetchStatus()).toBe("session_expired");
    expect(authErrors[0]).toEqual({
      kind: "session_expired",
      status: 401,
      code: "SESSION_EXPIRED",
      message: "Auth: SESSION_EXPIRED",
    });

    authCode = "TOKEN_REVOKED";
    const revokedErr = await client.auth.whoami().catch((err: unknown) => err);
    expect(revokedErr).toBeInstanceOf(InkadeApiError);
    expect((revokedErr as InkadeApiError).code).toBe("TOKEN_REVOKED");
    expect(transport.getFetchStatus()).toBe("revoked");
    expect(authErrors[1]).toEqual({
      kind: "token_revoked",
      status: 401,
      code: "TOKEN_REVOKED",
      message: "Auth: TOKEN_REVOKED",
    });
  });

  test("routes via native performNativeHttpRequest (preserving binary bytes) and falls back cleanly when native returns null", async () => {
    const rawBinary = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00, 0xfe]);
    const nativeCalls: Array<{
      readonly url: string;
      readonly method: string;
      readonly headers?: Readonly<Record<string, string>> | undefined;
      readonly bodyBase64?: string | undefined;
    }> = [];

    const nativeTransport = createMobileHttpTransport({
      getServerBaseUrl: () => "https://notes.example.com",
      getSecureToken: () => "tok_native",
      getWorkspaceId: () => "ws_native",
      performNativeRequest: (input) => {
        nativeCalls.push(input);
        return Promise.resolve({
          status: 200,
          headers: { "content-type": "application/octet-stream" },
          bodyBase64: encodeUint8ArrayToBase64(rawBinary),
        });
      },
    });

    const resp = await nativeTransport.fetch("https://notes.example.com/api/v1/attachments/att_1/download", {
      method: "POST",
      body: JSON.stringify({ hello: "墨迹" }),
    });
    expect(resp.status).toBe(200);
    expect(new Uint8Array(await resp.arrayBuffer())).toEqual(rawBinary);
    expect(nativeCalls).toHaveLength(1);
    expect(nativeCalls[0]?.headers?.authorization).toBe("Bearer tok_native");
    expect(nativeCalls[0]?.headers?.["x-inkade-workspace"]).toBe("ws_native");
    expect(new TextDecoder().decode(decodeBase64ToUint8Array(nativeCalls[0]!.bodyBase64!))).toBe(
      JSON.stringify({ hello: "墨迹" }),
    );

    // When native module returns null (Bun/Expo Go), falls back cleanly to fetch implementation.
    const fallbackTransport = createMobileHttpTransport({
      getServerBaseUrl: () => "https://notes.example.com",
      getSecureToken: () => "tok_fallback",
      performNativeRequest: () => Promise.resolve(null),
      fetchImpl: () =>
        Promise.resolve(
          new Response(JSON.stringify({ fallback: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
    });
    const fallbackResp = await fallbackTransport.fetch("https://notes.example.com/api/v1/health");
    expect(await fallbackResp.json()).toEqual({ fallback: true });
  });

  test("mobile-sync-runtime wires createConfiguredInkadeClient and createActiveMobileSyncTransport onto one shared transport", () => {
    const sharedA = getSharedMobileHttpTransport("https://notes.example.com/", "token", "tok_shared", "ws_9");
    const sharedB = getSharedMobileHttpTransport("https://notes.example.com", "token", "tok_shared", "ws_9");
    expect(sharedA).toBe(sharedB);

    const client = createConfiguredInkadeClient("https://notes.example.com", "token", "tok_shared", "ws_9");
    expect(client.getConnectionConfig().fetch).toBe(sharedA.fetch);
    expect(client.getConnectionConfig().preferJsonAttachmentUpload).toBe(true);
    expect(client.getConnectionConfig().workspaceId).toBe("ws_9");

    const syncTransport = createActiveMobileSyncTransport(
      "https://notes.example.com",
      "token",
      "tok_shared",
      "ws_9",
    );
    expect(typeof syncTransport.push).toBe("function");
    expect(typeof syncTransport.pull).toBe("function");
    expect(typeof syncTransport.uploadAttachment).toBe("function");
  });

  test("createConfiguredInkadeClient enforces the shared mobile protocol-mismatch guard on synced domain writes", async () => {
    setMobileProtocolMismatchBlocked(true);
    const client = createConfiguredInkadeClient(
      "https://notes.example.com",
      "token",
      "tok_guard",
      "ws_guard",
    );
    const blocked = await client.preferences.update({}).catch((error: unknown) => error);
    expect(blocked).toBeInstanceOf(InkadeApiError);
    expect((blocked as InkadeApiError).status).toBe(409);
    expect((blocked as InkadeApiError).code).toBe("PROTOCOL_MISMATCH_BLOCKED");

    const linksBlocked = await client.links
      .create({
        srcType: "document",
        srcId: asDocumentId("doc_guard_1"),
        dstType: "document",
        dstId: asDocumentId("doc_guard_2"),
        relationKind: "references",
      } as never)
      .catch((error: unknown) => error);
    expect(linksBlocked).toBeInstanceOf(InkadeApiError);
    expect((linksBlocked as InkadeApiError).code).toBe("PROTOCOL_MISMATCH_BLOCKED");
  });

  test("classifies AbortError, TimeoutError, non-network errors, retryable/client HTTP statuses, and 401 payload variants", async () => {
    let behavior:
      | { readonly kind: "throw"; readonly error: Error }
      | { readonly kind: "response"; readonly status: number; readonly body: string } = {
      kind: "response",
      status: 200,
      body: "{}",
    };
    const authErrors: MobileBridgeAuthError[] = [];

    const transport = createMobileHttpTransport({
      getServerBaseUrl: () => "https://notes.example.com",
      getSecureToken: () => "tok_edge",
      offlinePauseThreshold: 2,
      onAuthError: (err) => {
        authErrors.push(err);
      },
      fetchImpl: () => {
        if (behavior.kind === "throw") {
          return Promise.reject(behavior.error);
        }
        return Promise.resolve(
          new Response(behavior.body, {
            status: behavior.status,
            headers: { "content-type": "application/json" },
          }),
        );
      },
    });

    // AbortError & TimeoutError with non-keyword messages still count as retryable abort/timeout failures
    const abortErr = new Error("Cancelled by caller");
    abortErr.name = "AbortError";
    behavior = { kind: "throw", error: abortErr };
    await transport.fetch("/api/v1/health").catch(() => undefined);
    expect(transport.getFetchStatus()).toBe("retrying");

    transport.resetFetchStatus("idle");
    const timeoutErr = new Error("Deadline exceeded");
    timeoutErr.name = "TimeoutError";
    behavior = { kind: "throw", error: timeoutErr };
    await transport.fetch("/api/v1/health").catch(() => undefined);
    expect(transport.getFetchStatus()).toBe("retrying");

    // Non-network, non-abort generic Error resets circuit to idle instead of retrying
    transport.resetFetchStatus("idle");
    behavior = { kind: "throw", error: new Error("Bad payload") };
    await transport.fetch("/api/v1/health").catch(() => undefined);
    expect(transport.getFetchStatus()).toBe("idle");

    // 408, 429, and exact-boundary 500 trigger retrying; 404 resets failures back to idle
    for (const status of [408, 429, 500]) {
      transport.resetFetchStatus("idle");
      behavior = { kind: "response", status, body: JSON.stringify({ message: `Status ${status}` }) };
      const res = await transport.fetch("/api/v1/health");
      expect(res.status).toBe(status);
      expect(transport.getFetchStatus()).toBe("retrying");
    }

    behavior = { kind: "response", status: 404, body: JSON.stringify({ message: "Missing" }) };
    const notFound = await transport.fetch("/api/v1/health");
    expect(notFound.status).toBe(404);
    expect(transport.getFetchStatus()).toBe("idle");

    // 401 top-level message fallback (no .error envelope)
    behavior = {
      kind: "response",
      status: 401,
      body: JSON.stringify({ message: "Top-level auth failure" }),
    };
    await transport.fetch("/api/v1/whoami");
    expect(authErrors[0]).toEqual({
      kind: "session_expired",
      status: 401,
      code: "HTTP_ERROR",
      message: "Top-level auth failure",
    });

    // 401 non-string top-level message falls back to default HTTP message
    behavior = {
      kind: "response",
      status: 401,
      body: JSON.stringify({ message: 42 }),
    };
    await transport.fetch("/api/v1/whoami");
    expect(authErrors[1]).toEqual({
      kind: "session_expired",
      status: 401,
      code: "HTTP_ERROR",
      message: "Request failed with status 401",
    });

    // 401 empty string error code normalizes to SESSION_EXPIRED
    behavior = {
      kind: "response",
      status: 401,
      body: JSON.stringify({ error: { code: "", message: "Empty code" } }),
    };
    await transport.fetch("/api/v1/whoami");
    expect(authErrors[2]).toEqual({
      kind: "session_expired",
      status: 401,
      code: "SESSION_EXPIRED",
      message: "Empty code",
    });
  });

  test("preserves Request inputs, null body omission, header precedence, native body types, FormData fallback, and TextEncoder polyfill", async () => {
    const seenFetchCalls: Array<{
      readonly url: string;
      readonly init: RequestInit | undefined;
      readonly headers: Headers;
    }> = [];

    const transport = createMobileHttpTransport({
      getServerBaseUrl: () => "https://notes.example.com",
      getSecureToken: () => null,
      getWorkspaceId: () => "ws_default",
      fetchImpl: (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        seenFetchCalls.push({ url, init, headers: new Headers(init?.headers) });
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      },
    });

    // Request instance preserves method & custom headers; explicit workspace header overrides default; null token omits Authorization
    const req = new Request("https://notes.example.com/api/v1/items", {
      method: "PATCH",
      headers: {
        "x-custom": "yes",
        "x-inkade-workspace": "ws_override",
      },
    });
    await transport.fetch(req);
    expect(seenFetchCalls[0]?.init?.method).toBe("PATCH");
    expect(seenFetchCalls[0]?.headers.get("x-custom")).toBe("yes");
    expect(seenFetchCalls[0]?.headers.get("authorization")).toBeNull();
    expect(seenFetchCalls[0]?.headers.get("x-inkade-workspace")).toBe("ws_override");

    // Explicit null body omits `body` property in fetch init, and null workspace omits header
    const noWsCalls: Array<{ readonly init: RequestInit | undefined; readonly headers: Headers }> = [];
    const noWsTransport = createMobileHttpTransport({
      getServerBaseUrl: () => "https://notes.example.com",
      getSecureToken: () => null,
      getWorkspaceId: () => null,
      fetchImpl: (_input, init) => {
        noWsCalls.push({ init, headers: new Headers(init?.headers) });
        return Promise.resolve(new Response(null, { status: 204 }));
      },
    });
    await noWsTransport.fetch("/api/v1/noop", { method: "POST", body: null });
    expect(noWsCalls[0]?.init).toBeDefined();
    expect("body" in (noWsCalls[0]?.init ?? {})).toBe(false);
    expect(noWsCalls[0]?.headers.get("x-inkade-workspace")).toBeNull();

    // Native request encodes URLSearchParams and Blob, skips unknown ReadableStream body, and works without globalThis.TextEncoder
    const nativePayloads: Array<string | undefined> = [];
    const okJsonBase64 = encodeUint8ArrayToBase64(new TextEncoder().encode('{"ok":true}'));
    const nativeTransport = createMobileHttpTransport({
      getServerBaseUrl: () => "https://notes.example.com",
      getSecureToken: () => "tok_native_bodies",
      performNativeRequest: (input) => {
        nativePayloads.push(input.bodyBase64);
        return Promise.resolve({
          status: 200,
          headers: { "content-type": "application/json" },
          bodyBase64: okJsonBase64,
        });
      },
    });

    await nativeTransport.fetch("/api/v1/form", {
      method: "POST",
      body: new URLSearchParams({ a: "1", b: "two" }),
    });
    expect(new TextDecoder().decode(decodeBase64ToUint8Array(nativePayloads[0]!))).toBe("a=1&b=two");

    await nativeTransport.fetch("/api/v1/blob", {
      method: "POST",
      body: new Blob(["blob-payload"]),
    });
    expect(new TextDecoder().decode(decodeBase64ToUint8Array(nativePayloads[1]!))).toBe("blob-payload");

    await nativeTransport.fetch("/api/v1/stream", {
      method: "POST",
      body: new ReadableStream(),
    });
    expect(nativePayloads[2]).toBeUndefined();

    // TextEncoder unavailable -> pure UTF-8 fallback still encodes multibyte string body
    const prevTextEncoderDesc = Object.getOwnPropertyDescriptor(globalThis, "TextEncoder");
    Object.defineProperty(globalThis, "TextEncoder", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      await nativeTransport.fetch("/api/v1/utf8", {
        method: "POST",
        body: "墨迹-polyfill",
      });
    } finally {
      if (prevTextEncoderDesc) {
        Object.defineProperty(globalThis, "TextEncoder", prevTextEncoderDesc);
      }
    }
    expect(new TextDecoder().decode(decodeBase64ToUint8Array(nativePayloads[3]!))).toBe("墨迹-polyfill");

    // FormData bypasses performNativeRequest and routes through global fetch fallback
    let nativeFormCalls = 0;
    let globalFetchCalls = 0;
    const prevFetch = globalThis.fetch;
    Reflect.set(globalThis, "fetch", () => {
      globalFetchCalls += 1;
      return Promise.resolve(
        new Response(JSON.stringify({ via: "fetch" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    try {
      const formTransport = createMobileHttpTransport({
        getServerBaseUrl: () => "https://notes.example.com",
        getSecureToken: () => "tok_form",
        performNativeRequest: () => {
          nativeFormCalls += 1;
          return Promise.resolve({
            status: 200,
            headers: { "content-type": "application/json" },
            bodyBase64: "",
          });
        },
      });
      const form = new FormData();
      form.append("title", "upload");
      const formRes = await formTransport.fetch("/api/v1/upload", { method: "POST", body: form });
      expect(await formRes.json()).toEqual({ via: "fetch" });
      expect(nativeFormCalls).toBe(0);
      expect(globalFetchCalls).toBe(1);
    } finally {
      Reflect.set(globalThis, "fetch", prevFetch);
    }
  });

  test("caller-initiated AbortController cancellation resets fetchStatus to idle without tripping offline_paused", async () => {
    const controller = new AbortController();
    const transport = createMobileHttpTransport({
      getServerBaseUrl: () => "https://notes.example.com",
      getSecureToken: () => "tok_abort",
      offlinePauseThreshold: 1,
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted by caller navigation");
            err.name = "AbortError";
            reject(err);
          });
          queueMicrotask(() => controller.abort());
        }),
    });

    let caughtError: unknown = null;
    try {
      await transport.fetch("/api/v1/documents", { signal: controller.signal });
    } catch (error) {
      caughtError = error;
    }
    expect(caughtError).toBeInstanceOf(Error);
    expect((caughtError as Error).message).toBe("Aborted by caller navigation");
    expect(transport.getFetchStatus()).toBe("idle");

    // Also covers abort arriving while awaiting getSecureToken()
    const midTokenController = new AbortController();
    const midTokenTransport = createMobileHttpTransport({
      getServerBaseUrl: () => "https://notes.example.com",
      getSecureToken: () => {
        midTokenController.abort();
        return Promise.resolve("tok_abort");
      },
      offlinePauseThreshold: 1,
      fetchImpl: () => Promise.resolve(new Response("ok")),
    });
    let midErr: unknown = null;
    try {
      await midTokenTransport.fetch("/api/v1/documents", { signal: midTokenController.signal });
    } catch (error) {
      midErr = error;
    }
    expect(midErr).toBeInstanceOf(Error);
    expect(midTokenTransport.getFetchStatus()).toBe("idle");
  });

  test("caches Keychain Bearer token per lifecycleGeneration + connectionKey and invalidates on rotation, workspace switch, and 401 TOKEN_REVOKED", async () => {
    installExpoSecureStoreMock();
    resetSharedMobileHttpTransport();
    const secureStore = await import("expo-secure-store");
    const getItemSpy = spyOn(secureStore, "getItemAsync");

    let generation = 1;
    registerMobileLifecycleGenerationProvider(() => generation);

    const prevFetch = globalThis.fetch;
    const seenRequests: Array<{
      readonly auth: string | null;
      readonly ws: string | null;
      readonly url: string;
    }> = [];
    let respond401Revoked = false;

    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      seenRequests.push({
        auth: headers.get("authorization"),
        ws: headers.get("x-inkade-workspace"),
        url,
      });
      if (respond401Revoked) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: "TOKEN_REVOKED", message: "Revoked token" } }),
            { status: 401, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }) as unknown as typeof fetch;

    try {
      const baseUrl = "https://notes.example.com";
      const wsA = asWorkspaceId("ws_alpha");
      const wsB = asWorkspaceId("ws_beta");
      useAppStore.getState().setActiveWorkspaceId(wsA);
      useAppStore.getState().setConnectionReady({
        baseUrl,
        authMode: "token",
        token: undefined,
        whoami: {
          ...createOfflineFallbackWhoami("token"),
          workspaceId: wsA,
          principalKind: "token",
          tokenId: asApiTokenId("tok_cache_1"),
          userId: null,
        },
      });
      setMockSecureStoreValue(
        MOBILE_KV_KEYS.credentials,
        JSON.stringify({ baseUrl, authMode: "token", token: "tok_kc_v1" }),
      );

      // 1. Consecutive + concurrent steady-state requests read Keychain ONLY once
      const transportA = getSharedMobileHttpTransport();
      await Promise.all([
        transportA.fetch("/api/v1/documents?a=1"),
        transportA.fetch("/api/v1/documents?a=2"),
        transportA.fetch("/api/v1/documents?a=3"),
      ]);
      await transportA.fetch("/api/v1/documents?a=4");
      await transportA.fetch("/api/v1/documents?a=5");
      expect(getItemSpy).toHaveBeenCalledTimes(1);
      expect(seenRequests.every((r) => r.auth === "Bearer tok_kc_v1" && r.ws === "ws_alpha")).toBe(true);

      // 2. Token rotation + reset invalidates cache and reads new token cleanly once
      setMockSecureStoreValue(
        MOBILE_KV_KEYS.credentials,
        JSON.stringify({ baseUrl, authMode: "token", token: "tok_kc_v2_rotated" }),
      );
      resetSharedMobileHttpTransport();
      const transportRotated = getSharedMobileHttpTransport();
      await transportRotated.fetch("/api/v1/documents?b=1");
      await transportRotated.fetch("/api/v1/documents?b=2");
      expect(getItemSpy).toHaveBeenCalledTimes(2);
      expect(seenRequests.at(-1)?.auth).toBe("Bearer tok_kc_v2_rotated");

      // 3. Workspace switch breaks old connectionKey cache without cross-workspace leakage
      useAppStore.getState().setActiveWorkspaceId(wsB);
      const transportWsB = getSharedMobileHttpTransport();
      await transportWsB.fetch("/api/v1/documents?c=1");
      await transportWsB.fetch("/api/v1/documents?c=2");
      expect(getItemSpy).toHaveBeenCalledTimes(3);
      expect(seenRequests.at(-1)?.ws).toBe("ws_beta");

      // 4. Lifecycle generation increment rejects old-generation transport credentials
      generation = 2;
      seenRequests.length = 0;
      await transportWsB.fetch("/api/v1/documents?stale=1");
      expect(seenRequests[0]?.auth).toBeNull();
      expect(getItemSpy).toHaveBeenCalledTimes(3);

      // Fresh generation 2 transport reads Keychain once for gen 2
      const transportGen2 = getSharedMobileHttpTransport();
      expect(transportGen2).not.toBe(transportWsB);
      await transportGen2.fetch("/api/v1/documents?gen2=1");
      await transportGen2.fetch("/api/v1/documents?gen2=2");
      expect(getItemSpy).toHaveBeenCalledTimes(4);
      expect(seenRequests.at(-1)?.auth).toBe("Bearer tok_kc_v2_rotated");

      // 5. HTTP 401 TOKEN_REVOKED synchronously evicts cached token and refuses future use on revoked transport
      respond401Revoked = true;
      const errResp = await transportGen2.fetch("/api/v1/documents?revoked=1");
      expect(errResp.status).toBe(401);

      // Even if Keychain hasn't been wiped yet by external handler, the revoked transport refuses old token;
      // and rebuilding transport after revocation must re-read Keychain rather than returning stale memory cache.
      respond401Revoked = false;
      seenRequests.length = 0;
      setMockSecureStoreValue(MOBILE_KV_KEYS.credentials, "");
      await transportGen2.fetch("/api/v1/documents?after_revoked_same_transport=1");
      expect(seenRequests[0]?.auth).toBeNull();

      const freshAfter401 = getSharedMobileHttpTransport();
      await freshAfter401.fetch("/api/v1/documents?after_revoked_new_transport=1");
      expect(getItemSpy).toHaveBeenCalledTimes(5);
      expect(seenRequests[1]?.auth).toBeNull();
    } finally {
      registerMobileLifecycleGenerationProvider(() => 0);
      getItemSpy.mockRestore();
      Reflect.set(globalThis, "fetch", prevFetch);
      resetSharedMobileHttpTransport();
    }
  });

  test("returns null from in-flight resolveMobileSecureToken when resetSharedMobileHttpTransport or lifecycle generation changes mid-read", async () => {
    installExpoSecureStoreMock();
    resetSharedMobileHttpTransport();
    const secureStore = await import("expo-secure-store");
    let releaseKeychainRead!: (value: string | null) => void;
    const getItemSpy = spyOn(secureStore, "getItemAsync").mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          releaseKeychainRead = resolve;
        }),
    );

    let generation = 1;
    registerMobileLifecycleGenerationProvider(() => generation);

    const prevFetch = globalThis.fetch;
    const seenAuthHeaders: Array<string | null> = [];
    let nextStatus = 200;
    globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
      seenAuthHeaders.push(new Headers(init?.headers).get("authorization"));
      return Promise.resolve(
        new Response(
          JSON.stringify(
            nextStatus === 401
              ? { error: { code: "TOKEN_REVOKED", message: "Revoked" } }
              : { ok: true },
          ),
          { status: nextStatus, headers: { "content-type": "application/json" } },
        ),
      );
    }) as unknown as typeof fetch;

    try {
      const baseUrl = "https://notes.example.com";
      const wsId = asWorkspaceId("ws_race");
      useAppStore.getState().setActiveWorkspaceId(wsId);
      useAppStore.getState().setConnectionReady({
        baseUrl,
        authMode: "token",
        token: undefined,
        whoami: {
          ...createOfflineFallbackWhoami("token"),
          workspaceId: wsId,
          principalKind: "token",
          tokenId: asApiTokenId("tok_race_1"),
          userId: null,
        },
      });

      // 1. Concurrent resetSharedMobileHttpTransport() while loadCredentials() is awaiting Keychain
      const transport1 = getSharedMobileHttpTransport();
      const pendingFetch1 = transport1.fetch("/api/v1/documents?race=reset");
      await new Promise((resolve) => setTimeout(resolve, 10));
      resetSharedMobileHttpTransport();
      releaseKeychainRead(JSON.stringify({ baseUrl, authMode: "token", token: "tok_stale_1" }));
      await pendingFetch1;
      expect(seenAuthHeaders[0]).toBeNull();

      // 2. Concurrent lifecycle generation bump while loadCredentials() is awaiting Keychain
      const transport2 = getSharedMobileHttpTransport();
      const pendingFetch2 = transport2.fetch("/api/v1/documents?race=gen");
      await new Promise((resolve) => setTimeout(resolve, 10));
      generation = 2;
      releaseKeychainRead(JSON.stringify({ baseUrl, authMode: "token", token: "tok_stale_2" }));
      await pendingFetch2;
      expect(seenAuthHeaders[1]).toBeNull();

      // 3. Concurrent 401 TOKEN_REVOKED callback clearing bearer cache while another read is awaiting Keychain
      resetSharedMobileHttpTransport();
      nextStatus = 200;
      const transport3 = getSharedMobileHttpTransport();
      const pendingFetch3 = transport3.fetch("/api/v1/documents?race=401");
      await new Promise((resolve) => setTimeout(resolve, 10));
      // Simulate 401 on another request sharing bearerTokenCacheEpoch via reset/401 path
      nextStatus = 401;
      await createMobileHttpTransport({
        getServerBaseUrl: () => baseUrl,
        getSecureToken: () => "tok_other",
        fetchImpl: globalThis.fetch,
        onAuthError: () => {
          resetSharedMobileHttpTransport();
        },
      }).fetch("/api/v1/whoami");
      nextStatus = 200;
      releaseKeychainRead(JSON.stringify({ baseUrl, authMode: "token", token: "tok_stale_3" }));
      await pendingFetch3;
      expect(seenAuthHeaders.at(-1)).toBeNull();
    } finally {
      registerMobileLifecycleGenerationProvider(() => 0);
      getItemSpy.mockRestore();
      Reflect.set(globalThis, "fetch", prevFetch);
      resetSharedMobileHttpTransport();
    }
  });

  test("loadCredentials storage rejection surfaces SecureStorageUnavailableError instead of treating as missing credentials", async () => {
    const credentialsMod = await import("../storage/credentials.ts");
    const loadSpy = spyOn(credentialsMod, "loadCredentials").mockRejectedValue(
      new Error("Keychain daemon crashed"),
    );
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    const prevFetch = globalThis.fetch;
    let fetchCalls = 0;
    Reflect.set(globalThis, "fetch", () => {
      fetchCalls += 1;
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    try {
      resetSharedMobileHttpTransport();
      const wsId = asWorkspaceId("ws_cred_err");
      useAppStore.getState().setActiveWorkspaceId(wsId);
      useAppStore.getState().setConnectionReady({
        baseUrl: "https://cred-err.example.com",
        authMode: "token",
        token: undefined,
        whoami: {
          ...createOfflineFallbackWhoami("token"),
          workspaceId: wsId,
          principalKind: "token",
          tokenId: asApiTokenId("tok_cred_err"),
          userId: null,
        },
      });
      const transport = getSharedMobileHttpTransport();
      let caught: unknown = null;
      try {
        await transport.fetch("/api/v1/documents");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(credentialsMod.SecureStorageUnavailableError);
      expect(fetchCalls).toBe(0);
      expect(transport.getFetchStatus()).toBe("idle");
      expect(
        warnings.some((entry) =>
          String(entry[0]).includes("refusing to treat as missing credentials"),
        ),
      ).toBe(true);
    } finally {
      console.warn = origWarn;
      loadSpy.mockRestore();
      Reflect.set(globalThis, "fetch", prevFetch);
      resetSharedMobileHttpTransport();
    }
  });
});
