import { spawn } from "node:child_process";
import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { apiJson, expect, getTodayLocalDate, resetClientAppearanceAndLocale, test, uniqueSuffix } from "./fixtures.ts";
import { selectSkin, waitForTwoFrames } from "./helpers/ui.ts";
import { startE2eWorkerServer } from "./worker-server.ts";

const go = (page: Page, url: string) => page.goto(url, { waitUntil: "domcontentloaded" });
const newCtx = (b: import("@playwright/test").Browser, baseURL?: string) =>
  b.newContext({ ...(baseURL ? { baseURL } : {}), locale: "zh-CN", timezoneId: "Asia/Shanghai", viewport: { width: 1360, height: 860 }, ...(baseURL ? { serviceWorkers: "block" as const } : {}) });

async function measureContrast(loc: Locator) {
  return loc.evaluate((el) => {
    const ctx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
    const lum = (rgb: readonly [number, number, number]) => {
      const [r, g, b] = rgb.map((c) => { const n = c / 255; return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4); });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const px = () => { const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0] as const; };
    const chain: HTMLElement[] = [];
    for (let c: HTMLElement | null = el as HTMLElement; c; c = c.parentElement) chain.unshift(c);
    ctx.fillStyle = document.documentElement.classList.contains("dark") ? "#141517" : "#ffffff";
    ctx.fillRect(0, 0, 1, 1);
    for (const n of chain) { const bg = getComputedStyle(n).backgroundColor; if (bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") { ctx.fillStyle = bg; ctx.fillRect(0, 0, 1, 1); } }
    const bg = px();
    ctx.fillStyle = getComputedStyle(el.querySelector<HTMLElement>('[data-testid="agenda-popover-title"], .inkade-fc-event-card, input, span, p, button') ?? (el as HTMLElement)).color;
    ctx.fillRect(0, 0, 1, 1);
    const fg = px();
    const [l1, l2] = [lum(fg), lum(bg)];
    return { contrast: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05), fg, bg };
  });
}

async function setAppearance(page: Page, surface: "亮色" | "深色", skin: "inkade" | "linear") {
  await go(page, "/settings/appearance");
  await page.getByRole("combobox", { name: "四阶明暗外观" }).click();
  await page.getByRole("option", { name: surface, exact: true }).click();
  await selectSkin(page, skin);
  await waitForTwoFrames(page);
}

async function assertOverlayContrast(loc: Locator, skin: string, fixedLight: boolean, useHost = false) {
  await expect(loc).toBeVisible();
  const scope = await loc.evaluate((el, h) => {
    const n = h ? el.closest('[data-inkade-portal="true"]') : el;
    return { skin: n?.getAttribute("data-skin") ?? null, fixedLight: n?.getAttribute("data-fixed-light") ?? null, overlay: n?.getAttribute("data-inkade-ui-overlay") ?? null };
  }, useHost);
  expect(scope).toEqual({ skin, fixedLight: fixedLight ? "true" : null, overlay: "true" });
  await expect(loc).toHaveAttribute("data-inkade-ui-overlay", "true");
  expect((await measureContrast(loc)).contrast).toBeGreaterThanOrEqual(4.5);
}

async function assertLaneMetrics(body: Locator, sel: string, minH: number) {
  const m = await body.evaluate((el, s) => {
    const viewport = el.matches("[data-scroll-area-viewport]")
      ? el
      : (el.querySelector<HTMLElement>("[data-scroll-area-viewport]") ?? el);
    const cards = Array.from(viewport.querySelectorAll<HTMLElement>(s));
    viewport.scrollTop = 240;
    return {
      minH: Math.min(...cards.map((c) => c.getBoundingClientRect().height)),
      badShrink: cards.filter((c) => getComputedStyle(c).flexShrink !== "0").length,
      scrollH: viewport.scrollHeight,
      clientH: viewport.clientHeight,
      scrollTop: viewport.scrollTop,
    };
  }, sel);
  expect(m.minH).toBeGreaterThanOrEqual(minH);
  expect(m.badShrink).toBe(0);
  expect(m.scrollH).toBeGreaterThan(m.clientH);
  expect(m.scrollTop).toBeGreaterThan(100);
}

