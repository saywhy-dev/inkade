import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import {
  captureDeviceBaselineSettings,
  createMobileDeviceActions,
  createSystemAdbRunner,
  hasNodeId,
  matchesNodeLabel,
  MOBILE_APP_ID,
  restoreDeviceBaselineSettings,
  type AdbRunner,
  type DeviceBaselineSettings,
  type UiNode,
} from "./lib/mobile-android-adb.ts";
import {
  startIsolatedServerSession,
  type IsolatedServerSession,
} from "./lib/mobile-android-proxy.ts";
import {
  runMobileAndroid1Scenario,
  runMobileAndroid2Scenario,
  runMobileAndroid3Scenario,
  runMobileAndroid4Scenario,
  type ScenarioRunContext,
} from "./lib/mobile-android-scenarios.ts";
import { runMobileAndroid5Scenario } from "./lib/mobile-android-scenario-5.ts";

export type MobileReleaseStatus = "PASS" | "FAIL" | "BLOCKED";

export interface MobileReleaseScenarioSpec {
  readonly fixture: string;
  readonly required: readonly string[];
}

export interface MobileScenarioEvidence {
  readonly control: boolean;
  readonly surface?: string | undefined;
  readonly checks: Readonly<Record<string, boolean>>;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

export interface MobileReleaseEvidence {
  readonly schemaVersion: 1;
  readonly head: string;
  readonly sourceTree: string;
  readonly apkSha256: string;
  readonly device: string;
  readonly avdName?: string | undefined;
  readonly control: boolean;
  readonly collectedAt?: string | undefined;
  readonly scenarios: Readonly<Record<string, MobileScenarioEvidence>>;
}

export interface MobileCandidate {
  readonly head: string;
  readonly sourceTree: string;
}

export interface MobileScenarioAssessment {
  readonly status: MobileReleaseStatus;
  readonly reason?: string | undefined;
  readonly evidence?: MobileScenarioEvidence | undefined;
}

const DEFAULT_ISOLATED_AVD_NAME = "InkadeA1";
const DEFAULT_DEVICE_BUDGET_MS = 330_000;
const DEFAULT_STEP_TIMEOUT_MS = 18_000;
const HEX_64_RE = /^[0-9a-f]{64}$/i;
const EMULATOR_SERIAL_RE = /^emulator-(\d+)$/;
const SAFE_AVD_NAME_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Canonical contract checks bound to each Android release scenario.
 * Every required check must be explicitly `true` with `control: true` on a matching candidate.
 */
export const MOBILE_RELEASE_SCENARIO_PROBES: ReadonlyMap<string, MobileReleaseScenarioSpec> =
  new Map([
    [
      "mobile-android-1",
      {
        fixture: "Isolated AVD recreates MainActivity across font, density, locale, draft, and cold start",
        required: [
          "artifactMatches",
          "beforeInbox",
          "fontActivityRecreated",
          "fontRetainsTab",
          "fontLibrary",
          "fontCapture",
          "fontInbox",
          "densityActivityRecreated",
          "densityRetainsTab",
          "densityLibrary",
          "densityCapture",
          "densityInbox",
          "localeActivityRecreated",
          "localeRetainsTab",
          "localeLibrary",
          "localeCapture",
          "localeInbox",
          "draftActivityRecreated",
          "restoredModal",
          "draftRestored",
          "returnedToInbox",
          "noDismissedDraft",
          "processRestart",
          "coldLibrary",
          "coldCapture",
          "noFatals",
        ],
      },
    ],
    [
      "mobile-android-3",
      {
        fixture: "Isolated AVD keeps single foreground SSE stream, applies remote edit, and catches up after reconnect",
        required: [
          "artifactMatches",
          "sseConnected",
          "remoteEditVisibleForeground",
          "backgroundDisconnectsSse",
          "reconnectCatchupApplied",
          "noDuplicateSubscriptions",
          "noFatals",
        ],
      },
    ],
    [
      "mobile-android-2",
      {
        fixture: "Isolated AVD verifies Tab roots, detail back stack, modal close return, and cold deep-link parameters",
        required: [
          "artifactMatches",
          "tabSwitchNoDuplicateStack",
          "detailBackReturnsOriginTab",
          "modalCloseReturnsSource",
          "coldDeepLinkWithParams",
          "coldDeepLinkBackNoLoop",
          "noFatals",
        ],
      },
    ],
    [
      "mobile-android-4",
      {
        fixture: "Isolated AVD verifies portrait and landscape reader interactive hit targets stay within safe-area insets",
        required: [
          "artifactMatches",
          "portraitTopControlsClear",
          "portraitBottomControlsClear",
          "landscapeNotchControlsClear",
          "readerTargetsMin44dp",
          "controlsClickable",
          "noFatals",
        ],
      },
    ],
    [
      "mobile-android-5",
      {
        fixture: "Isolated AVD verifies 300 authorized unscheduled tasks display exact count 300 while initial load <= 200 and paginate completely",
        required: [
          "artifactMatches",
          "seeded300UnscheduledAuthorized",
          "initialLoadBoundedTo200",
          "badgeShowsAuthorizedTotal300",
          "filterMatchesTotalAndPaginates",
          "noFatals",
        ],
      },
    ],
  ]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isForbiddenTestDevice(serial: string): boolean {
  const trimmed = serial.trim();
  if (!trimmed) return true;
  if (trimmed === "emulator-5554" || /(?:^|:)5554$/.test(trimmed)) return true;
  const match = EMULATOR_SERIAL_RE.exec(trimmed);
  if (!match) return true;
  return match[1] === "5554";
}

/**
 * Fails closed if the requested Android device serial could target a user phone or `emulator-5554`.
 */
export function assertIsolatedTestDevice(serial: string, avdName?: string): void {
  const trimmed = serial.trim();
  if (!trimmed) {
    throw new Error(
      `Missing Android test device serial. Start an isolated emulator with \`emulator -avd ${DEFAULT_ISOLATED_AVD_NAME} -port 5588\` and pass \`--device emulator-5588 --out /tmp/inkade-mobile-evidence.json\`.`,
    );
  }
  if (trimmed === "emulator-5554" || /(?:^|:)5554$/.test(trimmed)) {
    throw new Error(
      `Forbidden Android device serial "${trimmed}": port 5554 is strictly reserved. Start an isolated emulator with \`emulator -avd ${DEFAULT_ISOLATED_AVD_NAME} -port 5588\` and pass \`--device emulator-5588 --out /tmp/inkade-mobile-evidence.json\`.`,
    );
  }
  if (!EMULATOR_SERIAL_RE.test(trimmed)) {
    throw new Error(
      `Invalid Android test device "${trimmed}": only isolated emulator-<port> serials are permitted (e.g. \`emulator -avd ${DEFAULT_ISOLATED_AVD_NAME} -port 5588\`).`,
    );
  }
  if (avdName !== undefined) {
    const cleanAvd = avdName.trim();
    if (!cleanAvd || !SAFE_AVD_NAME_RE.test(cleanAvd)) {
      throw new Error(`Invalid AVD name "${avdName}"`);
    }
  }
}

export function listOnlineAdbDevices(rawDevicesOutput: string): string[] {
  const online: string[] = [];
  for (const rawLine of rawDevicesOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/);
    if (parts.length >= 2 && parts[1] === "device" && parts[0]) {
      online.push(parts[0]);
    }
  }
  return online;
}

function resolveOptionalAdbPath(): string | null {
  const explicit = process.env.INKADE_ADB_PATH?.trim();
  if (explicit) return explicit;
  const sdkRoot = process.env.ANDROID_HOME?.trim() || process.env.ANDROID_SDK_ROOT?.trim();
  const exeName = process.platform === "win32" ? "adb.exe" : "adb";
  if (sdkRoot) {
    const candidate = join(sdkRoot, "platform-tools", exeName);
    if (existsSync(candidate)) return candidate;
  }
  return Bun.which(exeName);
}

/**
 * Resolves an explicit `--device` serial or auto-selects the sole online non-5554 isolated
 * `emulator-<port>` device. Never selects `emulator-5554` or physical devices.
 */
export function resolveIsolatedTestDeviceSerial(
  explicitSerial?: string,
  adbDevicesOutput?: string,
): string {
  const trimmed = explicitSerial?.trim() ?? "";
  if (trimmed) {
    assertIsolatedTestDevice(trimmed);
    return trimmed;
  }
  const raw =
    adbDevicesOutput ??
    (() => {
      const adbBin = resolveOptionalAdbPath();
      if (!adbBin) return "";
      const res = spawnSync(adbBin, ["devices"], { encoding: "utf8", timeout: 10_000 });
      if (res.status !== 0) return "";
      return res.stdout ?? "";
    })();
  const online = listOnlineAdbDevices(raw);
  const isolated = online.filter((serial) => !isForbiddenTestDevice(serial));
  if (isolated.length === 1 && isolated[0]) {
    return isolated[0];
  }
  if (isolated.length > 1) {
    throw new Error(
      `Multiple isolated Android emulators online (${isolated.join(", ")}). Pass --device <serial> explicitly (e.g. --device ${isolated[0]} --out /tmp/inkade-mobile-evidence.json).`,
    );
  }
  const has5554 = online.some((s) => s === "emulator-5554" || /(?:^|:)5554$/.test(s));
  const prefix = has5554
    ? "Only reserved emulator-5554 is online; refusing to target port 5554."
    : "No isolated non-5554 Android emulator is online.";
  throw new Error(
    `${prefix} Start one with \`emulator -avd ${DEFAULT_ISOLATED_AVD_NAME} -port 5588\` and rerun with \`--device emulator-5588 --out /tmp/inkade-mobile-evidence.json\`.`,
  );
}

export function parseMobileReleaseEvidence(rawJson: string):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: string } {
  try {
    return { ok: true, value: JSON.parse(rawJson) as unknown };
  } catch {
    return { ok: false, reason: "invalid-mobile-evidence-json" };
  }
}

