import type { Page } from "@playwright/test";
import {
  apiJson,
  expect,
  resetClientAppearanceAndLocale,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { waitForTwoFrames, waitForVisualSettle } from "./helpers/ui.ts";

interface ClsEntry {
  readonly value: number;
  readonly startTime: number;
  readonly sources: readonly string[];
}

type WindowWithCls = Window & {
  __inkadeClsEntries?: ClsEntry[];
  __inkadeClsObserver?: PerformanceObserver;
};

async function installClsObserver(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as WindowWithCls;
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
              const tag = el
                ? `${el.tagName.toLowerCase()}.${Array.from(el.classList).slice(0, 3).join(".")}`
                : "node";
              const testid = el?.getAttribute("data-testid") ?? el?.getAttribute("data-slot") ?? "";
              const prev = src.previousRect
                ? `${Math.round(src.previousRect.x)},${Math.round(src.previousRect.y)},${Math.round(src.previousRect.width)}x${Math.round(src.previousRect.height)}`
                : "";
              const curr = src.currentRect
                ? `${Math.round(src.currentRect.x)},${Math.round(src.currentRect.y)},${Math.round(src.currentRect.width)}x${Math.round(src.currentRect.height)}`
                : "";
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
      win.__inkadeClsObserver = observer;
    } catch {
      // Ignore environments where layout-shift entry type is unavailable.
    }
  });
}

async function resetClsEntries(page: Page): Promise<void> {
  await page.evaluate(() => {
    const win = window as WindowWithCls;
    win.__inkadeClsEntries = [];
  });
}

async function readClsReport(
  page: Page,
): Promise<{ readonly total: number; readonly entries: readonly ClsEntry[] }> {
  return page.evaluate(() => {
    const win = window as WindowWithCls;
    const entries = win.__inkadeClsEntries ?? [];
    const total = entries.reduce((sum, entry) => sum + entry.value, 0);
    return { total, entries };
  });
}

