import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface UiPoint { readonly x: number; readonly y: number; }
export interface UiBounds { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number; }
export interface AdbExecResult { readonly exitCode: number; readonly stdout: string; readonly stderr: string; }
export interface AdbDriverOptions { readonly serial?: string | undefined; readonly adbPath?: string | undefined; }
export interface WaitForUiNodeOptions {
  readonly timeoutMs?: number | undefined;
  readonly intervalMs?: number | undefined;
  readonly label?: string | undefined;
}
export type FatalLogcatCategory = "fatal_exception" | "android_runtime" | "react_native_js" | "anr";
export interface FatalLogcatEntry { readonly lineNumber: number; readonly category: FatalLogcatCategory; readonly line: string; }
export type UiNodePredicate = (node: UiNode) => boolean;

export interface UiNode {
  readonly resourceId: string;
  readonly text: string;
  readonly contentDesc: string;
  readonly className: string;
  readonly packageName: string;
  readonly bounds: UiBounds;
  readonly center: UiPoint;
  readonly clickable: boolean;
  readonly checked: boolean;
  readonly selected: boolean;
}
export interface UiAutomatorSource { dumpUiNodes(): readonly UiNode[] | Promise<readonly UiNode[]>; }
export interface AdbDriver extends UiAutomatorSource {
  readonly adbPath: string;
  readonly serial: string | undefined;
  exec(args: readonly string[], allowFailure?: boolean): AdbExecResult;
  execAsync(args: readonly string[]): Promise<AdbExecResult>;
  listDevices(): readonly string[];
  dumpUiNodes(): readonly UiNode[];
  tapPoint(point: UiPoint): void;
  tapNode(node: UiNode): void;
  swipe(from: UiPoint, to: UiPoint, durationMs?: number): void;
  pressKey(keyCode: string): void;
  typeText(text: string, options?: { readonly clearFirst?: boolean | undefined }): void;
  openDeepLink(uri: string, packageName?: string): void;
  launchApp(packageName: string, activity?: string): void;
  forceStopApp(packageName: string): void;
  clearAppData(packageName: string): void;
  installApk(apkPath: string): void;
  captureScreenshot(outPath: string): void;
  setupReversePort(port: number): void;
  removeReversePort(port: number): void;
  clearLogcat(): void;
  readLogcat(): string;
}

const BOUNDS_RE = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/;
const NODE_TAG_RE = /<node\s+([^>]*?)\/?\s*>/g;
const ATTR_RE = /([\w-]+)="([^"]*)"/g;
const REMOTE_DUMP_PATH = "/data/local/tmp/inkade-ui-dump.xml";
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47] as const;

export function decodeXmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, entity: string) => {
    if (entity === "amp") return "&";
    if (entity === "lt") return "<";
    if (entity === "gt") return ">";
    if (entity === "quot") return '"';
    if (entity === "apos") return "'";
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return `&${entity};`;
  });
}

export function parseBounds(raw: string): { readonly bounds: UiBounds; readonly center: UiPoint } | null {
  const match = BOUNDS_RE.exec(raw.trim());
  if (!match) return null;
  const left = Number.parseInt(match[1] ?? "", 10);
  const top = Number.parseInt(match[2] ?? "", 10);
  const right = Number.parseInt(match[3] ?? "", 10);
  const bottom = Number.parseInt(match[4] ?? "", 10);
  if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(right) || !Number.isFinite(bottom) || right < left || bottom < top) return null;
  return { bounds: { left, top, right, bottom }, center: { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) } };
}

export function parseUiAutomatorNodes(xml: string): UiNode[] {
  const nodes: UiNode[] = [];
  for (const tagMatch of xml.matchAll(NODE_TAG_RE)) {
    const attrs = new Map<string, string>();
    for (const attrMatch of (tagMatch[1] ?? "").matchAll(ATTR_RE)) {
      if (attrMatch[1] !== undefined && attrMatch[2] !== undefined) {
        attrs.set(attrMatch[1], decodeXmlEntities(attrMatch[2]));
      }
    }
    const parsedBounds = parseBounds(attrs.get("bounds") ?? "");
    if (!parsedBounds) continue;
    nodes.push({
      resourceId: attrs.get("resource-id") ?? "",
      text: attrs.get("text") ?? "",
      contentDesc: attrs.get("content-desc") ?? "",
      className: attrs.get("class") ?? "",
      packageName: attrs.get("package") ?? "",
      bounds: parsedBounds.bounds,
      center: parsedBounds.center,
      clickable: attrs.get("clickable") === "true",
      checked: attrs.get("checked") === "true",
      selected: attrs.get("selected") === "true",
    });
  }
  return nodes;
}

