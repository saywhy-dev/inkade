import { describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

const DOC_TITLE_MAX = 300;

function uniqueTags(count: number, prefix = "tag"): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`);
}

function zipMarkdown(files: Record<string, string>): string {
  const enc = new TextEncoder();
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, enc.encode(v)]))),
  ).toString("base64");
}

describe("R6 import merged final-state write limits", () => {
  test("import rejects over-limit title, rename suffix overflow, merged tags on create/overwrite, frontmatter-expanded body, and ZIP bomb with zero partial writes", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-import-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const spaceId = DEFAULT_SPACE_IDS.research;

    const docsCount = async () =>
      (
        await instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, {
          includeTrashed: true,
          limit: null,
        })
      ).length;
    const before = await docsCount();

    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "title-over.zip",
        targetSpaceId: spaceId,
        payloadBase64: zipMarkdown({
          "a-good.md": "---\ntitle: Should Not Persist\nkind: article\n---\n\nbody\n",
          "zz-title.md": `---\ntitle: ${"T".repeat(DOC_TITLE_MAX + 1)}\nkind: article\n---\n\nbody\n`,
        }),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(before);

    const maxTitle = "R".repeat(DOC_TITLE_MAX);
    const existingMax = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: maxTitle,
      contentMarkdown: "existing",
    });
    const afterSeed = await docsCount();
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "rename-over.zip",
        targetSpaceId: spaceId,
        conflictPolicy: "rename",
        payloadBase64: zipMarkdown({
          "dup.md": `---\ntitle: ${maxTitle}\nkind: article\n---\n\ndup body\n`,
        }),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(afterSeed);

    const taggedDoc = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "Overwrite Tags Limit",
      contentMarkdown: "original",
      tags: uniqueTags(150, "ow"),
    });
    const afterTagged = await docsCount();
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "overwrite-tags.zip",
        targetSpaceId: spaceId,
        conflictPolicy: "overwrite",
        payloadBase64: zipMarkdown({
          "overwrite.md": `---\ntitle: Overwrite Tags Limit\nkind: article\ntags: [${uniqueTags(51, "in").join(", ")}]\n---\n\nnew body\n`,
        }),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    const stillOriginal = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, taggedDoc.id);
    expect(stillOriginal?.version).toBe(taggedDoc.version);
    expect(stillOriginal?.tags).toHaveLength(150);
    expect(await docsCount()).toBe(afterTagged);

    const bodyNearLimit = "m".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH - 5);
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "fm-body-over.zip",
        targetSpaceId: spaceId,
        payloadBase64: zipMarkdown({
          "fm.md": `---\ntitle: FM Overflow\nkind: article\ncustomField: ${"f".repeat(100)}\n---\n\n${bodyNearLimit}`,
        }),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(afterTagged);
    expect(existingMax.id).toBeTruthy();

    const bombEntries: Record<string, Uint8Array> = {};
    const zeroBlock = new Uint8Array(64 * 1024);
    for (let i = 0; i < 120; i += 1) {
      bombEntries[`pad-${i}.md`] = zeroBlock;
    }
    const aggregateBomb = zipSync(bombEntries, { level: 1 });
    await expectInkadeError(
      instance.services.importHub.previewImport(owner, {
        format: "obsidian",
        filename: "agg-bomb.zip",
        targetSpaceId: spaceId,
        payloadBase64: Buffer.from(aggregateBomb).toString("base64"),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "agg-bomb.zip",
        targetSpaceId: spaceId,
        payloadBase64: Buffer.from(aggregateBomb).toString("base64"),
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    expect(await docsCount()).toBe(afterTagged);
  });
});
