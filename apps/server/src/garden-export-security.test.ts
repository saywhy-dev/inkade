import { describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { renderGardenMarkdownToHtml } from "./lib/garden-export/index.ts";

const DANGEROUS_PROTOCOL_TOKENS = [
  "javascript:",
  "vbscript:",
  "data:text/html",
  "data:image/svg+xml",
  "file:",
  "blob:",
] as const;

const SAFE_URL_SCHEME_PATTERN =
  /^(?:https?:|mailto:|tel:|data:image\/(?:png|jpeg|gif|webp)[;,])/i;

function isSafeRenderedUrl(rawValue: string): boolean {
  const normalized = rawValue.replace(/[\u0000-\u0020]+/g, "").trim();
  if (!normalized) return true;
  if (
    normalized.startsWith("#") ||
    normalized.startsWith("/") ||
    normalized.startsWith("./") ||
    normalized.startsWith("../")
  ) {
    return !normalized.startsWith("//");
  }
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(normalized);
  if (!schemeMatch) {
    // Bare relative path (e.g. "notes.html") with no scheme prefix
    return true;
  }
  return SAFE_URL_SCHEME_PATTERN.test(normalized);
}

function assertRenderedHtmlSafe(html: string): void {
  const lower = html.toLowerCase();
  for (const token of DANGEROUS_PROTOCOL_TOKENS) {
    expect(`${token} => ${lower.includes(token)}`).toBe(`${token} => false`);
  }

  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  expect(document.querySelectorAll("script").length).toBe(0);

  for (const el of document.querySelectorAll("*")) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      expect(name.startsWith("on")).toBe(false);
      if (name === "href" || name === "src") {
        expect(`${name}=${JSON.stringify(attr.value)} => safe:${isSafeRenderedUrl(attr.value)}`).toBe(
          `${name}=${JSON.stringify(attr.value)} => safe:true`,
        );
      }
    }
  }
}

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
  "[js-entity](javascript&#58;alert(10))",
  "[js-percent](java%0Ascript:alert(4))",
  "[js-tab](java\tscript:alert(5))",
  "[vbs](vbscript:msgbox(6))",
  "[html](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
  "[svg-link](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)",
  "[file](file:///etc/passwd)",
  "[blob](blob:https://evil.example/payload)",
  "![js-img](javascript:alert(7))",
  "![html-img](data:text/html;base64,PHNjcmlwdD4=)",
  "![svg-img](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)",
  "![blob-img](blob:https://evil.example/img)",
  "![raster-img](data:image/gif;base64,R0lGODlh)",
  "",
  '[overflow](https://inkade.app/" onmouseover="alert(1))',
  "<img src=x onerror=alert(1)>",
  '<a href="javascript:alert(8)">raw anchor</a>',
  '<a href="javascript&#58;alert(11)">entity anchor</a>',
  '<details><summary onclick="alert(12)">Toggle</summary><a href="blob:evil">bad</a></details>',
  "<script>alert(9)</script>",
].join("\n");

describe("SZ-12 Garden HTML export URL allowlist", () => {
  test("strips every unsafe href/src from rendered Garden HTML", async () => {
    const html = await renderGardenMarkdownToHtml(HOSTILE_MARKDOWN);
    assertRenderedHtmlSafe(html);

    // Allowlisted links survive untouched, so publishing did not become lossy.
    const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
    const hrefs = Array.from(document.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    const srcs = Array.from(document.querySelectorAll("img")).map((img) => img.getAttribute("src"));
    for (const expectedHref of [
      "https://inkade.app/docs",
      "./notes.md",
      "#top",
      "mailto:team@inkade.app",
      "tel:+15555550123",
      "data:image/png;base64,iVBORw0KGgo=",
    ]) {
      expect(hrefs).toContain(expectedHref);
    }
    expect(srcs).toContain("data:image/gif;base64,R0lGODlh");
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
    assertRenderedHtmlSafe(html);
    expect(payloads.length).toBeGreaterThanOrEqual(50);
  });
});
