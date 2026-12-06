import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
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

    const res = await fetch(`${baseUrl}/api/v1/documents?trashedOnly=true&limit=50&offset=0`);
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

  test("GET /api/v1/tasks paginates 550 tasks across 2 pages with accurate total and hasMore", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-sz16-tasks-",
      localAutoAuth: true,
    });
    const sdk = createInkadeClient({ baseUrl });

    const outline = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "550 Tasks Outline",
      contentMarkdown: "",
    });

    await sdk.outlineNodes.batch({
      documentId: outline.id,
      operations: Array.from({ length: 500 }, (_, i) => ({
        op: "create" as const,
        contentMarkdown: `Paginated Task ${String(i).padStart(3, "0")}`,
        checked: false,
      })),
    });
    await sdk.outlineNodes.batch({
      documentId: outline.id,
      operations: Array.from({ length: 50 }, (_, i) => ({
        op: "create" as const,
        contentMarkdown: `Paginated Task ${String(500 + i).padStart(3, "0")}`,
        checked: false,
      })),
    });

    const page1Res = await fetch(`${baseUrl}/api/v1/tasks?status=all&limit=500&offset=0`);
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      readonly tasks: readonly { readonly taskId: string }[];
      readonly total?: number;
      readonly hasMore?: boolean;
    };
    expect(page1.tasks.length).toBe(500);
    expect(page1.total).toBe(550);
    expect(page1.hasMore).toBe(true);

    const page2Res = await fetch(`${baseUrl}/api/v1/tasks?status=all&limit=500&offset=500`);
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      readonly tasks: readonly { readonly taskId: string }[];
      readonly total?: number;
      readonly hasMore?: boolean;
    };
    expect(page2.tasks.length).toBe(50);
    expect(page2.total).toBe(550);
    expect(page2.hasMore).toBe(false);

    const allTaskIds = new Set([
      ...page1.tasks.map((t) => t.taskId),
      ...page2.tasks.map((t) => t.taskId),
    ]);
    expect(allTaskIds.size).toBe(550);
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
      documentId: boundDoc.id,
      externalThreadId: "ext_sz16_1",
      title: "SZ-16 Thread",
      adeKind: "codex",
    });

    const bindings = await sdk.threadBindings.list();
    expect(bindings.length).toBe(1);
    expect(bindings[0]?.documentId).toBe(boundDoc.id);
    expect(bindings[0]?.documentTitle).toBe("Bound Early Document Beyond 300");
  });
});
