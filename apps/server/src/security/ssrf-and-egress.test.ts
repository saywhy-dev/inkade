import http from "node:http";
import { describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  createPinnedFetchForTransport,
  createSafeFetchTransport,
  pinnedNodeFetch,
  safeFetchExternal,
  type DnsResolver,
  type FetchFn,
} from "../lib/ssrf-fetch.ts";
import {
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "../test/harness.ts";

registerAutoCleanup();

describe("Security: SSRF protection & external egress pinning", () => {
  test("pinned-IP SSRF fetch preserves Host, resolves DNS once per hop, and blocks redirect/AI rebinding", async () => {
    // 1. Live socket pinning: pinnedNodeFetch connects to pinned IP while preserving Host header
    let observedHost = "";
    let observedPath = "";
    const srv = http.createServer((req, res) => {
      observedHost = req.headers.host ?? "";
      observedPath = req.url ?? "";
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("pinned-ok");
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    try {
      const addr = srv.address() as { port: number };
      const res = await pinnedNodeFetch(
        new URL(`http://rebind-victim.example:${addr.port}/rss.xml?v=1`),
        ["127.0.0.1"],
      );
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("pinned-ok");
      expect(observedHost).toBe(`rebind-victim.example:${addr.port}`);
      expect(observedPath).toBe("/rss.xml?v=1");
    } finally {
      srv.close();
    }

    // 2. safeFetchExternal calls resolveDns ONCE per hop (eliminating TOCTOU) and re-pins redirects
    let dnsCalls = 0;
    const result = await safeFetchExternal("https://public-rebind.example/start", {
      resolveDns: () => {
        dnsCalls += 1;
        if (dnsCalls === 1) return Promise.resolve(["93.184.216.34"]);
        // If anything re-queried DNS on the same hop, it would get loopback!
        return Promise.resolve(["127.0.0.1"]);
      },
      fetchFn: () => Promise.resolve(new Response("ok", { status: 200 })),
    });
    expect(dnsCalls).toBe(1);
    expect(await result.response.text()).toBe("ok");

    // 3. Redirect hop re-resolves and blocks when hop 2 resolves to private IP
    let redirectDnsCalls = 0;
    await expectInkadeError(
      safeFetchExternal("https://hop1.example/feed", {
        resolveDns: (host) => {
          redirectDnsCalls += 1;
          if (host === "hop1.example") return Promise.resolve(["93.184.216.34"]);
          return Promise.resolve(["169.254.169.254"]);
        },
        fetchFn: () =>
          Promise.resolve(
            new Response(null, {
              status: 302,
              headers: { location: "http://hop2.example/metadata" },
            }),
          ),
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    expect(redirectDnsCalls).toBe(2);

    // 4. createPinnedFetchForTransport blocks DNS rebinding & redirects on live AI transport
    const liveTransport = createSafeFetchTransport({
      resolveDns: () => Promise.resolve(["127.0.0.1"]),
    });
    const pinnedAiFetch = createPinnedFetchForTransport(liveTransport);
    await expectInkadeError(pinnedAiFetch("https://rebind-ai.example/v1/chat/completions"), {
      status: 403,
      code: "FORBIDDEN",
    });
  });

  test("IngestService.updateFeed enforces URL SSRF validation and syncAllEnabledFeeds isolates per-feed failures", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sec-rss-" });
    const adminSdk = createInkadeClient({ baseUrl });
    const adminPrincipal = makeOwnerPrincipal({ userId: "usr_local_owner" });

    instance.services.ingest.setTestTransport({
      resolveDns: (host) => {
        if (host.includes("private")) return Promise.resolve(["127.0.0.1"]);
        return Promise.resolve(["93.184.216.34"]);
      },
      fetchFn: (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("unreachable.example")) {
          return Promise.resolve(new Response("Upstream error", { status: 503 }));
        }
        if (url.includes("malformed.example")) {
          return Promise.resolve(
            new Response("<not-a-valid-rss-xml><<<", {
              status: 200,
              headers: { "content-type": "application/xml" },
            }),
          );
        }
        return Promise.resolve(
          new Response(
            `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Valid Feed</title>
<item><title>Valid Article 1</title><link>https://valid.example/p1</link><description>Hello 1</description></item>
<item><title>Valid Article 2</title><link>https://valid.example/p2</link><description>Hello 2</description></item>
</channel></rss>`,
            { status: 200, headers: { "content-type": "application/rss+xml" } },
          ),
        );
      },
    });

    const unreachableFeed = await adminSdk.rssFeeds.create({
      url: "https://unreachable.example/feed.xml",
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
    });
    const malformedFeed = await adminSdk.rssFeeds.create({
      url: "https://malformed.example/feed.xml",
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
    });
    const validFeed = await adminSdk.rssFeeds.create({
      url: "https://valid.example/feed.xml",
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.inbox),
    });

    for (const badUrl of [
      "http://127.0.0.1:8080/internal",
      "http://169.254.169.254/latest/meta-data",
      "https://private-rebind.example/feed.xml",
      "file:///etc/passwd",
    ]) {
      await expectInkadeError(
        instance.services.ingest.updateFeed(adminPrincipal, validFeed.id, {
          url: badUrl,
        } as never),
        { status: 403, code: "FORBIDDEN" },
      );
    }

    const results = await adminSdk.rssFeeds.syncAll();
    expect(results).toHaveLength(3);

    const rUnreachable = results.find((r) => r.feed.id === unreachableFeed.id);
    const rMalformed = results.find((r) => r.feed.id === malformedFeed.id);
    const rValid = results.find((r) => r.feed.id === validFeed.id);

    expect(rUnreachable).toBeDefined();
    expect(rUnreachable!.createdCount).toBe(0);
    expect(rUnreachable!.feed.lastError).toContain("HTTP 503");
    expect(Number.isNaN(Date.parse(rUnreachable!.feed.lastFetchedAt ?? ""))).toBe(false);

    expect(rMalformed).toBeDefined();
    expect(rMalformed!.createdCount).toBe(0);
    expect(typeof rMalformed!.feed.lastError).toBe("string");
    expect(rMalformed!.feed.lastError!.length).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(rMalformed!.feed.lastFetchedAt ?? ""))).toBe(false);

    expect(rValid).toBeDefined();
    expect(rValid!.createdCount).toBe(2);
    expect(rValid!.feed.lastError).toBeNull();
  });

  test("Clipper blocks SSRF matrix, redirect rebinding (single DNS per hop), and strips unsafe metadata on safe HTML ingest", async () => {
    let redirectHopDnsCalls = 0;
    const mockFetch: FetchFn = (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://public.example.com/redirect-to-metadata") {
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data/" },
          }),
        );
      }
      if (url === "https://clip-hop1.example/article") {
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: { location: "http://clip-rebind2.example/secret" },
          }),
        );
      }
      if (url === "https://public.example.com/article") {
        const html = `<!doctype html>
          <html>
            <head>
              <title>Inkade Clipper Architecture</title>
              <meta name="description" content="Clean Markdown clipping" />
              <link rel="icon" href="/favicon.ico" />
              <meta property="og:image" content="https://cdn.example.com/hero.png" />
            </head>
            <body>
              <article>
                <h1>Inkade Clipper Architecture</h1>
                <p>Defuddle cleans noisy web markup into crisp Markdown.</p>
                <p><img src="https://cdn.example.com/diagram.png" alt="Architecture" /></p>
                <p><img src="http://127.0.0.1:9999/secret.png" alt="Blocked" /></p>
              </article>
            </body>
          </html>`;
        return Promise.resolve(
          new Response(html, {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
        );
      }
      if (url === "https://public.example.com/unsafe-media") {
        const html = `<!doctype html>
          <html>
            <head>
              <title>Unsafe Media Clip</title>
              <link rel="icon" href="http://127.0.0.1:9000/private.ico" />
              <meta property="og:image" content="http://169.254.169.254/latest/meta.png" />
            </head>
            <body>
              <article>
                <h1>Unsafe Media Clip</h1>
                <p>Page body without trusted metadata images.</p>
              </article>
            </body>
          </html>`;
        return Promise.resolve(
          new Response(html, {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
        );
      }
      if (url === "https://cdn.example.com/diagram.png") {
        return Promise.resolve(
          new Response(TINY_PNG_BYTES, {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    const mockDns: DnsResolver = (hostname) => {
      if (hostname === "clip-hop1.example" || hostname === "clip-rebind2.example") {
        redirectHopDnsCalls += 1;
      }
      if (hostname === "rebind.example.com") {
        return Promise.resolve(["10.0.0.42"]);
      }
      if (hostname === "clip-rebind2.example") {
        return Promise.resolve(["127.0.0.1"]);
      }
      return Promise.resolve(["93.184.216.34"]);
    };

    const { baseUrl } = await startTestServer({
      prefix: "inkade-sec-clipper-",
      clipperResolveDns: mockDns,
      clipperFetch: mockFetch,
    });
    const sdk = createInkadeClient({ baseUrl });

    const ssrfTargets = [
      "http://localhost:3000/api/v1/whoami",
      "http://127.0.0.1:8080/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.1.2.3/internal",
      "http://172.16.5.4/internal",
      "http://192.168.1.1/router",
      "http://[::1]/loopback",
      "https://rebind.example.com/secret",
      "https://public.example.com/redirect-to-metadata",
      "file:///etc/passwd",
    ];

    for (const target of ssrfTargets) {
      await expectInkadeError(sdk.clips.ingestUrl({ url: target }), {
        status: 403,
        code: "FORBIDDEN",
      });
    }

    await expectInkadeError(sdk.clips.ingestUrl({ url: "https://clip-hop1.example/article" }), {
      status: 403,
      code: "FORBIDDEN",
    });
    expect(redirectHopDnsCalls).toBe(2);

    const ingested = await sdk.clips.ingestUrl({
      url: "https://public.example.com/article",
      tags: ["clipping"],
      mirrorImages: true,
      saveHtmlSnapshot: true,
    });

    expect(ingested.document.kind).toBe("clip");
    expect(ingested.document.spaceId).toBe(DEFAULT_SPACE_IDS.inbox);
    expect(ingested.document.title).toContain("Inkade Clipper Architecture");
    expect(ingested.document.contentMarkdown).toContain("Defuddle cleans noisy web markup");
    expect(ingested.mirroredImages).toBe(1);
    expect(ingested.document.contentMarkdown).toContain("/api/v1/attachments/");
    expect(ingested.document.contentMarkdown).not.toContain("https://cdn.example.com/diagram.png");

    const clipAttachments = await sdk.attachments.list({
      entityType: "document",
      entityId: ingested.document.id,
    });
    expect(clipAttachments).toHaveLength(2);
    expect(ingested.document.sourceMeta?.faviconUrl).toBe("https://public.example.com/favicon.ico");
    expect(ingested.document.sourceMeta?.coverImageUrl).toBe("https://cdn.example.com/hero.png");

    const unsafeMedia = await sdk.clips.ingestUrl({
      url: "https://public.example.com/unsafe-media",
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });
    expect(unsafeMedia.document.sourceMeta?.faviconUrl).toBeUndefined();
    expect(unsafeMedia.document.sourceMeta?.favicon).toBeUndefined();
    expect(unsafeMedia.document.sourceMeta?.coverImageUrl).toBeUndefined();
    expect(unsafeMedia.document.sourceMeta?.image).toBeUndefined();
  });
});
