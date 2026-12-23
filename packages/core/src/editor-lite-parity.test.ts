import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  documentArtifactIdSchema,
  ID_PREFIXES,
  inkadeViewSpecSchema,
  isBrandedId,
  isDocumentArtifactId,
  MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH,
  MOBILE_BRIDGE_PROTOCOL_VERSION,
  mobileHostToCanvasMessageSchema,
  parseInkadeViewBlock,
  parseMobileHostMessage,
} from "./index.ts";
import { parseInkadeViewSpecObject } from "./markdown/view-block.ts";
import {
  parseMobileHostMessage as parseMobileHostMessagePure,
} from "./mobile-bridge-pure.ts";

const CORE_SRC_DIR = resolve(import.meta.dir);

const VALID_TOKEN = "bridge_session_token_123456";
const SHORT_TOKEN = "short_token_123";
const VALID_THEME = {
  surface: "dark",
  accent: "indigo",
  paperMode: "sepia",
  readerFont: "serif",
  fontSize: "lg",
  typeset: "relaxed",
  motionProfile: "reduced-pulse",
  fontScale: 1.2,
  extraThemeKey: "stripped",
};

const VALID_BINDING = {
  id: "bnd_1",
  title: "Thread 1",
  adeKind: "  Claude-Code  ",
  status: "waiting_input",
  deepLink: null,
  lastSummary: "done",
  extraBindingKey: true,
};

const VALID_COMMENT = {
  id: "cmt_1",
  quote: "quoted",
  color: "emerald",
  bodyMarkdown: "note",
  extraCommentKey: 1,
};

const VALID_OUTLINE_NODE = {
  id: "nod_1",
  documentId: "doc_1",
  parentNodeId: null,
  orderKey: "a0",
  contentMarkdown: "- item",
  checked: null,
  authorType: "human",
  sourceBindingId: null,
  extraNodeKey: "x",
};

