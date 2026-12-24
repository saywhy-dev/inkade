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

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
import {
  DEFAULT_DARK_STAGE_THEME,
  DEFAULT_LIGHT_STAGE_THEME,
  parseShowcaseStageTheme,
} from "./showcase/stage-themes.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const WEB_DIST_DIR = join(REPO_ROOT, "apps/web/dist");

const ALL_SHOTS = [
  "hero-light",
  "hero-dark",
  "daily",
  "library",
  "tasks",
  "projects",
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
  projects: "projects-overview.png",
  graph: "knowledge-graph.png",
  presentation: "presentation-mode.png",
  connect: "connect-mcp-scopes.png",
  "multi-skin": "multi-skin-themes.png",
  "icon-packs": "icon-packs-showcase.png",
};

type CaptureLocale = "en-US" | "zh-CN";

interface ShowcaseCaptureCopy {
  readonly locale: CaptureLocale;
  readonly heroTitle: string;
  readonly architectureSpaceName: string;
  readonly claudeThreadTitle: string;
  readonly codexThreadTitle: string;
  readonly dailyHeading: string;
  readonly taskTitle: string;
  readonly projectName: string;
  readonly syncDocTitle: string;
  readonly relatedLabel: RegExp;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJsonObject(raw: string, label: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (!isJsonObject(parsed)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return parsed;
}

function readStringField(
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function findArrayEntryString(
  value: unknown,
  predicate: (entry: Readonly<Record<string, unknown>>) => boolean,
  field: string,
): string | undefined {
  if (!Array.isArray(value)) return undefined;
  for (const item of value) {
    if (isJsonObject(item) && predicate(item)) {
      return readStringField(item, field);
    }
  }
  return undefined;
}

function loadShowcaseCaptureCopy(locale: CaptureLocale): ShowcaseCaptureCopy {
  const manifestPath = locale === "zh-CN"
    ? join(REPO_ROOT, "scripts/fixtures/showcase/zh-CN/showcase-manifest.json")
    : join(REPO_ROOT, "scripts/fixtures/showcase/showcase-manifest.json");
  const manifest = readJsonObject(readFileSync(manifestPath, "utf8"), "showcase-manifest.json");
  const claude =
    findArrayEntryString(manifest.heroBindings, (b) => b.adeKind === "claude-code", "title") ??
    "Claude Code · Scope Pushdown & CSP Audit";
  const codex =
    findArrayEntryString(manifest.heroBindings, (b) => b.adeKind === "codex", "title") ??
    "Codex · Interactive Sandbox Benchmark";
  const firstDaily = Array.isArray(manifest.dailySections) && isJsonObject(manifest.dailySections[0])
    ? readStringField(manifest.dailySections[0], "heading")
    : undefined;
  const thirdTask = Array.isArray(manifest.kanbanTasks) && isJsonObject(manifest.kanbanTasks[2])
    ? readStringField(manifest.kanbanTasks[2], "title")
    : undefined;
  const firstProjectName = Array.isArray(manifest.projects) && isJsonObject(manifest.projects[0])
    ? readStringField(manifest.projects[0], "name")
    : undefined;
  return {
    locale,
    heroTitle: readStringField(manifest, "heroTitle") ?? "Dual-Origin Agent Workspace Architecture",
    architectureSpaceName:
      findArrayEntryString(manifest.subSpaces, (s) => s.key === "rfcs", "name") ??
      "Architecture RFCs",
    claudeThreadTitle: claude,
    codexThreadTitle: codex,
    dailyHeading: firstDaily ?? "**Engineering Focus & Agent Dispatches**",
    taskTitle: (thirdTask ?? "Audit Sync V4 D5 escape-bundle UX on stale schema").replace(/\s+#\S+$/u, ""),
    projectName: firstProjectName ?? "Enterprise Kernel V2 & GA",
    syncDocTitle:
      findArrayEntryString(manifest.documents, (d) => d.key === "syncDoc", "title") ??
      "Sync V4 wa-sqlite & OOXML Interop",
    relatedLabel: locale === "zh-CN" ? /相关/u : /Related/i,
  };
}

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
  copy: ShowcaseCaptureCopy,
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
    language: copy.locale,
  });

  await page.goto(`${baseUrl}/docs/${heroDocId}`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.getByText(copy.heroTitle).first().waitFor({ state: "visible", timeout: 15000 });
  await expandSidebarSpacesAndCollapseEmptySavedViews(page);
  await page.getByText(copy.architectureSpaceName).first().waitFor({ state: "visible", timeout: 8000 });

  const inspector = page.locator('[data-slot="app-inspector"]');
  if ((await inspector.count()) === 0 || !(await inspector.isVisible())) {
    const toggleBtn = page.locator('header button[aria-label*="Inspector"], header button[aria-label*="inspector"], header button[aria-label*="检查器"]').first();
    await toggleBtn.waitFor({ state: "visible", timeout: 10000 });
    await toggleBtn.click();
    await inspector.waitFor({ state: "visible", timeout: 10000 });
  }

  const activityTab = page.locator('[data-inspector-tab="activity"]');
  await activityTab.waitFor({ state: "visible", timeout: 10000 });
  await activityTab.click();

  const threadsSection = page.locator('[data-inspector-section="threads"]');
  await threadsSection.waitFor({ state: "visible", timeout: 10000 });
  await threadsSection.getByText(copy.claudeThreadTitle).first().waitFor({ state: "visible", timeout: 10000 });
  await threadsSection.getByText(copy.codexThreadTitle).first().waitFor({ state: "visible", timeout: 10000 });

  const frame = page.frameLocator('iframe[src*="sandbox"]').first();
  await frame.locator("#cookieBadge").waitFor({ state: "visible", timeout: 15000 });
  await frame.locator("#agentsVal").waitFor({ state: "visible", timeout: 10000 });
  // Wait briefly for bottom Related status badge to settle so Light & Dark stay visually consistent
  await page.getByText(copy.relatedLabel).first().waitFor({ state: "visible", timeout: 5000 }).catch(() => undefined);

  await settlePageVisuals(page, 500);
  await page.screenshot({ path: outPath, fullPage: false });
  if (errors.length > 0) {
    console.warn(`[hero-${variant}] console/page errors:`, errors.join("; "));
  }
  await ctx.close();
}

async function captureDailyShot(browser: Browser, baseUrl: string, outPath: string, copy: ShowcaseCaptureCopy): Promise<void> {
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
    language: copy.locale,
  });
  await page.goto(`${baseUrl}/daily`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.getByText(copy.dailyHeading.replaceAll("**", "")).first().waitFor({ state: "visible", timeout: 15000 });
  await expandSidebarSpacesAndCollapseEmptySavedViews(page);

  // Ensure the right-hand Daily Focus & Pending ADE rail is expanded for the full 3-pane signature
  const focusToggle = page.locator('button[aria-label*="Focus"], button[aria-label*="focus"], button[title*="Focus"], button[aria-label*="焦点"], button[title*="焦点"]').first();
  if ((await focusToggle.count()) > 0 && (await focusToggle.getAttribute("aria-pressed")) !== "true") {
    await focusToggle.click();
  }
  await page.getByText(/Pending ADE|Today\'s Focus|待处理 ADE|今日焦点/i).first().waitFor({ state: "visible", timeout: 10000 }).catch(() => undefined);

  await settlePageVisuals(page, 450);
  await page.screenshot({ path: outPath, fullPage: false });
  await ctx.close();
}

async function captureLibraryShot(browser: Browser, baseUrl: string, outPath: string, copy: ShowcaseCaptureCopy): Promise<void> {
  const { ctx, page } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    shell: "inset",
    sidebarCollapsed: false,
    width: 1440,
    height: 900,
    language: copy.locale,
  });
  await page.goto(`${baseUrl}/library?view=table`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.locator("table").first().waitFor({ state: "visible", timeout: 15000 });
  await expandSidebarSpacesAndCollapseEmptySavedViews(page);
  await settlePageVisuals(page, 400);
  await page.screenshot({ path: outPath, fullPage: false });
  await ctx.close();
}

async function captureTasksShot(browser: Browser, baseUrl: string, outPath: string, copy: ShowcaseCaptureCopy): Promise<void> {
  const { ctx, page } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    shell: "inset",
    sidebarCollapsed: false,
    width: 1440,
    height: 980,
    language: copy.locale,
  });
  await page.goto(`${baseUrl}/tasks?view=board`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.getByText(copy.taskTitle, { exact: false }).first().waitFor({ state: "visible", timeout: 15000 });
  await expandSidebarSpacesAndCollapseEmptySavedViews(page);
  await settlePageVisuals(page, 400);
  await page.screenshot({ path: outPath, fullPage: false });
  await ctx.close();
}