test.describe("Zero-CLS Document Canvas & Async Block Stability (Wave 3)", () => {
  test("isolates cross-document bindings (A bound -> B unbound) and keeps wide blocks & zero-width marks CLS < 0.02", async ({
    page,
    request,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix("cls-ab");
    const bindingQuote = `Quoted binding anchor phrase ${suffix}.`;
    const highlightQuote = `Zero-width highlight target sentence ${suffix} that spans naturally across the paragraph.`;

    const docA = await seeder.createDocument<{ readonly id: string }>({
      spaceId: "spc_research",
      kind: "article",
      title: `CLS Bound Doc A ${suffix}`,
      contentMarkdown: [
        `# CLS Bound Doc A ${suffix}`,
        "",
        `Intro line with ${bindingQuote}`,
        "",
        `Paragraph carrying ${highlightQuote}`,
        "",
        `Next note: [[CLS Unbound Doc B ${suffix}]]`,
        "",
        "| Column A | Column B | Column C |",
        "| --- | --- | --- |",
        "| Alpha | Beta | Gamma |",
        "",
        "```ts",
        "export const stableWidth = true;",
        "```",
      ].join("\n"),
    });

    const docB = await seeder.createDocument<{ readonly id: string }>({
      spaceId: "spc_research",
      kind: "article",
      title: `CLS Unbound Doc B ${suffix}`,
      contentMarkdown: [
        `# CLS Unbound Doc B ${suffix}`,
        "",
        "Clean body with zero comments and zero bindings.",
        "",
        `Back to [[CLS Bound Doc A ${suffix}]]`,
        "",
        "| Col 1 | Col 2 |",
        "| --- | --- |",
        "| One | Two |",
      ].join("\n"),
    });

    const cmtRes = await apiJson<{ readonly comment: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/comments",
      {
        data: {
          targetType: "document",
          targetId: docA.id,
          anchorKind: "text_quote",
          anchor: { quote: highlightQuote, prefixContext: "", suffixContext: "" },
          color: "amber",
          bodyMarkdown: `CLS comment ${suffix}`,
        },
      },
    );
    expect(cmtRes.status).toBe(201);
    seeder.trackComment(cmtRes.body.comment.id);

    await seeder.createBinding({
      target: { entityType: "document", entityId: docA.id },
      adeKind: "codex",
      externalThreadId: `thr_${suffix}`,
      title: `Bound Review ${suffix}`,
      status: "running",
      anchor: { quote: bindingQuote },
    });

    await resetClientAppearanceAndLocale(page);
    await installClsObserver(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    // 1. Open Doc A (with real anchored mark[data-inkade-mark] comment + quoted binding)
    await page.goto(`/docs/${docA.id}`, { waitUntil: "domcontentloaded" });
    const canvasA = page.locator('[data-slot="document-canvas"]').first();
    await expect(canvasA).toBeVisible();
    await expect(canvasA).toHaveAttribute("data-has-margin-rail", "true");
    await expect(page.locator('mark[data-inkade-mark="true"][data-comment-id]').first()).toBeVisible();
    await waitForVisualSettle(page);

    // Verify dual-channel highlight mark injects 0px inline padding
    const markPadding = await page
      .locator('mark[data-inkade-mark="true"]')
      .first()
      .evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          left: Number.parseFloat(cs.paddingLeft),
          right: Number.parseFloat(cs.paddingRight),
        };
      });
    expect(markPadding.left).toBe(0);
    expect(markPadding.right).toBe(0);

    // Complementary assertion: temporary find-in-doc highlights still render (.inkade-search-match)
    await page.keyboard.press("ControlOrMeta+f");
    const findBar = page.getByTestId("document-find-bar");
    await expect(findBar).toBeVisible();
    await findBar.locator("input").first().fill(bindingQuote.slice(0, 6));
    const searchMatch = page.locator("mark.inkade-search-match, .inkade-search-match").first();
    await expect(searchMatch).toBeVisible();
    const searchMatchBg = await searchMatch.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(searchMatchBg).not.toBe("rgba(0, 0, 0, 0)");
    await page.keyboard.press("Escape");
    await expect(findBar).toBeHidden();

    // Verify wide blocks align flush with main reading column
    const flushDelta = await page.evaluate(() => {
      const main = document.querySelector<HTMLElement>(".inkade-doc-canvas-main");
      const tableWrap = document.querySelector<HTMLElement>(".inkade-table-wrap, .tableWrapper");
      if (!main || !tableWrap) return null;
      return Math.abs(tableWrap.getBoundingClientRect().width - main.getBoundingClientRect().width);
    });
    if (flushDelta !== null) {
      expect(flushDelta).toBeLessThanOrEqual(2);
    }

    const reportA = await readClsReport(page);
    expect(
      reportA.total,
      `Doc A CLS was ${reportA.total.toFixed(4)} (${JSON.stringify(reportA.entries)})`,
    ).toBeLessThan(0.02);

    // 2. Switch from Doc A (bound) -> Doc B (unbound) and ensure zero 3->1 rail flash
    await resetClsEntries(page);
    await page.evaluate((targetId) => {
      const win = window as Window & { __railStatesSeen?: string[] };
      win.__railStatesSeen = [];
      document.body.dataset.targetDocB = targetId;
      const obs = new MutationObserver(() => {
        const canvas = document.querySelector('[data-slot="document-canvas"]');
        if (canvas && location.pathname.endsWith(document.body.dataset.targetDocB ?? "__never__")) {
          win.__railStatesSeen?.push(canvas.getAttribute("data-has-margin-rail") ?? "missing");
        }
      });
      obs.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["data-has-margin-rail"],
      });
    }, docB.id);

    const docBLink = page
      .locator(`[data-wikilink="CLS Unbound Doc B ${suffix}"], [data-target="CLS Unbound Doc B ${suffix}"]`)
      .first();
    await expect(docBLink).toBeVisible();
    await docBLink.click();
    const canvasB = page.locator('[data-slot="document-canvas"]').first();
    await expect(canvasB).toBeVisible();
    await expect(page.getByTestId("document-hero").getByText(`CLS Unbound Doc B ${suffix}`).first()).toBeVisible();
    await expect(canvasB).toHaveAttribute("data-has-margin-rail", "false");
    await waitForTwoFrames(page);

    const railStatesSeen = await page.evaluate(
      () => (window as Window & { __railStatesSeen?: string[] }).__railStatesSeen ?? [],
    );
    expect(railStatesSeen).not.toContain("true");

    const reportB = await readClsReport(page);
    expect(
      reportB.total,
      `Doc B CLS was ${reportB.total.toFixed(4)} (${JSON.stringify(reportB.entries)})`,
    ).toBeLessThan(0.02);

    // 3. Cached client-side re-entry to Doc A
    await resetClsEntries(page);
    const docALink = page
      .locator(`[data-wikilink="CLS Bound Doc A ${suffix}"], [data-target="CLS Bound Doc A ${suffix}"]`)
      .first();
    await expect(docALink).toBeVisible();
    await docALink.click();
    await expect(canvasA).toBeVisible();
    await expect(canvasA).toHaveAttribute("data-has-margin-rail", "true");
    await waitForVisualSettle(page);
    const reportCached = await readClsReport(page);
    expect(
      reportCached.total,
      `Cached Doc A CLS was ${reportCached.total.toFixed(4)} (${JSON.stringify(reportCached.entries)})`,
    ).toBeLessThan(0.02);
  });

  test("keeps cold-open limit=24 InkadeView height stable (384px) on both empty-local and populated paths", async ({
    browser,
    baseURL,
    request,
    seeder,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix("cls-view");
    const spaceRes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      {
        data: {
          name: `CLSView ${suffix}`,
          slug: `clsview-${suffix}`,
          color: "indigo",
          icon: "Database",
        },
      },
    );
    expect(spaceRes.status).toBe(201);
    const spaceId = spaceRes.body.space.id;
    seeder.trackSpace(spaceId);

    for (let i = 1; i <= 24; i += 1) {
      await seeder.createDocument({
        spaceId,
        kind: "article",
        title: `ViewRow ${String(i).padStart(2, "0")} ${suffix}`,
        contentMarkdown: `# Row ${i}`,
      });
    }

    const viewDoc = await seeder.createDocument<{ readonly id: string }>({
      spaceId: "spc_research",
      kind: "article",
      title: `CLS InkadeView Host ${suffix}`,
      contentMarkdown: [
        `# CLS InkadeView Host ${suffix}`,
        "",
        "```inkade-view",
        "mode: table",
        `spaceId: ${spaceId}`,
        "limit: 24",
        "```",
        "",
        "Trailing paragraph after embedded view.",
      ].join("\n"),
    });

    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      viewport: { width: 1440, height: 900 },
    });

    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);
      await installClsObserver(page);

      // Cold open (empty local Replica [] -> server 24-row hydration)
      await page.goto(`/docs/${viewDoc.id}`, { waitUntil: "domcontentloaded" });
      const viewBlock = page.getByTestId("inkade-view-block");
      await expect(viewBlock).toBeVisible();
      await expect(viewBlock).toHaveAttribute("data-view-loading", "false", { timeout: 15_000 });
      await expect(viewBlock.getByText(`ViewRow 01 ${suffix}`)).toBeVisible();
      await waitForVisualSettle(page);

      const stageHeight = await viewBlock
        .locator('[data-scroll-area-viewport], [data-slot="viewport"]')
        .first()
        .evaluate((el) => Math.round(el.getBoundingClientRect().height));
      expect(stageHeight).toBeLessThanOrEqual(385);
      expect(stageHeight).toBeGreaterThanOrEqual(300);

      const coldReport = await readClsReport(page);
      expect(
        coldReport.total,
        `Cold empty-local InkadeView CLS was ${coldReport.total.toFixed(4)} (${JSON.stringify(coldReport.entries)})`,
      ).toBeLessThan(0.02);

      // Populated local-Replica re-open
      await resetClsEntries(page);
      await page.goto(`/docs/${viewDoc.id}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("inkade-view-block")).toHaveAttribute("data-view-loading", "false", {
        timeout: 15_000,
      });
      await waitForVisualSettle(page);
      const warmReport = await readClsReport(page);
      expect(
        warmReport.total,
        `Populated InkadeView CLS was ${warmReport.total.toFixed(4)} (${JSON.stringify(warmReport.entries)})`,
      ).toBeLessThan(0.02);
    } finally {
      await context.close();
    }
  });

  test("applies content-visibility containment and composite intrinsic sizes to large-doc code blocks and tables", async ({
    page,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix("large-cv");
    const section = (i: number): string =>
      [
        `## Section ${i} ${suffix}`,
        "",
        `Paragraph ${i} with **bold** and \`code_${i}\` for large document containment verification.`,
        "",
        "```ts",
        `export function metric_${i}(x: number): number { return Math.sqrt(x * ${i} + 1); }`,
        "```",
        "",
        "| Col A | Col B | Col C |",
        "| --- | --- | --- |",
        `| Row ${i}-1 | ${i * 10} | ${"x".repeat(24)} |`,
        "",
      ].join("\n");
    const parts: string[] = [`# Large Doc CV Gate ${suffix}\n\n`];
    let total = parts[0]!.length;
    for (let i = 1; total < 28_000; i += 1) {
      const s = section(i);
      parts.push(s);
      total += s.length;
    }

    const doc = await seeder.createDocument<{ readonly id: string }>({
      spaceId: "spc_research",
      kind: "article",
      title: `Large Doc CV Gate ${suffix}`,
      contentMarkdown: parts.join(""),
    });

    await resetClientAppearanceAndLocale(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${doc.id}?mode=edit`, { waitUntil: "domcontentloaded" });
    const host = page.locator('.inkade-prose-host[data-large-doc="true"]');
    await expect(host).toBeVisible({ timeout: 20_000 });
    await waitForVisualSettle(page);

    const stats = await page.evaluate(() => {
      const pm = document.querySelector(".inkade-prose-host[data-large-doc='true'] .ProseMirror");
      if (!pm) return null;
      const reactNodes = Array.from(pm.querySelectorAll(":scope > .react-renderer"));
      const tableWrappers = Array.from(pm.querySelectorAll(":scope > .tableWrapper"));
      const paragraphs = Array.from(pm.querySelectorAll(":scope > p"));
      const checkCv = (els: Element[]) =>
        els.map((el) => {
          const cs = getComputedStyle(el);
          return {
            cv: cs.contentVisibility,
            size: cs.containIntrinsicBlockSize,
          };
        });
      return {
        reactCount: reactNodes.length,
        tableCount: tableWrappers.length,
        pCount: paragraphs.length,
        uncontainedReact: checkCv(reactNodes).filter((item) => item.cv !== "auto").length,
        uncontainedTables: checkCv(tableWrappers).filter((item) => item.cv !== "auto").length,
        reactSampleSize: checkCv(reactNodes)[0]?.size ?? "",
        tableSampleSize: checkCv(tableWrappers)[0]?.size ?? "",
        pSampleSize: checkCv(paragraphs)[0]?.size ?? "",
      };
    });

    expect(stats).not.toBeNull();
    expect(stats!.reactCount).toBeGreaterThan(0);
    expect(stats!.tableCount).toBeGreaterThan(0);
    expect(stats!.uncontainedReact).toBe(0);
    expect(stats!.uncontainedTables).toBe(0);
    expect(stats!.reactSampleSize).toContain("192px");
    expect(stats!.tableSampleSize).toContain("192px");
    expect(stats!.pSampleSize).toContain("48px");
  });
});
