import type { APIRequestContext, BrowserContext, Page } from "@playwright/test";
import { apiJson, expect, MOD_KEY, test, uniqueSuffix } from "./fixtures.ts";

const DRAWER = '[data-testid="conflict-resolution-drawer"]';
const POPOVER = '[data-testid="sync-status-popover"]';
const VISIBLE_LAYERS = `[data-testid="sync-status-popover"], [data-testid="conflict-resolution-drawer"]`;
const BASELINE_LINE = "alpha baseline paragraph for conflict layering";

interface OutboxMutationRow {
  readonly mutationId: string;
  readonly entityId: string;
  readonly status: string;
  readonly summaryJson: string;
}

/** Read-only IndexedDB probe: real outbox rows written by the app's own sync runtime. */
async function readOutboxMutations(page: Page): Promise<readonly OutboxMutationRow[]> {
  return page.evaluate(async () => {
    const databases =
      typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
    const outboxDbs = databases
      .map((entry) => entry.name)
      .filter((name): name is string => typeof name === "string" && name.startsWith("inkade_outbox_"));
    const rows: { mutationId: string; entityId: string; status: string; summaryJson: string }[] = [];
    for (const dbName of outboxDbs) {
      const db = await new Promise<IDBDatabase | null>((resolve) => {
        const request = indexedDB.open(dbName);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
        request.onsuccess = () => resolve(request.result);
      });
      if (!db || !db.objectStoreNames.contains("outbox_mutations")) {
        db?.close();
        continue;
      }
      const all = await new Promise<Record<string, unknown>[]>((resolve) => {
        const tx = db.transaction("outbox_mutations", "readonly");
        const request = tx.objectStore("outbox_mutations").getAll();
        let value: Record<string, unknown>[] = [];
        request.onsuccess = () => {
          value = Array.isArray(request.result) ? (request.result as Record<string, unknown>[]) : [];
        };
        tx.oncomplete = () => resolve(value);
        tx.onabort = () => resolve([]);
        tx.onerror = () => resolve([]);
      });
      db.close();
      for (const row of all) {
        const op = row.op && typeof row.op === "object" ? (row.op as Record<string, unknown>) : {};
        rows.push({
          mutationId: typeof row.mutationId === "string" ? row.mutationId : "",
          entityId: typeof op.entityId === "string" ? op.entityId : "",
          status: typeof row.status === "string" ? row.status : "",
          summaryJson: JSON.stringify(row),
        });
      }
    }
    return rows;
  });
}

async function waitForSwControl(page: Page): Promise<void> {
  const hasController = await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return false;
    await navigator.serviceWorker.ready;
    return Boolean(navigator.serviceWorker.controller);
  });
  if (hasController) return;
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    if ("serviceWorker" in navigator) await navigator.serviceWorker.ready;
  });
}

async function waitForReplicaReady(page: Page): Promise<void> {
  await expect(page.getByTestId("sync-status-pill").first()).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const databases =
            typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
          const replicaDbs = databases
            .map((entry) => entry.name)
            .filter(
              (name): name is string =>
                typeof name === "string" && name.startsWith("inkade_replica_"),
            );
          for (const dbName of replicaDbs) {
            const db = await new Promise<IDBDatabase | null>((resolve) => {
              const request = indexedDB.open(dbName);
              request.onerror = () => resolve(null);
              request.onblocked = () => resolve(null);
              request.onsuccess = () => resolve(request.result);
            });
            if (!db || !db.objectStoreNames.contains("sync_meta")) {
              db?.close();
              continue;
            }
            const bootstrapped = await new Promise<boolean>((resolve) => {
              const tx = db.transaction("sync_meta", "readonly");
              const request = tx.objectStore("sync_meta").getAll();
              let rows: Record<string, unknown>[] = [];
              request.onsuccess = () => {
                rows = Array.isArray(request.result)
                  ? (request.result as Record<string, unknown>[])
                  : [];
              };
              tx.oncomplete = () => resolve(rows.some((row) => row.bootstrapComplete === true));
              tx.onabort = () => resolve(false);
              tx.onerror = () => resolve(false);
            });
            db.close();
            if (bootstrapped) return true;
          }
          return false;
        }),
      { timeout: 25_000 },
    )
    .toBe(true);
}

interface ConflictSeed {
  readonly documentId: string;
  readonly title: string;
  readonly marker: string;
}

/**
 * Drives a genuine offline draft → server overwrite → reconnect push cycle so the browser's own
 * outbox owns the real conflict record (no synthetic IndexedDB injection).
 */
