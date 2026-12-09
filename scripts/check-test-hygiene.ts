import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as ts from "typescript";
import { TEST_FILE_SUFFIX_RE, walkFiles } from "./lib/fs-walk.ts";
import { REPO_ROOT } from "./lib/exec-parallel.ts";

export type TestHygieneRule =
  | "no-archaeology-test-name"
  | "no-e2e-wait-for-timeout"
  | "no-bun-e-subprocess-test"
  | "no-skipped-or-focused-tests";

export interface TestHygieneViolation {
  readonly rule: TestHygieneRule;
  readonly file: string;
  readonly detail: string;
}

const ARCHAEOLOGY_TEST_NAME_RE =
  /(?:^|\/)(?:(?:pr|phase|w)\d+[a-z]?[-_].*|hygiene[-_].*|.*-v\d+)\.(?:test|spec)\.tsx?$/i;

/** Test-runner roots that expose the skip/only/todo modifiers. */
const TEST_ROOTS = new Set(["test", "it", "describe"]);
/** Modifier methods that silently disable or over-focus a test. */
const BANNED_MODIFIERS = new Set(["skip", "only", "todo", "skipIf", "onlyIf", "failIf"]);
/** Chain segments that may sit between a root and its banned modifier. */
const CHAIN_PASSTHROUGH = new Set(["concurrent", "sequential"]);

const SKIP_DETAIL =
  "Never commit test/it/describe .skip, .only, .todo, .skipIf, .onlyIf or .failIf (including .concurrent/.sequential chains, bracket access and local aliases); fix the test or remove it instead of leaving a silent hole.";

type ChainResolution =
  | { readonly root: string; readonly members: readonly string[] }
  | null;

function scriptKindFor(fileName: string): ts.ScriptKind {
  if (fileName.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (fileName.endsWith(".jsx")) return ts.ScriptKind.JSX;
  // `.mts` / `.cts` parse fine as TS; only JSX needs a dedicated script kind.
  return ts.ScriptKind.TS;
}

function parseSource(fileName: string, text: string): ts.SourceFile {
  return ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(fileName),
  );
}

/** Resolve `a.b.c`, `a["b"].c` and `a?.["b"]` into a root identifier plus member names. */
function resolveChain(expr: ts.Expression | undefined): ChainResolution {
  const members: string[] = [];
  let current: ts.Expression | undefined = expr;
  while (current) {
    if (ts.isPropertyAccessExpression(current)) {
      members.unshift(current.name.text);
      current = current.expression;
      continue;
    }
    if (ts.isElementAccessExpression(current)) {
      const arg = current.argumentExpression;
      const literal =
        arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
          ? arg.text
          : null;
      if (literal === null) return null;
      members.unshift(literal);
      current = current.expression;
      continue;
    }
    if (ts.isIdentifier(current)) {
      return { root: current.text, members };
    }
    return null;
  }
  return null;
}

