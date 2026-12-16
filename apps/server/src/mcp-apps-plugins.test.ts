import { afterEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { supportsMcpAppsUi } from "./mcp/mcp-apps.ts";
import {
  cleanupAllTestServers,
  connectMcpClient,
  readMcpToolText,
  startTestServer,
} from "./test/harness.ts";

const startPhase53Server = () =>
  startTestServer({ prefix: "inkade-mcp-apps-test-" });

afterEach(cleanupAllTestServers);

describe("Phase 53 — MCP Apps show_inkade_view & multi-ADE plugin bundle builder", () => {
  test("supportsMcpAppsUi accurately detects io.modelcontextprotocol/ui across experimental and extensions", () => {
    expect(supportsMcpAppsUi(undefined)).toBe(false);
    expect(supportsMcpAppsUi({})).toBe(false);
    expect(supportsMcpAppsUi({ roots: {} })).toBe(false);
    expect(supportsMcpAppsUi({ experimental: { "io.modelcontextprotocol/ui": false } })).toBe(false);
    expect(supportsMcpAppsUi({ experimental: { "io.modelcontextprotocol/ui": {} } })).toBe(true);
    expect(
      supportsMcpAppsUi({ extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html"] } } }),
    ).toBe(true);
  });

  test("exposes show_inkade_view exclusively to MCP Apps clients, enforces scope, issues 60s single-use embedTicket, and includes CSP & fallback shell", async () => {
    const { baseUrl } = await startPhase53Server();
    const ownerSdk = createInkadeClient({ baseUrl });

    const researchDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Phase 53 MCP Apps View",
      contentMarkdown: "# Overview\n\n## Details\n\nContent.",
    });

    const dailyOnlyToken = await ownerSdk.tokens.create({
      name: "Daily Scoped UI Agent",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    // 1. Plain MCP client MUST NOT see show_inkade_view
    const plainConn = await connectMcpClient(baseUrl, { name: "plain-mcp-client" });
    // 2. MCP Apps UI client (advertising experimental["io.modelcontextprotocol/ui"])
    const uiConn = await connectMcpClient(baseUrl, {
      name: "mcp-apps-host",
      capabilities: {
        experimental: {
          "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
        },
      },
    });
    // 3. Scoped MCP Apps client (extensions["io.modelcontextprotocol/ui"]) restricted to Daily space
    const scopedUiConn = await connectMcpClient(baseUrl, {
      name: "scoped-mcp-apps-host",
      token: dailyOnlyToken.rawToken,
      capabilities: {
        extensions: {
          "io.modelcontextprotocol/ui": {},
        },
      },
    });
    const plainClient = plainConn.client;
    const uiClient = uiConn.client;
    const scopedUiClient = scopedUiConn.client;

    try {
      const plainTools = await plainClient.listTools();
      expect(plainTools.tools.some((t) => t.name === "show_inkade_view")).toBe(false);

      const uiTools = await uiClient.listTools();
      const showTool = uiTools.tools.find((t) => t.name === "show_inkade_view");
      expect(showTool).toBeDefined();
      const toolMeta = showTool?._meta as {
        ui?: { csp?: { frameDomains?: string[] } };
        "openai/ui"?: { permissions?: { loopbackNetwork?: boolean } };
      };
      expect(toolMeta?.ui?.csp?.frameDomains).toContain(baseUrl);
      expect(toolMeta?.["openai/ui"]?.permissions?.loopbackNetwork).toBe(true);

      // Invoke show_inkade_view for document
      const docViewRes = await uiClient.callTool({
        name: "show_inkade_view",
        arguments: {
          target: "document",
          documentId: researchDoc.id,
          headingSlug: "details",
        },
      });
      expect(docViewRes.isError).not.toBe(true);

      const contentBlocks = docViewRes.content as Array<{
        type: string;
        text?: string;
        resource?: { uri: string; mimeType?: string; text?: string; _meta?: Record<string, unknown> };
      }>;
      const textPayload = JSON.parse(
        contentBlocks.find((c) => c.type === "text")?.text ?? "{}",
      ) as {
        ok: boolean;
        target: string;
        resourceUri: string;
        embedUrl: string;
        browserUrl: string;
        ttlSeconds: number;
      };
      expect(textPayload.ok).toBe(true);
      expect(textPayload.target).toBe("document");
      expect(textPayload.ttlSeconds).toBe(60);
      expect(textPayload.embedUrl).toContain(`/docs/${researchDoc.id}`);
      expect(textPayload.embedUrl).toContain("embed=1");
      expect(textPayload.embedUrl).toContain("chrome=minimal");
      expect(textPayload.embedUrl).toContain("heading=details");

      const embedUrlObj = new URL(textPayload.embedUrl);
      const issuedTicket = embedUrlObj.searchParams.get("embedTicket") ?? "";
      expect(issuedTicket.startsWith("etk_")).toBe(true);

      // Verify single-use embedTicket exchanges cleanly once and rejects replay
      const exchanged = await ownerSdk.auth.exchangeEmbedTicket(issuedTicket);
      expect(exchanged.accessToken.startsWith("ink_emb_")).toBe(true);
      let replayStatus = 0;
      const replayRes = await fetch(`${baseUrl}/api/v1/auth/embed-ticket/exchange`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticket: issuedTicket }),
      });
      replayStatus = replayRes.status;
      expect(replayStatus).toBe(401);

      // Verify embedded resource + CSP + securitypolicyviolation + 10s ready timeout + fallback button
      const htmlBlock = contentBlocks.find((c) => c.type === "resource")?.resource;
      expect(htmlBlock?.uri).toBe(textPayload.resourceUri);
      expect(htmlBlock?.mimeType).toBe("text/html;profile=mcp-app");
      expect(htmlBlock?.text).toContain("securitypolicyviolation");
      expect(htmlBlock?.text).toContain("inkade.ready");
      expect(htmlBlock?.text).toContain("10000");
      expect(htmlBlock?.text).toContain("在浏览器中打开");
      expect(htmlBlock?.text).toContain("复制页面地址");

      // Also verify resources/read works on the issued ui:// URI
      const readCard = await uiClient.readResource({ uri: textPayload.resourceUri });
      expect((readCard.contents[0] as { text?: string })?.text).toBe(htmlBlock?.text);

      const resultMeta = docViewRes._meta as typeof toolMeta;
      expect(resultMeta?.ui?.csp?.frameDomains).toContain(baseUrl);
      expect(resultMeta?.["openai/ui"]?.permissions?.loopbackNetwork).toBe(true);

      // Verify diff, daily, tasks, and inbox targets plus missing documentId validation
      const diffRes = await uiClient.callTool({
        name: "show_inkade_view",
        arguments: {
          target: "diff",
          documentId: researchDoc.id,
          fromVersion: 1,
          toVersion: 2,
        },
      });
      expect(diffRes.isError).not.toBe(true);
      const diffPayload = JSON.parse(readMcpToolText(diffRes)) as {
        ok: boolean;
        target: string;
        embedUrl: string;
        browserUrl: string;
        resourceUri: string;
      };
      expect(diffPayload.ok).toBe(true);
      expect(diffPayload.target).toBe("diff");
      expect(diffPayload.embedUrl).toContain("view=diff");
      expect(diffPayload.embedUrl).toContain("fromVersion=1");
      expect(diffPayload.embedUrl).toContain("toVersion=2");
      expect(diffPayload.browserUrl).toContain(`/docs/${researchDoc.id}`);

      for (const { target, expectedRoute } of [
        { target: "daily", expectedRoute: "/daily" },
        { target: "tasks", expectedRoute: "/tasks" },
        { target: "inbox", expectedRoute: "/inbox" },
      ] as const) {
        const targetRes = await uiClient.callTool({
          name: "show_inkade_view",
          arguments: { target },
        });
        expect(targetRes.isError).not.toBe(true);
        const payload = JSON.parse(readMcpToolText(targetRes)) as {
          ok: boolean;
          target: string;
          embedUrl: string;
          browserUrl: string;
          resourceUri: string;
        };
        expect(payload.ok).toBe(true);
        expect(payload.target).toBe(target);
        const parsedEmbed = new URL(payload.embedUrl);
        expect(parsedEmbed.pathname).toBe(expectedRoute);
        expect(parsedEmbed.searchParams.get("embed")).toBe("1");
        expect(parsedEmbed.searchParams.get("embedTicket")?.startsWith("etk_")).toBe(true);
        expect(new URL(payload.browserUrl).pathname).toBe(expectedRoute);
        const cardResource = await uiClient.readResource({ uri: payload.resourceUri });
        expect((cardResource.contents[0] as { text?: string })?.text).toContain(payload.browserUrl);
      }

      const missingDocIdRes = await uiClient.callTool({
        name: "show_inkade_view",
        arguments: { target: "document" },
      });
      expect(missingDocIdRes.isError).toBe(true);
      expect(readMcpToolText(missingDocIdRes)).toContain("VALIDATION_ERROR");

      // Scope boundary: Daily-only token cannot open Research document via show_inkade_view
      const forbiddenRes = await scopedUiClient.callTool({
        name: "show_inkade_view",
        arguments: {
          target: "document",
          documentId: researchDoc.id,
        },
      });
      expect(forbiddenRes.isError).toBe(true);
      expect(readMcpToolText(forbiddenRes)).toMatch(/FORBIDDEN|NOT_FOUND/);
    } finally {
      await plainConn.close();
      await uiConn.close();
      await scopedUiConn.close();
    }
  });

  test("build-ade-plugins generates all 7 ADE bundles into an isolated temp directory without polluting repo dist/", async () => {
    const repoRoot = resolve(import.meta.dir, "../../..");
    const tempBuildRoot = realpathSync(mkdtempSync(join(tmpdir(), "inkade-plugins-build-test-")));
    try {
      mkdirSync(join(tempBuildRoot, "scripts", "lib"), { recursive: true });
      copyFileSync(
        join(repoRoot, "scripts", "build-ade-plugins.ts"),
        join(tempBuildRoot, "scripts", "build-ade-plugins.ts"),
      );
      copyFileSync(
        join(repoRoot, "scripts", "lib", "fs-walk.ts"),
        join(tempBuildRoot, "scripts", "lib", "fs-walk.ts"),
      );
      for (const entry of ["package.json", "packages", "packaging", "node_modules"]) {
        symlinkSync(join(repoRoot, entry), join(tempBuildRoot, entry));
      }

      const isolatedScriptUrl = pathToFileURL(
        join(tempBuildRoot, "scripts", "build-ade-plugins.ts"),
      ).href;
      const mod = (await import(isolatedScriptUrl)) as {
        buildAdePlugins: () => {
          readonly distRoot: string;
          readonly zipPath: string;
          readonly harnesses: readonly string[];
          readonly marketplaces: readonly string[];
        };
      };

      const result = mod.buildAdePlugins();
      const distRoot = result.distRoot;
      expect(distRoot.startsWith(tempBuildRoot)).toBe(true);
      expect(result.zipPath.startsWith(tempBuildRoot)).toBe(true);

      expect(result.harnesses).toEqual([
        "claude-code",
        "codex",
        "cursor",
        "copilot",
        "antigravity",
        "opencode",
        "pi",
      ]);

      // Check required bundle files per harness
      const expectedFiles: readonly { readonly harness: string; readonly files: readonly string[] }[] = [
        {
          harness: "claude-code",
          files: [
            ".claude-plugin/plugin.json",
            ".mcp.json",
            "hooks/hooks.json",
            "monitors/monitors.json",
            "skills/inkade/SKILL.md",
            "skills/inkade/bin/inkade-bridge.mjs",
          ],
        },
        {
          harness: "codex",
          files: [
            "plugin.json",
            "mcp.json",
            "hooks/hooks.json",
            "skills/inkade/SKILL.md",
            "skills/inkade/bin/inkade-bridge.mjs",
          ],
        },
        {
          harness: "cursor",
          files: [
            ".cursor-plugin/plugin.json",
            "mcp.json",
            "hooks/hooks.json",
            "skills/inkade/SKILL.md",
            "skills/inkade/bin/inkade-bridge.mjs",
          ],
        },
        {
          harness: "copilot",
          files: [
            "plugin.json",
            ".mcp.json",
            "hooks/hooks.json",
            "skills/inkade/SKILL.md",
            "skills/inkade/bin/inkade-bridge.mjs",
          ],
        },
        {
          harness: "antigravity",
          files: [
            "plugin.json",
            "mcp_config.json",
            "hooks.json",
            "skills/inkade/SKILL.md",
            "skills/inkade/bin/inkade-bridge.mjs",
          ],
        },
        {
          harness: "opencode",
          files: [
            "plugin.json",
            "opencode.json",
            "hooks/hooks.json",
            "skills/inkade/SKILL.md",
            "skills/inkade/bin/inkade-bridge.mjs",
          ],
        },
        {
          harness: "pi",
          files: [
            "plugin.json",
            "mcp.json",
            "extensions/inkade.mjs",
            "skills/inkade/SKILL.md",
            "skills/inkade/bin/inkade-bridge.mjs",
          ],
        },
      ];

      for (const entry of expectedFiles) {
        expect(SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME[entry.harness]).toBeDefined();
        for (const relFile of entry.files) {
          const full = join(distRoot, entry.harness, relFile);
          expect(existsSync(full)).toBe(true);
        }

        const mcpFile = entry.files.find(
          (f) => f.endsWith("mcp.json") || f === "mcp_config.json" || f === "opencode.json",
        )!;
        const mcpRaw = readFileSync(join(distRoot, entry.harness, mcpFile), "utf8");
        expect(mcpRaw).toContain("inkade-bridge.mjs");
        expect(mcpRaw).toContain("mcp");
        expect(mcpRaw).toContain(`"${entry.harness}"`);

        const hooksFile = entry.files.find((f) => f.endsWith("hooks.json"));
        if (hooksFile) {
          const hooksRaw = readFileSync(join(distRoot, entry.harness, hooksFile), "utf8");
          expect(hooksRaw).toContain("inkade-bridge.mjs");
          expect(hooksRaw).toContain(`hook `);
          expect(hooksRaw).toContain(`--harness ${entry.harness}`);
        }

        const binPath = join(distRoot, entry.harness, "skills/inkade/bin/inkade-bridge.mjs");
        expect(statSync(binPath).size).toBeGreaterThan(1024);
      }

      // Verify all 4 root marketplace indexes
      for (const mpRel of [
        ".claude-plugin/marketplace.json",
        ".agents/plugins/marketplace.json",
        ".cursor-plugin/marketplace.json",
        ".github/plugin/marketplace.json",
      ]) {
        const mpPath = join(distRoot, mpRel);
        expect(existsSync(mpPath)).toBe(true);
        const parsed = JSON.parse(readFileSync(mpPath, "utf8")) as { plugins: unknown[] };
        expect(Array.isArray(parsed.plugins)).toBe(true);
        expect(parsed.plugins.length).toBeGreaterThan(0);
      }

      // Verify zip archive & /api/v1/connect/plugins/archive download route
      expect(existsSync(result.zipPath)).toBe(true);
      const zipBytes = readFileSync(result.zipPath);
      expect(zipBytes[0]).toBe(0x50); // 'P'
      expect(zipBytes[1]).toBe(0x4b); // 'K'

      const { baseUrl } = await startPhase53Server();
      const prevEnv = process.env.INKADE_PLUGINS_ZIP_PATH;
      process.env.INKADE_PLUGINS_ZIP_PATH = result.zipPath;
      try {
        const dlRes = await fetch(`${baseUrl}/api/v1/connect/plugins/archive`);
        expect(dlRes.status).toBe(200);
        expect(dlRes.headers.get("content-type")).toBe("application/zip");
        const buf = new Uint8Array(await dlRes.arrayBuffer());
        expect(buf[0]).toBe(0x50);
        expect(buf[1]).toBe(0x4b);
      } finally {
        if (prevEnv === undefined) {
          delete process.env.INKADE_PLUGINS_ZIP_PATH;
        } else {
          process.env.INKADE_PLUGINS_ZIP_PATH = prevEnv;
        }
      }
    } finally {
      rmSync(tempBuildRoot, { recursive: true, force: true });
    }
  });
});
