import {
  E2E_FIXTURE_URL,
  expect,
  test,
  uniqueSuffix,
} from "./fixtures.ts";

test.describe("Inbox Triage & URL Clipper Ingest", () => {
  test("Two-pane Inbox j/k triage, QuickCapture URL ingest via mock server, and archive/undo", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("inb");
    const clipOneTitle = `Inbox条目一-${suffix}`;
    const clipTwoTitle = `Inbox条目二-${suffix}`;

    await seeder.createDocument({
      spaceId: "spc_inbox",
      kind: "clip",
      title: clipOneTitle,
      contentMarkdown: `# ${clipOneTitle}\n\n第一条剪藏正文用于 j/k 游标切换。`,
      tags: ["triage"],
      sourceUrl: "https://example.org/one",
    });

    await seeder.createDocument({
      spaceId: "spc_inbox",
      kind: "clip",
      title: clipTwoTitle,
      contentMarkdown: `# ${clipTwoTitle}\n\n第二条剪藏正文用于归档与撤销验证。`,
      tags: ["triage"],
      sourceUrl: "https://example.org/two",
    });

    await page.goto("/inbox?tab=clips");
    await expect(page.getByRole("heading", { name: "收件箱", exact: true })).toBeVisible();

    const btnOne = page.locator("button", { hasText: clipOneTitle }).first();
    const btnTwo = page.locator("button", { hasText: clipTwoTitle }).first();
    await expect(btnOne).toBeVisible();
    await expect(btnTwo).toBeVisible();

    // Ensure item 2 (newer) starts active or navigate via j/k
    await btnTwo.click();
    await expect(btnTwo).toHaveAttribute("data-active", "true");
    await expect(page.locator(".inkade-prose")).toContainText("第二条剪藏正文用于归档与撤销验证");

    // Press j to move down to item 1, k to move back up to item 2
    await page.keyboard.press("j");
    await expect(btnOne).toHaveAttribute("data-active", "true");
    await expect(page.locator(".inkade-prose")).toContainText("第一条剪藏正文用于 j/k 游标切换");

    await page.keyboard.press("k");
    await expect(btnTwo).toHaveAttribute("data-active", "true");

    // Count any fixture clips already present from earlier specs so assertions are order-independent
    const clipCards = page.locator("button", { hasText: "Playwright Mock Fixture Article" });
    const preClipCount = await clipCards.count();

    // Test QuickCapture URL ingest against local ephemeral mock HTTP fixture server
    // (Unified creation composer `C`: Inbox no longer renders a duplicate `+ 新增快记` button)
    await page.locator('[data-testid="sidebar-unified-create-btn"]').click();
    await expect(page.getByTestId("quick-capture-dialog")).toBeVisible();
    await expect(page.getByTestId("quick-capture-destination")).toBeVisible();

    await page.getByTestId("quick-capture-more-props-toggle").click();
    await page.getByRole("button", { name: "添加链接" }).click();
    await page.getByPlaceholder("https://...").fill(E2E_FIXTURE_URL);
    await expect(page.getByText("检测到网页链接")).toBeVisible();
    await expect(
      page.locator('[data-testid="quick-capture-dialog"]').getByText("e2e-fixture.inkade.test", {
        exact: true,
      }),
    ).toBeVisible();

    await page.getByRole("button", { name: /抓取并清洗正文 Markdown/ }).click();
    await expect(page.getByText("已清洗并保存网页剪藏")).toBeVisible();
    await page.getByRole("button", { name: "打开文章" }).click();

    await expect(page).toHaveURL(/\/docs\/doc_/);
    const ingestedId = new URL(page.url()).pathname.replace("/docs/", "").split("?")[0] ?? "";
    if (ingestedId.startsWith("doc_")) {
      seeder.trackDocument(ingestedId);
    }
    await expect(page.getByRole("heading", { name: "Playwright Mock Fixture Article" })).toBeVisible();
    await expect(page.locator(".inkade-prose")).toContainText(
      "deterministic local fixture article",
    );

    // Return to /inbox?tab=clips and test Archive + Undo
    await page.goto("/inbox?tab=clips");
    await expect(clipCards).toHaveCount(preClipCount + 1);
    const ingestedCard = clipCards.first();
    await expect(ingestedCard).toBeVisible();
    await ingestedCard.click();
    await expect(ingestedCard).toHaveAttribute("data-active", "true");

    await page.keyboard.press("e");
    await expect(clipCards).toHaveCount(preClipCount);
    await expect(page.getByText("已归档出收件箱")).toBeVisible();
    await expect(page.getByRole("button", { name: "留一句备忘" })).toBeVisible();

    // Verify in-place archive kept original spaceId (no implicit move to spc_research).
    // The Inbox archive is local-first (queued in the outbox), so poll until the push lands on the server.
    if (ingestedId.startsWith("doc_")) {
      await expect
        .poll(async () => {
          const archivedDocRes = await page.request.get(`/api/v1/documents/${ingestedId}`);
          if (archivedDocRes.status() !== 200) return null;
          const archivedDoc = (await archivedDocRes.json()) as {
            document?: { spaceId?: string; triage?: { archived?: boolean } };
            spaceId?: string;
            triage?: { archived?: boolean };
          };
          const record = archivedDoc.document ?? archivedDoc;
          return { spaceId: record.spaceId, archived: record.triage?.archived ?? false };
        })
        .toEqual({ spaceId: "spc_inbox", archived: true });
    }

    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(clipCards).toHaveCount(preClipCount + 1);

    if (ingestedId.startsWith("doc_")) {
      await expect
        .poll(async () => {
          const restoredRes = await page.request.get(`/api/v1/documents/${ingestedId}`);
          if (restoredRes.status() !== 200) return null;
          const restoredDoc = (await restoredRes.json()) as {
            document?: { triage?: { archived?: boolean } };
            triage?: { archived?: boolean };
          };
          const record = restoredDoc.document ?? restoredDoc;
          return record.triage?.archived ?? false;
        })
        .toBe(false);
    }

    // Reversible 14-day stale filter must perform zero writes when toggled on/off
    const staleToggle = page.getByTestId("inbox-stale-14d-toggle");
    await expect(staleToggle).toBeVisible();
    await staleToggle.click();
    await expect(staleToggle).toHaveAttribute("aria-pressed", "true");
    await staleToggle.click();
    await expect(staleToggle).toHaveAttribute("aria-pressed", "false");
    await expect(clipCards).toHaveCount(preClipCount + 1);
  });
});