function collectTestAliases(sourceFile: ts.SourceFile): {
  readonly rootAliases: ReadonlySet<string>;
  readonly modifierAliases: ReadonlySet<string>;
} {
  const rootAliases = new Set<string>();
  const modifierAliases = new Set<string>();

  const resolveRootName = (expr: ts.Expression | undefined): string | null => {
    if (!expr) return null;
    if (ts.isIdentifier(expr)) {
      return TEST_ROOTS.has(expr.text) || rootAliases.has(expr.text) ? "test" : null;
    }
    return null;
  };

  const visit = (node: ts.Node): void => {
    // `import { test as t } from "bun:test"` / `import { describe as spec }`
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          const imported = (element.propertyName ?? element.name).text;
          const local = element.name.text;
          if (TEST_ROOTS.has(imported)) rootAliases.add(local);
        }
      }
    }
    // `const t = test;` / `const { skip } = test;` / `const { skip: s } = test;`
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const root = resolveRootName(node.initializer);
      if (root) {
        if (ts.isIdentifier(node.name)) {
          rootAliases.add(node.name.text);
        } else if (ts.isObjectBindingPattern(node.name)) {
          for (const element of node.name.elements) {
            if (element.dotDotDotToken) continue;
            const modifier = (element.propertyName ?? element.name);
            if (ts.isIdentifier(modifier) && BANNED_MODIFIERS.has(modifier.text)) {
              if (ts.isIdentifier(element.name)) modifierAliases.add(element.name.text);
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { rootAliases, modifierAliases };
}

/**
 * True when a call target resolves to a skipped/focused test runner call, including
 * `test.skip(...)`, `test["only"](...)`, `test.concurrent.skipIf(...)`, the imported alias
 * `import { test as t }` → `t.skip(...)`, and the destructured `const { skip } = test` shape.
 */
function isBannedTestControl(
  callee: ts.Expression | undefined,
  rootAliases: ReadonlySet<string>,
  modifierAliases: ReadonlySet<string>,
): boolean {
  if (!callee) return false;
  let target = callee;
  // `test.skipIf(true)(...)` curried form: unwrap the outer call chain.
  while (ts.isCallExpression(target)) target = target.expression;

  if (ts.isIdentifier(target) && modifierAliases.has(target.text)) return true;

  const chain = resolveChain(target);
  if (!chain) return false;
  const isRoot = TEST_ROOTS.has(chain.root) || rootAliases.has(chain.root);
  if (!isRoot) return false;
  if (chain.members.length === 0) return false;
  const modifiers = chain.members.filter((member) => !CHAIN_PASSTHROUGH.has(member));
  return modifiers.some((member) => BANNED_MODIFIERS.has(member));
}

function collectViolationsForFile(
  rel: string,
  text: string,
): readonly TestHygieneViolation[] {
  const sourceFile = parseSource(rel, text);
  const { rootAliases, modifierAliases } = collectTestAliases(sourceFile);
  const violations: TestHygieneViolation[] = [];
  const isE2e = rel.startsWith("e2e/");
  const isUiSubprocessScope = rel.startsWith("apps/web/") || rel.startsWith("packages/editor/");

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      // Curried form `test.skipIf(true)("name", fn)` reports once, on the outer call.
      const isCurriedInnerCall =
        node.parent !== undefined &&
        ts.isCallExpression(node.parent) &&
        node.parent.expression === node;
      if (!isCurriedInnerCall && isBannedTestControl(node.expression, rootAliases, modifierAliases)) {
        violations.push({ rule: "no-skipped-or-focused-tests", file: rel, detail: SKIP_DETAIL });
      }

      const chain = resolveChain(node.expression);
      if (isE2e && chain && chain.members.includes("waitForTimeout")) {
        violations.push({
          rule: "no-e2e-wait-for-timeout",
          file: rel,
          detail:
            "E2E specs forbid page.waitForTimeout(...); use expect(locator), waitForResponse, expect.poll, waitForTwoFrames, or page.clock.",
        });
      }

      if (
        isUiSubprocessScope &&
        chain &&
        chain.root === "Bun" &&
        chain.members.length === 1 &&
        chain.members[0] === "spawnSync"
      ) {
        const firstArg = node.arguments[0];
        const literals: string[] = [];
        if (firstArg && ts.isArrayLiteralExpression(firstArg)) {
          for (const element of firstArg.elements) {
            if (ts.isStringLiteral(element) || ts.isNoSubstitutionTemplateLiteral(element)) {
              literals.push(element.text);
            }
          }
        }
        if (literals[0] === "bun" && literals[1] === "-e") {
          violations.push({
            rule: "no-bun-e-subprocess-test",
            file: rel,
            detail:
              "Do not spawn inline `Bun.spawnSync(['bun', '-e', ...])` subprocesses for UI tests; use the shared DOM harness instead.",
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return violations;
}

/**
 * Audits workspace test naming and anti-pattern regressions across `packages/`, `apps/`,
 * `scripts/`, and `e2e/` so fixed test-hygiene invariants never regress.
 *
 * Skip/only detection is a real TypeScript AST walk (DEF-06): the former cross-line regex
 * string-stripping was defeated by aliases (`const t = test; t.skip(...)`), bracket access
 * (`test["skip"]`) and any apostrophe inside a regex literal (`/don't/` swallowed the rest of
 * the file). AST parsing ignores comments, strings and JSX text by construction.
 */
export function auditTestHygiene(rootDir = REPO_ROOT): TestHygieneViolation[] {
  const violations: TestHygieneViolation[] = [];
  const files = walkFiles(["packages", "apps", "scripts", "e2e"], {
    rootDir,
    extensions: [".ts", ".tsx"],
    filePattern: TEST_FILE_SUFFIX_RE,
    relativePaths: true,
  });

  for (const rel of files) {
    if (ARCHAEOLOGY_TEST_NAME_RE.test(rel)) {
      violations.push({
        rule: "no-archaeology-test-name",
        file: rel,
        detail:
          "Name test files by domain capability instead of historical PR/Phase/version numbers (prNN-*, phaseNN-*, *-vN).",
      });
    }

    const source = readFileSync(resolve(rootDir, rel), "utf8");
    violations.push(...collectViolationsForFile(rel, source));
  }

  return violations;
}

if (import.meta.main) {
  const violations = auditTestHygiene(REPO_ROOT);
  if (violations.length > 0) {
    console.error(`[check:test-hygiene] FAIL (${violations.length} violation(s)):`);
    for (const v of violations) {
      console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`);
    }
    process.exit(1);
  }
  console.log(
    "[check:test-hygiene] PASS (0 archaeology names, 0 E2E waitForTimeout, 0 bun -e UI subprocesses, 0 skipped/focused tests; TS-AST detection covers aliases, bracket access and .concurrent chains).",
  );
}
