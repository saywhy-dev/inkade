import { describe, expect, test } from "bun:test";
import { INKADE_VERSION } from "@inkade/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInkadeApp } from "./app.ts";
import {
  cleanupAllTestServers,
  connectMcpClient,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "./test/harness.ts";

registerAutoCleanup();

const STRONG_SECRET = "sz01-strong-random-secret-0123456789abcdef";

describe("direct INKADE_BASE_PATH mounting", () => {
  test("INKADE_BASE_PATH=/notes serves prefixed and root health, bootstrap, API, auth, SPA and MCP", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-base-path-",
      basePath: "/notes",
      localAutoAuth: true,
    });

    const health = await fetch(`${baseUrl}/notes/api/v1/health`);
    expect(health.status).toBe(200);
    const healthBody = (await health.json()) as { ok: boolean; version: string };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.version).toBe(INKADE_VERSION);

    const rootHealth = await fetch(`${baseUrl}/api/v1/health`);
    expect(rootHealth.status).toBe(200);
    expect((await rootHealth.json() as { version: string }).version).toBe(INKADE_VERSION);

    const bootstrap = await fetch(`${baseUrl}/notes/api/v1/bootstrap`);
    expect(bootstrap.status).toBe(200);
    await bootstrap.arrayBuffer();

    const documents = await fetch(`${baseUrl}/notes/api/v1/documents`);
    expect(documents.status).toBe(200);
    await documents.arrayBuffer();

    const connectStatus = await fetch(`${baseUrl}/notes/api/v1/connect/status`);
    expect(connectStatus.status).toBe(200);
    const connectBody = (await connectStatus.json()) as {
      readonly serverVersion: string;
      readonly mcpEndpoint: string;
    };
    expect(connectBody.serverVersion).toBe(INKADE_VERSION);
    expect(connectBody.mcpEndpoint).toBe(`${baseUrl}/notes/mcp`);

    const session = await fetch(`${baseUrl}/notes/api/auth/get-session`);
    expect(session.status).not.toBe(404);
    await session.arrayBuffer();

    const spa = await fetch(`${baseUrl}/notes/`);
    expect(spa.status).toBe(200);
    expect(spa.headers.get("content-type") ?? "").toContain("text/html");
    await spa.arrayBuffer();

    const mcp = await connectMcpClient(`${baseUrl}/notes`);
    try {
      expect(mcp.client.getServerVersion()?.name).toBe("inkade");
      expect(mcp.client.getServerVersion()?.version).toBe(INKADE_VERSION);
    } finally {
      await mcp.close();
    }
  });

  test("environment INKADE_BASE_PATH is read at app creation without explicit basePath option", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-base-env-"));
    const previous = process.env.INKADE_BASE_PATH;
    process.env.INKADE_BASE_PATH = "/notes";
    let instance: ReturnType<typeof createInkadeApp> | null = null;
    try {
      instance = createInkadeApp({
        dbPath: ":memory:",
        dataDir: dir,
        localAutoAuth: true,
        authSecret: STRONG_SECRET,
      });
      await instance.ready;
      for (const path of [
        "/notes/api/v1/bootstrap",
        "/notes/api/v1/health",
        "/api/v1/health",
      ]) {
        const res = await instance.app.request(`http://localhost${path}`);
        expect(res.status, path).toBe(200);
        await res.arrayBuffer();
      }
    } finally {
      if (previous === undefined) delete process.env.INKADE_BASE_PATH;
      else process.env.INKADE_BASE_PATH = previous;
      await instance?.shutdown({ graceMs: 500 }).catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
      await cleanupAllTestServers();
    }
  });

  test("public share/site/feed URLs and connect status honor programmatic basePath and trusted X-Forwarded-Prefix", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-base-path-public-",
      basePath: "/notes",
      trustProxy: true,
      localAutoAuth: true,
    });
    const owner = makeOwnerPrincipal();
    const space = await instance.services.space.createSpace(owner, {
      name: "Base Path Garden",
      slug: "base-path-garden",
    });
    const uploaded = await instance.services.attachment.uploadAttachment(owner, {
      filename: "diagram.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
    });
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: space.id,
      kind: "article",
      title: "Base Path Public Doc",
      slug: "base-path-public-doc",
      contentMarkdown: `![diagram](/api/v1/attachments/${uploaded.attachment.id}/download)\n`,
    });
    const link = await instance.services.share.createShareLink(owner, { documentId: doc.id });
    const site = await instance.services.publicSite.createPublicSite(owner, {
      slug: "base-path-public-site",
      title: "Base Path Public Site",
      subtitle: "",
      sourceType: "space",
      sourceId: space.id,
      exposedFields: [],
      enableRss: true,
      enabled: true,
    });

    const shareRes = await fetch(`${baseUrl}/notes/api/v1/public/shares/${link.token}`);
    expect(shareRes.status).toBe(200);
    const shareBody = (await shareRes.json()) as {
      readonly document: { readonly contentMarkdown: string };
    };
    expect(shareBody.document.contentMarkdown).toContain(
      `/notes/api/v1/public/shares/${link.token}/attachments/${uploaded.attachment.id}`,
    );

    const siteDocRes = await fetch(
      `${baseUrl}/notes/api/v1/public/sites/${site.slug}/docs/${doc.slug}`,
    );
    expect(siteDocRes.status).toBe(200);
    const siteDocBody = (await siteDocRes.json()) as {
      readonly document: { readonly contentMarkdown: string };
    };
    expect(siteDocBody.document.contentMarkdown).toContain(
      `/notes/api/v1/public/sites/${site.slug}/docs/${doc.slug}/attachments/${uploaded.attachment.id}`,
    );

    const feedRes = await fetch(`${baseUrl}/notes/site/${site.slug}/feed.xml`);
    expect(feedRes.status).toBe(200);
    const feedXml = await feedRes.text();
    expect(feedXml).toContain(`${baseUrl}/notes/site/${site.slug}`);
    expect(feedXml).toContain(`/notes/site/${site.slug}/feed.xml`);

    const connectRes = await fetch(`${baseUrl}/notes/api/v1/connect/status`);
    expect(connectRes.status).toBe(200);
    expect((await connectRes.json() as { readonly mcpEndpoint: string }).mcpEndpoint).toBe(
      `${baseUrl}/notes/mcp`,
    );

    const forwardedHeaders = { "x-forwarded-prefix": "/proxy/inkade" };
    const forwardedShare = await fetch(`${baseUrl}/api/v1/public/shares/${link.token}`, {
      headers: forwardedHeaders,
    });
    expect(forwardedShare.status).toBe(200);
    const forwardedShareBody = (await forwardedShare.json()) as {
      readonly document: { readonly contentMarkdown: string };
    };
    expect(forwardedShareBody.document.contentMarkdown).toContain(
      `/proxy/inkade/api/v1/public/shares/${link.token}/attachments/${uploaded.attachment.id}`,
    );
    const forwardedFeed = await fetch(`${baseUrl}/site/${site.slug}/feed.xml`, {
      headers: forwardedHeaders,
    });
    expect(forwardedFeed.status).toBe(200);
    expect(await forwardedFeed.text()).toContain(`${baseUrl}/proxy/inkade/site/${site.slug}`);
    const forwardedConnect = await fetch(`${baseUrl}/api/v1/connect/status`, {
      headers: forwardedHeaders,
    });
    expect(forwardedConnect.status).toBe(200);
    expect(
      (await forwardedConnect.json() as { readonly mcpEndpoint: string }).mcpEndpoint,
    ).toBe(`${baseUrl}/proxy/inkade/mcp`);
  });
});