export function detectFatalLogcatEntries(logcat: string, packageName: string): FatalLogcatEntry[] {
  const lines = logcat.split(/\r?\n/);
  const entries: FatalLogcatEntry[] = [];
  const pkg = packageName.trim();
  let skipRuntimeBlock = false;
  const isTargetProc = (proc: string): boolean => !pkg || proc === pkg || proc.startsWith(`${pkg}:`);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (!line.includes("AndroidRuntime")) skipRuntimeBlock = false;
    const anrMatch = /\bANR in\s+([^\s(]+)/.exec(line);
    if (anrMatch?.[1] && isTargetProc(anrMatch[1])) {
      entries.push({ lineNumber: i + 1, category: "anr", line });
      continue;
    }
    if (/FATAL EXCEPTION/.test(line)) {
      let proc: string | null = null;
      for (let j = i + 1; j <= Math.min(i + 3, lines.length - 1); j += 1) {
        const procMatch = /\bProcess:\s*([^\s,]+)/.exec(lines[j] ?? "");
        if (procMatch?.[1]) { proc = procMatch[1]; break; }
      }
      skipRuntimeBlock = Boolean(proc && !isTargetProc(proc));
      if (!skipRuntimeBlock) entries.push({ lineNumber: i + 1, category: "fatal_exception", line });
      continue;
    }
    if (/ReactNativeJS.*(?:Unhandled|Fatal|Invariant Violation)/i.test(line)) {
      entries.push({ lineNumber: i + 1, category: "react_native_js", line });
      continue;
    }
    if (
      !skipRuntimeBlock &&
      /\bAndroidRuntime\b/.test(line) &&
      !/(?:Shutting down VM|\bProcess:\s*|\bPID:\s*)/.test(line) &&
      /(?:Exception|Error|FATAL|\bE\s+AndroidRuntime\b)/.test(line)
    ) {
      entries.push({ lineNumber: i + 1, category: "android_runtime", line });
    }
  }
  return entries;
}

