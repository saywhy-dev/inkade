import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import {
  INKADE_EMBED_PROTOCOL,
  inkadeToHostMessageSchema,
  parseInkadeToHostMessage as parseInkadeToHostMessageZod,
} from "./embed-bridge.ts";
import { canonicalFilterRuleSchema } from "./filter-rules.ts";
import {
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  parseCanonicalFilterRulesArray,
} from "./filter-rules-pure.ts";
import {
  clipperTemplateSchema,
  parseClipperTemplatePure,
} from "./clipper/templates.ts";
import {
  CLIPPER_TEMPLATE_MARKER,
  parseClipperTemplateFromDocumentTemplate,
  serializeClipperTemplateToDocumentTemplate,
} from "./clipper/templates-pure.ts";
import { stripMarkdownToExcerpt, stripMarkdownToPlainText } from "./text.ts";

const CORE_SRC_DIR = resolve(import.meta.dir);

const FORBIDDEN_BUNDLE_MARKERS = [
  "ZodError",
  "zod/v4",
  "safeParseAsync",
  "chrono-node",
  "rrule-temporal",
  "temporal-polyfill",
  "gpt-tokenizer",
  "remark-parse",
  "remark-gfm",
  "remark-frontmatter",
  "unified",
] as const;

async function findTransitiveHeavyImportChain(
  entryPath: string,
): Promise<string[] | null> {
  const script = `
import ts from "typescript";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const CORE_SRC_DIR = ${JSON.stringify(CORE_SRC_DIR)};
const ENTRY_PATH = ${JSON.stringify(entryPath)};
const HEAVY = new Set(["zod", "chrono-node", "rrule-temporal", "temporal-polyfill", "gpt-tokenizer", "remark-parse", "remark-gfm", "remark-frontmatter", "unified", "yaml"]);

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
    if (HEAVY.has(spec) || spec.startsWith("zod/")) return [relative(CORE_SRC_DIR, filePath), spec];
    if (spec.startsWith(".")) {
      const chain = walk(resolve(dirname(filePath), spec), visited);
      if (chain) return [relative(CORE_SRC_DIR, filePath), ...chain];
    }
  }
  return null;
}

process.stdout.write(JSON.stringify(walk(ENTRY_PATH)));
`;
  const proc = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`Transitive import check failed for ${entryPath}: ${stderr}`);
  }
  return JSON.parse(stdout) as string[] | null;
}

