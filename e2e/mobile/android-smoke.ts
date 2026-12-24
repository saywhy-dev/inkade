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
export const DEFAULT_VIEWPORT_WIDTH_PX = 1080;
export const DEFAULT_VIEWPORT_HEIGHT_PX = 2400;
export const VIEWPORT_TOP_SAFE_PX = 60;
export const VIEWPORT_BOTTOM_SAFE_PX = 130;

export interface SmokeViewport {
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly bottom: number;
}

export function resolveSafeViewportFromWmSize(wmSizeStdout: string): SmokeViewport {
  const overrideMatch = /Override size:\s*(\d+)x(\d+)/i.exec(wmSizeStdout);
  const physicalMatch = /Physical size:\s*(\d+)x(\d+)/i.exec(wmSizeStdout);
  const match = overrideMatch ?? physicalMatch;
  const width = match?.[1] ? Number.parseInt(match[1], 10) : DEFAULT_VIEWPORT_WIDTH_PX;
  const height = match?.[2] ? Number.parseInt(match[2], 10) : DEFAULT_VIEWPORT_HEIGHT_PX;
  const safeWidth = Number.isFinite(width) && width > 0 ? width : DEFAULT_VIEWPORT_WIDTH_PX;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : DEFAULT_VIEWPORT_HEIGHT_PX;
  return {
    width: safeWidth,
    height: safeHeight,
    top: VIEWPORT_TOP_SAFE_PX,
    bottom: Math.max(VIEWPORT_TOP_SAFE_PX + 1, safeHeight - VIEWPORT_BOTTOM_SAFE_PX),
  };
}

function resolveSafeViewport(driver: AdbDriver): SmokeViewport {
  const res = driver.exec(["shell", "wm", "size"], true);
  return resolveSafeViewportFromWmSize(res.exitCode === 0 ? res.stdout : "");
}

export function isNodeInsideViewport(
  node: Pick<UiNode, "bounds">,
  viewport: Pick<SmokeViewport, "top" | "bottom">,
): boolean {
  const height = node.bounds.bottom - node.bounds.top;
  return height > 0 && node.bounds.top >= viewport.top && node.bounds.bottom <= viewport.bottom;
}

export function formatNodeBounds(node: Pick<UiNode, "bounds">): string {
  return `${node.bounds.left},${node.bounds.top},${node.bounds.right},${node.bounds.bottom}`;
}

export function hasStableBounds(previousBounds: string | null, nextBounds: string): boolean {
  return previousBounds !== null && previousBounds === nextBounds;
}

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

  const connectBtn = await revealUiNode(
    driver,
    (n) => matchesLabel(n, /Verify & Connect|验证并连接/),
    "Connect CTA",
  );
  driver.tapNode(connectBtn);
  dismissAndroidAutofillIfPresent(driver);
  let tappedLoginOnly = false;
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const current = driver.dumpUiNodes();
    if (current.some((n) => hasId(n, "autofill_save") || hasId(n, "save_credential"))) {
      const noBtn = current.find((n) => hasId(n, "autofill_save_no"));
      if (noBtn) driver.tapNode(noBtn);
      else driver.pressKey("KEYCODE_BACK");
      await new Promise((resolveWait) => setTimeout(resolveWait, 300));
      continue;
    }
    const isLoginOnlyBtn = (n: UiNode): boolean =>
      hasId(n, "connect-non-empty-login-only-btn") || hasId(n, "connect-empty-login-only-btn");
    if (!tappedLoginOnly && current.some(isLoginOnlyBtn)) {
      tappedLoginOnly = true;
      const loginOnlyBtn = await revealUiNode(driver, isLoginOnlyBtn, "Login without upload");
      driver.tapNode(loginOnlyBtn);
      await new Promise((resolveWait) => setTimeout(resolveWait, 400));
      continue;
    }
    const onDaily = current.some((n) => hasId(n, "tab-btn-daily") || hasId(n, "tabs-capture-fab"));
    const stillOnConnect = current.some((n) => hasId(n, "connect-auth-mode-segmented"));
    if (onDaily && !stillOnConnect) {
      return current;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 400));
  }
  throw new Error("Timed out after 25000ms waiting for Daily tab after auth.");
}

async function openTab(driver: AdbDriver, tabId: string, deepLink: string, expectedId: string): Promise<readonly UiNode[]> {
  const tabBtn = driver.dumpUiNodes().find((n) => hasId(n, tabId));
  if (tabBtn) driver.tapNode(tabBtn);
  else driver.openDeepLink(deepLink, APP_PACKAGE);
  await waitForUiNode(driver, (n) => hasId(n, expectedId), { label: expectedId });
  return driver.dumpUiNodes();
}

