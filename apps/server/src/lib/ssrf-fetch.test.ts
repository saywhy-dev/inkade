import { EventEmitter } from "node:events";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { describe, expect, test } from "bun:test";
import {
  applySafeFetchTransport,
  assertNoCloudMetadataAddress,
  cleanIpLiteral,
  createPinnedFetchForTransport,
  createSafeFetchTransport,
  DEFAULT_SAFE_FETCH_TIMEOUT_MS,
  hasCustomFetchTransport,
  isPrivateOrReservedIp,
  pinnedNodeFetch,
  readBytesWithLimit,
  safeFetchExternal,
} from "./ssrf-fetch.ts";
import { expectInkadeError } from "../test/harness.ts";

describe("ssrf-fetch: safeFetchExternal redirect guards & readBytesWithLimit streaming cap", () => {
  const publicDns = (hostname: string): Promise<readonly string[]> => {
    if (hostname === "public.example" || hostname === "cdn.example") {
      return Promise.resolve(["93.184.216.34"]);
    }
    if (hostname === "rebind-loopback.example") {
      return Promise.resolve(["127.0.0.1"]);
    }
    if (hostname === "rebind-metadata.example") {
      return Promise.resolve(["169.254.169.254"]);
    }
    return Promise.resolve(["93.184.216.34"]);
  };

  test("blocks 302 redirect from public URL to http://127.0.0.1/ and cloud metadata targets", async () => {
    const fetchCalls: string[] = [];
    const fakeFetch = (url: string | URL): Promise<Response> => {
      const urlStr = typeof url === "string" ? url : url.toString();
      fetchCalls.push(urlStr);
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1/admin" },
        }),
      );
    };

    await expectInkadeError(
      safeFetchExternal("https://public.example/start", {
        resolveDns: publicDns,
        fetchFn: fakeFetch,
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    expect(fetchCalls).toEqual(["https://public.example/start"]);

    // Redirect to DNS hostname resolving to cloud metadata 169.254.169.254 is also blocked before fetch
    const metaCalls: string[] = [];
    await expectInkadeError(
      safeFetchExternal("https://public.example/meta", {
        resolveDns: publicDns,
        fetchFn: (url) => {
          metaCalls.push(String(url));
          return Promise.resolve(
            new Response(null, {
              status: 302,
              headers: { location: "http://rebind-metadata.example/latest/meta-data" },
            }),
          );
        },
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    expect(metaCalls).toEqual(["https://public.example/meta"]);
  });

  test("rejects redirect missing Location header and redirect loops exceeding maxRedirects", async () => {
    // Missing Location header
    await expectInkadeError(
      safeFetchExternal("https://public.example/no-loc", {
        resolveDns: publicDns,
        fetchFn: () => Promise.resolve(new Response(null, { status: 302 })),
      }),
      { status: 400, code: "VALIDATION_ERROR", messageIncludes: "Location" },
    );

    // Exceeding maxRedirects
    let hops = 0;
    await expectInkadeError(
      safeFetchExternal("https://public.example/hop-0", {
        resolveDns: publicDns,
        maxRedirects: 2,
        fetchFn: () => {
          hops += 1;
          return Promise.resolve(
            new Response(null, {
              status: 302,
              headers: { location: `https://cdn.example/hop-${hops}` },
            }),
          );
        },
      }),
      { status: 400, code: "VALIDATION_ERROR", messageIncludes: "Too many redirects" },
    );
    expect(hops).toBe(3);

    // Valid public redirect within maxRedirects resolves to finalUrl
    const ok = await safeFetchExternal("https://public.example/go", {
      resolveDns: publicDns,
      maxRedirects: 3,
      fetchFn: (url) => {
        if (String(url) === "https://public.example/go") {
          return Promise.resolve(
            new Response(null, {
              status: 302,
              headers: { location: "https://cdn.example/final.txt" },
            }),
          );
        }
        return Promise.resolve(new Response("ok-body", { status: 200 }));
      },
    });
    expect(ok.finalUrl).toBe("https://cdn.example/final.txt");
    expect(await ok.response.text()).toBe("ok-body");
  });

  test("readBytesWithLimit aborts chunked streams exceeding maxBytes and rejects oversized Content-Length", async () => {
    // 1. Declared Content-Length exceeding maxBytes fails immediately
    const oversizedHeaderRes = new Response("small", {
      status: 200,
      headers: { "content-length": "2048" },
    });
    await expectInkadeError(readBytesWithLimit(oversizedHeaderRes, 1024), {
      status: 400,
      code: "VALIDATION_ERROR",
      messageIncludes: "1024",
    });

    // 2. Chunked stream (no Content-Length) exceeding maxBytes cancels the reader and throws VALIDATION_ERROR
    let streamCancelled = false;
    let pulledChunks = 0;
    const chunkedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulledChunks += 1;
        if (pulledChunks <= 10) {
          controller.enqueue(new Uint8Array(64).fill(65));
        } else {
          controller.close();
        }
      },
      cancel() {
        streamCancelled = true;
      },
    });
    const chunkedRes = new Response(chunkedStream, { status: 200 });
    await expectInkadeError(readBytesWithLimit(chunkedRes, 150), {
      status: 400,
      code: "VALIDATION_ERROR",
      messageIncludes: "150",
    });
    expect(streamCancelled).toBe(true);
    expect(pulledChunks).toBeLessThan(10);

    // 3. Multi-chunk stream within exact limit concatenates cleanly
    const exactStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("hello "));
        controller.enqueue(new TextEncoder().encode("world"));
        controller.close();
      },
    });
    const bytes = await readBytesWithLimit(new Response(exactStream), 11);
    expect(new TextDecoder().decode(bytes)).toBe("hello world");

    // 4. Exact Content-Length === maxBytes succeeds (boundary > vs >=)
    const exactHeaderRes = new Response("12345", {
      status: 200,
      headers: { "content-length": "5" },
    });
    expect(new TextDecoder().decode(await readBytesWithLimit(exactHeaderRes, 5))).toBe("12345");

    // 5. Fallback arrayBuffer() path (body === null) enforces exact maxBytes boundary
    const makeNullBodyResponse = (size: number): Response =>
      ({
        headers: new Headers(),
        body: null,
        arrayBuffer: () => Promise.resolve(new Uint8Array(size).fill(0x41).buffer),
      }) as unknown as Response;

    expect((await readBytesWithLimit(makeNullBodyResponse(5), 5)).byteLength).toBe(5);
    await expectInkadeError(readBytesWithLimit(makeNullBodyResponse(6), 5), {
      status: 400,
      code: "VALIDATION_ERROR",
    });
  });

  test("SafeFetchTransport overrides preserve unset fields and createPinnedFetchForTransport enforces allowPrivateLoopback SSRF invariants", async () => {
    // 1. Transport creation & selective override semantics
    const defaultTransport = createSafeFetchTransport();
    expect(hasCustomFetchTransport(defaultTransport)).toBe(false);
    expect(defaultTransport.allowLocalForTest).toBe(false);

    applySafeFetchTransport(defaultTransport, { allowLocalForTest: true });
    expect(defaultTransport.allowLocalForTest).toBe(true);
    expect(hasCustomFetchTransport(defaultTransport)).toBe(false);

    // Omitting allowLocalForTest keeps the existing flag intact
    applySafeFetchTransport(defaultTransport, {});
    expect(defaultTransport.allowLocalForTest).toBe(true);

    // When allowLocalForTest is true (without custom fetchFn), createPinnedFetchForTransport returns transport.fetchFn directly
    expect(createPinnedFetchForTransport(defaultTransport)).toBe(defaultTransport.fetchFn);

    // When custom fetchFn is supplied (with allowLocalForTest: false), returns transport.fetchFn directly
    const customFetch = () => Promise.resolve(new Response("custom"));
    const customTransport = createSafeFetchTransport({ fetchFn: customFetch });
    expect(hasCustomFetchTransport(customTransport)).toBe(true);
    expect(createPinnedFetchForTransport(customTransport)).toBe(customFetch);

    // 2. Live local server verifying allowPrivateLoopback allows loopback while blocking metadata/NAT64/internal & redirects
    let lastContentType = "";
    let lastMethod = "";
    const binaryPayload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0xab]);
    const srv = http.createServer((req, res) => {
      lastMethod = req.method ?? "";
      lastContentType = String(req.headers["content-type"] ?? "");
      if (req.url === "/redirect") {
        res.writeHead(302, { location: "http://127.0.0.1/next" });
        res.end();
        return;
      }
      if (req.url === "/no-content") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.url === "/binary") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(Buffer.from(binaryPayload));
        return;
      }
      if (req.method === "HEAD") {
        res.writeHead(200, { "x-head": "1" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("loopback-ok");
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));

    try {
      const port = (srv.address() as { port: number }).port;
      const dnsMap: Record<string, readonly string[]> = {
        localhost: ["127.0.0.1"],
        "localhost.localdomain": ["127.0.0.1"],
        "empty.example": [],
        "meta-dns.example": ["169.254.169.254"],
        "nat64-local.example": ["64:ff9b:1::1"],
        "nat64-wellknown.example": ["64:ff9b::169.254.169.254"],
        "mapped-meta.example": ["::ffff:169.254.169.254"],
      };
      const liveTransport = createSafeFetchTransport({
        resolveDns: (host) => Promise.resolve(dnsMap[host] ?? ["127.0.0.1"]),
      });
      const pinnedLoopback = createPinnedFetchForTransport(liveTransport, {
        allowPrivateLoopback: true,
      });

      // Loopback IP, localhost, and localhost.localdomain succeed on 200
      const okIp = await pinnedLoopback(`http://127.0.0.1:${port}/ok`);
      expect(okIp.status).toBe(200);
      expect(await okIp.text()).toBe("loopback-ok");

      const okLocalhost = await pinnedLoopback(`http://localhost:${port}/ok`);
      expect(okLocalhost.status).toBe(200);

      const okLocaldomain = await pinnedLoopback(`http://localhost.localdomain:${port}/ok`);
      expect(okLocaldomain.status).toBe(200);

      // Default rejectRedirects=true rejects 302 with FORBIDDEN
      await expectInkadeError(pinnedLoopback(`http://127.0.0.1:${port}/redirect`), {
        status: 403,
        code: "FORBIDDEN",
        messageIncludes: "Redirect",
      });

      // Explicit rejectRedirects=false returns the 302 response
      const pinnedAllowRedirect = createPinnedFetchForTransport(liveTransport, {
        allowPrivateLoopback: true,
        rejectRedirects: false,
      });
      const redirRes = await pinnedAllowRedirect(`http://127.0.0.1:${port}/redirect`);
      expect(redirRes.status).toBe(302);

      // Cloud metadata hostnames, .internal, link-local, mapped metadata, and NAT64 stay blocked
      for (const blockedUrl of [
        `http://metadata:${port}/`,
        `http://instance-data:${port}/`,
        `http://0.0.0.0:${port}/`,
        `http://service.internal:${port}/`,
        `http://169.254.169.254:${port}/latest/meta-data`,
        `http://[::ffff:169.254.169.254]:${port}/`,
        `http://[64:ff9b::169.254.169.254]:${port}/`,
        `http://[64:ff9b:1::1]:${port}/`,
        `http://meta-dns.example:${port}/`,
        `http://nat64-local.example:${port}/`,
        `http://nat64-wellknown.example:${port}/`,
        `http://mapped-meta.example:${port}/`,
      ]) {
        await expectInkadeError(pinnedLoopback(blockedUrl), {
          status: 403,
          code: "FORBIDDEN",
        });
      }

      // Non-mapped IPv6 loopback (::1) is NOT classified as cloud metadata
      const ipv6Srv = http.createServer((_req, res) => {
        res.writeHead(200);
        res.end("v6-ok");
      });
      await new Promise<void>((resolve) => ipv6Srv.listen(0, "::1", resolve));
      try {
        const v6Port = (ipv6Srv.address() as { port: number }).port;
        const v6Res = await pinnedLoopback(`http://[::1]:${v6Port}/`);
        expect(v6Res.status).toBe(200);
        expect(await v6Res.text()).toBe("v6-ok");
      } finally {
        ipv6Srv.close();
      }

      // Empty DNS response throws VALIDATION_ERROR
      await expectInkadeError(pinnedLoopback(`http://empty.example:${port}/`), {
        status: 400,
        code: "VALIDATION_ERROR",
        messageIncludes: "no addresses",
      });

      // pinnedNodeFetch: invalid pinned IP throws VALIDATION_ERROR
      await expectInkadeError(
        pinnedNodeFetch(new URL(`http://example.com:${port}/`), ["not-an-ip"]),
        { status: 400, code: "VALIDATION_ERROR" },
      );

      // pinnedNodeFetch: preserves explicit Content-Type and infers Content-Type when absent
      await pinnedNodeFetch(new URL(`http://127.0.0.1:${port}/post`), ["127.0.0.1"], {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: new Blob(['{"ok":true}'], { type: "text/plain" }),
      });
      expect(lastContentType).toBe("application/json");

      await pinnedNodeFetch(new URL(`http://127.0.0.1:${port}/post`), ["127.0.0.1"], {
        method: "POST",
        body: new URLSearchParams({ ping: "1" }),
      });
      expect(lastContentType.toLowerCase()).toContain("application/x-www-form-urlencoded");

      // pinnedNodeFetch: handles 204 null-body GET and HEAD 200 cleanly
      const res204 = await pinnedNodeFetch(
        new URL(`http://127.0.0.1:${port}/no-content`),
        ["127.0.0.1"],
      );
      expect(res204.status).toBe(204);
      expect(res204.body).toBeNull();

      const resHead = await pinnedNodeFetch(
        new URL(`http://127.0.0.1:${port}/ok`),
        ["127.0.0.1"],
        { method: "HEAD" },
      );
      expect(resHead.status).toBe(200);
      expect(lastMethod).toBe("HEAD");
      expect(resHead.body).toBeNull();

      // pinnedNodeFetch: preserves exact non-UTF8 binary bytes without text encoding corruption
      const binRes = await pinnedNodeFetch(
        new URL(`http://127.0.0.1:${port}/binary`),
        ["127.0.0.1"],
      );
      expect(new Uint8Array(await binRes.arrayBuffer())).toEqual(binaryPayload);
    } finally {
      srv.close();
    }

    // 3. Transport-boundary contract for pinnedNodeFetch & safeFetchExternal:
    //    default ports (80/443), RFC 6066 SNI (domains only, never IP literals),
    //    dual-stack family filtering in pinned lookup, and safeFetchExternal pinning without custom fetchFn.
    interface CapturedNodeRequest {
      readonly protocol: "http" | "https";
      readonly options: http.RequestOptions & { readonly servername?: string };
      readonly writes: unknown[];
    }
    const captured: CapturedNodeRequest[] = [];

    const makeFakeRequest =
      (protocol: "http" | "https") =>
      (
        options: http.RequestOptions & { readonly servername?: string },
        cb?: (res: http.IncomingMessage) => void,
      ): http.ClientRequest => {
        const entry: CapturedNodeRequest = { protocol, options, writes: [] };
        captured.push(entry);
        const req = new EventEmitter() as unknown as http.ClientRequest;
        req.write = (chunk: unknown) => {
          entry.writes.push(chunk);
          return true;
        };
        req.destroy = () => req;
        req.end = () => {
          queueMicrotask(() => {
            const res = new EventEmitter() as unknown as http.IncomingMessage;
            res.statusCode = 200;
            res.statusMessage = "OK";
            res.headers = { "content-type": "text/plain", "x-omit": undefined };
            res.resume = () => res;
            res.destroy = () => res;
            cb?.(res);
            queueMicrotask(() => {
              res.emit("data", Buffer.from("pinned-transport-ok"));
              res.emit("end");
            });
          });
          return req;
        };
        return req;
      };

    const origHttpRequest = http.request;
    const origHttpsRequest = https.request;
    (http as { request: unknown }).request = makeFakeRequest("http");
    (https as { request: unknown }).request = makeFakeRequest("https");

    try {
      // 3a. HTTPS domain name with dual-stack pinned IPs: port 443, SNI set, family 4/6 lookup filtering
      const dualRes = await pinnedNodeFetch(
        new URL("https://dual-stack.example/feed"),
        ["93.184.216.34", "2606:4700:4700::1111"],
      );
      expect(await dualRes.text()).toBe("pinned-transport-ok");
      expect(dualRes.headers.get("content-type")).toBe("text/plain");
      expect(dualRes.headers.has("x-omit")).toBe(false);
      const dualCap = captured.at(-1)!;
      expect(dualCap.protocol).toBe("https");
      expect(dualCap.options.port).toBe(443);
      expect(dualCap.options.servername).toBe("dual-stack.example");
      expect(dualCap.options.agent).toBe(false);

      const lookupFn = dualCap.options.lookup as unknown as (
        host: string,
        opts: { readonly family?: number; readonly all?: boolean } | number | undefined,
        cb: (err: Error | null, addr: unknown, family?: number) => void,
      ) => void;

      const invokeLookup = (
        opts: { readonly family?: number; readonly all?: boolean } | number | undefined,
      ) => {
        let out: { readonly addr: unknown; readonly family: number | undefined } | null = null;
        lookupFn("dual-stack.example", opts, (_err, addr, family) => {
          out = { addr, family };
        });
        return out as { readonly addr: unknown; readonly family: number | undefined } | null;
      };

      expect(invokeLookup({ family: 4 })).toEqual({ addr: "93.184.216.34", family: 4 });
      expect(invokeLookup(4)).toEqual({ addr: "93.184.216.34", family: 4 });
      expect(invokeLookup({ family: 6 })).toEqual({ addr: "2606:4700:4700::1111", family: 6 });
      expect(invokeLookup({ family: 6, all: true })?.addr).toEqual([
        { address: "2606:4700:4700::1111", family: 6 },
      ]);

      // 3b. HTTPS IP literal: port 443, NO servername (RFC 6066)
      await pinnedNodeFetch(new URL("https://93.184.216.34/ip"), ["93.184.216.34"]);
      const ipCap = captured.at(-1)!;
      expect(ipCap.protocol).toBe("https");
      expect(ipCap.options.port).toBe(443);
      expect("servername" in ipCap.options).toBe(false);

      // 3c. HTTP domain name: default port 80, NO servername
      await pinnedNodeFetch(new URL("http://plain.example/page"), ["93.184.216.34"]);
      const httpCap = captured.at(-1)!;
      expect(httpCap.protocol).toBe("http");
      expect(httpCap.options.port).toBe(80);
      expect("servername" in httpCap.options).toBe(false);

      // 3d. safeFetchExternal with default SafeFetchTransport (no custom fetchFn) MUST route through pinnedNodeFetch
      const countBefore = captured.length;
      const pinnedTransport = createSafeFetchTransport({
        resolveDns: () => Promise.resolve(["93.184.216.34"]),
      });
      const safeRes = await safeFetchExternal("https://pinned-via-transport.example/rss", {
        transport: pinnedTransport,
      });
      expect(captured.length).toBe(countBefore + 1);
      expect(await safeRes.response.text()).toBe("pinned-transport-ok");

      // 3e. Empty body omits req.write; non-empty body writes payload; pinned wrapper handles string/URL and blocks invalid resolved IPs
      await pinnedNodeFetch(new URL("https://pinned-empty.example/post"), ["93.184.216.34"], {
        method: "POST",
        body: new Uint8Array(0),
      });
      expect(captured.at(-1)?.writes).toHaveLength(0);

      await pinnedNodeFetch(new URL("https://pinned-body.example/post"), ["93.184.216.34"], {
        method: "POST",
        body: "hi",
      });
      expect(captured.at(-1)?.writes).toHaveLength(1);

      const pinnedLoopbackFetch = createPinnedFetchForTransport(
        createSafeFetchTransport({ resolveDns: () => Promise.resolve(["127.0.0.1"]) }),
        { allowPrivateLoopback: true },
      );
      expect(await (await pinnedLoopbackFetch("http://localhost:11434/api/tags")).text()).toBe(
        "pinned-transport-ok",
      );
      expect(await (await pinnedLoopbackFetch(new URL("http://localhost:11434/api/tags"))).text()).toBe(
        "pinned-transport-ok",
      );

      const badDnsPinnedFetch = createPinnedFetchForTransport(
        createSafeFetchTransport({ resolveDns: () => Promise.resolve(["not-an-ip"]) }),
        { allowPrivateLoopback: true },
      );
      await expectInkadeError(badDnsPinnedFetch("http://local-bad-dns.test/api"), {
        code: "FORBIDDEN",
      });
    } finally {
      (http as { request: unknown }).request = origHttpRequest;
      (https as { request: unknown }).request = origHttpsRequest;
    }
  });

  test("enforces cleanIpLiteral zones, NAT64/invalid ranges in isPrivateOrReservedIp, and cloud metadata boundaries", async () => {
    expect(cleanIpLiteral(" [fe80::1%eth0] ")).toBe("fe80::1");
    expect(cleanIpLiteral("%eth0")).toBe("");
    expect(cleanIpLiteral("93.184.216.34")).toBe("93.184.216.34");

    expect(isPrivateOrReservedIp("")).toBe(true);
    expect(isPrivateOrReservedIp("not-an-ip")).toBe(true);
    expect(isPrivateOrReservedIp("64:ff9b::10.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("64:ff9b:1::93.184.216.34")).toBe(true);
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);

    await expectInkadeError(
      Promise.resolve().then(() => assertNoCloudMetadataAddress("")),
      { code: "FORBIDDEN" },
    );
    await expectInkadeError(
      Promise.resolve().then(() => assertNoCloudMetadataAddress("meta.internal")),
      { code: "FORBIDDEN" },
    );
    await expectInkadeError(
      Promise.resolve().then(() => assertNoCloudMetadataAddress("::ffff:169.254.169.254")),
      { code: "FORBIDDEN" },
    );
    await expectInkadeError(
      Promise.resolve().then(() => assertNoCloudMetadataAddress("64:ff9b::169.254.169.254")),
      { code: "FORBIDDEN" },
    );
    for (const blocked of [
      "[fd00:ec2::254]",
      "fd00:ec2::254",
      "fd00:ec2::1",
      "100.100.100.200",
      "metadata.google.internal.",
      "instance-data.",
      "metadata.azure.internal.",
      "metadata.",
      "foo.internal.",
    ]) {
      await expectInkadeError(
        Promise.resolve().then(() => assertNoCloudMetadataAddress(blocked)),
        { code: "FORBIDDEN" },
      );
    }
    for (const allowed of [
      "192.168.1.50",
      "10.0.0.8",
      "fd12:3456::1",
      "s3.internal.example.com",
    ]) {
      expect(() => assertNoCloudMetadataAddress(allowed)).not.toThrow();
    }

    const loopFetch = createPinnedFetchForTransport(
      createSafeFetchTransport({
        resolveDns: () => Promise.resolve(["127.0.0.1"]),
        fetchFn: () => Promise.resolve(new Response("ok")),
      }),
      { allowPrivateLoopback: true },
    );
    expect(await (await loopFetch(new URL("http://localhost:11434/api/tags"))).text()).toBe("ok");
  });
});

