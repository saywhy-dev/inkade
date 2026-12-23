import { describe, expect, test } from "bun:test";
import {
  extractMarkdownAttachmentRefs,
  rewriteMarkdownAttachmentsAndLinks,
} from "./markdown-attachment-rewriter.ts";

describe("markdown-attachment-rewriter", () => {
  const idMap = new Map<string, string>([
    ["att_old1", "att_new1"],
    ["att_old2", "att_new2"],
    ["doc_old", "doc_new"],
    ["nod_old", "nod_new"],
    ["tsk_old", "tsk_new"],
    ["art_old", "art_new"],
  ]);

  test("rewrites attachments, deep links, wikilinks, and block refs while ignoring fences and inline code", () => {
    const markdown = [
      "Real image ![pic](/api/v1/attachments/att_old1/download) and attachment:att_old2",
      "Real links: inkade://doc/doc_old [[doc_old#sec|Alias]] ((nod_old))",
      "Inline code untouched: `/api/v1/attachments/att_old1/download` and ``[[doc_old]] ((nod_old))``",
      "```ts",
      'const u = "/api/v1/attachments/att_old1/download";',
      'const w = "[[doc_old]] inkade://doc/doc_old ((nod_old))";',
      "```",
      "~~~~markdown",
      "Nested triple fence example:",
      "```md",
      "![skip](/api/v1/attachments/att_old2/download)",
      "```",
      "Still inside tilde fence: attachment:att_old1 [[doc_old]]",
      "~~~~",
      "After fences: ![ok](/api/v1/attachments/att_old1) [[doc_old]]",
      "> ```bash",
      "> curl /api/v1/attachments/att_old1/download",
      "> ```",
      "````md",
      "```inkade-task",
      "id: tsk_old",
      "```",
      "````",
    ].join("\n");

    const rewritten = rewriteMarkdownAttachmentsAndLinks(markdown, idMap);
    expect(rewritten).toContain("Real image ![pic](/api/v1/attachments/att_new1/download) and attachment:att_new2");
    expect(rewritten).toContain("Real links: inkade://doc/doc_new [[doc_new#sec|Alias]] ((nod_new))");
    expect(rewritten).toContain("After fences: ![ok](/api/v1/attachments/att_new1) [[doc_new]]");

    // Protected regions must remain verbatim.
    expect(rewritten).toContain("`/api/v1/attachments/att_old1/download`");
    expect(rewritten).toContain("``[[doc_old]] ((nod_old))``");
    expect(rewritten).toContain('const u = "/api/v1/attachments/att_old1/download";');
    expect(rewritten).toContain('const w = "[[doc_old]] inkade://doc/doc_old ((nod_old))";');
    expect(rewritten).toContain("![skip](/api/v1/attachments/att_old2/download)");
    expect(rewritten).toContain("Still inside tilde fence: attachment:att_old1 [[doc_old]]");
    expect(rewritten).toContain("> curl /api/v1/attachments/att_old1/download");
    expect(rewritten).toContain("id: tsk_old");

    const extracted = extractMarkdownAttachmentRefs(markdown);
    expect(extracted).toEqual(["att_old1", "att_old2"]);
    expect(extractMarkdownAttachmentRefs(markdown, new Set(["att_old2"]))).toEqual(["att_old2"]);
  });

  test("handles unclosed trailing fences safely and optionally rewrites only top-level inkade embed fences", () => {
    const withEmbeds = [
      "```inkade-task",
      "id: tsk_old",
      "title: Example",
      "```",
      "```inkade-artifact",
      "id: art_old",
      "```",
      "````md",
      "```inkade-task",
      "id: tsk_old",
      "```",
      "````",
      "```python",
      'url = "/api/v1/attachments/att_old1/download"',
    ].join("\n");

    const defaultRewritten = rewriteMarkdownAttachmentsAndLinks(withEmbeds, idMap);
    expect(defaultRewritten).toBe(withEmbeds);

    const withFenceRewrite = rewriteMarkdownAttachmentsAndLinks(withEmbeds, idMap, {
      rewriteInkadeFences: true,
    });
    expect(withFenceRewrite).toContain("```inkade-task\nid: tsk_new\ntitle: Example\n```");
    expect(withFenceRewrite).toContain("```inkade-artifact\nid: art_new\n```");
    // Fake nested fence inside 4-backtick block stays untouched.
    expect(withFenceRewrite).toContain("````md\n```inkade-task\nid: tsk_old\n```\n````");
    // Unclosed python fence stays untouched.
    expect(withFenceRewrite).toContain('url = "/api/v1/attachments/att_old1/download"');
  });

  test("rewrites and extracts inkade-attachment:// URIs outside code blocks", () => {
    const idMap = new Map<string, string>([["att_old_uri", "att_new_uri"]]);
    const md = [
      "![photo](inkade-attachment://att_old_uri)",
      "`inkade-attachment://att_old_uri`",
    ].join("\n");
    const rewritten = rewriteMarkdownAttachmentsAndLinks(md, idMap);
    expect(rewritten).toBe(
      ["![photo](inkade-attachment://att_new_uri)", "`inkade-attachment://att_old_uri`"].join("\n"),
    );
    expect(extractMarkdownAttachmentRefs(rewritten)).toEqual(["att_new_uri"]);
  });
});
