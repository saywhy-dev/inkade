import { describe, expect, test } from "bun:test";
import { buildStandaloneDocumentHtml, renderExportMarkdownToHtml } from "./document-export.ts";

const DANGEROUS_PROTOCOL_TOKENS = [
  "javascript:",
  "vbscript:",
  "data:text/html",
  "data:image/svg+xml",
  "file:",
] as const;

const HOSTILE_MARKDOWN = [
  "# Export security",
  "",
  "[safe-https](https://inkade.app/docs)",
  "[safe-relative](./notes.md)",
  "[safe-anchor](#section)",
  "[safe-mail](mailto:team@inkade.app)",
  "[safe-raster](data:image/png;base64,iVBORw0KGgo=)",
  "[js](javascript:alert(1))",
  "[js-upper](JaVaScRiPt:alert(2))",
  "[js-entity](javascript&colon;alert(3))",
  "[js-percent](javascript%3Aalert(4))",
  "[js-newline](java%0Ascript:alert(5))",
  "[js-tab](java\tscript:alert(6))",
  "[vbs](vbscript:msgbox(7))",
  "[html](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
  "[svg](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)",
  "[file](file:///etc/passwd)",
  "![js-img](javascript:alert(8))",
  "![svg-img](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)",
  "![raster-img](data:image/webp;base64,UklGRg==)",
  "",
  "[[Wiki]] and ==highlight== stay intact.",
  "",
  "```html",
  '<a href="#fenced">inside code fence</a>',
  "```",
].join("\n");

describe("SZ-12 standalone HTML export URL allowlist", () => {
  test("renderExportMarkdownToHtml drops every unsafe href/src and keeps allowlisted ones", () => {
    const html = renderExportMarkdownToHtml(HOSTILE_MARKDOWN);
    const lower = html.toLowerCase();

    for (const token of DANGEROUS_PROTOCOL_TOKENS) {
      expect(`${token} => ${lower.includes(token)}`).toBe(`${token} => false`);
    }
    expect(html).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);

    for (const safe of [
      'href="https://inkade.app/docs"',
      'href="./notes.md"',
      'href="#section"',
      'href="mailto:team@inkade.app"',
      'href="data:image/png;base64,iVBORw0KGgo="',
      'src="data:image/webp;base64,UklGRg=="',
    ]) {
      expect(`${safe} => ${html.includes(safe)}`).toBe(`${safe} => true`);
    }

    // Fenced code stays inert escaped text rather than live markup.
    expect(html).toContain('&lt;a href="#fenced"&gt;');
    expect(html).not.toContain('href="javascript:');
  });

  test("buildStandaloneDocumentHtml output carries no executable protocol residue", () => {
    const html = buildStandaloneDocumentHtml({
      title: "Export security",
      markdown: HOSTILE_MARKDOWN,
      theme: "light",
    });
    const lower = html.toLowerCase();
    for (const token of DANGEROUS_PROTOCOL_TOKENS) {
      expect(`${token} => ${lower.includes(token)}`).toBe(`${token} => false`);
    }
  });

  test("fuzz corpus of obfuscated schemes never reaches the exported document", () => {
    const schemes = [
      "javascript",
      "JaVaScRiPt",
      "vbscript",
      "data",
      "file",
      "blob",
      "  javascript",
      "java\tscript",
      "java\nscript",
      "javascript&colon;",
      "java%0dscript",
      "%6aavascript",
    ];
    const wrappers = [
      (url: string) => `[fuzz](${url})`,
      (url: string) => `![fuzz](${url})`,
      (url: string) => `[fuzz](<${url}>)`,
      (url: string) => `[fuzz][ref]\n\n[ref]: ${url}`,
    ];
    const documents: string[] = [];
    let count = 0;
    for (const scheme of schemes) {
      for (const suffix of ["alert(1)", "text/html;base64,PHNjcmlwdD4="]) {
        for (const wrap of wrappers) {
          documents.push(wrap(`${scheme}:${suffix}`));
          count += 1;
        }
      }
    }

    const html = renderExportMarkdownToHtml(documents.join("\n\n"));
    const lower = html.toLowerCase();
    for (const token of DANGEROUS_PROTOCOL_TOKENS) {
      expect(`${token} => ${lower.includes(token)}`).toBe(`${token} => false`);
    }
    expect(count).toBeGreaterThanOrEqual(90);
  });
});
