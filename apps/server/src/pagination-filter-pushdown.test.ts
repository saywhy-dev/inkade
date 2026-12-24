import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { cleanupAllTestServers, seedDocumentsBatch, startTestServer } from "./test/harness.ts";

afterEach(cleanupAllTestServers);

describe("SZ-16 server-side filter pushdown, pagination, and binding titles", () => {
  test("trashedOnly returns early trashed document past 260 active docs with total/hasMore", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-sz16-trash-",
      localAutoAuth: true,
    });
    const sdk = createInkadeClient({ baseUrl });

    const stale = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Early Trashed Note",
      contentMarkdown: "old deleted content",
    });
    await sdk.documents.trash(stale.id);

    await seedDocumentsBatch(
      instance,
      Array.from({ length: 260 }, (_, i) => ({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article" as const,
        title: `Active Note ${i}`,
        contentMarkdown: `body ${i}`,
      })),
    );

    const res = await fetch(`${baseUrl}/api/v1/documents?trashedOnly=true&limit=50`);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      readonly documents: readonly { readonly id: string; readonly trashedAt: string | null }[];
      readonly total?: number;
      readonly hasMore?: boolean;
    };

    expect(json.documents.map((d) => d.id)).toEqual([stale.id]);
    expect(json.total).toBe(1);
    expect(json.hasMore).toBe(false);
    expect(json.documents[0]?.trashedAt).not.toBeNull();
  });

  test("q, unreadOnly, tag, kind, pinnedOnly push down in SQL across 150+ documents", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-sz16-search-",
      localAutoAuth: true,
    });
    const sdk = createInkadeClient({ baseUrl });

    // Create 150 documents; target doc is created early (11th, i.e. 140th in newest-first order)
    await seedDocumentsBatch(
      instance,
      Array.from({ length: 10 }, (_, i) => ({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article" as const,
        title: `Filler Early ${i}`,
        contentMarkdown: `filler ${i}`,
      })),
    );

    const target = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "clip",
      title: "Needle 140 Target Document",
      contentMarkdown: "target content",
      tags: ["needle-tag"],
      pinned: true,
    });
    await sdk.documents.update(target.id, {
      triage: { markedUnread: true },
    });

    await seedDocumentsBatch(
      instance,
      Array.from({ length: 139 }, (_, i) => ({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article" as const,
        title: `Filler Late ${i + 11}`,
        contentMarkdown: `filler ${i + 11}`,
      })),
    );

    const qRes = await fetch(
      `${baseUrl}/api/v1/documents?q=${encodeURIComponent("Needle 140 Target")}&limit=50`,
    );
    expect(qRes.status).toBe(200);
    const qJson = (await qRes.json()) as {
      readonly documents: readonly { readonly id: string }[];
      readonly total?: number;
      readonly hasMore?: boolean;
    };
    expect(qJson.documents.map((d) => d.id)).toEqual([target.id]);
    expect(qJson.total).toBe(1);
    expect(qJson.hasMore).toBe(false);

    const comboRes = await fetch(
      `${baseUrl}/api/v1/documents?unreadOnly=true&pinnedOnly=true&kind=clip&tag=needle-tag`,
    );
    expect(comboRes.status).toBe(200);
    const comboJson = (await comboRes.json()) as {
      readonly documents: readonly { readonly id: string }[];
      readonly total?: number;
      readonly hasMore?: boolean;
    };
    expect(comboJson.total).toBe(1);
    expect(comboJson.hasMore).toBe(false);
    expect(comboJson.documents.map((d) => d.id)).toEqual([target.id]);
  });

  test("GET /api/v1/tasks paginates 450 tasks across 3 pages with accurate total and hasMore", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-sz16-tasks-",
      localAutoAuth: true,
    });

    await instance.kernel.tx.runInTx(async () => {
      for (let i = 0; i < 450; i += 1) {
        await instance.kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: `Paginated Task ${String(i).padStart(3, "0")}`,
          parseQuickSyntax: false,
        });
      }
    });

    const legacyOffsetRes = await fetch(`${baseUrl}/api/v1/tasks?includeCompleted=true&limit=200&offset=0`);
    expect(legacyOffsetRes.status).toBe(400);

    const page1Res = await fetch(`${baseUrl}/api/v1/tasks?includeCompleted=true&limit=200`);
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      readonly tasks: readonly { readonly id: string }[];
      readonly total?: number;
      readonly hasMore?: boolean;
      readonly nextCursor?: string | null;
    };
    expect(page1.tasks.length).toBe(200);
    expect(page1.total).toBe(450);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await fetch(
      `${baseUrl}/api/v1/tasks?includeCompleted=true&limit=200&cursor=${encodeURIComponent(page1.nextCursor!)}`,
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      readonly tasks: readonly { readonly id: string }[];
      readonly total?: number;
      readonly hasMore?: boolean;
      readonly nextCursor?: string | null;
    };
    expect(page2.tasks.length).toBe(200);
    expect(page2.total).toBe(450);
    expect(page2.hasMore).toBe(true);
    expect(page2.nextCursor).toBeTruthy();

    const page3Res = await fetch(
      `${baseUrl}/api/v1/tasks?includeCompleted=true&limit=200&cursor=${encodeURIComponent(page2.nextCursor!)}`,
    );
    expect(page3Res.status).toBe(200);
    const page3 = (await page3Res.json()) as {
      readonly tasks: readonly { readonly id: string }[];
      readonly total?: number;
      readonly hasMore?: boolean;
      readonly nextCursor?: string | null;
    };
    expect(page3.tasks.length).toBe(50);
    expect(page3.total).toBe(450);
    expect(page3.hasMore).toBe(false);
    expect(page3.nextCursor).toBeNull();

    const allTaskIds = new Set([
      ...page1.tasks.map((t) => t.id),
      ...page2.tasks.map((t) => t.id),
      ...page3.tasks.map((t) => t.id),
    ]);
    expect(allTaskIds.size).toBe(450);
  });

  test("listBindings attaches documentTitle in batch even past 300 documents", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-sz16-bindings-",
      localAutoAuth: true,
    });
    const sdk = createInkadeClient({ baseUrl });

    const boundDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Bound Early Document Beyond 300",
      contentMarkdown: "content",
    });

    await seedDocumentsBatch(
      instance,
      Array.from({ length: 305 }, (_, i) => ({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article" as const,
        title: `Newer Doc ${i}`,
        contentMarkdown: `body ${i}`,
      })),
    );

    await sdk.threadBindings.upsert({
      target: { entityType: "document", entityId: boundDoc.id },
      externalThreadId: "ext_sz16_1",
      title: "SZ-16 Thread",
      adeKind: "codex",
    });

    const bindings = await sdk.threadBindings.list();
    expect(bindings.length).toBe(1);
    expect(bindings[0]?.target).toEqual({ entityType: "document", entityId: boundDoc.id });
    expect(bindings[0]?.targetTitle).toBe("Bound Early Document Beyond 300");
  });

  async function seedInboxFeedOracleFixture(
    adminSdk: ReturnType<typeof createInkadeClient>,
    instance: Awaited<ReturnType<typeof startTestServer>>["instance"],
  ) {
    const researchDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Comment Feed Target",
      contentMarkdown: "Discussion target",
    });
    const openComment = await adminSdk.comments.create({
      targetType: "document",
      targetId: researchDoc.id,
      anchorKind: "entity",
      bodyMarkdown: "Open reply visible only with entity_comment scope",
    });
    const trashedOutline = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Trashed Outline Binding Target",
      contentMarkdown: "",
    });
    const outlineNode = await instance.kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
      documentId: trashedOutline.id,
      parentNodeId: null,
      contentMarkdown: "Pending outline bullet",
    });
    await adminSdk.threadBindings.upsert({
      target: { entityType: "outline_node", entityId: outlineNode.id },
      adeKind: "codex",
      externalThreadId: "thr_trashed_outline_node",
      title: "Should vanish when outline doc is trashed",
      status: "waiting_input",
    });
    await adminSdk.documents.trash(trashedOutline.id);
    await seedDocumentsBatch(
      instance,
      Array.from({ length: 462 }, (_, idx) => ({
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article" as const,
        title: `Inbox Item ${String(idx).padStart(3, "0")}`,
        contentMarkdown: `Inbox body ${idx}`,
      })),
    );
    return { openComment, outlineNode };
  }

  test("P1-7 & P1-8: inbox feed isolates comment_reply by entityType, filters trashed outline_node threads, and paginates 462+ triage docs via keyset", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-p1-7-p1-8-inbox-",
      localAutoAuth: true,
    });
    const adminSdk = createInkadeClient({ baseUrl });
    const { openComment, outlineNode } = await seedInboxFeedOracleFixture(adminSdk, instance);

    const { rawToken: docOnlyTok } = await adminSdk.tokens.create({
      name: "p1-7-doc-only",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.research],
        allowedEntityTypes: ["document"],
      },
    });
    const docOnlySdk = createInkadeClient({ baseUrl, token: docOnlyTok });
    const initialFeed = await docOnlySdk.inbox.feed({ limit: 50 });
    expect(initialFeed.counts.comment_reply).toBe(0);
    expect(initialFeed.counts.triage).toBeGreaterThanOrEqual(462);
    expect(initialFeed.items.some((item) => item.kind === "comment_reply")).toBe(false);
    expect(
      initialFeed.items.some(
        (item) => item.kind === "thread_waiting" && item.target.entityId === outlineNode.id,
      ),
    ).toBe(false);

    const collectedIds = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const res = await docOnlySdk.inbox.feed({ kind: "triage", limit: 100, cursor });
      for (const item of res.items) {
        expect(collectedIds.has(item.id)).toBe(false);
        collectedIds.add(item.id);
      }
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    expect(collectedIds.size).toBe(462);

    const { rawToken: commentOnlyTok } = await adminSdk.tokens.create({
      name: "p1-7-comment-only",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        allowedEntityTypes: ["entity_comment"],
      },
    });
    const commentOnlySdk = createInkadeClient({ baseUrl, token: commentOnlyTok });
    const comments = await commentOnlySdk.comments.list({ spaceId: DEFAULT_SPACE_IDS.research });
    expect(comments.some((c) => c.id === openComment.id)).toBe(true);
    const commentFeed = await commentOnlySdk.inbox.feed({ limit: 50 });
    expect(commentFeed.items.some((item) => item.kind === "comment_reply" && item.commentId === openComment.id)).toBe(
      true,
    );
  });

  test("F-P2-11 GET /api/v1/tasks honors trashedOnly=true/false/omitted three-state and scope", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-fp211-tasks-trash-",
      localAutoAuth: true,
    });
    const sdk = createInkadeClient({ baseUrl });
    const active = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Active Research Task",
      parseQuickSyntax: false,
    });
    const trashedResearch = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Trashed Research Task",
      parseQuickSyntax: false,
    });
    const trashedInbox = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Trashed Inbox Task",
      parseQuickSyntax: false,
    });
    await sdk.tasks.delete(trashedResearch.id, { hard: false });
    await sdk.tasks.delete(trashedInbox.id, { hard: false });

    const onlyTrashed = await fetch(`${baseUrl}/api/v1/tasks?trashedOnly=true&includeCompleted=true`);
    expect(onlyTrashed.status).toBe(200);
    const onlyTrashedJson = (await onlyTrashed.json()) as { tasks: { id: string }[]; total: number };
    expect(onlyTrashedJson.total).toBe(2);
    expect(onlyTrashedJson.tasks.map((t) => t.id).sort()).toEqual(
      [trashedResearch.id, trashedInbox.id].sort(),
    );

    const explicitFalse = await fetch(`${baseUrl}/api/v1/tasks?trashedOnly=false&includeCompleted=true`);
    expect(explicitFalse.status).toBe(200);
    const explicitFalseJson = (await explicitFalse.json()) as { tasks: { id: string }[]; total: number };
    expect(explicitFalseJson.tasks.map((t) => t.id)).toEqual([active.id]);

    const omitted = await fetch(`${baseUrl}/api/v1/tasks?includeCompleted=true`);
    expect(omitted.status).toBe(200);
    const omittedJson = (await omitted.json()) as { tasks: { id: string }[]; total: number };
    expect(omittedJson.tasks.map((t) => t.id)).toEqual([active.id]);

    const researchTok = await sdk.tokens.create({
      name: "trash-research-only",
      scope: { permission: "read", spaceIds: [DEFAULT_SPACE_IDS.research], includeDescendants: true, denyHardDelete: true },
    });
    const scopedRes = await fetch(`${baseUrl}/api/v1/tasks?trashedOnly=true&includeCompleted=true`, {
      headers: { Authorization: `Bearer ${researchTok.rawToken}` },
    });
    expect(scopedRes.status).toBe(200);
    const scopedJson = (await scopedRes.json()) as { tasks: { id: string }[] };
    expect(scopedJson.tasks.map((t) => t.id)).toEqual([trashedResearch.id]);
  });

  test("F-P2-10 GET /api/v1/documents pushes global sortBy/sortDir with ASCII fold, codepoint order, space join, and cursor binding", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-fp210-doc-sort-",
      localAutoAuth: true,
    });
    const sdk = createInkadeClient({ baseUrl });
    const spaceA = await sdk.spaces.create({ name: "Alpha Space", slug: "alpha-sort" });
    const spaceZ = await sdk.spaces.create({ name: "Zeta Space", slug: "zeta-sort" });

    const createdDocs = [
      { title: "🚀Rocket", spaceId: spaceZ.id, kind: "article" as const },
      { title: "\uE000PUA", spaceId: spaceZ.id, kind: "article" as const },
      { title: "élan", spaceId: spaceA.id, kind: "clip" as const },
      { title: "Éclair", spaceId: spaceZ.id, kind: "article" as const },
      { title: "Banana", spaceId: spaceA.id, kind: "outline" as const },
      { title: "apple", spaceId: spaceZ.id, kind: "article" as const },
      { title: "", spaceId: spaceA.id, kind: "article" as const },
    ];
    for (const item of createdDocs) {
      await sdk.documents.create({ ...item, tags: ["sort-fp210"], contentMarkdown: "sort test body" });
    }
    const extraTitles = Array.from({ length: 145 }, (_, i) => `z_pad_${String(145 - i).padStart(3, "0")}`);
    for (const title of extraTitles) {
      await sdk.documents.create({
        spaceId: spaceZ.id,
        kind: "article",
        title,
        tags: ["sort-fp210"],
        contentMarkdown: "pad",
      });
    }

    const titlePage1Res = await fetch(`${baseUrl}/api/v1/documents?tag=sort-fp210&sortBy=title&sortDir=asc&limit=7`);
    expect(titlePage1Res.status).toBe(200);
    const titlePage1 = (await titlePage1Res.json()) as {
      documents: { title: string }[];
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(titlePage1.hasMore).toBe(true);
    expect(titlePage1.nextCursor).toBeTruthy();
    // ASCII "z_pad_*" (0x7a) sorts strictly before non-ASCII "Éclair" (U+00C9) under UTF-8 BINARY collation.
    expect(titlePage1.documents.map((d) => d.title)).toEqual([
      "",
      "apple",
      "Banana",
      "z_pad_001",
      "z_pad_002",
      "z_pad_003",
      "z_pad_004",
    ]);

    const allSortedTitles: string[] = [];
    let cursor: string | null = null;
    for (;;) {
      const qs = new URLSearchParams({ tag: "sort-fp210", sortBy: "title", sortDir: "asc", limit: "60" });
      if (cursor) qs.set("cursor", cursor);
      const res = await fetch(`${baseUrl}/api/v1/documents?${qs.toString()}`);
      expect(res.status).toBe(200);
      const page = (await res.json()) as {
        documents: { title: string }[];
        hasMore: boolean;
        nextCursor: string | null;
      };
      allSortedTitles.push(...page.documents.map((d) => d.title));
      if (!page.hasMore) break;
      cursor = page.nextCursor;
      expect(cursor).toBeTruthy();
    }
    expect(allSortedTitles).toHaveLength(152);
    expect(allSortedTitles.slice(0, 3)).toEqual(["", "apple", "Banana"]);
    expect(allSortedTitles.slice(-4)).toEqual(["Éclair", "élan", "\uE000PUA", "🚀Rocket"]);

    // Cross-sort cursor rejection: using title/asc cursor with sortBy=space&sortDir=desc must 400.
    const crossSortRes = await fetch(
      `${baseUrl}/api/v1/documents?tag=sort-fp210&sortBy=space&sortDir=desc&limit=7&cursor=${encodeURIComponent(titlePage1.nextCursor!)}`,
    );
    expect(crossSortRes.status).toBe(400);

    // Space sort ASC places Alpha Space docs before Zeta Space docs
    const spaceRes = await fetch(`${baseUrl}/api/v1/documents?tag=sort-fp210&sortBy=space&sortDir=asc&limit=10`);
    expect(spaceRes.status).toBe(200);
    const spaceJson = (await spaceRes.json()) as { documents: { spaceId: string }[] };
    const firstAlpha = spaceJson.documents.findIndex((d) => d.spaceId === spaceA.id);
    const firstZeta = spaceJson.documents.findIndex((d) => d.spaceId === spaceZ.id);
    expect(firstAlpha).toBeGreaterThanOrEqual(0);
    if (firstZeta >= 0) expect(firstAlpha).toBeLessThan(firstZeta);
  });
});
