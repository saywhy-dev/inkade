import { describe, expect, test } from "bun:test";
import {
  clipperTemplateTriggerSchema,
  matchClipperTrigger,
} from "./clipper/templates.ts";
import {
  isSafeGlobPattern,
  matchGlob,
} from "./glob.ts";
import { asSpaceId } from "./ids.ts";
import {
  batchOutlineNodesInputSchema,
  createDocumentInputSchema,
  createOutlineNodeInputSchema,
  OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH,
  updateDocumentInputSchema,
  updateOutlineNodeInputSchema,
} from "./types/index.ts";
import {
  compileSafeRegex,
  isSafeExportHref,
  isSafeExportSrc,
  isSafeExternalDeepLink,
  isSafeExternalUrl,
  isSafeRegexPattern,
  safeDecodeUriComponent,
  safeExternalUrlSchema,
} from "./url.ts";

describe("glob ReDoS elimination", () => {
  test("pathological `*a` globs are refused as unsafe and return false", () => {
    const pattern = "*a".repeat(20) + "*";
    const target = "a".repeat(60) + "b";
    expect(isSafeGlobPattern(pattern)).toBe(false);
    expect(matchGlob(pattern, target)).toBe(false);
  });

  test("exponential no-match glob shapes return false cleanly", () => {
    const shapes: ReadonlyArray<readonly [string, string]> = [
      ["*a".repeat(8) + "*b", "a".repeat(40)],
      ["*a".repeat(12) + "*b", "a".repeat(120)],
      ["**/".repeat(10) + "*.zzz", "a/".repeat(40) + "b"],
    ];
    for (const [pattern, target] of shapes) {
      expect(matchGlob(pattern, target)).toBe(false);
    }
  });

  test("oversize inputs are rejected without compiling a matcher", () => {
    expect(matchGlob(`${"*".repeat(300)}`, "a")).toBe(false);
    expect(matchGlob("*a", "a".repeat(4000))).toBe(false);
    expect(isSafeGlobPattern("*a".repeat(20) + "*")).toBe(false);
    expect(isSafeGlobPattern("**/personal/*")).toBe(true);
  });

  test("benign globs keep picomatch-equivalent semantics", () => {
    const cases: ReadonlyArray<readonly [string, string, boolean]> = [
      ["**/personal/*", "/Users/alice/projects/personal/inkade", true],
      ["**/personal/*", "personal/inkade", true],
      ["**/personal/*", "/Users/alice/projects/work/app", false],
      ["**/work/**", "C:/repos/work/service", true],
      ["**/work/**", "C:\\repos\\work\\service", true],
      ["**/work/**", "C:/repos/work", true],
      ["", "anything", false],
      ["/Users/*/projects/inkade/**", "/Users/alice/projects/inkade/apps/web", true],
      ["/Users/*/projects/inkade/**", "/Users/alice/projects/work/inkade", false],
      ["https://github.com/*/*", "https://github.com/acme/repo", true],
      ["https://github.com/*/*", "https://github.com/acme/repo/issues", false],
      ["**/*.md", "a.md", true],
      ["a/**/b", "a/b", true],
      ["a/**/b", "a/x/y/b", true],
      ["[ab].txt", "b.txt", true],
      ["{a,b}.txt", "b.txt", true],
      ["*.ts", "", false],
      ["foo", "FOO", false],
    ];
    for (const [pattern, target, expected] of cases) {
      expect(`${pattern} ~ ${target} => ${matchGlob(pattern, target)}`).toBe(
        `${pattern} ~ ${target} => ${expected}`,
      );
    }
  });
});

