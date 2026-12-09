import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

// Hard watchdog: never let a stuck browser session block the slice.
setTimeout(() => {
  console.error("[extension-pages] TIMEOUT after 45s");
  process.exit(124);
}, 45_000);

const extensionPath = resolve(import.meta.dir, "../dist/chrome");
const userDataDir = mkdtempSync(resolve(tmpdir(), "inkade-clipper-pw-"));
const PAGES = ["popup.html", "options.html", "sidepanel.html"] as const;

interface PageReport {
  readonly page: string;
  readonly renderedNodes: number;
  readonly cjkChars: number;
  readonly consoleErrors: readonly string[];
  readonly pageErrors: readonly string[];
}

const reports: PageReport[] = [];
let exitCode = 0;
let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;

try {
  context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    // Force the full Chrome for Testing binary: Playwright's headless shell cannot load MV3 extensions.
    executablePath: chromium.executablePath(),
    args: [
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      "--no-sandbox",
    ],
  });
  await context.addInitScript(() => {
    try {
      window.localStorage.setItem("inkade:locale", "zh-CN");
    } catch {
      // ignore storage failures; the UI falls back to navigator.language
    }
  });

  let serviceWorker = context.serviceWorkers()[0];
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent("serviceworker", { timeout: 15_000 });
  }
  const extensionId = new URL(serviceWorker.url()).host;
  console.log(`[extension-pages] loaded unpacked extension ${extensionId} (headless Chromium)`);

  for (const pageName of PAGES) {
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.goto(`chrome-extension://${extensionId}/${pageName}`, {
      waitUntil: "domcontentloaded",
      timeout: 15_000,
    });
    await page.waitForFunction(
      () => (document.querySelector("#root")?.childElementCount ?? 0) > 0,
      undefined,
      { timeout: 15_000 },
    );

    const rendered = await page.evaluate(() => ({
      nodes: document.querySelector("#root")?.childElementCount ?? 0,
      text: document.querySelector("#root")?.textContent ?? "",
    }));
    const cjkChars = [...rendered.text].filter((char) => /[\u4e00-\u9fff]/.test(char)).length;
    const rawI18nKey = /\b(?:clipper|common)\.[a-zA-Z][\w.]*/.test(rendered.text);
    reports.push({ page: pageName, renderedNodes: rendered.nodes, cjkChars, consoleErrors, pageErrors });

    if (cjkChars === 0 || rawI18nKey || consoleErrors.length > 0 || pageErrors.length > 0) {
      exitCode = 1;
      console.error(
        `[extension-pages] FAIL ${pageName}: nodes=${rendered.nodes} cjk=${cjkChars} rawKey=${rawI18nKey}`,
      );
      for (const error of consoleErrors) console.error(`  console.error: ${error}`);
      for (const error of pageErrors) console.error(`  pageerror: ${error}`);
    } else {
      console.log(
        `[extension-pages] OK ${pageName}: renderedNodes=${rendered.nodes} cjkChars=${cjkChars} consoleErrors=0 pageErrors=0`,
      );
    }
    await page.close();
  }
} catch (error) {
  exitCode = 1;
  console.error(`[extension-pages] FAIL: ${error instanceof Error ? error.stack : String(error)}`);
} finally {
  await context?.close().catch(() => undefined);
  rmSync(userDataDir, { recursive: true, force: true });
}

console.log(`[extension-pages] ${reports.length}/${PAGES.length} pages verified`);
process.exit(exitCode);
