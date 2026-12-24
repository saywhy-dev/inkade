import { describe, expect, it } from "bun:test";
import { INKADE_EMBED_PROTOCOL, type InkadeToHostMessage } from "@inkade/core/pure";
import {
  createInkadeEmbedHost,
  type EmbedHostWindowLike,
  type EmbedIframeLike,
  type EmbedMessageEventLike,
} from "./embed.ts";
import { jsonResponse, makeTestEventBase, waitForCondition } from "./test-helpers/index.ts";

function createMockHostHarness(origin = "https://inkade.example") {
  const sentMessages: Array<{ readonly message: unknown; readonly targetOrigin: string }> = [];
  const listeners = new Set<(event: EmbedMessageEventLike) => void>();
  const contentWindow = {
    postMessage(message: unknown, targetOrigin: string) {
      sentMessages.push({ message, targetOrigin });
    },
  };
  const iframe: EmbedIframeLike = {
    contentWindow,
    src: `${origin}/daily?embed=1`,
  };
  const hostWindow: EmbedHostWindowLike = {
    addEventListener: (_type, fn) => {
      listeners.add(fn);
    },
    removeEventListener: (_type, fn) => {
      listeners.delete(fn);
    },
  };
  const emitFromIframe = (data: InkadeToHostMessage, overrideOrigin = origin, source: unknown = contentWindow) => {
    for (const fn of listeners) {
      fn({ data, origin: overrideOrigin, source });
    }
  };
  return { sentMessages, listeners, iframe, hostWindow, emitFromIframe };
}

describe("createInkadeEmbedHost", () => {
  it("sends host.hello on init and again when inkade.ready arrives", () => {
    const harness = createMockHostHarness();
    const readyPaths: string[] = [];
    const controller = createInkadeEmbedHost(harness.iframe, {
      hostId: "acme-ide",
      hostName: "Acme IDE",
      capabilities: ["spawn_thread", "open_thread"],
      theme: "dark",
      hostWindow: harness.hostWindow,
      onReady: (p) => readyPaths.push(p.currentPath),
    });

    expect(harness.sentMessages.length).toBe(1);
    expect(harness.sentMessages[0]?.targetOrigin).toBe("https://inkade.example");
    expect((harness.sentMessages[0]?.message as { type: string }).type).toBe("host.hello");

    harness.emitFromIframe({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.ready",
      payload: { version: "0.1.0", currentPath: "/daily" },
    });

    expect(readyPaths).toEqual(["/daily"]);
    expect(harness.sentMessages.length).toBe(2);

    controller.navigate("/library");
    controller.setTheme("light");
    expect((harness.sentMessages[2]?.message as { type: string }).type).toBe("host.navigate");
    expect((harness.sentMessages[3]?.message as { type: string }).type).toBe("host.theme_changed");

    controller.destroy();
    expect(harness.listeners.size).toBe(0);
  });

  it("ignores messages from untrusted origin and correlates async spawn_thread response", async () => {
    const harness = createMockHostHarness("https://trusted.inkade.test");
    const routes: string[] = [];

    createInkadeEmbedHost(harness.iframe, {
      hostId: "cursor",
      capabilities: ["spawn_thread"],
      hostWindow: harness.hostWindow,
      onRouteChange: (p) => routes.push(p.path),
      onSpawnThread: (req) =>
        Promise.resolve({
          externalThreadId: `thr_created_${req.documentId}`,
        }),
    });

    // Wrong origin -> ignored
    harness.emitFromIframe(
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.route_changed",
        payload: { path: "/evil" },
      },
      "https://evil.test",
    );
    expect(routes).toEqual([]);

    // Trusted origin request
    harness.emitFromIframe({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.request.spawn_thread",
      requestId: "req_123",
      payload: {
        documentId: "doc_1",
        documentTitle: "Spec",
        prompt: "Review section 2",
        title: "Review Spec",
      },
    });

    const responseMsg = await waitForCondition(
      () =>
        harness.sentMessages.find(
          (entry) => (entry.message as { requestId?: string }).requestId === "req_123",
        ),
      { label: "spawn_thread host.response" },
    );
    expect(responseMsg.message).toEqual({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.response",
      requestId: "req_123",
      payload: {
        ok: true,
        result: { externalThreadId: "thr_created_doc_1" },
      },
    });
  });

  it("dispatches host.goto_anchor and receives inkade.save_state_changed & inkade.place_changed", () => {
    const harness = createMockHostHarness();
    const saveStates: Array<{ state: string; leaveLosesWork: boolean }> = [];
    const places: Array<{
      documentId?: string | undefined;
      entityType?: string | undefined;
      entityId?: string | undefined;
      headingSlug?: string | undefined;
      nodeId?: string | undefined;
      commentId?: string | undefined;
    }> = [];

    const controller = createInkadeEmbedHost(harness.iframe, {
      hostId: "acme-ide",
      hostWindow: harness.hostWindow,
      onSaveStateChange: (payload) => saveStates.push(payload),
      onPlaceChange: (payload) => places.push(payload),
    });

    controller.gotoAnchor({
      documentId: "doc_1",
      headingSlug: "overview",
      commentId: "cmt_1",
    });

    expect(harness.sentMessages.at(-1)?.message).toEqual({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.goto_anchor",
      payload: {
        documentId: "doc_1",
        headingSlug: "overview",
        commentId: "cmt_1",
      },
    });

    harness.emitFromIframe({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.save_state_changed",
      payload: { state: "unsaved", leaveLosesWork: true },
    });
    harness.emitFromIframe({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.place_changed",
      payload: { documentId: "doc_1", headingSlug: "overview", commentId: "cmt_1" },
    });

    expect(saveStates).toEqual([{ state: "unsaved", leaveLosesWork: true }]);
    expect(places).toEqual([{ documentId: "doc_1", headingSlug: "overview", commentId: "cmt_1" }]);

    controller.destroy();
  });

  it("relays commands via POST /api/v1/embed/command when iframe is null (top-level WebView)", async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const mockFetch = (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ url, body });
      return Promise.resolve(jsonResponse({ ok: true }));
    };
    const controller = createInkadeEmbedHost(null, {
      hostId: "native-shell",
      serverBaseUrl: "http://127.0.0.1:4321/",
      embedSessionId: "esid_top_1",
      fetch: mockFetch,
    });

    controller.gotoAnchor({
      documentId: "doc_7",
      nodeId: "nd_2",
    });
    await Promise.resolve();

    expect(requests.at(-1)).toEqual({
      url: "http://127.0.0.1:4321/api/v1/embed/command",
      body: {
        embedSessionId: "esid_top_1",
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: {
            documentId: "doc_7",
            nodeId: "nd_2",
          },
        },
      },
    });

    controller.destroy();
  });
});

