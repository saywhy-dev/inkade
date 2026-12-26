import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http, { type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, test } from "bun:test";
import {
  auditReaderTouchTargets,
  detectFatalLogcatEntries,
  evaluateControlClearance,
  isActivityInstanceRecreated,
  MOBILE_APP_ID,
  parseBounds,
  parseDisplayMetrics,
  parseMainActivityInstanceId,
  parseUiAutomatorNodes,
  countMainActivityStackRecords,
  type AdbRunner,
} from "./lib/mobile-android-adb.ts";
import {
  startIsolatedServerSession,
  type IsolatedServerSession,
  type SseStatsSnapshot,
} from "./lib/mobile-android-proxy.ts";
import {
  assertIsolatedTestDevice,
  assessMobileReleaseEvidence,
  listOnlineAdbDevices,
  MOBILE_RELEASE_SCENARIO_PROBES,
  resolveIsolatedTestDeviceSerial,
  runIsolatedAndroidDriver,
  type MobileReleaseEvidence,
} from "./verify-mobile-release.ts";

const CANDIDATE = {
  head: "a".repeat(40),
  sourceTree: "b".repeat(40),
};

const VALID_APK_SHA = "c".repeat(64);
const REPO_ROOT = join(import.meta.dir, "..");

function buildPassingScenarioChecks(scenario: string): Record<string, boolean> {
  const probe = MOBILE_RELEASE_SCENARIO_PROBES.get(scenario);
  if (!probe) throw new Error(`Unknown mobile scenario: ${scenario}`);
  const checks: Record<string, boolean> = {};
  for (const key of probe.required) {
    checks[key] = true;
  }
  return checks;
}

function buildValidEvidence(overrides: Partial<MobileReleaseEvidence> = {}): MobileReleaseEvidence {
  return {
    schemaVersion: 1,
    head: CANDIDATE.head,
    sourceTree: CANDIDATE.sourceTree,
    apkSha256: VALID_APK_SHA,
    device: "emulator-5588",
    avdName: "InkadeA1",
    control: true,
    collectedAt: "2026-12-20T01:00:00.000Z",
    scenarios: {
      "mobile-android-1": {
        control: true,
        checks: buildPassingScenarioChecks("mobile-android-1"),
      },
      "mobile-android-3": {
        control: true,
        checks: buildPassingScenarioChecks("mobile-android-3"),
      },
      "mobile-android-2": {
        control: true,
        checks: buildPassingScenarioChecks("mobile-android-2"),
      },
      "mobile-android-4": {
        control: true,
        checks: buildPassingScenarioChecks("mobile-android-4"),
      },
      "mobile-android-5": {
        control: true,
        checks: buildPassingScenarioChecks("mobile-android-5"),
      },
    },
    ...overrides,
  };
}

function xmlNode(
  id: string,
  bounds: string,
  options: { readonly text?: string; readonly className?: string; readonly clickable?: boolean; readonly selected?: boolean } = {},
): string {
  const text = (options.text ?? "").replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  const cls = options.className ?? "android.view.ViewGroup";
  return `<node resource-id="${MOBILE_APP_ID}:id/${id}" text="${text}" content-desc="" class="${cls}" package="${MOBILE_APP_ID}" clickable="${options.clickable ? "true" : "false"}" selected="${options.selected ? "true" : "false"}" bounds="${bounds}" />`;
}

