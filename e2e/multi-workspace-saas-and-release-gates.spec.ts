import type { Page } from "@playwright/test";
import {
  apiJson,
  expect,
  MOD_KEY,
  resetClientAppearanceAndLocale,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { openCommandPalette, waitForTwoFrames } from "./helpers/ui.ts";
import { type RunningWorkerServer, startE2eWorkerServer } from "./worker-server.ts";

interface WhoamiPayload {
  readonly userId?: string;
  readonly workspaceId: string;
  readonly workspaceRole?: string;
  readonly principalKind: string;
  readonly workspaces?: ReadonlyArray<{
    readonly workspaceId: string;
    readonly name: string;
    readonly role: string;
  }>;
}

async function startBetterAuthSaasServer(): Promise<RunningWorkerServer> {
  return startE2eWorkerServer({
    ignoreExternalBaseUrl: true,
    env: {
      INKADE_LOCAL_AUTO_AUTH: "false",
      INKADE_ALLOW_SIGNUP: "true",
    },
  });
}

async function completeFirstRunOwnerSetup(
  page: Page,
  credentials: { readonly name: string; readonly email: string; readonly password: string },
): Promise<void> {
  await page.goto("/daily", { waitUntil: "domcontentloaded" });
  const submitButton = page.getByRole("button", {
    name: /创建工作区并进入|Create Workspace & Enter/i,
  });
  await expect(submitButton).toBeVisible({ timeout: 15_000 });

  await page.locator('input[name="name"]').fill(credentials.name);
  await page.locator('input[name="email"]').fill(credentials.email);
  await page.locator('input[name="password"]').fill(credentials.password);

  const setupResponsePromise = page.waitForResponse(
    (res) =>
      res.url().includes("/api/v1/bootstrap/setup") && res.request().method() === "POST",
  );
  await submitButton.click();
  const setupRes = await setupResponsePromise;
  expect(setupRes.status()).toBe(201);

  await expect(
    page.getByRole("button", { name: /工作区菜单|Workspace menu/i }).first(),
  ).toBeVisible({ timeout: 15_000 });
}

async function signUpThroughSignInView(
  page: Page,
  credentials: { readonly name: string; readonly email: string; readonly password: string },
): Promise<void> {
  await page.goto("/daily", { waitUntil: "domcontentloaded" });
  const signUpTab = page.getByRole("tab", { name: /注册|Sign up/i });
  await expect(signUpTab).toBeVisible({ timeout: 15_000 });
  await signUpTab.click();

  const activePanel = page.getByRole("tabpanel", { name: /注册|Sign up/i });
  await expect(activePanel.locator('input[name="name"]')).toBeVisible();
  await activePanel.locator('input[name="name"]').fill(credentials.name);
  await activePanel.locator('input[name="email"]').fill(credentials.email);
  await activePanel.locator('input[name="password"]').fill(credentials.password);

  const signUpResponsePromise = page.waitForResponse(
    (res) =>
      res.url().includes("/api/auth/sign-up/email") && res.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: /创建账号并登录|Create account & Sign in/i })
    .click();
  const signUpRes = await signUpResponsePromise;
  expect(signUpRes.status()).toBe(200);

  await expect(
    page.getByRole("button", { name: /工作区菜单|Workspace menu/i }).first(),
  ).toBeVisible({ timeout: 15_000 });
}

function assertNoInlineExecutableScripts(html: string): void {
  expect(html).not.toContain("window.__INKADE_BASE_PATH__");
  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null = scriptRegex.exec(html);
  while (match !== null) {
    const attrs = match[1] ?? "";
    const body = (match[2] ?? "").trim();
    expect(
      /\bsrc\s*=/i.test(attrs),
      `Expected every <script> tag in SPA HTML to load via external src, found inline tag: ${match[0]}`,
    ).toBe(true);
    expect(body, `Expected zero inline script body in SPA HTML, found: ${match[0]}`).toBe("");
    match = scriptRegex.exec(html);
  }
}

