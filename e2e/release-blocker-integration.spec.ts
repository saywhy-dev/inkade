import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import { apiJson, expect, resetClientAppearanceAndLocale, test, uniqueSuffix } from "./fixtures.ts";
import { waitForTwoFrames } from "./helpers/ui.ts";
import { startE2eWorkerServer } from "./worker-server.ts";

const MASTERED_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function tokenHashPrefix(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex").slice(0, 16);
}

async function readLocalStorageSnapshot(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const entries: Record<string, string> = {};
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key) continue;
      entries[key] = window.localStorage.getItem(key) ?? "";
    }
    return entries;
  });
}

async function seedAliceDraftsInBrowser(
  page: Page,
  params: {
    readonly scope: string;
    readonly ownerKey: string;
    readonly token: string;
    readonly suffix: string;
    readonly title: string;
  },
): Promise<void> {
  const { scope, ownerKey, token, suffix, title } = params;
  const now = new Date().toISOString();
  const draftKey = `draft_alice_${suffix}`;
  const conflictDocId = `doc_alice_conflict_${suffix}`;
  const serverDoc = {
    id: conflictDocId,
    workspaceId: "ws_default",
    spaceId: "spc_research",
    kind: "article",
    title,
    contentMarkdown: `Alice conflict server body ${suffix}`,
    tags: [],
    properties: null,
    version: 4,
    pinned: false,
    unreadAgentUpdate: false,
  };
  await page.evaluate(
    (input) => {
      const write = (key: string, value: unknown): void => {
        window.localStorage.setItem(key, JSON.stringify(value));
      };
      write(`inkade:new-doc-draft:v1:${input.scope}:${input.draftKey}`, {
        draftKey: input.draftKey,
        kind: "article",
        spaceId: "spc_research",
        title: input.title,
        contentMarkdown: `Alice local new-doc draft ${input.suffix}`,
        tags: [],
        properties: null,
        updatedAt: input.now,
        ownerKey: input.ownerKey,
      });
      window.localStorage.setItem(
        `inkade:new-doc-draft-active:v1:${input.scope}`,
        input.draftKey,
      );
      write(`inkade:doc-emergency-draft:v1:${input.scope}:${input.conflictDocId}`, {
        documentId: input.conflictDocId,
        baseVersion: 3,
        cleanMarkdown: "server baseline",
        contentMarkdown: `Alice emergency body ${input.suffix}`,
        updatedAt: input.now,
        ownerKey: input.ownerKey,
      });
      write(`inkade:doc-emergency-conflict:v1:${input.scope}:${input.conflictDocId}`, {
        documentId: input.conflictDocId,
        baseVersion: 3,
        serverDoc: input.serverDoc,
        updatedAt: input.now,
        ownerKey: input.ownerKey,
      });
      write(`inkade:offline-create-queue:v1:${input.scope}`, [
        {
          id: `offline_create_${input.draftKey}`,
          kind: "create_document",
          workspaceId: "ws_default",
          input: {
            spaceId: "spc_research",
            kind: "article",
            title: input.title,
            contentMarkdown: `Alice queued offline create ${input.suffix}`,
            tags: [],
          },
          idempotencyKey: `draft_${input.draftKey}`,
          queuedAt: input.now,
          attempts: 0,
          status: "pending",
          ownerScope: input.ownerKey,
        },
      ]);
      write("inkade:qc-cached-whoami:v1", {
        serverUrl: input.scope,
        tokenHash: input.tokenHash,
        whoami: {},
      });
    },
    {
      scope,
      ownerKey,
      tokenHash: tokenHashPrefix(token),
      suffix,
      title,
      now,
      draftKey,
      conflictDocId,
      serverDoc,
    },
  );
}