export function escapeAdbInputText(text: string): string {
  return text.replace(/ /g, "%s").replace(/([\\&|;<>()$`"'*?~])/g, "\\$1");
}

export function parseOnlineDeviceSerials(output: string): string[] {
  const serials: string[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices")) continue;
    const [serial, state] = line.split(/\s+/);
    if (serial && state === "device") serials.push(serial);
  }
  return serials;
}

export function resolveAdbBinary(
  override?: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const candidates = [
    override?.trim(),
    env.ADB_PATH?.trim(),
    Bun.which("adb") ?? undefined,
    env.ANDROID_HOME ? join(env.ANDROID_HOME, "platform-tools", "adb") : undefined,
    env.ANDROID_SDK_ROOT ? join(env.ANDROID_SDK_ROOT, "platform-tools", "adb") : undefined,
    join(homedir(), "Library", "Android", "sdk", "platform-tools", "adb"),
    join(homedir(), "Android", "Sdk", "platform-tools", "adb"),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error("Unable to locate `adb` binary in PATH, ANDROID_HOME, or standard Android SDK paths.");
}

export async function waitForUiNode(
  driver: UiAutomatorSource,
  predicate: UiNodePredicate,
  options: WaitForUiNodeOptions = {},
): Promise<UiNode> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const intervalMs = options.intervalMs ?? 350;
  const deadline = Date.now() + timeoutMs;
  let lastNodes: readonly UiNode[] = [];
  while (Date.now() <= deadline) {
    lastNodes = await driver.dumpUiNodes();
    const matched = lastNodes.find(predicate);
    if (matched) return matched;
    if (Date.now() + intervalMs > deadline) break;
    await new Promise<void>((resolveTimer) => setTimeout(resolveTimer, intervalMs));
  }
  const sample = lastNodes.map((n) => n.resourceId || n.contentDesc || n.text).filter(Boolean).slice(0, 8).join(" | ");
  throw new Error(`Timed out after ${timeoutMs}ms waiting for UI node${options.label ? ` (${options.label})` : ""}. Dumped ${lastNodes.length} nodes; sample: [${sample}]`);
}

function runAdbSync(adbPath: string, args: readonly string[], allowFailure = false): AdbExecResult {
  const proc = Bun.spawnSync([adbPath, ...args], { stdout: "pipe", stderr: "pipe" });
  const result: AdbExecResult = { exitCode: proc.exitCode, stdout: Buffer.from(proc.stdout).toString("utf8"), stderr: Buffer.from(proc.stderr).toString("utf8") };
  if (!allowFailure && result.exitCode !== 0) {
    throw new Error(`adb ${args.join(" ")} failed (exit ${result.exitCode}): ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result;
}

async function runAdbAsync(adbPath: string, args: readonly string[]): Promise<AdbExecResult> {
  const proc = Bun.spawn([adbPath, ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { exitCode, stdout, stderr };
}

function capturePngViaAdb(adbPath: string, prefix: readonly string[], outPath: string): void {
  const proc = Bun.spawnSync([adbPath, ...prefix, "exec-out", "screencap", "-p"], { stdout: "pipe", stderr: "pipe" });
  const bytes = new Uint8Array(proc.stdout);
  if (proc.exitCode !== 0 || bytes.length < 8 || PNG_MAGIC.some((b, idx) => bytes[idx] !== b)) {
    throw new Error(`adb screencap failed (exit ${proc.exitCode}, bytes=${bytes.length}): ${Buffer.from(proc.stderr).toString("utf8").trim()}`);
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, bytes);
}

export function createAdbDriver(options: AdbDriverOptions = {}): AdbDriver {
  const adbPath = resolveAdbBinary(options.adbPath);
  const serial = options.serial?.trim() || parseOnlineDeviceSerials(runAdbSync(adbPath, ["devices"], true).stdout)[0];
  const prefix = serial ? ["-s", serial] : [];
  const exec = (args: readonly string[], allowFailure = false): AdbExecResult => runAdbSync(adbPath, [...prefix, ...args], allowFailure);
  return {
    adbPath, serial, exec,
    execAsync: (args) => runAdbAsync(adbPath, [...prefix, ...args]),
    listDevices: () => parseOnlineDeviceSerials(runAdbSync(adbPath, ["devices"], true).stdout),
    dumpUiNodes: () => {
      exec(["shell", "uiautomator", "dump", REMOTE_DUMP_PATH]);
      return parseUiAutomatorNodes(exec(["exec-out", "cat", REMOTE_DUMP_PATH]).stdout);
    },
    tapPoint: (pt) => { exec(["shell", "input", "tap", String(Math.round(pt.x)), String(Math.round(pt.y))]); },
    tapNode: (node) => { exec(["shell", "input", "tap", String(node.center.x), String(node.center.y)]); },
    swipe: (from, to, durationMs = 280) => {
      exec(["shell", "input", "swipe", String(Math.round(from.x)), String(Math.round(from.y)), String(Math.round(to.x)), String(Math.round(to.y)), String(Math.round(durationMs))]);
    },
    pressKey: (keyCode) => { exec(["shell", "input", "keyevent", keyCode]); },
    typeText: (text, typeOpts) => {
      if (typeOpts?.clearFirst) { exec(["shell", "input", "keycombination", "113", "29"], true); exec(["shell", "input", "keyevent", "KEYCODE_DEL"]); }
      if (text.length > 0) exec(["shell", "input", "text", escapeAdbInputText(text)]);
    },
    openDeepLink: (uri, pkg) => {
      const quotedUri = `'${uri.replace(/'/g, "'\\''")}'`;
      const pkgPart = pkg ? ` ${pkg}` : "";
      exec(["shell", `am start -W -a android.intent.action.VIEW -d ${quotedUri}${pkgPart}`]);
    },
    launchApp: (pkg, activity = ".MainActivity") => { exec(["shell", "am", "start", "-W", "-n", `${pkg}/${activity}`]); },
    forceStopApp: (pkg) => { exec(["shell", "am", "force-stop", pkg]); },
    clearAppData: (pkg) => { exec(["shell", "pm", "clear", pkg]); },
    installApk: (apkPath) => { exec(["install", "-r", "-g", apkPath]); },
    captureScreenshot: (outPath) => { capturePngViaAdb(adbPath, prefix, outPath); },
    setupReversePort: (port) => { exec(["reverse", `tcp:${port}`, `tcp:${port}`]); },
    removeReversePort: (port) => { exec(["reverse", "--remove", `tcp:${port}`], true); },
    clearLogcat: () => { exec(["logcat", "-c"]); },
    readLogcat: () => exec(["logcat", "-d", "-v", "time"]).stdout,
  };
}
