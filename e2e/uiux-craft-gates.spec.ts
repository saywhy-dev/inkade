import { expect, getTodayLocalDate, test, uniqueSuffix } from "./fixtures.ts";
import {
  gotoAndWaitReady,
  selectSkin,
  setColorScheme,
  waitForTwoFrames,
  waitForVisualSettle,
} from "./helpers/ui.ts";

const ALL_SKINS = [
  "inkade",
  "minimal",
  "linear",
] as const;

interface WindowWithClsTracking extends Window {
  __inkadeClsEntries?: Array<{
    readonly value: number;
    readonly startTime: number;
    readonly sources: readonly string[];
  }>;
}

test.describe("UI/UX Craft & Anti-Regression Gates", () => {
  test("1. Card border integrity, single-layer padding, and linear Token Badge contrast", async ({
    page,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix("craft-skin");
    const docTitle = `SkinCardGate-${suffix}`;
    const tokenName = `LinearBadgeGate-${suffix}`;

    await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: docTitle,
      contentMarkdown: `# ${docTitle}\n\nVerify visible card borders and non-double padding across skins.`,
    });
    await seeder.createToken({
      name: tokenName,
      scope: {
        permission: "read",
        spaceIds: ["spc_research"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });

    // Verify all active Control UI skins render visible Card boundary without double padding on /library?view=grid
    for (const skin of ALL_SKINS) {
      await gotoAndWaitReady(
        page,
        "/settings/appearance",
        page.getByTestId("ui-skin-select-trigger"),
      );
      await selectSkin(page, skin);
      await gotoAndWaitReady(page, "/library?view=grid", page.getByText(docTitle).first());

      const card = page.locator('[data-control-ui="card"][data-slot="root"]').first();
      await expect(card).toBeVisible();
      const geom = await card.evaluate((el) => {
        const cardStyle = getComputedStyle(el);
        const content = el.querySelector<HTMLElement>('[data-control-family="card"][data-slot="content"]');
        const contentStyle = content ? getComputedStyle(content) : null;
        return {
          borderTopWidth: cardStyle.borderTopWidth,
          borderTopNum: Number.parseFloat(cardStyle.borderTopWidth),
          cardPadTop: Number.parseFloat(cardStyle.paddingTop),
          contentPadTop: contentStyle ? Number.parseFloat(contentStyle.paddingTop) : 0,
        };
      });
      expect(geom.borderTopWidth, `${skin} Card borderTopWidth`).not.toBe("0px");
      expect(geom.borderTopNum, `${skin} Card borderTopWidth > 0`).toBeGreaterThan(0);
      expect(geom.cardPadTop, `${skin} outer Card has zero padding (no double padding)`).toBe(0);
      expect(geom.contentPadTop, `${skin} CardContent paddingTop in single-layer range`).toBeGreaterThanOrEqual(8);
      expect(geom.contentPadTop, `${skin} CardContent paddingTop <= 20px (no double padding)`).toBeLessThanOrEqual(20);
    }

    // Switch to `linear` skin and verify Token permission Badges on /settings/tokens-scope have legible contrast
    await gotoAndWaitReady(
      page,
      "/settings/appearance",
      page.getByTestId("ui-skin-select-trigger"),
    );
    await selectSkin(page, "linear");
    await gotoAndWaitReady(page, "/settings/tokens-scope", page.getByText(tokenName).first());

    for (const dark of [false, true]) {
      await setColorScheme(page, dark);
      const tokenRow = page
        .locator("div", { hasText: tokenName })
        .filter({ has: page.locator('[data-control-family="badge"]') })
        .first();
      await expect(tokenRow).toBeVisible();

      const badgeChecks = await tokenRow.evaluate((rowEl) => {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return [];

        const srgbChannel = (c: number): number => {
          const n = c / 255;
          return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
        };
        const luminance = (rgb: readonly [number, number, number]): number =>
          0.2126 * srgbChannel(rgb[0]) +
          0.7152 * srgbChannel(rgb[1]) +
          0.0722 * srgbChannel(rgb[2]);
        const contrastRatio = (
          a: readonly [number, number, number],
          b: readonly [number, number, number],
        ): number => {
          const l1 = luminance(a);
          const l2 = luminance(b);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };

        const badges = Array.from(rowEl.querySelectorAll<HTMLElement>('[data-control-family="badge"]'));
        return badges.map((badge) => {
          const ancestors: HTMLElement[] = [];
          let cur: HTMLElement | null = badge;
          while (cur) {
            ancestors.unshift(cur);
            cur = cur.parentElement;
          }
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = document.documentElement.classList.contains("dark") ? "#141517" : "#ffffff";
          ctx.fillRect(0, 0, 1, 1);
          for (const node of ancestors) {
            const bg = getComputedStyle(node).backgroundColor;
            if (bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") {
              ctx.fillStyle = bg;
              ctx.fillRect(0, 0, 1, 1);
            }
          }
          const bgPixel = ctx.getImageData(0, 0, 1, 1).data;
          const bgRgb: readonly [number, number, number] = [
            bgPixel[0] ?? 0,
            bgPixel[1] ?? 0,
            bgPixel[2] ?? 0,
          ];

          ctx.fillStyle = getComputedStyle(badge).color;
          ctx.fillRect(0, 0, 1, 1);
          const fgPixel = ctx.getImageData(0, 0, 1, 1).data;
          const fgRgb: readonly [number, number, number] = [
            fgPixel[0] ?? 0,
            fgPixel[1] ?? 0,
            fgPixel[2] ?? 0,
          ];

          return {
            text: (badge.textContent ?? "").trim(),
            bgRgb,
            fgRgb,
            contrast: contrastRatio(fgRgb, bgRgb),
          };
        });
      });

      expect(badgeChecks.length).toBeGreaterThanOrEqual(2);
      for (const item of badgeChecks) {
        expect(item.fgRgb, `${item.text} (${dark ? "dark" : "light"}) fg != bg`).not.toEqual(item.bgRgb);
        expect(
          item.contrast,
          `${item.text} (${dark ? "dark" : "light"}) contrast ${item.contrast.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(4.0);
      }
    }
    await setColorScheme(page, false);
  });

  test("2. Space Hub locked scope survives filter Clear, enforces single header + split preview, and renders ghost Space 404", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("craft-space");
    const researchDocTitle = `ResearchScopedDoc-${suffix}`;
    const otherDocTitle = `OtherSpaceSecretDoc-${suffix}`;

    await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: researchDocTitle,
      contentMarkdown: `# ${researchDocTitle}\n\nBelongs inside Research space.`,
    });
    await seeder.createDocument({
      spaceId: "spc_projects",
      kind: "article",
      title: otherDocTitle,
      contentMarkdown: `# ${otherDocTitle}\n\nBelongs outside Research space.`,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(page, "/spaces/spc_research", page.getByTestId("space-hub-view"));

    // Single Research header title (SpaceHubHeader owns <h1>, embedded LibraryToolbarHeader renders zero <h1>) + default split master-detail layout
    await expect(page.getByTestId("space-hub-header").locator("h1")).toHaveText("Research");
    await expect(page.getByTestId("library-header").locator("h1")).toHaveCount(0);
    await expect(page.locator("h1", { hasText: "Research" })).toHaveCount(1);

    await expect(page.getByTestId("library-list-pane")).toBeVisible();
    await expect(page.getByTestId("library-full-width-list")).toHaveCount(0);
    await expect(page.getByText(researchDocTitle).first()).toBeVisible();
    await expect(page.getByText(otherDocTitle)).toHaveCount(0);

    // Apply an extra filter rule and click Clear -> must stay locked to spc_research (never leak all-workspace docs)
    await page.getByTestId("library-filter-trigger").click();
    await page.locator('[data-filter-dimension="kind"]').click();
    await page.locator('[data-filter-value="article"]').click();
    await page.keyboard.press("Escape");

    const chipsBar = page.getByTestId("library-active-filter-chips");
    await expect(chipsBar).toBeVisible();
    await chipsBar.getByRole("button", { name: "清除", exact: true }).click();
    await expect(chipsBar).toHaveCount(0);

    await expect(page).toHaveURL(/\/spaces\/spc_research/);
    await expect(page.getByText(researchDocTitle).first()).toBeVisible();
    await expect(page.getByText(otherDocTitle)).toHaveCount(0);

    // Ghost Space 404 renders space-hub-not-found without SpaceHubHeader or Create Article CTA
    await gotoAndWaitReady(
      page,
      "/spaces/spc_nonexistent_e2e",
      page.getByTestId("space-hub-not-found"),
    );
    await expect(page.getByTestId("space-hub-header")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /新建文章|Create article/i })).toHaveCount(0);
    await expect(page.getByTestId("space-hub-not-found-back")).toBeVisible();
  });

  test("3. QuickCapture Task mode in-place Expand preserves state & URL, and Create more resets without flicker", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("craft-qc");
    const taskTitle = `InPlaceExpandTask-${suffix}`;

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(page, "/daily", page.locator(".inkade-pm-outliner .ProseMirror"));

    await page.keyboard.press("c");
    const dialog = page.getByTestId("quick-capture-dialog");
    await expect(dialog).toBeVisible();

    const taskTab = dialog.locator('[data-testid="quick-capture-intent-tabs"] [data-intent="task"]');
    await taskTab.click();
    await expect(taskTab).toHaveAttribute("aria-pressed", "true");

    const titleInput = dialog.getByTestId("quick-capture-title-input");
    await titleInput.fill(taskTitle);
    const urlBefore = page.url();

    const expandToggle = dialog.getByTestId("quick-capture-expand-toggle");
    await expect(expandToggle).toHaveAttribute("data-expanded", "false");
    await expandToggle.click();

    await expect(dialog).toHaveAttribute("data-expanded", "true");
    await expect(expandToggle).toHaveAttribute("data-expanded", "true");
    await expect(taskTab).toHaveAttribute("aria-pressed", "true");
    expect(page.url()).toBe(urlBefore);
    await expect(titleInput).toHaveValue(taskTitle);

    // Enable Create more and submit -> synchronous reset with zero `data-resetting="true"` flicker
    const createMoreSwitch = dialog.locator("#quick-capture-create-more");
    await createMoreSwitch.click();
    await expect(createMoreSwitch).toHaveAttribute("aria-checked", "true");

    const [createRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          (res.url().includes("/api/v1/tasks") ||
            res.url().includes("/api/v1/outline-nodes") ||
            res.url().includes("/api/v1/sync/push")) &&
          res.request().method() === "POST",
      ),
      dialog.locator('button[type="submit"]').click(),
    ]);
    expect([200, 201]).toContain(createRes.status());
    const createdBody = (await createRes.json().catch(() => null)) as
      | {
          readonly task?: { readonly id?: string };
          readonly node?: { readonly id?: string };
          readonly results?: ReadonlyArray<{ readonly canonicalEntityId?: string }>;
        }
      | null;
    const syncedTaskId = createdBody?.results?.[0]?.canonicalEntityId;
    if (createdBody?.task?.id) {
      seeder.trackTask(createdBody.task.id);
    } else if (syncedTaskId?.startsWith("tsk_")) {
      seeder.trackTask(syncedTaskId);
    } else if (createdBody?.node?.id) {
      seeder.trackOutlineNode(createdBody.node.id);
    }

    await expect(titleInput).toHaveValue("");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("quick-capture-composer-body")).not.toHaveAttribute(
      "data-resetting",
      "true",
    );
  });

  test("4. Tasks desktop single-click detail drawer, inline group-add focus, and 500 error copy", async ({
    browser,
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("craft-tasks");
    const taskTitle = `DesktopClickTask-${suffix}`;

    const createTaskRes = await page.request.post("/api/v1/tasks", {
      data: {
        title: taskTitle,
        spaceId: "spc_research",
        scheduledDate: getTodayLocalDate(),
        scheduledStartMin: 600,
        durationMin: 60,
      },
    });
    expect(createTaskRes.status()).toBe(201);
    const createdTask = (await createTaskRes.json()) as {
      readonly task?: { readonly id?: string };
    };
    if (createdTask.task?.id) seeder.trackTask(createdTask.task.id);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(page, "/tasks", page.locator('[data-slot="task-item-card"]').first());

    const taskCard = page.locator('[data-slot="task-item-card"]', { hasText: taskTitle }).first();
    await expect(taskCard).toBeVisible();
    await taskCard.locator("p", { hasText: taskTitle }).first().click();

    const detailDrawer = page.getByRole("dialog");
    await expect(detailDrawer).toBeVisible();
    await expect(detailDrawer.getByTestId("task-detail-property-strip")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))))
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect(detailDrawer).toHaveCount(0);

    const groupAddBtn = page.locator('[data-testid^="tasks-group-add-"]').first();
    await expect(groupAddBtn).toBeVisible();
    await groupAddBtn.click();
    const captureDialog = page.getByRole("dialog");
    await expect(captureDialog).toBeVisible();
    await expect(captureDialog.getByTestId("quick-capture-title-input")).toBeFocused();
    await expect(page.locator('[data-testid^="tasks-group-add-form-"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(captureDialog).toHaveCount(0);

    // Cold unbootstrapped context with /api/v1/tasks 500 -> truthful "无法加载待办" copy (never "无法加载文档").
    // A fresh context ensures no bootstrapped OPFS SQLite replica satisfies the Replica-First read locally.
    const errorContext = await browser.newContext({
      baseURL: new URL(page.url()).origin,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });
    try {
      const errorPage = await errorContext.newPage();
      await errorPage.route("**/api/v1/tasks**", (route) => {
        if (route.request().method() === "GET") {
          return route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "Simulated tasks 500" }),
          });
        }
        return route.continue();
      });
      await errorPage.route("**/api/v1/sync/pull", (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated sync pull 500" }),
        }),
      );
      await errorPage.goto("/tasks", { waitUntil: "domcontentloaded" });
      const errorState = errorPage.getByTestId("tasks-error-state");
      await expect(errorState).toBeVisible();
      await expect(errorState).toContainText("无法加载待办");
      await expect(errorState).not.toContainText("无法加载文档");
    } finally {
      await errorContext.close();
    }
  });

  test("5. Tasks Agenda cold-load CLS < 0.05", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("craft-agenda-cls");
    const taskTitle = `AgendaClsTask-${suffix}`;

    const createTaskRes = await page.request.post("/api/v1/tasks", {
      data: {
        title: taskTitle,
        spaceId: "spc_research",
        scheduledDate: getTodayLocalDate(),
        scheduledStartMin: 600,
        durationMin: 60,
      },
    });
    expect(createTaskRes.status()).toBe(201);
    const createdTask = (await createTaskRes.json()) as {
      readonly task?: { readonly id?: string };
    };
    if (createdTask.task?.id) seeder.trackTask(createdTask.task.id);

    // Measure cold-load CLS on /tasks?view=agenda from initial paint
    await page.addInitScript(() => {
      const win = window as WindowWithClsTracking;
      win.__inkadeClsEntries = [];
      if (typeof PerformanceObserver === "undefined") return;
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as Array<
            PerformanceEntry & {
              readonly value?: number;
              readonly hadRecentInput?: boolean;
              readonly sources?: ReadonlyArray<{
                readonly node?: Node | null;
                readonly previousRect?: DOMRectReadOnly;
                readonly currentRect?: DOMRectReadOnly;
              }>;
            }
          >) {
            if (!entry.hadRecentInput && typeof entry.value === "number") {
              const sources = (entry.sources ?? []).map((src) => {
                const el = src.node instanceof Element ? src.node : null;
                const tag = el ? `${el.tagName.toLowerCase()}.${Array.from(el.classList).slice(0, 3).join(".")}` : "node";
                const testid = el?.getAttribute("data-testid") ?? "";
                const prev = src.previousRect ? `${Math.round(src.previousRect.x)},${Math.round(src.previousRect.y)},${Math.round(src.previousRect.width)}x${Math.round(src.previousRect.height)}` : "";
                const curr = src.currentRect ? `${Math.round(src.currentRect.x)},${Math.round(src.currentRect.y)},${Math.round(src.currentRect.width)}x${Math.round(src.currentRect.height)}` : "";
                return `${tag}[${testid}]: ${prev}->${curr}`;
              });
              win.__inkadeClsEntries?.push({
                value: entry.value,
                startTime: Math.round(entry.startTime),
                sources,
              });
            }
          }
        });
        observer.observe({ type: "layout-shift", buffered: true });
      } catch {
        // Ignore if layout-shift entry type is unsupported
      }
    });

    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(page, "/tasks?view=agenda", page.getByTestId("tasks-agenda-view"));
    await expect(
      page.getByTestId("tasks-agenda-view").locator(".inkade-fc-container").getByRole("table").first(),
    ).toBeVisible();
    await waitForVisualSettle(page);
    await waitForTwoFrames(page);

    const clsEntries = await page.evaluate(() => (window as WindowWithClsTracking).__inkadeClsEntries ?? []);
    const agendaCls = clsEntries.reduce((sum, entry) => sum + entry.value, 0);
    expect(
      agendaCls,
      `Agenda cold-load CLS was ${agendaCls.toFixed(4)} (${JSON.stringify(clsEntries)})`,
    ).toBeLessThan(0.05);

    // Switching away from Agenda view must never throw null-ref rAF pageerror, and Tablet 1024 single-line task titles & status pills stay inside card bounds.
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.getByRole("button", { name: "清单", exact: true }).click();
    const tabletCard = page.locator('[data-slot="task-item-card"]', { hasText: taskTitle }).first();
    const tabletTitle = tabletCard.locator("p", { hasText: taskTitle }).first();
    await expect(tabletTitle).toBeVisible();
    const cardBox = await tabletCard.boundingBox();
    const titleBox = await tabletTitle.boundingBox();
    expect(titleBox?.width ?? 0, "Tablet 1024 single-line task title width").toBeGreaterThanOrEqual(120);
    const workflowPill = tabletCard.locator('[data-slot="task-workflow-state-pill"]').first();
    if ((await workflowPill.count()) > 0) {
      const pillBox = await workflowPill.boundingBox();
      expect(pillBox, "Tablet 1024 workflow pill boundingBox").not.toBeNull();
      if (cardBox && pillBox) {
        expect(pillBox.x, "Workflow pill must not overflow left edge of task card").toBeGreaterThanOrEqual(cardBox.x - 1);
        expect(pillBox.x + pillBox.width, "Workflow pill must not overflow right edge of task card").toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
      }
    }
    await page.getByRole("link", { name: /项目/ }).first().click();
    await waitForTwoFrames(page);
    expect(pageErrors, `Unexpected Agenda unmount pageerrors: ${pageErrors.join("; ")}`).toEqual([]);
  });

  test("6. Nonexistent document renders 404 card with primary Back-to-Library action", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(
      page,
      "/docs/doc_nonexistent_e2e",
      page.getByTestId("document-not-found-card"),
    );

    const notFoundCard = page.getByTestId("document-not-found-card");
    await expect(notFoundCard).toContainText("未找到该文档");
    const backBtn = notFoundCard.getByRole("button", { name: "返回资料库", exact: true });
    await expect(backBtn).toBeVisible();
    await backBtn.click();
    await expect(page).toHaveURL(/\/library/);
  });
});