/**
 * Pure verifier binding an external Android device evidence bundle strictly to a release candidate.
 * Never promotes missing/mismatched/tampered evidence; explicit `false` checks always produce `FAIL`.
 */
export function assessMobileReleaseEvidence(
  evidence: unknown,
  candidate: MobileCandidate,
  scenario: string,
  stable = true,
): MobileScenarioAssessment {
  if (!stable) {
    return { status: "BLOCKED", reason: "dirty-or-changed-candidate" };
  }
  const probe = MOBILE_RELEASE_SCENARIO_PROBES.get(scenario);
  if (!probe) {
    return { status: "BLOCKED", reason: "unknown-mobile-scenario" };
  }
  if (!isPlainObject(evidence)) {
    return { status: "BLOCKED", reason: "missing-mobile-device-evidence" };
  }
  if (evidence.schemaVersion !== 1) {
    return { status: "BLOCKED", reason: "invalid-mobile-evidence-schema" };
  }
  if (evidence.control !== true) {
    return { status: "BLOCKED", reason: "missing-mobile-evidence-control" };
  }
  if (typeof evidence.apkSha256 !== "string" || !HEX_64_RE.test(evidence.apkSha256.trim())) {
    return { status: "BLOCKED", reason: "invalid-mobile-apk-sha256" };
  }
  if (typeof evidence.head !== "string" || evidence.head !== candidate.head) {
    return { status: "BLOCKED", reason: "mobile-evidence-head-mismatch" };
  }
  if (typeof evidence.sourceTree !== "string" || evidence.sourceTree !== candidate.sourceTree) {
    return { status: "BLOCKED", reason: "mobile-evidence-source-tree-mismatch" };
  }
  if (typeof evidence.device !== "string" || isForbiddenTestDevice(evidence.device)) {
    return { status: "BLOCKED", reason: "forbidden-or-invalid-mobile-device" };
  }
  if (!isPlainObject(evidence.scenarios)) {
    return { status: "BLOCKED", reason: "missing-mobile-scenario-evidence" };
  }
  const entry = evidence.scenarios[scenario];
  if (!isPlainObject(entry)) {
    return { status: "BLOCKED", reason: "missing-mobile-scenario-evidence" };
  }
  if (entry.control !== true) {
    return { status: "BLOCKED", reason: "missing-mobile-scenario-control" };
  }
  const checks = entry.checks;
  if (!isPlainObject(checks)) {
    return { status: "BLOCKED", reason: "invalid-mobile-scenario-checks" };
  }
  const checkValues = Object.values(checks);
  if (checkValues.some((v) => v === false)) {
    return {
      status: "FAIL",
      reason: "mobile-scenario-check-failed",
      evidence: entry as unknown as MobileScenarioEvidence,
    };
  }
  if (checkValues.some((v) => typeof v !== "boolean")) {
    return { status: "BLOCKED", reason: "non-boolean-mobile-check" };
  }
  if (!probe.required.every((key) => checks[key] === true)) {
    return { status: "BLOCKED", reason: "incomplete-mobile-scenario-checks" };
  }
  return {
    status: "PASS",
    evidence: entry as unknown as MobileScenarioEvidence,
  };
}