async function startViteDev(apiTarget: string) {
  const webRoot = resolve(import.meta.dirname, "..", "apps/web");
  const script = `import{createServer as createNetServer}from"node:net";import{resolve}from"node:path";import{createServer}from"vite";const port=await new Promise((ok,fail)=>{const n=createNetServer();n.once("error",fail);n.listen(0,"127.0.0.1",()=>{const addr=n.address();if(!addr||typeof addr==="string"){n.close();fail(new Error("port"));return;}n.close(()=>ok(addr.port));});});const s=await createServer({root:${JSON.stringify(webRoot)},configFile:resolve(${JSON.stringify(webRoot)},"vite.config.ts"),logLevel:"silent",server:{host:"127.0.0.1",port,strictPort:true,watch:null,proxy:{"/api":{target:${JSON.stringify(apiTarget)},changeOrigin:true,ws:true},"/mcp":{target:${JSON.stringify(apiTarget)},changeOrigin:true}}}});await s.listen();const a=s.httpServer?.address();if(!a||typeof a==="string")throw new Error("bind");console.log("U=http://127.0.0.1:"+a.port);process.on("SIGTERM",()=>void s.close().finally(()=>process.exit(0)));`;
  const child = spawn("bun", ["-e", script], { cwd: webRoot, env: { ...process.env, TZ: "Asia/Shanghai" }, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  const url = await new Promise<string>((res, rej) => {
    const t = setTimeout(() => { child.kill("SIGKILL"); rej(new Error(logs)); }, 30_000);
    const onData = (c: Buffer) => { logs += c.toString("utf8"); const m = /U=(http:\/\/127\.0\.0\.1:\d+)/.exec(logs); if (m?.[1]) { clearTimeout(t); res(m[1]); } };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", (c) => { clearTimeout(t); rej(new Error(`exit ${c}: ${logs}`)); });
  });
  return { url, stop: () => { if (child.exitCode === null) child.kill("SIGKILL"); } };
}

async function signUpUser(scope: Page | Locator, page: Page, name: string, email: string, pass: string, btnRe: RegExp) {
  await scope.locator('input[name="name"]').fill(name);
  await scope.locator('input[name="email"]').fill(email);
  await scope.locator('input[name="password"]').fill(pass);
  await page.getByRole("button", { name: btnRe }).click();
  const menu = page.getByRole("button", { name: /工作区菜单|Workspace menu/i }).first();
  await expect(menu).toBeVisible({ timeout: 15_000 });
  return menu;
}

test.describe("Web Fullstack Craft & Wiring Invariants (W4)", () => {
  test("1. Skins preserve Portal scope & FullCalendar drag contrast", async ({ page, request, seeder }) => {
    test.setTimeout(90_000);
    const title = `PortalContrast-${uniqueSuffix("fc")}`;
    const taskRes = await apiJson<{ readonly task: { readonly id: string } }>(request, "POST", "/api/v1/tasks", { data: { spaceId: "spc_daily", title, priority: "p1", scheduledDate: getTodayLocalDate(), scheduledSlot: "morning", scheduledStartMin: 540, durationMin: 60, timezone: "Asia/Shanghai", parseQuickSyntax: false } });
    expect(taskRes.status).toBe(201);
    seeder.trackTask(taskRes.body.task.id);

    for (const [surface, skin, dark, fixed] of [["亮色", "inkade", false, false], ["深色", "inkade", true, false], ["深色", "linear", true, false]] as const) {
      await setAppearance(page, surface, skin);
      await page.getByTestId("ui-skin-select-trigger").click();
      await assertOverlayContrast(page.getByTestId("ui-skin-select-popup"), skin, fixed);
      await page.keyboard.press("Escape");

      await go(page, "/tasks?view=agenda");
      const pill = page.locator(".inkade-fc-task-event").filter({ hasText: title }).first();
      await expect(pill).toBeVisible();
      await waitForTwoFrames(page);
      await pill.click();
      await assertOverlayContrast(page.getByTestId("agenda-event-popover"), skin, fixed, true);
      await page.keyboard.press("Escape");

      const [box, rail] = [(await pill.boundingBox())!, (await page.getByTestId("agenda-anytime-rail").boundingBox())!];
      const [sx, sy] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(sx, sy);
      await page.mouse.down();
      try {
        await page.mouse.move(rail.x + rail.width / 2, sy, { steps: 10 });
        const mirror = page.locator("body > .inkade-fc-task-event").first();
        await expect(mirror).toBeVisible({ timeout: 5_000 });
        const mc = await measureContrast(mirror);
        expect(mc.contrast).toBeGreaterThanOrEqual(4.5);
        expect(mc.fg).not.toEqual(mc.bg);
      } finally { await page.mouse.move(sx, sy, { steps: 5 }); await page.mouse.up(); }
      if (dark) await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    }
  });

  test("2. Kanban columns with 25+ cards remain shrink-0 and scrollable", async ({ page, request, seeder }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix("b25");
    const today = getTodayLocalDate();
    const sp = await apiJson<{ readonly space: { readonly id: string } }>(request, "POST", "/api/v1/spaces", { data: { name: `Board25-${suffix}`, icon: "book" } });
    expect(sp.status).toBe(201);
    const spaceId = sp.body.space.id;
    seeder.trackSpace(spaceId);
    await Promise.all(Array.from({ length: 25 }, (_, i) => Promise.all([
      apiJson<{ readonly task: { readonly id: string } }>(request, "POST", "/api/v1/tasks", { data: { spaceId: "spc_daily", title: `B25T-${i}-${suffix}`, scheduledDate: today, parseQuickSyntax: false } }).then((r) => { expect(r.status).toBe(201); seeder.trackTask(r.body.task.id); }),
      seeder.createDocument({ spaceId, kind: "article", title: `B25D-${i}-${suffix}`, contentMarkdown: `# D${i}` }),
    ])));
    await page.setViewportSize({ width: 1360, height: 860 });

    await go(page, "/tasks");
    await page.getByRole("button", { name: "看板", exact: true }).click();
    const todayLane = page.getByTestId("tasks-board-view").locator('[data-board-column="schedule:today"] [data-slot="board-lane-body"] [data-scroll-area-viewport]');
    await expect.poll(() => todayLane.locator('[data-slot="task-item-card"]').count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(25);
    await assertLaneMetrics(todayLane, '[data-slot="task-item-card"]', 36);

    await go(page, "/library?view=board");
    const libLane = page.locator(`[data-testid="board-column-${spaceId}"] [data-slot="board-lane-body"] [data-scroll-area-viewport]`);
    await expect.poll(() => libLane.locator('[data-testid^="board-card-"]').count(), { timeout: 15_000 }).toBe(25);
    await assertLaneMetrics(libLane, '[data-testid^="board-card-"]', 40);
  });

  test("3. Active marginalia collapse, Portal dropdowns, and prefilled QuickCapture", async ({ page, request, seeder }) => {
    const suffix = uniqueSuffix("m3");
    const quote = `Active collapse quote ${suffix}.`;
    const body = `Active marginalia body ${suffix}`;
    const doc = await seeder.createDocument<{ readonly id: string }>({ spaceId: "spc_research", kind: "article", title: `M-${suffix}`, contentMarkdown: `# M\n\n${quote}\n` });
    const cmt = await apiJson<{ readonly comment: { readonly id: string } }>(request, "POST", "/api/v1/comments", { data: { targetType: "document", targetId: doc.id, anchorKind: "text_quote", anchor: { quote, prefixContext: "", suffixContext: "" }, color: "amber", bodyMarkdown: body } });
    expect(cmt.status).toBe(201);
    seeder.trackComment(cmt.body.comment.id);

    await page.setViewportSize({ width: 1440, height: 900 });
    await go(page, `/docs/${doc.id}`);
    await page.locator(`mark[data-comment-id="${cmt.body.comment.id}"]`).first().click();
    const card = page.getByTestId("document-canvas-margin-rail").locator(`[data-marginalia-comment-id="${cmt.body.comment.id}"]`).first();
    const expandBtn = card.locator("button[aria-expanded]").first();
    await expect(expandBtn).toHaveAttribute("aria-expanded", "true");
    await expect(card).toContainText(body);
    await expandBtn.click();
    await expect(expandBtn).toHaveAttribute("aria-expanded", "false");
    await expandBtn.click();
    await expect(expandBtn).toHaveAttribute("aria-expanded", "true");
    await expect(card).toContainText(body);

    await go(page, "/daily");
    await page.getByTestId("daily-header").getByRole("button", { name: "待办", exact: true }).click();
    const dailyForm = page.locator("form").filter({ has: page.getByTestId("daily-tasks-quick-add") }).first();
    await dailyForm.getByRole("button", { name: "修改待办日期" }).click();
    await page.locator('[data-inkade-ui-overlay="true"] [data-schedule-preset="tomorrow"]').first().click();
    await expect(dailyForm).toBeVisible();

    await go(page, "/tasks");
    await expect(page.getByTestId("tasks-header")).toBeVisible();
    await page.keyboard.press("n");
    const qcFromKey = page.getByTestId("quick-capture-dialog");
    await expect(qcFromKey).toBeVisible();
    const spaceBtn = qcFromKey.getByTestId("quick-capture-space-picker");
    await spaceBtn.click();
    await page.locator('[data-inkade-ui-overlay="true"] [role="listbox"]').first().getByRole("option", { name: /Research/i }).click();
    await expect(qcFromKey).toBeVisible();
    await expect(spaceBtn).toContainText("Research");
    await page.keyboard.press("Escape");

    const seedTask = await apiJson<{ readonly task: { readonly id: string } }>(request, "POST", "/api/v1/tasks", { data: { spaceId: "spc_daily", title: `Seed-${suffix}`, scheduledDate: getTodayLocalDate(), parseQuickSyntax: false } });
    expect(seedTask.status).toBe(201);
    seeder.trackTask(seedTask.body.task.id);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("tasks-group-add-today").first().click();
    const qc = page.getByTestId("quick-capture-dialog");
    await expect(qc).toContainText("今天");
    await expect(qc.getByRole("button", { name: "创建待办" })).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("4. Integrations & Briefing empty-space fail closed and append-only PATCH rejects status/approval", async ({ page, request, seeder }) => {
    const suffix = uniqueSuffix("fc");
    await go(page, "/settings/integrations");
    await expect(page.getByTestId("connect-select-preset-required")).toBeVisible();
    await expect(page.getByRole("button", { name: "一键签发专属 Token" })).toBeDisabled();
    await page.getByTestId("connect-preset-grid").getByRole("button", { name: /研究整理助手/ }).click();
    const tokPromise = page.waitForResponse((r) => r.url().includes("/api/v1/tokens") && r.request().method() === "POST");
    await page.getByRole("button", { name: "一键签发专属 Token" }).click();
    const tokRes = await tokPromise;
    expect(tokRes.status()).toBe(201);
    const created = (await tokRes.json()) as { readonly token: { readonly id: string; readonly scope: { readonly spaceIds: unknown } } };
    seeder.trackToken(created.token.id);
    expect(Array.isArray(created.token.scope.spaceIds)).toBe(true);
    expect(created.token.scope.spaceIds).not.toBe("*");
    expect((created.token.scope.spaceIds as string[]).length).toBeGreaterThanOrEqual(1);

    const revealCloseBtn = page.getByTestId("token-reveal-close-btn");
    await expect(revealCloseBtn).toBeDisabled();
    await page.getByTestId("token-reveal-saved-confirm").click();
    await expect(revealCloseBtn).toBeEnabled();
    await revealCloseBtn.click();

    const tog = page.getByTestId("connect-customize-toggle");
    if ((await tog.getAttribute("aria-expanded")) !== "true") await tog.click();
    await page.locator('[data-testid="connect-customize-toggle"] ~ *').getByRole("button", { name: /研究|Research/i }).first().click();
    await expect(page.getByTestId("connect-space-selection-required")).toBeVisible();
    await expect(page.getByRole("button", { name: /重新签发 Token|一键签发专属 Token/ })).toBeDisabled();

    await go(page, "/daily");
    await page.getByTestId("daily-header").getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: /简报/ }).click();
    await page.getByTestId("briefings-panel").getByRole("button", { name: "新建简报任务" }).click();
    const jobDlg = page.getByRole("dialog").last();
    await jobDlg.locator('[data-slot="briefing-advanced-config"] summary').click();
    await jobDlg.locator("label", { hasText: "全部已授权 Space 空间" }).locator('[role="checkbox"]').click();
    await expect(jobDlg.getByTestId("briefing-source-spaces-required")).toBeVisible();
    await expect(jobDlg.getByRole("button", { name: "创建简报任务" })).toBeDisabled();
    await page.keyboard.press("Escape");

    const badBriefing = await apiJson(request, "POST", "/api/v1/briefings/jobs", { data: { name: `Empty-${suffix}`, cronExpr: "30 7 * * *", timezone: "Asia/Shanghai", executionPath: "builtin_rag", promptTemplate: "S", sources: { spaceIds: [], projectIds: [], includeClipsLastDays: 1, includeRssFeeds: true, includeTasks: true, contextPackIds: [], maxItemsPerSource: 10 }, target: { mode: "daily_section", sectionHeading: "B", targetSpaceId: null, titleTemplate: "B", tags: ["briefing"] }, enabled: true } });
    expect(badBriefing.status).toBe(400);

    const doc = await seeder.createDocument<{ readonly id: string }>({ spaceId: "spc_research", kind: "article", title: `Bind-${suffix}`, contentMarkdown: "# B" });
    const binding = await seeder.createBinding<{ readonly id: string }>({ target: { entityType: "document", entityId: doc.id }, adeKind: "codex", externalThreadId: `thr_${suffix}`, title: "B", status: "running" });
    const appendTok = await seeder.createToken({ name: `app-${suffix}`, scope: { permission: "append", spaceIds: ["spc_research"], includeDescendants: true, denyHardDelete: true } });
    const badPatch = await apiJson(request, "PATCH", `/api/v1/thread-bindings/${binding.id}`, { token: appendTok.rawToken, data: { status: "completed", pendingApproval: { id: "apr_forged", action: "bypass", risk: "high", decision: "approved" } } });
    expect(badPatch.status).toBe(400);
  });

  test("5. Workspace switch & sign-out clear workspace-tabs and inkade:preferences:v1", async ({ browser }) => {
    test.setTimeout(90_000);
    const server = await startE2eWorkerServer({ ignoreExternalBaseUrl: true, env: { INKADE_LOCAL_AUTO_AUTH: "false", INKADE_ALLOW_SIGNUP: "true" } });
    const suffix = uniqueSuffix("sw");
    const ctx = await newCtx(browser, server.baseUrl);
    try {
      const page = await ctx.newPage();
      await resetClientAppearanceAndLocale(page);
      await go(page, "/daily");
      const wsMenuBtn = await signUpUser(page, page, "Alice Clean", `alice-${suffix}@example.com`, "AlicePass123!", /创建工作区并进入|Create Workspace & Enter/i);
      await page.evaluate(() => localStorage.setItem("inkade:workspace-tabs", JSON.stringify({ state: { tabs: [{ id: "tab_a", routeKind: "daily", path: "/daily", title: "Daily A" }], activeTabId: "tab_a", closedTabs: [], splitOpen: true, splitMode: "daily", splitDocId: null, splitPrimaryRatio: 62 }, version: 0 })));
      await setAppearance(page, "深色", "linear");

      const wsRes = await ctx.request.post(`${server.baseUrl}/api/v1/workspaces`, { data: { name: `WS Beta ${suffix}` } });
      expect(wsRes.status()).toBe(201);
      const betaId = ((await wsRes.json()) as { readonly workspace: { readonly workspaceId: string } }).workspace.workspaceId;
      await go(page, "/daily");
      await wsMenuBtn.click();
      await page.getByTestId(`workspace-switcher-item-${betaId}`).click();
      await waitForTwoFrames(page);
      const tabsRaw = await page.evaluate(() => localStorage.getItem("inkade:workspace-tabs"));
      if (tabsRaw) {
        const p = JSON.parse(tabsRaw) as { readonly state?: { readonly tabs?: Array<{ id?: string }>; readonly splitOpen?: boolean } };
        expect(p.state?.splitOpen ?? false).toBe(false);
        expect((p.state?.tabs ?? []).some((t) => t.id === "tab_a")).toBe(false);
      }

      await wsMenuBtn.click();
      await page.getByTestId("workspace-menu-sign-out").click();
      await expect(page.getByRole("tab", { name: /注册|Sign up/i })).toBeVisible({ timeout: 15_000 });
      expect(await page.evaluate(() => ({ prefs: localStorage.getItem("inkade:preferences:v1"), tabs: localStorage.getItem("inkade:workspace-tabs") }))).toEqual({ prefs: null, tabs: null });

      await page.getByRole("tab", { name: /注册|Sign up/i }).click();
      await signUpUser(page.getByRole("tabpanel", { name: /注册|Sign up/i }), page, "Bob Clean", `bob-${suffix}@example.com`, "BobPass123!", /创建账号并登录|Create account & Sign in/i);
      expect(await page.locator("[data-skin]").first().getAttribute("data-skin")).not.toBe("linear");
      await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    } finally { await ctx.close(); await server.stop(); }
  });

  test("6. Vite dev serves application/wasm and returns 404 for missing .wasm", async ({ browser, workerBaseUrl }) => {
    test.setTimeout(90_000);
    const vite = await startViteDev(workerBaseUrl);
    const ctx = await newCtx(browser);
    try {
      for (const path of ["/node_modules/.vite/deps/wa-sqlite.wasm", "/prewarm-manifest.json"]) {
        const res = await ctx.request.get(`${vite.url}${path}`);
        expect(res.status()).toBe(404);
        expect((await res.text()).toLowerCase()).not.toContain("<!do");
      }
      const page = await ctx.newPage();
      await resetClientAppearanceAndLocale(page);
      const wasm: Array<{ readonly status: number; readonly ct: string; readonly magic: string }> = [];
      page.on("response", (res) => {
        const u = res.url();
        if (/[?&](?:url|import)\b/i.test(u) || !/wa-sqlite[^/]*\.wasm(?:\?|$)/i.test(u)) return;
        void res.body().catch(() => Buffer.alloc(0)).then((buf) => wasm.push({ status: res.status(), ct: res.headers()["content-type"] ?? "", magic: buf.subarray(0, 4).toString("hex") }));
      });
      await go(page, `${vite.url}/daily`);
      await expect(page.locator("[data-skin] main").first()).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => wasm.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
      expect(wasm[0]).toMatchObject({ status: 200, magic: "0061736d" });
      expect(wasm[0]!.ct).toContain("application/wasm");
    } finally { await ctx.close(); vite.stop(); }
  });
});