async function bundleBrowserEntry(entryPath: string): Promise<{
  readonly code: string;
  readonly rawBytes: number;
  readonly gzipBytes: number;
}> {
  // Run `Bun.build` in a clean subprocess so `bunfig.toml` test preload never alters bundling.
  const proc = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const r = await Bun.build({ entrypoints: [${JSON.stringify(entryPath)}], target: "browser", minify: true, format: "esm" });
if (!r.success) { console.error(JSON.stringify(r.logs)); process.exit(1); }
const code = await r.outputs[0].text();
process.stdout.write(code);`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`Bun.build failed for ${entryPath}: ${stderr}`);
  }
  const rawBytes = Buffer.byteLength(code, "utf8");
  const gzipBytes = gzipSync(Buffer.from(code, "utf8")).byteLength;
  return { code, rawBytes, gzipBytes };
}

describe("@inkade/core zero-zod pure subpaths", () => {
  test("pure.ts, clipper-lite.ts, contracts/index.ts, protocol-lite.ts, and contracts/parity/entity-field-matrix.ts have zero transitive static value imports of zod or heavy parsers", async () => {
    for (const entry of [
      "pure.ts",
      "clipper-lite.ts",
      "contracts/index.ts",
      "protocol-lite.ts",
      "contracts/parity/entity-field-matrix.ts",
    ] as const) {
      const chain = await findTransitiveHeavyImportChain(resolve(CORE_SRC_DIR, entry));
      expect(chain).toBeNull();
    }
  });

  test("pure.ts, clipper-lite.ts, contracts/index.ts, protocol-lite.ts, and contracts/parity/entity-field-matrix.ts bundle cleanly without zod or heavy parsers", async () => {
    const entries = [
      "pure.ts",
      "clipper-lite.ts",
      "contracts/index.ts",
      "protocol-lite.ts",
      "contracts/parity/entity-field-matrix.ts",
    ] as const;

    for (const relEntry of entries) {
      const absPath = resolve(CORE_SRC_DIR, relEntry);
      expect(existsSync(absPath)).toBe(true);
      const bundle = await bundleBrowserEntry(absPath);
      const leaked = FORBIDDEN_BUNDLE_MARKERS.filter((marker) => bundle.code.includes(marker));
      console.log(
        `[core-subpath-bundle] ${relEntry}: raw=${bundle.rawBytes}B gzip=${bundle.gzipBytes}B leaked=${JSON.stringify(leaked)}`,
      );
      expect(leaked).toEqual([]);
    }
  });

  test("pure.ts parseInkadeToHostMessage matches embed-bridge Zod schema 1:1 on valid and invalid cases", async () => {
    const pureMod = (await import("./pure.ts")) as {
      readonly parseInkadeToHostMessage: (raw: unknown) => unknown;
    };

    const cases: readonly unknown[] = [
      null,
      undefined,
      "string",
      42,
      [],
      { protocol: "wrong", type: "inkade.ready", payload: { version: "1", currentPath: "/" } },
      { protocol: INKADE_EMBED_PROTOCOL, type: "inkade.unknown", payload: {} },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.ready",
        payload: { version: "1.0.0", currentPath: "/today", extraKey: "stripped" },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.ready",
        requestId: "",
        payload: { version: "1.0.0", currentPath: "/today" },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.ready",
        payload: { version: "", currentPath: "/today" },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.route_changed",
        requestId: "req_r",
        payload: { path: "/docs/1", documentId: "doc_1", spaceId: "spc_1", dailyDate: "2026-12-21", extra: 1 },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.status_changed",
        payload: { waitingCount: 0, unreadDocsCount: 3, activeToolCalls: 1 },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.status_changed",
        payload: { waitingCount: 1.5, unreadDocsCount: 0, activeToolCalls: 0 },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.status_changed",
        payload: { waitingCount: -1, unreadDocsCount: 0, activeToolCalls: 0 },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.save_state_changed",
        payload: { state: "reconnecting", leaveLosesWork: true },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.save_state_changed",
        payload: { state: "bogus", leaveLosesWork: false },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.place_changed",
        payload: { documentId: "  doc_1  ", headingSlug: "  intro  ", commentId: "  cmt_1  " },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.place_changed",
        payload: { entityType: "task", entityId: "  tsk_1  " },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.place_changed",
        payload: { entityType: "custom:note", entityId: "obj_1" },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.place_changed",
        payload: { headingSlug: "only-heading" },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.place_changed",
        payload: { documentId: "   " },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.spawn_thread",
        requestId: "req_sp",
        payload: {
          documentId: "doc_1",
          nodeId: null,
          selectionAnchor: { quote: "hello", headingSlug: "s1", startOffset: 0, endOffset: 5, extra: true },
          prompt: "Review",
          title: "Review doc",
        },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.spawn_thread",
        requestId: "req_sp_target",
        payload: {
          target: { entityType: "custom:spec", entityId: "  obj_9  " },
          selectionAnchor: null,
          prompt: "Review",
          title: "Review spec",
        },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.spawn_thread",
        requestId: "req_sp_bad",
        payload: { prompt: "Review", title: "Missing target" },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.spawn_thread",
        requestId: "req_sp_anchor_bad",
        payload: { documentId: "doc_1", selectionAnchor: { quote: "ok", startOffset: -1 }, prompt: "p", title: "t" },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.spawn_thread",
        payload: { documentId: "doc_1", prompt: "p", title: "t" },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_thread",
        requestId: "req_open",
        payload: {
          binding: {
            id: "bnd_1",
            documentId: "doc_1",
            adeKind: "bb",
            externalWorkspaceId: null,
            externalThreadId: "thr_1",
            deepLink: null,
            title: "Open",
            status: "running",
            ignoredExtra: "nope",
          },
        },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_thread",
        requestId: "req_open_target",
        payload: {
          binding: {
            id: "bnd_1",
            target: { entityType: "project", entityId: "prj_1" },
            adeKind: "bb",
            externalThreadId: "thr_1",
            title: "Open",
            status: "running",
          },
        },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_thread",
        requestId: "req_open_bad",
        payload: {
          binding: {
            id: "bnd_1",
            adeKind: "bb",
            externalThreadId: "thr_1",
            title: "Open",
            status: "running",
          },
        },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.copy",
        requestId: "req_copy",
        payload: { text: "" },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.copy",
        requestId: "req_copy_bad",
        payload: { text: 123 },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_url",
        requestId: "req_url",
        payload: { url: "  https://example.com/path?a=1#h  " },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_url",
        requestId: "req_url_too_long",
        payload: { url: `https://example.com/${"a".repeat(2050)}` },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_url",
        requestId: "req_url_js",
        payload: { url: "javascript:alert(1)" },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_url",
        requestId: "req_url_entity",
        payload: { url: "javascript&colon;alert(1)" },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_url",
        requestId: "req_url_pct",
        payload: { url: "%6aavascript:alert(1)" },
      },
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_url",
        requestId: "req_url_rel",
        payload: { url: "/relative/path" },
      },
    ];

    for (const input of cases) {
      const expected = parseInkadeToHostMessageZod(input);
      const actual = pureMod.parseInkadeToHostMessage(input);
      const schemaParsed = inkadeToHostMessageSchema.safeParse(input);
      if (schemaParsed.success) {
        expect(actual).toEqual(expected);
      } else {
        expect(actual).toBeNull();
        expect(expected).toBeNull();
      }
    }
  });

  test("pure.ts exports all Stage C C3a-2a and C3b purified symbols", async () => {
    const pureMod = await import("./pure.ts");
    const requiredExports = [
      "SYNC_LIFECYCLE_TRANSITIONS",
      "SYNC_MUTATION_STATUSES",
      "TOKEN_PERMISSIONS",
      "WORKSPACE_ROLES",
      "TASK_FILTER_DATE_BUCKETS",
      "SAVED_VIEW_BOARD_GROUPS",
      "TASKS_BOARD_GROUP_BYS",
      "TASKS_VIEW_MODES",
      "TASKS_GROUP_FILTERS",
      "TASKS_STATUS_FILTERS",
      "SAVED_VIEW_TASK_STATUS_FILTERS",
      "TASKS_QUICK_ADD_PRESETS",
      "DAILY_VIEW_MODES",
      "THREADS_VIEW_MODES",
      "SIDEBAR_MODES",
      "createClientDeterministicId",
      "outlineBaselineFromNode",
      "withOutlineBatchBaselines",
      "resolveLocalFirstMutationSettlement",
      "resolveSessionCapabilities",
      "buildTaskQuerySpec",
      "matchesTaskQuerySpec",
      "stripMarkdownToExcerpt",
      "stripMarkdownToPlainText",
      "todayLocalDateString",
      "DEFAULT_SERVER_URL",
      "SYNC_BLOB_CHUNK_MAX_BYTES",
      "SYNC_MAX_PROTOCOL_VERSION",
      "SYNC_OVERSIZE_ENTITY_BYTES",
      "SYNC_MAX_BATCH_BYTES",
      "SYNC_MAX_PUSH_BATCH_SIZE",
      "SYNC_PUSH_ERROR_CODES",
      "CLIPPER_TEMPLATE_BEHAVIORS",
      "CLIPPER_TEMPLATE_MARKER",
      "parseClipperTemplatePure",
      "parseClipperTemplateFromDocumentTemplate",
      "serializeClipperTemplateToDocumentTemplate",
    ] as const;
    for (const key of requiredExports) {
      expect(key in pureMod).toBe(true);
      expect(pureMod[key]).toBeDefined();
    }
  });

  test("parseClipperTemplatePure matches clipperTemplateSchema.safeParse 1:1 on valid, boundary, and invalid cases", () => {
    const minimal = { id: "  tpl_1  ", name: "  Article  " };
    const full = {
      id: "tpl_full",
      name: "Full Template",
      description: "desc",
      enabled: false,
      priority: -3,
      triggers: [
        { type: "url-prefix", pattern: "  https://example.com  " },
        { type: "glob", pattern: "https://*.example.com/**" },
        { type: "regex", pattern: "^https://example\\.com/posts/\\d+$" },
        { type: "schema-type", pattern: "NewsArticle" },
      ],
      behavior: "append-existing",
      targetSpaceId: "  spc_notes  ",
      titleTemplate: "  [Web] {{title}}  ",
      contentTemplate: "```md\n{{content}}\n```",
      tagsTemplate: "clip, web",
      properties: [
        { key: "  author  ", valueTemplate: "{{author}}" },
        { key: "published", valueTemplate: "{{date}}", type: "date" },
      ],
      appendToDaily: true,
      dailyLineTemplate: "- {{title}}",
      mirrorImages: false,
      saveHtmlSnapshot: false,
      unknownKey: "should-be-stripped",
    };

    const cases: readonly unknown[] = [
      null,
      undefined,
      "string",
      42,
      [],
      {},
      { id: "", name: "ok" },
      { id: "   ", name: "ok" },
      { id: "a".repeat(120), name: "b".repeat(120) },
      { id: "a".repeat(121), name: "ok" },
      { id: "ok", name: "b".repeat(121) },
      minimal,
      full,
      { ...minimal, description: "d".repeat(500) },
      { ...minimal, description: "d".repeat(501) },
      { ...minimal, enabled: "true" },
      { ...minimal, priority: 1.5 },
      { ...minimal, priority: Number.MAX_SAFE_INTEGER + 1 },
      { ...minimal, priority: Number.NaN },
      { ...minimal, behavior: "daily-only" },
      { ...minimal, behavior: "invalid-behavior" },
      { ...minimal, targetSpaceId: "" },
      { ...minimal, targetSpaceId: "   " },
      { ...minimal, targetSpaceId: "spc_ok_1" },
      { ...minimal, targetSpaceId: "doc_wrong_prefix" },
      { ...minimal, targetSpaceId: 123 },
      { ...minimal, targetSpaceId: undefined },
      { ...minimal, titleTemplate: "   " },
      { ...minimal, titleTemplate: "t".repeat(501) },
      { ...minimal, contentTemplate: 123 },
      { ...minimal, tagsTemplate: "t".repeat(1001) },
      { ...minimal, dailyLineTemplate: "d".repeat(1001) },
      { ...minimal, appendToDaily: "yes" },
      { ...minimal, mirrorImages: 1 },
      { ...minimal, saveHtmlSnapshot: null },
      { ...minimal, triggers: "not-array" },
      { ...minimal, triggers: [{ type: "unknown", pattern: "x" }] },
      { ...minimal, triggers: [{ type: "url-prefix", pattern: "   " }] },
      { ...minimal, triggers: [{ type: "url-prefix", pattern: "p".repeat(501) }] },
      { ...minimal, triggers: [{ type: "regex", pattern: "(a+)+" }] },
      { ...minimal, triggers: [{ type: "glob", pattern: "*a*b*c*d*e*f*g*h*i" }] },
      { ...minimal, triggers: [{ type: "url-prefix", pattern: "https://a.test", extra: 1 }] },
      { ...minimal, properties: "not-array" },
      { ...minimal, properties: [{ key: "", valueTemplate: "v" }] },
      { ...minimal, properties: [{ key: "k".repeat(121), valueTemplate: "v" }] },
      { ...minimal, properties: [{ key: "k", valueTemplate: "v".repeat(4001) }] },
      { ...minimal, properties: [{ key: "k", valueTemplate: "v", type: "invalid" }] },
      { ...minimal, properties: [{ key: "k", valueTemplate: "v", extra: true }] },
    ];

    for (const input of cases) {
      const zodRes = clipperTemplateSchema.safeParse(input);
      const pureRes = parseClipperTemplatePure(input);
      if (zodRes.success) {
        expect(pureRes).toEqual(zodRes.data);
      } else {
        expect(pureRes).toBeNull();
      }
    }

    const parsedFull = parseClipperTemplatePure(full);
    expect(parsedFull).not.toBeNull();
    const docTpl = serializeClipperTemplateToDocumentTemplate(parsedFull!);
    expect(docTpl.contentMarkdown).toContain(CLIPPER_TEMPLATE_MARKER);
    expect(parseClipperTemplateFromDocumentTemplate(docTpl)).toEqual(parsedFull);
    expect(
      parseClipperTemplateFromDocumentTemplate({ kind: "article", contentMarkdown: docTpl.contentMarkdown }),
    ).toBeNull();
    expect(
      parseClipperTemplateFromDocumentTemplate({ kind: "clip", contentMarkdown: `${CLIPPER_TEMPLATE_MARKER}\n\`\`\`json\n{bad\n\`\`\`` }),
    ).toBeNull();
  });

  test("parseCanonicalFilterRulesArray and decodeFilterRulesFromParam match canonicalFilterRulesArraySchema 1:1", () => {
    const schema = z.array(canonicalFilterRuleSchema).max(50);
    const encodeRaw = (value: string): string =>
      Buffer.from(value, "utf8")
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");

    const validRule = { dimId: "tag", operator: "is_any_of" as const, values: ["alpha", "beta"] };
    const fiftyRules = Array.from({ length: 50 }, (_, i) => ({
      dimId: `dim_${i}`,
      operator: "is" as const,
      values: [`v_${i}`],
    }));
    const fiftyOneRules = [...fiftyRules, { dimId: "dim_50", operator: "is" as const, values: ["v"] }];
    const fiftyValues = Array.from({ length: 50 }, (_, i) => `val_${i}`);
    const fiftyOneValues = [...fiftyValues, "val_50"];

    const cases: readonly unknown[] = [
      null,
      undefined,
      "not-an-array",
      42,
      {},
      [],
      [null],
      [[]],
      [new Date("2026-01-01T00:00:00.000Z")],
      [{ dimId: "", operator: "is", values: ["a"] }],
      [{ dimId: "d".repeat(64), operator: "is", values: ["a"] }],
      [{ dimId: "d".repeat(65), operator: "is", values: ["a"] }],
      [{ dimId: 123, operator: "is", values: ["a"] }],
      [{ dimId: "tag", operator: "contains", values: ["a"] }],
      [{ dimId: "tag", operator: 99, values: ["a"] }],
      [{ dimId: "tag", operator: "is", values: [] }],
      [{ dimId: "tag", operator: "is", values: "a" }],
      [{ dimId: "tag", operator: "is", values: [""] }],
      [{ dimId: "tag", operator: "is", values: [1] }],
      [{ dimId: "tag", operator: "is", values: ["x".repeat(200)] }],
      [{ dimId: "tag", operator: "is", values: ["x".repeat(201)] }],
      [{ dimId: "tag", operator: "is_not", values: fiftyValues }],
      [{ dimId: "tag", operator: "is_not", values: fiftyOneValues }],
      fiftyRules,
      fiftyOneRules,
      [{ ...validRule, extra: "stripped" }],
      [validRule, { dimId: "priority", operator: "is_not", values: ["p4"] }],
    ];

    for (const input of cases) {
      const zodResult = schema.safeParse(input);
      const pureResult = parseCanonicalFilterRulesArray(input);
      if (zodResult.success) {
        expect(pureResult).toEqual(zodResult.data);
      } else {
        expect(pureResult).toBeNull();
      }
      if (input !== undefined && !(input instanceof Date)) {
        const param = encodeRaw(JSON.stringify(input));
        const decoded = decodeFilterRulesFromParam(param);
        if (zodResult.success) {
          expect(decoded).toEqual(zodResult.data);
        } else {
          expect(decoded).toEqual([]);
        }
      }
    }

    const roundTrip = [{ dimId: "tag", operator: "is_any_of" as const, values: ["研发", "设计"] }];
    expect(decodeFilterRulesFromParam(encodeFilterRulesToParam(roundTrip))).toEqual(roundTrip);
    expect(decodeFilterRulesFromParam("_w")).toEqual([]);
    expect(decodeFilterRulesFromParam(encodeRaw("{bad-json"))).toEqual([]);
  });

  test("stripMarkdownToPlainText and stripMarkdownToExcerpt handle frontmatter, fences, wikilinks, callouts, inkade://, >=, and CJK", () => {
    const md = [
      "---",
      "title: Secret Frontmatter",
      "tags: [hidden]",
      "---",
      "# 标题 Heading",
      "<!-- hidden comment -->",
      "> [!NOTE] Callout body with [[doc_1|显示别名]] and [[纯链接]]",
      ">= 90% coverage target",
      "See inkade://doc/12345 and `inkade://task/99` and [外部链接](https://example.com)",
      '<span class="badge">徽章</span> **加粗** _斜体_',
      "```inkade-view",
      "query: hidden_view_token",
      "```",
      "~~~INKADE-PENDING id=p1",
      "status: hidden_pending_token",
      "~~~",
      "```ts",
      "const keptCodeKeyword = computeDelta(a >= b);",
      "```",
      "~~~py",
      "def py_search_token(): return 42",
      "~~~",
      "- [x] 完成项",
    ].join("\n");

    const plain = stripMarkdownToPlainText(md);
    expect(plain).not.toContain("Secret Frontmatter");
    expect(plain).not.toContain("hidden comment");
    expect(plain).not.toContain("hidden_view_token");
    expect(plain).not.toContain("hidden_pending_token");
    expect(plain).not.toContain("[!NOTE]");
    expect(plain).not.toContain("inkade://");
    expect(plain).not.toContain("<span");
    expect(plain).not.toContain("https://example.com");
    expect(plain).not.toContain("doc_1|");
    expect(plain).toContain("标题 Heading");
    expect(plain).toContain("Callout body with 显示别名 and 纯链接");
    expect(plain).toContain(">= 90% coverage target");
    expect(plain).toContain("外部链接");
    expect(plain).toContain("徽章 加粗 斜体");
    expect(plain).toContain("const keptCodeKeyword = computeDelta(a >= b);");
    expect(plain).toContain("def py_search_token(): return 42");
    expect(plain).toContain("完成项");

    const excerpt = stripMarkdownToExcerpt(md, 400);
    expect(excerpt).not.toContain("keptCodeKeyword");
    expect(excerpt).not.toContain("py_search_token");
    expect(excerpt).not.toContain("hidden_view_token");
    expect(excerpt).toContain("标题 Heading");
    expect(excerpt).toContain("显示别名");
    expect(excerpt).toContain(">= 90% coverage target");

    expect(stripMarkdownToPlainText("")).toBe("");
    expect(stripMarkdownToPlainText("   \n\t ")).toBe("");
    expect(stripMarkdownToPlainText("```ts\nconst unclosed = 1;")).toBe("const unclosed = 1;");
  });
});
