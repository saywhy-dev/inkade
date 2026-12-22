import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeReadingStats } from "@inkade/core";
import {
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  documents,
  seedDefaultWorkspace,
} from "@inkade/db";

const openBundles: Array<{ close(): void }> = [];
const tempDirs: string[] = [];

function createTestKernel() {
  const dir = mkdtempSync(join(tmpdir(), "inkade-reading-minutes-"));
  tempDirs.push(dir);
  const bundle = createSqliteDatabase(join(dir, "test.sqlite"), { useInlineMigrations: true });
  openBundles.push(bundle.sqlite);
  return { kernel: createInkadeDbKernel(bundle.sqlite, bundle.db), sqlite: bundle.sqlite };
}

afterEach(() => {
  while (openBundles.length > 0) openBundles.pop()?.close();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("prose-tree zero-migration readingMinutes projection", () => {
  test("merges readingMinutes into source_meta_json on article/clip create and update without clobbering existing keys", async () => {
    const { kernel } = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    const longBody = "word ".repeat(600);
    const expectedMinutes = computeReadingStats(longBody).readingMinutes;
    expect(expectedMinutes).toBeGreaterThan(1);

    const created = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "clip",
      title: "Long Reading Clip",
      contentMarkdown: longBody,
      sourceUrl: "https://example.com/long",
      sourceMeta: { captureSource: "web_clipper", domain: "example.com" },
    });

    expect(created.readingMinutes).toBe(expectedMinutes);
    expect(created.sourceMeta).toEqual({
      captureSource: "web_clipper",
      domain: "example.com",
      readingMinutes: expectedMinutes,
    });

    // Updating unrelated sourceMeta preserves readingMinutes computed from existing body
    const metaUpdated = await kernel.proseTree.updateDocument(DEFAULT_WORKSPACE_ID, created.id, {
      sourceMeta: { captureSource: "web_clipper", author: "Ada" },
    });
    expect(metaUpdated.readingMinutes).toBe(expectedMinutes);
    expect(metaUpdated.sourceMeta).toEqual({
      captureSource: "web_clipper",
      author: "Ada",
      readingMinutes: expectedMinutes,
    });

    // Updating body to empty removes stale readingMinutes while keeping existing keys
    const cleared = await kernel.proseTree.updateDocument(DEFAULT_WORKSPACE_ID, created.id, {
      contentMarkdown: "   ",
    });
    expect(cleared.readingMinutes).toBeUndefined();
    expect(cleared.sourceMeta).toEqual({
      captureSource: "web_clipper",
      author: "Ada",
    });

    // Creating an outline never writes readingMinutes
    const outline = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline Note",
      contentMarkdown: longBody,
    });
    expect(outline.readingMinutes).toBeUndefined();
    expect(outline.sourceMeta).toBeNull();
  });

  test("projects readingMinutes in listDocumentSummaries and safely returns undefined for legacy or malformed records", async () => {
    const { kernel } = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    const valid = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Valid Article",
      contentMarkdown: "Hello world from Inkade",
    });
    const legacy = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Legacy Article",
      contentMarkdown: "",
    });
    const malformed = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Malformed Meta Article",
      contentMarkdown: "",
    });
    const zeroVal = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Zero Minutes Article",
      contentMarkdown: "",
    });

    kernel.db
      .update(documents)
      .set({ sourceMetaJson: "{not-json" })
      .where(eq(documents.id, malformed.id))
      .run();
    kernel.db
      .update(documents)
      .set({ sourceMetaJson: JSON.stringify({ readingMinutes: 0 }) })
      .where(eq(documents.id, zeroVal.id))
      .run();

    const summaries = await kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    const byId = new Map(summaries.map((s) => [s.id, s]));

    expect(byId.get(valid.id)?.readingMinutes).toBe(1);
    expect(byId.get(legacy.id)?.readingMinutes).toBeUndefined();
    expect(byId.get(malformed.id)?.readingMinutes).toBeUndefined();
    expect(byId.get(zeroVal.id)?.readingMinutes).toBeUndefined();
  });
});
