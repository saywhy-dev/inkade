import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const MOBILE_APP_ID = "app.inkade.mobile";
const REMOTE_UI_DUMP_PATH = "/data/local/tmp/inkade-verify-ui.xml";

export interface UiPoint {
  readonly x: number;
  readonly y: number;
}

export interface UiBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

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

export type FatalLogcatCategory =
  | "fatal_exception"
  | "android_runtime"
  | "react_native_js"
  | "anr";

export interface FatalLogcatEntry {
  readonly lineNumber: number;
  readonly category: FatalLogcatCategory;
  readonly line: string;
}

export interface DisplayInsetsPx {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export interface DisplayMetrics {
  readonly width: number;
  readonly height: number;
  readonly densityDpi: number;
  readonly rotation: number;
  readonly insets: DisplayInsetsPx;
}

export interface ControlClearanceResult {
  readonly ok: boolean;
  readonly missingIds: readonly string[];
  readonly violations: readonly string[];
}

export interface TouchTargetMeasurement {
  readonly id: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly widthDp: number;
  readonly heightDp: number;
  readonly meets44dp: boolean;
}

export interface TouchTargetAuditResult {
  readonly ok: boolean;
  readonly missingIds: readonly string[];
  readonly measurements: readonly TouchTargetMeasurement[];
}

export interface DeviceBaselineSettings {
  readonly fontScale: string | null;
  readonly overrideDensity: string | null;
  readonly appLocales: string | null;
  readonly accelerometerRotation: string | null;
  readonly userRotation: string | null;
  readonly autofillService: string | null;
}

export interface AdbRunner {
  run(serial: string, args: readonly string[], timeoutMs?: number): string;
}

const BOUNDS_RE = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/;
const NODE_TAG_RE = /<node\s+([^>]*?)\/?\s*>/g;
const ATTR_RE = /([\w-]+)="([^"]*)"/g;
const SIZE_LINE_RE = /(?:Override|Physical) size:\s*(\d+)x(\d+)/g;
const DENSITY_OVERRIDE_RE = /Override density:\s*(\d+)/;
const DENSITY_PHYSICAL_RE = /Physical density:\s*(\d+)/;
const CUTOUT_INSETS_RE = /DisplayCutout\{[^}]*insets=Rect\((\d+),\s*(\d+)\s*-\s*(\d+),\s*(\d+)\)/;
const STABLE_INSETS_RE = /mStableInsets=Rect\((\d+),\s*(\d+)\s*-\s*(\d+),\s*(\d+)\)/;
const SYSTEM_BAR_FRAME_RE =
  /InsetsSource(?:\{[^}]*|\s+[^\n]*?)type=(statusBars|navigationBars|displayCutout)[^\n}]*frame=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\](?:[^\n}]*visible=(true|false))?/g;
const ROTATION_RE =
  /(?:mCurrentRotation=ROTATION_(0|90|180|270)|SurfaceOrientation:\s*(0|1|2|3)|mCurrentRotation=(0|1|2|3))/;

function resolveAdbBinary(): string {
  const explicit = process.env.INKADE_ADB_PATH?.trim();
  if (explicit) return explicit;
  const sdkRoot = process.env.ANDROID_HOME?.trim() || process.env.ANDROID_SDK_ROOT?.trim();
  if (sdkRoot) {
    const candidate = join(
      sdkRoot,
      "platform-tools",
      process.platform === "win32" ? "adb.exe" : "adb",
    );
    if (existsSync(candidate)) return candidate;
  }
  const found = Bun.which(process.platform === "win32" ? "adb.exe" : "adb");
  if (found) return found;
  throw new Error("Android platform-tools binary not found; set INKADE_ADB_PATH or ANDROID_HOME");
}

export function createSystemAdbRunner(
  resolveBinary: () => string = resolveAdbBinary,
): AdbRunner {
  return {
    run(serial, args, timeoutMs = 15_000) {
      const res = spawnSync(resolveBinary(), ["-s", serial, ...args], {
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 32 * 1024 * 1024,
      });
      if (res.error) {
        throw new Error(`adb ${args[0] ?? ""} error: ${res.error.message}`);
      }
      if (res.status !== 0) {
        const stderr = (res.stderr ?? "").trim();
        const stdout = (res.stdout ?? "").trim();
        throw new Error(
          `adb ${args[0] ?? ""} failed (exit ${res.status}): ${(stderr || stdout).slice(-240)}`,
        );
      }
      return (res.stdout ?? "").trim();
    },
  };
}

