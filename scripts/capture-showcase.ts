#!/usr/bin/env bun
/**
 * Reproducible README showcase screenshot generator for Inkade.
 *
 * Boots an isolated in-process Inkade server (ephemeral SQLite WAL + dataDir + built Web PWA),
 * seeds deterministic demo data via scripts/seed-showcase.ts, and captures all 10 high-DPI
 * README assets into docs/assets/showcase/.
 *
 * Usage:
 *   bun run capture:showcase
 *   bun run capture:showcase -- --only hero,daily,icon-packs
 *   bun run capture:showcase -- --list
 */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser } from "@playwright/test";
import {
  captureIconPacksShowcase,
  captureMultiSkinShowcase,
  expandSidebarSpacesAndCollapseEmptySavedViews,
  openShowcaseContext,
  settlePageVisuals,
  waitSkinAndIconsReady,
} from "./lib/showcase-composites.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const SHOWCASE_DIR = join(REPO_ROOT, "docs/assets/showcase");
const WEB_DIST_DIR = join(REPO_ROOT, "apps/web/dist");

const ALL_SHOTS = [
  "hero-light",
  "hero-dark",
  "daily",
  "library",
  "tasks",
  "graph",
  "presentation",
  "connect",
  "multi-skin",
  "icon-packs",
] as const;

type ShotId = (typeof ALL_SHOTS)[number];

const SHOT_FILES: Readonly<Record<ShotId, string>> = {
  "hero-light": "hero-article-sandbox-light.png",
  "hero-dark": "hero-article-sandbox-dark.png",
  daily: "daily-outline-threads.png",
  library: "library-powertable.png",
  tasks: "tasks-kanban.png",
  graph: "knowledge-graph.png",
  presentation: "presentation-mode.png",
  connect: "connect-mcp-scopes.png",
  "multi-skin": "multi-skin-themes.png",
  "icon-packs": "icon-packs-showcase.png",
};

function parseRequestedShots(rawOnly: string | undefined): ShotId[] {
  if (!rawOnly || rawOnly.trim() === "" || rawOnly.trim() === "all") {
    return [...ALL_SHOTS];
  }
  const expanded: ShotId[] = [];
  for (const token of rawOnly.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (token === "hero") {
      expanded.push("hero-light", "hero-dark");
      continue;
    }
    if ((ALL_SHOTS as readonly string[]).includes(token)) {
      expanded.push(token as ShotId);
      continue;
    }
    throw new Error(`Unknown showcase shot "${token}". Valid shots: hero, ${ALL_SHOTS.join(", ")}`);
  }
  return [...new Set(expanded)];
}

async function captureHeroVariant(
  browser: Browser,
  baseUrl: string,
  heroDocId: string,
  variant: "light" | "dark",
  outPath: string,
): Promise<void> {
  const { ctx, page, errors } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: variant,
    accent: "indigo",
    shell: "inset",
    sidebarCollapsed: false,
    sidebarWidth: 236,
    inspectorWidth: 320,
    width: 1480,
    height: 925,
    deviceScaleFactor: 2,
    language: "en-US",
  });

  await page.goto(`${baseUrl}/docs/${heroDocId}`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.getByText("Dual-Origin Agent Workspace Architecture").first().waitFor({ state: "visible", timeout: 15000 });
  await expandSidebarSpacesAndCollapseEmptySavedViews(page);
  await page.getByText("Architecture RFCs").first().waitFor({ state: "visible", timeout: 8000 });

  const inspector = page.locator('[data-slot="app-inspector"]');
  if ((await inspector.count()) === 0 || !(await inspector.isVisible())) {
    const toggleBtn = page.locator('header button[aria-label*="Inspector"], header button[aria-label*="inspector"]').first();
    await toggleBtn.waitFor({ state: "visible", timeout: 10000 });
    await toggleBtn.click();
    await inspector.waitFor({ state: "visible", timeout: 10000 });
  }

  const activityTab = page.locator('[data-inspector-tab="activity"]');
  await activityTab.waitFor({ state: "visible", timeout: 10000 });
  await activityTab.click();

  const threadsSection = page.locator('[data-inspector-section="threads"]');
  await threadsSection.waitFor({ state: "visible", timeout: 10000 });
  await threadsSection.getByText("Claude Code · Scope Pushdown & CSP Audit").first().waitFor({ state: "visible", timeout: 10000 });
  await threadsSection.getByText("Codex · Interactive Sandbox Benchmark").first().waitFor({ state: "visible", timeout: 10000 });

  const frame = page.frameLocator('iframe[src*="sandbox"]').first();
  await frame.locator("#cookieBadge").waitFor({ state: "visible", timeout: 15000 });
  await frame.locator("#agentsVal").waitFor({ state: "visible", timeout: 10000 });
  // Wait briefly for bottom Related status badge to settle so Light & Dark stay visually consistent
  await page.getByText(/Related/i).first().waitFor({ state: "visible", timeout: 5000 }).catch(() => undefined);

  await settlePageVisuals(page, 500);
  await page.screenshot({ path: outPath, fullPage: false });
  if (errors.length > 0) {
    console.warn(`[hero-${variant}] console/page errors:`, errors.join("; "));
  }
  await ctx.close();
}