function readGitCandidate(repoRoot: string): MobileCandidate {
  const headRes = spawnSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 10_000,
  });
  if (headRes.status !== 0) throw new Error("Cannot resolve git HEAD");
  const head = headRes.stdout.trim();
  const treeRes = spawnSync("git", ["rev-parse", `${head}^{tree}`], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 10_000,
  });
  if (treeRes.status !== 0) throw new Error("Cannot resolve git sourceTree");
  return { head, sourceTree: treeRes.stdout.trim() };
}

export interface IsolatedDriverOptions {
  readonly serial: string;
  readonly avdName: string;
  readonly apkPath: string;
  readonly outputPath: string;
  readonly serverEntryPath?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly stepTimeoutMs?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly runId?: string | undefined;
  readonly adbRunner?: AdbRunner | undefined;
  readonly serverSession?: IsolatedServerSession | undefined;
  readonly candidateOverride?: MobileCandidate | undefined;
  readonly sleepFn?: ((ms: number) => Promise<void>) | undefined;
}

function verifyDeviceAndArtifact(
  runner: AdbRunner,
  serial: string,
  avdName: string,
  apkAbs: string,
): { readonly apkSha256: string; readonly artifactMatches: boolean } {
  const reportedAvd = runner.run(serial, ["emu", "avd", "name"]).split(/\r?\n/, 1)[0]?.trim();
  if (reportedAvd !== avdName) {
    throw new Error(`Expected AVD "${avdName}", got "${reportedAvd ?? ""}"`);
  }
  const bootCompleted = runner.run(serial, ["shell", "getprop", "sys.boot_completed"]);
  if (bootCompleted !== "1") {
    throw new Error(`Device "${serial}" is not booted (sys.boot_completed=${bootCompleted})`);
  }
  const apkBytes = readFileSync(apkAbs);
  const apkSha256 = createHash("sha256").update(apkBytes).digest("hex");
  const installOut = runner.run(serial, ["install", "-r", "-g", apkAbs], 60_000);
  if (!installOut.includes("Success")) {
    throw new Error(`APK install failed: ${installOut.slice(-160)}`);
  }
  const pkgPath = runner.run(serial, ["shell", "pm", "path", MOBILE_APP_ID]).replace(/^package:/, "");
  if (!pkgPath.startsWith("/data/app/")) {
    throw new Error(`Unexpected installed APK path: ${pkgPath}`);
  }
  const installedSha = runner.run(serial, ["shell", "sha256sum", pkgPath]).split(/\s+/, 1)[0] ?? "";
  return { apkSha256, artifactMatches: installedSha === apkSha256 };
}

