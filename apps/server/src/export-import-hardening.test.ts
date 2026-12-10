import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { parseHTML } from "linkedom";
import {
  asDocumentId,
  asOutlineNodeId,
  asPublicSiteId,
  asSpaceId,
  asUserId,
  importMarkdownWithFrontmatter,
  InkadeError,
  type OutlineNode,
  type PublicSiteDocDetail,
  type PublicSiteMeta,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  buildGardenFilenameMap,
  buildStaticGardenZip,
  renderGardenMarkdownToHtml,
} from "./lib/garden-export/index.ts";
import {
  buildImportedOutlineCreateOps,
  buildOutlineDocumentMarkdownForExport,
} from "./lib/outline-markdown.ts";
import { rewriteRelativeAttachmentReferences } from "./services/import/commit/attachments.ts";
import { parseObsidianBundle } from "./services/import/parsers/obsidian.ts";
import { parseImportBundle } from "./services/import/bundle.ts";
import { parseHtmlBundle } from "./services/import/parsers/html.ts";
import { parseNotionBundle } from "./services/import/parsers/notion.ts";
import { extractZipEntries } from "./services/import/payload.ts";
import {
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "./test/harness.ts";

registerAutoCleanup();

function makeGardenDoc(input: {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly backlinks?: PublicSiteDocDetail["backlinks"];
}): PublicSiteDocDetail {
  return {
    id: asDocumentId(input.id),
    spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    kind: "article",
    slug: input.slug,
    title: input.title,
    tags: ["garden"],
    excerpt: input.title,
    properties: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    contentMarkdown: input.contentMarkdown,
    backlinks: input.backlinks ?? [],
  };
}

const TEST_SITE_META: PublicSiteMeta = {
  id: asPublicSiteId("site_export_hardening_test"),
  slug: "hardening-garden",
  title: "Hardening Test Garden",
  subtitle: "CJK slugs, toggles, columns & wikilinks",
  sourceType: "space",
  sourceId: DEFAULT_SPACE_IDS.research,
  exposedFields: [],
  enableRss: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
};

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

describe("Workspace ZIP attachment round-trip", () => {
  test("ships attachment binaries and rebinds their URLs to the importing instance", async () => {
    const source = await startTestServer({ prefix: "inkade-export-attachments-source-" });
    const target = await startTestServer({ prefix: "inkade-export-attachments-target-" });

    const spaces = (await (
      await fetch(`${source.baseUrl}/api/v1/spaces`, {
        headers: { "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
      })
    ).json()) as { spaces?: { id?: string }[] };
    const spaceId = spaces.spaces?.[0]?.id ?? DEFAULT_SPACE_IDS.research;

    const form = new FormData();
    form.set("file", new Blob([TINY_PNG_BYTES], { type: "image/png" }), "diagram.png");
    const uploaded = (await (
      await fetch(`${source.baseUrl}/api/v1/attachments`, { method: "POST", body: form })
    ).json()) as { attachment?: { id?: string }; downloadUrl?: string };
    const oldId = uploaded.attachment?.id;
    const oldUrl = uploaded.downloadUrl;
    expect(oldId).toBeTruthy();
    expect(oldUrl).toBeTruthy();

    await fetch(`${source.baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
      },
      body: JSON.stringify({
        spaceId,
        kind: "article",
        title: "带图片的文章",
        contentMarkdown: `# 带图片的文章\n\n![架构图](${oldUrl})\n`,
      }),
    });

    const zipBytes = new Uint8Array(
      await (await fetch(`${source.baseUrl}/api/v1/export/zip`)).arrayBuffer(),
    );
    const entries = unzipSync(zipBytes);
    const mediaName = Object.keys(entries).find((name) => name.endsWith(`-${oldId}-diagram.png`) || name.includes(`_attachments/${oldId}-`));
    expect(mediaName).toBeTruthy();
    expect(new Uint8Array(entries[mediaName!]!)).toEqual(TINY_PNG_BYTES);
    const markdownName = Object.keys(entries).find(
      (name) => name.endsWith(".md") && strFromU8(entries[name]!).includes("带图片的文章"),
    );
    expect(markdownName).toBeTruthy();
    const exportedMarkdown = strFromU8(entries[markdownName!]!);
    expect(exportedMarkdown).not.toContain(oldUrl!);
    expect(exportedMarkdown).toContain(`_attachments/${oldId}-diagram.png`);

    const importRes = await fetch(`${target.baseUrl}/api/v1/import/commit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "obsidian",
        filename: "export.zip",
        payloadBase64: Buffer.from(zipBytes).toString("base64"),
        conflictPolicy: "rename",
      }),
    });
    expect(importRes.status).toBe(201);
    const imported = (await importRes.json()) as { attachmentIds?: string[] };
    expect(imported.attachmentIds?.length ?? 0).toBeGreaterThan(0);

    const list = (await (
      await fetch(`${target.baseUrl}/api/v1/documents?limit=50`, {
        headers: { "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
      })
    ).json()) as { documents?: { id?: string; title?: string }[] };
    const importedSummary = list.documents?.find((doc) => doc.title === "带图片的文章");
    expect(importedSummary?.id).toBeTruthy();
    const detail = (await (
      await fetch(`${target.baseUrl}/api/v1/documents/${importedSummary!.id}`, {
        headers: { "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
      })
    ).json()) as { document?: { contentMarkdown?: string } };
    const newUrl = /\/api\/v1\/attachments\/([^/)\s]+)\/download/.exec(
      detail.document?.contentMarkdown ?? "",
    )?.[0];
    expect(newUrl).toBeTruthy();
    expect(newUrl).not.toBe(oldUrl);
    expect(detail.document?.contentMarkdown).not.toContain("_attachments/");

    const download = await fetch(`${target.baseUrl}${newUrl!}`);
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(TINY_PNG_BYTES);
  });

  test("preserves the image extension when a filename begins with non-ASCII characters", async () => {
    const source = await startTestServer({ prefix: "inkade-export-cjk-source-" });
    const target = await startTestServer({ prefix: "inkade-export-cjk-target-" });

    const form = new FormData();
    form.set("file", new Blob([TINY_PNG_BYTES], { type: "image/png" }), "架构图.png");
    const uploaded = (await (
      await fetch(`${source.baseUrl}/api/v1/attachments`, { method: "POST", body: form })
    ).json()) as { attachment?: { id?: string }; downloadUrl?: string };
    const oldId = uploaded.attachment?.id;
    const oldUrl = uploaded.downloadUrl;
    expect(oldId).toBeTruthy();
    expect(oldUrl).toBeTruthy();

    const created = await fetch(`${source.baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
      },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "CJK attachment probe",
        contentMarkdown: `# CJK attachment probe\n\n![架构图](${oldUrl})\n`,
      }),
    });
    expect(created.status).toBe(201);

    const zipBytes = new Uint8Array(
      await (await fetch(`${source.baseUrl}/api/v1/export/zip`)).arrayBuffer(),
    );
    const entries = unzipSync(zipBytes);
    const mediaName = Object.keys(entries).find(
      (name) => name.startsWith(`_attachments/${oldId}-`) && name.endsWith(".png"),
    );
    expect(mediaName).toBeTruthy();
    expect(new Uint8Array(entries[mediaName!]!)).toEqual(TINY_PNG_BYTES);

    const importRes = await fetch(`${target.baseUrl}/api/v1/import/commit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "obsidian",
        filename: "export.zip",
        payloadBase64: Buffer.from(zipBytes).toString("base64"),
        conflictPolicy: "rename",
      }),
    });
    expect(importRes.status).toBe(201);

    const list = (await (
      await fetch(`${target.baseUrl}/api/v1/documents?limit=50`, {
        headers: { "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
      })
    ).json()) as { documents?: { id?: string; title?: string }[] };
    const importedSummary = list.documents?.find((doc) => doc.title === "CJK attachment probe");
    expect(importedSummary?.id).toBeTruthy();
    const detail = (await (
      await fetch(`${target.baseUrl}/api/v1/documents/${importedSummary!.id}`, {
        headers: { "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
      })
    ).json()) as { document?: { contentMarkdown?: string } };
    const body = detail.document?.contentMarkdown ?? "";
    expect(body).not.toContain("_attachments/");
    const newUrl = /\/api\/v1\/attachments\/([^/)\s]+)\/download/.exec(body)?.[0];
    expect(newUrl).toBeTruthy();
    const download = await fetch(`${target.baseUrl}${newUrl!}`);
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(TINY_PNG_BYTES);
  });
});

describe("Import rename conflict policy", () => {
  test("suffixes titles that collide inside one import packet", async () => {
    const server = await startTestServer({ prefix: "inkade-import-rename-" });
    const encoder = new TextEncoder();
    const packet = zipSync({
      "one/same.md": encoder.encode("---\ntitle: Duplicate Title\n---\nfirst body\n"),
      "two/same.md": encoder.encode("---\ntitle: Duplicate Title\n---\nsecond body\n"),
    });

    const importRes = await fetch(`${server.baseUrl}/api/v1/import/commit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "obsidian",
        filename: "dupes.zip",
        payloadBase64: Buffer.from(packet).toString("base64"),
        conflictPolicy: "rename",
      }),
    });
    expect(importRes.status).toBe(201);

    const list = (await (
      await fetch(`${server.baseUrl}/api/v1/documents?limit=100`, {
        headers: { "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
      })
    ).json()) as { documents?: { title?: string }[] };
    const titles = (list.documents ?? [])
      .map((doc) => doc.title)
      .filter((title): title is string => Boolean(title?.startsWith("Duplicate Title")))
      .sort();
    expect(titles).toEqual(["Duplicate Title", "Duplicate Title (2)"]);
  });
});

