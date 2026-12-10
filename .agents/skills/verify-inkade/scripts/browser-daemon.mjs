#!/usr/bin/env bun
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { chromium } from "@playwright/test";

const secret = process.env.INKADE_VERIFY_DAEMON_SECRET?.trim() ?? "";
const baseUrl = (process.env.INKADE_VERIFY_BASE_URL?.trim() ?? "").replace(/\/+$/, "");
const evidenceDir = resolve(
  process.env.INKADE_VERIFY_EVIDENCE_DIR?.trim() ?? "/tmp/inkade-verify-evidence",
);
const locale = process.env.INKADE_VERIFY_LOCALE?.trim() || "zh-CN";
const viewportRaw = process.env.INKADE_VERIFY_VIEWPORT?.trim() || "1440x900";
const [vwRaw, vhRaw] = viewportRaw.split("x");
const viewport = {
  width: Math.max(320, Number.parseInt(vwRaw ?? "1440", 10) || 1440),
  height: Math.max(480, Number.parseInt(vhRaw ?? "900", 10) || 900),
};

if (!secret || !baseUrl) {
  console.error("Missing INKADE_VERIFY_DAEMON_SECRET or INKADE_VERIFY_BASE_URL");
  process.exit(2);
}

mkdirSync(evidenceDir, { recursive: true });
const eventsFile = resolve(evidenceDir, "browser-events.jsonl");
const events = [];
/** Active `page.route` blocks for this persistent browser session. */
const activeRoutes = [];

function recordEvent(ev) {
  events.push(ev);
  try {
    appendFileSync(eventsFile, `${JSON.stringify(ev)}\n`, "utf8");
  } catch {
    // Best-effort event persistence
  }
}

function resolveArtifactPath(rawPath) {
  const full = isAbsolute(rawPath) ? rawPath : resolve(evidenceDir, rawPath);
  mkdirSync(dirname(full), { recursive: true });
  return full;
}

function activeRouteGlobs() {
  return activeRoutes.map((entry) => entry.glob);
}

async function blockBrowserRoute(page, glob) {
  if (!glob || typeof glob !== "string") throw new Error("Missing glob for route --block");
  if (activeRoutes.some((entry) => entry.glob === glob)) return activeRouteGlobs();
  const handler = (route) => {
    void route.abort("failed");
  };
  await page.route(glob, handler);
  activeRoutes.push({ glob, handler });
  recordEvent({ ts: new Date().toISOString(), kind: "route_block", glob, activeRoutes: activeRouteGlobs() });
  return activeRouteGlobs();
}

async function unblockBrowserRoutes(page, glob) {
  const matching = glob
    ? activeRoutes.filter((entry) => entry.glob === glob)
    : [...activeRoutes];
  for (const entry of matching.reverse()) {
    await page.unroute(entry.glob, entry.handler);
    activeRoutes.splice(activeRoutes.indexOf(entry), 1);
  }
  recordEvent({
    ts: new Date().toISOString(),
    kind: "route_unblock",
    glob: glob ?? null,
    removed: matching.length,
    activeRoutes: activeRouteGlobs(),
  });
  return { removed: matching.length, activeRoutes: activeRouteGlobs() };
}

function resolveLocator(page, target) {
  let loc;
  if (target.testid) {
    loc = page.getByTestId(target.testid);
  } else if (target.role) {
    const roleOpts = {};
    if (target.name !== undefined) {
      roleOpts.name = target.name;
      if (target.exact !== undefined) roleOpts.exact = target.exact;
    }
    loc = page.getByRole(target.role, roleOpts);
  } else if (target.placeholder) {
    loc = page.getByPlaceholder(target.placeholder, { exact: target.exact === true });
  } else if (target.label) {
    loc = page.getByLabel(target.label, { exact: target.exact === true });
  } else if (target.text) {
    loc = page.getByText(target.text, { exact: target.exact === true });
  } else if (target.selector) {
    loc = page.locator(target.selector);
  } else {
    throw new Error(
      "Target requires one of --role, --testid, --placeholder, --label, --text, or --selector",
    );
  }
  return target.index !== undefined ? loc.nth(target.index) : loc.first();
}

