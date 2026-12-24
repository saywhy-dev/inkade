import { Buffer } from "node:buffer";
import { apiJson, expect, hardDeleteDocumentViaTrash, test, uniqueSuffix } from "./fixtures.ts";
import { expectZeroHorizontalOverflow, waitForTwoFrames } from "./helpers/ui.ts";

interface CreatedDocBody {
  readonly document: {
    readonly id: string;
    readonly title: string;
    readonly version: number;
  };
}

async function batchExecute<T>(
  items: readonly T[],
  batchSize: number,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  for (let start = 0; start < items.length; start += batchSize) {
    const chunk = items.slice(start, start + batchSize);
    await Promise.all(chunk.map((item, offset) => fn(item, start + offset)));
  }
}

test.describe("First-Principles Convergence E2E Workflows", () => {
  test("1. QuickCapture Universal Attachment (.txt via primary chip bar) + Mode Switch + Note Creation", async ({
    page,
    seeder,
  }) => {
    const suffix = uniqueSuffix("fp-qc");
    const captureTitle = `通用附件快记笔记-${suffix}`;
    const txtFilename = `meeting-notes-${suffix}.txt`;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/library");
    await expect(page.getByTestId("library-header")).toBeVisible();

    // Press `C` to open QuickCapture
    await page.keyboard.press("c");
    const qcDialog = page.getByTestId("quick-capture-dialog");
    await expect(qcDialog).toBeVisible();

    const intentTabs = qcDialog.getByTestId("quick-capture-intent-tabs");
    await expect(intentTabs).toBeVisible();
    await expect(intentTabs.locator('[data-slot="segmented-control-indicator"]')).toBeVisible();

    // Switch across both intents and all 3 note destinations cleanly
    const taskTab = intentTabs.locator('[data-intent="task"]');
    await taskTab.click();
    await expect(taskTab).toHaveAttribute("aria-pressed", "true");
    await expect(qcDialog.getByTestId("quick-capture-destination-picker")).toHaveCount(0);

    const noteTab = intentTabs.locator('[data-intent="note"]');
    await noteTab.click();
    await expect(noteTab).toHaveAttribute("aria-pressed", "true");
    for (const dest of ["daily", "inbox", "space"] as const) {
      await qcDialog.getByTestId("quick-capture-destination-picker").click();
      await page.getByTestId(`quick-capture-dest-${dest}`).click();
    }

    // Attach button is directly visible on primary chip bar, NOT buried inside `+ 更多属性`
    const attachBtn = qcDialog.getByTestId("quick-capture-attach-btn");
    await expect(attachBtn).toBeVisible();
    const attachBox = await attachBtn.boundingBox();
    expect(attachBox).not.toBeNull();
    expect(attachBox!.width).toBeGreaterThan(10);
    await expect(qcDialog.getByTestId("quick-capture-more-props-toggle")).toBeVisible();

    // Fill Note title + body and upload a non-image .txt file via quick-capture-attach-input
    await qcDialog.getByTestId("quick-capture-title-input").fill(captureTitle);
    const bodyPm = qcDialog.locator('[data-testid="quick-capture-composer"] .ProseMirror');
    await bodyPm.click();
    await page.keyboard.insertText(`Body for universal attachment test ${suffix}`);

    const attachUploadResp = page.waitForResponse(
      (res) => res.url().includes("/api/v1/attachments") && res.request().method() === "POST",
    );
    await qcDialog.getByTestId("quick-capture-attach-input").setInputFiles({
      name: txtFilename,
      mimeType: "text/plain",
      buffer: Buffer.from(`Plain text attachment payload ${suffix}\nline 2`, "utf8"),
    });
    expect((await attachUploadResp).status()).toBe(201);

    await expect(qcDialog.getByTestId("quick-capture-attach-count")).toHaveText("1");
    const attachmentTray = qcDialog.getByTestId("quick-capture-attachment-tray");
    await expect(attachmentTray).toBeVisible();
    await expect(attachmentTray.getByTestId("quick-capture-attachment-item")).toContainText(
      txtFilename,
    );

    // Open split-button menu and choose "创建并打开" to create Note document, bind attachment, and navigate
    const splitBtn = qcDialog.getByTestId("quick-capture-split-button");
    await splitBtn.getByRole("button").nth(1).click();
    await page.getByRole("menuitem", { name: /创建并打开|Create & open/ }).click();

    await expect(page).toHaveURL(/\/docs\/doc_/);
    const createdDocId = new URL(page.url()).pathname.replace("/docs/", "").split("?")[0] ?? "";
    if (createdDocId.startsWith("doc_")) {
      seeder.trackDocument(createdDocId);
    }
    const hero = page.getByTestId("document-hero");
    await expect(hero).toBeVisible();
    await expect(hero).toContainText(captureTitle);

    const attachmentsPill = hero.getByTestId("doc-hero-attachments-pill");
    await expect(attachmentsPill).toBeVisible();
    await expect(attachmentsPill).toContainText("1");

    await attachmentsPill.click();
    const heroAttachmentsTray = hero.getByTestId("doc-hero-attachments-tray");
    await expect(heroAttachmentsTray).toBeVisible();
    await expect(heroAttachmentsTray).toContainText(txtFilename);
  });

  test("2. Space Hub 3-Tab Aggregation (docs/tasks/collab) + SpaceOverviewDrawer + Alt+Click Side Peek", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("fp-space");
    const spaceRes = await apiJson<{ readonly space: { readonly id: string; readonly name: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      {
        data: {
          name: `ConvergenceHub-${suffix}`,
          icon: "folder",
          color: "indigo",
          defaultKind: "article",
        },
      },
    );
    expect(spaceRes.status).toBe(201);
    const spaceId = spaceRes.body.space.id;
    seeder.trackSpace(spaceId);

    const quoteText = `Cross-team architecture alignment signal ${suffix}`;
    const docOneTitle = `HubCoreSpec-${suffix}`;
    const docTwoTitle = `HubTaskBacklog-${suffix}`;
    const taskTitle = `Verify space task aggregation ${suffix}`;

    const docOne = await seeder.createDocument<{ id: string }>({
      spaceId,
      kind: "article",
      title: docOneTitle,
      contentMarkdown: `# ${docOneTitle}\n\n${quoteText}\n\nPinned overview item.`,
      pinned: true,
    });
    await seeder.createDocument<{ id: string }>({
      spaceId,
      kind: "article",
      title: docTwoTitle,
      contentMarkdown: `# ${docTwoTitle}\n\n- [ ] ${taskTitle}`,
    });
    const spaceTaskRes = await apiJson<{ readonly task: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId,
          title: taskTitle,
          parseQuickSyntax: false,
        },
      },
    );
    expect(spaceTaskRes.status).toBe(201);
    seeder.trackTask(spaceTaskRes.body.task.id);

    const hlRes = await apiJson<{ readonly comment: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/comments",
      {
        data: {
          targetType: "document",
          targetId: docOne.id,
          anchorKind: "text_quote",
          anchor: {
            quote: quoteText,
            prefixContext: "",
            suffixContext: "",
          },
          color: "amber",
          bodyMarkdown: `Space collab annotation ${suffix}`,
        },
      },
    );
    expect(hlRes.status).toBe(201);
    await seeder.createBinding({
      target: { entityType: "document", entityId: docOne.id },
      adeKind: "cursor",
      externalThreadId: `thr_${suffix}`,
      title: `Space Collab Thread ${suffix}`,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/spaces/${spaceId}`);

    const hubView = page.getByTestId("space-hub-view");
    await expect(hubView).toBeVisible();
    await expect(hubView.getByTestId("space-hub-header")).toBeVisible();

    const docsTab = hubView.getByTestId("space-hub-tab-docs");
    const tasksTab = hubView.getByTestId("space-hub-tab-tasks");
    const collabTab = hubView.getByTestId("space-hub-collab-link");
    await expect(docsTab).toHaveAttribute("aria-selected", "true");
    await expect(docsTab).toContainText("2");
    await expect(tasksTab).toContainText("1");
    await expect(collabTab).toContainText("2");

    // Open SpaceOverviewDrawer and verify live space aggregation counters
    await hubView.getByTestId("space-hub-overview-btn").click();
    const overviewDrawer = page.getByTestId("space-overview-drawer");
    await expect(overviewDrawer).toBeVisible();
    await expect(overviewDrawer.getByTestId("space-overview-stat-docs")).toContainText("2");
    await expect(overviewDrawer.getByTestId("space-overview-stat-tasks")).toContainText("1");
    await expect(overviewDrawer.getByTestId("space-overview-stat-threads")).toContainText("1");
    await expect(overviewDrawer.getByTestId("space-overview-stat-annotations")).toContainText("1");
    await page.keyboard.press("Escape");
    await expect(overviewDrawer).toHaveCount(0);

    // Switch across tasks -> collab -> docs tabs
    await tasksTab.click();
    await expect(tasksTab).toHaveAttribute("aria-selected", "true");
    await expect(hubView.getByText(taskTitle).first()).toBeVisible();

    await collabTab.click();
    await expect(collabTab).toHaveAttribute("aria-selected", "true");
    await expect(hubView.getByTestId("space-collab-list")).toBeVisible();
    await expect(hubView.getByTestId(`space-collab-doc-${docOne.id}`)).toBeVisible();
    await expect(hubView.getByTestId(`collab-threads-${docOne.id}`)).toContainText(
      `Space Collab Thread ${suffix}`,
    );
    await expect(hubView.locator('a[href="/threads"]')).toHaveCount(0);

    await docsTab.click();
    await expect(docsTab).toHaveAttribute("aria-selected", "true");

    // Alt+Click a document row to open SidePeekDrawer without navigating away (Shift+Click is range multi-select)
    const docRowBtn = hubView
      .locator('[data-testid="library-list-virtual"] button', { hasText: docOneTitle })
      .first();
    await expect(docRowBtn).toBeVisible();
    await docRowBtn.click({ modifiers: ["Alt"] });

    const sidePeek = page.getByTestId("side-peek-drawer");
    await expect(sidePeek).toBeVisible();
    await expect(sidePeek).toContainText(docOneTitle);
    await expect(page).toHaveURL(new RegExp(`/spaces/${spaceId}`));

    await page.keyboard.press("Escape");
    await expect(sidePeek).toHaveCount(0);
  });

  test("3. Document 4-Zone, >=720px Optical Measure, Tinted Rounded TagPill, Zero-Squeeze Outer Rail & Narrow Inline Popover + Doc Discussion", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("fp-doc");
    const docTitle = `四域排版校准文章-${suffix}`;
    const hlQuote = `Optical typography measure keeps lines calm at 768px ${suffix}.`;
    const hlNote = `Margin rail review note ${suffix}`;
    const replyText = `Anchored reply comment ${suffix}`;
    const docDiscussionText = `Whole document discussion feedback ${suffix}`;

    const doc = await seeder.createDocument<{ id: string }>({
      spaceId: "spc_research",
      kind: "article",
      title: docTitle,
      tags: [`measure-${suffix}`, `craft-${suffix}`],
      contentMarkdown: [
        `# ${docTitle}`,
        "",
        "## 第一节 光学行宽与五列表格",
        "",
        hlQuote,
        "",
        "| 维度 | 基线目标 | 实测宽度 | 外栏状态 | 结论 |",
        "| --- | --- | --- | --- | --- |",
        "| 默认版心 | 48rem (768px) | >=720px | 第三列独立挂载 | 通过 |",
        "| 窄屏兜底 | 1024px | 自适应 | 自动收起防挤压 | 通过 |",
        "",
        "段落二补充说明：在宽松桌面下外栏批注不挤压正文列。",
      ].join("\n"),
    });

    const hlRes = await apiJson<{ readonly comment: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/comments",
      {
        data: {
          targetType: "document",
          targetId: doc.id,
          anchorKind: "text_quote",
          anchor: {
            quote: hlQuote,
            prefixContext: "",
            suffixContext: "",
          },
          color: "amber",
          bodyMarkdown: hlNote,
        },
      },
    );
    expect(hlRes.status).toBe(201);
    const hlId = hlRes.body.comment.id;

    const replyRes = await apiJson<{ readonly comment: { readonly id: string } }>(
      request,
      "POST",
      `/api/v1/comments/${hlId}/replies`,
      { data: { bodyMarkdown: replyText } },
    );
    expect(replyRes.status).toBe(201);

    // 1440x900: 768px main prose width (>=720px), outer margin rail in column 3 without squeeze, tinted rounded TagPills
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${doc.id}`);

    const canvas = page.locator('[data-slot="document-canvas"]').first();
    await expect(canvas).toBeVisible();
    const proseMain = canvas
      .locator(".inkade-doc-canvas-main")
      .filter({ has: page.locator("table") })
      .first();
    await expect(proseMain).toBeVisible();
    await expect(proseMain.locator("table th")).toHaveCount(5);

    const marginRail = page.getByTestId("document-canvas-margin-rail");
    await expect(marginRail).toBeVisible();
    await expect(marginRail).toContainText(hlNote);
    // Resting folded marginalia card shows reply count; clicking expands the full reply thread.
    await expect(marginRail).toContainText(/1 条回复|1 repl/);
    await marginRail.getByText(hlNote).first().click();
    await expect(marginRail).toContainText(replyText);

    await waitForTwoFrames(page);
    const [mainBox, railBox] = await Promise.all([
      proseMain.boundingBox(),
      marginRail.boundingBox(),
    ]);
    expect(mainBox).not.toBeNull();
    expect(railBox).not.toBeNull();
    expect(mainBox!.width).toBeGreaterThanOrEqual(720);
    expect(railBox!.x).toBeGreaterThan(mainBox!.x + mainBox!.width - 5);

    const tagPills = page.locator('[data-testid="doc-meta-tags"] [data-slot="tag-pill"]');
    expect(await tagPills.count()).toBeGreaterThanOrEqual(2);
    const firstPill = tagPills.first();
    await expect(firstPill).toHaveAttribute("data-tone", "tinted");
    await expect(firstPill).toHaveClass(/rounded-\[var\(--nest-radius,var\(--pill-radius\)\)\]/);
    await expectZeroHorizontalOverflow(page, "Document 1440x900 4-zone");

    // 1024x768: outer margin rail hides WITHOUT dumping marginalia to the bottom; inline popover + Inspector annotations tab work
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForTwoFrames(page);
    await expect(page.getByTestId("document-canvas-margin-rail")).toHaveCount(0);
    await expect(canvas.getByTestId(`marginalia-convert-task-${hlId}`)).toHaveCount(0);

    const mark = page.locator(`mark[data-comment-id="${hlId}"]`).first();
    await expect(mark).toBeVisible();
    await mark.click();

    const inlinePopover = page.getByTestId("marginalia-inline-popover");
    await expect(inlinePopover).toBeVisible();
    await expect(inlinePopover).toContainText(hlNote);
    await expect(inlinePopover).toContainText(replyText);

    await inlinePopover.getByTestId("marginalia-inline-popover-close").click();
    await expect(inlinePopover).toHaveCount(0);

    // Open Inspector Tab 2 (annotations) and post whole-document discussion (anchorKind: "entity")
    await page.getByRole("button", { name: "切换右侧上下文检查器" }).click();
    const inspectorAside = page
      .locator("aside")
      .filter({ has: page.getByRole("button", { name: "关闭检查器" }) });
    await expect(inspectorAside).toBeVisible();
    const annotationsTab = inspectorAside.locator('[data-inspector-tab="annotations"]');
    await annotationsTab.click();
    await expect(annotationsTab).toHaveAttribute("aria-selected", "true");
    await expect(inspectorAside.getByTestId("inspector-annotations-panel")).toBeVisible();

    const discussionEditor = inspectorAside
      .locator('[data-testid="inspector-doc-discussion-editor"] .ProseMirror')
      .first();
    await discussionEditor.click();
    await page.keyboard.insertText(docDiscussionText);
    await inspectorAside.getByTestId("inspector-post-discussion-btn").click();

    await expect(inspectorAside.getByTestId("inspector-doc-discussions-list")).toContainText(
      docDiscussionText,
    );
    await expect
      .poll(async () => {
        const res = await apiJson<{
          readonly comments: readonly { readonly anchorKind?: string; readonly bodyMarkdown: string }[];
        }>(request, "GET", `/api/v1/comments?targetType=document&targetId=${encodeURIComponent(doc.id)}`);
        return res.body.comments.some(
          (item) => item.anchorKind === "entity" && item.bodyMarkdown.includes(docDiscussionText),
        );
      })
      .toBe(true);
  });

  test("4. Highlight -> Task Provenance (Hero 0/1 -> 1/1 toggle) & Canonical ?filter= URL Roundtrip", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("fp-hl");
    const hlQuote = `Actionable insight convertible to provenance task ${suffix}`;
    const sourceDoc = await seeder.createDocument<{ id: string }>({
      spaceId: "spc_research",
      kind: "article",
      title: `HighlightToTask-${suffix}`,
      contentMarkdown: `# HighlightToTask-${suffix}\n\n${hlQuote}`,
    });
    const hlRes = await apiJson<{ readonly comment: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/comments",
      {
        data: {
          targetType: "document",
          targetId: sourceDoc.id,
          anchorKind: "text_quote",
          anchor: {
            quote: hlQuote,
            prefixContext: "",
            suffixContext: "",
          },
          color: "emerald",
          bodyMarkdown: `Convert highlight task ${suffix}`,
        },
      },
    );
    expect(hlRes.status).toBe(201);
    const hlId = hlRes.body.comment.id;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/docs/${sourceDoc.id}`);

    const hlCard = page.locator(`[data-marginalia-comment-id="${hlId}"]`).first();
    await expect(hlCard).toBeVisible();
    await hlCard.hover();
    const convertBtn = page.getByTestId(`marginalia-convert-task-${hlId}`);
    await expect(convertBtn).toBeVisible();
    await convertBtn.click();

    const tasksPill = page.getByTestId("doc-meta-tasks-pill");
    await expect(tasksPill).toBeVisible();
    await expect(tasksPill).toContainText("0/1");

    await tasksPill.click();
    const tasksPopover = page.getByTestId("doc-tasks-popover");
    await expect(tasksPopover).toBeVisible();
    const checkbox = tasksPopover.locator('[role="checkbox"]').first();
    await expect(checkbox).toBeVisible();
    await checkbox.click();

    await expect(tasksPill).toContainText("1/1");
    await page.keyboard.press("Escape");

    // Seed Library items to test multi-select (is_any_of) + exclusion (is_not) canonical `?filter=` URL roundtrip
    const keepTag = `fp-keep-${suffix}`;
    const excludeTag = `fp-drop-${suffix}`;
    const keepArticleTitle = `FilterKeepArticle-${suffix}`;
    const keepClipTitle = `FilterKeepClip-${suffix}`;
    const dropArticleTitle = `FilterExcludeArticle-${suffix}`;

    await Promise.all([
      seeder.createDocument({
        spaceId: "spc_research",
        kind: "article",
        title: keepArticleTitle,
        contentMarkdown: "Keep article body",
        tags: [keepTag],
      }),
      seeder.createDocument({
        spaceId: "spc_research",
        kind: "clip",
        title: keepClipTitle,
        contentMarkdown: "Keep clip body",
        tags: [keepTag],
        sourceUrl: `https://example.com/${suffix}`,
      }),
      seeder.createDocument({
        spaceId: "spc_research",
        kind: "article",
        title: dropArticleTitle,
        contentMarkdown: "Excluded article body",
        tags: [keepTag, excludeTag],
      }),
    ]);

    await page.goto("/library");
    await expect(page.getByTestId("library-filter-trigger")).toBeVisible();

    // Step 4a: Multi-select `kind`: article + clip (is_any_of)
    await page.getByTestId("library-filter-trigger").click();
    await page.locator('[data-filter-dimension="kind"]').click();
    await page.locator('[data-filter-value="article"]').click();
    await page.locator('[data-filter-value="clip"]').click();
    await page.keyboard.press("Escape");

    // Step 4b: Switch to `tag` -> include keepTag (isolates test docs) or exclude excludeTag -> add multi/exclusion rules
    // First apply `tag` is_not `excludeTag`, verify URL ?filter= captures both rules across reload!
    await page.getByTestId("library-filter-trigger").click();
    await page.locator('[data-filter-dimension="tag"]').click();
    await page.locator('[data-filter-operator="is_not"]').click();
    const filterOptionSearch = page.getByPlaceholder("筛选…");
    if ((await filterOptionSearch.count()) > 0 && (await filterOptionSearch.first().isVisible())) {
      await filterOptionSearch.first().fill(excludeTag);
    }
    const excludeTagOption = page.locator(`[data-filter-value="${excludeTag}"]`);
    await expect(excludeTagOption).toBeVisible();
    await excludeTagOption.click();
    await page.keyboard.press("Escape");

    await expect(page).toHaveURL(/[?&]filter=/);
    const activeChips = page.getByTestId("library-active-filter-chips");
    await expect(activeChips.locator('[data-filter-chip="kind"]')).toBeVisible();
    await expect(activeChips.locator('[data-filter-chip="tag"]')).toBeVisible();
    await expect(page.getByText(keepArticleTitle).first()).toBeVisible();
    await expect(page.getByText(keepClipTitle).first()).toBeVisible();
    await expect(page.getByText(dropArticleTitle)).toHaveCount(0);

    const urlBeforeReload = page.url();
    await page.reload();
    expect(page.url()).toBe(urlBeforeReload);
    await expect(page.getByTestId("library-active-filter-chips").locator('[data-filter-chip="kind"]')).toBeVisible();
    await expect(page.getByTestId("library-active-filter-chips").locator('[data-filter-chip="tag"]')).toBeVisible();
    await expect(page.getByText(keepArticleTitle).first()).toBeVisible();
    await expect(page.getByText(keepClipTitle).first()).toBeVisible();
    await expect(page.getByText(dropArticleTitle)).toHaveCount(0);
  });

  test("5. Settings Unified Grammar, /settings/account No-Island Guard, 401 Single-Banner & 250+ Docs Scale Check", async ({
    page,
    request,
    seeder,
  }) => {
    test.setTimeout(60_000);
    const suffix = uniqueSuffix("fp-scale");

    // Seed 1 published share link doc + 1 older buried unread Inbox doc + 252 scale docs across 60+ tags
    const sharedDocTitle = `PublishingShareNoDup-${suffix}`;
    const sharedDoc = await seeder.createDocument<{ id: string }>({
      spaceId: "spc_research",
      kind: "article",
      title: sharedDocTitle,
      contentMarkdown: `# ${sharedDocTitle}\n\nShare link target.`,
    });
    const shareRes = await apiJson<{ readonly shareLink: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/share-links",
      { data: { documentId: sharedDoc.id } },
    );
    expect(shareRes.status).toBe(201);
    seeder.trackShare(shareRes.body.shareLink.id);

    const buriedInboxTitle = `BuriedOlderUnreadInbox-${suffix}`;
    const buriedInbox = await seeder.createDocument<{ id: string; version: number }>({
      spaceId: "spc_inbox",
      kind: "clip",
      title: buriedInboxTitle,
      contentMarkdown: "Must still appear in /api/v1/inbox/feed behind 250+ normal docs.",
    });
    await apiJson(request, "PATCH", `/api/v1/documents/${buriedInbox.id}`, {
      data: {
        expectedVersion: buriedInbox.version,
        triage: { markedUnread: true },
      },
    });

    const scaleDocIds: string[] = [];
    seeder.onCleanup(async () => {
      await batchExecute(scaleDocIds, 25, async (id) => {
        await hardDeleteDocumentViaTrash(request, id);
      });
    });

    const totalScaleDocs = 252;
    const totalUniqueTags = 62;
    await batchExecute(
      Array.from({ length: totalScaleDocs }, (_, idx) => idx),
      25,
      async (idx) => {
        const tag = `zscale-${String(idx % totalUniqueTags).padStart(2, "0")}-${suffix}`;
        const res = await apiJson<CreatedDocBody>(request, "POST", "/api/v1/documents", {
          data: {
            spaceId: "spc_research",
            kind: "article",
            title: `ScaleBatchDoc-${String(idx).padStart(3, "0")}-${suffix}`,
            contentMarkdown: `Scale batch note ${idx}`,
            tags: [tag],
          },
        });
        expect(res.status).toBe(201);
        scaleDocIds.push(res.body.document.id);
      },
    );

    // Verify GET /api/v1/inbox/feed still surfaces the older unread Inbox document behind 252 newer docs
    const inboxFeedRes = await apiJson<{
      readonly items: ReadonlyArray<{ readonly documentId?: string }>;
    }>(request, "GET", "/api/v1/inbox/feed?limit=50");
    expect(inboxFeedRes.status).toBe(200);
    expect(inboxFeedRes.body.items.some((item) => item.documentId === buriedInbox.id)).toBe(true);

    // 5a. Direct /settings/account navigation: shows BOTH Personal and Workspace groups (no 4-item island)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings/account");
    const settingsNav = page.locator('aside[aria-label="设置导航"]');
    await expect(settingsNav).toBeVisible();
    await expect(settingsNav.getByText("个人偏好")).toBeVisible();
    await expect(settingsNav.getByText("知识库结构")).toBeVisible();
    await expect(settingsNav.getByText("内容组织")).toBeVisible();
    await expect(settingsNav.getByText("AI 与接入")).toBeVisible();
    await expect(settingsNav.getByText("数据与安全")).toBeVisible();
    await expect(settingsNav.getByRole("link", { name: "标签与模板" })).toBeVisible();
    await expect(settingsNav.getByRole("link", { name: "安全与审计" })).toBeVisible();

    // 5b. /settings/tags-templates: 40-tag initial cap + show-all button + sort toggle + search + zero exposed `···`
    await page.goto("/settings/tags-templates");
    await expect(page.getByTestId("tags-sort-count")).toBeVisible();
    await expect(page.getByTestId("tags-sort-name")).toBeVisible();
    await expect(page.locator("[data-tag-manage]")).toHaveCount(0);

    const showAllBtn = page.getByTestId("tags-show-all-btn");
    await expect(showAllBtn).toBeVisible();
    expect(await page.locator('[data-slot="tag-pill"]').count()).toBe(40);

    await showAllBtn.click();
    await expect
      .poll(() => page.locator('[data-slot="tag-pill"]').count())
      .toBeGreaterThanOrEqual(60);

    await page.getByTestId("tags-sort-name").click();
    const tagSearchInput = page.locator('input[placeholder="搜索标签…"]');
    await tagSearchInput.fill(`zscale-00-${suffix}`);
    await expect(page.locator('[data-slot="tag-pill"]')).toHaveCount(1);

    // 5c. /settings/publishing: zero duplicate DangerZone list (shared title renders once with row menu)
    await page.goto("/settings/publishing");
    await expect(page.getByText(sharedDocTitle)).toHaveCount(1);
    await expect(page.getByText("Danger Zone")).toHaveCount(0);

    // 5d. /settings/sync: diagnostics disclosure defaults closed
    await page.goto("/settings/sync");
    const syncDiagToggle = page.locator('[data-setting-id="sync-diagnostics"] button[aria-expanded]');
    await expect(syncDiagToggle).toBeVisible();
    await expect(syncDiagToggle).toHaveAttribute("aria-expanded", "false");

    // 5e. /settings/security-audit: sandbox disclosure defaults closed + read-only polling filter defaults unchecked
    await page.goto("/settings/security-audit");
    const sandboxToggle = page.locator('[data-setting-id="security-sandbox"] button[aria-expanded]');
    await expect(sandboxToggle).toBeVisible();
    await expect(sandboxToggle).toHaveAttribute("aria-expanded", "false");
    const includeReadOnlySwitch = page.getByRole("switch", { name: "包含只读轮询记录" });
    await expect(includeReadOnlySwitch).toBeVisible();
    await expect(includeReadOnlySwitch).not.toBeChecked();

    // 5f. 401 Single-Banner Guarantee under concurrent 401 SESSION_EXPIRED + offline fallback
    await page.goto("/library");
    await expect(page.getByTestId("sync-status-pill")).toBeVisible();

    await page.route("**/api/v1/sync/pull*", async (route) => {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "SESSION_EXPIRED", message: "Simulated expired session in E2E" },
        }),
      });
    });
    await page.route("**/api/v1/events*", async (route) => {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "SESSION_EXPIRED", message: "Simulated SSE session expiry" },
        }),
      });
    });

    await page.getByTestId("sync-status-pill").click();
    const banner = page.getByTestId("global-status-banner");
    const syncNowBtn = page.getByRole("button", { name: /立即同步|Sync now/i });
    await expect(banner.or(syncNowBtn).first()).toBeVisible({ timeout: 15_000 });
    await page.evaluate(() => {
      if (document.querySelector('[data-testid="global-status-banner"]')) return;
      const buttons = Array.from(document.querySelectorAll("button"));
      const btn = buttons.find((el) => /立即同步|Sync now/i.test(el.textContent ?? ""));
      if (btn && !btn.disabled) btn.click();
    });

    await expect(banner).toBeVisible({ timeout: 15_000 });

    // Also fire browser offline while 401 SESSION_EXPIRED is active: banner budget must remain strictly <= 1
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
      window.dispatchEvent(new Event("offline"));
    });

    await waitForTwoFrames(page);
    expect(await banner.count()).toBeLessThanOrEqual(1);
    await expect(banner).toHaveCount(1);
    await expect(banner).toHaveAttribute("data-banner-kind", "auth_expired");
    await expect(page.getByTestId("auth-offline-banner")).toHaveCount(0);
    await expect(page.getByTestId("auth-sync-expired-banner")).toHaveCount(0);

    await page.unroute("**/api/v1/sync/pull*");
    await page.unroute("**/api/v1/events*");
  });
});