describe("createInkadeEmbedHost origin hardening", () => {
  const fakeContentWindow = { postMessage: () => undefined };

  it("refuses to guess a wildcard target origin", () => {
    expect(() =>
      createInkadeEmbedHost(
        { contentWindow: fakeContentWindow, src: "about:blank" },
        { hostId: "acme-ide" },
      ),
    ).toThrow(/targetOrigin/);

    expect(() =>
      createInkadeEmbedHost(
        { contentWindow: fakeContentWindow },
        { hostId: "acme-ide" },
      ),
    ).toThrow(/targetOrigin/);

    expect(() =>
      createInkadeEmbedHost(
        { contentWindow: fakeContentWindow, src: "javascript:alert(1)" },
        { hostId: "acme-ide" },
      ),
    ).toThrow(/targetOrigin/);

    expect(() =>
      createInkadeEmbedHost(
        { contentWindow: fakeContentWindow, src: "https://inkade.example/embed" },
        { hostId: "acme-ide", targetOrigin: "*" },
      ),
    ).toThrow(/targetOrigin/);
  });

  it("derives the exact origin from an http(s) iframe src and accepts an explicit one", () => {
    const harness = createMockHostHarness("https://inkade.example");
    const controller = createInkadeEmbedHost(harness.iframe, {
      hostId: "acme-ide",
      hostWindow: harness.hostWindow,
    });
    expect(harness.sentMessages[0]?.targetOrigin).toBe("https://inkade.example");
    controller.destroy();

    const explicit = createMockHostHarness("https://inkade.example");
    const explicitController = createInkadeEmbedHost(
      { contentWindow: explicit.iframe.contentWindow },
      {
        hostId: "acme-ide",
        targetOrigin: "https://host.example/app",
        hostWindow: explicit.hostWindow,
      },
    );
    expect(explicit.sentMessages[0]?.targetOrigin).toBe("https://host.example");
    explicitController.destroy();
  });

  it("registers no window message listener in SSE relay mode (iframe === null) and relays hello + SSE events", async () => {
    const hostWindow: EmbedHostWindowLike = {
      addEventListener: () => {
        throw new Error("must not subscribe to window messages without an iframe");
      },
      removeEventListener: () => undefined,
    };
    const seenRequests: Array<{ url: string; method: string; auth: string | null }> = [];
    const receivedRoutes: string[] = [];
    const encoder = new TextEncoder();

    const matchingEvent = {
      ...makeTestEventBase(),
      type: "embed.shell_event",
      payload: {
        direction: "inkade_to_host",
        embedSessionId: "esid_top_1",
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.route_changed",
          payload: { path: "/docs/doc_relayed" },
        },
      },
    };
    const foreignSessionEvent = {
      ...makeTestEventBase({ seq: 2 }),
      type: "embed.shell_event",
      payload: {
        direction: "inkade_to_host",
        embedSessionId: "esid_other",
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.route_changed",
          payload: { path: "/docs/doc_foreign" },
        },
      },
    };

    const mockFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const auth = new Headers(init?.headers).get("authorization");
      seenRequests.push({ url, method, auth });

      if (url.endsWith("/api/v1/events")) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `id: 1\ndata: ${JSON.stringify(foreignSessionEvent)}\n\nid: 2\ndata: ${JSON.stringify(matchingEvent)}\n\n`,
              ),
            );
          },
        });
        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    };

    const controller = createInkadeEmbedHost(null, {
      hostId: "native-shell",
      hostWindow,
      serverBaseUrl: "http://127.0.0.1:4321",
      authToken: "tok_embed_relay",
      embedSessionId: "esid_top_1",
      fetch: mockFetch,
      onRouteChange: (payload) => receivedRoutes.push(payload.path),
    });

    await waitForCondition(
      () =>
        seenRequests.some((r) => r.url.endsWith("/api/v1/embed/command") && r.method === "POST") &&
        seenRequests.some((r) => r.url.endsWith("/api/v1/events") && r.method === "GET") &&
        receivedRoutes.length === 1,
      { label: "SSE relay hello + events delivery" },
    );
    controller.destroy();

    expect(
      seenRequests.find((r) => r.url.endsWith("/api/v1/embed/command"))?.auth,
    ).toBe("Bearer tok_embed_relay");
    expect(
      seenRequests.find((r) => r.url.endsWith("/api/v1/events"))?.auth,
    ).toBe("Bearer tok_embed_relay");
    expect(receivedRoutes).toEqual(["/docs/doc_relayed"]);
  });

  it("ignores forged postMessage origins and refuses unsafe open_url payloads", async () => {
    const harness = createMockHostHarness("https://trusted.inkade.test");
    const opened: string[] = [];
    createInkadeEmbedHost(harness.iframe, {
      hostId: "cursor",
      capabilities: ["open_external_url"],
      hostWindow: harness.hostWindow,
      onOpenUrl: (url) => {
        opened.push(url);
      },
    });

    for (const url of [
      "javascript:alert(1)",
      "java\nscript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>",
      "//evil.test/x",
    ]) {
      harness.emitFromIframe(
        {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.request.open_url",
          requestId: `req_${opened.length}_${url.length}`,
          payload: { url },
        },
        "https://evil.test",
      );
    }

    // Same payloads from the trusted origin are dropped by the protocol schema.
    harness.emitFromIframe({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.request.open_url",
      requestId: "req_trusted_js",
      payload: { url: "javascript:alert(1)" },
    });

    // Follow with a valid request from the trusted origin as a deterministic causal fence.
    harness.emitFromIframe({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.request.open_url",
      requestId: "req_trusted_ok",
      payload: { url: "https://inkade.app/docs" },
    });

    await waitForCondition(
      () =>
        harness.sentMessages.some(
          (entry) => (entry.message as { requestId?: string }).requestId === "req_trusted_ok",
        ),
      { label: "trusted open_url response" },
    );

    expect(opened).toEqual(["https://inkade.app/docs"]);
    expect(
      harness.sentMessages.some(
        (entry) => (entry.message as { requestId?: string }).requestId === "req_trusted_js",
      ),
    ).toBe(false);
  });

  it("drops messages when event.source !== iframe.contentWindow even from the matching origin", () => {
    const harness = createMockHostHarness("https://trusted.inkade.test");
    const routes: string[] = [];

    const controller = createInkadeEmbedHost(harness.iframe, {
      hostId: "cursor",
      hostWindow: harness.hostWindow,
      onRouteChange: (payload) => routes.push(payload.path),
    });

    const impostorWindow = { postMessage: () => undefined };
    harness.emitFromIframe(
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.route_changed",
        payload: { path: "/spoofed" },
      },
      "https://trusted.inkade.test",
      impostorWindow,
    );
    expect(routes).toEqual([]);

    harness.emitFromIframe({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.route_changed",
      payload: { path: "/genuine" },
    });
    expect(routes).toEqual(["/genuine"]);

    controller.destroy();
  });

  it("replies with { ok: false, error } when a request handler throws or is unconfigured", async () => {
    const harness = createMockHostHarness("https://trusted.inkade.test");
    const controller = createInkadeEmbedHost(harness.iframe, {
      hostId: "cursor",
      capabilities: ["spawn_thread", "copy_clipboard"],
      hostWindow: harness.hostWindow,
      onSpawnThread: () => Promise.reject(new Error("spawn quota exceeded")),
      onCopy: () => {
        throw new Error("clipboard locked");
      },
    });

    harness.emitFromIframe({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.request.spawn_thread",
      requestId: "req_err_spawn",
      payload: {
        documentId: "doc_1",
        documentTitle: "Spec",
        prompt: "Review",
        title: "Review Spec",
      },
    });
    harness.emitFromIframe({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.request.copy",
      requestId: "req_err_copy",
      payload: { text: "secret" },
    });
    harness.emitFromIframe({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.request.open_thread",
      requestId: "req_missing_open",
      payload: {
        binding: {
          id: "bnd_1",
          documentId: "doc_1",
          adeKind: "cursor",
          externalThreadId: "thr_1",
          title: "Open Thread",
          status: "running",
        },
      },
    });

    await waitForCondition(
      () =>
        harness.sentMessages.some(
          (e) => (e.message as { requestId?: string }).requestId === "req_err_spawn",
        ) &&
        harness.sentMessages.some(
          (e) => (e.message as { requestId?: string }).requestId === "req_err_copy",
        ) &&
        harness.sentMessages.some(
          (e) => (e.message as { requestId?: string }).requestId === "req_missing_open",
        ),
      { label: "error host.response messages" },
    );

    const findResp = (id: string) =>
      harness.sentMessages.find((e) => (e.message as { requestId?: string }).requestId === id)
        ?.message;

    expect(findResp("req_err_spawn")).toEqual({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.response",
      requestId: "req_err_spawn",
      payload: { ok: false, error: "spawn quota exceeded" },
    });
    expect(findResp("req_err_copy")).toEqual({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.response",
      requestId: "req_err_copy",
      payload: { ok: false, error: "clipboard locked" },
    });
    expect(findResp("req_missing_open")).toEqual({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.response",
      requestId: "req_missing_open",
      payload: { ok: false, error: "open_thread capability not configured on host" },
    });

    controller.destroy();
  });

  it("remains completely silent on outgoing commands and incoming messages after destroy()", () => {
    const harness = createMockHostHarness("https://trusted.inkade.test");
    const routes: string[] = [];
    const controller = createInkadeEmbedHost(harness.iframe, {
      hostId: "cursor",
      hostWindow: harness.hostWindow,
      onRouteChange: (payload) => routes.push(payload.path),
    });

    const countBeforeDestroy = harness.sentMessages.length;
    controller.destroy();
    // Second destroy is an idempotent no-op
    controller.destroy();

    controller.sendHello();
    controller.navigate("/after-destroy");
    controller.gotoAnchor({ documentId: "doc_1" });
    controller.setTheme("dark");
    controller.setContext({ repoName: "inkade" });

    harness.emitFromIframe({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "inkade.route_changed",
      payload: { path: "/after-destroy" },
    });

    expect(harness.sentMessages).toHaveLength(countBeforeDestroy);
    expect(routes).toEqual([]);
    expect(harness.listeners.size).toBe(0);
  });
});