async function captureDailyShot(browser: Browser, baseUrl: string, outPath: string): Promise<void> {
  const { ctx, page } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    shell: "inset",
    sidebarCollapsed: false,
    sidebarWidth: 236,
    inspectorWidth: 328,
    width: 1480,
    height: 925,
    language: "en-US",
  });
  await page.goto(`${baseUrl}/daily`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.getByText("Engineering Focus & Agent Dispatches").first().waitFor({ state: "visible", timeout: 15000 });
  await expandSidebarSpacesAndCollapseEmptySavedViews(page);

  // Ensure the right-hand Daily Focus & Pending ADE rail is expanded for the full 3-pane signature
  const focusToggle = page.locator('button[aria-label*="Focus"], button[aria-label*="focus"], button[title*="Focus"]').first();
  if ((await focusToggle.count()) > 0 && (await focusToggle.getAttribute("aria-pressed")) !== "true") {
    await focusToggle.click();
  }
  await page.getByText(/Pending ADE|Today's Focus/i).first().waitFor({ state: "visible", timeout: 10000 }).catch(() => undefined);

  await settlePageVisuals(page, 450);
  await page.screenshot({ path: outPath, fullPage: false });
  await ctx.close();
}

async function captureLibraryShot(browser: Browser, baseUrl: string, outPath: string): Promise<void> {
  const { ctx, page } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    shell: "inset",
    sidebarCollapsed: false,
    width: 1440,
    height: 900,
    language: "en-US",
  });
  await page.goto(`${baseUrl}/library?view=table`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.locator("table").first().waitFor({ state: "visible", timeout: 15000 });
  await expandSidebarSpacesAndCollapseEmptySavedViews(page);
  await settlePageVisuals(page, 400);
  await page.screenshot({ path: outPath, fullPage: false });
  await ctx.close();
}

async function captureTasksShot(browser: Browser, baseUrl: string, outPath: string): Promise<void> {
  const { ctx, page } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    shell: "inset",
    sidebarCollapsed: false,
    width: 1440,
    height: 980,
    language: "en-US",
  });
  await page.goto(`${baseUrl}/tasks?view=board`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.getByText("Configure wildcard TLS route", { exact: false }).first().waitFor({ state: "visible", timeout: 15000 });
  await expandSidebarSpacesAndCollapseEmptySavedViews(page);
  await settlePageVisuals(page, 400);
  await page.screenshot({ path: outPath, fullPage: false });
  await ctx.close();
}

async function captureGraphShot(browser: Browser, baseUrl: string, outPath: string): Promise<void> {
  const { ctx, page } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    shell: "inset",
    sidebarCollapsed: false,
    width: 1560,
    height: 975,
    language: "en-US",
  });
  await page.goto(`${baseUrl}/graph`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.locator("canvas").first().waitFor({ state: "visible", timeout: 15000 });
  await expandSidebarSpacesAndCollapseEmptySavedViews(page);
  await settlePageVisuals(page, 1200);
  await page.screenshot({ path: outPath, fullPage: false });
  await ctx.close();
}

async function capturePresentationShot(
  browser: Browser,
  baseUrl: string,
  syncDocId: string,
  outPath: string,
): Promise<void> {
  const { ctx, page } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    shell: "inset",
    sidebarCollapsed: false,
    width: 1440,
    height: 900,
    language: "en-US",
  });
  await page.goto(`${baseUrl}/docs/${syncDocId}`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.getByTestId("document-header").waitFor({ state: "visible", timeout: 15000 });

  const moreBtn = page
    .locator('[data-testid="document-header-actions"] button[aria-label*="More"], [data-testid="document-header"] button[aria-label*="More"]')
    .first();
  await moreBtn.click();
  await page.getByTestId("document-presentation-btn").click();
  const modal = page.getByTestId("presentation-modal");
  await modal.waitFor({ state: "visible", timeout: 10000 });

  // Advance to Slide 2 (Mermaid Presentation Pipeline) and open Speaker Notes drawer
  await page.keyboard.press("ArrowRight");
  await modal.locator("svg.flowchart, .mermaid svg").first().waitFor({ state: "visible", timeout: 15000 }).catch(() => undefined);
  await page.keyboard.press("n");
  await page.getByTestId("presentation-notes-drawer").waitFor({ state: "visible", timeout: 8000 }).catch(() => undefined);

  await settlePageVisuals(page, 500);
  await page.screenshot({ path: outPath, fullPage: false });
  await ctx.close();
}