describe("Workspace ZIP outline shape round-trip", () => {
  test("preserves kind, createdAt, hierarchy, and checked task state", async () => {
    const source = await startTestServer({ prefix: "inkade-export-shape-source-" });
    const target = await startTestServer({ prefix: "inkade-export-shape-target-" });
    const createdAt = "2024-01-02T03:04:05.000Z";
    const jsonHeaders = {
      "content-type": "application/json",
      "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
    };

    const spaces = (await (
      await fetch(`${source.baseUrl}/api/v1/spaces`, { headers: jsonHeaders })
    ).json()) as { spaces?: { id?: string; slug?: string }[] };
    const dailySpaceId = spaces.spaces?.find((space) => space.slug === "daily")?.id;
    expect(dailySpaceId).toBeTruthy();

    const created = (await (
      await fetch(`${source.baseUrl}/api/v1/documents`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({
          spaceId: dailySpaceId,
          kind: "outline",
          title: "Outline · 结构测试",
          contentMarkdown: "",
        }),
      })
    ).json()) as { document?: { id?: string; kind?: string } };
    const documentId = created.document?.id;
    expect(documentId).toBeTruthy();
    expect(created.document?.kind).toBe("outline");

    const rootNode = (await (
      await fetch(`${source.baseUrl}/api/v1/outline-nodes`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({
          documentId,
          parentNodeId: null,
          contentMarkdown: "顶层任务",
          checked: false,
        }),
      })
    ).json()) as { node?: { id?: string } };
    expect(rootNode.node?.id).toBeTruthy();
    await fetch(`${source.baseUrl}/api/v1/outline-nodes`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        documentId,
        parentNodeId: rootNode.node!.id,
        contentMarkdown: "子任务",
        checked: true,
        scheduledDate: "2026-05-01",
      }),
    });

    const db = new Database(source.dbPath);
    db.query("UPDATE documents SET created_at = ? WHERE id = ?").run(createdAt, documentId!);
    db.close();

    const zipBytes = new Uint8Array(
      await (await fetch(`${source.baseUrl}/api/v1/export/zip`)).arrayBuffer(),
    );
    const imported = await fetch(`${target.baseUrl}/api/v1/import/commit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "obsidian",
        filename: "export.zip",
        payloadBase64: Buffer.from(zipBytes).toString("base64"),
        conflictPolicy: "rename",
      }),
    });
    expect(imported.status).toBe(201);

    const list = (await (
      await fetch(`${target.baseUrl}/api/v1/documents?limit=50`, { headers: jsonHeaders })
    ).json()) as { documents?: { id?: string; title?: string }[] };
    const summary = list.documents?.find((doc) => doc.title === "Outline · 结构测试");
    expect(summary?.id).toBeTruthy();
    const detail = (await (
      await fetch(`${target.baseUrl}/api/v1/documents/${summary!.id}`, { headers: jsonHeaders })
    ).json()) as {
      document?: { kind?: string; createdAt?: string; contentMarkdown?: string };
      nodes?: {
        id?: string;
        parentNodeId?: string | null;
        contentMarkdown?: string;
        checked?: boolean | null;
        scheduledDate?: string | null;
      }[];
    };

    expect(detail.document?.kind).toBe("outline");
    expect(detail.document?.createdAt).toBe(createdAt);
    const nodes = detail.nodes ?? [];
    expect(nodes.length).toBe(2);
    const root = nodes.find((node) => node.contentMarkdown === "顶层任务");
    const child = nodes.find((node) => node.contentMarkdown === "子任务");
    expect(root?.checked).toBe(false);
    expect(child?.parentNodeId).toBe(root?.id);
    expect(child?.checked).toBe(true);
    expect(child?.scheduledDate).toBe("2026-05-01");
    expect(detail.document?.contentMarkdown).not.toContain("kind: outline");
    expect(detail.document?.contentMarkdown).not.toContain("createdAt:");
  });
});

describe("Imported outline task fidelity", () => {
  test("keeps plain formatted bullets unchecked-free with Markdown intact, and tasks checked", () => {
    const documentId = asDocumentId("doc_import_outline_tasks");
    const actorId = asUserId("usr_import_test");
    const markdown = [
      "- **Bold** with [[Link]] and `code`",
      "- [ ] Task **bold** ⏳2026-05-01",
      "- [x] Done with [[Wikilink]]",
    ].join("\n");

    const ops = buildImportedOutlineCreateOps(documentId, markdown, "human", actorId);
    expect(ops).toHaveLength(3);

    const plain = ops[0];
    expect(plain?.op).toBe("create");
    if (plain?.op !== "create") throw new Error("expected a create op");
    expect(plain.checked).toBeNull();
    expect(plain.contentMarkdown).toBe("**Bold** with [[Link]] and `code`");

    const openTask = ops[1];
    if (openTask?.op !== "create") throw new Error("expected a create op");
    expect(openTask.checked).toBe(false);
    expect(openTask.dueDate).toBe("2026-05-01");
    expect(openTask.contentMarkdown).toBe("Task **bold**");

    const doneTask = ops[2];
    if (doneTask?.op !== "create") throw new Error("expected a create op");
    expect(doneTask.checked).toBe(true);
    expect(doneTask.contentMarkdown).toBe("Done with [[Wikilink]]");
  });

  test("round-trips outline notes and full task metadata without phantom nodes or token leakage", () => {
    const documentId = asDocumentId("doc_outline_roundtrip");
    const actorId = asUserId("usr_outline_roundtrip");
    const makeNode = (input: {
      readonly id: string;
      readonly parentNodeId: string | null;
      readonly contentMarkdown: string;
      readonly checked: boolean | null;
      readonly orderKey: string;
    }): OutlineNode => ({
      id: asOutlineNodeId(input.id),
      documentId,
      parentNodeId: input.parentNodeId ? asOutlineNodeId(input.parentNodeId) : null,
      orderKey: input.orderKey,
      contentMarkdown: input.contentMarkdown,
      contentText: input.contentMarkdown,
      noteMarkdown: input.id === "nod_roundtrip_root" ? "备注甲\n备注乙" : undefined,
      noteText: input.id === "nod_roundtrip_root" ? "备注甲 备注乙" : undefined,
      checked: input.checked,
      collapsed: input.id === "nod_roundtrip_root",
      authorType: "human",
      authorId: actorId,
      sourceBindingId: null,
      priority: input.id === "nod_roundtrip_root" ? "p2" : null,
      scheduledDate: input.id === "nod_roundtrip_root" ? "2026-05-01" : null,
      scheduledSlot: input.id === "nod_roundtrip_root" ? "evening" : null,
      scheduledStartMin: input.id === "nod_roundtrip_root" ? 600 : null,
      dueDate: input.id === "nod_roundtrip_root" ? "2026-05-02" : null,
      durationMin: input.id === "nod_roundtrip_root" ? 45 : null,
      recurrenceRule: input.id === "nod_roundtrip_root" ? "daily" : null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      deletedAt: null,
    });
    const nodes = [
      makeNode({
        id: "nod_roundtrip_root",
        parentNodeId: null,
        contentMarkdown: "任务带备注",
        checked: false,
        orderKey: "a0",
      }),
      makeNode({
        id: "nod_roundtrip_child",
        parentNodeId: "nod_roundtrip_root",
        contentMarkdown: "真实子任务",
        checked: true,
        orderKey: "a0V",
      }),
    ];

    const markdown = buildOutlineDocumentMarkdownForExport("", nodes);
    const ops = buildImportedOutlineCreateOps(documentId, markdown, "human", actorId);
    expect(ops).toHaveLength(2);
    const root = ops[0];
    const child = ops[1];
    if (root?.op !== "create" || child?.op !== "create") {
      throw new Error("expected create ops");
    }
    expect(root.noteMarkdown).toBe("备注甲\n备注乙");
    expect(root.contentMarkdown).toBe("任务带备注");
    expect(root.checked).toBe(false);
    expect(root.collapsed).toBe(true);
    expect(root.durationMin).toBe(45);
    expect(root.scheduledStartMin).toBe(600);
    expect(root.scheduledSlot).toBe("evening");
    expect(root.priority).toBe("p2");
    expect(root.scheduledDate).toBe("2026-05-01");
    expect(root.dueDate).toBe("2026-05-02");
    expect(root.recurrenceRule).toBe("daily");
    expect(root.contentMarkdown).not.toContain("inkade:");
    expect(root.contentMarkdown).not.toContain("⏰");
    expect(root.contentMarkdown).not.toContain("~");
    expect(child.parentNodeId).toBe(root.tempId);
    expect(child.contentMarkdown).toBe("真实子任务");
    expect(child.checked).toBe(true);
  });
});

describe("Inkade workspace ZIP space-tree fidelity", () => {
  test("restores root spaces and display names from the export manifest", async () => {
    const source = await startTestServer({ prefix: "inkade-space-manifest-source-" });
    const target = await startTestServer({ prefix: "inkade-space-manifest-target-" });
    const headers = {
      "content-type": "application/json",
      "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
    };

    const sourceSpaces = (await (
      await fetch(`${source.baseUrl}/api/v1/spaces`, { headers })
    ).json()) as { spaces?: { id?: string; name?: string }[] };
    const research = sourceSpaces.spaces?.find((space) => space.name === "Research");
    expect(research?.id).toBeTruthy();
    const childRes = await fetch(`${source.baseUrl}/api/v1/spaces`, {
      method: "POST",
      headers,
      body: JSON.stringify({ parentId: research!.id, name: "SubSpace" }),
    });
    expect(childRes.status).toBe(201);
    const child = (await childRes.json()) as { space: { id: string } };

    const created = await fetch(`${source.baseUrl}/api/v1/documents`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        spaceId: child.space.id,
        kind: "article",
        title: "Manifest Nested Doc",
        contentMarkdown: "body\n",
      }),
    });
    expect(created.status).toBe(201);

    const zipBytes = new Uint8Array(
      await (await fetch(`${source.baseUrl}/api/v1/export/zip`)).arrayBuffer(),
    );
    const entries = unzipSync(zipBytes);
    const manifestBytes = entries["_inkade/spaces.json"];
    expect(manifestBytes).toBeTruthy();
    const manifest = JSON.parse(strFromU8(manifestBytes!)) as {
      slugPath: string;
      name: string;
    }[];
    expect(manifest.find((space) => space.slugPath === "research/subspace")?.name).toBe(
      "SubSpace",
    );

    const importRes = await fetch(`${target.baseUrl}/api/v1/import/commit`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        format: "obsidian",
        filename: "export.zip",
        payloadBase64: Buffer.from(zipBytes).toString("base64"),
        conflictPolicy: "rename",
      }),
    });
    expect(importRes.status).toBe(201);

    const targetSpaces = (await (
      await fetch(`${target.baseUrl}/api/v1/spaces`, { headers })
    ).json()) as { spaces?: { id?: string; name?: string; parentId?: string | null }[] };
    const spaces = targetSpaces.spaces ?? [];
    const rootResearch = spaces.find((space) => space.name === "Research");
    expect(rootResearch?.id).toBeTruthy();
    const nestedResearch = spaces.find(
      (space) =>
        space.name?.toLowerCase() === "research" && space.parentId === rootResearch!.id,
    );
    expect(nestedResearch).toBeUndefined();
    expect(spaces.some((space) => space.name === "SubSpace")).toBe(true);
  });
});

describe("Obsidian import fidelity", () => {
  test("preserves sourceUrl and rewrites attachment links that carry a title", () => {
    const encoder = new TextEncoder();
    const markdown = [
      "---",
      "title: Sourced Note",
      "sourceUrl: https://example.com/notes/sourced",
      "---",
      "",
      '![架构](_attachments/img.png "Diagram") and [spec](_attachments/a.pdf \'Spec\')',
    ].join("\n");
    const bundle = parseObsidianBundle(
      [{ path: "notes/sourced.md", bytes: encoder.encode(markdown) }],
      [],
    );
    const candidate = bundle.docs[0];
    expect(candidate?.sourceUrl).toBe("https://example.com/notes/sourced");
    expect(candidate?.relativeAttachmentRefs).toContain("_attachments/img.png");
    expect(candidate?.relativeAttachmentRefs).toContain("_attachments/a.pdf");
    if (!candidate) throw new Error("expected an Obsidian document candidate");

    const rewritten = rewriteRelativeAttachmentReferences(candidate.markdownBody, candidate, new Map([
      ["_attachments/img.png", { url: "/api/v1/attachments/att_img/download", filename: "img.png" }],
      ["_attachments/a.pdf", { url: "/api/v1/attachments/att_pdf/download", filename: "a.pdf" }],
    ]));
    expect(rewritten).toContain('![架构](/api/v1/attachments/att_img/download "Diagram")');
    expect(rewritten).toContain("[spec](/api/v1/attachments/att_pdf/download 'Spec')");
  });
});

describe("Export & Import Hardening: Lossless --- dividers, CJK garden slugs, nested Notion ZIPs & HTML charsets", () => {
  test("preserves leading --- dividers and paragraphs in both Markdown and DOCX exports", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-export-dividers-" });
    const sdk = createInkadeClient({ baseUrl });

    const cases = [
      {
        title: "Leading Divider Then Two Paragraphs",
        markdown: "---\n\nBody paragraph 1\n\nBody paragraph 2",
        expectedTexts: ["Body paragraph 1", "Body paragraph 2"],
        minDividers: 1,
      },
      {
        title: "Divider Wrapped Intro Paragraph",
        markdown: "---\n\nIntro paragraph.\n\n---\n\nMain body.",
        expectedTexts: ["Intro paragraph.", "Main body."],
        minDividers: 2,
      },
      {
        title: "Double Empty Leading Dividers",
        markdown: "---\n---\n\nKeep both dividers.",
        expectedTexts: ["Keep both dividers."],
        minDividers: 2,
      },
      {
        title: "Real Frontmatter Followed By Leading Divider",
        markdown: "---\ncustomNote: keep-me\n---\n\n---\n\nAfter real FM.\n\n---\n\nTail section.",
        expectedTexts: ["After real FM.", "Tail section."],
        minDividers: 2,
      },
    ] as const;

    for (const c of cases) {
      const created = await sdk.documents.create({
        spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
        kind: "article",
        title: c.title,
        contentMarkdown: c.markdown,
      });

      const exportedMd = await sdk.documents.exportMarkdown(created.id);
      const reimported = importMarkdownWithFrontmatter(exportedMd);
      expect(reimported.bodyMarkdown.trimStart().startsWith("---")).toBe(true);
      for (const expected of c.expectedTexts) {
        expect(reimported.bodyMarkdown).toContain(expected);
      }

      const docxBytes = await sdk.documents.exportDocx(created.id);
      const docXml = strFromU8(unzipSync(docxBytes)["word/document.xml"]!);
      for (const expected of c.expectedTexts) {
        expect(docXml).toContain(expected);
      }
      const pBdrMatches = docXml.match(/<w:pBdr>/g) ?? [];
      expect(pBdrMatches.length).toBeGreaterThanOrEqual(c.minDividers);
      expect(docXml).not.toContain("keep-me");
    }

    // Broken YAML frontmatter in source markdown must not crash Markdown export
    const brokenFmDoc = await sdk.documents.create({
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "article",
      title: "Broken YAML Frontmatter",
      contentMarkdown: "---\nfoo: [unclosed\n---\n\nSurviving body text.",
    });
    const brokenExportMd = await sdk.documents.exportMarkdown(brokenFmDoc.id);
    expect(brokenExportMd).toContain("Surviving body text.");
  });

  test("deduplicates CJK & colliding slugs deterministically and resolves every wikilink/nav/backlink to exact filenames", async () => {
    const docApiDocs = makeGardenDoc({
      id: "doc_cjk_api_docs_1",
      slug: "api-文档",
      title: "API 文档",
      contentMarkdown: "See [[API 指南]] and [[设计规范|Design Spec]] and [[Index]].",
    });
    const docApiGuide = makeGardenDoc({
      id: "doc_cjk_api_guide_2",
      slug: "api-指南",
      title: "API 指南",
      contentMarkdown: "Back to [[API 文档]].",
      backlinks: [{ id: docApiDocs.id, slug: docApiDocs.slug, title: docApiDocs.title, excerpt: "" }],
    });
    const docDesign = makeGardenDoc({
      id: "doc_cjk_design_3",
      slug: "设计规范",
      title: "设计规范",
      contentMarkdown: "Pure CJK slug doc linking [[架构方案]].",
    });
    const docArch = makeGardenDoc({
      id: "doc_cjk_arch_4",
      slug: "架构方案",
      title: "架构方案",
      contentMarkdown: "Second pure CJK slug doc.",
    });
    const docIndex = makeGardenDoc({
      id: "doc_reserved_idx_5",
      slug: "index",
      title: "Index",
      contentMarkdown: "Must not overwrite site index.html.",
    });

    const allDocs = [docApiDocs, docApiGuide, docDesign, docArch, docIndex];
    const filenameMap = buildGardenFilenameMap(allDocs);
    const filenames = [...filenameMap.values()];
    expect(new Set(filenames).size).toBe(allDocs.length);
    expect(filenameMap.get(docIndex.id)).not.toBe("index.html");

    const zipResult = await buildStaticGardenZip({
      site: TEST_SITE_META,
      spaces: [
        {
          id: asSpaceId(DEFAULT_SPACE_IDS.research),
          parentId: null,
          name: "Research",
          slug: "research",
        },
      ],
      schemaFields: [],
      docs: allDocs.map((detail) => ({ detail })),
    });

    const archive = unzipSync(zipResult.bytes);
    expect(archive["index.html"]).toBeDefined();
    for (const fname of filenames) {
      expect(archive[fname]).toBeDefined();
    }

    const indexHtml = strFromU8(archive["index.html"]!);
    expect(indexHtml).toContain("Hardening Test Garden");
    expect(indexHtml).toContain("API 文档");
    expect(indexHtml).toContain("API 指南");

    const apiDocsHtml = strFromU8(archive[filenameMap.get(docApiDocs.id)!]!);
    expect(apiDocsHtml).toContain(`href="./${filenameMap.get(docApiGuide.id)}"`);
    expect(apiDocsHtml).toContain(`href="./${filenameMap.get(docDesign.id)}"`);
    expect(apiDocsHtml).toContain(`href="./${filenameMap.get(docIndex.id)}"`);

    const apiGuideHtml = strFromU8(archive[filenameMap.get(docApiGuide.id)!]!);
    expect(apiGuideHtml).toContain(`href="./${filenameMap.get(docApiDocs.id)}"`);
  });

  test("renders <details>/<summary> toggles and <!-- inkade:columns --> safely without relaxing XSS protections", async () => {
    const targetDoc = makeGardenDoc({
      id: "doc_target_col",
      slug: "target-note",
      title: "Target Note",
      contentMarkdown: "Target",
    });

    const md = [
      "<details>",
      "<summary>Release <b>Notes</b> &amp; Checklist</summary>",
      "",
      "Link to [[Target Note]] inside toggle.",
      "",
      "<details open>",
      "<summary>Nested Toggle</summary>",
      "Inline nested body with **bold**.",
      "</details>",
      "",
      "</details>",
      "",
      '<details data-open="false" onclick="alert(1)">',
      "<summary><img src=x onerror=alert(2)>Safe Summary</summary>",
      "",
      "<script>alert(3)</script>",
      "",
      "[bad](javascript:alert(4)) [blob](blob:https://evil.example/uuid) Safe body.",
      "",
      "</details>",
      "",
      "<!-- inkade:columns -->",
      "",
      "### Left Column",
      "",
      "Left links to [[Target Note]].",
      "",
      "<!-- inkade:col -->",
      "",
      "### Right Column",
      "",
      "```ts",
      "export const colReady = true;",
      "```",
      "",
      "<!-- /inkade:columns -->",
    ].join("\n");

    const html = await renderGardenMarkdownToHtml(md, { allDocs: [targetDoc] });
    const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);

    expect(html).toContain('<details class="garden-details">');
    expect(html).toContain('<details class="garden-details" open>');
    expect(html).toMatch(/<summary>Release Notes (?:&amp;|&#x26;) Checklist<\/summary>/);
    expect(html).toContain("<summary>Nested Toggle</summary>");
    expect(html).toContain("<summary>Safe Summary</summary>");
    expect(html).toContain("Safe body.");
    expect(html).toContain('<div class="garden-columns">');
    expect(html).toContain('<div class="garden-column">');
    expect(html).toContain("Left Column");
    expect(html).toContain("Right Column");
    expect(html).toContain("colReady");
    expect(html).toContain('href="./target-note.html"');

    // DOM-level XSS verification: zero <script>, zero on* handlers, and safe href/src allowlist
    expect(document.querySelectorAll("script")).toHaveLength(0);
    for (const el of Array.from(document.querySelectorAll("*"))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.toLowerCase().startsWith("on")).toBe(false);
        if (attr.name.toLowerCase() === "href" || attr.name.toLowerCase() === "src") {
          const normalized = attr.value.trim().toLowerCase();
          expect(normalized.startsWith("javascript:")).toBe(false);
          expect(normalized.startsWith("blob:")).toBe(false);
        }
      }
    }
  });

  test("never rewrites [[wikilinks]] inside ~~~, ````, 4-space indented, tab-indented, or multi-line inline code", async () => {
    const apiDoc = makeGardenDoc({
      id: "doc_api_ref",
      slug: "api-文档",
      title: "API 文档",
      contentMarkdown: "API body",
    });

    const md = [
      "Prose link to [[API 文档]] should rewrite.",
      "",
      "```ts",
      'const fenced = "[[API 文档]]";',
      "```",
      "",
      "~~~markdown",
      "Tilde fence keeps [[API 文档]] literal.",
      "~~~",
      "",
      "````md",
      "```",
      "Four-backtick fence keeps [[API 文档]] literal.",
      "```",
      "````",
      "",
      "    // 4-space indented code keeps [[API 文档]] literal",
      '    const indented = "[[API 文档]]";',
      "",
      "\t// tab-indented code keeps [[API 文档]] literal",
      "",
      "Inline code `[[API 文档]]` and multi-line",
      "``code",
      "[[API 文档]]",
      "span`` stay literal.",
    ].join("\n");

    const html = await renderGardenMarkdownToHtml(md, { allDocs: [apiDoc] });

    const anchorMatches = html.match(/href="\.\/api\.html"/g) ?? [];
    expect(anchorMatches).toHaveLength(1);
    const literalMatches = html.match(/\[\[API 文档\]\]/g) ?? [];
    expect(literalMatches.length).toBeGreaterThanOrEqual(7);
  });

  test("extracts nested Notion ZIP archives cleanly while enforcing depth, cumulative limits, and path safety", () => {
    const deepZip = zipSync({
      "Runbook abcdef0123456789abcdef0123456789.md": new TextEncoder().encode(
        "# Runbook\n\nNested level 2 content.",
      ),
    });
    const subWorkspaceZip = zipSync({
      "Tracker 1234567890abcdef1234567890abcdef.csv": new TextEncoder().encode(
        "Name,Status\nRelease,Ready\n",
      ),
      "API Spec fedcba9876543210fedcba9876543210.md": new TextEncoder().encode(
        "# API Spec\n\nFrom nested archive.",
      ),
      "assets/arch.png": TINY_PNG_BYTES,
      "Ops a1b2c3d4e5f6789012345678901234ef.zip": deepZip,
    });
    const outerNotionZip = zipSync({
      "Root Overview 00112233445566778899aabbccddeeff.md": new TextEncoder().encode(
        "# Root Overview\n\nTop-level page.",
      ),
      "Specs 99887766554433221100ffeeddccbbaa.zip": subWorkspaceZip,
    });

    const bundle = parseImportBundle({
      format: "notion",
      filename: "notion-export.zip",
      payloadBase64: Buffer.from(outerNotionZip).toString("base64"),
      defaultTags: ["notion-nested"],
    });

    const titles = bundle.docs.map((d) => d.title);
    expect(titles).toContain("Root Overview");
    expect(titles).toContain("API Spec");
    expect(titles).toContain("Release");
    expect(titles).toContain("Runbook");
    expect(bundle.attachments).toHaveLength(1);
    expect(bundle.attachments[0]?.filename).toBe("arch.png");
    expect(bundle.schemas.length).toBeGreaterThanOrEqual(1);

    const runbookDoc = bundle.docs.find((d) => d.title === "Runbook");
    expect(runbookDoc?.folderSegments).toEqual(["Specs", "Ops"]);

    const directBundle = parseNotionBundle(
      [{ path: "Specs 99887766554433221100ffeeddccbbaa.zip", bytes: subWorkspaceZip }],
      [],
    );
    expect(directBundle.docs.some((d) => d.title === "API Spec")).toBe(true);
    expect(directBundle.docs.some((d) => d.title === "Runbook")).toBe(true);

    // Exceeding nesting depth (4 levels > max 3) fails safely with InkadeError
    let layer = zipSync({ "leaf.md": new TextEncoder().encode("too deep") });
    for (let d = 4; d >= 1; d -= 1) {
      layer = zipSync({ [`level${d}.zip`]: layer });
    }
    expect(() =>
      parseImportBundle({
        format: "notion",
        filename: "too-deep.zip",
        payloadBase64: Buffer.from(layer).toString("base64"),
      }),
    ).toThrow(/nesting depth/i);

    const siblingA = zipSync({
      "a1.md": new TextEncoder().encode("A".repeat(400)),
      "a2.md": new TextEncoder().encode("A".repeat(400)),
    });
    const siblingB = zipSync({
      "b1.md": new TextEncoder().encode("B".repeat(400)),
      "b2.md": new TextEncoder().encode("B".repeat(400)),
    });
    const combinedZip = zipSync({ "s1.zip": siblingA, "s2.zip": siblingB });

    expect(() =>
      extractZipEntries(combinedZip, { expandNestedZips: true, maxEntries: 5 }),
    ).toThrow(InkadeError);
    expect(() =>
      extractZipEntries(combinedZip, { expandNestedZips: true, maxTotalBytes: 1500 }),
    ).toThrow(InkadeError);

    const evilInner = zipSync({ "../../etc/passwd": new TextEncoder().encode("root:x:0:0") });
    const evilOuter = zipSync({ "evil.zip": evilInner });
    expect(() =>
      extractZipEntries(evilOuter, { expandNestedZips: true }),
    ).toThrow(/unsafe entry path/i);
  });

  test("sniffs <meta charset>, http-equiv Content-Type, BOM, and decodes GBK/Big5/Shift_JIS without mojibake", () => {
    const enc = new TextEncoder();
    const gbkTitle = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4, 0xce, 0xc4, 0xb5, 0xb5]); // 中文文档
    const gbkBody = new Uint8Array([0xb2, 0xe2, 0xca, 0xd4, 0xc4, 0xda, 0xc8, 0xdd]); // 测试内容
    const gbkHtmlBytes = concatBytes(
      enc.encode('<!doctype html><html><head><!-- <meta charset="windows-1252"> --><meta charset="gbk"><title>'),
      gbkTitle,
      enc.encode("</title></head><body><article><h1>"),
      gbkTitle,
      enc.encode("</h1><p>"),
      gbkBody,
      enc.encode("</p></article></body></html>"),
    );

    const gbkBundle = parseImportBundle({
      format: "html",
      filename: "gbk-note.html",
      payloadBase64: Buffer.from(gbkHtmlBytes).toString("base64"),
      defaultTags: ["legacy-gbk"],
    });
    expect(gbkBundle.docs).toHaveLength(1);
    expect(gbkBundle.docs[0]?.title).toBe("中文文档");
    expect(gbkBundle.docs[0]?.markdownBody).toContain("测试内容");
    expect(gbkBundle.docs[0]?.markdownBody).not.toContain("\uFFFD");

    const httpEquivGbkBytes = concatBytes(
      enc.encode('<html><head><meta content="text/html; charset=gbk" http-equiv="Content-Type"><title>'),
      gbkTitle,
      enc.encode("</title></head><body><p>"),
      gbkBody,
      enc.encode("</p></body></html>"),
    );
    const httpEquivRes = parseHtmlBundle([{ path: "legacy.htm", bytes: httpEquivGbkBytes }], []);
    expect(httpEquivRes.docs[0]?.title).toBe("中文文档");
    expect(httpEquivRes.docs[0]?.markdownBody).toContain("测试内容");

    const big5Bytes = concatBytes(
      enc.encode("<html><head><meta charset=big5><title>"),
      new Uint8Array([0xa4, 0xa4, 0xa4, 0xe5, 0xb4, 0xfa, 0xb8, 0xd5]), // 中文測試
      enc.encode("</title></head><body><p>"),
      new Uint8Array([0xa4, 0xa4, 0xa4, 0xe5, 0xb4, 0xfa, 0xb8, 0xd5]),
      enc.encode("</p></body></html>"),
    );
    const sjisBytes = concatBytes(
      enc.encode('<html><head><meta charset="shift_jis"><title>'),
      new Uint8Array([0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]), // 日本語
      enc.encode("</title></head><body><p>"),
      new Uint8Array([0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]),
      enc.encode("</p></body></html>"),
    );
    const htmlZip = zipSync({
      "tw.html": big5Bytes,
      "jp.html": sjisBytes,
    });
    const zipHtmlBundle = parseImportBundle({
      format: "html",
      filename: "multilingual.zip",
      payloadBase64: Buffer.from(htmlZip).toString("base64"),
    });
    expect(zipHtmlBundle.docs.map((d) => d.title)).toEqual(["日本語", "中文測試"]);

    const unknownCharsetBytes = enc.encode(
      '<html><head><meta charset="not-a-valid-encoding-xyz"><title>Fallback Title</title></head><body><p>UTF-8 文本</p></body></html>',
    );
    const fallbackRes = parseHtmlBundle([{ path: "fallback.html", bytes: unknownCharsetBytes }], []);
    expect(fallbackRes.docs[0]?.title).toBe("Fallback Title");
    expect(fallbackRes.docs[0]?.markdownBody).toContain("UTF-8 文本");
  });
});
