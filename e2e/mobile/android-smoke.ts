import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  createAdbDriver,
  detectFatalLogcatEntries,
  waitForUiNode,
  type AdbDriver,
  type FatalLogcatEntry,
  type UiNode,
} from "./adb-driver.ts";
import {
  startAndSeedMobileSmokeServer,
  type RunningMobileSmokeServer,
} from "./smoke-seed.ts";

const APP_PACKAGE = "app.inkade.mobile";
const DEFAULT_OUT_DIR = "test-results/android-smoke";

interface SmokeCliOptions {
  readonly serial?: string | undefined;
  readonly apk?: string | undefined;
  readonly outDir: string;
  readonly skipInstall: boolean;
}

interface SmokeStepResult {
  readonly name: string;
  readonly status: "passed" | "failed";
  readonly nodeCount: number;
  readonly screenshotPath: string;
  readonly durationMs: number;
  readonly error?: string | undefined;
}

interface AndroidSmokeReport {
  readonly status: "passed" | "failed";
  readonly packageName: string;
  readonly serial: string | undefined;
  readonly serverUrl: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly seeded: RunningMobileSmokeServer["seeded"];
  readonly steps: readonly SmokeStepResult[];
  readonly fatalLogcatCount: number;
  readonly fatalLogcatEntries: readonly FatalLogcatEntry[];
}

function parseCliArgs(argv: readonly string[]): SmokeCliOptions {
  let serial: string | undefined;
  let apk: string | undefined;
  let outDir = DEFAULT_OUT_DIR;
  let skipInstall = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--serial" && argv[i + 1]) { serial = argv[i + 1]; i += 1; }
    else if (arg === "--apk" && argv[i + 1]) { apk = argv[i + 1]; i += 1; }
    else if (arg === "--out-dir" && argv[i + 1]) { outDir = argv[i + 1]!; i += 1; }
    else if (arg === "--skip-install") skipInstall = true;
  }
  return { serial, apk, outDir: resolve(outDir), skipInstall };
}

const hasId = (node: UiNode, id: string): boolean =>
  node.resourceId === id || node.resourceId.endsWith(`/${id}`);

const matchesLabel = (node: UiNode, pattern: RegExp): boolean =>
  pattern.test(node.text) || pattern.test(node.contentDesc);