async function openQuickCaptureDraft(page: Page, title: string, body: string): Promise<void> {
  await page.keyboard.press("c");
  const dialog = page.getByTestId("quick-capture-dialog");
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  // /library defaults to note+inbox (title field hidden); switch destination to space first.
  await dialog.getByTestId("quick-capture-destination-picker").click();
  await page.getByTestId("quick-capture-dest-space").click();
  await dialog.getByTestId("quick-capture-title-input").fill(title);
  const bodyEditor = dialog.locator('[data-testid="quick-capture-composer"] .ProseMirror');
  await bodyEditor.click();
  await page.keyboard.insertText(body);
  await expect
    .poll(() =>
      page.evaluate(() => window.localStorage.getItem("inkade:quick-capture-draft:v1:ws_default")),
    )
    .not.toBeNull();
}

async function expectSharedDraftKeysCleared(page: Page): Promise<void> {
  const snapshot = await readLocalStorageSnapshot(page);
  const leakedSharedKeys = Object.keys(snapshot).filter(
    (key) =>
      key.startsWith("inkade:new-doc-draft:v1:") ||
      key.startsWith("inkade:doc-emergency-draft:v1:") ||
      key.startsWith("inkade:doc-emergency-conflict:v1:") ||
      key.startsWith("inkade:offline-create-queue:v1:") ||
      key.startsWith("inkade:quick-capture-draft") ||
      key.startsWith("inkade:qc-cached-whoami"),
  );
  expect(leakedSharedKeys).toEqual([]);
}

