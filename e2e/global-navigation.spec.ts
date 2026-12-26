import { apiJson, expect, MOD_KEY, test, uniqueSuffix } from "./fixtures.ts";
import { gotoAndWaitReady, waitForTwoFrames } from "./helpers/ui.ts";

interface CreatedProjectBody {
  readonly project: { readonly id: string; readonly name: string };
}

interface CreatedTaskBody {
  readonly task: { readonly id: string; readonly title: string };
}

test.describe("Unified Global Navigation E2E Regression Suite", () => {
  test("1. TopHeader Back/Forward controls, tooltips, and Mod+[/Mod+] shortcut yielding inside editors & inputs", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("nav-hist");
    const docATitle = `NavDocAlpha-${suffix}`;
    const docBTitle = `NavDocBeta-${suffix}`;

    const docA = await seeder.createDocument<{ id: string }>({
      spaceId: "spc_daily",
      kind: "article",
      title: docATitle,
      contentMarkdown: `# ${docATitle}\n\nAlpha content ${suffix}.`,
    });
    const docB = await seeder.createDocument<{ id: string }>({
      spaceId: "spc_daily",
      kind: "article",
      title: docBTitle,
      contentMarkdown: `# ${docBTitle}\n\nBeta body paragraph ${suffix}.`,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(page, "/library", page.getByTestId("library-header"));
    // Switch to Grid view (without split preview) so primary click opens Full Page
    await page.getByRole("button", { name: /卡片墙|Grid/ }).click();

    // Click Doc A in Library -> opens Full Page
    await page.getByText(docATitle, { exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`/docs/${docA.id}$`));
    await expect(page.getByTestId("document-inline-title")).toContainText(docATitle);

    const backBtn = page.getByTestId("topbar-history-back");
    const forwardBtn = page.getByTestId("topbar-history-forward");
    await expect(backBtn).toBeEnabled();
    await expect(forwardBtn).toBeDisabled();
    const backTooltip = await backBtn.getAttribute("aria-label");
    expect(backTooltip?.trim().length).toBeGreaterThan(0);

    // Navigate via Library -> Doc B so both docs live in in-app history
    await page.locator('a[href="/library"]').first().click();
    await expect(page).toHaveURL(/\/library/);
    await page.getByRole("button", { name: /卡片墙|Grid/ }).click();
    await page.getByText(docBTitle, { exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`/docs/${docB.id}$`));
    await expect(page.locator(".inkade-pm-article .ProseMirror, .ProseMirror").first()).toBeVisible();

    // Negative boundary: Mod+[ inside TipTap ProseMirror yields to editor without navigating away
    const prose = page.locator(".ProseMirror").first();
    await prose.click();
    await page.keyboard.press(`${MOD_KEY}+BracketLeft`);
    await waitForTwoFrames(page);
    await expect(page).toHaveURL(new RegExp(`/docs/${docB.id}$`));

    // Blur editable focus -> Mod+[ navigates Back to /library, Mod+] navigates Forward to Doc B
    await page.evaluate(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement) active.blur();
    });
    await page.locator('main, [data-testid="topbar-history-controls"], body').first().click({ position: { x: 8, y: 8 }, force: true });
    await page.keyboard.press(`${MOD_KEY}+BracketLeft`);
    await expect(page).toHaveURL(/\/library/);
    await expect(forwardBtn).toBeEnabled();

    await page.keyboard.press(`${MOD_KEY}+BracketRight`);
    await expect(page).toHaveURL(new RegExp(`/docs/${docB.id}$`));

    // Toolbar Back & Forward buttons step cleanly across history
    await backBtn.click();
    await expect(page).toHaveURL(/\/library/);
    await backBtn.click();
    await expect(page).toHaveURL(new RegExp(`/docs/${docA.id}$`));
    await expect(forwardBtn).toBeEnabled();
    await forwardBtn.click();
    await expect(page).toHaveURL(/\/library/);
  });

  test("2. Settings section switches use replace:true and return directly in 1 step to pre-Settings route", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(
      page,
      "/daily",
      page.locator(".inkade-pm-outliner .ProseMirror"),
    );

    // Enter Settings from /daily via sidebar trigger -> Workspace Settings link
    await page.getByTestId("sidebar-settings-trigger").click();
    const wsSettingsBtn = page.getByTestId("preferences-go-workspace-settings");
    await expect(wsSettingsBtn).toBeVisible();
    await wsSettingsBtn.click();
    await expect(page).toHaveURL(/\/settings\//);

    // Switch multiple Settings sections without accumulating history loops
    await page.locator('aside a[href="/settings/appearance"]').first().click();
    await expect(page).toHaveURL(/\/settings\/appearance/);
    await page.locator('aside a[href="/settings/account"]').first().click();
    await expect(page).toHaveURL(/\/settings\/account/);

    // Single-step Back button exits straight back to /daily
    await page.getByRole("button", { name: /返回工作区|Back to workspace/ }).first().click();
    await expect(page).toHaveURL(/\/daily/);

    // Esc shortcut from full-page Settings entered from /library also returns in 1 step
    await page.locator('a[href="/library"]').first().click();
    await expect(page).toHaveURL(/\/library/);
    await page.getByTestId("sidebar-settings-trigger").click();
    await page.getByTestId("preferences-go-workspace-settings").click();
    await expect(page).toHaveURL(/\/settings\//);
    await page.locator('aside a[href="/settings/integrations"]').first().click();
    await expect(page).toHaveURL(/\/settings\/integrations/);
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/library/);
  });

  test("3. URL SidePeek stack, malformed/missing recovery, and concurrent dirty main + peek draft isolation", async ({
    page,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix("nav-peek");
    const docMainTitle = `MainDraftDoc-${suffix}`;
    const docOneTitle = `PeekLayerOne-${suffix}`;
    const docTwoTitle = `PeekLayerTwo-${suffix}`;

    const docMain = await seeder.createDocument<{ id: string }>({
      spaceId: "spc_daily",
      kind: "article",
      title: docMainTitle,
      contentMarkdown: `# ${docMainTitle}\n\nMain workspace doc body ${suffix}.`,
    });
    const docOne = await seeder.createDocument<{ id: string }>({
      spaceId: "spc_daily",
      kind: "article",
      title: docOneTitle,
      contentMarkdown: `# ${docOneTitle}\n\nFirst peek body ${suffix}. Links [[${docMainTitle}]].`,
    });
    const docTwo = await seeder.createDocument<{ id: string }>({
      spaceId: "spc_daily",
      kind: "article",
      title: docTwoTitle,
      contentMarkdown: `# ${docTwoTitle}\n\nLinks back to [[${docOneTitle}]].`,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(page, "/library", page.getByTestId("library-header"));

    // Alt+Click DocOne opens URL-driven SidePeek without leaving /library
    await page.getByText(docOneTitle, { exact: true }).first().click({ modifiers: ["Alt"] });
    const drawer = page.getByTestId("side-peek-drawer");
    await expect(drawer).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/library\\?peek=doc%3A${docOne.id}|/library\\?peek=doc:${docOne.id}`));
    await expect(drawer).toContainText(docOneTitle);

    // Push layer 2 from inside SidePeek backlinks -> Back button pops back to layer 1 -> Escape closes drawer
    const relationsToggle = drawer.getByTestId("embedded-relations-toggle");
    if (
      (await relationsToggle.count()) > 0 &&
      (await relationsToggle.getAttribute("aria-expanded")) !== "true"
    ) {
      await relationsToggle.click();
    }
    const peekToggle = drawer.getByTestId("backlinks-side-peek-toggle");
    if ((await peekToggle.count()) > 0) {
      if ((await peekToggle.getAttribute("aria-pressed")) !== "true") {
        await peekToggle.click();
      }
      await drawer.getByText(docTwoTitle).first().click();
      await expect(page).toHaveURL(new RegExp(`peek=doc(?:%3A|:)${docTwo.id}`));
      await expect(drawer.getByTestId("side-peek-back-btn")).toBeVisible();
      await drawer.getByTestId("side-peek-back-btn").click();
      await expect(page).toHaveURL(new RegExp(`peek=doc(?:%3A|:)${docOne.id}`));
    }
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(page).not.toHaveURL(/peek=/);

    // Full-page expand transitions seamlessly to /docs/<docId>
    await page.getByText(docOneTitle, { exact: true }).first().click({ modifiers: ["Alt"] });
    await expect(drawer).toBeVisible();
    await drawer.getByTestId("side-peek-full-page-btn").click();
    await expect(page).toHaveURL(new RegExp(`/docs/${docOne.id}$`));

    // Malformed & missing ?peek= recovery keeps base route alive and strips peek
    await page.goto("/library?peek=bad-malformed", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("library-header")).toBeVisible();
    await expect(page.getByTestId("side-peek-invalid-card")).toBeVisible();
    await page.getByTestId("side-peek-dismiss-btn").click();
    await expect(page).not.toHaveURL(/peek=/);

    await page.goto("/library?peek=doc:doc_missing_nav_404", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("library-header")).toBeVisible();
    await expect(page.getByTestId("document-not-found-card")).toBeVisible();
    await page.getByTestId("side-peek-close-btn").click();
    await expect(page).not.toHaveURL(/peek=/);

    // Concurrent dirty main-doc & dirty peek-doc isolation
    let holdMainSave = true;
    await page.route(`**/api/v1/documents/${docMain.id}`, async (route) => {
      if (route.request().method() === "PATCH" && holdMainSave) {
        await route.abort("failed");
        return;
      }
      await route.continue();
    });
    await page.route(`**/api/v1/documents/${docOne.id}`, async (route) => {
      if (route.request().method() === "PATCH" && holdMainSave) {
        await route.abort("failed");
        return;
      }
      await route.continue();
    });

    await gotoAndWaitReady(
      page,
      `/docs/${docMain.id}`,
      page.locator(".ProseMirror").first(),
    );
    const mainProse = page.locator(".ProseMirror").first();
    await mainProse.click();
    await page.keyboard.insertText(` main-dirty-${suffix}`);

    // Open DocOne in SidePeek via Main's backlinks/relations panel without leaving Main
    const mainBacklinks = page.getByTestId("embedded-document-backlinks");
    await expect(mainBacklinks).toBeVisible();
    const mainRelationsToggle = mainBacklinks.getByTestId("embedded-relations-toggle");
    if (
      (await mainRelationsToggle.count()) > 0 &&
      (await mainRelationsToggle.getAttribute("aria-expanded")) !== "true"
    ) {
      await mainRelationsToggle.click();
    }
    const mainPeekToggle = mainBacklinks.getByTestId("backlinks-side-peek-toggle");
    if ((await mainPeekToggle.getAttribute("aria-pressed")) !== "true") {
      await mainPeekToggle.click();
    }
    await mainBacklinks.getByText(docOneTitle).first().click();
    await expect(drawer).toBeVisible();

    const peekProse = drawer.locator(".ProseMirror").first();
    await expect(peekProse).toBeVisible();
    await peekProse.click();
    await page.keyboard.insertText(` peek-dirty-${suffix}`);

    // Closing Peek arbitrates ONLY peek-doc blocker and keeps main-doc draft protection intact
    await drawer.getByTestId("side-peek-close-btn").click();
    const discardBtn = page.getByRole("button", { name: /放弃修改并离开|Discard/ });
    await expect(discardBtn).toBeVisible();
    await discardBtn.click();
    await expect(drawer).toBeHidden();

    // Navigating away from Main Doc still prompts unsaved-changes dialog for main-doc
    await page.locator('a[href="/library"]').first().click();
    await expect(discardBtn).toBeVisible();
    holdMainSave = false;
    await discardBtn.click();
    await expect(page).toHaveURL(/\/library/);
  });

  test("4. Table Space vs checkbox/Tasks Space isolation and /tasks vs /projects/$projectId tab search contracts", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("nav-tbl");
    const docTitle = `TableNavDoc-${suffix}`;
    const taskCheckTitle = `NavCheckSpaceTask-${suffix}`;
    const taskLinkedTitle = `NavLinkedDocTask-${suffix}`;
    const projectName = `NavProject-${suffix}`;

    const doc = await seeder.createDocument<{ id: string }>({
      spaceId: "spc_daily",
      kind: "article",
      title: docTitle,
      contentMarkdown: `# ${docTitle}\n\nLinked document from task.`,
    });
    const projectRes = await apiJson<CreatedProjectBody>(request, "POST", "/api/v1/projects", {
      data: { spaceId: "spc_daily", name: projectName, keyPrefix: "NAV", color: "indigo" },
    });
    expect(projectRes.status).toBe(201);
    const projectId = projectRes.body.project.id;
    seeder.trackProject(projectId);

    const checkTaskRes = await apiJson<CreatedTaskBody>(request, "POST", "/api/v1/tasks", {
      data: {
        spaceId: "spc_daily",
        projectId,
        title: taskCheckTitle,
        parseQuickSyntax: false,
      },
    });
    expect(checkTaskRes.status).toBe(201);
    const checkTaskId = checkTaskRes.body.task.id;
    seeder.trackTask(checkTaskId);

    const linkedTaskRes = await apiJson<CreatedTaskBody>(request, "POST", "/api/v1/tasks", {
      data: {
        spaceId: "spc_daily",
        projectId,
        title: taskLinkedTitle,
        descriptionMarkdown: `See [[${docTitle}]] for spec details.`,
        parseQuickSyntax: false,
      },
    });
    expect(linkedTaskRes.status).toBe(201);
    const linkedTaskId = linkedTaskRes.body.task.id;
    seeder.trackTask(linkedTaskId);

    const linkRes = await apiJson(request, "POST", "/api/v1/entity-links", {
      data: {
        srcType: "task",
        srcId: linkedTaskId,
        dstType: "document",
        dstId: doc.id,
        relationKind: "relates_to",
      },
    });
    expect([200, 201]).toContain(linkRes.status);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAndWaitReady(page, "/library", page.getByTestId("library-header"));

    // Switch Library to Table mode -> Space on checkbox toggles selection WITHOUT SidePeek; Space on row opens SidePeek
    await page.getByRole("button", { name: /^(?:属性表|Table)$/ }).click();
    const row = page.locator(`[data-testid="library-power-table"] tbody tr[data-doc-id="${doc.id}"]`);
    await expect(row).toBeVisible();

    const rowCheckbox = row.getByRole("checkbox");
    await rowCheckbox.focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("side-peek-drawer")).toBeHidden();

    await row.focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("side-peek-drawer")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("side-peek-drawer")).toBeHidden();

    // /tasks?tab=overview drops tab fail-closed on search validation while Space toggles completion & linked doc opens SidePeek
    await page.goto("/tasks?tab=overview");
    await expect(page.getByTestId("tasks-body-container")).toBeVisible();

    const checkTaskCard = page
      .locator('[data-slot="task-item-card"]')
      .filter({ hasText: taskCheckTitle })
      .first();
    await expect(checkTaskCard).toBeVisible();
    const toggleBtn = checkTaskCard.getByTestId("task-complete-toggle");
    await toggleBtn.focus();
    await page.keyboard.press("Space");
    await expect
      .poll(async () => {
        const res = await apiJson<{ readonly task: { readonly completedAt: string | null } }>(
          request,
          "GET",
          `/api/v1/tasks/${checkTaskId}`,
        );
        return res.body.task.completedAt !== null;
      })
      .toBe(true);
    await expect(page.getByTestId("side-peek-drawer")).toBeHidden();

    // Opening task drawer -> clicking linked doc opens SidePeek in-place without activating overview tab
    const linkedTaskCard = page
      .locator('[data-slot="task-item-card"]')
      .filter({ hasText: taskLinkedTitle })
      .first();
    await expect(linkedTaskCard).toBeVisible();
    await linkedTaskCard.getByTestId("task-card-title-text").click();
    const linkedDocBtn = page.getByTestId(`task-linked-doc-${doc.id}`);
    await expect(linkedDocBtn).toBeVisible();
    await linkedDocBtn.click();
    await expect(page.getByTestId("side-peek-drawer")).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/tasks\\?.*peek=doc(?:%3A|:)${doc.id}`));
    await expect(page.getByTestId("project-detail-tab-overview")).toHaveCount(0);

    // /projects/$projectId?tab=overview preserves tab=overview
    await page.goto(`/projects/${projectId}?tab=overview`);
    await expect(page.getByTestId("project-detail-view")).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}\\?tab=overview`));
    await expect(page.getByTestId("project-detail-tab-overview")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});
