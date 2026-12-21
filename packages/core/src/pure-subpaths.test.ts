import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import {
  INKADE_EMBED_PROTOCOL,
  inkadeToHostMessageSchema,
  parseInkadeToHostMessage as parseInkadeToHostMessageZod,
} from "./embed-bridge.ts";

const CORE_SRC_DIR = resolve(import.meta.dir);

const FORBIDDEN_BUNDLE_MARKERS = [
  "ZodError",
  "zod/v4",
  "safeParseAsync",
  "chrono-node",
  "rrule-temporal",
  "gpt-tokenizer",
  "remark-parse",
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
const HEAVY = new Set(["zod", "chrono-node", "rrule-temporal", "gpt-tokenizer", "remark-parse", "unified", "yaml"]);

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
  test("pure.ts, clipper-lite.ts, contracts/index.ts, and protocol-lite.ts have zero transitive static value imports of zod or heavy parsers", async () => {
    for (const entry of [
      "pure.ts",
      "clipper-lite.ts",
      "contracts/index.ts",
      "protocol-lite.ts",
    ] as const) {
      const chain = await findTransitiveHeavyImportChain(resolve(CORE_SRC_DIR, entry));
      expect(chain).toBeNull();
    }
  });

  test("pure.ts, clipper-lite.ts, contracts/index.ts, and protocol-lite.ts bundle cleanly without zod or heavy parsers", async () => {
    const entries = [
      "pure.ts",
      "clipper-lite.ts",
      "contracts/index.ts",
      "protocol-lite.ts",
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
});