describe("safe regex compilation", () => {
  test("nested-quantifier and ambiguous patterns are refused", () => {
    const unsafe = [
      "(a+)+$",
      "(a*)*b",
      "(a|aa)+$",
      "(?:\\w+)*!",
      "(a{1,5}){1,5}",
      "^a+a+a+a+b$",
      "(x+){2,}",
      "a\\1",
      ".*.*!",
      "^a+a+b$",
      "^\\w+\\w+x$",
    ];
    for (const pattern of unsafe) {
      expect(isSafeRegexPattern(pattern)).toBe(false);
      expect(compileSafeRegex(pattern)).toBeNull();
    }
  });

  test("catastrophic patterns are rejected via matchClipperTrigger", () => {
    expect(isSafeRegexPattern("(a+)+$")).toBe(false);
    expect(
      matchClipperTrigger(
        { type: "regex", pattern: "(a+)+$" },
        { url: "a".repeat(40) + "!" },
      ),
    ).toBe(false);
  });

  test("practical URL triggers still compile and match", () => {
    expect(isSafeRegexPattern("^https://(www\\.)?zhihu\\.com/question/")).toBe(true);
    const re = compileSafeRegex("^https://(www\\.)?zhihu\\.com/question/", "i");
    expect(re?.test("https://zhihu.com/question/1")).toBe(true);
    expect(
      matchClipperTrigger(
        { type: "regex", pattern: "^https://(?:www\\.)?example\\.com/" },
        { url: "https://example.com/a" },
      ),
    ).toBe(true);
    expect(
      matchClipperTrigger(
        { type: "regex", pattern: "^https://(?:www\\.)?example\\.com/" },
        { url: "https://evil.test/a" },
      ),
    ).toBe(false);
  });

  test("schema layer refuses pathological clipper regex and glob triggers", () => {
    expect(
      clipperTemplateTriggerSchema.safeParse({ type: "regex", pattern: "(a+)+$" }).success,
    ).toBe(false);
    expect(
      clipperTemplateTriggerSchema.safeParse({
        type: "glob",
        pattern: "*a".repeat(20) + "*",
      }).success,
    ).toBe(false);
    expect(
      clipperTemplateTriggerSchema.safeParse({
        type: "glob",
        pattern: "https://github.com/*/*",
      }).success,
    ).toBe(true);
    expect(
      clipperTemplateTriggerSchema.safeParse({
        type: "regex",
        pattern: "^https://(www\\.)?zhihu\\.com/question/",
      }).success,
    ).toBe(true);
  });
});