async function captureConnectShot(browser: Browser, baseUrl: string, outPath: string): Promise<void> {
  const { ctx, page } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    shell: "inset",
    sidebarCollapsed: false,
    width: 1440,
    height: 900,
    language: "en-US",
  });
  await page.goto(`${baseUrl}/connect`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.getByText("Claude Code").first().waitFor({ state: "visible", timeout: 15000 });
  await expandSidebarSpacesAndCollapseEmptySavedViews(page);
  await settlePageVisuals(page, 400);
  await page.screenshot({ path: outPath, fullPage: false });
  await ctx.close();
}

function tryBindPort(port: number): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", rejectPort);
    srv.listen(port, "127.0.0.1", () => {
      const address = srv.address();
      if (!address || typeof address === "string") {
        srv.close(() => rejectPort(new Error("Failed to allocate a localhost port.")));
        return;
      }
      const boundPort = address.port;
      srv.close((err) => {
        if (err) rejectPort(err);
        else resolvePort(boundPort);
      });
    });
  });
}

async function allocateFreePort(preferredPort = 3456): Promise<number> {
  try {
    return await tryBindPort(preferredPort);
  } catch {
    return tryBindPort(0);
  }
}

async function waitForServerHealth(baseUrl: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for Inkade server health on ${baseUrl}`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      only: { type: "string" },
      list: { type: "boolean" },
    },
    strict: false,
  });

  if (values.list) {
    for (const id of ALL_SHOTS) {
      console.log(`${id.padEnd(14)} -> docs/assets/showcase/${SHOT_FILES[id]}`);
    }
    return;
  }

  if (!existsSync(join(WEB_DIST_DIR, "index.html"))) {
    throw new Error("Missing apps/web/dist/index.html. Run `bun run build:web` before capturing showcase screenshots.");
  }

  const shots = parseRequestedShots(typeof values.only === "string" ? values.only : undefined);
  const tempDir = mkdtempSync(join(tmpdir(), "inkade-capture-showcase-"));
  const port = await allocateFreePort();
  const baseUrl = `http://localhost:${port}`;
  const serverProc = Bun.spawn(["bun", "apps/server/src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      INKADE_DB_PATH: join(tempDir, "inkade.db"),
      INKADE_DATA_DIR: join(tempDir, "data"),
      INKADE_LOCAL_AUTO_AUTH: "true",
      INKADE_WEB_DIST_DIR: WEB_DIST_DIR,
    },
    stdout: "ignore",
    stderr: "pipe",
  });

  try {
    await waitForServerHealth(baseUrl);
    const seedProc = Bun.spawn(["bun", "run", "scripts/seed-showcase.ts", "--url", baseUrl], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    const seedStdout = await new Response(seedProc.stdout).text();
    const seedStderr = await new Response(seedProc.stderr).text();
    if ((await seedProc.exited) !== 0) {
      throw new Error(`seed-showcase failed: ${seedStderr}`);
    }
    const seeded = JSON.parse(seedStdout) as { readonly heroDocId: string };

    const docsRes = await fetch(`${baseUrl}/api/v1/documents?kind=article&limit=30`);
    const docsJson = (await docsRes.json()) as { readonly documents?: ReadonlyArray<{ readonly id: string; readonly title: string }> };
    const syncDocId =
      docsJson.documents?.find((d) => d.title.includes("Local-First Yjs Sync"))?.id ?? seeded.heroDocId;

    const browser = await chromium.launch();
    try {
      for (const shot of shots) {
        const outPath = join(SHOWCASE_DIR, SHOT_FILES[shot]);
        const t0 = performance.now();
        switch (shot) {
          case "hero-light":
            await captureHeroVariant(browser, baseUrl, seeded.heroDocId, "light", outPath);
            break;
          case "hero-dark":
            await captureHeroVariant(browser, baseUrl, seeded.heroDocId, "dark", outPath);
            break;
          case "daily":
            await captureDailyShot(browser, baseUrl, outPath);
            break;
          case "library":
            await captureLibraryShot(browser, baseUrl, outPath);
            break;
          case "tasks":
            await captureTasksShot(browser, baseUrl, outPath);
            break;
          case "graph":
            await captureGraphShot(browser, baseUrl, outPath);
            break;
          case "presentation":
            await capturePresentationShot(browser, baseUrl, syncDocId, outPath);
            break;
          case "connect":
            await captureConnectShot(browser, baseUrl, outPath);
            break;
          case "multi-skin":
            await captureMultiSkinShowcase({ browser, baseUrl, heroDocId: seeded.heroDocId, outPath });
            break;
          case "icon-packs":
            await captureIconPacksShowcase({ browser, baseUrl, articleId: seeded.heroDocId, outPath });
            break;
        }
        const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
        console.log(`[showcase] captured ${shot} -> docs/assets/showcase/${SHOT_FILES[shot]} (${elapsed}s)`);
      }
    } finally {
      await browser.close();
    }
  } finally {
    serverProc.kill();
    await serverProc.exited.catch(() => undefined);
    rmSync(tempDir, { recursive: true, force: true });
  }
}

await main();