async function seedBrowserConflict(
  page: Page,
  context: BrowserContext,
  request: APIRequestContext,
  seed: ConflictSeed,
): Promise<void> {
  await page.goto(`/docs/${seed.documentId}?mode=edit`, { waitUntil: "domcontentloaded" });
  await waitForSwControl(page);
  await waitForReplicaReady(page);

  const editor = page.locator(".ProseMirror[contenteditable='true']").first();
  await expect(editor).toContainText(BASELINE_LINE, { timeout: 20_000 });

  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);

  const paragraph = editor.locator("p", { hasText: BASELINE_LINE }).first();
  await paragraph.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(` ${seed.marker}`);
  await page.keyboard.press(`${MOD_KEY}+s`);

  await expect
    .poll(
      async () =>
        (await readOutboxMutations(page)).some(
          (row) => row.entityId === seed.documentId && row.summaryJson.includes(seed.marker),
        ),
      { timeout: 20_000 },
    )
    .toBe(true);

  // The server advances the same line while this browser is offline, forcing a same-line conflict.
  const serverMarkdown = `# ${seed.title}\n\nSERVER-${seed.marker} conflicting rewrite\n\nsecond stable paragraph`;
  const patch = await apiJson(request, "PATCH", `/api/v1/documents/${seed.documentId}`, {
    data: { contentMarkdown: serverMarkdown, expectedVersion: 1 },
  });
  expect(patch.status).toBe(200);

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));

  await expect
    .poll(
      async () =>
        (await readOutboxMutations(page)).some(
          (row) => row.entityId === seed.documentId && row.status === "conflict",
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
}

async function visibleLayerIds(page: Page): Promise<readonly string[]> {
  return page.evaluate((selector) => {
    const isShown = (element: Element): boolean => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== "hidden" &&
        style.display !== "none" &&
        Number(style.opacity || "1") > 0.05
      );
    };
    return Array.from(document.querySelectorAll(selector))
      .filter((element) => isShown(element))
      .map((element) => element.getAttribute("data-testid") ?? "unknown");
  }, VISIBLE_LAYERS);
}

