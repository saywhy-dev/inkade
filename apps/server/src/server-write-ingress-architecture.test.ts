import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

/**
 * Transport-vs-kernel guardrail: HTTP routes and MCP tool handlers are *transport only*. They must
 * reach persistence exclusively through `CommandPipeline` / typed services (`@inkade/db` repository
 * ports), never by importing Drizzle or raw `@inkade/db` schema tables, and never by calling a
 * mutating `kernel.*` store method inline. Those two bypasses are exactly how a write escaped the
 * pipeline (and its scope/idempotency/audit/realtime-poke guarantees) before this gate existed.
 *
 * This file exports nothing on purpose: it is a gate, not a library.
 */

const SERVER_SRC_DIR = import.meta.dir;
const REPO_ROOT = resolve(SERVER_SRC_DIR, "..", "..", "..");
const TRANSPORT_ROOTS = ["routes", "mcp"] as const;
const SOURCE_FILE_RE = /\.[cm]?tsx?$/;
const TEST_OR_DECLARATION_FILE_RE = /\.(?:test|spec)\.[cm]?tsx?$|\.d\.[cm]?ts$/;

/** Module specifiers that hand transport code a direct Drizzle handle. */
const FORBIDDEN_DRIZZLE_SPECIFIERS = ["drizzle-orm"] as const;
/** Module specifiers that hand transport code raw schema tables instead of repository ports. */
const FORBIDDEN_SCHEMA_SPECIFIERS = ["@inkade/db/schema", "@inkade/db/src/schema"] as const;
/** Relative imports resolving into the raw schema module are banned too. */
const RAW_SCHEMA_PATH_SEGMENT = "/packages/db/src/schema";

/** Kernel members that are whole-transaction escapes regardless of arguments. */
const MUTATING_KERNEL_MEMBERS: ReadonlySet<string> = new Set(["withTx"]);
/** `kernel.sqlite.*` methods that execute or mutate SQL. */
const MUTATING_SQLITE_METHODS: ReadonlySet<string> = new Set([
  "exec",
  "get",
  "all",
  "run",
  "query",
  "prepare",
  "insert",
  "update",
  "delete",
  "transaction",
]);
/** `kernel.tx.*` methods that execute or mutate SQL. */
const MUTATING_TX_METHODS: ReadonlySet<string> = new Set([
  "runInTx",
  "transaction",
  "execute",
  "run",
  "insert",
  "update",
  "delete",
]);
/**
 * Kernel stores whose *mutating* methods are banned inside transport. Read-only members on the same
 * stores stay legal (`kernel.proseTree.getDocumentById`, `kernel.workspaceAuth.getSpaceById`,
 * `kernel.getCachedWorkspaceSpaces`, ...): transport may read, never write.
 */
const MUTATING_STORE_VERBS: Readonly<Record<string, readonly string[]>> = {
  proseTree: [
    "create",
    "update",
    "delete",
    "trash",
    "restore",
    "softDelete",
    "move",
    "patch",
    "append",
    "save",
    "purge",
    "batch",
  ],
  work: [
    "create",
    "update",
    "delete",
    "replace",
    "mark",
    "reschedule",
    "complete",
    "assign",
    "release",
  ],
  object: [
    "create",
    "update",
    "delete",
    "upsert",
    "register",
    "mark",
    "attach",
    "detach",
    "rename",
    "claim",
    "ack",
    "record",
  ],
  blob: ["create", "update", "delete", "bind", "unbind", "purge"],
  searchRag: ["upsert", "delete", "index", "purge"],
  syncAudit: ["append", "save", "record", "claim", "complete", "release", "prune", "purge"],
  workspaceAuth: ["create", "update", "delete", "archive", "revoke", "upsert", "set", "touch"],
};

interface TransportViolation {
  readonly file: string;
  readonly line: number;
  readonly detail: string;
}

interface TransportSource {
  readonly absPath: string;
  readonly sourceFile: ts.SourceFile;
}