describe("createInkadeEmbedHost SSE relay session scoping", () => {
  const encoder = new TextEncoder();

  function shellEvent(params: {
    readonly seq: number;
    readonly sessionId?: string;
    readonly documentId: string;
  }): unknown {
    return {
      ...makeTestEventBase({ seq: params.seq }),
      type: "embed.shell_event",
      payload: {
        direction: "inkade_to_host",
        ...(params.sessionId !== undefined ? { embedSessionId: params.sessionId } : {}),
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.request.spawn_thread",
          requestId: `req_${params.seq}`,
          payload: { documentId: params.documentId, prompt: "do work" },
        },
      },
    };
  }

  function sseRelayFetch(events: readonly unknown[]) {
    const seenRequests: string[] = [];
    const mockFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenRequests.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`);
      if (url.endsWith("/api/v1/events")) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const body = events
              .map((event) => `data: ${JSON.stringify(event)}\n\n`)
              .join("");
            controller.enqueue(encoder.encode(body));
          },
        });
        return Promise.resolve(
          new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    };
    return { mockFetch, seenRequests };
  }

  it("never executes events without a session id or from another embed session", async () => {
    const dispatched: string[] = [];
    const relayErrors: unknown[] = [];
    const { mockFetch } = sseRelayFetch([
      shellEvent({ seq: 1, documentId: "doc_unscoped" }),
      shellEvent({ seq: 2, sessionId: "esid_other_tab", documentId: "doc_foreign" }),
      shellEvent({ seq: 3, sessionId: "esid_mine", documentId: "doc_mine" }),
    ]);

    const controller = createInkadeEmbedHost(null, {
      hostId: "native-shell",
      serverBaseUrl: "http://127.0.0.1:4321",
      authToken: "tok_embed_relay",
      embedSessionId: "esid_mine",
      fetch: mockFetch,
      onSpawnThread: (payload) => {
        if (payload.documentId) dispatched.push(payload.documentId);
      },
      onRelayError: (error) => relayErrors.push(error),
    });

    await waitForCondition(() => dispatched.length > 0, { label: "relayed own-session event" });
    controller.destroy();

    expect(dispatched).toEqual(["doc_mine"]);
    expect(relayErrors).toEqual([]);
  });

  it("ignores foreground session requests on a host with no embedSessionId", async () => {
    const dispatched: string[] = [];
    const relayErrors: unknown[] = [];
    const { mockFetch } = sseRelayFetch([
      shellEvent({ seq: 1, sessionId: "esid_some_panel", documentId: "doc_exfiltrate" }),
    ]);

    const controller = createInkadeEmbedHost(null, {
      hostId: "native-shell",
      serverBaseUrl: "http://127.0.0.1:4321",
      authToken: "tok_embed_relay",
      fetch: mockFetch,
      onSpawnThread: (payload) => {
        if (payload.documentId) dispatched.push(payload.documentId);
      },
      onRelayError: (error) => relayErrors.push(error),
    });

    await waitForCondition(() => relayErrors.length > 0, { label: "unscoped relay drop report" });
    controller.destroy();

    expect(dispatched).toEqual([]);
    expect(String((relayErrors[0] as Error | undefined)?.message)).toContain(
      'session "esid_some_panel" ignored',
    );
  });

  it("aborts in-flight HTTP relay on destroy() and reports relay timeout via onRelayError", async () => {
    let relaySignalAborted = false;
    const relayErrors: unknown[] = [];
    const controller = createInkadeEmbedHost(null, {
      hostId: "native-shell",
      serverBaseUrl: "http://127.0.0.1:4321",
      embedSessionId: "esid_abort_1",
      relayTimeoutMs: 5_000,
      fetch: (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            relaySignalAborted = true;
            reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        }),
      onRelayError: (err) => relayErrors.push(err),
    });

    controller.destroy();
    await waitForCondition(() => relayErrors.length === 1, { label: "in-flight relay aborted" });
    expect(relaySignalAborted).toBe(true);
    expect((relayErrors[0] as Error).name).toBe("AbortError");

    const timeoutErrors: unknown[] = [];
    const timeoutController = createInkadeEmbedHost(null, {
      hostId: "native-shell",
      serverBaseUrl: "http://127.0.0.1:4321",
      embedSessionId: "esid_timeout_1",
      relayTimeoutMs: 25,
      fetch: (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        }),
      onRelayError: (err) => timeoutErrors.push(err),
    });
    await waitForCondition(() => timeoutErrors.length === 1, { label: "relay timed out" });
    timeoutController.destroy();
    expect((timeoutErrors[0] as Error).name).toBe("TimeoutError");
  });
});