describe("ssrf-fetch: abort propagation through response bodies", () => {
  async function startHeadersThenStallServer(): Promise<{
    readonly url: URL;
    readonly close: () => Promise<void>;
  }> {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write(" ");
      // Intentionally never end the response: only a client abort may release this socket.
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("stalling test server did not bind a TCP port");
    }
    return {
      url: new URL(`http://127.0.0.1:${address.port}/stall`),
      close: () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections?.();
        }),
    };
  }

  test("pinnedNodeFetch keeps the abort listener alive and rejects a stalled body", async () => {
    const server = await startHeadersThenStallServer();
    try {
      const startedAt = Date.now();
      const response = await pinnedNodeFetch(server.url, ["127.0.0.1"], {
        signal: AbortSignal.timeout(180),
      });
      expect(response.status).toBe(200);

      const outcome = await Promise.race([
        readBytesWithLimit(response, 1024).then(
          () => ({ kind: "resolved" as const }),
          (err: unknown) => ({ kind: "rejected" as const, err }),
        ),
        Bun.sleep(1_500).then(() => ({ kind: "timeout" as const })),
      ]);
      expect(outcome.kind).toBe("rejected");
      if (outcome.kind !== "rejected") return;
      expect((outcome.err as Error).name).toBe("TimeoutError");
      expect(Date.now() - startedAt).toBeLessThan(1_200);
    } finally {
      await server.close();
    }
  });

  test("readBytesWithLimit rejects immediately for an aborted signal and cancels the reader", async () => {
    const alreadyAborted = new AbortController();
    alreadyAborted.abort(new DOMException("already aborted", "AbortError"));
    let alreadyAbortedError: unknown;
    try {
      await readBytesWithLimit(new Response("abc"), 1024, { signal: alreadyAborted.signal });
    } catch (err) {
      alreadyAbortedError = err;
    }
    expect((alreadyAbortedError as Error | undefined)?.name).toBe("AbortError");

    let cancelled = false;
    const stalled = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => {
          // Never resolve: keep the consumer's read pending until abort.
        });
      },
      cancel() {
        cancelled = true;
      },
    });
    const controller = new AbortController();
    const reading = readBytesWithLimit(new Response(stalled), 1024, { signal: controller.signal });
    await Bun.sleep(20);
    controller.abort(new DOMException("client aborted", "AbortError"));
    let readingError: unknown;
    try {
      await reading;
    } catch (err) {
      readingError = err;
    }
    expect((readingError as Error | undefined)?.name).toBe("AbortError");
    expect(cancelled).toBe(true);
  });
});