test.describe("Release Blocker Cross-Surface Integration Gates", () => {
  test("1. Cross-account localStorage drafts + conflict markers cannot leak or replay on identity switch or sign-out", async ({
    browser,
    baseURL,
    request,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("draft-iso");
    const aliceSecretTitle = `ALICE_SECRET_${suffix}`;

    const tokenA = await seeder.createToken({
      name: `draft-alice-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const tokenB = await seeder.createToken({
      name: `draft-bob-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const ownerKeyA = `tok:${tokenHashPrefix(tokenA.rawToken)}`;
    const ownerKeyB = `tok:${tokenHashPrefix(tokenB.rawToken)}`;

    const context = await browser.newContext({
      baseURL: appOrigin,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      serviceWorkers: "block",
    });

    try {
      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);
      await page.addInitScript((token) => {
        if (!window.sessionStorage.getItem("__inkade_draft_iso_token_seeded__")) {
          window.sessionStorage.setItem("__inkade_draft_iso_token_seeded__", "1");
          window.localStorage.setItem("inkade:auth-token", token);
        }
      }, tokenA.rawToken);

      await page.goto("/library", { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("library-header")).toBeVisible({ timeout: 15_000 });

      // Real QuickCapture form writes an owner-partitioned shared draft key.
      await openQuickCaptureDraft(
        page,
        aliceSecretTitle,
        `Alice capture body ${suffix}`,
      );
      const quickDraftJson = await page.evaluate(
        () => window.localStorage.getItem("inkade:quick-capture-draft:v1:ws_default") ?? "",
      );
      const parsedQuickDraft = JSON.parse(quickDraftJson) as { readonly ownerKey?: unknown };
      expect(parsedQuickDraft.ownerKey).toBe(ownerKeyA);

      const workspaceScope = "default";
      await seedAliceDraftsInBrowser(page, {
        scope: workspaceScope,
        ownerKey: ownerKeyA,
        token: tokenA.rawToken,
        suffix,
        title: aliceSecretTitle,
      });

      const postedDocumentTitles: string[] = [];
      page.on("request", (req) => {
        if (req.method() !== "POST") return;
        try {
          if (new URL(req.url()).pathname !== "/api/v1/documents") return;
          const body = req.postDataJSON() as { readonly title?: unknown } | null;
          if (body && typeof body.title === "string") postedDocumentTitles.push(body.title);
        } catch {
          // Non-JSON request bodies cannot replay drafts in this scenario.
        }
      });

      // Simulate an in-place relogin screen while Alice's unsynced drafts remain on disk.
      let forceUnauthorized = false;
      await page.route("**/api/v1/whoami*", async (route) => {
        if (!forceUnauthorized) {
          await route.continue();
          return;
        }
        const authorization = route.request().headers()["authorization"] ?? "";
        if (authorization === `Bearer ${tokenB.rawToken}`) {
          await route.continue();
          return;
        }
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Session required" } }),
        });
      });
      await page.route("**/api/v1/session/boot*", async (route) => {
        if (!forceUnauthorized) {
          await route.continue();
          return;
        }
        const authorization = route.request().headers()["authorization"] ?? "";
        if (authorization === `Bearer ${tokenB.rawToken}`) {
          await route.continue();
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            bootstrap: {
              initialized: true,
              hasUsers: true,
              authMode: "better-auth",
              allowSignup: false,
              workspace: null,
            },
            authenticated: false,
            authStatus: "unauthenticated",
          }),
        });
      });
      forceUnauthorized = true;
      await page.reload({ waitUntil: "domcontentloaded" });

      const otherMethodsToggle = page.getByTestId("auth-other-methods-toggle");
      await expect(otherMethodsToggle).toBeVisible({ timeout: 15_000 });
      await otherMethodsToggle.click();
      await expect(page.getByTestId("auth-token-panel")).toBeVisible();
      await page.locator('input[name="token"]').fill(tokenB.rawToken);
      const whoamiBResponse = page.waitForResponse(
        (res) =>
          (res.url().includes("/api/v1/session/boot") || res.url().includes("/api/v1/whoami")) &&
          res.request().method() === "GET" &&
          res.status() === 200,
      );
      await page.getByRole("button", { name: /使用 Token 进入|Enter with token/i }).click();
      await whoamiBResponse;
      await expect(page.getByTestId("library-header")).toBeVisible({ timeout: 15_000 });
      await waitForTwoFrames(page);

      // Shared keys are gone; Alice's content exists only under Alice's owner-scoped quarantine key.
      await expectSharedDraftKeysCleared(page);
      const storageAfterSwitch = await readLocalStorageSnapshot(page);
      expect(storageAfterSwitch["inkade:auth-token"]).toBe(tokenB.rawToken);
      const activeDraftKey = storageAfterSwitch[`inkade:new-doc-draft-active:v1:${workspaceScope}`];
      expect(activeDraftKey ?? "").not.toContain(suffix);
      const isolatedKeys = Object.keys(storageAfterSwitch).filter((key) =>
        key.startsWith("inkade:isolated-owner-drafts:v1:"),
      );
      expect(isolatedKeys).toHaveLength(1);
      expect(isolatedKeys[0]).toContain(encodeURIComponent(ownerKeyA));
      expect(isolatedKeys.some((key) => key.includes(encodeURIComponent(ownerKeyB)))).toBe(false);
      expect(storageAfterSwitch[isolatedKeys[0]!]).toContain(`Alice capture body ${suffix}`);

      // Bob's session must not replay Alice's offline create queue or expose her draft in the UI.
      expect(postedDocumentTitles.some((title) => title.includes(aliceSecretTitle))).toBe(false);
      const bobDocsRes = await request.get(`${appOrigin}/api/v1/documents?limit=200`, {
        headers: { authorization: `Bearer ${tokenB.rawToken}` },
      });
      expect(bobDocsRes.status()).toBe(200);
      expect(await bobDocsRes.text()).not.toContain(aliceSecretTitle);

      await page.goto("/docs/new", { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("document-hero").first()).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(`Alice local new-doc draft ${suffix}`)).toHaveCount(0);
      await expect(page.getByText(aliceSecretTitle)).toHaveCount(0);

      // Normal sign-out clears conflict markers + cached whoami metadata even with zero unsynced risk.
      await page.evaluate(
        (input) => {
          const markerKey = `inkade:doc-emergency-conflict:v1:${input.scope}:doc_bob_marker`;
          window.localStorage.setItem(
            markerKey,
            JSON.stringify({
              documentId: "doc_bob_marker",
              baseVersion: 1,
              serverDoc: {
                id: "doc_bob_marker",
                workspaceId: "ws_default",
                spaceId: "spc_research",
                kind: "article",
                title: "Bob marker",
                contentMarkdown: "Bob marker body",
                tags: [],
                properties: null,
                version: 1,
                pinned: false,
                unreadAgentUpdate: false,
              },
              updatedAt: input.now,
              ownerKey: input.ownerKey,
            }),
          );
          window.localStorage.setItem(
            "inkade:qc-cached-whoami:v1",
            JSON.stringify({ serverUrl: input.scope, tokenHash: "bob", whoami: {} }),
          );
        },
        { scope: workspaceScope, ownerKey: ownerKeyB, now: new Date().toISOString() },
      );
      await page.goto("/settings/account", { waitUntil: "domcontentloaded" });
      const signOutButton = page.getByRole("button", { name: /退出登录|Sign out/i }).first();
      await expect(signOutButton).toBeVisible({ timeout: 15_000 });
      await signOutButton.click();
      await expect(page.getByTestId("auth-other-methods-toggle")).toBeVisible({ timeout: 15_000 });
      const snapshotAfterSignOut = await readLocalStorageSnapshot(page);
      expect(
        Object.keys(snapshotAfterSignOut).some((key) =>
          key.startsWith("inkade:doc-emergency-conflict:v1:"),
        ),
      ).toBe(false);
      expect(snapshotAfterSignOut["inkade:qc-cached-whoami:v1"]).toBeUndefined();
      expect(snapshotAfterSignOut["inkade:auth-token"]).toBeUndefined();
    } finally {
      await context.close();
    }
  });

  test("2. INKADE_BASE_PATH=/notes direct boot serves prefixed bootstrap/health, SPA and public links", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix("basepath");
    const server = await startE2eWorkerServer({
      ignoreExternalBaseUrl: true,
      env: { INKADE_BASE_PATH: "/notes" },
    });
    const context = await browser.newContext({
      baseURL: server.baseUrl,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      serviceWorkers: "block",
    });

    try {
      for (const path of ["/notes/api/v1/bootstrap", "/notes/api/v1/health", "/api/v1/health"]) {
        const res = await context.request.get(path);
        expect(res.status(), path).toBe(200);
        await res.body();
      }

      const page = await context.newPage();
      await resetClientAppearanceAndLocale(page);
      const failedResponses: string[] = [];
      page.on("response", (res) => {
        if (res.status() >= 400) failedResponses.push(`${res.status()} ${res.url()}`);
      });

      await page.goto("/notes/library", { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("library-header")).toBeVisible({ timeout: 20_000 });
      const metaBasePath = await page
        .locator('meta[name="inkade-base-path"]')
        .getAttribute("content");
      expect(metaBasePath).toBe("/notes");

      const uploadRes = await context.request.post("/notes/api/v1/attachments", {
        data: {
          filename: `basepath-${suffix}.png`,
          mimeType: "image/png",
          contentBase64: MASTERED_PNG_BASE64,
        },
      });
      expect(uploadRes.status()).toBe(201);
      const uploadJson = (await uploadRes.json()) as {
        readonly attachment: { readonly id: string };
        readonly downloadUrl: string;
      };
      const attachmentId = uploadJson.attachment.id;
      const docTitle = `BasePath Boot Doc ${suffix}`;
      const docRes = await context.request.post("/notes/api/v1/documents", {
        data: {
          spaceId: "spc_research",
          kind: "article",
          title: docTitle,
          contentMarkdown: `# ${docTitle}\n\n![basepath-image-${suffix}](${uploadJson.downloadUrl})`,
        },
      });
      expect(docRes.status()).toBe(201);
      const docJson = (await docRes.json()) as {
        readonly document: { readonly id: string; readonly slug: string };
      };

      // Client-side document route under the base path resolves and renders.
      await page.goto(`/notes/docs/${docJson.document.id}`, { waitUntil: "domcontentloaded" });
      await expect(page.locator('[data-testid="document-inline-title"]').first()).toContainText(
        docTitle,
        { timeout: 15_000 },
      );

      // Public share payload + SSR route + attachment endpoint all resolve under /notes.
      const shareRes = await context.request.post("/notes/api/v1/share-links", {
        data: { documentId: docJson.document.id },
      });
      expect(shareRes.status()).toBe(201);
      const shareJson = (await shareRes.json()) as {
        readonly shareLink: { readonly id: string; readonly token: string };
      };
      const shareToken = shareJson.shareLink.token;
      const publicShareApi = await context.request.get(
        `/notes/api/v1/public/shares/${shareToken}`,
      );
      expect(publicShareApi.status()).toBe(200);
      const publicShareJson = (await publicShareApi.json()) as {
        readonly document: { readonly contentMarkdown: string };
      };
      expect(publicShareJson.document.contentMarkdown).toContain(
        `/notes/api/v1/public/shares/${shareToken}/attachments/${attachmentId}`,
      );
      const publicAttachmentRes = await context.request.get(
        `/notes/api/v1/public/shares/${shareToken}/attachments/${attachmentId}`,
      );
      expect(publicAttachmentRes.status()).toBe(200);
      await publicAttachmentRes.body();

      const shareSsrRes = await context.request.get(`/notes/share/${shareToken}`);
      expect(shareSsrRes.status()).toBe(200);
      expect(await shareSsrRes.text()).toContain(docTitle);

      await page.goto(`/notes/share/${shareToken}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByText(docTitle).first()).toBeVisible({ timeout: 15_000 });
      const publicImage = page.locator(`img[alt="basepath-image-${suffix}"]`).first();
      await expect(publicImage).toBeVisible({ timeout: 15_000 });
      await expect
        .poll(
          () =>
            publicImage.evaluate((el) => {
              const img = el as HTMLImageElement;
              return img.complete && img.naturalWidth > 0;
            }),
          { timeout: 10_000 },
        )
        .toBe(true);

      // Digital Garden feed + document payload prefix every public URL with /notes.
      const siteSlug = `basepath-garden-${suffix}`;
      const siteRes = await context.request.post("/notes/api/v1/public-sites", {
        data: {
          slug: siteSlug,
          title: `BasePath Garden ${suffix}`,
          subtitle: "",
          sourceType: "space",
          sourceId: "spc_research",
          exposedFields: [],
          enableRss: true,
          enabled: true,
        },
      });
      expect(siteRes.status()).toBe(201);
      const siteDocApi = await context.request.get(
        `/notes/api/v1/public/sites/${siteSlug}/docs/${docJson.document.slug}`,
      );
      expect(siteDocApi.status()).toBe(200);
      const siteDocJson = (await siteDocApi.json()) as {
        readonly document: { readonly contentMarkdown: string };
      };
      expect(siteDocJson.document.contentMarkdown).toContain(
        `/notes/api/v1/public/sites/${siteSlug}/docs/${docJson.document.slug}/attachments/${attachmentId}`,
      );
      const feedRes = await context.request.get(`/notes/site/${siteSlug}/feed.xml`);
      expect(feedRes.status()).toBe(200);
      const feedXml = await feedRes.text();
      expect(feedXml).toContain(`${server.baseUrl}/notes/site/${siteSlug}`);
      expect(feedXml).toContain(docTitle);

      expect(
        failedResponses.filter(
          (entry) => !entry.includes("/favicon") && !entry.includes("/site.png"),
        ),
      ).toEqual([]);
    } finally {
      await context.close();
      await server.stop();
    }
  });

  test("3. Public Digital Garden saved_view spaceId+query and rules-only never expose private or archived docs", async ({
    browser,
    baseURL,
    request,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const appOrigin = baseURL ?? "http://127.0.0.1:3457";
    const suffix = uniqueSuffix("garden-view");

    const createSpace = async (name: string, slug: string): Promise<{ readonly id: string }> => {
      const res = await apiJson<{ readonly space: { readonly id: string } }>(
        request,
        "POST",
        "/api/v1/spaces",
        { data: { parentId: null, name, slug } },
      );
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      seeder.trackSpace(res.body.space.id);
      return res.body.space;
    };

    const publicSpace = await createSpace("Garden Public", `garden-public-${suffix}`);
    const privateSpace = await createSpace("Garden Private", `garden-private-${suffix}`);
    const archivedSpace = await createSpace("Garden Archived", `garden-archived-${suffix}`);

    const publicArticleTitle = `Public Roadmap Article ${suffix}`;
    const publicClipTitle = `Public Roadmap Clip ${suffix}`;
    const privateTitle = `Private Roadmap Secret ${suffix}`;
    const archivedTitle = `Archived Roadmap Secret ${suffix}`;
    const publicCanary = `PUBLIC_CANARY_${suffix}`;
    const privateCanary = `PRIVATE_CANARY_${suffix}`;
    const archivedCanary = `ARCHIVED_CANARY_${suffix}`;

    const publicArticle = await seeder.createDocument<{ readonly id: string; readonly slug: string }>(
      {
        spaceId: publicSpace.id,
        kind: "article",
        title: publicArticleTitle,
        tags: ["public-essay"],
        contentMarkdown: `# ${publicArticleTitle}\n\n${publicCanary} roadmap body.`,
      },
    );
    const publicClip = await seeder.createDocument({
      spaceId: publicSpace.id,
      kind: "clip",
      title: publicClipTitle,
      tags: ["public-essay"],
      contentMarkdown: `Clip body ${suffix} roadmap.`,
    });
    const privateDoc = await seeder.createDocument<{
      readonly id: string;
      readonly slug: string;
    }>({
      spaceId: privateSpace.id,
      kind: "article",
      title: privateTitle,
      tags: ["secret"],
      contentMarkdown: `# ${privateTitle}\n\n${privateCanary} roadmap body.`,
    });
    const archivedDoc = await seeder.createDocument<{
      readonly id: string;
      readonly slug: string;
    }>({
      spaceId: archivedSpace.id,
      kind: "article",
      title: archivedTitle,
      tags: ["public-essay"],
      contentMarkdown: `# ${archivedTitle}\n\n${archivedCanary} roadmap body.`,
    });
    const archiveRes = await apiJson(request, "POST", `/api/v1/spaces/${archivedSpace.id}/archive`);
    expect([200, 201]).toContain(archiveRes.status);

    const spaceViewRes = await apiJson<{ readonly savedView: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/saved-views",
      {
        data: {
          name: `Public Roadmap Query ${suffix}`,
          displayMode: "table",
          filter: { spaceId: publicSpace.id, query: "roadmap" },
        },
      },
    );
    expect(spaceViewRes.status, JSON.stringify(spaceViewRes.body)).toBe(201);
    seeder.trackSavedView(spaceViewRes.body.savedView.id);

    const rulesViewRes = await apiJson<{ readonly savedView: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/saved-views",
      {
        data: {
          name: `Rules Only ${suffix}`,
          displayMode: "table",
          filter: {
            rules: [
              { dimId: "kind", operator: "is", values: ["article"] },
              { dimId: "tag", operator: "is", values: ["public-essay"] },
            ],
          },
        },
      },
    );
    expect(rulesViewRes.status, JSON.stringify(rulesViewRes.body)).toBe(201);
    seeder.trackSavedView(rulesViewRes.body.savedView.id);

    const spaceSiteSlug = `garden-query-${suffix}`;
    const rulesSiteSlug = `garden-rules-${suffix}`;
    const createSite = async (slug: string, title: string, sourceId: string): Promise<void> => {
      const res = await apiJson<{ readonly site: { readonly id: string } }>(
        request,
        "POST",
        "/api/v1/public-sites",
        {
          data: {
            slug,
            title,
            subtitle: "",
            sourceType: "saved_view",
            sourceId,
            exposedFields: [],
            enableRss: true,
            enabled: true,
          },
        },
      );
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      seeder.trackPublicSite(res.body.site.id);
    };
    await createSite(spaceSiteSlug, `Garden Query ${suffix}`, spaceViewRes.body.savedView.id);
    await createSite(rulesSiteSlug, `Garden Rules ${suffix}`, rulesViewRes.body.savedView.id);

    const readSiteIds = async (slug: string): Promise<readonly string[]> => {
      const res = await apiJson<{
        readonly documents: readonly { readonly id: string }[];
      }>(request, "GET", `/api/v1/public/sites/${slug}`);
      expect(res.status).toBe(200);
      return res.body.documents.map((doc) => doc.id);
    };

    expect((await readSiteIds(spaceSiteSlug)).slice().sort()).toEqual(
      [publicArticle.id, publicClip.id].sort(),
    );
    expect(await readSiteIds(rulesSiteSlug)).toEqual([publicArticle.id]);

    for (const [slug, publicDoc] of [
      [spaceSiteSlug, publicArticle],
      [rulesSiteSlug, publicArticle],
    ] as const) {
      const privateDocRes = await request.get(
        `/api/v1/public/sites/${slug}/docs/${privateDoc.slug}`,
      );
      expect(privateDocRes.status()).toBe(404);
      const archivedDocRes = await request.get(
        `/api/v1/public/sites/${slug}/docs/${archivedDoc.slug}`,
      );
      expect(archivedDocRes.status()).toBe(404);
      const publicDocRes = await request.get(
        `/api/v1/public/sites/${slug}/docs/${publicDoc.slug}`,
      );
      expect(publicDocRes.status()).toBe(200);
      const publicDocBody = await publicDocRes.text();
      expect(publicDocBody).toContain(publicCanary);
      expect(publicDocBody).not.toContain(privateCanary);
      expect(publicDocBody).not.toContain(archivedCanary);

      const feedRes = await request.get(`/site/${slug}/feed.xml`);
      expect(feedRes.status()).toBe(200);
      const feedXml = await feedRes.text();
      expect(feedXml).toContain(publicArticleTitle);
      expect(feedXml).not.toContain(privateTitle);
      expect(feedXml).not.toContain(archivedTitle);
      expect(feedXml).not.toContain(privateCanary);
      expect(feedXml).not.toContain(archivedCanary);
    }

    const guestContext = await browser.newContext({
      baseURL: appOrigin,
      viewport: { width: 1360, height: 860 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      serviceWorkers: "block",
    });
    try {
      const guestPage = await guestContext.newPage();
      await resetClientAppearanceAndLocale(guestPage);
      await guestPage.goto(`/site/${spaceSiteSlug}`, { waitUntil: "domcontentloaded" });
      await expect(guestPage.getByText(publicArticleTitle).first()).toBeVisible({
        timeout: 15_000,
      });
      await expect(guestPage.getByText(publicClipTitle).first()).toBeVisible();
      const spaceHtml = await guestPage.locator("body").innerText();
      expect(spaceHtml).not.toContain(privateTitle);
      expect(spaceHtml).not.toContain(archivedTitle);
      expect(spaceHtml).not.toContain(privateCanary);
      expect(spaceHtml).not.toContain(archivedCanary);

      await guestPage.goto(`/site/${rulesSiteSlug}`, { waitUntil: "domcontentloaded" });
      await expect(guestPage.getByText(publicArticleTitle).first()).toBeVisible({
        timeout: 15_000,
      });
      const rulesHtml = await guestPage.locator("body").innerText();
      expect(rulesHtml).not.toContain(publicClipTitle);
      expect(rulesHtml).not.toContain(privateTitle);
      expect(rulesHtml).not.toContain(archivedTitle);
      expect(rulesHtml).not.toContain(privateCanary);
      expect(rulesHtml).not.toContain(archivedCanary);

      await guestPage.goto(`/site/${spaceSiteSlug}/${privateDoc.slug}`, {
        waitUntil: "domcontentloaded",
      });
      await waitForTwoFrames(guestPage);
      const privateRouteHtml = await guestPage.locator("body").innerText();
      expect(privateRouteHtml).not.toContain(privateTitle);
      expect(privateRouteHtml).not.toContain(privateCanary);
    } finally {
      await guestContext.close();
    }
  });
});
