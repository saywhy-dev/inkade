import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { REPO_ROOT } from "./lib/exec-parallel.ts";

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

const MOBILE_APP_ID = "app.inkade.mobile";
const DEFAULT_ISOLATED_AVD_NAME = "InkadeA1";
const DEFAULT_DEVICE_BUDGET_MS = 330_000;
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
    throw new Error("Missing Android test device serial");
  }
  if (trimmed === "emulator-5554" || /(?:^|:)5554$/.test(trimmed)) {
    throw new Error(`Forbidden Android device serial "${trimmed}": port 5554 is strictly reserved`);
  }
  if (!EMULATOR_SERIAL_RE.test(trimmed)) {
    throw new Error(
      `Invalid Android test device "${trimmed}": only isolated emulator-<port> serials are permitted`,
    );
  }
  if (avdName !== undefined) {
    const cleanAvd = avdName.trim();
    if (!cleanAvd || !SAFE_AVD_NAME_RE.test(cleanAvd)) {
      throw new Error(`Invalid AVD name "${avdName}"`);
    }
  }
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

function resolveAdbBinary(): string {
  const explicit = process.env.INKADE_ADB_PATH?.trim();
  if (explicit) return explicit;
  const sdkRoot = process.env.ANDROID_HOME?.trim() || process.env.ANDROID_SDK_ROOT?.trim();
  if (sdkRoot) {
    const candidate = join(sdkRoot, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb");
    if (existsSync(candidate)) return candidate;
  }
  const found = Bun.which(process.platform === "win32" ? "adb.exe" : "adb");
  if (found) return found;
  throw new Error("Android platform-tools binary not found; set INKADE_ADB_PATH or ANDROID_HOME");
}

function runAdb(serial: string, args: readonly string[], timeoutMs = 15_000): string {
  const res = spawnSync(resolveAdbBinary(), ["-s", serial, ...args], {
    encoding: "utf8",
    timeout: timeoutMs,
  });
  if (res.status !== 0) {
    throw new Error(`adb ${args[0] ?? ""} failed: ${res.stderr.trim().slice(-200)}`);
  }
  return res.stdout.trim();
}

function terminateChildServer(child: ChildProcess | null): void {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  const forceKill = setTimeout(() => {
    if (child.exitCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Process already exited before SIGKILL fired.
      }
    }
  }, 5_000);
  forceKill.unref();
}

export interface IsolatedDriverOptions {
  readonly serial: string;
  readonly avdName: string;
  readonly apkPath: string;
  readonly outputPath: string;
  readonly serverEntryPath?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

/**
 * Isolated Android emulator driver guard: enforces non-5554 serial, verifies AVD identity &
 * installed APK SHA-256, runs under a hard watchdog timer, and always cleans `adb reverse` and
 * any spawned local server in `finally`.
 */
async function runIsolatedAndroidDriver(
  options: IsolatedDriverOptions,
): Promise<MobileReleaseEvidence> {
  assertIsolatedTestDevice(options.serial, options.avdName);
  const apkAbs = resolve(options.apkPath);
  if (!existsSync(apkAbs)) {
    throw new Error(`APK not found: ${apkAbs}`);
  }
  const budgetMs = options.timeoutMs ?? DEFAULT_DEVICE_BUDGET_MS;
  let serverProc: ChildProcess | null = null;
  let reversePort: number | null = null;
  let timedOut = false;

  const watchdog = setTimeout(() => {
    timedOut = true;
    terminateChildServer(serverProc);
  }, budgetMs);
  watchdog.unref();

  try {
    const reportedAvd = runAdb(options.serial, ["emu", "avd", "name"]).split(/\r?\n/, 1)[0]?.trim();
    if (reportedAvd !== options.avdName) {
      throw new Error(`Expected AVD "${options.avdName}", got "${reportedAvd ?? ""}"`);
    }
    const bootCompleted = runAdb(options.serial, ["shell", "getprop", "sys.boot_completed"]);
    if (bootCompleted !== "1") {
      throw new Error(`Device "${options.serial}" is not booted (sys.boot_completed=${bootCompleted})`);
    }
    const apkBytes = readFileSync(apkAbs);
    const apkSha256 = createHash("sha256").update(apkBytes).digest("hex");
    const candidate = readGitCandidate(REPO_ROOT);

    if (options.serverEntryPath) {
      const entryAbs = resolve(options.serverEntryPath);
      serverProc = spawn(process.execPath, ["run", entryAbs], {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const port = await new Promise<number>((resolvePort, rejectPort) => {
        const timer = setTimeout(() => rejectPort(new Error("Timed out waiting for isolated server port")), 15_000);
        serverProc?.stdout?.setEncoding("utf8");
        serverProc?.stdout?.on("data", (chunk: string) => {
          const match = /PORT=(\d+)/.exec(chunk);
          if (match?.[1]) {
            clearTimeout(timer);
            resolvePort(Number.parseInt(match[1], 10));
          }
        });
        serverProc?.once("exit", (code) => {
          clearTimeout(timer);
          rejectPort(new Error(`Isolated server exited prematurely with code ${code ?? "null"}`));
        });
      });
      reversePort = port;
      runAdb(options.serial, ["reverse", `tcp:${port}`, `tcp:${port}`]);
    }

    const installOut = runAdb(options.serial, ["install", "-r", "-g", apkAbs], 60_000);
    if (!installOut.includes("Success")) {
      throw new Error(`APK install failed: ${installOut.slice(-160)}`);
    }
    const pkgPath = runAdb(options.serial, ["shell", "pm", "path", MOBILE_APP_ID]).replace(/^package:/, "");
    if (!pkgPath.startsWith("/data/app/")) {
      throw new Error(`Unexpected installed APK path: ${pkgPath}`);
    }
    const installedSha = runAdb(options.serial, ["shell", "sha256sum", pkgPath]).split(/\s+/, 1)[0] ?? "";
    const artifactMatches = installedSha === apkSha256;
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
      scenarios: {
        "mobile-android-1": { control: artifactMatches, checks: { artifactMatches } },
      },
    };
    mkdirSync(resolve(options.outputPath, ".."), { recursive: true });
    writeFileSync(options.outputPath, JSON.stringify(evidence, null, 2));
    return evidence;
  } finally {
    clearTimeout(watchdog);
    if (reversePort !== null) {
      try {
        spawnSync(resolveAdbBinary(), ["-s", options.serial, "reverse", "--remove", `tcp:${reversePort}`], {
          encoding: "utf8",
          timeout: 10_000,
        });
      } catch {
        // Best-effort cleanup when platform-tools became unavailable mid-run.
      }
    }
    terminateChildServer(serverProc);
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
      const serial = typeof opts.device === "string" ? opts.device : "";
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
      console.log(JSON.stringify({ status: "COLLECTED", outputPath, device: evidence.device, apkSha256: evidence.apkSha256 }, null, 2));
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "mobile verification failed";
    console.log(JSON.stringify({ status: "BLOCKED", reason }));
    process.exitCode = 2;
  }
}