function wrapXml(nodes: readonly string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><hierarchy rotation="0">${nodes.join("")}</hierarchy>`;
}

interface FakeUpstreamHandle {
  readonly url: string;
  readonly docState: { title: string; contentMarkdown: string };
  readonly close: () => Promise<void>;
}

async function startFakeInkadeUpstream(): Promise<FakeUpstreamHandle> {
  const docState = { title: "Initial Verify Title", contentMarkdown: "Initial body" };
  const sseClients = new Set<ServerResponse>();
  const seededTasks: Array<{ readonly id: string; readonly spaceId: string; readonly scheduledDate: string | null }> = [];
  let taskSeq = 0;
  let spaceSeq = 0;
  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? "/";
    const parsedUrl = new URL(rawUrl, "http://127.0.0.1");
    const path = parsedUrl.pathname;
    if (path === "/api/v1/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (path === "/api/v1/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
      res.write(": connected\n\n");
      sseClients.add(res);
      res.on("close", () => sseClients.delete(res));
      return;
    }
    if (req.method === "GET" && path === "/api/v1/tasks") {
      const auth = req.headers.authorization ?? "";
      const scopedAllowed = auth.includes("tok_t20_scoped");
      const scheduledState = parsedUrl.searchParams.get("scheduledState");
      const limit = Math.min(200, Number.parseInt(parsedUrl.searchParams.get("limit") ?? "50", 10));
      const cursor = parsedUrl.searchParams.get("cursor");
      const matched = seededTasks.filter((t) => {
        if (scopedAllowed && t.spaceId !== "spc_t20_ok") return false;
        if (scheduledState === "unscheduled" && t.scheduledDate !== null) return false;
        return true;
      });
      const start = cursor ? Number.parseInt(cursor.replace("tcur_", ""), 10) : 0;
      const slice = matched.slice(start, start + limit);
      const next = start + slice.length;
      const hasMore = next < matched.length;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          tasks: slice,
          total: matched.length,
          hasMore,
          nextCursor: hasMore ? `tcur_${next}` : null,
        }),
      );
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const bodyRaw = Buffer.concat(chunks).toString("utf8");
      const parsed = bodyRaw ? (JSON.parse(bodyRaw) as Record<string, string | null>) : {};
      if (req.method === "POST" && path === "/api/v1/spaces") {
        spaceSeq += 1;
        const slug = String(parsed.slug ?? "");
        let id = `spc_verify_${spaceSeq}`;
        if (slug.startsWith("t20-ok-")) id = "spc_t20_ok";
        else if (slug.startsWith("t20-no-")) id = "spc_t20_no";
        const gzipped = gzipSync(Buffer.from(JSON.stringify({ space: { id } })));
        res.writeHead(200, {
          "content-type": "application/json",
          "content-encoding": "gzip",
          "content-length": String(gzipped.byteLength),
        });
        res.end(gzipped);
        return;
      }
      if (req.method === "POST" && path === "/api/v1/projects") {
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ project: { id: "prj_t20_ok" } }));
        return;
      }
      if (req.method === "POST" && path === "/api/v1/tasks") {
        taskSeq += 1;
        const task = {
          id: `tsk_mock_${taskSeq}`,
          spaceId: String(parsed.spaceId ?? "spc_t20_ok"),
          scheduledDate: parsed.scheduledDate ?? null,
        };
        seededTasks.push(task);
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ task }));
        return;
      }
      if (req.method === "POST" && path === "/api/v1/tokens") {
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ rawToken: "tok_t20_scoped" }));
        return;
      }
      if (req.method === "POST" && path === "/api/v1/documents") {
        docState.title = parsed.title ?? docState.title;
        docState.contentMarkdown = parsed.contentMarkdown ?? docState.contentMarkdown;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ document: { id: "doc_verify_1" } }));
        return;
      }
      if (req.method === "PATCH" && path.startsWith("/api/v1/documents/")) {
        docState.title = parsed.title ?? docState.title;
        docState.contentMarkdown = parsed.contentMarkdown ?? docState.contentMarkdown;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ document: { id: "doc_verify_1", ...docState } }));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind fake upstream");
  return {
    url: `http://127.0.0.1:${addr.port}`,
    docState,
    close: async () => {
      for (const client of sseClients) client.end();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

interface MockDeviceConfig {
  readonly avdName?: string;
  readonly apkSha256: string;
  readonly upstream: FakeUpstreamHandle;
  readonly serverSession: IsolatedServerSession;
  readonly recreateOnFont?: boolean;
  readonly readerFindWidthPx?: number;
  readonly throwOnCaptureDraft?: boolean;
  readonly initialAppLocalesOutput?: string;
  readonly findBarHasCloseButton?: boolean;
  readonly imeConsumesFirstBackInFind?: boolean;
  readonly dropTopDumpOnceOnFont?: boolean;
  readonly startInLocalOnly?: boolean;
  readonly firstBindNonEmpty?: boolean;
  readonly firstBindEmpty?: boolean;
  readonly firstBindHiddenUntilScroll?: boolean;
  readonly ignoreFirstLocalAutoTap?: boolean;
}

interface MockDeviceState {
  screen: "connect" | "connect_first_bind" | "inbox" | "library" | "daily" | "tasks" | "tasks_unscheduled" | "capture" | "doc" | "settings" | "typography" | "find";
  unscheduledAllLoaded: boolean;
  firstBindScrolledIntoView: boolean;
  firstBindRevealed: boolean;
  localAutoSelected: boolean;
  localAutoTapCount: number;
  loginOnlyTapCount: number;
  originTab: "inbox" | "library" | "daily";
  focusedInput: "url" | "capture" | null;
  imeOpen: boolean;
  draftText: string;
  captureTitle: string;
  activitySeq: number;
  fontScale: string;
  densityDpi: number;
  rotation: number;
  inForeground: boolean;
  sseAbort: AbortController | null;
  readonly commands: string[];
  readonly logcat: string[];
}

function buildMockReaderXml(state: MockDeviceState, findWidthPx: number, docTitle: string): string {
  const isLand = state.rotation === 1 || state.rotation === 3;
  const headerTop = isLand ? 48 : 132;
  const headerLeft = isLand ? 120 : 20;
  const bottomLimit = isLand ? 1020 : 2200;
  return wrapXml([
    xmlNode("doc-read-header", `[${headerLeft},${headerTop}][${isLand ? 2280 : 1060},${headerTop + 140}]`),
    xmlNode("doc-header-back-btn", `[${headerLeft + 10},${headerTop + 10}][${headerLeft + 130},${headerTop + 130}]`, { clickable: true }),
    xmlNode("doc-header-find-btn", `[640,${headerTop + 10}][${640 + findWidthPx},${headerTop + 130}]`, { clickable: true }),
    xmlNode("doc-header-edit-btn", `[770,${headerTop + 10}][890,${headerTop + 130}]`, { clickable: true }),
    xmlNode("doc-header-more-capsule-btn", `[900,${headerTop + 10}][1020,${headerTop + 130}]`, { clickable: true }),
    xmlNode("doc-body-title-h1", `[40,${headerTop + 160}][1000,${headerTop + 260}]`, { text: docTitle }),
    xmlNode("doc-reader-floating-bar", `[${headerLeft},${bottomLimit - 140}][${isLand ? 2280 : 1060},${bottomLimit}]`),
    xmlNode("doc-reader-toc-btn", `[40,${bottomLimit - 130}][220,${bottomLimit - 10}]`, { clickable: true }),
    xmlNode("doc-reader-typography-btn", `[240,${bottomLimit - 130}][460,${bottomLimit - 10}]`, { clickable: true }),
    xmlNode("doc-reader-relations-btn", `[480,${bottomLimit - 130}][720,${bottomLimit - 10}]`, { clickable: true }),
    xmlNode("doc-header-more-btn", `[740,${bottomLimit - 130}][860,${bottomLimit - 10}]`, { clickable: true }),
  ]);
}

function renderMockScreenXml(state: MockDeviceState, config: MockDeviceConfig): string {
  const dock = [
    xmlNode("tab-btn-daily", "[40,2060][220,2190]", { clickable: true, selected: state.originTab === "daily" }),
    xmlNode("tab-btn-inbox", "[240,2060][420,2190]", { clickable: true, selected: state.originTab === "inbox" }),
    xmlNode("tab-btn-library", "[440,2060][620,2190]", { clickable: true, selected: state.originTab === "library" }),
    xmlNode("tabs-capture-fab", "[880,2060][1020,2190]", { clickable: true }),
  ];
  switch (state.screen) {
    case "connect":
      return wrapXml([
        xmlNode("connect-auth-mode-segmented", "[40,500][1040,620]"),
        xmlNode("connect-auth-mode-local-auto", "[540,510][1020,610]", { clickable: true, selected: state.localAutoSelected }),
        xmlNode("connect-server-url-input", "[40,300][1040,420]", { className: "android.widget.EditText", clickable: true }),
        xmlNode("connect-submit-btn", "[40,800][1040,930]", { text: "Verify & Connect", clickable: true }),
      ]);
    case "connect_first_bind": {
      const btnId = config.firstBindEmpty
        ? "connect-empty-login-only-btn"
        : "connect-non-empty-login-only-btn";
      const firstBindNodes = state.firstBindRevealed
        ? [
            xmlNode(
              btnId,
              state.firstBindScrolledIntoView ? "[40,400][1040,520]" : "[40,40][1040,140]",
              { text: "Sign in only", clickable: true },
            ),
          ]
        : [];
      return wrapXml([
        ...firstBindNodes,
        xmlNode("connect-auth-mode-segmented", "[40,600][1040,720]"),
      ]);
    }
    case "inbox":
      return wrapXml([xmlNode("inbox-header", "[40,140][900,260]"), xmlNode("inbox-settings-btn", "[910,140][1030,260]", { clickable: true }), ...dock]);
    case "library":
      return wrapXml([
        xmlNode("library-header", "[40,140][900,260]"),
        xmlNode("library-doc-row-doc_verify_1", "[40,320][1040,460]", { text: config.upstream.docState.title, clickable: true }),
        ...dock,
      ]);
    case "daily":
      return wrapXml([xmlNode("daily-header", "[40,140][900,260]"), ...dock]);
    case "tasks":
      return wrapXml([
        xmlNode("tasks-header", "[40,140][900,260]"),
        xmlNode("tasks-mode-unscheduled", "[640,280][1040,360]", { text: "Unscheduled 300", clickable: true }),
        ...dock,
      ]);
    case "tasks_unscheduled":
      return wrapXml([
        xmlNode("tasks-header", "[40,140][900,260]"),
        xmlNode("tasks-mode-unscheduled", "[640,280][1040,360]", { text: "Unscheduled 300", clickable: true, selected: true }),
        xmlNode("agenda-unscheduled-pool", "[40,380][1040,1900]"),
        ...(state.unscheduledAllLoaded
          ? []
          : [xmlNode("agenda-unscheduled-load-more", "[300,1920][780,2020]", { text: "Load more tasks", clickable: true })]),
        ...dock,
      ]);
    case "capture":
      return wrapXml([
        xmlNode("capture-cancel-btn", "[40,140][160,260]", { clickable: true }),
        xmlNode("capture-inline-title-input", "[40,300][1040,420]", { text: state.captureTitle, className: "android.widget.EditText", clickable: true }),
        xmlNode("capture-content-input", "[40,460][1040,900]", { text: state.draftText, className: "android.widget.EditText", clickable: true }),
      ]);
    case "doc":
      return buildMockReaderXml(state, config.readerFindWidthPx ?? 120, config.upstream.docState.title);
    case "settings":
      return wrapXml([xmlNode("settings-hub-screen", "[0,0][1080,2400]")]);
    case "typography":
      return wrapXml([xmlNode("doc-typography-sheet", "[0,1200][1080,2400]")]);
    case "find":
      return wrapXml([
        xmlNode("doc-in-note-find-bar", "[0,140][940,260]", { className: "android.widget.EditText" }),
        ...(config.findBarHasCloseButton === false
          ? []
          : [xmlNode("doc-find-close-btn", "[950,140][1070,260]", { clickable: true })]),
      ]);
  }
}

function createStatefulMockAdbRunner(config: MockDeviceConfig): {
  readonly runner: AdbRunner;
  readonly state: MockDeviceState;
  readonly cleanup: () => void;
} {
  const state: MockDeviceState = {
    screen: config.startInLocalOnly ? "daily" : "connect",
    originTab: config.startInLocalOnly ? "daily" : "inbox",
    unscheduledAllLoaded: false,
    firstBindScrolledIntoView: false,
    firstBindRevealed: !config.firstBindHiddenUntilScroll,
    localAutoSelected: false,
    localAutoTapCount: 0,
    loginOnlyTapCount: 0,
    focusedInput: null,
    imeOpen: false,
    draftText: "",
    captureTitle: "",
    activitySeq: 1,
    fontScale: "1.0",
    densityDpi: 420,
    rotation: 0,
    inForeground: false,
    sseAbort: null,
    commands: [],
    logcat: [],
  };
  const openSse = (): void => {
    if (state.sseAbort) return;
    const ctrl = new AbortController();
    state.sseAbort = ctrl;
    void fetch(`${config.serverSession.baseUrl}/api/v1/events`, { signal: ctrl.signal }).then(
      (resp) => resp.body?.getReader(),
      () => undefined,
    );
  };
  const closeSse = (): void => {
    if (!state.sseAbort) return;
    state.sseAbort.abort();
    state.sseAbort = null;
  };
  const recreateIfAllowed = (enabled = true): void => {
    if (enabled) state.activitySeq += 1;
  };
  const handleTap = (x: number, y: number): void => {
    const nodes = parseUiAutomatorNodes(renderMockScreenXml(state, config));
    const hit = nodes.find(
      (n) => n.clickable && x >= n.bounds.left && x <= n.bounds.right && y >= n.bounds.top && y <= n.bounds.bottom,
    );
    if (!hit) return;
    if (hit.resourceId.endsWith("/connect-auth-mode-local-auto")) {
      state.localAutoTapCount += 1;
      if (!config.ignoreFirstLocalAutoTap || state.localAutoTapCount >= 2) {
        state.localAutoSelected = true;
      }
    } else if (hit.resourceId.endsWith("/connect-server-url-input")) state.focusedInput = "url";
    else if (hit.resourceId.endsWith("/connect-submit-btn")) {
      if (config.firstBindNonEmpty || config.firstBindEmpty) {
        state.screen = "connect_first_bind";
        state.firstBindScrolledIntoView = false;
        state.firstBindRevealed = !config.firstBindHiddenUntilScroll;
      } else {
        state.screen = "inbox";
        state.originTab = "inbox";
        state.inForeground = true;
        openSse();
      }
    } else if (
      hit.resourceId.endsWith("/connect-non-empty-login-only-btn") ||
      hit.resourceId.endsWith("/connect-empty-login-only-btn")
    ) {
      state.loginOnlyTapCount += 1;
      state.screen = "inbox";
      state.originTab = "inbox";
      state.inForeground = true;
      openSse();
    } else if (hit.resourceId.endsWith("/tab-btn-inbox")) { state.screen = "inbox"; state.originTab = "inbox"; }
    else if (hit.resourceId.endsWith("/tab-btn-library")) { state.screen = "library"; state.originTab = "library"; }
    else if (hit.resourceId.endsWith("/tab-btn-daily")) { state.screen = "daily"; state.originTab = "daily"; }
    else if (hit.resourceId.endsWith("/tabs-capture-fab")) { state.screen = "capture"; state.focusedInput = "capture"; }
    else if (hit.resourceId.endsWith("/capture-cancel-btn")) { state.screen = state.originTab; state.draftText = ""; state.captureTitle = ""; }
    else if (hit.resourceId.endsWith("/capture-content-input")) state.focusedInput = "capture";
    else if (hit.resourceId.endsWith("/library-doc-row-doc_verify_1")) state.screen = "doc";
    else if (hit.resourceId.endsWith("/inbox-settings-btn")) state.screen = "settings";
    else if (hit.resourceId.endsWith("/doc-reader-typography-btn")) state.screen = "typography";
    else if (hit.resourceId.endsWith("/doc-header-find-btn")) {
      state.screen = "find";
      state.imeOpen = config.imeConsumesFirstBackInFind === true;
    } else if (hit.resourceId.endsWith("/doc-find-close-btn")) {
      state.screen = "doc";
      state.imeOpen = false;
    } else if (hit.resourceId.endsWith("/tasks-mode-unscheduled")) {
      state.screen = "tasks_unscheduled";
    } else if (hit.resourceId.endsWith("/agenda-unscheduled-load-more")) {
      state.unscheduledAllLoaded = true;
    }
  };

  const runner: AdbRunner = {
    run(_serial, args) {
      const cmd = args.join(" ");
      state.commands.push(cmd);
      if (cmd === "emu avd name") return config.avdName ?? "InkadeA1";
      if (cmd === "shell getprop sys.boot_completed") return "1";
      if (cmd.startsWith("install -r -g ")) return "Success";
      if (cmd === `shell pm path ${MOBILE_APP_ID}`) return `package:/data/app/${MOBILE_APP_ID}-1/base.apk`;
      if (cmd.startsWith("shell sha256sum ")) return `${config.apkSha256}  base.apk`;
      if (cmd === "shell settings get system font_scale") return state.fontScale;
      if (cmd === "shell settings get system accelerometer_rotation") return "1";
      if (cmd === "shell settings get system user_rotation") return String(state.rotation);
      if (cmd === "shell settings get secure autofill_service") return "null";
      if (cmd === `shell cmd locale get-app-locales ${MOBILE_APP_ID}`) {
        return config.initialAppLocalesOutput ?? "Locales for app.inkade.mobile: [en-US]";
      }
      if (cmd === "shell wm size") return "Physical size: 1080x2400";
      if (cmd === "shell wm density") return `Physical density: 420\nOverride density: ${state.densityDpi}`;
      if (cmd === "shell dumpsys window displays") {
        const isLand = state.rotation === 1 || state.rotation === 3;
        return isLand
          ? "mCurrentRotation=ROTATION_90 DisplayCutout{insets=Rect(88, 0 - 0, 0)} mStableInsets=Rect(88, 0 - 0, 48)"
          : "mCurrentRotation=ROTATION_0 DisplayCutout{insets=Rect(0, 128 - 0, 0)} mStableInsets=Rect(0, 128 - 0, 132)";
      }
      if (cmd === "shell dumpsys activity top") {
        if (config.dropTopDumpOnceOnFont && state.fontScale === "1.3") {
          return "";
        }
        const hex = state.activitySeq.toString(16).padStart(7, "0");
        return `  ACTIVITY ${MOBILE_APP_ID}/.MainActivity 7ef497a pid=2848 userId=0\n    Local Activity ${hex} State:`;
      }
      if (cmd === "shell dumpsys activity activities") {
        return `topResumedActivity=ActivityRecord{7ef497a u0 ${MOBILE_APP_ID}/.MainActivity t12}\n  * Hist #0: ActivityRecord{7ef497a u0 ${MOBILE_APP_ID}/.MainActivity t12}`;
      }
      if (cmd.startsWith("shell settings put system font_scale ")) {
        state.fontScale = args[5] ?? "1.0";
        recreateIfAllowed(config.recreateOnFont !== false);
        return "";
      }
      if (cmd.startsWith("shell wm density ")) {
        state.densityDpi = args[3] === "reset" ? 420 : Number.parseInt(args[3] ?? "420", 10);
        recreateIfAllowed(true);
        return "";
      }
      if (cmd.startsWith("shell cmd locale set-app-locales ")) {
        recreateIfAllowed(true);
        return "";
      }
      if (cmd.startsWith("shell settings put system user_rotation ")) {
        state.rotation = Number.parseInt(args[5] ?? "0", 10);
        return "";
      }
      if (cmd === "shell pm clear app.inkade.mobile") {
        state.screen = config.startInLocalOnly ? "daily" : "connect";
        state.originTab = config.startInLocalOnly ? "daily" : "inbox";
        state.firstBindScrolledIntoView = false;
        state.draftText = "";
        closeSse();
        return "Success";
      }
      if (cmd === "shell am force-stop app.inkade.mobile") { state.inForeground = false; state.draftText = ""; closeSse(); return ""; }
      if (cmd === "shell am start -W -n app.inkade.mobile/.MainActivity") {
        state.activitySeq += 1;
        state.inForeground = true;
        if (state.screen === "connect") state.screen = "connect";
        else openSse();
        return "Status: ok";
      }
      if (cmd.includes("am start -W -a android.intent.action.VIEW -d ")) {
        state.activitySeq += 1;
        state.inForeground = true;
        openSse();
        const urlMatch = /'([^']+)'/.exec(cmd);
        if (urlMatch?.[1]) {
          const parsed = new URL(urlMatch[1]);
          if (parsed.hostname === "connect") state.screen = "connect";
          if (parsed.hostname === "doc") state.screen = "doc";
          if (parsed.hostname === "inbox") { state.screen = "inbox"; state.originTab = "inbox"; }
          if (parsed.hostname === "tasks") { state.screen = "tasks"; state.unscheduledAllLoaded = false; }
          if (parsed.hostname === "capture") {
            state.screen = "capture";
            state.captureTitle = parsed.searchParams.get("title") ?? "";
            state.draftText = parsed.searchParams.get("text") ?? "";
          }
        }
        return "Status: ok";
      }
      if (cmd === "shell input keyevent KEYCODE_HOME") { state.inForeground = false; closeSse(); return ""; }
      if (cmd === "shell input keyevent KEYCODE_BACK") {
        if (state.screen === "find" && state.imeOpen) {
          state.imeOpen = false;
          return "";
        }
        if (state.screen === "doc" || state.screen === "settings" || state.screen === "capture") {
          state.screen = state.originTab;
          state.draftText = "";
          state.captureTitle = "";
        } else if (state.screen === "typography" || state.screen === "find") {
          state.screen = "doc";
        }
        return "";
      }
      if (cmd.startsWith("shell input swipe ")) {
        const y1 = Number.parseInt(args[4] ?? "0", 10);
        const y2 = Number.parseInt(args[6] ?? "0", 10);
        if (state.screen === "connect_first_bind" && y1 < y2) {
          state.firstBindRevealed = true;
          state.firstBindScrolledIntoView = true;
        }
        return "";
      }
      if (cmd.startsWith("shell input tap ")) {
        handleTap(Number.parseInt(args[3] ?? "0", 10), Number.parseInt(args[4] ?? "0", 10));
        return "";
      }
      if (cmd.startsWith("shell input text ")) {
        const decoded = (args[3] ?? "").replaceAll("%s", " ").replace(/\\(.)/g, "$1");
        if (state.focusedInput === "capture") {
          if (config.throwOnCaptureDraft) throw new Error("mock input failure");
          state.draftText = decoded;
        }
        return "";
      }
      if (cmd.startsWith("shell uiautomator dump ")) return "UI hierchary dumped";
      if (cmd.startsWith("exec-out cat ")) return renderMockScreenXml(state, config);
      if (cmd === "logcat -c") { state.logcat.length = 0; return ""; }
      if (cmd === "logcat -d -v time") return state.logcat.join("\n");
      return "";
    },
  };
  return { runner, state, cleanup: closeSse };
}