function decodeXmlEntities(raw: string): string {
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

export function parseBounds(
  raw: string,
): { readonly bounds: UiBounds; readonly center: UiPoint } | null {
  const match = BOUNDS_RE.exec(raw.trim());
  if (!match) return null;
  const left = Number.parseInt(match[1] ?? "", 10);
  const top = Number.parseInt(match[2] ?? "", 10);
  const right = Number.parseInt(match[3] ?? "", 10);
  const bottom = Number.parseInt(match[4] ?? "", 10);
  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(right) ||
    !Number.isFinite(bottom) ||
    right < left ||
    bottom < top
  ) {
    return null;
  }
  return {
    bounds: { left, top, right, bottom },
    center: {
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
    },
  };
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

export function hasNodeId(node: UiNode, id: string): boolean {
  return node.resourceId === id || node.resourceId.endsWith(`/${id}`);
}

export function matchesNodeLabel(node: UiNode, pattern: RegExp): boolean {
  return pattern.test(node.text) || pattern.test(node.contentDesc);
}

function escapeAdbInputText(text: string): string {
  return text.replace(/ /g, "%s").replace(/([\\&|;<>()$`"'*?~])/g, "\\$1");
}

function isTargetProcess(proc: string, packageName: string): boolean {
  const pkg = packageName.trim();
  return !pkg || proc === pkg || proc.startsWith(`${pkg}:`);
}

function findFatalProcess(lines: readonly string[], startIndex: number): string | null {
  for (let j = startIndex + 1; j <= Math.min(startIndex + 3, lines.length - 1); j += 1) {
    const procMatch = /\bProcess:\s*([^\s,]+)/.exec(lines[j] ?? "");
    if (procMatch?.[1]) return procMatch[1];
  }
  return null;
}

export function detectFatalLogcatEntries(
  logcat: string,
  packageName: string = MOBILE_APP_ID,
): FatalLogcatEntry[] {
  const lines = logcat.split(/\r?\n/);
  const entries: FatalLogcatEntry[] = [];
  let skipRuntimeBlock = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (!line.includes("AndroidRuntime")) skipRuntimeBlock = false;

    const anrMatch = /\bANR in\s+([^\s(]+)/.exec(line);
    if (anrMatch?.[1] && isTargetProcess(anrMatch[1], packageName)) {
      entries.push({ lineNumber: i + 1, category: "anr", line });
      continue;
    }

    if (/FATAL EXCEPTION/.test(line)) {
      const proc = findFatalProcess(lines, i);
      skipRuntimeBlock = Boolean(proc && !isTargetProcess(proc, packageName));
      if (!skipRuntimeBlock) {
        entries.push({ lineNumber: i + 1, category: "fatal_exception", line });
      }
      continue;
    }

    if (/ReactNativeJS.*(?:Unhandled|Fatal|Invariant Violation)/i.test(line)) {
      entries.push({ lineNumber: i + 1, category: "react_native_js", line });
      continue;
    }

    const isAndroidRuntimeCrash =
      !skipRuntimeBlock &&
      /\bAndroidRuntime\b/.test(line) &&
      !/(?:Shutting down VM|\bProcess:\s*|\bPID:\s*)/.test(line) &&
      /(?:Exception|Error|FATAL|\bE\s+AndroidRuntime\b)/.test(line);
    if (isAndroidRuntimeCrash) {
      entries.push({ lineNumber: i + 1, category: "android_runtime", line });
    }
  }
  return entries;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Extracts a namespaced Android `MainActivity` instance identifier:
 * - `"local:<pid>:<localHex>"` from `dumpsys activity top` (`Local Activity <hex> State:`)
 * - `"record:<recordHex>"` from `dumpsys activity activities` (`ActivityRecord{<hex> ...}`)
 * Explicit namespace prefixes prevent cross-format false positives in `isActivityInstanceRecreated`.
 */
export function parseMainActivityInstanceId(
  dumpsysOutput: string,
  packageName: string = MOBILE_APP_ID,
): string | null {
  const pkgEsc = escapeRegExp(packageName);
  const topActivityRe = new RegExp(
    `\\bACTIVITY\\s+${pkgEsc}\\/(?:\\.|${pkgEsc}\\.)MainActivity\\s+[0-9a-fA-F]+\\s+pid=(\\d+)`,
  );
  const localActivityRe = /\bLocal Activity\s+([0-9a-fA-F]+)\s+State:/;
  const lines = dumpsysOutput.split(/\r?\n/);

  let matchedLocal: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const headerMatch = topActivityRe.exec(lines[i] ?? "");
    if (!headerMatch) continue;
    const pid = headerMatch[1] ?? "";
    for (let j = i + 1; j < Math.min(i + 5, lines.length); j++) {
      const localMatch = localActivityRe.exec(lines[j] ?? "");
      if (localMatch?.[1]) {
        matchedLocal = `local:${pid}:${localMatch[1].toLowerCase()}`;
        break;
      }
    }
  }
  if (matchedLocal !== null) return matchedLocal;

  const recordRe = new RegExp(
    `ActivityRecord\\{([0-9a-fA-F]+)\\s+[^}]*\\b${pkgEsc}\\/(?:\\.|${pkgEsc}\\.)MainActivity\\b`,
    "g",
  );
  for (const line of lines) {
    if (!/(?:topResumedActivity|mResumedActivity|ResumedActivity|mFocusedActivity)/.test(line)) {
      continue;
    }
    recordRe.lastIndex = 0;
    const match = recordRe.exec(line);
    if (match?.[1]) return `record:${match[1].toLowerCase()}`;
  }
  recordRe.lastIndex = 0;
  const fallback = recordRe.exec(dumpsysOutput);
  return fallback?.[1] ? `record:${fallback[1].toLowerCase()}` : null;
}

/**
 * Returns true only when `previous` and `next` share the same ID namespace (`local:` vs `record:`)
 * and carry distinct instance identifiers, preventing false-positive recreation detection if
 * `dumpsys activity top` transiently falls back to `ActivityRecord` mid-relaunch.
 */
export function isActivityInstanceRecreated(
  previous: string | null,
  next: string | null,
): boolean {
  if (!previous || !next) return false;
  const prevColon = previous.indexOf(":");
  const nextColon = next.indexOf(":");
  if (prevColon <= 0 || nextColon <= 0) return false;
  if (previous.slice(0, prevColon) !== next.slice(0, nextColon)) return false;
  return previous !== next;
}

/** Counts distinct `MainActivity` records in the activity history stack for duplicate-stack checks. */
export function countMainActivityStackRecords(
  dumpsysOutput: string,
  packageName: string = MOBILE_APP_ID,
): number {
  const pkgEsc = escapeRegExp(packageName);
  const histRe = new RegExp(
    `(?:\\*\\s*)?Hist\\s+#\\d+:.*ActivityRecord\\{([0-9a-fA-F]+)\\s+[^}]*\\b${pkgEsc}\\/(?:\\.|${pkgEsc}\\.)MainActivity\\b`,
  );
  const seenIds = new Set<string>();
  for (const line of dumpsysOutput.split(/\r?\n/)) {
    const match = histRe.exec(line);
    if (match?.[1]) seenIds.add(match[1].toLowerCase());
  }
  return seenIds.size;
}

function parseRotationValue(raw: string): number {
  const match = ROTATION_RE.exec(raw);
  const token = match?.[1] ?? match?.[2] ?? match?.[3];
  if (token === "90" || token === "1") return 1;
  if (token === "180" || token === "2") return 2;
  if (token === "270" || token === "3") return 3;
  return 0;
}

function parseBaseDimensions(wmSizeOutput: string): { width: number; height: number } | null {
  let physical: { width: number; height: number } | null = null;
  let override: { width: number; height: number } | null = null;
  for (const match of wmSizeOutput.matchAll(SIZE_LINE_RE)) {
    const width = Number.parseInt(match[1] ?? "", 10);
    const height = Number.parseInt(match[2] ?? "", 10);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      continue;
    }
    if (match[0].startsWith("Override")) override = { width, height };
    else physical = { width, height };
  }
  return override ?? physical;
}

function parseDensityDpi(wmDensityOutput: string): number | null {
  const overrideMatch = DENSITY_OVERRIDE_RE.exec(wmDensityOutput);
  const physicalMatch = DENSITY_PHYSICAL_RE.exec(wmDensityOutput);
  const raw = overrideMatch?.[1] ?? physicalMatch?.[1];
  if (!raw) return null;
  const dpi = Number.parseInt(raw, 10);
  return Number.isFinite(dpi) && dpi > 0 ? dpi : null;
}

function applyEdgeInset(
  insets: { top: number; bottom: number; left: number; right: number },
  frame: UiBounds,
  width: number,
  height: number,
): void {
  const frameW = frame.right - frame.left;
  const frameH = frame.bottom - frame.top;
  if (frameW <= 0 || frameH <= 0) return;
  if (frameH < frameW) {
    if (frame.top === 0 && frame.bottom <= Math.floor(height * 0.25)) {
      insets.top = Math.max(insets.top, frame.bottom);
    } else if (frame.bottom >= height && frame.top >= Math.floor(height * 0.75)) {
      insets.bottom = Math.max(insets.bottom, height - frame.top);
    }
  } else {
    if (frame.left === 0 && frame.right <= Math.floor(width * 0.25)) {
      insets.left = Math.max(insets.left, frame.right);
    } else if (frame.right >= width && frame.left >= Math.floor(width * 0.75)) {
      insets.right = Math.max(insets.right, width - frame.left);
    }
  }
}

export function parseDisplayMetrics(input: {
  readonly wmSizeOutput: string;
  readonly wmDensityOutput: string;
  readonly dumpsysDisplaysOutput: string;
  readonly userRotationOutput?: string | undefined;
}): DisplayMetrics | null {
  const dims = parseBaseDimensions(input.wmSizeOutput);
  const densityDpi = parseDensityDpi(input.wmDensityOutput);
  if (!dims || !densityDpi) return null;

  let rotation = parseRotationValue(input.dumpsysDisplaysOutput);
  if (input.userRotationOutput && /^[0-3]$/.test(input.userRotationOutput.trim())) {
    rotation = Number.parseInt(input.userRotationOutput.trim(), 10);
  }
  const isLandscape = rotation === 1 || rotation === 3;
  const width = isLandscape ? Math.max(dims.width, dims.height) : Math.min(dims.width, dims.height);
  const height = isLandscape ? Math.min(dims.width, dims.height) : Math.max(dims.width, dims.height);

  const insets = { top: 0, bottom: 0, left: 0, right: 0 };
  const cutoutMatch = CUTOUT_INSETS_RE.exec(input.dumpsysDisplaysOutput);
  if (cutoutMatch) {
    insets.left = Math.max(insets.left, Number.parseInt(cutoutMatch[1] ?? "0", 10));
    insets.top = Math.max(insets.top, Number.parseInt(cutoutMatch[2] ?? "0", 10));
    insets.right = Math.max(insets.right, Number.parseInt(cutoutMatch[3] ?? "0", 10));
    insets.bottom = Math.max(insets.bottom, Number.parseInt(cutoutMatch[4] ?? "0", 10));
  }
  const stableMatch = STABLE_INSETS_RE.exec(input.dumpsysDisplaysOutput);
  if (stableMatch) {
    insets.left = Math.max(insets.left, Number.parseInt(stableMatch[1] ?? "0", 10));
    insets.top = Math.max(insets.top, Number.parseInt(stableMatch[2] ?? "0", 10));
    insets.right = Math.max(insets.right, Number.parseInt(stableMatch[3] ?? "0", 10));
    insets.bottom = Math.max(insets.bottom, Number.parseInt(stableMatch[4] ?? "0", 10));
  }
  for (const match of input.dumpsysDisplaysOutput.matchAll(SYSTEM_BAR_FRAME_RE)) {
    if (match[6] === "false") continue;
    const frame: UiBounds = {
      left: Number.parseInt(match[2] ?? "0", 10),
      top: Number.parseInt(match[3] ?? "0", 10),
      right: Number.parseInt(match[4] ?? "0", 10),
      bottom: Number.parseInt(match[5] ?? "0", 10),
    };
    applyEdgeInset(insets, frame, width, height);
  }
  return { width, height, densityDpi, rotation, insets };
}

export function evaluateControlClearance(
  nodes: readonly UiNode[],
  controlIds: readonly string[],
  metrics: DisplayMetrics,
  edge: "top" | "bottom" | "landscape_safe",
): ControlClearanceResult {
  const missingIds: string[] = [];
  const violations: string[] = [];
  for (const id of controlIds) {
    const node = nodes.find((n) => hasNodeId(n, id));
    if (!node) {
      missingIds.push(id);
      continue;
    }
    if (edge === "top" && node.bounds.top < metrics.insets.top) {
      violations.push(`${id}:top=${node.bounds.top}<inset=${metrics.insets.top}`);
    } else if (edge === "bottom" && node.bounds.bottom > metrics.height - metrics.insets.bottom) {
      const limit = metrics.height - metrics.insets.bottom;
      violations.push(`${id}:bottom=${node.bounds.bottom}>limit=${limit}`);
    } else if (edge === "landscape_safe") {
      if (node.bounds.left < metrics.insets.left) {
        violations.push(`${id}:left=${node.bounds.left}<inset=${metrics.insets.left}`);
      }
      if (node.bounds.right > metrics.width - metrics.insets.right) {
        const limit = metrics.width - metrics.insets.right;
        violations.push(`${id}:right=${node.bounds.right}>limit=${limit}`);
      }
      if (node.bounds.top < metrics.insets.top) {
        violations.push(`${id}:top=${node.bounds.top}<inset=${metrics.insets.top}`);
      }
    }
  }
  return {
    ok: missingIds.length === 0 && violations.length === 0,
    missingIds,
    violations,
  };
}

export function auditReaderTouchTargets(
  nodes: readonly UiNode[],
  targetIds: readonly string[],
  densityDpi: number,
  minDp = 44,
): TouchTargetAuditResult {
  const scale = densityDpi / 160;
  const missingIds: string[] = [];
  const measurements: TouchTargetMeasurement[] = [];
  if (!Number.isFinite(scale) || scale <= 0) {
    return { ok: false, missingIds: [...targetIds], measurements };
  }
  for (const id of targetIds) {
    const node = nodes.find((n) => hasNodeId(n, id));
    if (!node) {
      missingIds.push(id);
      continue;
    }
    const widthPx = node.bounds.right - node.bounds.left;
    const heightPx = node.bounds.bottom - node.bounds.top;
    const widthDp = Math.round((widthPx / scale) * 100) / 100;
    const heightDp = Math.round((heightPx / scale) * 100) / 100;
    measurements.push({
      id,
      widthPx,
      heightPx,
      widthDp,
      heightDp,
      meets44dp: widthDp >= minDp && heightDp >= minDp,
    });
  }
  const ok = missingIds.length === 0 && measurements.every((m) => m.meets44dp);
  return { ok, missingIds, measurements };
}

function readOptionalSetting(
  runner: AdbRunner,
  serial: string,
  args: readonly string[],
  errors?: string[],
): string | null {
  try {
    const raw = runner.run(serial, args, 10_000).trim();
    return !raw || raw === "null" ? null : raw;
  } catch (err) {
    errors?.push(`${args.join(" ")}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

export function captureDeviceBaselineSettings(
  runner: AdbRunner,
  serial: string,
): DeviceBaselineSettings {
  const fontScale = readOptionalSetting(runner, serial, [
    "shell",
    "settings",
    "get",
    "system",
    "font_scale",
  ]);
  const densityOut = readOptionalSetting(runner, serial, ["shell", "wm", "density"]);
  const overrideDensity = densityOut ? (DENSITY_OVERRIDE_RE.exec(densityOut)?.[1] ?? null) : null;
  const appLocalesRaw = readOptionalSetting(runner, serial, [
    "shell",
    "cmd",
    "locale",
    "get-app-locales",
    MOBILE_APP_ID,
  ]);
  const localeMatch = appLocalesRaw ? /\[([^\]]*)\]/.exec(appLocalesRaw) : null;
  const appLocales = localeMatch ? (localeMatch[1]?.trim() || "empty") : null;
  const accelerometerRotation = readOptionalSetting(runner, serial, [
    "shell",
    "settings",
    "get",
    "system",
    "accelerometer_rotation",
  ]);
  const userRotation = readOptionalSetting(runner, serial, [
    "shell",
    "settings",
    "get",
    "system",
    "user_rotation",
  ]);
  const autofillService = readOptionalSetting(runner, serial, [
    "shell",
    "settings",
    "get",
    "secure",
    "autofill_service",
  ]);
  return {
    fontScale,
    overrideDensity,
    appLocales,
    accelerometerRotation,
    userRotation,
    autofillService,
  };
}

export function restoreDeviceBaselineSettings(
  runner: AdbRunner,
  serial: string,
  baseline: DeviceBaselineSettings,
): string[] {
  const commands: Array<readonly string[]> = [
    ["shell", "settings", "put", "system", "font_scale", baseline.fontScale ?? "1.0"],
    baseline.overrideDensity
      ? ["shell", "wm", "density", baseline.overrideDensity]
      : ["shell", "wm", "density", "reset"],
    baseline.appLocales && baseline.appLocales !== "empty"
      ? [
          "shell",
          "cmd",
          "locale",
          "set-app-locales",
          MOBILE_APP_ID,
          "--locales",
          baseline.appLocales,
        ]
      : ["shell", "cmd", "locale", "set-app-locales", MOBILE_APP_ID, "--user", "current"],
    [
      "shell",
      "settings",
      "put",
      "system",
      "accelerometer_rotation",
      baseline.accelerometerRotation ?? "1",
    ],
    ["shell", "settings", "put", "system", "user_rotation", baseline.userRotation ?? "0"],
  ];
  if (baseline.autofillService !== null) {
    commands.push(["shell", "settings", "put", "secure", "autofill_service", baseline.autofillService]);
  } else {
    commands.push(["shell", "settings", "delete", "secure", "autofill_service"]);
  }
  const errors: string[] = [];
  for (const args of commands) {
    try {
      runner.run(serial, args, 10_000);
    } catch (err) {
      errors.push(`${args.join(" ")}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return errors;
}

export interface MobileDeviceActions {
  readonly serial: string;
  readonly runner: AdbRunner;
  readonly sleep: (ms: number) => Promise<void>;
  readonly pollIntervalMs: number;
  dumpUiNodes(): readonly UiNode[];
  tapPoint(point: UiPoint): void;
  tapNode(node: UiNode): void;
  swipe(from: UiPoint, to: UiPoint, durationMs?: number): void;
  pressKey(keyCode: string): void;
  typeText(text: string, clearFirst?: boolean): void;
  openDeepLink(uri: string): void;
  launchApp(): void;
  forceStopApp(): void;
  clearAppData(): void;
  clearLogcat(): void;
  readLogcat(): string;
  getMainActivityInstance(): string | null;
  countMainActivityStack(): number;
  getDisplayMetrics(): DisplayMetrics | null;
  setFontScale(scale: string): void;
  setDisplayDensity(dpi: number): void;
  resetDisplayDensity(): void;
  setAppLocales(locales: string): void;
  setPortraitRotation(): void;
  setLandscapeRotation(): void;
  waitForNode(
    predicate: (node: UiNode) => boolean,
    options?: { readonly timeoutMs?: number; readonly label?: string },
  ): Promise<UiNode | null>;
  waitForCondition(
    predicate: () => boolean | Promise<boolean>,
    timeoutMs: number,
  ): Promise<boolean>;
}

export function createMobileDeviceActions(
  runner: AdbRunner,
  serial: string,
  options?: {
    readonly sleep?: ((ms: number) => Promise<void>) | undefined;
    readonly pollIntervalMs?: number | undefined;
  },
): MobileDeviceActions {
  const sleep = options?.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const pollIntervalMs = options?.pollIntervalMs ?? 300;
  const run = (args: readonly string[], timeoutMs?: number): string =>
    runner.run(serial, args, timeoutMs);

  const dumpUiNodes = (): readonly UiNode[] => {
    run(["shell", "uiautomator", "dump", REMOTE_UI_DUMP_PATH]);
    const xml = run(["exec-out", "cat", REMOTE_UI_DUMP_PATH]);
    return parseUiAutomatorNodes(xml);
  };

  const waitForCondition = async (
    predicate: () => boolean | Promise<boolean>,
    timeoutMs: number,
  ): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      if (await predicate()) return true;
      if (Date.now() + pollIntervalMs > deadline) return false;
      await sleep(pollIntervalMs);
    }
  };

  return {
    serial,
    runner,
    sleep,
    pollIntervalMs,
    dumpUiNodes,
    tapPoint: (pt) => {
      run(["shell", "input", "tap", String(Math.round(pt.x)), String(Math.round(pt.y))]);
    },
    tapNode: (node) => {
      run(["shell", "input", "tap", String(node.center.x), String(node.center.y)]);
    },
    swipe: (from, to, durationMs = 280) => {
      run([
        "shell",
        "input",
        "swipe",
        String(Math.round(from.x)),
        String(Math.round(from.y)),
        String(Math.round(to.x)),
        String(Math.round(to.y)),
        String(Math.round(durationMs)),
      ]);
    },
    pressKey: (keyCode) => {
      run(["shell", "input", "keyevent", keyCode]);
    },
    typeText: (text, clearFirst = false) => {
      if (clearFirst) {
        run(["shell", "input", "keycombination", "113", "29"]);
        run(["shell", "input", "keyevent", "KEYCODE_DEL"]);
      }
      if (text.length > 0) {
        run(["shell", "input", "text", escapeAdbInputText(text)]);
      }
    },
    openDeepLink: (uri) => {
      const quoted = `'${uri.replace(/'/g, "'\\''")}'`;
      run(["shell", `am start -W -a android.intent.action.VIEW -d ${quoted} ${MOBILE_APP_ID}`]);
    },
    launchApp: () => {
      run(["shell", "am", "start", "-W", "-n", `${MOBILE_APP_ID}/.MainActivity`]);
    },
    forceStopApp: () => {
      run(["shell", "am", "force-stop", MOBILE_APP_ID]);
    },
    clearAppData: () => {
      run(["shell", "pm", "clear", MOBILE_APP_ID]);
    },
    clearLogcat: () => {
      run(["logcat", "-c"]);
    },
    readLogcat: () => run(["logcat", "-d", "-v", "time"], 20_000),
    getMainActivityInstance: () => {
      const fromTop = parseMainActivityInstanceId(run(["shell", "dumpsys", "activity", "top"]));
      if (fromTop !== null) return fromTop;
      return parseMainActivityInstanceId(run(["shell", "dumpsys", "activity", "activities"]));
    },
    countMainActivityStack: () =>
      countMainActivityStackRecords(run(["shell", "dumpsys", "activity", "activities"])),
    getDisplayMetrics: () =>
      parseDisplayMetrics({
        wmSizeOutput: run(["shell", "wm", "size"]),
        wmDensityOutput: run(["shell", "wm", "density"]),
        dumpsysDisplaysOutput: run(["shell", "dumpsys", "window", "displays"]),
        userRotationOutput: readOptionalSetting(runner, serial, [
          "shell",
          "settings",
          "get",
          "system",
          "user_rotation",
        ]) ?? undefined,
      }),
    setFontScale: (scale) => {
      run(["shell", "settings", "put", "system", "font_scale", scale]);
    },
    setDisplayDensity: (dpi) => {
      run(["shell", "wm", "density", String(dpi)]);
    },
    resetDisplayDensity: () => {
      run(["shell", "wm", "density", "reset"]);
    },
    setAppLocales: (locales) => {
      run(["shell", "cmd", "locale", "set-app-locales", MOBILE_APP_ID, "--locales", locales]);
    },
    setPortraitRotation: () => {
      run(["shell", "settings", "put", "system", "accelerometer_rotation", "0"]);
      run(["shell", "settings", "put", "system", "user_rotation", "0"]);
    },
    setLandscapeRotation: () => {
      run(["shell", "settings", "put", "system", "accelerometer_rotation", "0"]);
      run(["shell", "settings", "put", "system", "user_rotation", "1"]);
    },
    waitForNode: async (predicate, opts) => {
      const timeoutMs = opts?.timeoutMs ?? 12_000;
      const deadline = Date.now() + timeoutMs;
      while (true) {
        const matched = dumpUiNodes().find(predicate);
        if (matched) return matched;
        if (Date.now() + pollIntervalMs > deadline) return null;
        await sleep(pollIntervalMs);
      }
    },
    waitForCondition,
  };
}
