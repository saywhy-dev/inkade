import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tsParser from "@typescript-eslint/parser";
import { ESLint } from "eslint";
import { auditDomainLiterals } from "./check-domain-literals.ts";
import { inkadeArchitecturePlugin } from "./eslint-plugins/architecture/index.ts";
import {
  getDomainLiteralCatalog,
  resolveCanonicalLiteralSet,
} from "./lib/domain-literal-catalog.ts";
import { matchesOpenStringRegistry } from "./lib/domain-literal-open-strings.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface LintFixture {
  readonly dir: string;
  readonly eslint: ESLint;
}

function createTypeAwareLintFixture(): LintFixture {
  const dir = mkdtempSync(join(tmpdir(), "inkade-domain-lit-test-"));
  tempDirs.push(dir);

  const tsconfigPath = join(dir, "tsconfig.json");
  writeFileSync(
    tsconfigPath,
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          allowImportingTsExtensions: true,
          verbatimModuleSyntax: true,
          paths: {
            "@inkade/core": [resolve(REPO_ROOT, "packages/core/src/index.ts")],
          },
        },
        include: ["**/*.ts"],
      },
      null,
      2,
    ),
    "utf8",
  );

  const eslint = new ESLint({
    overrideConfigFile: true,
    cwd: dir,
    overrideConfig: [
      {
        files: ["**/*.ts"],
        languageOptions: {
          parser: tsParser,
          parserOptions: {
            project: tsconfigPath,
            tsconfigRootDir: dir,
          },
        },
        plugins: {
          "inkade-arch": inkadeArchitecturePlugin as never,
        },
        rules: {
          "inkade-arch/no-domain-literal": "error",
        },
      },
    ],
  });
  return { dir, eslint };
}

async function lintVirtualFile(
  fixture: LintFixture,
  relPath: string,
  code: string,
) {
  const absPath = join(fixture.dir, relPath);
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, code, "utf8");
  const results = await fixture.eslint.lintFiles([absPath]);
  return results[0]?.messages ?? [];
}

describe("domain-literal-catalog", () => {
  test("discovers runtime LiteralSets dynamically and maps derived subsets to root owners", () => {
    const catalog = getDomainLiteralCatalog(REPO_ROOT);
    expect(catalog.entries.length).toBeGreaterThanOrEqual(145);

    const docKinds = catalog.byName.get("DOCUMENT_KINDS");
    expect(docKinds?.definingFile).toBe("packages/core/src/domain-constants-pure.ts");
    expect(docKinds?.isDerivedSubset).toBe(false);
    expect(docKinds?.valueToKey.get("outline")).toBe("Outline");
    expect(docKinds?.exportedInPure).toBe(true);
    expect(docKinds?.exportedInRoot).toBe(true);

    for (const derivedName of [
      "SYNC_WRITABLE_UPSERT_ENTITY_TYPES",
      "SYNC_READONLY_ENTITY_TYPES",
      "SYNC_PATCHABLE_ENTITY_TYPES",
      "SYNC_LIFECYCLE_ENTITY_TYPES",
      "PROTOCOL_LITE_CLASS_A_ENTITY_TYPES",
      "PROTOCOL_LITE_CLASS_B_ENTITY_TYPES",
      "PROTOCOL_LITE_ENTITY_TYPES",
      "SYNC_CLASS_A_ENTITY_TYPES",
      "SYNC_CLASS_B_ENTITY_TYPES",
      "SYNC_ENTITY_TYPES",
    ]) {
      const entry = catalog.byName.get(derivedName);
      expect(entry?.isDerivedSubset).toBe(true);
      expect(entry?.rootCanonicalName).toBe("CORE_ENTITY_TYPES");
    }

    const protocolLiteA = catalog.byName.get("PROTOCOL_LITE_CLASS_A_ENTITY_TYPES");
    expect(protocolLiteA?.exportedInProtocolLite).toBe(true);
    expect(protocolLiteA?.exportedInRoot).toBe(false);

    const syncClassA = catalog.byName.get("SYNC_CLASS_A_ENTITY_TYPES");
    expect(syncClassA?.isAliasOf).toBe("PROTOCOL_LITE_CLASS_A_ENTITY_TYPES");

    const resolved = resolveCanonicalLiteralSet(
      catalog,
      ["document", "task"],
      "task",
    );
    expect(resolved.status).toBe("unique");
    if (resolved.status === "unique") {
      expect(resolved.entry.exportName).toBe("CORE_ENTITY_TYPES");
      expect(resolved.key).toBe("Task");
    }

    const ambig = resolveCanonicalLiteralSet(
      catalog,
      ["human", "agent"],
      "agent",
    );
    expect(ambig.status).toBe("ambiguous");

    const exactAlias = resolveCanonicalLiteralSet(
      catalog,
      ["concise", "detailed"],
      "concise",
      "AskSynthesisDepth",
    );
    expect(exactAlias.status).toBe("unique");
    if (exactAlias.status === "unique") {
      expect(exactAlias.entry.exportName).toBe("ASK_SYNTHESIS_DEPTHS");
    }
  });
});

