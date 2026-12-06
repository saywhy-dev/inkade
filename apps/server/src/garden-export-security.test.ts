import { describe, expect, test } from "bun:test";
import { renderGardenMarkdownToHtml } from "./lib/garden-export/index.ts";

const DANGEROUS_PROTOCOL_TOKENS = [
  "javascript:",
  "vbscript:",
  "data:text/html",
  "data:image/svg+xml",
  "file:",
] as const;

/** Markdown that tries every classic export XSS vector, plus the benign controls. */
const HOSTILE_MARKDOWN = [
  "[safe-https](https://inkade.app/docs)",
  "[safe-relative](./notes.md)",
  "[safe-anchor](#top)",
  "[safe-mail](mailto:team@inkade.app)",
  "[safe-tel](tel:+15555550123)",
  "[safe-raster](data:image/png;base64,iVBORw0KGgo=)",
  "[js](javascript:alert(1))",
  "[js-upper](JaVaScRiPt:alert(2))",
  "[js-relative](javascript&colon;alert(3))",
  "[js-percent](java%0Ascript:alert(4))",
  "[js-tab](java\tscript:alert(5))",
  "[vbs](vbscript:msgbox(6))",
  "[html](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
  "[svg-link](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)",
  "[file](file:///etc/passwd)",
  "![js-img](javascript:alert(7))",
  "![html-img](data:text/html;base64,PHNjcmlwdD4=)",
  "![svg-img](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)",
  "![raster-img](data:image/gif;base64,R0lGODlh)",
  "",
  '[overflow](https://inkade.app/" onmouseover="alert(1))',
  '<img src=x onerror=alert(1)>',
  '<a href="javascript:alert(8)">raw anchor</a>',
  '<script>alert(9)</script>',
].join("\n");

describe("SZ-12 Garden HTML export URL allowlist", () => {
  test("strips every unsafe href/src from rendered Garden HTML", async () => {
    const html = await renderGardenMarkdownToHtml(HOSTILE_MARKDOWN);
    const lower = html.toLowerCase();

    for (const token of DANGEROUS_PROTOCOL_TOKENS) {
      expect(`${token} => ${lower.includes(token)}`).toBe(`${token} => false`);
    }
    // No event-handler attribute may survive inside any emitted tag.
    expect(html).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
    expect(lower).not.toContain("<script");

    // Allowlisted links survive untouched, so publishing did not become lossy.
    for (const safe of [
      'href="https://inkade.app/docs"',
      'href="./notes.md"',
      'href="#top"',
      'href="mailto:team@inkade.app"',
      'href="tel:+15555550123"',
      'href="data:image/png;base64,iVBORw0KGgo="',
      'src="data:image/gif;base64,R0lGODlh"',
    ]) {
      expect(`${safe} => ${html.includes(safe)}`).toBe(`${safe} => true`);
    }
  });

  test("fuzzed scheme corpus never reaches the exported document", async () => {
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
    ];
    const wrappers = [
      (url: string) => `[fuzz](${url})`,
      (url: string) => `![fuzz](${url})`,
      (url: string) => `[fuzz](<${url}>)`,
    ];
    const payloads: string[] = [];
    for (const scheme of schemes) {
      for (const suffix of ["alert(1)", "text/html;base64,PHNjcmlwdD4="]) {
        const url = `${scheme}:${suffix}`;
        for (const wrap of wrappers) payloads.push(wrap(url));
      }
    }

    const html = await renderGardenMarkdownToHtml(payloads.join("\n\n"));
    const lower = html.toLowerCase();
    for (const token of DANGEROUS_PROTOCOL_TOKENS) {
      expect(`${token} => ${lower.includes(token)}`).toBe(`${token} => false`);
    }
    expect(payloads.length).toBeGreaterThanOrEqual(50);
  });
});