describe("editor-lite and zero-zod mobile bridge parity", () => {
  test("editor-lite.ts has zero transitive static value imports of zod or non-editor heavy deps", async () => {
    const script = `
import ts from "typescript";
import { existsSync, readFileSync, writeSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const CORE_SRC_DIR = ${JSON.stringify(CORE_SRC_DIR)};
const FORBIDDEN = new Set(["zod", "chrono-node", "rrule-temporal", "temporal-polyfill", "gpt-tokenizer", "node-diff3"]);

function collect(filePath) {
  const src = readFileSync(filePath, "utf8");
  const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const specs = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      if (stmt.importClause?.isTypeOnly) continue;
      if (stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings) && !stmt.importClause.name && stmt.importClause.namedBindings.elements.every((el) => el.isTypeOnly)) continue;
      specs.push(stmt.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
      if (stmt.isTypeOnly) continue;
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause) && stmt.exportClause.elements.every((el) => el.isTypeOnly)) continue;
      specs.push(stmt.moduleSpecifier.text);
    }
  }
  return specs;
}

function walk(filePath, visited = new Set()) {
  if (visited.has(filePath) || !existsSync(filePath)) return null;
  visited.add(filePath);
  for (const spec of collect(filePath)) {
    if (FORBIDDEN.has(spec) || spec.startsWith("zod/")) return [relative(CORE_SRC_DIR, filePath), spec];
    if (spec.startsWith(".")) {
      const chain = walk(resolve(dirname(filePath), spec), visited);
      if (chain) return [relative(CORE_SRC_DIR, filePath), ...chain];
    }
  }
  return null;
}

writeSync(1, JSON.stringify(walk(resolve(CORE_SRC_DIR, "editor-lite.ts"))));
`;
    const proc = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(`editor-lite import audit failed: ${stderr}`);
    }
    expect(JSON.parse(stdout)).toBeNull();
  });

  test("isBrandedId and isDocumentArtifactId match documentArtifactIdSchema on trimmed inputs", () => {
    const cases: readonly string[] = [
      "",
      "art_",
      "art_abc-123_XYZ",
      `art_${"a".repeat(124)}`,
      `art_${"a".repeat(125)}`,
      "doc_abc123",
      "art_bad space",
      "art_bad/slash",
      "art_中文",
    ];
    for (const candidate of cases) {
      expect(isDocumentArtifactId(candidate)).toBe(
        documentArtifactIdSchema.safeParse(candidate).success,
      );
    }
    expect(isBrandedId(ID_PREFIXES.document, "doc_1", 10)).toBe(true);
    expect(isBrandedId(ID_PREFIXES.document, "doc_1234567", 10)).toBe(false);
    expect(isDocumentArtifactId(null)).toBe(false);
    expect(isDocumentArtifactId(123)).toBe(false);
  });

  test("parseMobileHostMessage matches mobileHostToCanvasMessageSchema 1:1 across all 18 kinds", () => {
    expect(parseMobileHostMessage).toBe(parseMobileHostMessagePure);

    const hostMessages: readonly unknown[] = [
      null,
      undefined,
      42,
      [],
      "not-json{",
      JSON.stringify({ kind: "clear_selection" }),
      { kind: "unknown_kind" },
      { kind: "hello", protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION, sessionToken: VALID_TOKEN, bridgeToken: VALID_TOKEN, extra: 1 },
      { kind: "hello", protocolVersion: 1, sessionToken: VALID_TOKEN },
      { kind: "hello", protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION, sessionToken: SHORT_TOKEN },
      { kind: "hello", protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION, sessionToken: "a".repeat(257) },
      {
        kind: "init",
        documentId: "doc_1",
        title: "Title",
        documentKind: "article",
        markdown: "# Hello",
        version: 1,
        sourceUrl: null,
        theme: VALID_THEME,
        mode: "read",
        extraRoot: "stripped",
      },
      {
        kind: "init",
        documentId: "doc_1",
        title: "Outline",
        documentKind: "outline",
        markdown: "- item",
        version: 2,
        theme: VALID_THEME,
        mode: "edit",
        bindings: [VALID_BINDING],
        comments: [VALID_COMMENT],
        outlineNodes: [VALID_OUTLINE_NODE],
      },
      {
        kind: "init",
        documentId: "doc_1",
        title: "Too big",
        documentKind: "article",
        markdown: "x".repeat(MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH + 1),
        version: 1,
        theme: VALID_THEME,
        mode: "read",
      },
      {
        kind: "init",
        documentId: "doc_1",
        title: "Bad theme scale",
        documentKind: "article",
        markdown: "ok",
        version: 1,
        theme: { ...VALID_THEME, fontScale: 0.7 },
        mode: "read",
      },
      {
        kind: "init",
        documentId: "doc_1",
        title: "Bad adeKind",
        documentKind: "article",
        markdown: "ok",
        version: 1,
        theme: VALID_THEME,
        mode: "read",
        bindings: [{ ...VALID_BINDING, adeKind: "bad kind!" }],
      },
      {
        kind: "init",
        documentId: "doc_1",
        title: "Bad version",
        documentKind: "article",
        markdown: "ok",
        version: 0,
        theme: VALID_THEME,
        mode: "read",
      },
      { kind: "theme_change", theme: { ...VALID_THEME, fontScale: Number.NaN } },
      { kind: "theme_change", theme: VALID_THEME },
      {
        kind: "document_update",
        documentId: "doc_2",
        title: "Updated",
        markdown: "body",
        version: 3,
        mode: "edit",
        documentKind: "clip",
        sourceUrl: "https://example.com",
        bindings: [VALID_BINDING],
        comments: [VALID_COMMENT],
        outlineNodes: [VALID_OUTLINE_NODE],
      },
      { kind: "document_update", documentId: "", title: "Bad", markdown: "", version: 1 },
      {
        kind: "set_mode",
        mode: "read",
        preserveScroll: true,
        scrollAnchor: { progress: 0.5, scrollY: 120, headingText: "Intro", textSnippet: "abc", extra: 1 },
      },
      { kind: "set_mode", mode: "edit", scrollAnchor: { progress: 1.1 } },
      { kind: "set_mode", mode: "edit", scrollAnchor: { progress: 0.2, scrollY: -1 } },
      {
        kind: "apply_rewrite",
        documentId: "doc_1",
        originalText: "old",
        rewrittenText: "new",
        prefixContext: "pre",
        suffixContext: "suf",
        requestId: "req_1",
      },
      { kind: "apply_rewrite", documentId: "doc_1", originalText: "", rewrittenText: "new" },
      { kind: "apply_rewrite", documentId: "doc_1", originalText: "old", rewrittenText: "x".repeat(40_001) },
      { kind: "set_pdf_study_view", activeView: "pdf", page: 5 },
      { kind: "set_pdf_study_view", activeView: "outline", page: 10_001 },
      { kind: "set_pdf_study_view", activeView: "split" },
      { kind: "set_ime_suppressed", suppressed: true },
      { kind: "set_ime_suppressed", suppressed: "yes" },
      { kind: "set_keyboard_inset", insetPx: 320 },
      { kind: "set_keyboard_inset", insetPx: 1201 },
      { kind: "set_keyboard_inset", insetPx: Number.POSITIVE_INFINITY },
      { kind: "clear_selection", ignored: true },
      { kind: "exec_command", command: "bold", payload: { level: 2 } },
      { kind: "exec_command", command: "bold", payload: ["not", "record"] },
      { kind: "exec_command", command: "bold", payload: new Date("2026-01-01T00:00:00.000Z") },
      { kind: "exec_command", command: "not_a_command" },
      { kind: "insert_at_trigger", text: "[[Doc]]", replaceFrom: 0, replaceTo: 3 },
      { kind: "insert_at_trigger", text: "x", replaceFrom: -1 },
      { kind: "scroll_to_heading", headingId: "h-1" },
      { kind: "scroll_to_heading", headingId: "" },
      { kind: "flush_now" },
      { kind: "flush_now", requestId: "flush_1" },
      { kind: "flush_now", requestId: "" },
      { kind: "find_set_query", query: "needle" },
      { kind: "find_set_query", query: 123 },
      { kind: "find_step", direction: "next" },
      { kind: "find_step", direction: "prev" },
      { kind: "find_step", direction: "up" },
      { kind: "find_close" },
      { kind: "rotate_session_token", sessionToken: VALID_TOKEN, requestId: "rot_1" },
      { kind: "rotate_session_token", sessionToken: SHORT_TOKEN },
      { kind: "rotate_session_token", sessionToken: VALID_TOKEN, requestId: "r".repeat(129) },
    ];

    for (const input of hostMessages) {
      const unwrapped = typeof input === "string" ? (() => {
        try { return JSON.parse(input) as unknown; } catch { return null; }
      })() : input;
      const zodRes = mobileHostToCanvasMessageSchema.safeParse(unwrapped);
      const pureRes = parseMobileHostMessagePure(input);
      if (zodRes.success) {
        expect(pureRes).toEqual(zodRes.data);
      } else {
        expect(pureRes).toBeNull();
      }
    }
  });

  test("parseInkadeViewSpecObject and parseInkadeViewBlock match inkadeViewSpecSchema 1:1", () => {
    const objects: readonly Record<string, unknown>[] = [
      {},
      { mode: "cards", entityType: "custom:note", spaceId: "  spc_abc123  ", projectId: "prj_xyz", kind: "article", tag: "  ai  ", query: "  sync  ", pinnedOnly: true, unreadOnly: false, filter: { status: "open" }, columns: [" title ", "kind"], groupBy: " kind ", sort: { field: " title " }, limit: "50", offset: "10", unknown: "stripped" },
      { sort: [{ field: "a", dir: "asc" }, { field: "b" }] },
      { sort: Array.from({ length: 6 }, (_, i) => ({ field: `f${i}` })) },
      { mode: "invalid" },
      { entityType: "custom:BAD" },
      { spaceId: "doc_wrong" },
      { projectId: "spc_wrong" },
      { kind: "pdf" },
      { tag: "   " },
      { pinnedOnly: "yes" },
      { filter: ["bad"] },
      { columns: ["ok", ""] },
      { limit: 0 },
      { limit: 201 },
      { limit: "12.5" },
      { limit: "abc" },
      { limit: "" },
      { offset: -1 },
      { offset: "0" },
    ];

    for (const obj of objects) {
      const zodRes = inkadeViewSpecSchema.safeParse(obj);
      const pureRes = parseInkadeViewSpecObject(obj);
      if (zodRes.success) {
        expect(pureRes).toEqual({ ok: true, spec: zodRes.data });
      } else {
        expect(pureRes.ok).toBe(false);
      }
    }

    expect(parseInkadeViewBlock("")).toEqual({ ok: true, spec: { mode: "table", limit: 24, offset: 0 } });
    expect(parseInkadeViewBlock("- not-a-map").ok).toBe(false);
    expect(parseInkadeViewBlock("mode: board\nlimit: 12\n")).toEqual({
      ok: true,
      spec: { mode: "board", limit: 12, offset: 0 },
    });
  });
});