describe("inkade-arch/no-domain-literal (type-aware ESLint)", () => {
  const fixture = createTypeAwareLintFixture();

  test("flags narrow literal comparisons, switch cases, and membership checks", async () => {
    const messages = await lintVirtualFile(
      fixture,
      "src/pos-basic.ts",
      `import type { DocumentKind } from "@inkade/core";
export function check(kind: DocumentKind, list: readonly DocumentKind[], set: ReadonlySet<DocumentKind>): boolean {
  if (kind === "outline") return true;
  if (list.includes("clip")) return true;
  if (set.has("article")) return true;
  switch (kind) {
    case "article":
      return true;
    default:
      return false;
  }
}
`,
    );
    expect(messages.map((m) => m.messageId)).toEqual([
      "domainLiteral",
      "domainLiteral",
      "domainLiteral",
      "domainLiteral",
    ]);
    expect(messages[0]?.message).toContain("DOCUMENT_KINDS.byKey.Outline");
    expect(messages[1]?.message).toContain("DOCUMENT_KINDS.byKey.Clip");
    expect(messages[2]?.message).toContain("DOCUMENT_KINDS.byKey.Article");
  });

  test("uses un-narrowed declared type in if/else-if and prefers root CORE_ENTITY_TYPES over derived subsets", async () => {
    const messages = await lintVirtualFile(
      fixture,
      "src/pos-root-priority.ts",
      `import type { SyncWritableUpsertEntityType } from "@inkade/core";
export function route(op: { readonly entityType: SyncWritableUpsertEntityType }): number {
  if (op.entityType === "document") return 1;
  else if (op.entityType === "task") return 2;
  else if (op.entityType === "space") return 3;
  return 0;
}
`,
    );
    expect(messages).toHaveLength(3);
    for (const msg of messages) {
      expect(msg.messageId).toBe("domainLiteral");
      expect(msg.message).toContain("CORE_ENTITY_TYPES.byKey.");
      expect(msg.message).not.toContain("SYNC_WRITABLE_UPSERT_ENTITY_TYPES");
    }
  });

  test("catches single-step const aliasing bypass", async () => {
    const messages = await lintVirtualFile(
      fixture,
      "src/pos-alias-evasion.ts",
      `import type { SyncWritableUpsertEntityType } from "@inkade/core";
export function bypass(op: { readonly entityType: SyncWritableUpsertEntityType }): boolean {
  const tmp = "document";
  return op.entityType === tmp;
}
`,
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]?.messageId).toBe("domainLiteral");
    expect(messages[0]?.message).toContain("CORE_ENTITY_TYPES.byKey.Document");
  });

  test("catches duplicate handwritten domain subsets (includes, new Set, z.enum, const array)", async () => {
    const messages = await lintVirtualFile(
      fixture,
      "src/pos-subsets.ts",
      `declare const z: { enum<T extends readonly [string, ...string[]]>(vals: T): unknown };
export function subsets(x: string): boolean {
  const a = ["outline", "article"].includes(x);
  const b = new Set(["document", "task"]);
  const c = z.enum(["outline", "article"]);
  const d = ["outline", "article"];
  return a && b.size > 0 && Boolean(c) && d.length > 0;
}
`,
    );
    expect(messages.map((m) => m.messageId)).toEqual([
      "duplicateDomainSubset",
      "duplicateDomainSubset",
      "duplicateDomainSubset",
      "duplicateDomainSubset",
    ]);
  });

  test("flags unregistered wide-string domain field comparison and ambiguous core subsets", async () => {
    const messages = await lintVirtualFile(
      fixture,
      "src/pos-open-and-ambig.ts",
      `export function openField(x: { readonly entityType: string }): boolean {
  return x.entityType === "document";
}
export function ambigAuthor(author: "human" | "agent"): boolean {
  return author === "agent";
}
`,
    );
    expect(messages.map((m) => m.messageId)).toEqual([
      "openDomainLiteral",
      "domainLiteralAmbiguous",
    ]);
    expect(messages[1]?.message).toContain("ACTOR_TYPES");
    expect(messages[1]?.message).toContain("COMMENT_AUTHOR_TYPES");
  });

  test("ignores typeof, string.includes, Map.has, mdast node.type, local unions, (string & {}), and non-domain props", async () => {
    const messages = await lintVirtualFile(
      fixture,
      "src/neg-clean.ts",
      `type LocalTab = "open" | "resolved" | "custom_tab";
type OpenPerm = "read" | "write" | (string & {});
interface MdNode { readonly type: "html" | "code" | "text" }
export function clean(
  x: unknown,
  str: string,
  map: ReadonlyMap<string, number>,
  node: MdNode,
  tab: LocalTab,
  perm: OpenPerm,
  queryKey: readonly string[],
  lastSegment: string,
): boolean {
  if (typeof x === "string") return true;
  if (str.includes("document")) return true;
  if (map.has("document")) return true;
  if (node.type === "html") return true;
  if (tab === "open") return true;
  if (perm === "read") return true;
  if (queryKey[1] === "task") return true;
  if (lastSegment === "task") return true;
  return false;
}
`,
    );
    expect(messages).toEqual([]);
  });

  test("exempts zero-core packages (packages/ui, packages/i18n), OPEN_STRING_REGISTRY entries, defineLiteralSet definitions, SQL schema files, and release-probes wide checks", async () => {
    const uiMirrorMsgs = await lintVirtualFile(
      fixture,
      "packages/ui/src/composites/notifier.ts",
      `import type { DocumentKind } from "@inkade/core";
export const UI_ERROR_CATEGORIES = [
  "retryable",
  "permanent",
  "protocol",
  "auth",
  "conflict",
  "not_found",
] as const;
export function check(kind: DocumentKind): boolean {
  return kind === "outline";
}
`,
    );
    expect(uiMirrorMsgs).toEqual([]);

    const i18nMsgs = await lintVirtualFile(
      fixture,
      "packages/i18n/src/locale.ts",
      `export const SUPPORTED_LOCALES = ["zh-CN", "en-US"] as const;\n`,
    );
    expect(i18nMsgs).toEqual([]);

    const idempotencyMsgs = await lintVirtualFile(
      fixture,
      "packages/db/src/repositories/sqlite/stores/sync-audit/idempotency-ops.ts",
      `export function mapStatus(row: { readonly status: string }): string {
  return row.status === "completed" ? "completed" : "pending";
}
`,
    );
    expect(idempotencyMsgs).toEqual([]);

    const defMsgs = await lintVirtualFile(
      fixture,
      "packages/core/src/custom-def.ts",
      `import { defineLiteralSet } from "@inkade/core";
export const LOCAL_DEF = defineLiteralSet(["outline", "article"]);
`,
    );
    expect(defMsgs).toEqual([]);

    const schemaMsgs = await lintVirtualFile(
      fixture,
      "packages/db/src/schema/sqlite/docs.ts",
      `export function check(x: { readonly kind: string }): boolean {
  return x.kind === "outline";
}
`,
    );
    expect(schemaMsgs).toEqual([]);

    const probeMsgs = await lintVirtualFile(
      fixture,
      "apps/server/src/release-probes/sample.ts",
      `export function probe(payload: { readonly status: string }): boolean {
  const dup = ["outline", "article"];
  return payload.status === "open" && dup.length > 0;
}
`,
    );
    expect(probeMsgs.map((m) => m.messageId)).toEqual(["duplicateDomainSubset"]);
  });

  test("does not exempt private mobile-editor-outline-commands color parameter", async () => {
    expect(
      matchesOpenStringRegistry(
        "packages/editor-host/src/mobile-editor-outline-commands.ts",
        "color",
        "amber",
      ),
    ).toBe(false);

    const msgs = await lintVirtualFile(
      fixture,
      "packages/editor-host/src/mobile-editor-outline-commands.ts",
      `export function wrapDomSelectionWithHtmlHighlight(color: string): boolean {
  return color === "amber";
}
`,
    );
    expect(msgs.map((m) => m.messageId)).toEqual(["openDomainLiteral"]);
  });

  test("flags built-in literals in OpenEntityType/EntityTypePattern/SyncObject* template unions without flagging custom:* or wildcards", async () => {
    const msgs = await lintVirtualFile(
      fixture,
      "src/pos-open-entity-templates.ts",
      `import type {
  EntityTypePattern,
  OpenEntityType,
  SyncObjectLifecycleEntityType,
  SyncObjectPatchEntityType,
  SyncObjectUpsertEntityType,
} from "@inkade/core";

export function checkTemplates(
  openType: OpenEntityType,
  pattern: EntityTypePattern,
  upsertType: SyncObjectUpsertEntityType,
  patchType: SyncObjectPatchEntityType,
  lifecycleType: SyncObjectLifecycleEntityType,
  localTemplate: "task" | "custom_route" | \`route:\${string}\`,
): boolean {
  if (openType === "document") return true;
  if (openType === "custom:invoice") return true;
  if (pattern === "task") return true;
  if (pattern === "*") return true;
  if (pattern === "custom:*") return true;
  if (pattern === "custom:invoice") return true;
  if (upsertType === "document") return true;
  if (patchType === "task") return true;
  if (lifecycleType === "project") return true;
  if (localTemplate === "task") return true;
  switch (openType) {
    case "space":
    case "custom:wiki":
      return true;
    default:
      return false;
  }
}
`,
    );
    expect(msgs.map((m) => m.messageId)).toEqual([
      "domainLiteral",
      "domainLiteral",
      "domainLiteral",
      "domainLiteral",
      "domainLiteral",
      "domainLiteral",
    ]);
    for (const msg of msgs) {
      expect(msg.message).toContain("CORE_ENTITY_TYPES.byKey.");
    }
  });

  test("never misbinds narrowed discriminated-union action to unrelated CLIPPER_TEMPLATE_BEHAVIORS, binds MarkdownMerge3Result to MARKDOWN_MERGE3_STATUSES, and preserves clean narrowed arm status", async () => {
    const msgs = await lintVirtualFile(
      fixture,
      "src/pos-narrowing-regression.ts",
      `import type { CommentStatus, MarkdownMerge3Result, SyncMutationOp } from "@inkade/core";
import { CORE_ENTITY_TYPES } from "@inkade/core";

export function applyRel(op: Extract<SyncMutationOp, { readonly op: "relation.mutate" }>): number {
  if (op.action === "delete" || op.action === "detach" || op.action === "unbind") return 0;
  if (op.relation === CORE_ENTITY_TYPES.byKey.EntityComment && op.action === "update") return 1;
  else if (op.relation === CORE_ENTITY_TYPES.byKey.EntityComment && op.action === "create") return 2;
  else if (op.relation === CORE_ENTITY_TYPES.byKey.EntityLink && op.action === "update") return 3;
  else if (op.relation === CORE_ENTITY_TYPES.byKey.EntityLink && op.action === "create") return 4;
  return 5;
}

export function checkMerge(res: MarkdownMerge3Result): boolean {
  return res.status === "merged";
}

type MixedEvent =
  | { readonly kind: "comment"; readonly status: CommentStatus }
  | { readonly kind: "http"; readonly status: number }
  | { readonly kind: "raw"; readonly status: string };

export function checkMixed(ev: MixedEvent): number {
  if (ev.kind === "comment" && ev.status === "open") return 1;
  else if (ev.kind === "comment" && ev.status === "resolved") return 2;
  return 0;
}
`,
    );
    expect(msgs.map((m) => m.messageId)).toEqual(["domainLiteral", "domainLiteral", "domainLiteral"]);
    expect(msgs[0]?.message).toContain("MARKDOWN_MERGE3_STATUSES.byKey.Merged");
    expect(msgs[0]?.message).not.toContain("SYNC_MUTATION_STATUSES");
    expect(msgs[1]?.message).toContain("COMMENT_STATUSES.byKey.Open");
    expect(msgs[2]?.message).toContain("COMMENT_STATUSES.byKey.Resolved");
  });

  test("excludes standalone test-helpers.ts files", async () => {
    const msgs = await lintVirtualFile(
      fixture,
      "packages/sdk/src/test-helpers.ts",
      `import type { DocumentKind } from "@inkade/core";
export function helperCheck(kind: DocumentKind): boolean {
  return kind === "outline";
}
`,
    );
    expect(msgs).toEqual([]);
  });
});

function createTempAuditRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "inkade-domain-audit-test-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(dir, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
  }
  return dir;
}

function makeWorkspaceTsconfig(): string {
  return JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        allowImportingTsExtensions: true,
        verbatimModuleSyntax: true,
        paths: {
          "@inkade/core": [resolve(REPO_ROOT, "packages/core/src/index.ts")],
        },
      },
      include: ["src/**/*.ts"],
    },
    null,
    2,
  );
}

describe("auditDomainLiterals (check-domain-literals.ts)", () => {
  const fixture = createTypeAwareLintFixture();

  test("detects stale OPEN_STRING_REGISTRY entries (missing file and narrowed symbol) and excludes zero-core UI/i18n packages", () => {
    const missingDbRepo = createTempAuditRepo({
      "packages/db/tsconfig.json": makeWorkspaceTsconfig(),
      "packages/db/src/clean.ts": "export const ok = 1;\n",
    });
    const missingReport = auditDomainLiterals(missingDbRepo, ["packages/db"]);
    expect(missingReport.staleRegistryEntries.map((e) => e.symbol)).toEqual([
      "row.status",
    ]);

    const narrowedDbRepo = createTempAuditRepo({
      "packages/db/tsconfig.json": makeWorkspaceTsconfig(),
      "packages/db/src/repositories/sqlite/stores/sync-audit/idempotency-ops.ts":
        'export function ok(status: "a" | "b"): boolean { return status === "a"; }\n',
    });
    const narrowedReport = auditDomainLiterals(narrowedDbRepo, ["packages/db"]);
    expect(narrowedReport.staleRegistryEntries.map((e) => e.symbol)).toEqual([
      "row.status",
    ]);

    const realUiReport = auditDomainLiterals(REPO_ROOT, ["packages/ui", "packages/i18n"]);
    expect(realUiReport.scannedFiles).toBe(0);
    expect(realUiReport.staleRegistryEntries).toEqual([]);
    expect(realUiReport.matchedRegistryCount).toBe(0);
  }, 20_000);

  test("detects missingExhaustiveSwitches, records ambiguous membership samples, and exempts SQL schema files", () => {
    const tempRepo = createTempAuditRepo({
      "packages/db/tsconfig.json": makeWorkspaceTsconfig(),
      "packages/db/src/schema/sqlite/docs.ts":
        'export function check(x: { readonly kind: string }): boolean { return x.kind === "outline"; }\n',
      "packages/db/src/migrations-inline.ts":
        'export function check(x: { readonly status: string }): boolean { return x.status === "open"; }\n',
      "packages/db/src/repositories/sqlite/stores/sync-audit/idempotency-ops.ts":
        'export function mapStatus(row: { readonly status: string }): string { return row.status === "completed" ? "completed" : "pending"; }\n',
      "packages/db/src/miss-and-ambig.ts": `export function miss(mode: "outline" | "article" | "clip"): number {
  switch (mode) {
    case "outline":
      return 1;
    case "article":
      return 2;
  }
}
export function ambigMembership(list: readonly ("human" | "agent")[], set: ReadonlySet<"human" | "agent">): boolean {
  return list.includes("agent") || set.has("human");
}
`,
      "packages/db/src/mdast-neg.ts": `interface MdastNode { readonly type: "text" | "list"; }
export function isMdastText(node: MdastNode): boolean {
  return node.type === "text" || node.type === "list";
}
`,
    });
    const report = auditDomainLiterals(tempRepo, ["packages/db"]);
    expect(report.staleRegistryEntries).toEqual([]);
    // Only the two switch cases on mode ("outline" | "article" | "clip") in miss-and-ambig.ts should hit Bucket A;
    // mdast-neg.ts, schema/sqlite/docs.ts, and migrations-inline.ts must produce 0 hits.
    expect(report.bucketAHits.total).toBe(2);
    expect(report.bucketAHits.samples.every((s) => s.file.endsWith("miss-and-ambig.ts"))).toBe(true);
    expect(report.unregisteredBucketBHits.total).toBe(0);
    expect(report.missingExhaustiveSwitches.total).toBe(1);
    expect(report.missingExhaustiveSwitches.sites[0]?.detail).toContain("clip");
    expect(report.ambiguousBucketAHits.total).toBe(2);
    expect(report.ambiguousBucketAHits.samples).toHaveLength(2);
    expect(report.ambiguousBucketAHits.samples.map((s) => s.kind)).toEqual([
      "includes",
      "set_has",
    ]);
  });

  test("does not false-positive missingExhaustiveSwitches on narrowed discriminated-union switches", () => {
    const tempRepo = createTempAuditRepo({
      "packages/cli/tsconfig.json": makeWorkspaceTsconfig(),
      "packages/cli/src/narrow-switch.ts": `import { CORE_ENTITY_TYPES, type SyncMutationOp } from "@inkade/core";
export function handleComment(op: Extract<SyncMutationOp, { readonly op: "relation.mutate" }>): number {
  if (op.relation === CORE_ENTITY_TYPES.byKey.EntityComment) {
    switch (op.action) {
      case "create":
        return 1;
      case "update":
        return 2;
      case "delete":
        return 3;
    }
  }
  return 0;
}
`,
    });
    const report = auditDomainLiterals(tempRepo, ["packages/cli"]);
    expect(report.missingExhaustiveSwitches.total).toBe(0);
    expect(report.bucketAHits.total).toBe(0);
  });

  test("stays semantically aligned with ESLint rule on OpenEntityType and Bucket A/B/C", async () => {
    const code = `import type { DocumentKind, EntityTypePattern, OpenEntityType } from "@inkade/core";
export function parity(
  openType: OpenEntityType,
  pattern: EntityTypePattern,
  kind: DocumentKind,
  wide: { readonly entityType: string },
  perm: "read" | "write" | (string & {}),
  md: { readonly type: "text" | "list" },
): boolean {
  if (openType === "document") return true;
  if (openType === "custom:invoice") return true;
  if (pattern === "task") return true;
  if (pattern === "*") return true;
  if (pattern === "custom:*") return true;
  if (kind === "clip") return true;
  if (wide.entityType === "space") return true;
  if (perm === "read") return true;
  if (md.type === "text" || md.type === "list") return true;
  return false;
}
`;
    const eslintMsgs = await lintVirtualFile(fixture, "src/parity-check.ts", code);
    const tempRepo = createTempAuditRepo({
      "packages/cli/tsconfig.json": makeWorkspaceTsconfig(),
      "packages/cli/src/parity-check.ts": code,
    });
    const auditReport = auditDomainLiterals(tempRepo, ["packages/cli"]);

    const eslintDomainCount = eslintMsgs.filter((m) => m.messageId === "domainLiteral").length;
    const eslintOpenCount = eslintMsgs.filter((m) => m.messageId === "openDomainLiteral").length;
    expect(eslintDomainCount).toBe(3);
    expect(eslintOpenCount).toBe(1);
    expect(auditReport.bucketAHits.total).toBe(eslintDomainCount);
    expect(auditReport.unregisteredBucketBHits.total).toBe(eslintOpenCount);
    expect(auditReport.ambiguousBucketAHits.total).toBe(0);
  });
});
