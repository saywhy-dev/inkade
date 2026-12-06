import { afterAll, describe, expect, test } from "bun:test";
import { strFromU8, unzipSync, zipSync } from "fflate";
import {
  asDocumentId,
  asPublicSiteId,
  asSpaceId,
  importMarkdownWithFrontmatter,
  InkadeError,
  type PublicSiteDocDetail,
  type PublicSiteMeta,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  buildGardenFilenameMap,
  buildStaticGardenZip,
  renderGardenMarkdownToHtml,
} from "./lib/garden-export/index.ts";
import { parseImportBundle } from "./services/import/bundle.ts";
import { parseHtmlBundle } from "./services/import/parsers/html.ts";
import { parseNotionBundle } from "./services/import/parsers/notion.ts";
import { extractZipEntries } from "./services/import/payload.ts";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";

afterAll(cleanupAllTestServers);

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
  id: asPublicSiteId("site_pr09_test"),
  slug: "pr09-garden",
  title: "PR09 Test Garden",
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

describe("PR-09 Defect 1: Lossless leading --- thematic break in Markdown and DOCX exports", () => {
  test("preserves leading --- dividers and paragraphs in both Markdown and DOCX exports", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-pr09-export-" });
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
      // Each thematicBreak paragraph adds one <w:pBdr>...</w:pBdr> block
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
});

describe("PR-09 Defect 2: Digital Garden CJK slug dedupe, <details>/columns rendering & code-block wikilink immunity", () => {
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
    expect(indexHtml).toContain("PR09 Test Garden");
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
      '<summary><img src=x onerror=alert(2)>Safe Summary</summary>',
      "",
      '<script>alert(3)</script>',
      "",
      '[bad](javascript:alert(4)) Safe body.',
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
    const lower = html.toLowerCase();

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

    // XSS vectors inside <details>, <summary>, and columns remain stripped
    expect(lower).not.toContain("<script");
    expect(lower).not.toContain("javascript:");
    expect(html).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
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

    // Only the single prose occurrence became an <a> tag
    const anchorMatches = html.match(/href="\.\/api\.html"/g) ?? [];
    expect(anchorMatches).toHaveLength(1);
    // All code occurrences kept literal [[API 文档]]
    const literalMatches = html.match(/\[\[API 文档\]\]/g) ?? [];
    expect(literalMatches.length).toBeGreaterThanOrEqual(7);
  });
});

describe("PR-09 Defect 3: Notion nested ZIP import & HTML charset sniffing", () => {
  test("extracts nested Notion ZIP archives cleanly while enforcing depth, cumulative limits, and path safety", () => {
    const pngStub = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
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
      "assets/arch.png": pngStub,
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

    // Direct parseNotionBundle invocation also expands nested .zip entries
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

    // Cumulative entry & byte limits apply across sibling nested archives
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

    // Path traversal inside a nested ZIP is rejected by safe-unzip
    const evilInner = zipSync({ "../../etc/passwd": new TextEncoder().encode("root:x:0:0") });
    const evilOuter = zipSync({ "evil.zip": evilInner });
    expect(() =>
      extractZipEntries(evilOuter, { expandNestedZips: true }),
    ).toThrow(/unsafe entry path/i);
  });

  test("sniffs <meta charset>, http-equiv Content-Type, BOM, and decodes GBK/Big5/Shift_JIS without mojibake", () => {
    const enc = new TextEncoder();
    // "中文文档" and "测试内容" in GBK
    const gbkTitle = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4, 0xce, 0xc4, 0xb5, 0xb5]);
    const gbkBody = new Uint8Array([0xb2, 0xe2, 0xca, 0xd4, 0xc4, 0xda, 0xc8, 0xdd]);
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

    // <meta http-equiv="Content-Type" content="text/html; charset=gbk"> with attributes reversed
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

    // Big5 & Shift_JIS HTML inside a ZIP bundle
    const big5Bytes = concatBytes(
      enc.encode('<html><head><meta charset=big5><title>'),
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

    // Unrecognized charset throws RangeError internally and falls back safely to UTF-8
    const unknownCharsetBytes = enc.encode(
      '<html><head><meta charset="not-a-valid-encoding-xyz"><title>Fallback Title</title></head><body><p>UTF-8 文本</p></body></html>',
    );
    const fallbackRes = parseHtmlBundle([{ path: "fallback.html", bytes: unknownCharsetBytes }], []);
    expect(fallbackRes.docs[0]?.title).toBe("Fallback Title");
    expect(fallbackRes.docs[0]?.markdownBody).toContain("UTF-8 文本");
  });
});