const MAIN_NAV_ANCHOR_IDS = [
  "tab-btn-daily",
  "tab-btn-inbox",
  "tab-btn-library",
  "tabs-capture-fab",
] as const;

function hasAnyNodeId(nodes: readonly UiNode[], ids: readonly string[]): boolean {
  return ids.some((id) => nodes.some((n) => hasNodeId(n, id)));
}

function dismissInitialAutofillIfPresent(
  actions: ScenarioRunContext["actions"],
  nodes: readonly UiNode[],
): void {
  const decline = nodes.find(
    (n) =>
      hasNodeId(n, "autofill_save_no") ||
      matchesNodeLabel(n, /^(Never|No thanks|Not now|暂不|永不|取消)$/i),
  );
  if (decline) {
    actions.tapNode(decline);
    return;
  }
  if (nodes.some((n) => hasNodeId(n, "autofill_save") || hasNodeId(n, "save_credential"))) {
    actions.pressKey("KEYCODE_BACK");
  }
}

/**
 * Handles MOBILE_LOCAL_VAULT_ENABLED=true initial landings on `local_only` tabs by opening
 * `inkade://connect` and completing first-bind login against the isolated test server.
 */
async function ensureInitialConnectedSession(ctx: ScenarioRunContext): Promise<void> {
  const { actions, server, stepTimeoutMs } = ctx;
  const ready = await actions.waitForNode(
    (n) => hasNodeId(n, "connect-auth-mode-segmented") || hasAnyNodeId([n], MAIN_NAV_ANCHOR_IDS),
    { timeoutMs: stepTimeoutMs, label: "initial connect or local_only nav screen" },
  );
  if (!ready || hasNodeId(ready, "connect-auth-mode-segmented")) {
    return;
  }

  actions.openDeepLink("inkade://connect");
  const connectScreen = await actions.waitForNode(
    (n) => hasNodeId(n, "connect-auth-mode-segmented"),
    { timeoutMs: stepTimeoutMs, label: "connect screen after inkade://connect" },
  );
  if (!connectScreen) {
    throw new Error("Failed to open inkade://connect from local_only initial screen");
  }

  const isLocalAutoBtn = (n: UiNode): boolean =>
    hasNodeId(n, "connect-auth-mode-local-auto") ||
    hasNodeId(n, "connect-auth-mode-segmented-local-auto") ||
    (n.clickable && matchesNodeLabel(n, /^(Local(\s+Auto)?|本地免密)$/i));
  const localAutoBtn = await actions.waitForNode(isLocalAutoBtn, {
    timeoutMs: stepTimeoutMs,
    label: "local-auto mode button",
  });
  if (!localAutoBtn) {
    throw new Error("Missing local-auto mode button on connect screen");
  }
  actions.tapNode(localAutoBtn);
  const localAutoSelected = await actions.waitForCondition(() => {
    const modeNode = actions.dumpUiNodes().find(isLocalAutoBtn);
    if (!modeNode) return false;
    if (modeNode.selected) return true;
    actions.tapNode(modeNode);
    return false;
  }, stepTimeoutMs);
  if (!localAutoSelected) {
    throw new Error("Timed out confirming local-auto mode selection on connect screen");
  }

  const nodesAfterMode = actions.dumpUiNodes();
  const urlInput =
    nodesAfterMode.find((n) => hasNodeId(n, "connect-server-url-input")) ??
    nodesAfterMode.find((n) => n.className === "android.widget.EditText");
  if (!urlInput) {
    throw new Error("Missing server URL input on connect screen");
  }
  actions.tapNode(urlInput);
  actions.typeText(server.baseUrl, true);
  actions.pressKey("KEYCODE_BACK");

  const isConnectSubmit = (n: UiNode): boolean =>
    hasNodeId(n, "connect-submit-btn") ||
    (n.clickable && matchesNodeLabel(n, /Verify & Connect|验证并连接/i));
  let connectBtn = actions.dumpUiNodes().find(isConnectSubmit) ?? null;
  if (!connectBtn) {
    actions.swipe({ x: 540, y: 1700 }, { x: 540, y: 800 }, 260);
    connectBtn = await actions.waitForNode(isConnectSubmit, {
      timeoutMs: stepTimeoutMs,
      label: "connect submit button",
    });
  }
  if (!connectBtn) {
    throw new Error("Missing connect submit button on connect screen");
  }
  actions.tapNode(connectBtn);

  let tappedLoginOnly = false;
  let missingScrollAttempts = 0;
  const connected = await actions.waitForCondition(() => {
    const current = actions.dumpUiNodes();
    dismissInitialAutofillIfPresent(actions, current);
    const stillOnConnect = current.some((n) => hasNodeId(n, "connect-auth-mode-segmented"));
    if (hasAnyNodeId(current, MAIN_NAV_ANCHOR_IDS) && !stillOnConnect) {
      return true;
    }
    if (!tappedLoginOnly) {
      const firstBindBtn = current.find(
        (n) =>
          hasNodeId(n, "connect-non-empty-login-only-btn") ||
          hasNodeId(n, "connect-empty-login-only-btn") ||
          hasNodeId(n, "connect-purge-seeds-confirm-btn"),
      );
      if (firstBindBtn) {
        if (firstBindBtn.bounds.bottom <= firstBindBtn.bounds.top || firstBindBtn.bounds.top < 120) {
          actions.swipe({ x: 540, y: 700 }, { x: 540, y: 1700 }, 260);
        } else if (firstBindBtn.bounds.bottom > 2100) {
          actions.swipe({ x: 540, y: 1750 }, { x: 540, y: 800 }, 260);
        } else {
          tappedLoginOnly = true;
          actions.tapNode(firstBindBtn);
        }
        return false;
      }
      const hasFirstBindPanel = current.some(
        (n) =>
          hasNodeId(n, "connect-non-empty-target-panel") ||
          hasNodeId(n, "connect-empty-target-panel"),
      );
      if ((stillOnConnect || hasFirstBindPanel) && missingScrollAttempts < 8) {
        const scrollDownTowardTop =
          missingScrollAttempts < 3 || (missingScrollAttempts >= 5 && missingScrollAttempts < 7);
        missingScrollAttempts += 1;
        if (scrollDownTowardTop) {
          actions.swipe({ x: 540, y: 700 }, { x: 540, y: 1700 }, 260);
        } else {
          actions.swipe({ x: 540, y: 1750 }, { x: 540, y: 800 }, 260);
        }
      }
    }
    return false;
  }, stepTimeoutMs);
  if (!connected) {
    throw new Error("Timed out completing first-bind connect from local_only initial screen");
  }
  // Explicit MainActivity launch avoids replaying the one-shot `ACTION_VIEW` (`inkade://connect`)
  // deep link during subsequent configuration-change Activity recreations.
  actions.forceStopApp();
  actions.launchApp();
  const relaunched = await actions.waitForCondition(
    () =>
      hasAnyNodeId(actions.dumpUiNodes(), MAIN_NAV_ANCHOR_IDS) &&
      server.proxy.getStats().activeConnections >= 1,
    stepTimeoutMs,
  );
  if (!relaunched) {
    throw new Error(
      "Timed out confirming authenticated main nav and active SSE after clearing connect ACTION_VIEW intent",
    );
  }
}