const activeTempDirs: string[] = [];
const activeSessions: IsolatedServerSession[] = [];
const activeUpstreams: FakeUpstreamHandle[] = [];
const activeCleanups: Array<() => void> = [];

afterEach(async () => {
  while (activeCleanups.length > 0) activeCleanups.pop()?.();
  while (activeSessions.length > 0) await activeSessions.pop()?.stop();
  while (activeUpstreams.length > 0) await activeUpstreams.pop()?.close();
  while (activeTempDirs.length > 0) rmSync(activeTempDirs.pop()!, { recursive: true, force: true });
});

describe("verify-mobile-release evidence validation and device guardrails", () => {
  test("passes when candidate HEAD, sourceTree, APK digest, control, and all required checks match", () => {
    const evidence = buildValidEvidence();
    for (const scenario of MOBILE_RELEASE_SCENARIO_PROBES.keys()) {
      expect(assessMobileReleaseEvidence(evidence, CANDIDATE, scenario, true)).toMatchObject({ status: "PASS" });
    }
  });

  test("blocks on dirty candidate, HEAD mismatch, sourceTree mismatch, or missing control", () => {
    const evidence = buildValidEvidence();
    expect(assessMobileReleaseEvidence(evidence, CANDIDATE, "mobile-android-3", false)).toMatchObject({ status: "BLOCKED", reason: "dirty-or-changed-candidate" });
    expect(assessMobileReleaseEvidence(buildValidEvidence({ head: "d".repeat(40) }), CANDIDATE, "mobile-android-3", true)).toMatchObject({ status: "BLOCKED", reason: "mobile-evidence-head-mismatch" });
    expect(assessMobileReleaseEvidence(buildValidEvidence({ sourceTree: "e".repeat(40) }), CANDIDATE, "mobile-android-3", true)).toMatchObject({ status: "BLOCKED", reason: "mobile-evidence-source-tree-mismatch" });
    expect(assessMobileReleaseEvidence(buildValidEvidence({ control: false }), CANDIDATE, "mobile-android-3", true)).toMatchObject({ status: "BLOCKED", reason: "missing-mobile-evidence-control" });
  });

  test("blocks on invalid apkSha256, missing required checks, or non-boolean check values", () => {
    expect(assessMobileReleaseEvidence(buildValidEvidence({ apkSha256: "not-a-sha256" }), CANDIDATE, "mobile-android-2", true)).toMatchObject({ status: "BLOCKED", reason: "invalid-mobile-apk-sha256" });
    const incompleteChecks = buildPassingScenarioChecks("mobile-android-4");
    delete incompleteChecks.landscapeNotchControlsClear;
    expect(assessMobileReleaseEvidence(buildValidEvidence({ scenarios: { "mobile-android-4": { control: true, checks: incompleteChecks } } }), CANDIDATE, "mobile-android-4", true)).toMatchObject({ status: "BLOCKED", reason: "incomplete-mobile-scenario-checks" });
    const nonBoolChecks = { ...buildPassingScenarioChecks("mobile-android-2"), coldDeepLinkWithParams: "true" as unknown as boolean };
    expect(assessMobileReleaseEvidence(buildValidEvidence({ scenarios: { "mobile-android-2": { control: true, checks: nonBoolChecks } } }), CANDIDATE, "mobile-android-2", true)).toMatchObject({ status: "BLOCKED", reason: "non-boolean-mobile-check" });
  });

  test("registers mobile-android-5 with 6 required checks and validates PASS/BLOCKED/FAIL", () => {
    const spec = MOBILE_RELEASE_SCENARIO_PROBES.get("mobile-android-5");
    expect(spec?.required).toEqual([
      "artifactMatches",
      "seeded300UnscheduledAuthorized",
      "initialLoadBoundedTo200",
      "badgeShowsAuthorizedTotal300",
      "filterMatchesTotalAndPaginates",
      "noFatals",
    ]);
    const valid = buildValidEvidence();
    expect(assessMobileReleaseEvidence(valid, CANDIDATE, "mobile-android-5", true)).toMatchObject({ status: "PASS" });
    const missingCheck = buildPassingScenarioChecks("mobile-android-5");
    delete missingCheck.filterMatchesTotalAndPaginates;
    expect(
      assessMobileReleaseEvidence(
        buildValidEvidence({ scenarios: { "mobile-android-5": { control: true, checks: missingCheck } } }),
        CANDIDATE,
        "mobile-android-5",
        true,
      ),
    ).toMatchObject({ status: "BLOCKED", reason: "incomplete-mobile-scenario-checks" });
    const failedCheck = { ...buildPassingScenarioChecks("mobile-android-5"), badgeShowsAuthorizedTotal300: false };
    expect(
      assessMobileReleaseEvidence(
        buildValidEvidence({ scenarios: { "mobile-android-5": { control: true, checks: failedCheck } } }),
        CANDIDATE,
        "mobile-android-5",
        true,
      ),
    ).toMatchObject({ status: "FAIL", reason: "mobile-scenario-check-failed" });
  });

  test("fails when any single scenario check is explicitly false even if other checks are missing", () => {
    expect(assessMobileReleaseEvidence(buildValidEvidence({ scenarios: { "mobile-android-3": { control: true, checks: { remoteEditVisibleForeground: false } } } }), CANDIDATE, "mobile-android-3", true)).toMatchObject({ status: "FAIL", reason: "mobile-scenario-check-failed" });
  });

  test("rejects emulator-5554 and non-emulator physical device serials", () => {
    expect(() => assertIsolatedTestDevice("emulator-5554", "InkadeA1")).toThrow(/5554|forbidden/i);
    expect(() => assertIsolatedTestDevice(" 127.0.0.1:5554 ", "InkadeA1")).toThrow(/5554|forbidden|emulator/i);
    expect(() => assertIsolatedTestDevice("R5CR123456X", "InkadeA1")).toThrow(/emulator/i);
    expect(() => assertIsolatedTestDevice("", "InkadeA1")).toThrow(/device/i);
    expect(() => assertIsolatedTestDevice("emulator-5588", "InkadeA1")).not.toThrow();
    expect(assessMobileReleaseEvidence(buildValidEvidence({ device: "emulator-5554" }), CANDIDATE, "mobile-android-1", true)).toMatchObject({ status: "BLOCKED", reason: "forbidden-or-invalid-mobile-device" });
  });

  test("auto-detects a sole non-5554 isolated emulator and prints actionable guidance when only 5554 is online", () => {
    const mixedOutput = [
      "List of devices attached",
      "emulator-5554\tdevice",
      "R5CR123456X\tdevice",
      "emulator-5588\tdevice",
      "",
    ].join("\n");
    expect(listOnlineAdbDevices(mixedOutput)).toEqual([
      "emulator-5554",
      "R5CR123456X",
      "emulator-5588",
    ]);
    expect(resolveIsolatedTestDeviceSerial(undefined, mixedOutput)).toBe("emulator-5588");
    expect(resolveIsolatedTestDeviceSerial("emulator-5590", mixedOutput)).toBe("emulator-5590");
    expect(() => resolveIsolatedTestDeviceSerial("emulator-5554", mixedOutput)).toThrow(/5554/);

    const only5554 = "List of devices attached\nemulator-5554\tdevice\n";
    expect(() => resolveIsolatedTestDeviceSerial(undefined, only5554)).toThrow(
      /emulator -avd InkadeA1 -port 5588[\s\S]*--out \/tmp\/inkade-mobile-evidence\.json/,
    );

    const multiIsolated = [
      "List of devices attached",
      "emulator-5588\tdevice",
      "emulator-5590\tdevice",
    ].join("\n");
    expect(() => resolveIsolatedTestDeviceSerial(undefined, multiIsolated)).toThrow(/Multiple isolated/);

    const empty = "List of devices attached\n\n";
    expect(() => resolveIsolatedTestDeviceSerial(undefined, empty)).toThrow(
      /emulator -avd InkadeA1 -port 5588/,
    );
  });
});