async function waitForVisualSettle(page) {
  await page.evaluate(async () => {
    if ("fonts" in document && document.fonts !== undefined) {
      await document.fonts.ready;
    }
    await new Promise((resolveFrame) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
    });
  });
}

function normalizeModKey(key) {
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  return key.replace(/\bMod\+/g, `${mod}+`);
}

let browser = null;
let context = null;
let page = null;
let shuttingDown = false;

async function main() {
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({
    baseURL: baseUrl,
    locale,
    timezoneId: "Asia/Shanghai",
    viewport,
  });

  await context.addInitScript((initLocale) => {
    try {
      const sentinel = "__inkade_verify_locale_init__";
      if (!window.sessionStorage.getItem(sentinel)) {
        window.sessionStorage.setItem(sentinel, "1");
        window.localStorage.setItem("inkade:locale", initLocale);
      }
    } catch {
      // Ignore restricted storage contexts
    }
  }, locale);

  page = await context.newPage();
  page.setDefaultTimeout(12_000);

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      recordEvent({
        ts: new Date().toISOString(),
        kind: "console_error",
        message: msg.text(),
        url: page?.url(),
      });
    }
  });
  page.on("pageerror", (err) => {
    recordEvent({
      ts: new Date().toISOString(),
      kind: "pageerror",
      message: err.message || String(err),
      url: page?.url(),
    });
  });
  page.on("response", (res) => {
    if (res.status() >= 500) {
      recordEvent({
        ts: new Date().toISOString(),
        kind: "http_5xx",
        message: `${res.request().method()} ${res.url()} -> ${res.status()}`,
        url: res.url(),
        status: res.status(),
      });
    }
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 120,
    async fetch(req) {
      if (req.headers.get("x-inkade-verify-secret") !== secret) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      const reqUrl = new URL(req.url);
      if (req.method === "GET" && reqUrl.pathname === "/health") {
        return Response.json({
          ok: true,
          pid: process.pid,
          pageUrl: page?.url() ?? null,
          errorCount: events.length,
        });
      }
      if (req.method === "POST" && reqUrl.pathname === "/shutdown") {
        setTimeout(() => {
          void shutdown(0);
        }, 20);
        return Response.json({ ok: true });
      }
      if (req.method !== "POST" || reqUrl.pathname !== "/cmd") {
        return Response.json({ ok: false, error: "Not found" }, { status: 404 });
      }
      if (!page) {
        return Response.json({ ok: false, error: "Browser page not initialized" }, { status: 500 });
      }

      try {
        const body = await req.json();
        const timeout = body.timeoutMs ?? 12_000;

        switch (body.action) {
          case "goto": {
            const targetUrl = body.url ?? "/daily";
            await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout });
            const skin = page.locator("[data-skin]").first();
            await skin.waitFor({ state: "visible", timeout }).catch(() => {});
            await waitForVisualSettle(page);
            return Response.json({ ok: true, url: page.url(), title: await page.title() });
          }
          case "reload": {
            await page.reload({ waitUntil: "domcontentloaded", timeout });
            const skin = page.locator("[data-skin]").first();
            await skin.waitFor({ state: "visible", timeout }).catch(() => {});
            await waitForVisualSettle(page);
            return Response.json({ ok: true, url: page.url(), title: await page.title() });
          }
          case "click": {
            if (!body.target) throw new Error("Missing target for click");
            const loc = resolveLocator(page, body.target);
            await loc.waitFor({ state: "visible", timeout });
            await loc.scrollIntoViewIfNeeded({ timeout }).catch(() => {});
            await loc.click({ timeout });
            await waitForVisualSettle(page);
            return Response.json({ ok: true, url: page.url() });
          }
          case "fill": {
            if (!body.target) throw new Error("Missing target for fill");
            const loc = resolveLocator(page, body.target);
            await loc.waitFor({ state: "visible", timeout });
            await loc.fill(body.value ?? "", { timeout });
            await waitForVisualSettle(page);
            return Response.json({ ok: true, url: page.url() });
          }
          case "type": {
            await page.keyboard.insertText(body.text ?? "");
            await waitForVisualSettle(page);
            return Response.json({ ok: true, url: page.url() });
          }
          case "press": {
            const normalized = normalizeModKey(body.key ?? "Enter");
            await page.keyboard.press(normalized);
            await waitForVisualSettle(page);
            return Response.json({ ok: true, key: normalized, url: page.url() });
          }
          case "wait": {
            if (body.urlPattern) {
              await page.waitForURL(new RegExp(body.urlPattern), { timeout });
              return Response.json({ ok: true, url: page.url() });
            }
            if (!body.target) throw new Error("Missing target or --url for wait");
            const loc = resolveLocator(page, body.target);
            await loc.waitFor({ state: "visible", timeout });
            return Response.json({ ok: true, url: page.url() });
          }
          case "snapshot": {
            const aria = await page.locator("body").ariaSnapshot({ timeout });
            let savedPath = null;
            if (body.path) {
              savedPath = resolveArtifactPath(body.path);
              await Bun.write(savedPath, `${aria}\n`);
            }
            return Response.json({ ok: true, url: page.url(), path: savedPath, aria });
          }
          case "screenshot": {
            if (!body.path) throw new Error("Missing --path for screenshot");
            const savedPath = resolveArtifactPath(body.path);
            await waitForVisualSettle(page);
            await page.screenshot({ path: savedPath, fullPage: body.fullPage === true, timeout });
            return Response.json({ ok: true, url: page.url(), path: savedPath });
          }
          case "url": {
            return Response.json({ ok: true, url: page.url(), title: await page.title() });
          }
          case "text": {
            const loc = body.target ? resolveLocator(page, body.target) : page.locator("body");
            const text = await loc.innerText({ timeout });
            return Response.json({ ok: true, url: page.url(), text });
          }
          case "eval": {
            if (!body.expression) throw new Error("Missing expression for eval");
            const result = await page.evaluate((expr) => {
              const fn = new Function(`return (${expr});`);
              return fn();
            }, body.expression);
            return Response.json({ ok: true, url: page.url(), result });
          }
          case "route": {
            if (body.mode === "block") {
              const active = await blockBrowserRoute(page, body.glob);
              return Response.json({ ok: true, mode: "block", glob: body.glob, activeRoutes: active });
            }
            if (body.mode === "unblock") {
              const result = await unblockBrowserRoutes(page, body.glob);
              return Response.json({ ok: true, mode: "unblock", glob: body.glob ?? null, ...result });
            }
            return Response.json({ ok: false, error: "route requires mode block|unblock" }, { status: 400 });
          }
          case "errors": {
            return Response.json({
              ok: true,
              eventsFile,
              count: events.length,
              activeRoutes: activeRouteGlobs(),
              events,
            });
          }
          default:
            return Response.json(
              { ok: false, error: `Unknown browser action: ${body.action}` },
              { status: 400 },
            );
        }
      } catch (err) {
        return Response.json(
          {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            url: page.url(),
          },
          { status: 500 },
        );
      }
    },
  });

  console.log(`[verify-browser-daemon] listening on http://127.0.0.1:${server.port}`);

  async function shutdown(code) {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await server.stop(true);
    } catch {
      // ignore
    }
    try {
      await context?.close();
    } catch {
      // ignore
    }
    try {
      await browser?.close();
    } catch {
      // ignore
    }
    process.exit(code);
  }

  process.on("SIGINT", () => {
    void shutdown(0);
  });
  process.on("SIGTERM", () => {
    void shutdown(0);
  });
}

await main();