async function runStep(
  driver: AdbDriver,
  outDir: string,
  name: string,
  screenshotName: string,
  action: () => Promise<readonly UiNode[]>,
): Promise<SmokeStepResult> {
  const startedAt = performance.now();
  const screenshotPath = join(outDir, screenshotName);
  try {
    const nodes = await action();
    if (nodes.length === 0) throw new Error(`Accessibility tree was empty on screen "${name}".`);
    driver.captureScreenshot(screenshotPath);
    return { name, status: "passed", nodeCount: nodes.length, screenshotPath, durationMs: Math.round(performance.now() - startedAt) };
  } catch (error) {
    try { driver.captureScreenshot(screenshotPath); } catch { /* keep root cause */ }
    return {
      name,
      status: "failed",
      nodeCount: 0,
      screenshotPath,
      durationMs: Math.round(performance.now() - startedAt),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function dismissAndroidAutofillIfPresent(driver: AdbDriver): void {
  const nodes = driver.dumpUiNodes();
  const declineBtn = nodes.find(
    (n) => hasId(n, "autofill_save_no") || matchesLabel(n, /^(Never|No thanks|Not now|暂不|永不|取消)$/i),
  );
  if (declineBtn) {
    driver.tapNode(declineBtn);
    return;
  }
  if (nodes.some((n) => hasId(n, "autofill_save") || hasId(n, "save_credential"))) {
    driver.pressKey("KEYCODE_BACK");
  }
}

async function authenticateViaConnectScreen(
  driver: AdbDriver,
  serverUrl: string,
  mode: "token" | "local-auto",
  token?: string,
): Promise<readonly UiNode[]> {
  await waitForUiNode(driver, (n) => hasId(n, "connect-auth-mode-segmented"), {
    timeoutMs: 20_000,
    label: "connect screen",
  });
  const modeLabelPattern = mode === "token" ? /^(API\s*)?(Token|令牌(认证)?)$/i : /^(Local(\s+Auto)?|本地(免密|自动))$/i;
  const modeBtn = await waitForUiNode(
    driver,
    (n) =>
      hasId(n, `connect-auth-mode-${mode}`) ||
      hasId(n, `connect-auth-mode-segmented-${mode}`) ||
      (n.clickable && matchesLabel(n, modeLabelPattern)),
    { label: `auth mode ${mode}` },
  );
  driver.tapNode(modeBtn);
  if (mode === "local-auto") {
    await waitForUiNode(
      driver,
      (n) => hasId(n, "connect-auth-mode-local-auto") && n.selected,
      { timeoutMs: 8_000, label: "local-auto selected" },
    );
  }

  const editNodes = driver.dumpUiNodes().filter((n) => n.className === "android.widget.EditText");
  const urlInput =
    editNodes.find((n) => hasId(n, "connect-server-url-input")) ?? editNodes[0];
  if (!urlInput) throw new Error("Server URL EditText not found on Connect screen.");
  driver.tapNode(urlInput);
  driver.typeText(serverUrl, { clearFirst: true });
  // Hide soft keyboard so lower fields (token input & CTA) are never occluded by IME
  // even when a clipboard-URL banner expands the Connect form vertically.
  driver.pressKey("KEYCODE_BACK");

  if (mode === "token") {
    const freshEdits = driver.dumpUiNodes().filter((n) => n.className === "android.widget.EditText");
    const tokenInput =
      freshEdits.find((n) => hasId(n, "connect-token-input")) ?? freshEdits[1];
    if (!tokenInput || !token) throw new Error("API Token EditText not found on Connect screen.");
    driver.tapNode(tokenInput);
    driver.typeText(token, { clearFirst: true });
    driver.pressKey("KEYCODE_BACK");
  }

  let connectBtn = driver.dumpUiNodes().find((n) => matchesLabel(n, /Verify & Connect|验证并连接/));
  if (!connectBtn) {
    connectBtn = await revealUiNode(
      driver,
      (n) => matchesLabel(n, /Verify & Connect|验证并连接/),
      "Connect CTA",
    );
  }
  driver.tapNode(connectBtn);
  dismissAndroidAutofillIfPresent(driver);
  await waitForUiNode(
    {
      dumpUiNodes: () => {
        const current = driver.dumpUiNodes();
        if (current.some((n) => hasId(n, "autofill_save") || hasId(n, "save_credential"))) {
          const noBtn = current.find((n) => hasId(n, "autofill_save_no"));
          if (noBtn) driver.tapNode(noBtn);
          else driver.pressKey("KEYCODE_BACK");
        }
        return current;
      },
    },
    (n) => hasId(n, "tab-btn-daily") || hasId(n, "tabs-capture-fab"),
    {
      timeoutMs: 20_000,
      label: "Daily tab after auth",
    },
  );
  return driver.dumpUiNodes();
}

async function openTab(driver: AdbDriver, tabId: string, deepLink: string, expectedId: string): Promise<readonly UiNode[]> {
  const tabBtn = driver.dumpUiNodes().find((n) => hasId(n, tabId));
  if (tabBtn) driver.tapNode(tabBtn);
  else driver.openDeepLink(deepLink, APP_PACKAGE);
  await waitForUiNode(driver, (n) => hasId(n, expectedId), { label: expectedId });
  return driver.dumpUiNodes();
}

/**
 * Finds a node that may live below the current viewport by scrolling the active sheet/page up.
 * Used for the tall Settings sheets where surface cards / the danger zone start off-screen.
 */
async function revealUiNode(
  driver: AdbDriver,
  predicate: (node: UiNode) => boolean,
  label: string,
): Promise<UiNode> {
  const visible = driver.dumpUiNodes().find(predicate);
  if (visible) return visible;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    driver.swipe({ x: 540, y: 1700 }, { x: 540, y: 900 }, 280);
    try {
      return await waitForUiNode(driver, predicate, { timeoutMs: 4_000, label });
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError instanceof Error) throw lastError;
  return waitForUiNode(driver, predicate, { timeoutMs: 8_000, label });
}

/** Waits until the node's bounds stop moving, so a long-press does not start during fling momentum. */
async function waitForStableNode(
  driver: AdbDriver,
  predicate: (node: UiNode) => boolean,
  label: string,
): Promise<UiNode> {
  let previousBounds: string | null = null;
  let stableCount = 0;
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const node = driver.dumpUiNodes().find(predicate);
    if (node) {
      const bounds = `${node.bounds.left},${node.bounds.top},${node.bounds.right},${node.bounds.bottom}`;
      stableCount = bounds === previousBounds ? stableCount + 1 : 0;
      previousBounds = bounds;
      if (stableCount >= 2) return node;
    } else {
      stableCount = 0;
      previousBounds = null;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  return waitForUiNode(driver, predicate, { timeoutMs: 5_000, label });
}

async function runCoreSurfaceSteps(
  driver: AdbDriver,
  smokeServer: RunningMobileSmokeServer,
  outDir: string,
): Promise<SmokeStepResult[]> {
  const { seeded, baseUrl } = smokeServer;
  return [
    await runStep(driver, outDir, "connect-scoped-token", "01-connect-daily.png", async () => {
      await waitForUiNode(driver, (n) => hasId(n, "connect-auth-mode-segmented"), { timeoutMs: 20_000, label: "Connect screen" });
      driver.captureScreenshot(join(outDir, "00-connect.png"));
      return authenticateViaConnectScreen(driver, baseUrl, "token", seeded.scopedToken);
    }),
    await runStep(driver, outDir, "tab-daily", "02-daily.png", async () => {
      driver.openDeepLink("inkade://daily", APP_PACKAGE);
      await waitForUiNode(driver, (n) => hasId(n, "tab-btn-daily"), { label: "Daily tab" });
      return driver.dumpUiNodes();
    }),
    await runStep(driver, outDir, "tab-inbox", "03-inbox.png", () => openTab(driver, "tab-btn-inbox", "inkade://inbox", "inbox-header")),
    await runStep(driver, outDir, "tab-library", "04-library.png", () => openTab(driver, "tab-btn-library", "inkade://library", "library-header")),
    await runStep(driver, outDir, "tab-tasks", "05-tasks.png", () => openTab(driver, "tab-btn-tasks", "inkade://tasks", "tasks-header")),
    await runStep(driver, outDir, "screen-threads", "06-threads.png", async () => {
      driver.openDeepLink("inkade://threads", APP_PACKAGE);
      await waitForUiNode(driver, (n) => hasId(n, "threads-header"), { label: "Threads header" });
      return driver.dumpUiNodes();
    }),
    await runStep(driver, outDir, "screen-search", "07-search.png", async () => {
      driver.openDeepLink("inkade://search?q=Architecture", APP_PACKAGE);
      await waitForUiNode(driver, (n) => n.className === "android.widget.EditText", { label: "Search input" });
      return driver.dumpUiNodes();
    }),
    await runStep(driver, outDir, "screen-capture", "08-capture.png", async () => {
      driver.openDeepLink("inkade://capture?target=inbox&text=Android+E2E+Capture", APP_PACKAGE);
      await waitForUiNode(driver, (n) => matchesLabel(n, /Save Capture|立即保存|Quick Capture|极速快记/), { label: "Capture composer" });
      return driver.dumpUiNodes();
    }),
  ];
}

async function runDocumentAndSettingsSteps(
  driver: AdbDriver,
  smokeServer: RunningMobileSmokeServer,
  outDir: string,
): Promise<SmokeStepResult[]> {
  const { seeded, baseUrl } = smokeServer;
  return [
    await runStep(driver, outDir, "doc-detail-read", "09-doc-read.png", async () => {
      driver.openDeepLink(`inkade://doc/${seeded.articleId}`, APP_PACKAGE);
      await waitForUiNode(driver, (n) => hasId(n, "doc-read-header") || hasId(n, "doc-header-edit-btn"), { timeoutMs: 20_000, label: "Read header" });
      return driver.dumpUiNodes();
    }),
    await runStep(driver, outDir, "doc-detail-edit", "10-doc-edit.png", async () => {
      driver.tapNode(await waitForUiNode(driver, (n) => hasId(n, "doc-header-edit-btn"), { label: "Edit btn" }));
      await waitForUiNode(driver, (n) => hasId(n, "doc-edit-header") || hasId(n, "doc-edit-done-btn"), { timeoutMs: 15_000, label: "Edit header" });
      return driver.dumpUiNodes();
    }),
    await runStep(driver, outDir, "doc-revisions-sheet", "11-doc-revisions.png", async () => {
      driver.tapNode(
        await waitForUiNode(driver, (n) => hasId(n, "doc-edit-more-btn") || hasId(n, "doc-header-more-btn"), {
          label: "More btn",
        }),
      );
      driver.tapNode(await waitForUiNode(driver, (n) => hasId(n, "doc-more-revisions-btn"), { label: "Revisions row" }));
      await waitForUiNode(
        driver,
        (n) => hasId(n, "doc-revision-row-v2") || hasId(n, "doc-revision-row-v1"),
        { timeoutMs: 15_000, label: "Hydrated revision rows" },
      );
      return driver.dumpUiNodes();
    }),
    await runStep(driver, outDir, "settings-dark-light-theme", "12-settings-light.png", async () => {
      driver.pressKey("KEYCODE_BACK");
      driver.openDeepLink("inkade://settings", APP_PACKAGE);
      const appearanceRow = await waitForUiNode(
        driver,
        (n) => hasId(n, "settings-appearance-row"),
        { timeoutMs: 15_000, label: "Appearance row" },
      );
      driver.tapNode(appearanceRow);
      await waitForUiNode(driver, (n) => hasId(n, "settings-appearance-screen"), {
        timeoutMs: 12_000,
        label: "Appearance screen",
      });
      const isDarkCard = (n: UiNode): boolean => hasId(n, "settings-surface-card-dark");
      const isLightCard = (n: UiNode): boolean => hasId(n, "settings-surface-card-light");
      const darkCard = await revealUiNode(driver, isDarkCard, "Dark surface card");
      driver.tapNode(darkCard);
      await waitForUiNode(
        {
          dumpUiNodes: () => {
            const current = driver.dumpUiNodes();
            const dark = current.find(isDarkCard);
            if (dark && !dark.selected) driver.tapNode(dark);
            return current;
          },
        },
        (n) => isDarkCard(n) && n.selected,
        { timeoutMs: 12_000, intervalMs: 600, label: "Dark surface selected" },
      );
      driver.captureScreenshot(join(outDir, "12a-settings-dark.png"));
      const lightCard = await revealUiNode(driver, isLightCard, "Light surface card");
      driver.tapNode(lightCard);
      await waitForUiNode(
        {
          dumpUiNodes: () => {
            const current = driver.dumpUiNodes();
            const light = current.find(isLightCard);
            if (light && !light.selected) driver.tapNode(light);
            return current;
          },
        },
        (n) => isLightCard(n) && n.selected,
        { timeoutMs: 12_000, intervalMs: 600, label: "Light surface selected" },
      );
      return driver.dumpUiNodes();
    }),
    await runStep(driver, outDir, "settings-sync-health", "13-settings-sync-health.png", async () => {
      // Retired `inkade://shell` must now redirect to `/settings/sync`.
      driver.openDeepLink("inkade://shell", APP_PACKAGE);
      await waitForUiNode(driver, (n) => hasId(n, "settings-sync-health-screen"), {
        timeoutMs: 15_000,
        label: "Sync health screen",
      });
      await waitForUiNode(driver, (n) => hasId(n, "settings-sync-telemetry-card"), {
        timeoutMs: 10_000,
        label: "Sync telemetry card",
      });
      // Capture the Stack sub-screen itself; `runStep` records the hub danger-zone state.
      driver.captureScreenshot(join(outDir, "13a-settings-sync-health-sheet.png"));
      driver.openDeepLink("inkade://settings", APP_PACKAGE);
      await revealUiNode(driver, (n) => hasId(n, "settings-danger-zone"), "Danger zone");
      return driver.dumpUiNodes();
    }),
    await runStep(driver, outDir, "settings-workspace-switcher", "14-settings-workspace-switcher.png", async () => {
      const isSwitchServer = (n: UiNode): boolean =>
        n.clickable && matchesLabel(n, /Switch Server|切换服务器/);
      await revealUiNode(driver, isSwitchServer, "Switch server");
      const switchServer = await waitForStableNode(driver, isSwitchServer, "Switch server");
      // The Hub danger-zone button is a HoldConfirmButton (1.5s hold), not a plain tap. A small
      // offset keeps `adb shell input swipe` a real long-press instead of collapsing into a tap.
      driver.swipe(
        switchServer.center,
        { x: switchServer.center.x + 4, y: switchServer.center.y },
        2_000,
      );
      await authenticateViaConnectScreen(driver, baseUrl, "local-auto");
      driver.openDeepLink("inkade://settings?section=workspace", APP_PACKAGE);
      const isSecondWs = (n: UiNode): boolean =>
        hasId(n, `settings-workspace-row-${seeded.secondWorkspaceId}`) ||
        matchesLabel(n, new RegExp(seeded.secondWorkspaceName));
      let wsRow = driver.dumpUiNodes().find(isSecondWs);
      if (!wsRow) {
        driver.swipe({ x: 540, y: 1700 }, { x: 540, y: 600 }, 300);
        wsRow = await waitForUiNode(driver, isSecondWs, { timeoutMs: 15_000, label: "2nd workspace row" });
      }
      driver.tapNode(wsRow);
      await waitForUiNode(
        driver,
        (n) => hasId(n, `settings-workspace-row-${seeded.secondWorkspaceId}`) && n.selected,
        { timeoutMs: 12_000, label: "2nd workspace selected" },
      );
      return driver.dumpUiNodes();
    }),
  ];
}

async function main(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  mkdirSync(cli.outDir, { recursive: true });
  const startedIso = new Date().toISOString();
  const startedMs = performance.now();
  const driver = createAdbDriver({ serial: cli.serial });
  const smokeServer = await startAndSeedMobileSmokeServer();

  try {
    driver.exec(["shell", "settings", "put", "secure", "autofill_service", "null"], true);
    driver.setupReversePort(smokeServer.port);
    if (!cli.skipInstall && cli.apk && existsSync(cli.apk)) driver.installApk(cli.apk);
    driver.clearAppData(APP_PACKAGE);
    driver.clearLogcat();
    driver.launchApp(APP_PACKAGE);

    const steps = [
      ...(await runCoreSurfaceSteps(driver, smokeServer, cli.outDir)),
      ...(await runDocumentAndSettingsSteps(driver, smokeServer, cli.outDir)),
    ];
    const fatalLogcatEntries = detectFatalLogcatEntries(driver.readLogcat(), APP_PACKAGE);
    const allPassed = steps.every((s) => s.status === "passed") && fatalLogcatEntries.length === 0;
    const report: AndroidSmokeReport = {
      status: allPassed ? "passed" : "failed",
      packageName: APP_PACKAGE,
      serial: driver.serial,
      serverUrl: smokeServer.baseUrl,
      startedAt: startedIso,
      finishedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - startedMs),
      seeded: smokeServer.seeded,
      steps,
      fatalLogcatCount: fatalLogcatEntries.length,
      fatalLogcatEntries,
    };
    writeFileSync(join(cli.outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    const passed = steps.filter((s) => s.status === "passed").length;
    console.log(`[android-smoke] ${report.status.toUpperCase()} (${passed}/${steps.length} steps, ${fatalLogcatEntries.length} fatal crashes) -> ${join(cli.outDir, "report.json")}`);
    if (!allPassed) process.exitCode = 1;
  } finally {
    driver.removeReversePort(smokeServer.port);
    await smokeServer.stop();
  }
}

if (import.meta.main) {
  await main();
}