describe("mobile-android-adb parsers and audits", () => {
  test("parses UIAutomator XML entities, bounds, MainActivity recreation, and stack counts", () => {
    const xml = wrapXml([xmlNode("btn-a", "[10,20][130,140]", { text: "Tom & Jerry", clickable: true })]);
    const nodes = parseUiAutomatorNodes(xml);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]?.text).toBe("Tom & Jerry");
    expect(nodes[0]?.center).toEqual({ x: 70, y: 80 });
    expect(parseBounds("[100,50][90,60]")).toBeNull();
    expect(parseBounds("garbage")).toBeNull();

    const dumpsys = [
      "mResumedActivity: ActivityRecord{abc123 u0 app.inkade.mobile/.MainActivity t9}",
      "  * Hist #0: ActivityRecord{abc123 u0 app.inkade.mobile/.MainActivity t9}",
      "  * Hist #1: ActivityRecord{def456 u0 app.inkade.mobile/.MainActivity t9}",
    ].join("\n");
    expect(parseMainActivityInstanceId(dumpsys)).toBe("record:abc123");
    expect(countMainActivityStackRecords(dumpsys)).toBe(2);
    expect(parseMainActivityInstanceId("no matching app here")).toBeNull();

    // Android 15 `dumpsys activity top` keeps ActivityRecord constant across in-process recreation
    // while `Local Activity <hex> State:` changes on every recreate. Cross-namespace fallback
    // (`local:` -> `record:`) must NEVER report a false-positive recreation.
    const topBefore = [
      "  ACTIVITY app.inkade.mobile/.MainActivity 7ef497a pid=2848 userId=0",
      "    Local Activity 21f7eae State:",
    ].join("\n");
    const topAfter = [
      "  ACTIVITY app.inkade.mobile/.MainActivity 7ef497a pid=2848 userId=0",
      "    Local Activity a75ca62 State:",
    ].join("\n");
    const idBefore = parseMainActivityInstanceId(topBefore);
    const idAfter = parseMainActivityInstanceId(topAfter);
    const idFallback = parseMainActivityInstanceId(dumpsys);
    expect(idBefore).toBe("local:2848:21f7eae");
    expect(idAfter).toBe("local:2848:a75ca62");
    expect(isActivityInstanceRecreated(idBefore, idAfter)).toBe(true);
    expect(isActivityInstanceRecreated(idBefore, idBefore)).toBe(false);
    expect(isActivityInstanceRecreated(idBefore, idFallback)).toBe(false);
    expect(isActivityInstanceRecreated(idFallback, idAfter)).toBe(false);
  });

  test("audits portrait/landscape safe-area clearance, 44dp touch targets, and logcat fatals", () => {
    const portrait = parseDisplayMetrics({
      wmSizeOutput: "Physical size: 1080x2400",
      wmDensityOutput: "Physical density: 420",
      dumpsysDisplaysOutput: [
        "mCurrentRotation=ROTATION_0 DisplayCutout{insets=Rect(0, 120 - 0, 0)}",
        "InsetsSource id=b6510000 type=statusBars frame=[0,0][1080,136] visible=true flags= sideHint=TOP",
        "InsetsSource id=f9820001 type=navigationBars frame=[0,2337][1080,2400] visible=true flags= sideHint=BOTTOM",
      ].join("\n"),
    });
    expect(portrait).toMatchObject({ width: 1080, height: 2400, densityDpi: 420, insets: { top: 136, bottom: 63 } });
    expect(parseDisplayMetrics({ wmSizeOutput: "bad", wmDensityOutput: "bad", dumpsysDisplaysOutput: "" })).toBeNull();

    const nodes = parseUiAutomatorNodes(
      wrapXml([
        xmlNode("top-ok", "[40,136][200,256]"),
        xmlNode("top-bad", "[40,80][200,200]"),
        xmlNode("bottom-ok", "[40,2180][200,2300]"),
        xmlNode("bottom-bad", "[40,2250][200,2360]"),
        xmlNode("target-pass", "[0,0][116,116]"),
        xmlNode("target-fail", "[0,0][105,116]"),
      ]),
    );
    expect(evaluateControlClearance(nodes, ["top-ok"], portrait!, "top").ok).toBe(true);
    expect(evaluateControlClearance(nodes, ["top-bad"], portrait!, "top").ok).toBe(false);
    expect(evaluateControlClearance(nodes, ["bottom-ok"], portrait!, "bottom").ok).toBe(true);
    expect(evaluateControlClearance(nodes, ["bottom-bad"], portrait!, "bottom").ok).toBe(false);
    expect(auditReaderTouchTargets(nodes, ["target-pass"], 420, 44).ok).toBe(true);
    expect(auditReaderTouchTargets(nodes, ["target-fail"], 420, 44)).toMatchObject({
      ok: false,
      measurements: [{ id: "target-fail", widthDp: 40, meets44dp: false }],
    });

    const logcat = [
      "E AndroidRuntime: FATAL EXCEPTION: main",
      "E AndroidRuntime: Process: com.android.chrome, PID: 100",
      "E AndroidRuntime: java.lang.RuntimeException: ignored",
      "E ReactNativeJS: Unhandled JS Exception: boom",
      "E ActivityManager: ANR in app.inkade.mobile (app.inkade.mobile/.MainActivity)",
    ].join("\n");
    const fatals = detectFatalLogcatEntries(logcat, MOBILE_APP_ID);
    expect(fatals.map((f) => f.category)).toEqual(["react_native_js", "anr"]);
  });
});