/** True when the exact viewport center of `selector` is hit-tested to the conflict drawer. */
async function centerIsInsideDrawer(page: Page, selector: string): Promise<boolean> {
  return page.evaluate(
    ({ targetSelector, drawerSelector }) => {
      const target = document.querySelector(targetSelector);
      if (!target) return false;
      target.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      const rect = target.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      if (x <= 0 || y <= 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
      const topmost = document.elementsFromPoint(x, y)[0] ?? null;
      const drawer = document.querySelector(drawerSelector);
      return Boolean(topmost && drawer && (topmost === drawer || drawer.contains(topmost)));
    },
    { targetSelector: selector, drawerSelector: DRAWER },
  );
}

async function activeElementIsInsideDrawer(page: Page): Promise<boolean> {
  return page.evaluate((drawerSelector) => {
    const drawer = document.querySelector(drawerSelector);
    return Boolean(drawer && document.activeElement && drawer.contains(document.activeElement));
  }, DRAWER);
}

async function waitForFocusSettled(page: Page): Promise<void> {
  // Base UI bounces focus through its guards on the next animation frame, so probe after paint.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function activeFocusDescriptor(page: Page): Promise<string> {
  return page.evaluate((drawerSelector) => {
    const drawer = document.querySelector(drawerSelector);
    const active = document.activeElement as HTMLElement | null;
    return JSON.stringify({
      inside: Boolean(drawer && active && drawer.contains(active)),
      tag: active?.tagName ?? "none",
      label: active?.getAttribute("aria-label") ?? "",
      testId: active?.getAttribute("data-testid") ?? "",
      text: (active?.textContent ?? "").trim().slice(0, 40),
    });
  }, DRAWER);
}

/**
 * Tab/Shift+Tab must keep cycling inside the conflict layer. Focus settling happens after the
 * guard's rAF redirect, so each key press is probed only once focus has finished moving.
 */
async function assertFocusTrapCycles(page: Page, presses: number): Promise<void> {
  await expect.poll(() => activeElementIsInsideDrawer(page)).toBe(true);
  const keys = [
    ...Array.from({ length: presses }, () => "Tab" as const),
    ...Array.from({ length: 4 }, () => "Shift+Tab" as const),
  ];
  for (const key of keys) {
    await page.keyboard.press(key);
    await waitForFocusSettled(page);
    expect(await activeElementIsInsideDrawer(page), `${key} kept focus → ${await activeFocusDescriptor(page)}`).toBe(true);
  }
}

async function openConflictLayerFromPill(page: Page): Promise<void> {
  await page.getByTestId("sync-status-pill").first().click();
  await expect(page.locator(POPOVER)).toBeVisible();
  await page
    .locator(POPOVER)
    .getByRole("button", { name: /解决冲突|Resolve conflicts/ })
    .click();
  await expect(page.locator(DRAWER)).toBeVisible({ timeout: 10_000 });
}

async function assertSingleLayerWithReadableIdentity(page: Page, sharedTitle: string): Promise<void> {
  // Only one interactive layer survives: the popover is gone, not merely behind the dialog.
  await expect(page.locator(POPOVER)).toBeHidden();
  expect(await visibleLayerIds(page)).toEqual(["conflict-resolution-drawer"]);

  // The draft and server bodies really win the hit test at their own centers.
  const draftPre = `${DRAWER} [data-testid="conflict-comparison-grid"] section:nth-of-type(1) pre`;
  const serverPre = `${DRAWER} [data-testid="conflict-comparison-grid"] section:nth-of-type(2) pre`;
  expect(await centerIsInsideDrawer(page, draftPre)).toBe(true);
  expect(await centerIsInsideDrawer(page, serverPre)).toBe(true);

  // Readable identity: shared title + a space label, never a raw `doc_*` primary label.
  const identity = page.getByTestId("conflict-document-identity");
  await expect(page.getByTestId("conflict-document-title")).toHaveText(sharedTitle);
  await expect(identity).not.toContainText("doc_");
  expect((await page.getByTestId("conflict-document-space").innerText()).trim().length).toBeGreaterThan(0);

  const drawerText = await page.locator(DRAWER).innerText();
  expect(drawerText).not.toContain("duplicateOf");
  expect(await page.getByTestId("conflict-technical-details").evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
}

test.describe("P1-14 conflict overlay layering, focus cycling & readable identity", () => {
  test("375px and desktop keep a single active layer, visible draft/server正文, trapped Tab and Esc focus return", async ({
    page,
    context,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("p114");
    const sharedTitle = `Weekly Review ${suffix}`;
    const spaceARes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      { data: { name: `Research Lab ${suffix}`, icon: "book" } },
    );
    const spaceBRes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      { data: { name: `Field Notes ${suffix}`, icon: "book" } },
    );
    expect(spaceARes.status).toBe(201);
    expect(spaceBRes.status).toBe(201);
    seeder.trackSpace(spaceARes.body.space.id);
    seeder.trackSpace(spaceBRes.body.space.id);

    const seeds: ConflictSeed[] = [];
    for (const [index, space] of [spaceARes.body.space, spaceBRes.body.space].entries()) {
      const doc = await seeder.createDocument({
        spaceId: space.id,
        kind: "article",
        title: sharedTitle,
        contentMarkdown: `# ${sharedTitle}\n\n${BASELINE_LINE}\n\nsecond stable paragraph`,
      });
      seeds.push({ documentId: doc.id, title: sharedTitle, marker: `${suffix}-doc${index}` });
    }

    await page.setViewportSize({ width: 375, height: 812 });
    for (const seed of seeds) {
      await seedBrowserConflict(page, context, request, seed);
    }

    await openConflictLayerFromPill(page);
    await assertSingleLayerWithReadableIdentity(page, sharedTitle);

    // Same title in two spaces must stay distinguishable while paging conflicts.
    const spaceLabels = new Set<string>();
    spaceLabels.add((await page.getByTestId("conflict-document-space").innerText()).trim());
    await page.getByRole("button", { name: /下一条冲突|Next conflict/ }).click();
    await expect(page.getByTestId("conflict-document-title")).toHaveText(sharedTitle);
    spaceLabels.add((await page.getByTestId("conflict-document-space").innerText()).trim());
    expect(spaceLabels.size).toBe(2);

    await assertFocusTrapCycles(page, 12);

    // Esc closes only the conflict layer and returns focus to the sync pill trigger.
    await page.keyboard.press("Escape");
    await expect(page.locator(DRAWER)).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? ""))
      .toBe("sync-status-pill");
    await expect(page.locator(POPOVER)).toBeHidden();

    // Same contract at desktop width.
    await page.setViewportSize({ width: 1440, height: 900 });
    await openConflictLayerFromPill(page);
    await assertSingleLayerWithReadableIdentity(page, sharedTitle);
    await assertFocusTrapCycles(page, 8);
    await page.keyboard.press("Escape");
    await expect(page.locator(DRAWER)).toBeHidden();
    await expect(page.locator(POPOVER)).toBeHidden();
  });
});
