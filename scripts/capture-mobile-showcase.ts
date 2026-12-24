#!/usr/bin/env bun
/**
 * Reproducible Inkade Mobile README showcase generator for isolated Android emulators.
 *
 * Strictly enforces non-5554 isolation (refuses `emulator-5554` or non-emulator serials),
 * boots an ephemeral local Inkade server per locale, seeds rich en-US / zh-CN content,
 * enables Android System UI Demo Mode (09:41, full battery/Wi-Fi, clean notifications),
 * captures 5 native screens per locale into `docs/assets/showcase/[zh-CN/]mobile/`, and
 * composites high-DPI dark-stage showcase banners matching the web showcase aesthetic.
 *
 * Usage:
 *   bun run scripts/capture-mobile-showcase.ts --apk /path/to/app-release.apk
 *   bun run scripts/capture-mobile-showcase.ts --apk /path/to/app-release.apk --locale en-US
 *   bun run scripts/capture-mobile-showcase.ts --compose-only
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import {
  formatLocalIsoDate,
  shiftLocalCalendarDate,
} from "../packages/core/src/index.ts";
import { createInkadeClient } from "../packages/sdk/src/index.ts";
import {
  createMobileDeviceActions,
  createSystemAdbRunner,
  hasNodeId,
  matchesNodeLabel,
  MOBILE_APP_ID,
  type AdbRunner,
  type UiNode,
} from "./lib/mobile-android-adb.ts";
import { seedShowcase } from "./seed-showcase.ts";
import { assertIsolatedTestDevice } from "./verify-mobile-release.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const DEFAULT_SERIAL = "emulator-5556";
const DEFAULT_AVD = "InkadeA1";
const DEFAULT_WATCHDOG_MS = 360_000;
const STEP_TIMEOUT_MS = 25_000;

type ShowcaseLocale = "en-US" | "zh-CN";
type MobileShotId = "daily" | "tasks" | "inbox" | "library" | "reader";

const SHOT_ORDER: readonly MobileShotId[] = [
  "daily",
  "tasks",
  "inbox",
  "library",
  "reader",
];

interface LocaleCopy {
  readonly locale: ShowcaseLocale;
  readonly outRelDir: string;
  readonly compositeRelPath: string;
  readonly title: string;
  readonly subtitle: string;
  readonly footer: string;
  readonly labels: Readonly<Record<MobileShotId, { readonly tag: string; readonly title: string }>>;
  readonly extraTasks: readonly {
    readonly title: string;
    readonly dayOffset: number;
    readonly priority: "p1" | "p2" | "p3";
    readonly durationMin: number;
    readonly completed?: boolean;
  }[];
}

const LOCALE_COPY: Readonly<Record<ShowcaseLocale, LocaleCopy>> = {
  "en-US": {
    locale: "en-US",
    outRelDir: "docs/assets/showcase/mobile",
    compositeRelPath: "docs/assets/showcase/mobile-showcase.png",
    title: "Inkade Mobile · Native-First Shell × Local-First Sync V4",
    subtitle: "Expo Router · React Native · expo-sqlite Dual-Zone Store · Bundled @inkade/editor-host",
    footer: "Zero remote JS hot-updates (App Store 2.5.2 / 4.7.2) · Android GPU glass & iOS Liquid Glass · Local-only vault & Keychain/Keystore",
    labels: {
      daily: { tag: "DAILY", title: "Focus & Outline Stream" },
      tasks: { tag: "TASKS", title: "Native Task Workbench" },
      inbox: { tag: "INBOX", title: "Clips & Swipe Triage" },
      library: { tag: "LIBRARY", title: "Spaces, Docs & Highlights" },
      reader: { tag: "READER", title: "Offline Editor Canvas" },
    },
    extraTasks: [
      { title: "Review Sync V4 offline queue metrics #sync", dayOffset: 0, priority: "p1", durationMin: 30 },
      { title: "Test Android Share Extension PDF staging #mobile", dayOffset: 0, priority: "p2", durationMin: 25 },
      { title: "Draft release checklist for iOS WidgetKit #release", dayOffset: 0, priority: "p2", durationMin: 20, completed: true },
      { title: "Verify Keystore wipe on token revocation #security", dayOffset: 0, priority: "p1", durationMin: 35 },
    ],
  },
  "zh-CN": {
    locale: "zh-CN",
    outRelDir: "docs/assets/showcase/zh-CN/mobile",
    compositeRelPath: "docs/assets/showcase/zh-CN/mobile-showcase.png",
    title: "Inkade 移动端 · Native-First 原生壳 × 本地优先 Sync V4",
    subtitle: "Expo Router · React Native · expo-sqlite 双区引擎 · 独立离线 @inkade/editor-host",
    footer: "零远程 JS 热更新（App Store 2.5.2 / 4.7.2）· Android GPU 玻璃与 iOS Liquid Glass · 纯离线 local_only 库与 Keychain/Keystore",
    labels: {
      daily: { tag: "今日", title: "焦点与大纲记录流" },
      tasks: { tag: "任务", title: "原生任务工作台" },
      inbox: { tag: "收件箱", title: "剪藏与左滑分拣" },
      library: { tag: "资料库", title: "空间、文档与高亮流" },
      reader: { tag: "阅读器", title: "离线编辑画布" },
    },
    extraTasks: [
      { title: "复核 Sync V4 离线队列指标 #sync", dayOffset: 0, priority: "p1", durationMin: 30 },
      { title: "验证 Android 系统分享 PDF 暂存 #mobile", dayOffset: 0, priority: "p2", durationMin: 25 },
      { title: "整理 iOS WidgetKit 发版检查清单 #release", dayOffset: 0, priority: "p2", durationMin: 20, completed: true },
      { title: "演练令牌吊销时 5 步物理擦除 #security", dayOffset: 0, priority: "p1", durationMin: 35 },
    ],
  },
};

function log(msg: string): void {
  process.stderr.write(`[mobile-showcase] ${msg}\n`);
}

function resolvePortFromSerial(serial: string): number {
  const match = /^emulator-(\d+)$/.exec(serial.trim());
  if (!match?.[1]) throw new Error(`Expected emulator-<port> serial, got "${serial}"`);
  return Number.parseInt(match[1], 10);
}

function allocateFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", rejectPort);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => rejectPort(new Error("Failed to allocate loopback port")));
        return;
      }
      const bound = addr.port;
      srv.close((err) => (err ? rejectPort(err) : resolvePort(bound)));
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`);
      if (res.ok) return;
    } catch {
      // Server booting
    }
    await Bun.sleep(150);
  }
  throw new Error(`Timed out waiting for isolated server health on ${baseUrl}`);
}

interface EphemeralServer {
  readonly port: number;
  readonly baseUrl: string;
  readonly heroDocId: string;
  stop(): Promise<void>;
}

async function startSeededServer(locale: ShowcaseLocale): Promise<EphemeralServer> {
  const tempDir = mkdtempSync(join(tmpdir(), `inkade-mobile-showcase-${locale}-`));
  const port = await allocateFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc: ChildProcess = spawn(
    process.execPath,
    ["run", join(REPO_ROOT, "apps/server/src/index.ts")],
    {
      cwd: REPO_ROOT,
      stdio: ["ignore", "ignore", "pipe"],
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        INKADE_DB_PATH: join(tempDir, "inkade.db"),
        INKADE_DATA_DIR: join(tempDir, "data"),
        INKADE_LOCAL_AUTO_AUTH: "true",
        INKADE_ALLOW_SIGNUP: "false",
        INKADE_AUTH_SECRET: randomBytes(24).toString("hex"),
      },
    },
  );

  let stderrTail = "";
  proc.stderr?.setEncoding("utf8");
  proc.stderr?.on("data", (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-1200);
  });

  const stop = async (): Promise<void> => {
    if (proc.exitCode === null) {
      if (!proc.killed) {
        proc.kill("SIGTERM");
      }
      await new Promise<void>((resolveExit) => {
        const timer = setTimeout(() => {
          if (proc.exitCode === null && !proc.killed) {
            proc.kill("SIGKILL");
          }
          resolveExit();
        }, 4000);
        timer.unref();
        proc.once("exit", () => {
          clearTimeout(timer);
          resolveExit();
        });
      });
    }
    rmSync(tempDir, { recursive: true, force: true });
  };

  try {
    await waitForHealth(baseUrl);
    const seeded = await seedShowcase({
      baseUrl,
      workspacePath: REPO_ROOT,
      locale,
    });
    const rawHeroDocId = seeded.heroDocId;
    if (typeof rawHeroDocId !== "string" || !rawHeroDocId) {
      throw new Error(`seedShowcase(${locale}) did not return heroDocId`);
    }
    const heroDocId = rawHeroDocId;

    // Add today-scheduled tasks so Daily Focus and Tasks views feel populated and authentic.
    const client = createInkadeClient({ baseUrl });
    const spaces = await client.spaces.list();
    const projectsSpace = spaces.find((s) => s.slug === "projects") ?? spaces[0];
    if (projectsSpace) {
      const now = new Date();
      const todayIso = formatLocalIsoDate(now);
      for (const item of LOCALE_COPY[locale].extraTasks) {
        const created = await client.tasks.create({
          title: item.title,
          spaceId: projectsSpace.id,
          scheduledDate: formatLocalIsoDate(shiftLocalCalendarDate(now, item.dayOffset)),
          priority: item.priority,
          durationMin: item.durationMin,
          parseQuickSyntax: true,
          referenceDate: todayIso,
        });
        if (item.completed) {
          await client.tasks.update(created.id, { completed: true });
        }
      }
    }

    return { port, baseUrl, heroDocId, stop };
  } catch (err) {
    await stop();
    throw new Error(
      `Failed to start seeded server (${locale}): ${err instanceof Error ? err.message : String(err)}${stderrTail ? `\n${stderrTail}` : ""}`,
    );
  }
}

function resolveAdbBinary(): string {
  const sdkRoot = process.env.ANDROID_HOME?.trim() || process.env.ANDROID_SDK_ROOT?.trim();
  if (sdkRoot) {
    const candidate = join(sdkRoot, "platform-tools", "adb");
    if (existsSync(candidate)) return candidate;
  }
  const found = Bun.which("adb");
  if (found) return found;
  throw new Error("adb binary not found; export ANDROID_HOME");
}

function capturePngFromDevice(serial: string, outPath: string): void {
  const adbBin = resolveAdbBinary();
  const proc = Bun.spawnSync([adbBin, "-s", serial, "exec-out", "screencap", "-p"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0 || proc.stdout.byteLength < 1024) {
    throw new Error(
      `screencap failed on ${serial}: exit=${proc.exitCode} bytes=${proc.stdout.byteLength} err=${proc.stderr.toString().trim()}`,
    );
  }
  // Verify PNG magic signature before saving.
  const magic = proc.stdout.subarray(0, 8);
  const expected = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!magic.equals(expected)) {
    throw new Error(`screencap on ${serial} did not return valid PNG bytes`);
  }
  writeFileSync(outPath, proc.stdout);
}

function runAdbBestEffort(
  serial: string,
  args: readonly string[],
  timeoutMs: number,
): { readonly ok: boolean; readonly stderr: string } {
  const proc = Bun.spawnSync([resolveAdbBinary(), "-s", serial, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: timeoutMs,
  });
  return {
    ok: proc.exitCode === 0,
    stderr: proc.stderr.toString("utf8").trim(),
  };
}

function enterDemoMode(serial: string): void {
  const cmds: readonly (readonly string[])[] = [
    ["shell", "settings", "put", "global", "sysui_demo_allowed", "1"],
    ["shell", "am", "broadcast", "-a", "com.android.systemui.demo", "-e", "command", "enter"],
    ["shell", "am", "broadcast", "-a", "com.android.systemui.demo", "-e", "command", "clock", "-e", "hhmm", "0941"],
    ["shell", "am", "broadcast", "-a", "com.android.systemui.demo", "-e", "command", "battery", "-e", "level", "100", "-e", "plugged", "false"],
    ["shell", "am", "broadcast", "-a", "com.android.systemui.demo", "-e", "command", "network", "-e", "wifi", "show", "-e", "level", "4", "-e", "mobile", "hide", "-e", "nosim", "hide"],
    ["shell", "am", "broadcast", "-a", "com.android.systemui.demo", "-e", "command", "notifications", "-e", "visible", "false"],
    ["shell", "am", "broadcast", "-a", "com.android.systemui.demo", "-e", "command", "status", "-e", "volume", "hide", "-e", "alarm", "hide", "-e", "bluetooth", "hide", "-e", "mute", "hide", "-e", "speakerphone", "hide"],
  ];
  for (const args of cmds) {
    const res = runAdbBestEffort(serial, args, 10_000);
    if (!res.ok) {
      log(`demo mode hint (${args.slice(3, 6).join(" ")}): ${res.stderr}`);
    }
  }
}

function exitDemoMode(serial: string): void {
  runAdbBestEffort(
    serial,
    ["shell", "am", "broadcast", "-a", "com.android.systemui.demo", "-e", "command", "exit"],
    8_000,
  );
  runAdbBestEffort(serial, ["shell", "settings", "put", "global", "sysui_demo_allowed", "0"], 8_000);
}

function dismissAutofillIfPresent(actions: ReturnType<typeof createMobileDeviceActions>, nodes: readonly UiNode[]): void {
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

async function connectAppToServer(
  actions: ReturnType<typeof createMobileDeviceActions>,
  baseUrl: string,
  locale: ShowcaseLocale,
): Promise<void> {
  const ready = await actions.waitForNode(
    (n) =>
      hasNodeId(n, "connect-auth-mode-segmented") ||
      hasNodeId(n, "tab-btn-daily") ||
      hasNodeId(n, "daily-header") ||
      hasNodeId(n, "inbox-header") ||
      hasNodeId(n, "library-header"),
    { timeoutMs: STEP_TIMEOUT_MS, label: "connect or tabs screen" },
  );
  if (!ready) throw new Error("Timed out waiting for initial Inkade screen");

  if (!hasNodeId(ready, "connect-auth-mode-segmented")) {
    // S4.3b defaults fresh installs to local_only mode on Daily; open /connect explicitly
    // so showcase captures bind to the isolated seeded server instead of an empty local vault.
    actions.openDeepLink("inkade://connect");
    const connectReady = await actions.waitForNode(
      (n) => hasNodeId(n, "connect-auth-mode-segmented"),
      { timeoutMs: STEP_TIMEOUT_MS, label: "connect screen after local_only launch" },
    );
    if (!connectReady) throw new Error("Timed out opening inkade://connect from local_only launch");
  }

  {
    const initialNodes = actions.dumpUiNodes();
    const urlInput =
      initialNodes.find((n) => hasNodeId(n, "connect-server-url-input")) ??
      initialNodes.find((n) => n.className === "android.widget.EditText");
    if (!urlInput) throw new Error("Could not locate connect-server-url-input");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      actions.tapNode(urlInput);
      await actions.sleep(500);
      actions.typeText(baseUrl, true);
      await actions.sleep(450);
      const typed = actions.dumpUiNodes().find((n) => hasNodeId(n, "connect-server-url-input"));
      if (typed && typed.text.includes("127.0.0.1")) break;
      const gotText = typed ? typed.text : "(missing)";
      log(`connect URL input retry #${attempt + 1} (got=${JSON.stringify(gotText)})`);
    }
    actions.pressKey("KEYCODE_BACK");
    await actions.sleep(350);

    const localAutoBtn = await actions.waitForNode(
      (n) =>
        hasNodeId(n, "connect-auth-mode-local-auto") ||
        hasNodeId(n, "connect-auth-mode-local_auto") ||
        (n.clickable && matchesNodeLabel(n, /^(Local(\s+Auto)?|本地免密|免密直连|Local)$/i)),
      { timeoutMs: STEP_TIMEOUT_MS, label: "local-auto segment" },
    );
    if (localAutoBtn) {
      actions.tapNode(localAutoBtn);
    }
    await actions.sleep(350);

    const isSubmit = (n: UiNode): boolean =>
      hasNodeId(n, "connect-submit-btn") ||
      (n.clickable && matchesNodeLabel(n, /Connect|连接|Verify/i));
    let submitBtn = actions.dumpUiNodes().find(isSubmit) ?? null;
    if (!submitBtn) {
      actions.swipe({ x: 540, y: 1800 }, { x: 540, y: 900 }, 260);
      submitBtn = await actions.waitForNode(isSubmit, {
        timeoutMs: STEP_TIMEOUT_MS,
        label: "connect submit button",
      });
    }
    if (!submitBtn) throw new Error("Could not locate connect-submit-btn");
    actions.tapNode(submitBtn);
  }

  let tappedLoginOnly = false;
  const connected = await actions.waitForCondition(() => {
    const current = actions.dumpUiNodes();
    dismissAutofillIfPresent(actions, current);
    const loginOnlyBtn = current.find(
      (n) =>
        hasNodeId(n, "connect-non-empty-login-only-btn") ||
        hasNodeId(n, "connect-empty-login-only-btn"),
    );
    if (!tappedLoginOnly && loginOnlyBtn) {
      if (loginOnlyBtn.bounds.bottom > 2240 || loginOnlyBtn.bounds.bottom <= loginOnlyBtn.bounds.top) {
        actions.swipe({ x: 540, y: 1850 }, { x: 540, y: 900 }, 260);
        return false;
      }
      tappedLoginOnly = true;
      actions.tapNode(loginOnlyBtn);
      return false;
    }
    if (
      !tappedLoginOnly &&
      current.some(
        (n) =>
          hasNodeId(n, "connect-non-empty-target-panel") ||
          hasNodeId(n, "connect-empty-target-panel"),
      )
    ) {
      actions.swipe({ x: 540, y: 1850 }, { x: 540, y: 900 }, 260);
      return false;
    }
    const stillOnConnect = current.some((n) => hasNodeId(n, "connect-auth-mode-segmented"));
    return (
      !stillOnConnect &&
      current.some(
        (n) => hasNodeId(n, "tab-btn-daily") || hasNodeId(n, "daily-header") || hasNodeId(n, "tasks-header"),
      )
    );
  }, STEP_TIMEOUT_MS);
  if (!connected) throw new Error(`Failed to connect app to ${baseUrl} (${locale})`);

  // Ensure the in-app language matches the target locale cleanly (Settings toggle avoids CJK IME
  // mangling `adb shell input text` ASCII punctuation during initial Connect).
  const targetBtnId = `settings-language-${locale}`;
  const currentNodes = actions.dumpUiNodes();
  const sampleText = currentNodes.map((n) => `${n.text} ${n.contentDesc}`).join(" ");
  const looksChinese = /[\u4e00-\u9fff]/.test(sampleText);
  const needsSwitch = (locale === "zh-CN" && !looksChinese) || (locale === "en-US" && looksChinese);
  if (needsSwitch) {
    log(`switching in-app locale to ${locale} via Settings`);
    const settingsBtn = currentNodes.find((n) =>
      hasNodeId(n, "daily-settings-btn") || hasNodeId(n, "inbox-settings-btn") || hasNodeId(n, "library-settings-btn") || hasNodeId(n, "tasks-settings-btn"),
    );
    if (settingsBtn) {
      actions.tapNode(settingsBtn);
      const settingsReady = await actions.waitForNode((n) => hasNodeId(n, "settings-hub-screen"), {
        timeoutMs: 12_000,
        label: "settings-hub-screen",
      });
      if (settingsReady) {
        let langBtn = actions.dumpUiNodes().find((n) => hasNodeId(n, targetBtnId)) ?? null;
        if (!langBtn) {
          actions.swipe({ x: 540, y: 1800 }, { x: 540, y: 700 }, 260);
          langBtn = await actions.waitForNode((n) => hasNodeId(n, targetBtnId), {
            timeoutMs: 10_000,
            label: targetBtnId,
          });
        }
        if (langBtn) {
          actions.tapNode(langBtn);
          await actions.sleep(800);
        }
        actions.pressKey("KEYCODE_BACK");
        await actions.sleep(700);
      }
    }
  }
}

async function tapTabAndCapture(params: {
  readonly actions: ReturnType<typeof createMobileDeviceActions>;
  readonly serial: string;
  readonly tabId: string;
  readonly headerId: string;
  readonly outPath: string;
  readonly settleMs?: number;
}): Promise<void> {
  const { actions, serial, tabId, headerId, outPath, settleMs = 1800 } = params;
  const tabBtn = await actions.waitForNode((n) => hasNodeId(n, tabId), {
    timeoutMs: STEP_TIMEOUT_MS,
    label: tabId,
  });
  if (!tabBtn) throw new Error(`Missing tab button ${tabId}`);
  actions.tapNode(tabBtn);
  const header = await actions.waitForNode((n) => hasNodeId(n, headerId), {
    timeoutMs: STEP_TIMEOUT_MS,
    label: headerId,
  });
  if (!header) throw new Error(`Timed out waiting for ${headerId}`);
  await actions.sleep(settleMs);
  // Dismiss any transient keyboard before shooting.
  const winOut = actions.runner.run(serial, ["shell", "dumpsys", "input_method"], 8_000);
  if (/mInputShown=true/.test(winOut)) {
    actions.pressKey("KEYCODE_BACK");
    await actions.sleep(400);
  }
  capturePngFromDevice(serial, outPath);
}

async function captureLocaleShots(params: {
  readonly runner: AdbRunner;
  readonly serial: string;
  readonly locale: ShowcaseLocale;
  readonly apkPath: string;
}): Promise<void> {
  const { runner, serial, locale } = params;
  const copy = LOCALE_COPY[locale];
  const outDir = join(REPO_ROOT, copy.outRelDir);
  mkdirSync(outDir, { recursive: true });

  log(`starting isolated seeded server for ${locale}`);
  const server = await startSeededServer(locale);
  let reverseMapped = false;
  try {
    runner.run(serial, ["reverse", `tcp:${server.port}`, `tcp:${server.port}`]);
    reverseMapped = true;

    const actions = createMobileDeviceActions(runner, serial, { pollIntervalMs: 350 });
    actions.clearAppData();
    // Always bootstrap the app locale as en-US first so Android's CJK IME never converts ASCII
    // URL characters into full-width punctuation during Connect, then switch in-app via Settings.
    const localeRes = runAdbBestEffort(
      serial,
      ["shell", "cmd", "locale", "set-app-locales", MOBILE_APP_ID, "--locales", "en-US"],
      10_000,
    );
    if (!localeRes.ok) {
      log(`set-app-locales warning: ${localeRes.stderr}`);
    }
    actions.launchApp();
    await connectAppToServer(actions, server.baseUrl, locale);

    // 1. Daily
    log(`[${locale}] capturing daily.png`);
    await tapTabAndCapture({
      actions,
      serial,
      tabId: "tab-btn-daily",
      headerId: "daily-header",
      outPath: join(outDir, "daily.png"),
      settleMs: 2600,
    });

    // 2. Tasks
    log(`[${locale}] capturing tasks.png`);
    await tapTabAndCapture({
      actions,
      serial,
      tabId: "tab-btn-tasks",
      headerId: "tasks-header",
      outPath: join(outDir, "tasks.png"),
      settleMs: 2000,
    });

    // 3. Inbox — select the populated Clips segment instead of an empty Pending view
    log(`[${locale}] capturing inbox.png (Clips segment)`);
    const inboxTabBtn = await actions.waitForNode((n) => hasNodeId(n, "tab-btn-inbox"), {
      timeoutMs: STEP_TIMEOUT_MS,
      label: "tab-btn-inbox",
    });
    if (!inboxTabBtn) throw new Error("Missing tab button tab-btn-inbox");
    actions.tapNode(inboxTabBtn);
    await actions.waitForNode((n) => hasNodeId(n, "inbox-header"), {
      timeoutMs: STEP_TIMEOUT_MS,
      label: "inbox-header",
    });
    await actions.sleep(1200);
    const clipsChip = actions.dumpUiNodes().find(
      (n) => n.clickable && matchesNodeLabel(n, /Clips|剪藏/i),
    );
    if (clipsChip) {
      actions.tapNode(clipsChip);
      await actions.sleep(1600);
    } else {
      await actions.sleep(1200);
    }
    capturePngFromDevice(serial, join(outDir, "inbox.png"));

    // 4. Library
    log(`[${locale}] capturing library.png`);
    await tapTabAndCapture({
      actions,
      serial,
      tabId: "tab-btn-library",
      headerId: "library-header",
      outPath: join(outDir, "library.png"),
      settleMs: 2000,
    });

    // 5. Offline Reader (Hero Article)
    log(`[${locale}] capturing reader.png (doc=${server.heroDocId})`);
    actions.openDeepLink(`inkade://doc/${encodeURIComponent(server.heroDocId)}`);
    const readerReady = await actions.waitForCondition(() => {
      const nodes = actions.dumpUiNodes();
      return (
        nodes.some((n) => hasNodeId(n, "doc-read-header")) &&
        nodes.some((n) => hasNodeId(n, "doc-body-title-h1") || hasNodeId(n, "doc-editor-canvas-webview"))
      );
    }, STEP_TIMEOUT_MS);
    if (!readerReady) throw new Error(`Reader failed to render hero doc for ${locale}`);
    // Allow bundled @inkade/editor-host WebView canvas & diagrams/highlights to finish painting.
    await actions.sleep(4200);
    capturePngFromDevice(serial, join(outDir, "reader.png"));
  } finally {
    if (reverseMapped) {
      runAdbBestEffort(serial, ["reverse", "--remove", `tcp:${server.port}`], 8_000);
    }
    await server.stop();
  }
}

async function composeMobileShowcase(locale: ShowcaseLocale): Promise<void> {
  const copy = LOCALE_COPY[locale];
  const srcDir = join(REPO_ROOT, copy.outRelDir);
  const outPath = join(REPO_ROOT, copy.compositeRelPath);

  const tiles = SHOT_ORDER.map((shot) => {
    const file = join(srcDir, `${shot}.png`);
    if (!existsSync(file)) throw new Error(`Missing screenshot for composite: ${file}`);
    const b64 = readFileSync(file).toString("base64");
    return { shot, ...copy.labels[shot], b64 };
  });

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 820 },
      deviceScaleFactor: 2,
    });
    await page.setContent(`
      <!doctype html>
      <html lang="${locale}">
        <head>
          <meta charset="utf-8" />
          <style>
            * { box-sizing: border-box; margin: 0; padding: 0; }
            body {
              width: 1440px;
              height: 820px;
              background:
                radial-gradient(960px 480px at 14% -8%, rgba(59,130,246,0.16), transparent 62%),
                radial-gradient(840px 460px at 88% 108%, rgba(99,102,241,0.14), transparent 60%),
                linear-gradient(135deg, #0b1120 0%, #111827 55%, #0f172a 100%);
              font-family: -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", "Noto Sans SC", sans-serif;
              color: #f8fafc;
              padding: 28px 36px 22px;
              display: flex;
              flex-direction: column;
              gap: 18px;
              overflow: hidden;
            }
            .hdr {
              display: flex;
              align-items: baseline;
              justify-content: space-between;
              gap: 20px;
              padding: 0 2px;
            }
            .hdr h1 {
              font-size: 21px;
              font-weight: 700;
              letter-spacing: -0.02em;
              color: #f8fafc;
            }
            .hdr .meta {
              font-size: 12px;
              font-weight: 500;
              color: #94a3b8;
              white-space: nowrap;
            }
            .stage {
              flex: 1;
              display: grid;
              grid-template-columns: repeat(5, minmax(0, 1fr));
              gap: 26px;
              align-items: center;
              min-height: 0;
            }
            .col {
              display: flex;
              flex-direction: column;
              align-items: center;
              gap: 10px;
              min-width: 0;
            }
            .col-head {
              width: 100%;
              display: flex;
              flex-direction: column;
              align-items: center;
              gap: 4px;
            }
            .tag {
              font-size: 10px;
              font-weight: 700;
              letter-spacing: 0.08em;
              color: #93c5fd;
              background: rgba(59,130,246,0.16);
              border: 1px solid rgba(147,197,253,0.22);
              padding: 2px 9px;
              border-radius: 999px;
              line-height: 1.4;
            }
            .col-title {
              font-size: 13px;
              font-weight: 600;
              color: #e2e8f0;
              letter-spacing: -0.01em;
              white-space: nowrap;
            }
            .device {
              width: 248px;
              height: 552px;
              border-radius: 32px;
              padding: 7px;
              background: linear-gradient(160deg, rgba(255,255,255,0.22) 0%, rgba(148,163,184,0.10) 45%, rgba(15,23,42,0.92) 100%);
              box-shadow:
                0 26px 52px rgba(0,0,0,0.52),
                0 4px 12px rgba(0,0,0,0.34),
                inset 0 1px 0 rgba(255,255,255,0.24);
              display: flex;
            }
            .screen {
              flex: 1;
              border-radius: 25px;
              overflow: hidden;
              background: #0b0c0e;
              position: relative;
            }
            .screen img {
              width: 100%;
              height: 100%;
              object-fit: cover;
              object-position: top center;
              display: block;
            }
            .footer {
              display: flex;
              align-items: center;
              justify-content: space-between;
              border-top: 1px solid rgba(148,163,184,0.14);
              padding-top: 11px;
              font-size: 11.5px;
              color: #94a3b8;
            }
            .footer-pill {
              font-size: 10.5px;
              font-weight: 600;
              color: #cbd5e1;
              background: rgba(255,255,255,0.06);
              border: 1px solid rgba(255,255,255,0.1);
              padding: 2px 9px;
              border-radius: 999px;
              white-space: nowrap;
            }
          </style>
        </head>
        <body>
          <div class="hdr">
            <h1>${copy.title}</h1>
            <span class="meta">${copy.subtitle}</span>
          </div>
          <div class="stage">
            ${tiles
              .map(
                (tile) => `
              <div class="col">
                <div class="col-head">
                  <span class="tag">${tile.tag}</span>
                  <span class="col-title">${tile.title}</span>
                </div>
                <div class="device">
                  <div class="screen">
                    <img src="data:image/png;base64,${tile.b64}" alt="${tile.title}" />
                  </div>
                </div>
              </div>`,
              )
              .join("")}
          </div>
          <div class="footer">
            <span>${copy.footer}</span>
            <span class="footer-pill">Android 15 ARM64 · 1080×2400</span>
          </div>
        </body>
      </html>
    `);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        [...document.images].map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise((res) => {
                img.onload = res;
                img.onerror = res;
              }),
        ),
      );
    });
    mkdirSync(resolve(outPath, ".."), { recursive: true });
    await page.screenshot({ path: outPath, type: "png" });
    log(`composited ${copy.compositeRelPath}`);
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      device: { type: "string" },
      avd: { type: "string" },
      apk: { type: "string" },
      locale: { type: "string" },
      "compose-only": { type: "boolean" },
      "keep-emulator": { type: "boolean" },
      "kill-emulator": { type: "boolean" },
    },
    strict: false,
  });

  const rawLocale = typeof values.locale === "string" ? values.locale : "both";
  let locales: readonly ShowcaseLocale[] = ["en-US", "zh-CN"];
  if (rawLocale === "en-US") {
    locales = ["en-US"];
  } else if (rawLocale === "zh-CN") {
    locales = ["zh-CN"];
  }

  if (values["compose-only"]) {
    for (const loc of locales) {
      await composeMobileShowcase(loc);
    }
    return;
  }

  const serial = typeof values.device === "string" ? values.device : DEFAULT_SERIAL;
  const avdName = typeof values.avd === "string" ? values.avd : DEFAULT_AVD;
  assertIsolatedTestDevice(serial, avdName);
  resolvePortFromSerial(serial);

  const apkPath =
    typeof values.apk === "string"
      ? resolve(values.apk)
      : join(REPO_ROOT, "apps/mobile/android/app/build/outputs/apk/release/app-release.apk");
  if (!existsSync(apkPath)) {
    throw new Error(`APK not found at ${apkPath}`);
  }
  const apkSha = createHash("sha256").update(readFileSync(apkPath)).digest("hex");
  log(`using APK sha256=${apkSha}`);

  const watchdog = setTimeout(() => {
    process.stderr.write(`[mobile-showcase] FATAL: exceeded ${DEFAULT_WATCHDOG_MS}ms watchdog\n`);
    process.exit(1);
  }, DEFAULT_WATCHDOG_MS);
  watchdog.unref();

  const runner = createSystemAdbRunner();
  try {
    const reportedAvd = runner.run(serial, ["emu", "avd", "name"], 10_000).split(/\r?\n/, 1)[0]?.trim();
    if (reportedAvd !== avdName) {
      const actualAvd = reportedAvd ?? "(empty)";
      throw new Error(`Expected AVD "${avdName}" on ${serial}, got "${actualAvd}"`);
    }
    const booted = runner.run(serial, ["shell", "getprop", "sys.boot_completed"], 10_000);
    if (booted !== "1") {
      throw new Error(`Device ${serial} is not booted (sys.boot_completed=${booted})`);
    }

    log(`installing APK onto isolated ${serial} (${avdName})`);
    const installOut = runner.run(serial, ["install", "-r", "-g", apkPath], 90_000);
    if (!installOut.includes("Success")) {
      throw new Error(`APK install failed: ${installOut.slice(-180)}`);
    }

    enterDemoMode(serial);
    for (const loc of locales) {
      await captureLocaleShots({ runner, serial, locale: loc, apkPath });
      await composeMobileShowcase(loc);
    }
  } finally {
    clearTimeout(watchdog);
    exitDemoMode(serial);
    if (values["kill-emulator"] && !values["keep-emulator"]) {
      log(`stopping isolated emulator ${serial}`);
      runAdbBestEffort(serial, ["emu", "kill"], 10_000);
    }
  }
}

await main();