describe("mobile-android-proxy and isolated driver end-to-end", () => {
  test("SSE-observing proxy counts active, peak, duplicate, and closed streams accurately", async () => {
    const upstream = await startFakeInkadeUpstream();
    activeUpstreams.push(upstream);
    const session = await startIsolatedServerSession({
      repoRoot: REPO_ROOT,
      runId: "proxytest",
      upstreamUrl: upstream.url,
    });
    activeSessions.push(session);

    const ctrl1 = new AbortController();
    const ctrl2 = new AbortController();
    const r1 = await fetch(`${session.baseUrl}/api/v1/events`, { signal: ctrl1.signal });
    expect(r1.status).toBe(200);
    await r1.body?.getReader().read();
    expect(session.proxy.getStats()).toMatchObject({ activeConnections: 1, peakActiveConnections: 1, sawMultipleConcurrent: false });

    const r2 = await fetch(`${session.baseUrl}/api/v1/events`, { signal: ctrl2.signal });
    expect(r2.status).toBe(200);
    await r2.body?.getReader().read();
    const statsRes = (await (await fetch(`${session.baseUrl}/__mobile_verify/sse-stats`)).json()) as SseStatsSnapshot;
    expect(statsRes).toMatchObject({ activeConnections: 2, peakActiveConnections: 2, sawMultipleConcurrent: true });

    ctrl1.abort();
    ctrl2.abort();
    await Bun.sleep(60);
    expect(session.proxy.getStats().activeConnections).toBe(0);
    expect(session.proxy.getStats().totalClosed).toBe(2);
  });

  test("runIsolatedAndroidDriver collects all 4 scenarios (47 checks) passing assessMobileReleaseEvidence", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-driver-pass-"));
    activeTempDirs.push(tmpDir);
    const apkPath = join(tmpDir, "app-release.apk");
    const outPath = join(tmpDir, "evidence.json");
    const apkContent = Buffer.from("fake-release-apk-bytes");
    writeFileSync(apkPath, apkContent);
    const apkSha256 = createHash("sha256").update(apkContent).digest("hex");

    const upstream = await startFakeInkadeUpstream();
    activeUpstreams.push(upstream);
    const session = await startIsolatedServerSession({ repoRoot: REPO_ROOT, runId: "rpass", upstreamUrl: upstream.url });
    activeSessions.push(session);
    const mock = createStatefulMockAdbRunner({ apkSha256, upstream, serverSession: session });
    activeCleanups.push(mock.cleanup);

    const evidence = await runIsolatedAndroidDriver({
      serial: "emulator-5588",
      avdName: "InkadeA1",
      apkPath,
      outputPath: outPath,
      runId: "rpass",
      adbRunner: mock.runner,
      serverSession: session,
      candidateOverride: CANDIDATE,
      stepTimeoutMs: 1_200,
      pollIntervalMs: 15,
      sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
    });

    const parsed = JSON.parse(readFileSync(outPath, "utf8")) as MobileReleaseEvidence;
    expect(parsed.apkSha256).toBe(apkSha256);
    expect(Object.keys(evidence.scenarios).sort()).toEqual([...MOBILE_RELEASE_SCENARIO_PROBES.keys()].sort());
    for (const [scenario, probe] of MOBILE_RELEASE_SCENARIO_PROBES.entries()) {
      expect(Object.keys(evidence.scenarios[scenario]!.checks)).toHaveLength(probe.required.length);
      expect(assessMobileReleaseEvidence(parsed, CANDIDATE, scenario, true)).toMatchObject({ status: "PASS" });
    }
    expect(mock.state.commands).toContain(`reverse --remove tcp:${session.port}`);
    expect(mock.state.commands).toContain("shell settings put system font_scale 1.0");
  });

  test("runIsolatedAndroidDriver reports FAIL when real checks fail and still restores AVD on errors", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-driver-fail-"));
    activeTempDirs.push(tmpDir);
    const apkPath = join(tmpDir, "app-release.apk");
    const outPath = join(tmpDir, "evidence.json");
    const apkContent = Buffer.from("fake-release-apk-fail");
    writeFileSync(apkPath, apkContent);
    const apkSha256 = createHash("sha256").update(apkContent).digest("hex");

    const upstream = await startFakeInkadeUpstream();
    activeUpstreams.push(upstream);
    const session = await startIsolatedServerSession({ repoRoot: REPO_ROOT, runId: "rfail", upstreamUrl: upstream.url });
    activeSessions.push(session);
    const mock = createStatefulMockAdbRunner({
      apkSha256,
      upstream,
      serverSession: session,
      recreateOnFont: false,
      dropTopDumpOnceOnFont: true,
      readerFindWidthPx: 105,
    });
    activeCleanups.push(mock.cleanup);

    const evidence = await runIsolatedAndroidDriver({
      serial: "emulator-5588",
      avdName: "InkadeA1",
      apkPath,
      outputPath: outPath,
      runId: "rfail",
      adbRunner: mock.runner,
      serverSession: session,
      candidateOverride: CANDIDATE,
      stepTimeoutMs: 120,
      pollIntervalMs: 10,
      sleepFn: () => Promise.resolve(),
    });
    expect(evidence.scenarios["mobile-android-1"]?.checks.fontActivityRecreated).toBe(false);
    expect(evidence.scenarios["mobile-android-4"]?.checks.readerTargetsMin44dp).toBe(false);
    expect(assessMobileReleaseEvidence(evidence, CANDIDATE, "mobile-android-1", true)).toMatchObject({ status: "FAIL" });
    expect(assessMobileReleaseEvidence(evidence, CANDIDATE, "mobile-android-4", true)).toMatchObject({ status: "FAIL" });

    // Wrong AVD must fail closed without mutating any device settings.
    const wrongMock = createStatefulMockAdbRunner({ avdName: "WrongAVD", apkSha256, upstream, serverSession: session });
    activeCleanups.push(wrongMock.cleanup);
    const wrongAvdErr = await runIsolatedAndroidDriver({
      serial: "emulator-5588",
      avdName: "InkadeA1",
      apkPath,
      outputPath: outPath,
      adbRunner: wrongMock.runner,
      serverSession: session,
      candidateOverride: CANDIDATE,
    }).catch((err: unknown) => err);
    expect(wrongAvdErr).toBeInstanceOf(Error);
    expect((wrongAvdErr as Error).message).toMatch(/Expected AVD/);
    expect(wrongMock.state.commands.some((c) => c.includes("settings put") || c.includes("wm density"))).toBe(false);
  });

  test("runIsolatedAndroidDriver restores baseline settings and removes reverse port when a command throws", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-driver-throw-"));
    activeTempDirs.push(tmpDir);
    const apkPath = join(tmpDir, "app-release.apk");
    const outPath = join(tmpDir, "evidence.json");
    const apkContent = Buffer.from("fake-release-apk-throw");
    writeFileSync(apkPath, apkContent);
    const apkSha256 = createHash("sha256").update(apkContent).digest("hex");

    const upstream = await startFakeInkadeUpstream();
    activeUpstreams.push(upstream);
    const session = await startIsolatedServerSession({ repoRoot: REPO_ROOT, runId: "rthrow", upstreamUrl: upstream.url });
    activeSessions.push(session);
    const mock = createStatefulMockAdbRunner({ apkSha256, upstream, serverSession: session });
    activeCleanups.push(mock.cleanup);

    let thrownOnce = false;
    const failingRunner: AdbRunner = {
      run(serial, args, timeoutMs) {
        if (args.join(" ") === "shell settings put system font_scale 1.3" && !thrownOnce) {
          thrownOnce = true;
          throw new Error("device dropped mid-config");
        }
        return mock.runner.run(serial, args, timeoutMs);
      },
    };

    const evidence = await runIsolatedAndroidDriver({
      serial: "emulator-5588",
      avdName: "InkadeA1",
      apkPath,
      outputPath: outPath,
      runId: "rthrow",
      adbRunner: failingRunner,
      serverSession: session,
      candidateOverride: CANDIDATE,
      stepTimeoutMs: 120,
      pollIntervalMs: 10,
      sleepFn: () => Promise.resolve(),
    });
    expect(assessMobileReleaseEvidence(evidence, CANDIDATE, "mobile-android-1", true)).toMatchObject({ status: "FAIL" });
    expect(mock.state.commands).toContain(`reverse --remove tcp:${session.port}`);
    expect(mock.state.commands).toContain("shell settings put system font_scale 1.0");
    expect(mock.state.commands).toContain("shell settings put system user_rotation 0");
    expect(mock.state.commands).toContain("shell settings put system accelerometer_rotation 1");
  });

  test("restores empty app locales without empty --locales arg, closes find bar past IME back consumption, and aborts on watchdog timeout", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-driver-edge-"));
    activeTempDirs.push(tmpDir);
    const apkPath = join(tmpDir, "app-release.apk");
    const outPath = join(tmpDir, "evidence.json");
    const apkContent = Buffer.from("fake-release-apk-edge");
    writeFileSync(apkPath, apkContent);
    const apkSha256 = createHash("sha256").update(apkContent).digest("hex");

    const upstream = await startFakeInkadeUpstream();
    activeUpstreams.push(upstream);
    const session = await startIsolatedServerSession({ repoRoot: REPO_ROOT, runId: "redge", upstreamUrl: upstream.url });
    activeSessions.push(session);
    const mock = createStatefulMockAdbRunner({
      apkSha256,
      upstream,
      serverSession: session,
      initialAppLocalesOutput: "Locales for app.inkade.mobile: []",
      findBarHasCloseButton: false,
      imeConsumesFirstBackInFind: true,
    });
    activeCleanups.push(mock.cleanup);

    const evidence = await runIsolatedAndroidDriver({
      serial: "emulator-5588",
      avdName: "InkadeA1",
      apkPath,
      outputPath: outPath,
      runId: "redge",
      adbRunner: mock.runner,
      serverSession: session,
      candidateOverride: CANDIDATE,
      stepTimeoutMs: 1_200,
      pollIntervalMs: 15,
      sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
    });

    expect(assessMobileReleaseEvidence(evidence, CANDIDATE, "mobile-android-4", true)).toMatchObject({ status: "PASS" });
    expect(mock.state.commands).toContain(`shell cmd locale set-app-locales ${MOBILE_APP_ID} --user current`);
    expect(mock.state.commands.some((c) => c.endsWith("--locales ") || c.endsWith("--locales"))).toBe(false);

    // Watchdog budget expiration must abort between scenarios instead of silently continuing.
    const timeoutMock = createStatefulMockAdbRunner({ apkSha256, upstream, serverSession: session });
    activeCleanups.push(timeoutMock.cleanup);
    const timeoutErr = await runIsolatedAndroidDriver({
      serial: "emulator-5588",
      avdName: "InkadeA1",
      apkPath,
      outputPath: outPath,
      runId: "rtimeout",
      adbRunner: timeoutMock.runner,
      serverSession: session,
      candidateOverride: CANDIDATE,
      timeoutMs: 15,
      stepTimeoutMs: 500,
      pollIntervalMs: 10,
      sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 25))),
    }).catch((err: unknown) => err);
    expect(timeoutErr).toBeInstanceOf(Error);
    expect((timeoutErr as Error).message).toMatch(/watchdog budget/i);
  });

  test("runIsolatedAndroidDriver opens inkade://connect from local_only initial landing and completes first-bind login", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-driver-local-only-"));
    activeTempDirs.push(tmpDir);
    const apkPath = join(tmpDir, "app-release.apk");
    const outPath = join(tmpDir, "evidence.json");
    const apkContent = Buffer.from("fake-release-apk-local-only");
    writeFileSync(apkPath, apkContent);
    const apkSha256 = createHash("sha256").update(apkContent).digest("hex");

    const upstream = await startFakeInkadeUpstream();
    activeUpstreams.push(upstream);
    const session = await startIsolatedServerSession({
      repoRoot: REPO_ROOT,
      runId: "rlocalonly",
      upstreamUrl: upstream.url,
    });
    activeSessions.push(session);
    const mock = createStatefulMockAdbRunner({
      apkSha256,
      upstream,
      serverSession: session,
      startInLocalOnly: true,
      firstBindNonEmpty: true,
    });
    activeCleanups.push(mock.cleanup);

    const evidence = await runIsolatedAndroidDriver({
      serial: "emulator-5588",
      avdName: "InkadeA1",
      apkPath,
      outputPath: outPath,
      runId: "rlocalonly",
      adbRunner: mock.runner,
      serverSession: session,
      candidateOverride: CANDIDATE,
      stepTimeoutMs: 1_200,
      pollIntervalMs: 15,
      sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
    });

    const connectDeepLinkIdx = mock.state.commands.findIndex((c) => c.includes("inkade://connect"));
    const forceStopAfterConnectIdx = mock.state.commands.findIndex(
      (c, idx) => idx > connectDeepLinkIdx && c === "shell am force-stop app.inkade.mobile",
    );
    const launchAfterForceStopIdx = mock.state.commands.findIndex(
      (c, idx) =>
        idx > forceStopAfterConnectIdx && c === "shell am start -W -n app.inkade.mobile/.MainActivity",
    );
    expect(connectDeepLinkIdx).toBeGreaterThanOrEqual(0);
    expect(forceStopAfterConnectIdx).toBeGreaterThan(connectDeepLinkIdx);
    expect(launchAfterForceStopIdx).toBeGreaterThan(forceStopAfterConnectIdx);
    expect(
      mock.state.commands.some((c) => c === "shell input swipe 540 700 540 1700 260"),
    ).toBe(true);
    for (const scenario of MOBILE_RELEASE_SCENARIO_PROBES.keys()) {
      expect(assessMobileReleaseEvidence(evidence, CANDIDATE, scenario, true)).toMatchObject({
        status: "PASS",
      });
    }
  });

  test("runIsolatedAndroidDriver retries local-auto selection, scrolls to reveal hidden first-bind button, and taps login-only once", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-driver-hidden-fb-"));
    activeTempDirs.push(tmpDir);
    const apkPath = join(tmpDir, "app-release.apk");
    const outPath = join(tmpDir, "evidence.json");
    const apkContent = Buffer.from("fake-release-apk-hidden-fb");
    writeFileSync(apkPath, apkContent);
    const apkSha256 = createHash("sha256").update(apkContent).digest("hex");

    const upstream = await startFakeInkadeUpstream();
    activeUpstreams.push(upstream);
    const session = await startIsolatedServerSession({
      repoRoot: REPO_ROOT,
      runId: "rhiddenfb",
      upstreamUrl: upstream.url,
    });
    activeSessions.push(session);
    const mock = createStatefulMockAdbRunner({
      apkSha256,
      upstream,
      serverSession: session,
      startInLocalOnly: true,
      firstBindNonEmpty: true,
      firstBindHiddenUntilScroll: true,
      ignoreFirstLocalAutoTap: true,
    });
    activeCleanups.push(mock.cleanup);

    const evidence = await runIsolatedAndroidDriver({
      serial: "emulator-5588",
      avdName: "InkadeA1",
      apkPath,
      outputPath: outPath,
      runId: "rhiddenfb",
      adbRunner: mock.runner,
      serverSession: session,
      candidateOverride: CANDIDATE,
      stepTimeoutMs: 1_200,
      pollIntervalMs: 15,
      sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
    });

    expect(mock.state.localAutoTapCount).toBe(2);
    expect(mock.state.localAutoSelected).toBe(true);
    expect(mock.state.loginOnlyTapCount).toBe(1);
    expect(
      mock.state.commands.some((c) => c === "shell input swipe 540 700 540 1700 260"),
    ).toBe(true);
    for (const scenario of MOBILE_RELEASE_SCENARIO_PROBES.keys()) {
      expect(assessMobileReleaseEvidence(evidence, CANDIDATE, scenario, true)).toMatchObject({
        status: "PASS",
      });
    }
  });

  test("runIsolatedAndroidDriver supports empty-target connect-empty-login-only-btn first-bind flow", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-driver-empty-fb-"));
    activeTempDirs.push(tmpDir);
    const apkPath = join(tmpDir, "app-release.apk");
    const outPath = join(tmpDir, "evidence.json");
    const apkContent = Buffer.from("fake-release-apk-empty-fb");
    writeFileSync(apkPath, apkContent);
    const apkSha256 = createHash("sha256").update(apkContent).digest("hex");

    const upstream = await startFakeInkadeUpstream();
    activeUpstreams.push(upstream);
    const session = await startIsolatedServerSession({
      repoRoot: REPO_ROOT,
      runId: "remptyfb",
      upstreamUrl: upstream.url,
    });
    activeSessions.push(session);
    const mock = createStatefulMockAdbRunner({
      apkSha256,
      upstream,
      serverSession: session,
      startInLocalOnly: true,
      firstBindEmpty: true,
    });
    activeCleanups.push(mock.cleanup);

    const evidence = await runIsolatedAndroidDriver({
      serial: "emulator-5588",
      avdName: "InkadeA1",
      apkPath,
      outputPath: outPath,
      runId: "remptyfb",
      adbRunner: mock.runner,
      serverSession: session,
      candidateOverride: CANDIDATE,
      stepTimeoutMs: 1_200,
      pollIntervalMs: 15,
      sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
    });

    expect(mock.state.loginOnlyTapCount).toBe(1);
    for (const scenario of MOBILE_RELEASE_SCENARIO_PROBES.keys()) {
      expect(assessMobileReleaseEvidence(evidence, CANDIDATE, scenario, true)).toMatchObject({
        status: "PASS",
      });
    }
  });
});