describe("safe URL primitives", () => {
  test("isSafeExternalUrl allows only http(s) without whitespace or control chars", () => {
    const allowed = [
      "https://inkade.app/docs",
      "http://127.0.0.1:4321/api/v1/health",
      "  https://inkade.app/trimmed  ",
    ];
    for (const url of allowed) {
      expect(isSafeExternalUrl(url)).toBe(true);
      expect(safeExternalUrlSchema.safeParse(url).success).toBe(true);
    }

    const blocked = [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      " javascript:alert(1)",
      "java\nscript:alert(1)",
      "java\u0000script:alert(1)",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>",
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "https://inkade.app/\nalert(1)",
      "https://inkade.app/\tjavascript:alert(1)",
      "//evil.test/path",
      "not a url",
      "",
    ];
    for (const url of blocked) {
      expect(`${url} => ${isSafeExternalUrl(url)}`).toBe(`${url} => false`);
      expect(safeExternalUrlSchema.safeParse(url).success).toBe(false);
    }
  });

  test("isSafeExportHref / isSafeExportSrc keep relative, anchor and raster data URLs", () => {
    const allowed = [
      "./docs/a.html",
      "/library?embed=1",
      "../up/one.png",
      "#anchor",
      "https://inkade.app/x",
      "mailto:team@inkade.app",
      "tel:+15555550123",
      "data:image/png;base64,iVBORw0KGgo=",
      "data:image/jpeg;base64,/9j/4AAQ",
      "data:image/gif;base64,R0lGOD",
      "data:image/webp;base64,UklGRg==",
    ];
    for (const url of allowed) {
      expect(`${url} => ${isSafeExportHref(url)}`).toBe(`${url} => true`);
      expect(`${url} => ${isSafeExportSrc(url)}`).toBe(`${url} => true`);
    }

    const blocked = [
      "javascript:alert(1)",
      "javascript&colon;alert(1)",
      "  javascript:alert(1)",
      "java\nscript:alert(1)",
      "java\tscript:alert(1)",
      "java%0Ascript:alert(1)",
      "%6aavascript:alert(1)",
      "%20%20javascript:alert(1)",
      "data&colon;text/html;base64,PHNjcmlwdD4=",
      "vbscript:msgbox(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "data:application/pdf;base64,AAAA",
      "file:///etc/passwd",
      "https://inkade.app/\u0000",
      "",
    ];
    for (const url of blocked) {
      expect(`${url} => ${isSafeExportHref(url)}`).toBe(`${url} => false`);
      expect(`${url} => ${isSafeExportSrc(url)}`).toBe(`${url} => false`);
    }
  });

  test("safeDecodeUriComponent never throws on malformed escapes", () => {
    expect(safeDecodeUriComponent("%E4%BD%A0%E5%A5%BD")).toBe("你好");
    const malformed = ["%", "%E4", "%ZZ", "%E0%A4%A", "100%", "%C0%80"];
    for (const raw of malformed) {
      expect(safeDecodeUriComponent(raw)).toBe(raw);
    }
  });

  test("protocol fuzz corpus is rejected per payload by both href and src guards", () => {
    const schemes = ["javascript", "JaVaScRiPt", "vbscript", "VBScript", "data", "file", "blob"];
    const separators = [":", "&#58;", "&colon;", "\n:", "\t:"];
    const payloads: string[] = [];
    for (const scheme of schemes) {
      for (const separator of separators) {
        payloads.push(`${scheme}${separator}alert(1)`);
        payloads.push(`${scheme}${separator}//inkade.app`);
      }
    }
    expect(payloads.length).toBeGreaterThanOrEqual(60);
    for (const payload of payloads) {
      expect(`${payload} => ${isSafeExportHref(payload)}`).toBe(`${payload} => false`);
      expect(`${payload} => ${isSafeExportSrc(payload)}`).toBe(`${payload} => false`);
    }
  });

  test("isSafeExternalDeepLink restricts persisted deep links to safe relative routes, http(s), and inkade URIs", () => {
    const allowed = [
      "https://inkade.app/docs/doc_1",
      "http://127.0.0.1:3456/threads/thr_1",
      "inkade://doc/doc_1#node=nod_2",
      "inkade://thread/bb/thr_1",
      "/threads/thr_1",
    ];
    for (const uri of allowed) {
      expect(`${uri} => ${isSafeExternalDeepLink(uri)}`).toBe(`${uri} => true`);
    }

    const blocked = [
      "javascript:alert(1)",
      "&#106;avascript:alert(1)",
      "%6aavascript:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "ms-msdt:/id",
      "inkade:///etc/passwd",
      "inkade://",
      "//evil.example/phish",
      "",
    ];
    for (const uri of blocked) {
      expect(`${uri} => ${isSafeExternalDeepLink(uri)}`).toBe(`${uri} => false`);
    }
  });

  test("document sourceUrl schemas accept only http(s) URLs and reject javascript:/data:/file:", () => {
    const spaceId = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FAV");
    for (const valid of ["https://inkade.app/clip?a=1", "http://127.0.0.1:3456/doc"]) {
      expect(
        createDocumentInputSchema.safeParse({
          spaceId,
          kind: "clip",
          title: "Clip",
          sourceUrl: valid,
        }).success,
      ).toBe(true);
      expect(updateDocumentInputSchema.safeParse({ sourceUrl: valid }).success).toBe(true);
    }
    expect(updateDocumentInputSchema.safeParse({ sourceUrl: null }).success).toBe(true);

    for (const invalid of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "vbscript:msgbox(1)",
    ]) {
      expect(
        createDocumentInputSchema.safeParse({
          spaceId,
          kind: "clip",
          title: "Bad Clip",
          sourceUrl: invalid,
        }).success,
      ).toBe(false);
      expect(updateDocumentInputSchema.safeParse({ sourceUrl: invalid }).success).toBe(false);
    }
  });
});

describe("outline node inline Markdown bounds", () => {
  test("caps outline node contentMarkdown so one agent bullet cannot become a multi-MB node", () => {
    const documentId = "doc_outline_bound";
    const atLimit = "a".repeat(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);
    const overLimit = `${atLimit}a`;

    expect(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH).toBe(200_000);
    expect(
      createOutlineNodeInputSchema.safeParse({ documentId, contentMarkdown: atLimit }).success,
    ).toBe(true);
    expect(
      createOutlineNodeInputSchema.safeParse({ documentId, contentMarkdown: overLimit }).success,
    ).toBe(false);
    expect(updateOutlineNodeInputSchema.safeParse({ contentMarkdown: overLimit }).success).toBe(
      false,
    );

    // Batch ops inherit the same bound from the create/update domain schemas.
    expect(
      batchOutlineNodesInputSchema.safeParse({
        documentId,
        operations: [{ op: "create", contentMarkdown: overLimit }],
      }).success,
    ).toBe(false);
    expect(
      batchOutlineNodesInputSchema.safeParse({
        documentId,
        operations: [{ op: "update", nodeId: "nod_bound_1", contentMarkdown: overLimit }],
      }).success,
    ).toBe(false);
  });
});