async function waitForSettingsHubSettled(driver: AdbDriver): Promise<void> {
  let previousSignature: string | null = null;
  let stableCount = 0;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const nodes = driver.dumpUiNodes();
    const hasHubAnchor = nodes.some(
      (n) => hasId(n, "settings-connection-card") || hasId(n, "settings-danger-zone"),
    );
    if (hasHubAnchor) {
      const signature = nodes
        .filter((n) => n.resourceId.includes("settings-"))
        .map((n) => `${n.resourceId}@${formatNodeBounds(n)}`)
        .join("|");
      stableCount = hasStableBounds(previousSignature, signature) ? stableCount + 1 : 0;
      previousSignature = signature;
      if (stableCount >= 1) return;
    } else {
      stableCount = 0;
      previousSignature = null;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
  }
}

/**
 * Finds a node that sits completely within the safe physical viewport by scrolling the active
 * sheet/page up or down within a bounded number of attempts.
 */
async function revealUiNode(
  driver: AdbDriver,
  predicate: (node: UiNode) => boolean,
  label: string,
): Promise<UiNode> {
  const viewport = resolveSafeViewport(driver);
  const isVisibleInViewport = (node: UiNode): boolean =>
    predicate(node) && isNodeInsideViewport(node, viewport);
  let currentNodes = driver.dumpUiNodes();
  const visible = currentNodes.find(isVisibleInViewport);
  if (visible) return visible;
  const midX = Math.round(viewport.width / 2);
  const highY = Math.round(viewport.height * 0.72);
  const lowY = Math.round(viewport.height * 0.36);
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const offscreen = currentNodes.find(predicate);
    const swipeDown = Boolean(offscreen && offscreen.bounds.top < viewport.top);
    driver.swipe(
      { x: midX, y: swipeDown ? lowY : highY },
      { x: midX, y: swipeDown ? highY : lowY },
      280,
    );
    try {
      return await waitForUiNode(
        {
          dumpUiNodes: () => {
            currentNodes = driver.dumpUiNodes();
            return currentNodes;
          },
        },
        isVisibleInViewport,
        { timeoutMs: 2_500, label },
      );
    } catch (error) {
      lastError = error;
    }
  }
  const finalCandidate = currentNodes.find(predicate);
  const reason = finalCandidate
    ? `outside safe viewport [${viewport.top}, ${viewport.bottom}] (node=[${finalCandidate.bounds.top}, ${finalCandidate.bounds.bottom}])`
    : "not found";
  if (lastError instanceof Error) {
    throw new Error(`${label} failed to reveal (${reason}): ${lastError.message}`);
  }
  throw new Error(`${label} failed to reveal (${reason}).`);
}

/**
 * Waits until the node is inside the safe viewport and its bounds stop moving, re-revealing it
 * if async layout shifts push it off-screen before a long-press starts.
 */
async function waitForStableNode(
  driver: AdbDriver,
  predicate: (node: UiNode) => boolean,
  label: string,
): Promise<UiNode> {
  const viewport = resolveSafeViewport(driver);
  let previousBounds: string | null = null;
  let stableCount = 0;
  let revealCount = 0;
  let lastReason = "missing";
  for (let attempt = 0; attempt < 18; attempt += 1) {
    const node = driver.dumpUiNodes().find(predicate);
    if (node && isNodeInsideViewport(node, viewport)) {
      const bounds = formatNodeBounds(node);
      stableCount = hasStableBounds(previousBounds, bounds) ? stableCount + 1 : 0;
      previousBounds = bounds;
      lastReason = "moving";
      if (stableCount >= 2) return node;
    } else {
      stableCount = 0;
      previousBounds = null;
      lastReason = node ? "outside_viewport" : "missing";
      if (revealCount < 3) {
        revealCount += 1;
        await revealUiNode(driver, predicate, label);
        continue;
      }
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  return waitForUiNode(
    driver,
    (n) => predicate(n) && isNodeInsideViewport(n, viewport),
    { timeoutMs: 4_000, label: `${label} (${lastReason})` },
  );
}

async function runCoreSurfaceSteps(
  driver: AdbDriver,
  smokeServer: RunningMobileSmokeServer,
  outDir: string,
): Promise<SmokeStepResult[]> {
  const { seeded, baseUrl } = smokeServer;
  return [
    await runStep(driver, outDir, "connect-scoped-token", "01-connect-daily.png", async () => {
      const startNode = await waitForUiNode(
        driver,
        (n) => hasId(n, "connect-auth-mode-segmented") || hasId(n, "daily-screen"),
        { timeoutMs: 20_000, label: "Connect or local-first Daily screen" },
      );
      if (!hasId(startNode, "connect-auth-mode-segmented")) {
        driver.openDeepLink("inkade://connect", APP_PACKAGE);
        await waitForUiNode(driver, (n) => hasId(n, "connect-auth-mode-segmented"), {
          timeoutMs: 20_000,
          label: "Connect screen",
        });
      }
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
      await waitForUiNode(driver, (n) => hasId(n, "inbox-header"), { label: "Inbox header" });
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
      await waitForSettingsHubSettled(driver);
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