describe("ssrf-fetch: abort teardown after headers", () => {
  test("pinnedNodeFetch closes the upstream TCP socket when a POST body read is aborted", async () => {
    let upstreamClosed = false;
    const server = net.createServer((socket) => {
      socket.on("close", () => {
        upstreamClosed = true;
      });
      socket.on("data", () => {
        socket.write("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\n");
        socket.write("data: first\n\n");
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("stalling net server did not bind a TCP port");
    }
    try {
      const controller = new AbortController();
      const response = await pinnedNodeFetch(
        new URL(`http://127.0.0.1:${address.port}/stall`),
        ["127.0.0.1"],
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: "abort teardown" }),
          signal: controller.signal,
        },
      );
      const reader = response.body?.getReader();
      expect(reader).toBeDefined();
      await reader!.read();
      controller.abort(new DOMException("client aborted", "AbortError"));
      await reader!.read().catch(() => undefined);

      const deadline = Date.now() + 2_000;
      while (!upstreamClosed && Date.now() < deadline) {
        await Bun.sleep(20);
      }
      expect(upstreamClosed).toBe(true);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      });
    }
  });

  test("safeFetchExternal enforces one total deadline across hanging DNS and slow multi-hop redirects", async () => {
    expect(DEFAULT_SAFE_FETCH_TIMEOUT_MS).toBe(15_000);

    // 1. Hanging DNS lookup must reject with TimeoutError within total timeoutMs.
    const dnsStarted = Date.now();
    const dnsErr = await safeFetchExternal("https://hung-dns.example/feed", {
      timeoutMs: 60,
      resolveDns: () => new Promise<readonly string[]>(() => {}),
    }).catch((e: unknown) => e);
    expect((dnsErr as Error)?.name).toBe("TimeoutError");
    expect(Date.now() - dnsStarted).toBeLessThan(800);

    // 2. Slow multi-hop redirects must share one total deadline instead of resetting per hop.
    let hops = 0;
    const redirStarted = Date.now();
    const redirErr = await safeFetchExternal("https://hop.example/0", {
      timeoutMs: 110,
      maxRedirects: 5,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: (_url, init) => {
        hops += 1;
        return new Promise<Response>((resolve, reject) => {
          const t = setTimeout(() => {
            resolve(
              new Response(null, {
                status: 302,
                headers: { location: `https://hop.example/${hops}` },
              }),
            );
          }, 55);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(t);
            reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        });
      },
    }).catch((e: unknown) => e);
    expect((redirErr as Error)?.name).toBe("TimeoutError");
    expect(hops).toBeLessThan(5);
    expect(Date.now() - redirStarted).toBeLessThan(800);

    // 3. Pre-aborted and in-flight caller AbortSignal propagate AbortError (never TimeoutError).
    const preAborted = new AbortController();
    preAborted.abort(new DOMException("caller stopped early", "AbortError"));
    let preAbortDnsCalls = 0;
    const preAbortErr = await safeFetchExternal("https://pre.example/a", {
      timeoutMs: 5_000,
      init: { signal: preAborted.signal },
      resolveDns: () => {
        preAbortDnsCalls += 1;
        return Promise.resolve(["93.184.216.34"]);
      },
    }).catch((e: unknown) => e);
    expect((preAbortErr as Error)?.name).toBe("AbortError");
    expect(preAbortDnsCalls).toBe(0);

    const inFlightAc = new AbortController();
    const inFlightPromise = safeFetchExternal("https://inflight.example/a", {
      timeoutMs: 5_000,
      init: { signal: inFlightAc.signal },
      resolveDns: () => new Promise<readonly string[]>(() => {}),
    }).catch((e: unknown) => e);
    await Bun.sleep(10);
    inFlightAc.abort(new DOMException("caller cancelled", "AbortError"));
    const inFlightErr = await inFlightPromise;
    expect((inFlightErr as Error)?.name).toBe("AbortError");

    // 4. DNS rejection semantics: generic errors map to VALIDATION_ERROR; AbortError/TimeoutError pass through.
    await expectInkadeError(
      safeFetchExternal("https://nxdomain.example/a", {
        resolveDns: () => Promise.reject(new Error("ENOTFOUND")),
      }),
      { status: 400, code: "VALIDATION_ERROR", messageIncludes: "ENOTFOUND" },
    );
    const dnsAbortErr = await safeFetchExternal("https://dns-abort.example/a", {
      resolveDns: () => Promise.reject(new DOMException("dns aborted", "AbortError")),
    }).catch((e: unknown) => e);
    expect((dnsAbortErr as Error)?.name).toBe("AbortError");
    const dnsTimeoutErr = await safeFetchExternal("https://dns-timeout.example/a", {
      resolveDns: () => Promise.reject(new DOMException("dns timed out", "TimeoutError")),
    }).catch((e: unknown) => e);
    expect((dnsTimeoutErr as Error)?.name).toBe("TimeoutError");

    // 5. timeoutMs: 0 disables timer creation and completion clears active deadline timers.
    const clearedTimers: unknown[] = [];
    const origClearTimeout = globalThis.clearTimeout;
    const origSetTimeout = globalThis.setTimeout;
    let scheduledForDisabled = 0;
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 0) scheduledForDisabled += 1;
      return origSetTimeout(fn, ms, ...(args as []));
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
      clearedTimers.push(id);
      return origClearTimeout(id);
    }) as typeof clearTimeout;
    try {
      const noTimerRes = await safeFetchExternal("https://ok.example/no-timer", {
        timeoutMs: 0,
        resolveDns: () => Promise.resolve(["93.184.216.34"]),
        fetchFn: () => Promise.resolve(new Response("ok", { status: 200 })),
      });
      await readBytesWithLimit(noTimerRes.response, 1024);
      expect(scheduledForDisabled).toBe(0);

      const clearedBefore = clearedTimers.length;
      const timedRes = await safeFetchExternal("https://ok.example/with-timer", {
        timeoutMs: 5_000,
        resolveDns: () => Promise.resolve(["93.184.216.34"]),
        fetchFn: () => Promise.resolve(new Response("ok", { status: 200 })),
      });
      await readBytesWithLimit(timedRes.response, 1024);
      expect(clearedTimers.length).toBeGreaterThan(clearedBefore);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  });
});