test.describe("Multi-Workspace SaaS, Security Headers, SSR OG Meta & Account Security E2E Gates", () => {
  test("1. Multi-tenant isolation, invitation acceptance & sidebar WorkspaceSwitcher", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const server = await startBetterAuthSaasServer();
    const suffix = uniqueSuffix("saas-e2e");
    const secretTitle = "Tenant A Secret Doc";
    const secretCanary = `TENANT_A_CANARY_${suffix}`;

    const ctxA = await browser.newContext({
      baseURL: server.baseUrl,
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      viewport: { width: 1360, height: 860 },
      serviceWorkers: "block",
    });
    const ctxB = await browser.newContext({
      baseURL: server.baseUrl,
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      viewport: { width: 1360, height: 860 },
      serviceWorkers: "block",
    });

    try {
      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();
      await resetClientAppearanceAndLocale(pageA);
      await resetClientAppearanceAndLocale(pageB);

      // User A completes first-run owner setup and automatically claims ws_default
      await completeFirstRunOwnerSetup(pageA, {
        name: "Alice Owner",
        email: `alice-${suffix}@example.com`,
        password: "AlicePassword123!",
      });

      const whoamiARes = await ctxA.request.get(`${server.baseUrl}/api/v1/whoami`);
      expect(whoamiARes.status()).toBe(200);
      const whoamiA = (await whoamiARes.json()) as WhoamiPayload;
      expect(whoamiA.workspaceId).toBe("ws_default");
      expect(whoamiA.workspaceRole).toBe("owner");
      const workspaceAId = whoamiA.workspaceId;

      // User A creates exclusive private document in Workspace A
      const createDocRes = await ctxA.request.post(`${server.baseUrl}/api/v1/documents`, {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: secretTitle,
          contentMarkdown: `# ${secretTitle}\n\nConfidential body ${secretCanary}.`,
        },
      });
      expect(createDocRes.status()).toBe(201);

      await pageA.goto("/library", { waitUntil: "domcontentloaded" });
      await expect(pageA.getByText(secretTitle).first()).toBeVisible({ timeout: 15_000 });

      // User B registers in an isolated BrowserContext -> gets independent personal workspace
      await signUpThroughSignInView(pageB, {
        name: "Bob Tenant",
        email: `bob-${suffix}@example.com`,
        password: "BobPassword123!",
      });

      const whoamiBRes = await ctxB.request.get(`${server.baseUrl}/api/v1/whoami`);
      expect(whoamiBRes.status()).toBe(200);
      const whoamiB = (await whoamiBRes.json()) as WhoamiPayload;
      expect(whoamiB.workspaceId.startsWith("ws_")).toBe(true);
      expect(whoamiB.workspaceId).not.toBe(workspaceAId);
      expect(whoamiB.workspaceRole).toBe("owner");
      const workspaceBId = whoamiB.workspaceId;

      // User B cannot see User A's document in Library UI
      const bobDocsLoad = pageB.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/documents") &&
          res.request().method() === "GET" &&
          res.status() === 200,
      );
      await pageB.goto("/library", { waitUntil: "domcontentloaded" });
      await bobDocsLoad;
      await expect(pageB.locator("[data-skin] main").first()).toBeVisible();
      await expect(pageB.getByText(secretTitle)).toHaveCount(0);

      // User B cannot see User A's document via Search API or Command Palette UI
      const bobSearchRes = await ctxB.request.get(
        `${server.baseUrl}/api/v1/search?q=${encodeURIComponent(secretTitle)}`,
      );
      expect(bobSearchRes.status()).toBe(200);
      const bobSearchBody = (await bobSearchRes.json()) as { readonly hits: readonly unknown[] };
      expect(bobSearchBody.hits).toHaveLength(0);

      const palette = await openCommandPalette(pageB, MOD_KEY);
      const paletteInput = palette.locator("input").first();
      await expect(paletteInput).toBeVisible();
      await paletteInput.fill(secretTitle);
      await waitForTwoFrames(pageB);
      // Client-side quick-create fallback echoes the typed query; assert zero document hit or snippet leakage.
      await expect(
        palette
          .getByRole("option")
          .filter({ hasText: secretTitle })
          .filter({ hasNotText: /新建文章|Create article/i }),
      ).toHaveCount(0);
      await expect(palette.getByText(secretCanary)).toHaveCount(0);
      await pageB.keyboard.press("Escape");
      await expect(palette).toBeHidden();

      // Direct cross-tenant header probe MUST fail closed with 403
      const crossTenantRes = await ctxB.request.get(`${server.baseUrl}/api/v1/documents`, {
        headers: { "X-Inkade-Workspace": workspaceAId },
      });
      expect(crossTenantRes.status()).toBe(403);

      // User A navigates to Workspace governance settings and issues an editor invite link
      await pageA.goto("/settings/workspace", { waitUntil: "domcontentloaded" });
      const teamDisclosure = pageA.locator('[data-setting-id="workspace-team-disclosure"]');
      const teamToggle = teamDisclosure.locator("button[aria-expanded]").first();
      await expect(teamToggle).toBeVisible({ timeout: 15_000 });
      if ((await teamToggle.getAttribute("aria-expanded")) !== "true") {
        await teamToggle.click();
        await expect(teamToggle).toHaveAttribute("aria-expanded", "true");
      }
      const createInviteBtn = pageA.getByRole("button", {
        name: /生成邀请链接|Create invite link/i,
      });
      await expect(createInviteBtn).toBeVisible({ timeout: 15_000 });

      const inviteCreatePromise = pageA.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/workspaces/${workspaceAId}/invitations`) &&
          res.request().method() === "POST",
      );
      await createInviteBtn.click();
      const inviteCreateRes = await inviteCreatePromise;
      expect(inviteCreateRes.status()).toBe(201);

      const inviteLinkCode = pageA.getByTestId("workspace-latest-invite-link").locator("code");
      await expect(inviteLinkCode).toBeVisible();
      const inviteUrl = (await inviteLinkCode.innerText()).trim();
      expect(inviteUrl).toContain("/invite/");
      const invitePath = new URL(inviteUrl).pathname;

      // User B visits /invite/<token> in real browser, sees preview, and joins Workspace A
      await pageB.goto(invitePath, { waitUntil: "domcontentloaded" });
      await expect(pageB.getByTestId("invite-accept-page")).toBeVisible({ timeout: 15_000 });
      const acceptButton = pageB.getByTestId("invite-accept-submit");
      await expect(acceptButton).toBeVisible();

      const acceptResPromise = pageB.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/invitations/") &&
          res.url().endsWith("/accept") &&
          res.request().method() === "POST",
      );
      await acceptButton.click();
      const acceptRes = await acceptResPromise;
      expect(acceptRes.status()).toBe(200);

      await expect(pageB).toHaveURL(/\/daily/, { timeout: 15_000 });

      // Navigate to /library -> currently inside invited Workspace A, so secret doc is visible
      await pageB.goto("/library", { waitUntil: "domcontentloaded" });
      await expect(pageB.getByText(secretTitle).first()).toBeVisible({ timeout: 15_000 });

      // Open sidebar WorkspaceSwitcher and toggle Personal Workspace B <-> Invited Workspace A
      const workspaceMenuTrigger = pageB
        .getByRole("button", { name: /工作区菜单|Workspace menu/i })
        .first();
      await expect(workspaceMenuTrigger).toBeVisible();
      await workspaceMenuTrigger.click();

      const itemPersonalB = pageB.getByTestId(`workspace-switcher-item-${workspaceBId}`);
      const itemInvitedA = pageB.getByTestId(`workspace-switcher-item-${workspaceAId}`);
      await expect(itemPersonalB).toBeVisible({ timeout: 10_000 });
      await expect(itemInvitedA).toBeVisible({ timeout: 10_000 });

      // Switch to Personal Workspace B -> Workspace A secret doc disappears immediately
      const switchToBDocsPromise = pageB.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/documents") &&
          res.request().method() === "GET" &&
          res.status() === 200,
      );
      await itemPersonalB.click();
      await switchToBDocsPromise;
      await expect(pageB.getByText(secretTitle)).toHaveCount(0);

      // Switch back to Invited Workspace A -> Workspace A secret doc appears immediately
      await workspaceMenuTrigger.click();
      await expect(itemInvitedA).toBeVisible({ timeout: 10_000 });
      const switchToADocsPromise = pageB.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/documents") &&
          res.request().method() === "GET" &&
          res.status() === 200,
      );
      await itemInvitedA.click();
      await switchToADocsPromise;
      await expect(pageB.getByText(secretTitle).first()).toBeVisible({ timeout: 15_000 });
    } finally {
      await ctxA.close();
      await ctxB.close();
      await server.stop();
    }
  });

  test("2. Production security headers, zero inline CSP script, public SSR OG meta, bilingual 404 & dynamic document.title", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("sec-seo");

    // Verify default security headers & zero-inline-script SPA HTML on main route and API
    const spaRes = await request.get("/daily");
    expect(spaRes.status()).toBe(200);
    expect(spaRes.headers()["content-security-policy"]).toBe("frame-ancestors 'self'");
    expect(spaRes.headers()["x-frame-options"]).toBe("SAMEORIGIN");
    const spaHtml = await spaRes.text();
    assertNoInlineExecutableScripts(spaHtml);
    expect(spaHtml).toContain('<meta name="inkade-base-path"');

    const apiHealthRes = await request.get("/api/v1/health");
    expect(apiHealthRes.status()).toBe(200);
    expect(apiHealthRes.headers()["content-security-policy"]).toBe("frame-ancestors 'self'");
    expect(apiHealthRes.headers()["x-frame-options"]).toBe("SAMEORIGIN");

    const apiDocsRes = await request.get("/api/v1/documents");
    expect(apiDocsRes.status()).toBe(200);
    expect(apiDocsRes.headers()["content-security-policy"]).toBe("frame-ancestors 'self'");
    expect(apiDocsRes.headers()["x-frame-options"]).toBe("SAMEORIGIN");

    // Create a document with HTML/XSS characters and publish a public share link
    const rawShareTitle = `OG Gate <script>alert("xss")</script> & "Release" ${suffix}`;
    const escapedShareTitle =
      `OG Gate &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &quot;Release&quot; ${suffix}`;
    const sharedDoc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: rawShareTitle,
      contentMarkdown: `# ${rawShareTitle}\n\nPublic SSR summary with <b>escaped</b> text.`,
    });

    const shareRes = await apiJson<{
      readonly shareLink?: { readonly id: string; readonly token: string };
    }>(request, "POST", "/api/v1/share-links", {
      data: { documentId: sharedDoc.id },
    });
    expect(shareRes.status).toBe(201);
    const shareLink = shareRes.body.shareLink;
    expect(shareLink?.token).toBeTruthy();
    if (shareLink?.id) {
      seeder.trackShare(shareLink.id);
    }

    const shareHtmlRes = await request.get(`/share/${shareLink!.token}`);
    expect(shareHtmlRes.status()).toBe(200);
    expect(shareHtmlRes.headers()["content-security-policy"]).toBe("frame-ancestors 'self'");
    expect(shareHtmlRes.headers()["x-frame-options"]).toBe("SAMEORIGIN");
    const shareHtml = await shareHtmlRes.text();
    assertNoInlineExecutableScripts(shareHtml);
    expect(shareHtml).toContain(`<title>${escapedShareTitle} — Inkade</title>`);
    expect(shareHtml).toContain(
      `<meta property="og:title" content="${escapedShareTitle} — Inkade" />`,
    );
    expect(shareHtml).toContain('<meta name="twitter:card" content="summary" />');
    expect(shareHtml).not.toContain('<script>alert("xss")</script>');

    // Create a plain document to verify dynamic document.title sync across routes
    const titleSyncDocName = `TitleSyncDoc-${suffix}`;
    const titleSyncDoc = await seeder.createDocument({
      spaceId: "spc_research",
      kind: "article",
      title: titleSyncDocName,
      contentMarkdown: `# ${titleSyncDocName}\n\nDynamic title verification document.`,
    });

    // Bilingual NotFoundPage on unknown route (zh-CN + en-US, never bare "Not Found")
    await page.goto("/this-route-does-not-exist-404", { waitUntil: "domcontentloaded" });
    const notFound = page.getByTestId("not-found-page");
    await expect(notFound).toBeVisible({ timeout: 15_000 });
    await expect(notFound.getByRole("heading", { name: "页面未找到" })).toBeVisible();
    await expect(notFound.getByRole("button", { name: "返回今日大纲" })).toBeVisible();
    await expect(notFound.getByRole("button", { name: "前往资料库" })).toBeVisible();
    await expect(page).toHaveTitle(/页面未找到\s*·\s*Inkade/);

    // Switch locale to en-US and verify English localized 404 copy & return entries
    await page.evaluate(() => {
      window.localStorage.setItem("inkade:locale", "en-US");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(notFound).toBeVisible({ timeout: 15_000 });
    await expect(notFound.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(notFound.getByRole("button", { name: "Back to Today" })).toBeVisible();
    await expect(notFound.getByRole("button", { name: "Go to Library" })).toBeVisible();
    await expect(page).toHaveTitle(/Page not found\s*·\s*Inkade/);

    // Return entry navigates cleanly into Library; restore zh-CN and verify dynamic document.title
    await page.evaluate(() => {
      window.localStorage.setItem("inkade:locale", "zh-CN");
    });
    await notFound.getByRole("button", { name: "Go to Library" }).click();
    await expect(page).toHaveURL(/\/library/);

    await page.goto("/daily", { waitUntil: "domcontentloaded" });
    await expect(page.locator("[data-skin] main").first()).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveTitle(/今日|日记|Daily/);
    await expect(page).toHaveTitle(/Inkade/);

    await page.goto("/library", { waitUntil: "domcontentloaded" });
    await expect(page.locator("[data-skin] main").first()).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveTitle(/资料库\s*·\s*Inkade/);

    await page.goto("/tasks", { waitUntil: "domcontentloaded" });
    await expect(page.locator("[data-skin] main").first()).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveTitle(/待办|任务|Tasks/);

    await page.goto("/settings/workspace", { waitUntil: "domcontentloaded" });
    await expect(page.locator("[data-skin] main").first()).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveTitle(/工作区|Workspace/);

    await page.goto(`/docs/${titleSyncDoc.id}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("document-inline-title")).toContainText(titleSyncDocName, {
      timeout: 15_000,
    });
    await expect(page).toHaveTitle(new RegExp(`${titleSyncDocName}\\s*·\\s*Inkade`));
  });

  test("3. Account password change & active sessions visibility", async ({ browser }) => {
    test.setTimeout(90_000);
    const server = await startBetterAuthSaasServer();
    const suffix = uniqueSuffix("acct-sec");
    const email = `alice-sec-${suffix}@example.com`;
    const oldPassword = "OldPassword123!";
    const newPassword = "NewPassword456!";

    const ctxA = await browser.newContext({
      baseURL: server.baseUrl,
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      viewport: { width: 1360, height: 860 },
      serviceWorkers: "block",
    });
    const ctxLogin = await browser.newContext({
      baseURL: server.baseUrl,
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      viewport: { width: 1360, height: 860 },
      serviceWorkers: "block",
    });

    try {
      const pageA = await ctxA.newPage();
      await resetClientAppearanceAndLocale(pageA);

      await completeFirstRunOwnerSetup(pageA, {
        name: "Alice Security",
        email,
        password: oldPassword,
      });

      // Navigate to Account Security settings and verify active sessions list
      await pageA.goto("/settings/account", { waitUntil: "domcontentloaded" });
      await expect(pageA.getByText(/活跃登录会话|Active Sessions/i).first()).toBeVisible({
        timeout: 15_000,
      });
      await expect(pageA.getByText(/当前会话|Current session/i).first()).toBeVisible({
        timeout: 15_000,
      });

      // Rotate password via AccountChangePasswordCard
      const currentPwInput = pageA.getByLabel(/^(?:当前密码|Current password)$/);
      const newPwInput = pageA.getByLabel(/^(?:新密码|New password)/);
      const confirmPwInput = pageA.getByLabel(/^(?:确认新密码|Confirm new password)$/);
      await expect(currentPwInput).toBeVisible();

      await currentPwInput.fill(oldPassword);
      await newPwInput.fill(newPassword);
      await confirmPwInput.fill(newPassword);

      const changePwPromise = pageA.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/account/change-password") &&
          res.request().method() === "POST",
      );
      await pageA.getByRole("button", { name: /更新密码|Update password/i }).click();
      const changePwRes = await changePwPromise;
      expect(changePwRes.status()).toBe(200);
      await expect(currentPwInput).toHaveValue("");

      // Verify in a fresh browser session: old password rejected, new password succeeds
      const pageLogin = await ctxLogin.newPage();
      await resetClientAppearanceAndLocale(pageLogin);
      await pageLogin.goto("/daily", { waitUntil: "domcontentloaded" });

      const signInPanel = pageLogin.getByRole("tabpanel", { name: /登录|Sign in/i });
      const emailInput = signInPanel.locator('input[name="email"]');
      const passwordInput = signInPanel.locator('input[name="password"]');
      const signInSubmit = pageLogin.getByRole("button", { name: /^(?:登录|Sign in)$/i });
      await expect(emailInput).toBeVisible({ timeout: 15_000 });

      // Attempt login with old password -> rejected with 401
      await emailInput.fill(email);
      await passwordInput.fill(oldPassword);
      const failedSignInPromise = pageLogin.waitForResponse(
        (res) =>
          res.url().includes("/api/auth/sign-in/email") && res.request().method() === "POST",
      );
      await signInSubmit.click();
      const failedSignInRes = await failedSignInPromise;
      expect(failedSignInRes.status()).toBe(401);
      await expect(signInSubmit).toBeVisible();

      // Login with new password -> succeeds and enters workspace
      await passwordInput.fill(newPassword);
      const successSignInPromise = pageLogin.waitForResponse(
        (res) =>
          res.url().includes("/api/auth/sign-in/email") && res.request().method() === "POST",
      );
      await signInSubmit.click();
      const successSignInRes = await successSignInPromise;
      expect(successSignInRes.status()).toBe(200);

      await expect(
        pageLogin.getByRole("button", { name: /工作区菜单|Workspace menu/i }).first(),
      ).toBeVisible({ timeout: 15_000 });
    } finally {
      await ctxA.close();
      await ctxLogin.close();
      await server.stop();
    }
  });
});