function toRepoRelative(absPath: string): string {
  return relative(REPO_ROOT, absPath).split(sep).join("/");
}

function listTransportSourceFiles(absDir: string): string[] {
  const found: string[] = [];
  if (!existsSync(absDir)) return found;
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const absEntry = join(absDir, entry.name);
    if (entry.isDirectory()) {
      found.push(...listTransportSourceFiles(absEntry));
      continue;
    }
    if (!SOURCE_FILE_RE.test(entry.name) || TEST_OR_DECLARATION_FILE_RE.test(entry.name)) continue;
    found.push(absEntry);
  }
  return found;
}

function parseSource(absPath: string, sourceText: string): ts.SourceFile {
  return ts.createSourceFile(toRepoRelative(absPath), sourceText, ts.ScriptTarget.Latest, true);
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function isForbiddenSpecifier(specifier: string, fromAbsPath: string): string | null {
  const drizzle = FORBIDDEN_DRIZZLE_SPECIFIERS.find(
    (prefix) => specifier === prefix || specifier.startsWith(`${prefix}/`),
  );
  if (drizzle) return `imports "${specifier}" (direct Drizzle handle)`;

  const schema = FORBIDDEN_SCHEMA_SPECIFIERS.find(
    (prefix) => specifier === prefix || specifier.startsWith(`${prefix}/`),
  );
  if (schema) return `imports "${specifier}" (raw Drizzle schema tables)`;

  if (specifier.startsWith(".")) {
    const resolvedSpecifier = resolve(dirname(fromAbsPath), specifier).split(sep).join("/");
    if (resolvedSpecifier.includes(RAW_SCHEMA_PATH_SEGMENT)) {
      return `imports "${specifier}" (raw Drizzle schema tables)`;
    }
  }
  return null;
}

function moduleSpecifiersOf(sf: ts.SourceFile): Array<{ specifier: string; node: ts.Node }> {
  const specs: Array<{ specifier: string; node: ts.Node }> = [];
  const record = (node: ts.Node, value: string | undefined): void => {
    if (value !== undefined) specs.push({ specifier: value, node });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const moduleSpecifier = node.moduleSpecifier;
      if (moduleSpecifier && ts.isStringLiteral(moduleSpecifier)) {
        record(node, moduleSpecifier.text);
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const dynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const requireCall = ts.isIdentifier(callee) && callee.text === "require";
      const [firstArgument] = node.arguments;
      if (
        (dynamicImport || requireCall) &&
        firstArgument !== undefined &&
        ts.isStringLiteral(firstArgument)
      ) {
        record(node, firstArgument.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specs;
}

/** Flattens `a.b.c` / `a["b"].c` access chains into a dotted string; null for computed/other callees. */
function flattenAccessChain(expression: ts.Expression): string | null {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) {
    const head = flattenAccessChain(expression.expression);
    return head === null ? null : `${head}.${expression.name.text}`;
  }
  if (ts.isElementAccessExpression(expression)) {
    const head = flattenAccessChain(expression.expression);
    const key = expression.argumentExpression;
    if (head === null || key === undefined) return null;
    const name =
      ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key) ? key.text : null;
    return name === null ? null : `${head}.${name}`;
  }
  return null;
}

function isMutatingStoreMethod(method: string, verbs: readonly string[]): boolean {
  return verbs.some((verb) => {
    if (method === verb) return true;
    if (!method.startsWith(verb)) return false;
    const boundary = method.charAt(verb.length);
    return boundary !== "" && boundary !== boundary.toLowerCase();
  });
}

/** Classifies a dotted `kernel.*` chain as a mutating kernel write, or null when read-only. */
function kernelWriteOf(chain: string): string | null {
  const segments = chain.split(".");
  const kernelIndex = segments.lastIndexOf("kernel");
  if (kernelIndex < 0) return null;
  const [member, method, ...deeper] = segments.slice(kernelIndex + 1);
  if (member === undefined || deeper.length > 0) return null;

  if (method === undefined) {
    return MUTATING_KERNEL_MEMBERS.has(member) ? `calls \`kernel.${member}\`` : null;
  }
  if (member === "sqlite") {
    return MUTATING_SQLITE_METHODS.has(method) ? `calls \`kernel.sqlite.${method}\`` : null;
  }
  if (member === "tx") {
    return MUTATING_TX_METHODS.has(method) ? `calls \`kernel.tx.${method}\`` : null;
  }
  const verbs = MUTATING_STORE_VERBS[member];
  if (verbs === undefined) return null;
  return isMutatingStoreMethod(method, verbs) ? `calls \`kernel.${member}.${method}\`` : null;
}

function scanForbiddenImports(absPath: string, sf: ts.SourceFile): TransportViolation[] {
  const violations: TransportViolation[] = [];
  for (const { specifier, node } of moduleSpecifiersOf(sf)) {
    const reason = isForbiddenSpecifier(specifier, absPath);
    if (reason === null) continue;
    violations.push({ file: toRepoRelative(absPath), line: lineOf(sf, node), detail: reason });
  }
  return violations;
}

function scanKernelWrites(absPath: string, sf: ts.SourceFile): TransportViolation[] {
  const violations: TransportViolation[] = [];
  const seen = new Set<string>();
  const visit = (node: ts.Node): void => {
    const chain = ts.isCallExpression(node)
      ? flattenAccessChain(node.expression)
      : ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
        ? flattenAccessChain(node)
        : null;
    if (chain !== null) {
      const reason = kernelWriteOf(chain);
      const key = `${node.getStart(sf)}:${String(reason)}`;
      if (reason !== null && !seen.has(key)) {
        seen.add(key);
        violations.push({ file: toRepoRelative(absPath), line: lineOf(sf, node), detail: reason });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

function formatViolations(violations: readonly TransportViolation[]): string {
  return violations.map((v) => `${v.file}:${v.line} ${v.detail}`).join("\n");
}

const TRANSPORT_FILES = TRANSPORT_ROOTS.flatMap((root) =>
  listTransportSourceFiles(join(SERVER_SRC_DIR, root)),
);

let transportSourceCache: TransportSource[] | null = null;

async function transportSources(): Promise<TransportSource[]> {
  if (transportSourceCache !== null) return transportSourceCache;
  transportSourceCache = await Promise.all(
    TRANSPORT_FILES.map(async (absPath) => ({
      absPath,
      sourceFile: parseSource(absPath, await Bun.file(absPath).text()),
    })),
  );
  return transportSourceCache;
}

describe("server transport-vs-kernel guardrails (write ingress)", () => {
  test("scans every non-test route and MCP source file (fail-closed on an empty scan)", async () => {
    expect(TRANSPORT_FILES.length).toBeGreaterThan(40);
    for (const root of TRANSPORT_ROOTS) {
      const rootFiles = TRANSPORT_FILES.filter((file) =>
        toRepoRelative(file).startsWith(`apps/server/src/${root}/`),
      );
      expect(rootFiles.length).toBeGreaterThan(0);
    }
    // A pure TypeScript scanner must recognise every scanned file as a parseable source file.
    const sources = await transportSources();
    const unparsed = sources
      .filter((source) => source.sourceFile.statements.length === 0)
      .map((source) => toRepoRelative(source.absPath));
    expect(unparsed).toEqual([]);
  });

  test("no route or MCP file imports drizzle-orm or raw @inkade/db schema tables", async () => {
    const sources = await transportSources();
    const violations = sources.flatMap((source) =>
      scanForbiddenImports(source.absPath, source.sourceFile),
    );
    expect(formatViolations(violations)).toBe("");
  });

  test("no route or MCP file calls a mutating kernel store method or transaction escape", async () => {
    const sources = await transportSources();
    const violations = sources.flatMap((source) => scanKernelWrites(source.absPath, source.sourceFile));
    expect(formatViolations(violations)).toBe("");
  });

  test("the delegged dispatcher and sync-poke helpers stay out of transport", async () => {
    expect(existsSync(join(SERVER_SRC_DIR, "application", "dispatcher.ts"))).toBe(false);

    const apiV1 = await Bun.file(join(SERVER_SRC_DIR, "routes", "api-v1.ts")).text();
    expect(apiV1).not.toContain("SYNC_POKE_ENTITY_PATH_PATTERNS");

    const mcpServer = await Bun.file(join(SERVER_SRC_DIR, "mcp", "server.ts")).text();
    expect(mcpServer).not.toContain("shouldEmitMcpSyncPoke");
  });

  test("the scanner itself is not vacuous: it flags bypasses and allows read-only kernel access", () => {
    const syntheticPath = join(SERVER_SRC_DIR, "routes", "v1", "synthetic-bypass.ts");
    const sf = ts.createSourceFile(
      "synthetic-bypass.ts",
      [
        'import { sqliteTable } from "drizzle-orm/sqlite-core";',
        'import * as schema from "@inkade/db/schema/sqlite";',
        'import { rawTables } from "../../../../../packages/db/src/schema/sqlite.ts";',
        "export async function bypass(deps: Deps): Promise<void> {",
        '  await deps.kernel.proseTree.createDocument("w", { title: "x" });',
        '  await deps.kernel.work.deleteProject("w", "p");',
        '  await deps.kernel.object.upsertEntity("e");',
        '  await deps.kernel.blob.purgeOrphans();',
        '  await deps.kernel.searchRag.deleteDocument("d");',
        '  await deps.kernel.syncAudit.recordMutation("m");',
        '  await deps.kernel.workspaceAuth.setSpaceArchived("s");',
        '  await deps.kernel["proseTree"]["createDocument"]("w", { title: "bracket" });',
        "  await deps.kernel.withTx(async () => undefined);",
        "  await deps.kernel.tx.runInTx(async () => undefined);",
        '  deps.kernel.sqlite.prepare("delete from documents").run();',
        "}",
        "export async function readsOnly(deps: Deps): Promise<void> {",
        '  await deps.kernel.proseTree.getDocumentById("w", "d");',
        '  await deps.kernel.proseTree.listDocuments("w");',
        '  await deps.kernel.workspaceAuth.getSpaceById("w", "s");',
        "  await deps.kernel.getCachedWorkspaceSpaces();",
        "  await consume(deps.kernel.proseTree);",
        '  await deps.kernel.work.listProjects("w");',
        "}",
        "const late = () => import(\"drizzle-orm\");",
        "const required = require(\"@inkade/db/schema\");",
      ].join("\n"),
      ts.ScriptTarget.Latest,
      true,
    );

    const importViolations = scanForbiddenImports(syntheticPath, sf).map((v) => v.detail);
    expect(importViolations).toEqual([
      'imports "drizzle-orm/sqlite-core" (direct Drizzle handle)',
      'imports "@inkade/db/schema/sqlite" (raw Drizzle schema tables)',
      'imports "../../../../../packages/db/src/schema/sqlite.ts" (raw Drizzle schema tables)',
      'imports "drizzle-orm" (direct Drizzle handle)',
      'imports "@inkade/db/schema" (raw Drizzle schema tables)',
    ]);

    const writeViolations = scanKernelWrites(syntheticPath, sf).map((v) => v.detail);
    expect(writeViolations).toEqual([
      "calls `kernel.proseTree.createDocument`",
      "calls `kernel.work.deleteProject`",
      "calls `kernel.object.upsertEntity`",
      "calls `kernel.blob.purgeOrphans`",
      "calls `kernel.searchRag.deleteDocument`",
      "calls `kernel.syncAudit.recordMutation`",
      "calls `kernel.workspaceAuth.setSpaceArchived`",
      // Bracket access is the same bypass: `deps.kernel["proseTree"]["createDocument"]`.
      "calls `kernel.proseTree.createDocument`",
      "calls `kernel.withTx`",
      "calls `kernel.tx.runInTx`",
      "calls `kernel.sqlite.prepare`",
    ]);
  });
});
