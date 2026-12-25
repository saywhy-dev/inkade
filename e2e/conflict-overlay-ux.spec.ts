import type { APIRequestContext, BrowserContext, Page } from "@playwright/test";
import { apiJson, expect, MOD_KEY, test, uniqueSuffix } from "./fixtures.ts";
import {
  inspectSyncSqlite,
  waitForReplicaReady,
  waitForSwControl,
} from "./helpers/sqlite-diagnostics.ts";

const DRAWER = '[data-testid="conflict-resolution-dialog"]';
const POPOVER = '[data-testid="sync-status-popover"]';
const VISIBLE_LAYERS = `[data-testid="sync-status-popover"], [data-testid="conflict-resolution-dialog"]`;
const BASELINE_LINE = "alpha baseline paragraph for conflict layering";

interface ConflictSeed {
  readonly documentId: string;
  readonly title: string;
  readonly marker: string;
}

/**
 * Drives a genuine offline draft → server overwrite → reconnect push cycle so the browser's own
 * outbox owns the real conflict record (no synthetic SQLite injection).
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
      async () => {
        const snap = await inspectSyncSqlite(page);
        expect(JSON.stringify(snap)).not.toContain(seed.marker);
        return snap.outboxMutations.some(
          (row) =>
            row.entityId === seed.documentId &&
            (row.opKind === "prose.patch" || row.opKind === "object.upsert"),
        );
      },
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
        (await inspectSyncSqlite(page)).outboxMutations.some(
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
  expect(await visibleLayerIds(page)).toEqual(["conflict-resolution-dialog"]);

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

  test("5 offline archived clips with 1 remote conflict isolate the 4 healthy siblings and resolve the 1 conflict via unified dialog", async ({
    page,
    context,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("batch5conf");
    const spaceRes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      { data: { name: `Inbox Conflict ${suffix}`, icon: "book" } },
    );
    expect(spaceRes.status).toBe(201);
    const spaceId = spaceRes.body.space.id;
    seeder.trackSpace(spaceId);

    const clipDocs = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        seeder.createDocument({
          spaceId,
          kind: "clip",
          title: `Batch Conflict Clip ${idx} ${suffix}`,
          contentMarkdown: `# Clip ${idx}\n\nStable body ${suffix}`,
        }),
      ),
    );
    const conflictDoc = clipDocs[2]!;
    const batchDocIdSet = new Set(clipDocs.map((d) => d.id));

    await page.goto("/inbox", { waitUntil: "domcontentloaded" });
    await waitForSwControl(page);
    await waitForReplicaReady(page);
    await expect
      .poll(async () => (await inspectSyncSqlite(page)).replicaEntityCount, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(5);

    // Go offline before queuing batch archive on the 5 inbox clips
    await context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);

    // Meanwhile another client updates clip #3 remotely (v1 -> v2)
    const remoteTitle = `Remote Updated Clip ${suffix}`;
    const remotePatch = await apiJson<{
      readonly document: { readonly version: number; readonly title: string };
    }>(request, "PATCH", `/api/v1/documents/${conflictDoc.id}`, {
      data: { title: remoteTitle, expectedVersion: 1 },
    });
    expect(remotePatch.status).toBe(200);
    expect(remotePatch.body.document.version).toBe(2);

    await page.getByTestId("inbox-pill-tab-clips").click();
    const previewBtn = page.getByTestId("inbox-batch-archive-preview-btn");
    await expect(previewBtn).toContainText("(5)", { timeout: 15_000 });
    await previewBtn.click();
    const previewDialog = page.getByTestId("inbox-batch-preview-dialog");
    await expect(previewDialog).toBeVisible({ timeout: 10_000 });
    await page.getByTestId("inbox-batch-preview-confirm").click();
    await expect(previewDialog).toBeHidden({ timeout: 15_000 });

    await expect
      .poll(
        async () => {
          const snap = await inspectSyncSqlite(page);
          return snap.outboxMutations.filter((m) => batchDocIdSet.has(m.entityId)).length;
        },
        { timeout: 15_000 },
      )
      .toBe(5);

    const pushCountsByDocId = new Map<string, number>();
    await page.route("**/api/v1/sync/push", async (route) => {
      const postRaw = route.request().postData() ?? "{}";
      const parsed = JSON.parse(postRaw) as {
        readonly mutations?: ReadonlyArray<{
          readonly op?: { readonly entityId?: string };
        }>;
      };
      for (const mut of parsed.mutations ?? []) {
        const id = mut.op?.entityId;
        if (id && batchDocIdSet.has(id)) {
          pushCountsByDocId.set(id, (pushCountsByDocId.get(id) ?? 0) + 1);
        }
      }
      await route.continue();
    });

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    // Wait until the 4 healthy siblings commit cleanly and ONLY clip #3 enters unified conflict status
    await expect
      .poll(
        async () => {
          const snap = await inspectSyncSqlite(page);
          const relevant = snap.outboxMutations.filter((m) => batchDocIdSet.has(m.entityId));
          return {
            deadLetters: snap.deadLetterCount,
            count: relevant.length,
            entityId: relevant[0]?.entityId ?? null,
            status: relevant[0]?.status ?? null,
          };
        },
        { timeout: 20_000 },
      )
      .toEqual({
        deadLetters: 0,
        count: 1,
        entityId: conflictDoc.id,
        status: "conflict",
      });

    // Server verify: 4 siblings are archived while conflicted doc #3 was NEVER silently overwritten
    for (const [idx, doc] of clipDocs.entries()) {
      const fetched = await apiJson<{
        readonly document: {
          readonly title: string;
          readonly version: number;
          readonly triage?: { readonly archived?: boolean | undefined } | undefined;
        };
      }>(request, "GET", `/api/v1/documents/${doc.id}`);
      expect(fetched.status).toBe(200);
      if (idx === 2) {
        expect(fetched.body.document.title).toBe(remoteTitle);
        expect(fetched.body.document.version).toBe(2);
        expect(fetched.body.document.triage?.archived ?? false).toBe(false);
      } else {
        expect(fetched.body.document.triage?.archived).toBe(true);
        expect(fetched.body.document.version).toBe(2);
      }
    }

    // Open unified Conflict Resolution Dialog and resolve conflict via Keep Local
    await openConflictLayerFromPill(page);
    await expect(page.getByTestId("conflict-counter-badge")).toHaveText(/1\s*\/\s*1/);
    const drawer = page.locator(DRAWER);
    await expect(drawer).toContainText(remoteTitle);
    await expect(drawer.getByRole("button", { name: /手动合并|Manual merge/ })).toHaveCount(0);
    await expect(drawer.getByRole("button", { name: /另存为副本|Save as duplicate/ })).toHaveCount(0);

    await drawer.getByRole("button", { name: /保留本地|Keep local/ }).click();
    await expect(drawer).toContainText(/当前没有待处理的同步冲突|No pending sync conflicts/, {
      timeout: 15_000,
    });
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden({ timeout: 10_000 });

    await expect
      .poll(
        async () => {
          const snap = await inspectSyncSqlite(page);
          return {
            remaining: snap.outboxMutations.filter((m) => batchDocIdSet.has(m.entityId)).length,
            deadLetters: snap.deadLetterCount,
          };
        },
        { timeout: 20_000 },
      )
      .toEqual({ remaining: 0, deadLetters: 0 });

    const finalConflictDoc = await apiJson<{
      readonly document: {
        readonly title: string;
        readonly version: number;
        readonly triage?: { readonly archived?: boolean | undefined } | undefined;
      };
    }>(request, "GET", `/api/v1/documents/${conflictDoc.id}`);
    expect(finalConflictDoc.status).toBe(200);
    expect(finalConflictDoc.body.document.title).toBe(remoteTitle);
    expect(finalConflictDoc.body.document.version).toBe(3);
    expect(finalConflictDoc.body.document.triage?.archived).toBe(true);

    // Non-conflicting siblings committed in the original batch were never re-pushed during resolution
    for (const [idx, doc] of clipDocs.entries()) {
      expect(pushCountsByDocId.get(doc.id)).toBe(idx === 2 ? 2 : 1);
    }
    await page.unroute("**/api/v1/sync/push");
  });

  test("manual merge clears emergency draft and prevents reload resurrection (C-P0-03)", async ({
    page,
    context,
    request,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix("mm-draft");
    const title = `ManualMergeDraft ${suffix}`;
    const staleDraftMarker = `STALE-EMERGENCY-DRAFT-${suffix}`;
    const mergedMarker = `MANUAL-MERGED-FINAL-${suffix}`;
    const doc = await seeder.createDocument<{ readonly id: string }>({
      spaceId: "spc_research",
      kind: "article",
      title,
      contentMarkdown: `# ${title}\n\n${BASELINE_LINE}\n\nsecond stable paragraph`,
    });

    await seedBrowserConflict(page, context, request, {
      documentId: doc.id,
      title,
      marker: suffix,
    });

    // Trigger the REAL editor unload emergency-draft persistence path (pagehide) so localStorage
    // receives a genuine draft carrying the active workspace scope (@@ws=...) and session ownerKey.
    const editorBeforeMerge = page.locator(".ProseMirror[contenteditable='true']").first();
    await editorBeforeMerge.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(` ${staleDraftMarker}`);
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    });

    const readEmergencyDraftEntries = (targetDocId: string) =>
      page.evaluate((docId) => {
        const prefix = "inkade:doc-emergency-draft:v1:";
        const suffix = `:${docId}`;
        const matches: Array<{
          readonly key: string;
          readonly ownerKey: string | null;
          readonly contentMarkdown: string;
          readonly snapshotId: string | null;
        }> = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const key = window.localStorage.key(i);
          if (!key || !key.startsWith(prefix) || !key.endsWith(suffix)) continue;
          const raw = window.localStorage.getItem(key) ?? "";
          try {
            const parsed = JSON.parse(raw) as {
              readonly ownerKey?: unknown;
              readonly contentMarkdown?: unknown;
              readonly snapshotId?: unknown;
            };
            matches.push({
              key,
              ownerKey: typeof parsed.ownerKey === "string" ? parsed.ownerKey : null,
              contentMarkdown: typeof parsed.contentMarkdown === "string" ? parsed.contentMarkdown : "",
              snapshotId: typeof parsed.snapshotId === "string" ? parsed.snapshotId : null,
            });
          } catch {
            // Skip malformed test-unrelated entries.
          }
        }
        return matches;
      }, targetDocId);

    let emergencyDraftKey = "";
    await expect
      .poll(
        async () => {
          const entries = await readEmergencyDraftEntries(doc.id);
          const hit = entries.find((entry) => entry.contentMarkdown.includes(staleDraftMarker));
          if (hit) {
            emergencyDraftKey = hit.key;
            return {
              found: true,
              hasSnapshotId: Boolean(hit.snapshotId),
              hasDocId: hit.key.endsWith(`:${doc.id}`),
            };
          }
          return { found: false, hasSnapshotId: false, hasDocId: false };
        },
        { timeout: 10_000 },
      )
      .toEqual({ found: true, hasSnapshotId: true, hasDocId: true });

    expect(emergencyDraftKey).toContain(`:${doc.id}`);

    // Reload after pagehide so SyncEngine resumes cleanly while the genuine emergency draft remains
    // persisted in localStorage, mirroring a real tab crash/reopen before manual merge.
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForReplicaReady(page);
    await expect
      .poll(
        async () => (await readEmergencyDraftEntries(doc.id)).some((entry) => entry.key === emergencyDraftKey),
        { timeout: 10_000 },
      )
      .toBe(true);

    await openConflictLayerFromPill(page);
    const drawer = page.locator(DRAWER);
    await drawer.getByRole("button", { name: /手动合并|Manual merge/ }).click();
    const textarea = drawer.getByTestId("conflict-manual-textarea");
    await expect(textarea).toBeVisible();
    await textarea.fill(`# ${title}\n\n${mergedMarker}`);
    await drawer.getByRole("button", { name: /保存手动合并|Save manual merge/ }).click();

    await expect
      .poll(
        async () => {
          const snap = await inspectSyncSqlite(page);
          return snap.outboxMutations.filter((m) => m.entityId === doc.id).length;
        },
        { timeout: 20_000 },
      )
      .toBe(0);

    // Assert the genuine emergency draft key was explicitly deleted from localStorage.
    await expect
      .poll(
        async () =>
          page.evaluate((key) => window.localStorage.getItem(key), emergencyDraftKey),
        { timeout: 10_000 },
      )
      .toBeNull();
    expect(await readEmergencyDraftEntries(doc.id)).toEqual([]);

    // Immediately reload and verify stale emergency draft never resurrects over merged body.
    await page.reload({ waitUntil: "domcontentloaded" });
    const editorAfterReload = page.locator(".ProseMirror[contenteditable='true']").first();
    await expect(editorAfterReload).toContainText(mergedMarker, { timeout: 20_000 });
    await expect(editorAfterReload).not.toContainText(staleDraftMarker);

    const finalDoc = await apiJson<{ readonly document: { readonly contentMarkdown: string } }>(
      request,
      "GET",
      `/api/v1/documents/${doc.id}`,
    );
    expect(finalDoc.status).toBe(200);
    expect(finalDoc.body.document.contentMarkdown).toContain(mergedMarker);
    expect(finalDoc.body.document.contentMarkdown).not.toContain(staleDraftMarker);
  });
});