async function runAllAndroidScenarios(
  ctx: ScenarioRunContext,
): Promise<Record<string, MobileScenarioEvidence>> {
  const scenarios: Record<string, MobileScenarioEvidence> = {};
  ctx.assertWithinBudget?.();
  ctx.actions.clearAppData();
  ctx.actions.launchApp();
  await ensureInitialConnectedSession(ctx);
  scenarios["mobile-android-1"] = await runMobileAndroid1Scenario(ctx);
  ctx.assertWithinBudget?.();
  scenarios["mobile-android-3"] = await runMobileAndroid3Scenario(ctx);
  ctx.assertWithinBudget?.();
  scenarios["mobile-android-2"] = await runMobileAndroid2Scenario(ctx);
  ctx.assertWithinBudget?.();
  scenarios["mobile-android-4"] = await runMobileAndroid4Scenario(ctx);
  ctx.assertWithinBudget?.();
  scenarios["mobile-android-5"] = await runMobileAndroid5Scenario(ctx);
  ctx.assertWithinBudget?.();
  return scenarios;
}

/**
 * Isolated Android emulator driver: enforces non-5554 serial, verifies AVD identity and installed
 * APK SHA-256, fronts an isolated Inkade server with the SSE-observing proxy, drives all five
 * release scenarios (53 checks), and unconditionally restores device settings & tears down in `finally`.
 */
