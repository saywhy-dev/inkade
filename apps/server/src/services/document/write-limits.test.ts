import { describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import {
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

const DOC_TAGS_MAX = 200;
const DOC_TAG_MAX_LEN = 120;
const DOC_TITLE_MAX = 300;
const TASK_TITLE_MAX = 1000;
const TASK_DESC_MAX = 200_000;
const TASK_TAGS_MAX = 100;

function uniqueTags(count: number, prefix = "tag"): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`);
}

function inlineTagsLine(count: number, prefix = "inline"): string {
  return uniqueTags(count, prefix).map((tag) => `#${tag}`).join(" ");
}

describe("R6 merged final-state write limits", () => {
  test("document create & update enforce merged explicit + inline tags, tag length, title, and multibyte UTF-16/UTF-8 body bounds", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-doc-create-update-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const spaceId = DEFAULT_SPACE_IDS.research;

    const titleAtLimit = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "标".repeat(DOC_TITLE_MAX),
      contentMarkdown: "ok",
    });
    expect(titleAtLimit.title).toHaveLength(DOC_TITLE_MAX);
    await expectInkadeError(
      instance.services.document.createDocument(owner, {
        spaceId,
        kind: "article",
        title: "标".repeat(DOC_TITLE_MAX + 1),
        contentMarkdown: "ok",
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    const doc199 = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "Merged 199",
      tags: uniqueTags(150, "exp"),
      contentMarkdown: inlineTagsLine(49, "inl"),
    });
    expect(doc199.tags).toHaveLength(DOC_TAGS_MAX - 1);

    const doc200 = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "Merged 200",
      tags: uniqueTags(150, "exp"),
      contentMarkdown: inlineTagsLine(50, "inl"),
    });
    expect(doc200.tags).toHaveLength(DOC_TAGS_MAX);

    await expectInkadeError(
      instance.services.document.createDocument(owner, {
        spaceId,
        kind: "article",
        title: "Merged 201",
        tags: uniqueTags(150, "exp"),
        contentMarkdown: inlineTagsLine(51, "inl"),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    const exactTag = "t".repeat(DOC_TAG_MAX_LEN);
    const okTagDoc = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "Tag Len 120",
      contentMarkdown: `#${exactTag}`,
    });
    expect(okTagDoc.tags).toContain(exactTag);
    await expectInkadeError(
      instance.services.document.createDocument(owner, {
        spaceId,
        kind: "article",
        title: "Tag Len 121",
        contentMarkdown: `#${"t".repeat(DOC_TAG_MAX_LEN + 1)}`,
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    await expectInkadeError(
      instance.services.document.updateDocument(owner, doc199.id, {
        tags: uniqueTags(152, "exp"),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    const unchanged = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc199.id);
    expect(unchanged?.tags).toHaveLength(DOC_TAGS_MAX - 1);

    const cjkLimit = "界".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH);
    expect(Buffer.byteLength(cjkLimit, "utf8")).toBe(DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES);
    const cjkDoc = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "CJK Exact",
      contentMarkdown: cjkLimit,
    });
    expect(cjkDoc.contentMarkdown.length).toBe(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH);
    await expectInkadeError(
      instance.services.document.createDocument(owner, {
        spaceId,
        kind: "article",
        title: "CJK Over",
        contentMarkdown: `${cjkLimit}界`,
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
  });

  test("scaffold & patch-section enforce assembled/merged final content and merged tags", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-scaffold-patch-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const spaceId = DEFAULT_SPACE_IDS.research;

    const oversizedChunk = "a".repeat(60_000);
    await expectInkadeError(
      instance.services.document.scaffoldDocument(owner, {
        spaceId,
        title: "Oversized Scaffold",
        tags: [],
        pinned: false,
        sections: Array.from({ length: 40 }, (_, i) => ({
          heading: `Section ${i}`,
          initialMarkdown: oversizedChunk,
        })),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    const baseHeading = "## Body\n\n";
    const baseText = `${baseHeading}${"b".repeat(1_500_000)}`;
    const doc = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "Patch Limit Target",
      contentMarkdown: baseText,
      tags: uniqueTags(180, "pre"),
    });
    const exactRemaining = DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH - baseText.length - 2;
    const patchedExact = await instance.services.document.patchDocumentSection(owner, doc.id, {
      headingPath: "Body",
      mode: "append",
      markdown: "p".repeat(exactRemaining),
      createIfMissing: false,
    });
    expect(patchedExact.version).toBe(doc.version + 1);

    await expectInkadeError(
      instance.services.document.patchDocumentSection(owner, doc.id, {
        headingPath: "Body",
        mode: "append",
        markdown: "x",
        createIfMissing: false,
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    const smallDoc = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "Patch Tags Target",
      contentMarkdown: "## Notes\n\nbase",
      tags: uniqueTags(180, "base"),
    });
    await expectInkadeError(
      instance.services.document.patchDocumentSection(owner, smallDoc.id, {
        headingPath: "Notes",
        mode: "append",
        markdown: inlineTagsLine(21, "add"),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    const afterReject = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, smallDoc.id);
    expect(afterReject?.version).toBe(smallDoc.version);
    expect(afterReject?.tags).toHaveLength(180);
  });

  test("task service enforces title, descriptionMarkdown, and quick-syntax merged tags boundaries", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-tasks-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const spaceId = DEFAULT_SPACE_IDS.inbox;

    const okTask = await instance.services.task.createTask(owner, {
      spaceId,
      title: "任".repeat(TASK_TITLE_MAX),
      descriptionMarkdown: "d".repeat(TASK_DESC_MAX),
      tags: uniqueTags(TASK_TAGS_MAX, "tk"),
      parseQuickSyntax: false,
    });
    expect(okTask.tags).toHaveLength(TASK_TAGS_MAX);

    await expectInkadeError(
      instance.services.task.createTask(owner, {
        spaceId,
        title: "t".repeat(TASK_TITLE_MAX + 1),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      instance.services.task.createTask(owner, {
        spaceId,
        title: "Desc over",
        descriptionMarkdown: "d".repeat(TASK_DESC_MAX + 1),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      instance.services.task.createTask(owner, {
        spaceId,
        title: "Quick tags #extra1 #extra2",
        tags: uniqueTags(TASK_TAGS_MAX - 1, "qt"),
        parseQuickSyntax: true,
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
  });

  test("HTTP document POST/PATCH accepts 1.2M and 2M CJK bodies and imported CJK docs stay editable", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-http-doc-cjk-",
      inMemory: true,
      localAutoAuth: true,
    });
    const owner = makeOwnerPrincipal();
    const spaceId = DEFAULT_SPACE_IDS.research;
    const createCjk = await instance.app.request("http://inkade.test/api/v1/documents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId,
        kind: "article",
        title: "HTTP 1.2M CJK",
        contentMarkdown: "界".repeat(1_200_000),
      }),
    });
    expect(createCjk.status).toBe(201);
    const created = (await createCjk.json()) as { document: { id: string } };
    const patchCjk = await instance.app.request(
      `http://inkade.test/api/v1/documents/${created.document.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contentMarkdown: "界".repeat(1_200_000) }),
      },
    );
    expect(patchCjk.status).toBe(200);
    const patched = (await patchCjk.json()) as { document: { contentMarkdown: string } };
    expect(patched.document.contentMarkdown).toHaveLength(1_200_000);

    const maxCjk = "界".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH);
    const createMax = await instance.app.request("http://inkade.test/api/v1/documents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId,
        kind: "article",
        title: "HTTP 2M CJK",
        contentMarkdown: maxCjk,
      }),
    });
    expect(createMax.status).toBe(201);
    const createdMax = (await createMax.json()) as { document: { id: string } };
    const patchMax = await instance.app.request(
      `http://inkade.test/api/v1/documents/${createdMax.document.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contentMarkdown: maxCjk }),
      },
    );
    expect(patchMax.status).toBe(200);

    const importedBody = "汉".repeat(1_200_000);
    const zip = zipSync(
      {
        "research/cjk-import.md": new TextEncoder().encode(
          `---\ntitle: Imported CJK\nkind: article\n---\n\n${importedBody}`,
        ),
      },
      { level: 0 },
    );
    const imported = await instance.services.importHub.commitImport(owner, {
      format: "obsidian",
      filename: "cjk-import.zip",
      payloadBase64: Buffer.from(zip).toString("base64"),
      conflictPolicy: "rename",
    });
    const importedId = imported.createdDocumentIds[0];
    expect(importedId).toBeDefined();
    const patchImported = await instance.app.request(
      `http://inkade.test/api/v1/documents/${importedId}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contentMarkdown: "汉".repeat(1_200_000) }),
      },
    );
    expect(patchImported.status).toBe(200);
  });

  test("updateDocument moves active space, persists normalized sourceMeta, and enforces outline merged tag limits", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-update-contract-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Move & SourceMeta",
      contentMarkdown: "body",
    });
    const moved = await instance.services.document.updateDocument(owner, doc.id, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      sourceMeta: { captureSource: "web_quick", captureClient: "inkade-web" },
    });
    expect(moved.spaceId).toBe(DEFAULT_SPACE_IDS.inbox);
    expect(moved.sourceMeta).toMatchObject({
      captureSource: "web_quick",
      captureClient: "inkade-web",
    });

    const outline = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-07-10");
    await instance.services.outline.createNode(owner, {
      documentId: outline.document.id,
      parentNodeId: null,
      contentMarkdown: inlineTagsLine(10, "ul"),
    });
    await expectInkadeError(
      instance.services.document.updateDocument(owner, outline.document.id, {
        tags: uniqueTags(191, "ue"),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
  });
});
