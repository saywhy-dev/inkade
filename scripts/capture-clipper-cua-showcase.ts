#!/usr/bin/env bun
/**
 * Reproducible real-Chrome Incognito showcase generator for Inkade Web Clipper (MV3).
 *
 * Drives the locally installed Google Chrome via `cua-driver` (macOS Computer Use) inside
 * an isolated clean profile + Incognito window, loads the built MV3 extension bundle
 * (`apps/clipper/dist/chrome`), visits live MDN `Web_Locks_API` pages (EN and ZH), captures
 * 4 Retina (2880x1780) scenes per locale (Popup, W3C Highlights + Floating Toolbar, Shadow
 * DOM Reader View, and native Chrome Side Panel), and composites editorial Warm Paper (Light)
 * and Pure Graphite (Dark) 2x2 README galleries.
 *
 * Usage:
 *   bun run capture:clipper-showcase                      # capture EN + ZH via real Chrome + composite
 *   bun run capture:clipper-showcase -- --locale en-US    # capture one locale + composite
 *   bun run capture:clipper-showcase -- --compose-only    # re-composite existing PNGs without Chrome
 *   bun run capture:clipper-showcase -- --compose-only --theme studio-fog --dark-theme pure-graphite
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser } from "@playwright/test";
import { resolveCachedChromiumExecutable } from "../e2e/helpers/chromium.ts";
import {
  assertCuaPrerequisites,
  createW3cHighlight,
  cropRetinaDesktopWindow,
  findElement,
  listChromeWindows,
  runCua,
  startEphemeralClipperServer,
  terminatePidGracefully,
  type CuaWindowBounds,
  type CuaWindowState,
} from "./showcase/clipper-cua-driver.ts";
import {
  buildStageSurfaceCss,
  DEFAULT_DARK_STAGE_THEME,
  DEFAULT_LIGHT_STAGE_THEME,
  deriveDarkVariantPath,
  parseShowcaseStageTheme,
  SHOWCASE_STAGE_THEMES,
  type ShowcaseStageThemeId,
} from "./showcase/stage-themes.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const EXTENSION_DIR = join(REPO_ROOT, "apps/clipper/dist/chrome");
const DEFAULT_CHROME_BIN =
  process.env.INKADE_CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WINDOW_FRAME: CuaWindowBounds = { x: 240, y: 95, width: 1440, height: 890 };

type ShowcaseLocale = "en-US" | "zh-CN";
type ClipperShotId = "popup" | "highlights" | "reader" | "sidepanel";

const SHOT_ORDER: readonly ClipperShotId[] = ["popup", "highlights", "reader", "sidepanel"];

interface LocaleShowcaseSpec {
  readonly locale: ShowcaseLocale;
  readonly outRelDir: string;
  readonly compositeRelPath: string;
  readonly articleUrl: string;
  readonly spaceQuery: string;
  readonly clipBtnPattern: RegExp;
  readonly readerBtnPattern: RegExp;
  readonly sidePanelBtnPattern: RegExp;
  readonly highlightOne: { readonly quote: string; readonly prefix: string; readonly note: string };
  readonly highlightTwo: { readonly quote: string; readonly prefix: string; readonly note: string };
  readonly amberSearch: string;
  readonly dragTargetText: string;
  readonly initialScrollLines: number;
  readonly sidePanelScrollLines: number;
  readonly sidePanelTopMarker: string;
  readonly captions: Readonly<Record<ClipperShotId, { readonly title: string; readonly meta: string }>>;
}

const LOCALE_SPECS: Readonly<Record<ShowcaseLocale, LocaleShowcaseSpec>> = {
  "en-US": {
    locale: "en-US",
    outRelDir: "docs/assets/showcase/clipper",
    compositeRelPath: "docs/assets/showcase/clipper-showcase.png",
    articleUrl: "https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API",
    spaceQuery: "Architecture",
    clipBtnPattern: /Clip Page/i,
    readerBtnPattern: /Reader View/i,
    sidePanelBtnPattern: /Side Panel/i,
    highlightOne: {
      quote:
        "allows scripts running in one tab or worker to asynchronously acquire a lock, hold it while work is performed, then release it.",
      prefix: "The Web Locks API ",
      note: "Core primitive behind Inkade multi-tab Sync V4 leader election.",
    },
    highlightTwo: {
      quote: "ensure that only one tab is syncing data between the network and Indexed DB",
      prefix: "if a web app running in multiple tabs wants to ",
      note: "Matches our single-leader OPFS/IDB outbox guarantee.",
    },
    amberSearch: "Core primitive",
    dragTargetText: "Work is done while holding",
    initialScrollLines: 4,
    sidePanelScrollLines: 3,
    sidePanelTopMarker: "Tech Docs",
    captions: {
      popup: { title: "One-key clip popup", meta: "DOM extraction & Spaces" },
      highlights: { title: "W3C web highlights", meta: "Floating selection toolbar" },
      reader: { title: "Shadow DOM Reader", meta: "Sepia view & highlights rail" },
      sidepanel: { title: "Companion Side Panel", meta: "Synced notes & handoff" },
    },
  },
  "zh-CN": {
    locale: "zh-CN",
    outRelDir: "docs/assets/showcase/zh-CN/clipper",
    compositeRelPath: "docs/assets/showcase/zh-CN/clipper-showcase.png",
    articleUrl: "https://developer.mozilla.org/zh-CN/docs/Web/API/Web_Locks_API",
    spaceQuery: "架构",
    clipBtnPattern: /剪藏整页/,
    readerBtnPattern: /阅读视图/,
    sidePanelBtnPattern: /侧边|侧栏/,
    highlightOne: {
      quote: "允许在一个标签页或 worker 中运行的脚本异步获取锁，在执行工作时持有锁，最后释放锁。",
      prefix: "Web Locks API ",
      note: "Inkade 多标签页 Sync V4 选主机制的底层原语。",
    },
    highlightTwo: {
      quote: "确保只有一个标签页在网络和索引数据库之间同步数据",
      prefix: "如果在多个标签页中运行的 Web 应用程序想要",
      note: "对应单写者 OPFS/IDB Outbox 队列不变量。",
    },
    amberSearch: "底层原语",
    dragTargetText: "在异步任务中持有锁",
    initialScrollLines: 5,
    sidePanelScrollLines: 6,
    sidePanelTopMarker: "技术文档",
    captions: {
      popup: { title: "一键剪藏弹窗", meta: "正文提取与空间归档" },
      highlights: { title: "网页 W3C 高亮", meta: "划词浮条与原文回显" },
      reader: { title: "沉浸阅读视图", meta: "暖纸排版与高亮侧轨" },
      sidepanel: { title: "伴随侧边栏", meta: "批注同步与工具派发" },
    },
  },
};

function log(message: string): void {
  process.stderr.write(`[clipper-cua] ${message}\n`);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function queryWindow(
  pid: number,
  windowId: number,
  query: string,
  session: string,
): CuaWindowState {
  return runCua<CuaWindowState>("get_window_state", {
    pid,
    window_id: windowId,
    include_screenshot: false,
    query,
    tree_format: "elements",
    timeout_ms: 5000,
    session,
  });
}

function saveRetinaWindowShot(
  pid: number,
  windowId: number,
  outPath: string,
  session: string,
): void {
  runCua("get_window_state", {
    pid,
    window_id: windowId,
    include_accessibility_tree: false,
    max_image_dimension: 0,
    screenshot_out_file: outPath,
    session,
  });
}

async function installUnpackedExtension(
  pid: number,
  mainWid: number,
  session: string,
): Promise<void> {
  const sAddr = queryWindow(pid, mainWid, "地址和搜索栏|Address and search bar", session);
  const addr = findElement(sAddr, (e) => e.role === "AXTextField", "address bar");
  runCua("click", { pid, window_id: mainWid, element_token: addr.element_token, delivery_mode: "foreground", session });
  runCua("hotkey", { pid, window_id: mainWid, keys: ["cmd", "a"], delivery_mode: "foreground", session });
  runCua("type_text", { pid, window_id: mainWid, text: "chrome://extensions", delivery_mode: "foreground", session });
  runCua("press_key", { pid, window_id: mainWid, key: "return", delivery_mode: "foreground", session });
  await Bun.sleep(1000);

  const sDev = queryWindow(pid, mainWid, "开发者模式|Developer mode", session);
  const devCb = findElement(sDev, (e) => e.role === "AXCheckBox", "Developer mode checkbox");
  runCua("click", { pid, window_id: mainWid, element_token: devCb.element_token, delivery_mode: "foreground", session });
  await Bun.sleep(500);

  const sLoad = queryWindow(pid, mainWid, "加载未打包|Load unpacked", session);
  const loadBtn = findElement(sLoad, (e) => e.role === "AXButton", "Load unpacked button");
  runCua("click", { pid, window_id: mainWid, element_token: loadBtn.element_token, delivery_mode: "foreground", session });
  await Bun.sleep(900);

  const openWin = listChromeWindows(pid).find(
    (w) => w.is_on_screen && w.window_id !== mainWid && /打开|Open/.test(w.title),
  );
  if (!openWin) throw new Error("macOS file picker sheet did not open");

  runCua("hotkey", { pid, window_id: openWin.window_id, keys: ["cmd", "shift", "g"], delivery_mode: "foreground", session });
  await Bun.sleep(600);
  const gotoWin = listChromeWindows(pid).find(
    (w) => w.is_on_screen && w.window_id !== mainWid && w.window_id !== openWin.window_id && w.bounds.height < 400,
  );
  if (!gotoWin) throw new Error("macOS GoToFolder sheet did not open");

  const sGoto = runCua<CuaWindowState>("get_window_state", {
    pid,
    window_id: gotoWin.window_id,
    include_screenshot: false,
    tree_format: "elements",
    session,
  });
  const pathField = findElement(sGoto, (e) => e.role === "AXTextField", "GoTo path text field");
  runCua("set_value", { pid, window_id: gotoWin.window_id, element_token: pathField.element_token, value: EXTENSION_DIR, session });
  runCua("press_key", { pid, window_id: gotoWin.window_id, key: "return", delivery_mode: "foreground", session });
  await Bun.sleep(800);

  const sOk = queryWindow(pid, openWin.window_id, "选择|Select", session);
  const okBtn = findElement(sOk, (e) => e.role === "AXButton" && /^(选择|Select)$/.test(e.label ?? ""), "Select button");
  runCua("click", { pid, window_id: openWin.window_id, element_token: okBtn.element_token, delivery_mode: "foreground", session });
  await Bun.sleep(1200);
}

async function enableIncognitoAndConfigureOptions(params: {
  readonly pid: number;
  readonly mainWid: number;
  readonly baseUrl: string;
  readonly rawToken: string;
  readonly spec: LocaleShowcaseSpec;
  readonly session: string;
}): Promise<void> {
  const { pid, mainWid, baseUrl, rawToken, spec, session } = params;
  const sDet = queryWindow(pid, mainWid, "详情|Details", session);
  const detBtn = findElement(sDet, (e) => e.role === "AXButton" && /^(详情|Details)$/.test(e.label ?? ""), "Details button");
  runCua("click", { pid, window_id: mainWid, element_token: detBtn.element_token, delivery_mode: "foreground", session });
  await Bun.sleep(600);

  const sTogs = queryWindow(
    pid,
    mainWid,
    "固定到工具栏|Pin to toolbar|在无痕模式下启用|Allow in Incognito|扩展程序选项|Extension options",
    session,
  );
  const pinCb = findElement(sTogs, (e) => e.role === "AXCheckBox" && /固定到工具栏|Pin to toolbar/.test(e.label ?? ""), "Pin toggle");
  const incCb = findElement(sTogs, (e) => e.role === "AXCheckBox" && /在无痕模式下启用|Allow in Incognito/.test(e.label ?? ""), "Incognito toggle");
  const optLink = findElement(sTogs, (e) => e.role === "AXLink" && /扩展程序选项|Extension options/.test(e.label ?? ""), "Options link");
  runCua("click", { pid, window_id: mainWid, element_token: pinCb.element_token, delivery_mode: "foreground", session });
  await Bun.sleep(250);
  runCua("click", { pid, window_id: mainWid, element_token: incCb.element_token, delivery_mode: "foreground", session });
  await Bun.sleep(300);
  runCua("click", { pid, window_id: mainWid, element_token: optLink.element_token, delivery_mode: "foreground", session });
  await Bun.sleep(1000);

  const sOpt = queryWindow(pid, mainWid, "服务器地址|Server URL|Scoped API Token|保存设置|Save Settings", session);
  const srvF = findElement(sOpt, (e) => e.role === "AXTextField" && /服务器地址|Server URL/.test(e.label ?? ""), "Server URL input");
  const tokF = findElement(sOpt, (e) => e.role === "AXTextField" && /Token/.test(e.label ?? ""), "Scoped API Token input");
  const saveB = findElement(sOpt, (e) => e.role === "AXButton" && /保存|Save/.test(e.label ?? ""), "Save button");

  runCua("click", { pid, window_id: mainWid, element_token: srvF.element_token, delivery_mode: "foreground", session });
  runCua("hotkey", { pid, window_id: mainWid, keys: ["cmd", "a"], delivery_mode: "foreground", session });
  runCua("type_text", { pid, window_id: mainWid, text: baseUrl, delivery_mode: "foreground", session });
  runCua("click", { pid, window_id: mainWid, element_token: tokF.element_token, delivery_mode: "foreground", session });
  runCua("hotkey", { pid, window_id: mainWid, keys: ["cmd", "a"], delivery_mode: "foreground", session });
  runCua("type_text", { pid, window_id: mainWid, text: rawToken, delivery_mode: "foreground", session });
  await Bun.sleep(200);
  runCua("click", { pid, window_id: mainWid, element_token: saveB.element_token, delivery_mode: "foreground", session });
  await Bun.sleep(900);

  const sCapNav = queryWindow(pid, mainWid, "采集与阅读|Capture & Reader", session);
  const capBtn = findElement(sCapNav, (e) => e.role === "AXButton", "Capture & Reader nav");
  runCua("click", { pid, window_id: mainWid, element_token: capBtn.element_token, delivery_mode: "foreground", session });
  await Bun.sleep(500);

  const sLang = queryWindow(pid, mainWid, "简体中文|English", session);
  const langBox = findElement(sLang, (e) => e.role === "AXComboBox", "Language select");
  const currentLang = `${langBox.value ?? ""} ${langBox.label ?? ""}`;
  const targetLang = spec.locale === "en-US" ? "English" : "简体中文";
  if (!currentLang.includes(targetLang)) {
    runCua("click", { pid, window_id: mainWid, element_token: langBox.element_token, delivery_mode: "foreground", session });
    await Bun.sleep(350);
    const direction = currentLang.includes("English") ? "up" : "down";
    runCua("press_key", { pid, window_id: mainWid, key: direction, delivery_mode: "foreground", session });
    runCua("press_key", { pid, window_id: mainWid, key: "return", delivery_mode: "foreground", session });
    await Bun.sleep(500);
  }

  const sSp = queryWindow(pid, mainWid, "Unspecified|不指定", session);
  const spBox = (sSp.elements ?? []).find((e) => e.role === "AXComboBox");
  if (spBox) {
    runCua("click", { pid, window_id: mainWid, element_token: spBox.element_token, delivery_mode: "foreground", session });
    await Bun.sleep(350);
    const sOpts = queryWindow(pid, mainWid, spec.spaceQuery, session);
    const opt = (sOpts.elements ?? []).find(
      (e) => (e.label ?? e.value ?? "").includes(spec.spaceQuery) && e.role !== "AXComboBox",
    );
    if (opt) {
      runCua("click", { pid, window_id: mainWid, element_token: opt.element_token, delivery_mode: "foreground", session });
      await Bun.sleep(350);
    }
  }
}

async function captureFourIncognitoScenes(params: {
  readonly pid: number;
  readonly mainWid: number;
  readonly incWid: number;
  readonly baseUrl: string;
  readonly rawToken: string;
  readonly spec: LocaleShowcaseSpec;
  readonly outDir: string;
  readonly scratchDir: string;
  readonly session: string;
}): Promise<void> {
  const { pid, mainWid, incWid, baseUrl, rawToken, spec, outDir, scratchDir, session } = params;

  // Navigate Incognito window to live MDN page
  const sAddr = queryWindow(pid, incWid, "地址和搜索栏|Address and search bar", session);
  const addr = findElement(sAddr, (e) => e.role === "AXTextField", "Incognito address bar");
  runCua("click", { pid, window_id: incWid, element_token: addr.element_token, delivery_mode: "foreground", session });
  runCua("hotkey", { pid, window_id: incWid, keys: ["cmd", "a"], delivery_mode: "foreground", session });
  runCua("type_text", { pid, window_id: incWid, text: spec.articleUrl, delivery_mode: "foreground", session });
  runCua("press_key", { pid, window_id: incWid, key: "return", delivery_mode: "foreground", session });
  await Bun.sleep(2800);
  runCua("press_key", { pid, window_id: incWid, key: "escape", delivery_mode: "foreground", session });
  await Bun.sleep(250);

  // 1. Popup capture + verify real Chrome MV3 popup expanded cleanly
  log(`[${spec.locale}] capturing popup.png`);
  runCua("hotkey", { pid, window_id: incWid, keys: ["cmd", "shift", "k"], delivery_mode: "foreground", session });
  await Bun.sleep(2000);
  const popWin = listChromeWindows(pid).find(
    (w) => w.is_on_screen && w.window_id !== mainWid && w.window_id !== incWid && w.bounds.width >= 380 && w.bounds.height >= 300,
  );
  if (!popWin) throw new Error(`[${spec.locale}] Chrome extension popup did not expand (>=380x300)`);
  const deskPopPath = join(scratchDir, `desktop-popup-${spec.locale}.png`);
  runCua("get_desktop_state", { max_image_dimension: 0, screenshot_out_file: deskPopPath, session });
  cropRetinaDesktopWindow({ desktopPngPath: deskPopPath, outPath: join(outDir, "popup.png"), frame: WINDOW_FRAME });

  const sPop = queryWindow(pid, incWid, "Clip Page|剪藏整页", session);
  const clipBtn = findElement(sPop, (e) => e.role === "AXButton" && spec.clipBtnPattern.test(e.label ?? ""), "Clip Page button");
  runCua("click", { pid, window_id: incWid, element_token: clipBtn.element_token, delivery_mode: "foreground", session });
  await Bun.sleep(2200);

  const lkpRes = await fetch(
    `${baseUrl}/api/v1/clips/lookup?url=${encodeURIComponent(spec.articleUrl)}`,
    { headers: { authorization: `Bearer ${rawToken}` } },
  );
  const lkp = (await lkpRes.json()) as { readonly found?: boolean; readonly document?: { readonly id: string } };
  if (!lkp.found || !lkp.document?.id) throw new Error(`[${spec.locale}] clip lookup returned not found`);

  // Create Emerald first then Amber so DESC order displays Amber -> Emerald matching article flow
  await createW3cHighlight({
    baseUrl,
    rawToken,
    docId: lkp.document.id,
    quote: spec.highlightTwo.quote,
    prefixContext: spec.highlightTwo.prefix,
    color: "emerald",
    bodyMarkdown: spec.highlightTwo.note,
  });
  await Bun.sleep(50);
  await createW3cHighlight({
    baseUrl,
    rawToken,
    docId: lkp.document.id,
    quote: spec.highlightOne.quote,
    prefixContext: spec.highlightOne.prefix,
    color: "amber",
    bodyMarkdown: spec.highlightOne.note,
  });

  // 2. W3C web highlights + real mouse drag selection triggering Shadow DOM SelectionToolbar
  log(`[${spec.locale}] capturing highlights.png`);
  runCua("hotkey", { pid, window_id: incWid, keys: ["cmd", "r"], delivery_mode: "foreground", session });
  await Bun.sleep(2600);
  runCua("press_key", { pid, window_id: incWid, key: "escape", delivery_mode: "foreground", session });
  await Bun.sleep(250);
  saveRetinaWindowShot(pid, incWid, join(scratchDir, `pre-scroll-${spec.locale}.png`), session);
  runCua("scroll", { pid, window_id: incWid, x: 1440, y: 1000, direction: "down", amount: spec.initialScrollLines, delivery_mode: "foreground", session });
  await Bun.sleep(600);

  let sHls = queryWindow(pid, incWid, `${spec.amberSearch}|${spec.dragTargetText}`, session);
  let amberEl = (sHls.elements ?? []).find((e) => (e.label ?? "").includes(spec.amberSearch));
  while (amberEl?.frame && amberEl.frame.y < 350) {
    runCua("scroll", { pid, window_id: incWid, x: 1440, y: 1000, direction: "up", amount: 1, delivery_mode: "foreground", session });
    await Bun.sleep(400);
    sHls = queryWindow(pid, incWid, `${spec.amberSearch}|${spec.dragTargetText}`, session);
    amberEl = (sHls.elements ?? []).find((e) => (e.label ?? "").includes(spec.amberSearch));
  }
  const dragEl = findElement(sHls, (e) => (e.label ?? "").includes(spec.dragTargetText), "drag selection sentence");
  if (!dragEl.frame) throw new Error(`[${spec.locale}] drag element missing frame`);
  saveRetinaWindowShot(pid, incWid, join(scratchDir, `pre-drag-${spec.locale}.png`), session);
  const fromX = Math.round((dragEl.frame.x - WINDOW_FRAME.x) * 2);
  const toX = Math.round((dragEl.frame.x + dragEl.frame.w - WINDOW_FRAME.x) * 2);
  const midY = Math.round((dragEl.frame.y + dragEl.frame.h / 2 - WINDOW_FRAME.y) * 2);
  runCua("drag", { pid, window_id: incWid, from_x: fromX, from_y: midY, to_x: toX, to_y: midY, delivery_mode: "foreground", session });
  await Bun.sleep(700);
  saveRetinaWindowShot(pid, incWid, join(outDir, "highlights.png"), session);

  // Clear selection cleanly by clicking empty far-right whitespace
  runCua("press_key", { pid, window_id: incWid, key: "escape", delivery_mode: "foreground", session });
  await Bun.sleep(250);
  runCua("click", { pid, window_id: incWid, x: 2750, y: 650, delivery_mode: "foreground", session });
  await Bun.sleep(300);

  // 3. Shadow DOM Reader View + Highlights Side Rail
  log(`[${spec.locale}] capturing reader.png`);
  runCua("hotkey", { pid, window_id: incWid, keys: ["cmd", "shift", "k"], delivery_mode: "foreground", session });
  await Bun.sleep(1600);
  const sPopR = queryWindow(pid, incWid, "Reader View|阅读视图", session);
  const readerBtn = findElement(sPopR, (e) => e.role === "AXButton" && spec.readerBtnPattern.test(e.label ?? ""), "Reader View button");
  runCua("click", { pid, window_id: incWid, element_token: readerBtn.element_token, delivery_mode: "foreground", session });
  await Bun.sleep(1600);
  runCua("press_key", { pid, window_id: incWid, key: "h", delivery_mode: "foreground", session });
  await Bun.sleep(700);
  saveRetinaWindowShot(pid, incWid, join(outDir, "reader.png"), session);

  // 4. Native Chrome Side Panel beside highlighted MDN article
  log(`[${spec.locale}] capturing sidepanel.png`);
  runCua("press_key", { pid, window_id: incWid, key: "escape", delivery_mode: "foreground", session });
  await Bun.sleep(400);
  runCua("hotkey", { pid, window_id: incWid, keys: ["cmd", "shift", "k"], delivery_mode: "foreground", session });
  await Bun.sleep(1600);
  const sPopS = queryWindow(pid, incWid, "Side Panel|侧边|侧栏", session);
  const spBtn = findElement(sPopS, (e) => e.role === "AXButton" && spec.sidePanelBtnPattern.test(e.label ?? ""), "Open Side Panel button");
  runCua("click", { pid, window_id: incWid, element_token: spBtn.element_token, delivery_mode: "foreground", session });
  await Bun.sleep(2000);
  saveRetinaWindowShot(pid, incWid, join(scratchDir, `pre-sp-${spec.locale}.png`), session);
  runCua("scroll", { pid, window_id: incWid, x: 2550, y: 1100, direction: "down", amount: spec.sidePanelScrollLines, delivery_mode: "foreground", session });
  await Bun.sleep(500);
  const sSpCheck = queryWindow(pid, incWid, spec.sidePanelTopMarker, session);
  const topMarker = (sSpCheck.elements ?? []).find(
    (e) => (e.label ?? "").includes(spec.sidePanelTopMarker) && (e.frame?.x ?? 0) > 1300,
  );
  if (!topMarker?.frame || topMarker.frame.y < 245) {
    runCua("scroll", { pid, window_id: incWid, x: 2550, y: 1100, direction: "up", amount: 1, delivery_mode: "foreground", session });
    await Bun.sleep(400);
  }
  saveRetinaWindowShot(pid, incWid, join(outDir, "sidepanel.png"), session);
}

async function captureLocaleViaRealChrome(spec: LocaleShowcaseSpec): Promise<void> {
  const outDir = join(REPO_ROOT, spec.outRelDir);
  mkdirSync(outDir, { recursive: true });
  const scratchDir = mkdtempSync(join(tmpdir(), `inkade-clipper-cua-work-${spec.locale}-`));
  const profileDir = join(scratchDir, "chrome-profile");
  mkdirSync(profileDir, { recursive: true });
  const session = `inkade-clipper-${spec.locale}`;

  log(`[${spec.locale}] starting isolated seeded Inkade server`);
  let server: Awaited<ReturnType<typeof startEphemeralClipperServer>> | null = null;
  let sessionStarted = false;
  let chromePid: number | null = null;

  try {
    server = await startEphemeralClipperServer(REPO_ROOT, spec.locale);
    runCua("start_session", { session, cursor_badge: { show_session_label: false } });
    sessionStarted = true;
    runCua("set_agent_cursor_enabled", { enabled: false, session });

    const chromeProc = spawn(
      DEFAULT_CHROME_BIN,
      [`--user-data-dir=${profileDir}`, "--no-first-run", "--no-default-browser-check", "about:blank"],
      { detached: true, stdio: "ignore" },
    );
    chromeProc.unref();
    const pid = chromeProc.pid;
    if (!pid) throw new Error("Failed to launch Google Chrome process");
    chromePid = pid;

    await Bun.sleep(2500);
    const mainWin = listChromeWindows(pid).find((w) => w.layer === 0 && w.bounds.width > 400);
    if (!mainWin) throw new Error("Google Chrome main window did not appear");

    runCua("set_window_frame", { pid, window_id: mainWin.window_id, ...WINDOW_FRAME, session });
    runCua("bring_to_front", { pid, window_id: mainWin.window_id, session });
    await Bun.sleep(400);

    await installUnpackedExtension(pid, mainWin.window_id, session);
    await enableIncognitoAndConfigureOptions({
      pid,
      mainWid: mainWin.window_id,
      baseUrl: server.baseUrl,
      rawToken: server.rawToken,
      spec,
      session,
    });

    // Open clean real Chrome Incognito window (Cmd+Shift+N)
    runCua("hotkey", { pid, window_id: mainWin.window_id, keys: ["cmd", "shift", "n"], delivery_mode: "foreground", session });
    await Bun.sleep(1000);
    const incWin = listChromeWindows(pid).find(
      (w) => w.window_id !== mainWin.window_id && w.layer === 0 && w.bounds.width > 500,
    );
    if (!incWin) throw new Error("Google Chrome Incognito window did not appear");
    runCua("set_window_frame", { pid, window_id: incWin.window_id, ...WINDOW_FRAME, session });
    runCua("bring_to_front", { pid, window_id: incWin.window_id, session });
    await Bun.sleep(300);

    await captureFourIncognitoScenes({
      pid,
      mainWid: mainWin.window_id,
      incWid: incWin.window_id,
      baseUrl: server.baseUrl,
      rawToken: server.rawToken,
      spec,
      outDir,
      scratchDir,
      session,
    });
  } finally {
    if (chromePid !== null) await terminatePidGracefully(chromePid);
    if (server) await server.stop();
    if (sessionStarted) {
      const endRes = Bun.spawnSync(["cua-driver", "call", "end_session", JSON.stringify({ session })], {
        stdout: "pipe",
        stderr: "pipe",
        timeout: 30_000,
      });
      if (endRes.exitCode !== 0) {
        log(`end_session warning: ${endRes.stderr.toString().trim()}`);
      }
    }
    rmSync(scratchDir, { recursive: true, force: true });
  }
}

async function composeLocaleFolio(params: {
  readonly browser: Browser;
  readonly spec: LocaleShowcaseSpec;
  readonly lightThemeId: ShowcaseStageThemeId;
  readonly darkThemeId: ShowcaseStageThemeId;
}): Promise<void> {
  const { browser, spec, lightThemeId, darkThemeId } = params;
  const srcDir = join(REPO_ROOT, spec.outRelDir);
  const tiles = SHOT_ORDER.map((shot) => {
    const filePath = join(srcDir, `${shot}.png`);
    if (!existsSync(filePath)) throw new Error(`Missing clipper screenshot: ${filePath}`);
    return {
      title: spec.captions[shot].title,
      meta: spec.captions[shot].meta,
      b64: readFileSync(filePath).toString("base64"),
    };
  });

  const variants = [
    { themeId: lightThemeId, relPath: spec.compositeRelPath },
    { themeId: darkThemeId, relPath: deriveDarkVariantPath(spec.compositeRelPath) },
  ] as const;

  for (const variant of variants) {
    const theme = SHOWCASE_STAGE_THEMES[variant.themeId];
    const outPath = join(REPO_ROOT, variant.relPath);
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 });
    try {
      await page.setContent(`<!doctype html>
<html lang="${spec.locale}">
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    ${buildStageSurfaceCss(theme)}
    body { width: 1440px; height: 960px; padding: 36px 40px 32px; display: flex; flex-direction: column; }
    .grid { flex: 1; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: repeat(2, minmax(0, 1fr)); column-gap: 28px; row-gap: 24px; min-height: 0; }
    .item { display: flex; flex-direction: column; gap: 10px; min-height: 0; }
    .frame { flex: 1; border-radius: 12px; overflow: hidden; border: 1px solid ${theme.cardBorder}; background: ${theme.cardBg}; box-shadow: ${theme.cardShadow}; min-height: 0; }
    .tile-img { width: 100%; height: 100%; object-fit: cover; object-position: top left; display: block; }
    .caption { display: flex; align-items: baseline; justify-content: space-between; padding: 0 4px; line-height: 1.3; }
    .caption-title { font-size: 12.5px; font-weight: 500; letter-spacing: -0.01em; color: ${theme.labelPrimary}; }
    .caption-meta { font-size: 11.5px; font-weight: 400; color: ${theme.labelSecondary}; }
  </style>
</head>
<body>
  <div class="grid">
    ${tiles
      .map(
        (tile) => `
      <figure class="item">
        <div class="frame"><img class="tile-img" src="data:image/png;base64,${tile.b64}" alt="${escapeHtml(tile.title)}" /></div>
        <figcaption class="caption">
          <span class="caption-title">${escapeHtml(tile.title)}</span>
          <span class="caption-meta">${escapeHtml(tile.meta)}</span>
        </figcaption>
      </figure>`,
      )
      .join("")}
  </div>
</body>
</html>`);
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
      log(`composited ${variant.relPath} (theme=${variant.themeId})`);
    } finally {
      await page.close();
    }
  }
}

function parseLocales(raw: string | undefined): readonly ShowcaseLocale[] {
  if (!raw || raw === "both") return ["en-US", "zh-CN"];
  if (raw === "en-US" || raw === "zh-CN") return [raw];
  throw new Error(`Invalid --locale "${raw}". Expected en-US, zh-CN, or both.`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      locale: { type: "string" },
      theme: { type: "string" },
      "dark-theme": { type: "string" },
      "compose-only": { type: "boolean" },
    },
    strict: false,
  });

  const locales = parseLocales(typeof values.locale === "string" ? values.locale : undefined);
  const lightThemeId = parseShowcaseStageTheme(
    typeof values.theme === "string" ? values.theme : undefined,
    DEFAULT_LIGHT_STAGE_THEME,
  );
  const darkThemeId = parseShowcaseStageTheme(
    typeof values["dark-theme"] === "string" ? values["dark-theme"] : undefined,
    DEFAULT_DARK_STAGE_THEME,
  );
  const composeOnly = values["compose-only"] === true;

  if (!composeOnly) {
    assertCuaPrerequisites(DEFAULT_CHROME_BIN, EXTENSION_DIR);
    for (const locale of locales) {
      await captureLocaleViaRealChrome(LOCALE_SPECS[locale]);
    }
  }

  const executablePath = resolveCachedChromiumExecutable();
  const browser = await chromium.launch(executablePath ? { executablePath } : undefined);
  try {
    for (const locale of locales) {
      await composeLocaleFolio({
        browser,
        spec: LOCALE_SPECS[locale],
        lightThemeId,
        darkThemeId,
      });
    }
  } finally {
    await browser.close();
  }
}

await main();