export async function runIsolatedAndroidDriver(
  options: IsolatedDriverOptions,
): Promise<MobileReleaseEvidence> {
  assertIsolatedTestDevice(options.serial, options.avdName);
  const apkAbs = resolve(options.apkPath);
  if (!existsSync(apkAbs)) {
    throw new Error(`APK not found: ${apkAbs}`);
  }
  const runner = options.adbRunner ?? createSystemAdbRunner();
  const budgetMs = options.timeoutMs ?? DEFAULT_DEVICE_BUDGET_MS;
  const runId = options.runId ?? `${Date.now().toString(36)}`;
  const ownsServer = options.serverSession === undefined;
  let serverSession: IsolatedServerSession | null = options.serverSession ?? null;
  let baseline: DeviceBaselineSettings | null = null;
  let reversePort: number | null = null;
  let timedOut = false;

  const watchdog = setTimeout(() => {
    timedOut = true;
    if (ownsServer && serverSession !== null) {
      void serverSession.stop();
    }
  }, budgetMs);
  watchdog.unref();

  try {
    const { apkSha256, artifactMatches } = verifyDeviceAndArtifact(
      runner,
      options.serial,
      options.avdName,
      apkAbs,
    );
    baseline = captureDeviceBaselineSettings(runner, options.serial);
    const candidate = options.candidateOverride ?? readGitCandidate(REPO_ROOT);

    if (!serverSession) {
      serverSession = await startIsolatedServerSession({
        repoRoot: REPO_ROOT,
        runId,
        serverEntryPath: options.serverEntryPath,
      });
    }
    reversePort = serverSession.port;
    runner.run(options.serial, ["reverse", `tcp:${reversePort}`, `tcp:${reversePort}`]);

    const actions = createMobileDeviceActions(runner, options.serial, {
      sleep: options.sleepFn,
      pollIntervalMs: options.pollIntervalMs,
    });
    const capturedBaseline = baseline;
    const ctx: ScenarioRunContext = {
      actions,
      server: serverSession,
      artifactMatches,
      runId,
      stepTimeoutMs: options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS,
      baselineFontScale: capturedBaseline.fontScale,
      baselineAppLocales: capturedBaseline.appLocales,
      restoreBaseline: () => {
        const restoreErrors = restoreDeviceBaselineSettings(runner, options.serial, capturedBaseline);
        if (restoreErrors.length > 0) {
          process.stderr.write(`[mobile-verify] baseline restore warnings: ${restoreErrors.join(" | ")}\n`);
        }
      },
      assertWithinBudget: () => {
        if (timedOut) {
          throw new Error(`Android verification exceeded ${budgetMs}ms watchdog budget`);
        }
      },
    };

    const scenarios = await runAllAndroidScenarios(ctx);
    if (timedOut) {
      throw new Error(`Android verification exceeded ${budgetMs}ms watchdog budget`);
    }

    const evidence: MobileReleaseEvidence = {
      schemaVersion: 1,
      head: candidate.head,
      sourceTree: candidate.sourceTree,
      apkSha256,
      device: options.serial,
      avdName: options.avdName,
      control: artifactMatches,
      collectedAt: new Date().toISOString(),
      scenarios,
    };
    mkdirSync(resolve(options.outputPath, ".."), { recursive: true });
    writeFileSync(options.outputPath, JSON.stringify(evidence, null, 2));
    return evidence;
  } finally {
    clearTimeout(watchdog);
    const cleanupErrors: string[] = [];
    if (baseline !== null) {
      cleanupErrors.push(...restoreDeviceBaselineSettings(runner, options.serial, baseline));
    }
    if (reversePort !== null) {
      try {
        runner.run(options.serial, ["reverse", "--remove", `tcp:${reversePort}`], 10_000);
      } catch (err) {
        cleanupErrors.push(`reverse --remove: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (ownsServer && serverSession !== null) {
      try {
        await serverSession.stop();
      } catch (err) {
        cleanupErrors.push(`server stop: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (cleanupErrors.length > 0) {
      process.stderr.write(`[mobile-verify] cleanup warnings: ${cleanupErrors.join(" | ")}\n`);
    }
  }
}

function parseCliArgs(argv: readonly string[]): Record<string, string | boolean> {
  const opts: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--verify-only") {
      opts.verifyOnly = true;
      continue;
    }
    if (
      arg === "--device" ||
      arg === "--avd" ||
      arg === "--apk" ||
      arg === "--out" ||
      arg === "--evidence" ||
      arg === "--scenario" ||
      arg === "--server-entry"
    ) {
      const value = argv[++i];
      if (!value) throw new Error(`Missing value for ${arg}`);
      opts[arg.slice(2)] = value;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

if (import.meta.main) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.verifyOnly) {
      const evidencePath = typeof opts.evidence === "string" ? opts.evidence : "";
      if (!evidencePath) throw new Error("Expected --evidence <path> with --verify-only");
      const raw = readFileSync(resolve(evidencePath), "utf8");
      const parsed = parseMobileReleaseEvidence(raw);
      if (!parsed.ok) {
        console.log(JSON.stringify({ status: "BLOCKED", reason: parsed.reason }));
        process.exitCode = 2;
      } else {
        const candidate = readGitCandidate(REPO_ROOT);
        const targets =
          typeof opts.scenario === "string"
            ? [opts.scenario]
            : [...MOBILE_RELEASE_SCENARIO_PROBES.keys()];
        const results = targets.map((scenario) => ({
          scenario,
          ...assessMobileReleaseEvidence(parsed.value, candidate, scenario, true),
        }));
        const passed = results.every((r) => r.status === "PASS");
        console.log(JSON.stringify({ candidate, results, passed }, null, 2));
        process.exitCode = passed ? 0 : 1;
      }
    } else {
      const serial = resolveIsolatedTestDeviceSerial(
        typeof opts.device === "string" ? opts.device : undefined,
      );
      const avdName = typeof opts.avd === "string" ? opts.avd : DEFAULT_ISOLATED_AVD_NAME;
      const apkPath =
        typeof opts.apk === "string"
          ? opts.apk
          : join(REPO_ROOT, "apps/mobile/android/app/build/outputs/apk/release/app-release.apk");
      const outputPath =
        typeof opts.out === "string" ? opts.out : join(REPO_ROOT, "coverage/mobile-evidence.json");
      const evidence = await runIsolatedAndroidDriver({
        serial,
        avdName,
        apkPath,
        outputPath,
        ...(typeof opts["server-entry"] === "string"
          ? { serverEntryPath: opts["server-entry"] }
          : {}),
      });
      console.log(
        JSON.stringify(
          {
            status: "COLLECTED",
            outputPath,
            device: evidence.device,
            apkSha256: evidence.apkSha256,
            scenarioCount: Object.keys(evidence.scenarios).length,
          },
          null,
          2,
        ),
      );
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "mobile verification failed";
    console.log(JSON.stringify({ status: "BLOCKED", reason }));
    process.exitCode = 2;
  }
}