async function captureProjectsShot(browser: Browser, baseUrl: string, outPath: string, copy: ShowcaseCaptureCopy): Promise<void> {
  const { ctx, page, errors } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    shell: "inset",
    sidebarCollapsed: false,
    width: 1440,
    height: 900,
    language: copy.locale,
  });
  await page.goto(`${baseUrl}/projects`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.getByText(copy.projectName, { exact: false }).first().waitFor({ state: "visible", timeout: 15000 });
  await expandSidebarSpacesAndCollapseEmptySavedViews(page);
  await settlePageVisuals(page, 400);
  await page.screenshot({ path: outPath, fullPage: false });
  if (errors.length > 0) {
    console.warn(`[projects] console/page errors:`, errors.join("; "));
  }
  await ctx.close();
}

async function captureGraphShot(browser: Browser, baseUrl: string, outPath: string, copy: ShowcaseCaptureCopy): Promise<void> {
  const { ctx, page } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    shell: "inset",
    sidebarCollapsed: false,
    width: 1560,
    height: 975,
    language: copy.locale,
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
  copy: ShowcaseCaptureCopy,
): Promise<void> {
  const { ctx, page } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    shell: "inset",
    sidebarCollapsed: false,
    width: 1440,
    height: 900,
    language: copy.locale,
  });
  await page.goto(`${baseUrl}/docs/${syncDocId}`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.getByTestId("document-header").waitFor({ state: "visible", timeout: 15000 });

  await page.getByTestId("document-header-more-menu").click();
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

async function captureConnectShot(browser: Browser, baseUrl: string, outPath: string, copy: ShowcaseCaptureCopy): Promise<void> {
  const { ctx, page } = await openShowcaseContext(browser, {
    skin: "inkade",
    iconPack: "auto",
    surface: "light",
    shell: "inset",
    sidebarCollapsed: false,
    width: 1440,
    height: 900,
    language: copy.locale,
  });
  await page.goto(`${baseUrl}/settings/integrations`, { waitUntil: "domcontentloaded" });
  await waitSkinAndIconsReady(page, "inkade", "solar-linear");
  await page.getByText("Claude Code").first().waitFor({ state: "visible", timeout: 15000 });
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

async function allocateFreePort(): Promise<number> {
  return tryBindPort(0);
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
      locale: { type: "string" },
      theme: { type: "string" },
      "dark-theme": { type: "string" },
    },
    strict: false,
  });

  const lightTheme = parseShowcaseStageTheme(
    typeof values.theme === "string" ? values.theme : undefined,
    DEFAULT_LIGHT_STAGE_THEME,
  );
  const darkTheme = parseShowcaseStageTheme(
    typeof values["dark-theme"] === "string" ? values["dark-theme"] : undefined,
    DEFAULT_DARK_STAGE_THEME,
  );

  const locale: CaptureLocale = values.locale === "zh-CN" ? "zh-CN" : "en-US";
  const copy = loadShowcaseCaptureCopy(locale);
  const relativeOutDir = locale === "zh-CN" ? "docs/assets/showcase/zh-CN" : "docs/assets/showcase";
  const outputDir = join(REPO_ROOT, relativeOutDir);
  mkdirSync(outputDir, { recursive: true });

  if (values.list) {
    for (const id of ALL_SHOTS) {
      console.log(`${id.padEnd(14)} -> ${relativeOutDir}/${SHOT_FILES[id]}`);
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
    const seedProc = Bun.spawn(["bun", "run", "scripts/seed-showcase.ts", "--url", baseUrl, "--locale", locale], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    const seedStdout = await new Response(seedProc.stdout).text();
    const seedStderr = await new Response(seedProc.stderr).text();
    if ((await seedProc.exited) !== 0) {
      throw new Error(`seed-showcase failed: ${seedStderr}`);
    }
    const seeded = readJsonObject(seedStdout, "seed-showcase output");
    const heroDocId = readStringField(seeded, "heroDocId");
    if (!heroDocId) {
      throw new Error("seed-showcase output is missing heroDocId");
    }
    const syncDocId = isJsonObject(seeded.docIds)
      ? (readStringField(seeded.docIds, "syncDoc") ?? heroDocId)
      : heroDocId;

    const browser = await chromium.launch();
    try {
      for (const shot of shots) {
        const outPath = join(outputDir, SHOT_FILES[shot]);
        const t0 = performance.now();
        switch (shot) {
          case "hero-light":
            await captureHeroVariant(browser, baseUrl, heroDocId, "light", outPath, copy);
            break;
          case "hero-dark":
            await captureHeroVariant(browser, baseUrl, heroDocId, "dark", outPath, copy);
            break;
          case "daily":
            await captureDailyShot(browser, baseUrl, outPath, copy);
            break;
          case "library":
            await captureLibraryShot(browser, baseUrl, outPath, copy);
            break;
          case "tasks":
            await captureTasksShot(browser, baseUrl, outPath, copy);
            break;
          case "projects":
            await captureProjectsShot(browser, baseUrl, outPath, copy);
            break;
          case "graph":
            await captureGraphShot(browser, baseUrl, outPath, copy);
            break;
          case "presentation":
            await capturePresentationShot(browser, baseUrl, syncDocId, outPath, copy);
            break;
          case "connect":
            await captureConnectShot(browser, baseUrl, outPath, copy);
            break;
          case "multi-skin":
            await captureMultiSkinShowcase({
              browser,
              baseUrl,
              heroDocId,
              outPath,
              lightTheme,
              darkTheme,
              locale,
            });
            break;
          case "icon-packs":
            await captureIconPacksShowcase({
              browser,
              baseUrl,
              articleId: heroDocId,
              outPath,
              lightTheme,
              darkTheme,
              locale,
            });
            break;
        }
        const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
        console.log(`[showcase] captured ${shot} -> ${relativeOutDir}/${SHOT_FILES[shot]} (${elapsed}s)`);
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
