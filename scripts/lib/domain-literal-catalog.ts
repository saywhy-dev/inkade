import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import * as coreClipperLite from "../../packages/core/src/clipper-lite.ts";
import * as coreEditorLite from "../../packages/core/src/editor-lite.ts";
import * as coreRoot from "../../packages/core/src/index.ts";
import * as coreProtocolLite from "../../packages/core/src/protocol-lite.ts";
import * as corePure from "../../packages/core/src/pure.ts";
import * as coreWorkerSafe from "../../packages/core/src/worker-safe.ts";
import { walkFiles } from "./fs-walk.ts";

const DEFAULT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

interface RuntimeLiteralSet {
  readonly values: readonly string[];
  readonly byKey: Readonly<Record<string, string>>;
  readonly set: ReadonlySet<string>;
  readonly is: (value: unknown) => boolean;
}

export interface DomainLiteralSetEntry {
  readonly exportName: string;
  readonly definingFile: string;
  readonly values: readonly string[];
  readonly valueSet: ReadonlySet<string>;
  readonly byKey: Readonly<Record<string, string>>;
  readonly valueToKey: ReadonlyMap<string, string>;
  readonly tsTypeNames: readonly string[];
  readonly isDerivedSubset: boolean;
  readonly parentName: string | null;
  readonly rootCanonicalName: string;
  readonly isAliasOf: string | null;
  readonly spreadSources: readonly string[];
  readonly exportedInRoot: boolean;
  readonly exportedInPure: boolean;
  readonly exportedInWorkerSafe: boolean;
  readonly exportedInProtocolLite: boolean;
  readonly exportedInClipperLite: boolean;
  readonly exportedInEditorLite: boolean;
}

export interface DomainLiteralCatalog {
  readonly repoRoot: string;
  readonly entries: readonly DomainLiteralSetEntry[];
  readonly byName: ReadonlyMap<string, DomainLiteralSetEntry>;
  readonly valueToEntries: ReadonlyMap<string, readonly DomainLiteralSetEntry[]>;
}

export type CanonicalLiteralMatch =
  | {
      readonly status: "unique";
      readonly entry: DomainLiteralSetEntry;
      readonly key: string;
      readonly isExact: boolean;
    }
  | {
      readonly status: "ambiguous";
      readonly candidates: readonly DomainLiteralSetEntry[];
    }
  | {
      readonly status: "none";
    };

interface DeclaredSetMeta {
  readonly definingFile: string;
  readonly declaredParentName: string | null;
  readonly isAliasOf: string | null;
  readonly spreadSources: readonly string[];
  readonly tsTypeNames: readonly string[];
}

function isRuntimeLiteralSet(value: unknown): value is RuntimeLiteralSet {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    Array.isArray(candidate["values"]) &&
    candidate["set"] instanceof Set &&
    typeof candidate["is"] === "function" &&
    typeof candidate["byKey"] === "object" &&
    candidate["byKey"] !== null &&
    (candidate["values"] as readonly unknown[]).every((item) => typeof item === "string")
  );
}

function unwrapAstInitializer(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function collectSpreadSources(arrayExpr: ts.ArrayLiteralExpression): string[] {
  const sources: string[] = [];
  for (const elem of arrayExpr.elements) {
    if (!ts.isSpreadElement(elem)) continue;
    const inner = unwrapAstInitializer(elem.expression);
    if (
      ts.isPropertyAccessExpression(inner) &&
      inner.name.text === "values" &&
      ts.isIdentifier(inner.expression)
    ) {
      sources.push(inner.expression.text);
    } else if (ts.isIdentifier(inner)) {
      sources.push(inner.text);
    }
  }
  return sources;
}

function extractTypeAliasTargetName(typeNode: ts.TypeNode): string | null {
  if (!ts.isIndexedAccessTypeNode(typeNode)) return null;
  let objType: ts.TypeNode = typeNode.objectType;
  while (ts.isParenthesizedTypeNode(objType)) {
    objType = objType.type;
  }
  if (!ts.isTypeQueryNode(objType)) return null;
  const exprName = objType.exprName;
  if (ts.isQualifiedName(exprName) && exprName.right.text === "values" && ts.isIdentifier(exprName.left)) {
    return exprName.left.text;
  }
  if (ts.isIdentifier(exprName)) return exprName.text;
  return null;
}

function scanCoreLiteralSetDeclarations(repoRoot: string): Map<string, DeclaredSetMeta> {
  const coreSrcDir = resolve(repoRoot, "packages/core/src");
  const metaMap = new Map<string, DeclaredSetMeta>();
  if (!existsSync(coreSrcDir)) return metaMap;

  const files = walkFiles("packages/core/src", {
    rootDir: repoRoot,
    extensions: [".ts"],
    excludeTestFiles: true,
    excludeDeclarations: true,
    relativePaths: true,
  });

  const typeNamesBySet = new Map<string, string[]>();

  for (const relPath of files) {
    if (relPath === "packages/core/src/domain-literals.ts") continue;
    const absPath = resolve(repoRoot, relPath);
    const sourceText = readFileSync(absPath, "utf8");
    const hasLiteralHint =
      sourceText.includes("defineLiteralSet") ||
      sourceText.includes("defineLiteralSubset") ||
      sourceText.includes("ENTITY_TYPES") ||
      sourceText.includes(".values");
    if (!hasLiteralHint) continue;

    const sf = ts.createSourceFile(absPath, sourceText, ts.ScriptTarget.Latest, false);

    for (const stmt of sf.statements) {
      const modifiers = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined;
      const isExported = Boolean(
        modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword),
      );
      if (!isExported) continue;

      if (ts.isTypeAliasDeclaration(stmt)) {
        const target = extractTypeAliasTargetName(stmt.type);
        if (target) {
          const existingList = typeNamesBySet.get(target);
          if (existingList) {
            existingList.push(stmt.name.text);
          } else {
            typeNamesBySet.set(target, [stmt.name.text]);
          }
        }
        continue;
      }

      if (!ts.isVariableStatement(stmt)) continue;
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
        const setName = decl.name.text;
        const init = unwrapAstInitializer(decl.initializer);

        if (ts.isIdentifier(init)) {
          metaMap.set(setName, {
            definingFile: relPath,
            declaredParentName: init.text,
            isAliasOf: init.text,
            spreadSources: [],
            tsTypeNames: [],
          });
          continue;
        }

        if (!ts.isCallExpression(init) || !ts.isIdentifier(init.expression)) continue;
        const calleeName = init.expression.text;
        if (calleeName === "defineLiteralSubset") {
          const parentArg = init.arguments[0] ? unwrapAstInitializer(init.arguments[0]) : null;
          const parentName = parentArg && ts.isIdentifier(parentArg) ? parentArg.text : null;
          metaMap.set(setName, {
            definingFile: relPath,
            declaredParentName: parentName,
            isAliasOf: null,
            spreadSources: [],
            tsTypeNames: [],
          });
        } else if (calleeName === "defineLiteralSet") {
          const arrayArg = init.arguments[0] ? unwrapAstInitializer(init.arguments[0]) : null;
          const spreadSources =
            arrayArg && ts.isArrayLiteralExpression(arrayArg)
              ? collectSpreadSources(arrayArg)
              : [];
          metaMap.set(setName, {
            definingFile: relPath,
            declaredParentName: null,
            isAliasOf: null,
            spreadSources,
            tsTypeNames: [],
          });
        }
      }
    }
  }

  for (const [setName, typeNames] of typeNamesBySet.entries()) {
    const existing = metaMap.get(setName);
    if (existing) {
      metaMap.set(setName, { ...existing, tsTypeNames: typeNames });
    }
  }

  return metaMap;
}

function collectRuntimeExports(
  mod: Record<string, unknown>,
): Map<string, RuntimeLiteralSet> {
  const map = new Map<string, RuntimeLiteralSet>();
  for (const [name, value] of Object.entries(mod)) {
    if (isRuntimeLiteralSet(value)) {
      map.set(name, value);
    }
  }
  return map;
}

function inferPartitionParent(
  name: string,
  runtime: RuntimeLiteralSet,
  allRuntime: ReadonlyMap<string, RuntimeLiteralSet>,
  declMeta: ReadonlyMap<string, DeclaredSetMeta>,
): string | null {
  const meta = declMeta.get(name);
  if (meta?.declaredParentName) return meta.declaredParentName;

  // Detect partition/view LiteralSets spread directly or transitively into a root aggregate set
  // (e.g. PROTOCOL_LITE_CLASS_A/B & PROTOCOL_LITE_ENTITY_TYPES & SYNC_ENTITY_TYPES -> CORE_ENTITY_TYPES,
  // MOBILE/WEB/AUTOMATED_CAPTURE_SOURCES -> CAPTURE_SOURCES).
  const isEntityPartition = name !== "CORE_ENTITY_TYPES" && name.endsWith("_ENTITY_TYPES");
  const isCapturePartition = name !== "CAPTURE_SOURCES" && name.endsWith("_CAPTURE_SOURCES");
  if (!isEntityPartition && !isCapturePartition) return null;

  const targetRootName = isEntityPartition ? "CORE_ENTITY_TYPES" : "CAPTURE_SOURCES";
  const targetRoot = allRuntime.get(targetRootName);
  if (!targetRoot) return null;

  const allValuesInRoot = runtime.values.every((v) => targetRoot.set.has(v));
  if (!allValuesInRoot || runtime.values.length >= targetRoot.values.length) {
    return null;
  }

  // Verify the target root transitively spreads this set or its alias/sibling partition
  const reachable = new Set<string>();
  const queue: string[] = [targetRootName];
  while (queue.length > 0) {
    const cur = queue.pop();
    if (!cur || reachable.has(cur)) continue;
    reachable.add(cur);
    const curMeta = declMeta.get(cur);
    if (!curMeta) continue;
    for (const src of curMeta.spreadSources) {
      if (!reachable.has(src)) queue.push(src);
      const srcMeta = declMeta.get(src);
      if (srcMeta?.isAliasOf && !reachable.has(srcMeta.isAliasOf)) {
        queue.push(srcMeta.isAliasOf);
      }
    }
  }

  if (reachable.has(name)) return targetRootName;
  if (meta && meta.spreadSources.length > 0) {
    const allSpreadsInTarget = meta.spreadSources.every((src) => {
      const srcMeta = declMeta.get(src);
      const target = srcMeta?.isAliasOf ?? src;
      return reachable.has(src) || reachable.has(target);
    });
    if (allSpreadsInTarget) return targetRootName;
  }
  return null;
}

function resolveRootCanonicalName(
  startName: string,
  parentByName: ReadonlyMap<string, string | null>,
): string {
  let current = startName;
  const visited = new Set<string>();
  while (!visited.has(current)) {
    visited.add(current);
    const parent = parentByName.get(current);
    if (!parent) break;
    current = parent;
  }
  return current;
}

function buildValueToKeyMap(byKey: Readonly<Record<string, string>>): Map<string, string> {
  const reverse = new Map<string, string>();
  for (const [key, value] of Object.entries(byKey)) {
    reverse.set(value, key);
  }
  return reverse;
}

function buildCatalog(repoRoot: string): DomainLiteralCatalog {
  const rootExports = collectRuntimeExports(coreRoot);
  const pureExports = collectRuntimeExports(corePure);
  const workerSafeExports = collectRuntimeExports(coreWorkerSafe);
  const protocolLiteExports = collectRuntimeExports(coreProtocolLite);
  const clipperLiteExports = collectRuntimeExports(coreClipperLite);
  const editorLiteExports = collectRuntimeExports(coreEditorLite);

  const allRuntime = new Map<string, RuntimeLiteralSet>();
  for (const [name, setObj] of rootExports) allRuntime.set(name, setObj);
  for (const [name, setObj] of pureExports) {
    if (!allRuntime.has(name)) allRuntime.set(name, setObj);
  }
  for (const [name, setObj] of workerSafeExports) {
    if (!allRuntime.has(name)) allRuntime.set(name, setObj);
  }
  for (const [name, setObj] of protocolLiteExports) {
    if (!allRuntime.has(name)) allRuntime.set(name, setObj);
  }
  for (const [name, setObj] of clipperLiteExports) {
    if (!allRuntime.has(name)) allRuntime.set(name, setObj);
  }
  for (const [name, setObj] of editorLiteExports) {
    if (!allRuntime.has(name)) allRuntime.set(name, setObj);
  }

  // Always pair runtime exports with declarations from the matching core source root
  // (so isolated temp audit repos still resolve derived subsets & aliases identically).
  const declSourceRoot = existsSync(resolve(repoRoot, "packages/core/src/domain-literals.ts"))
    ? repoRoot
    : DEFAULT_REPO_ROOT;
  const declMeta = scanCoreLiteralSetDeclarations(declSourceRoot);
  const parentByName = new Map<string, string | null>();
  for (const [name, runtime] of allRuntime) {
    parentByName.set(name, inferPartitionParent(name, runtime, allRuntime, declMeta));
  }

  const entries: DomainLiteralSetEntry[] = [];
  for (const [name, runtime] of [...allRuntime.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const meta = declMeta.get(name);
    const parentName = parentByName.get(name) ?? null;
    const isAliasOf = meta?.isAliasOf ?? null;
    const rootCanonicalName = resolveRootCanonicalName(name, parentByName);
    const isDerivedSubset = parentName !== null || isAliasOf !== null;
    const definingFile = meta?.definingFile ?? "packages/core/src/index.ts";

    entries.push({
      exportName: name,
      definingFile,
      values: runtime.values,
      valueSet: runtime.set,
      byKey: runtime.byKey,
      valueToKey: buildValueToKeyMap(runtime.byKey),
      tsTypeNames: meta ? meta.tsTypeNames : [],
      isDerivedSubset,
      parentName,
      rootCanonicalName,
      isAliasOf,
      spreadSources: meta ? meta.spreadSources : [],
      exportedInRoot: rootExports.get(name) === runtime,
      exportedInPure: pureExports.get(name) === runtime,
      exportedInWorkerSafe: workerSafeExports.get(name) === runtime,
      exportedInProtocolLite: protocolLiteExports.get(name) === runtime,
      exportedInClipperLite: clipperLiteExports.get(name) === runtime,
      exportedInEditorLite: editorLiteExports.get(name) === runtime,
    });
  }

  const byName = new Map<string, DomainLiteralSetEntry>();
  const valueToEntries = new Map<string, DomainLiteralSetEntry[]>();
  for (const entry of entries) {
    byName.set(entry.exportName, entry);
    for (const val of entry.values) {
      const existingList = valueToEntries.get(val);
      if (existingList) {
        existingList.push(entry);
      } else {
        valueToEntries.set(val, [entry]);
      }
    }
  }

  return { repoRoot, entries, byName, valueToEntries };
}

const catalogCache = new Map<string, DomainLiteralCatalog>();

export function getDomainLiteralCatalog(repoRoot: string = DEFAULT_REPO_ROOT): DomainLiteralCatalog {
  const normalizedRoot = resolve(repoRoot);
  const cached = catalogCache.get(normalizedRoot);
  if (cached) return cached;
  const built = buildCatalog(normalizedRoot);
  catalogCache.set(normalizedRoot, built);
  return built;
}

function getRootEntry(
  catalog: DomainLiteralCatalog,
  entry: DomainLiteralSetEntry,
): DomainLiteralSetEntry {
  return catalog.byName.get(entry.rootCanonicalName) ?? entry;
}

function collapseToRoots(
  catalog: DomainLiteralCatalog,
  entries: readonly DomainLiteralSetEntry[],
): DomainLiteralSetEntry[] {
  const seen = new Set<string>();
  const roots: DomainLiteralSetEntry[] = [];
  for (const entry of entries) {
    const root = getRootEntry(catalog, entry);
    if (seen.has(root.exportName)) continue;
    seen.add(root.exportName);
    roots.push(root);
  }
  return roots;
}

function pruneSpreadingSupersets(
  candidates: readonly DomainLiteralSetEntry[],
): DomainLiteralSetEntry[] {
  if (candidates.length <= 1) return [...candidates];
  const names = new Set(candidates.map((c) => c.exportName));
  return candidates.filter((candidate) => {
    const spreadsAnother = candidate.spreadSources.some((src) => names.has(src));
    if (!spreadsAnother) return true;
    return false;
  });
}

function buildUniqueMatch(
  entry: DomainLiteralSetEntry,
  targetLiteral: string,
  unionLength: number,
): CanonicalLiteralMatch {
  const key = entry.valueToKey.get(targetLiteral);
  if (!key) return { status: "none" };
  return {
    status: "unique",
    entry,
    key,
    isExact: entry.values.length === unionLength,
  };
}

function matchByTypeAlias(
  candidates: readonly DomainLiteralSetEntry[],
  typeAliasName: string | null | undefined,
): DomainLiteralSetEntry | null {
  if (!typeAliasName) return null;
  for (const candidate of candidates) {
    if (candidate.tsTypeNames.includes(typeAliasName)) return candidate;
  }
  return null;
}

/**
 * Resolves a pure string-literal union type containing `targetLiteral` to its canonical
 * root `LiteralSet` owner. Derived subsets and aliases collapse to their root canonical set
 * so e.g. `SYNC_WRITABLE_UPSERT_ENTITY_TYPES` + `CORE_ENTITY_TYPES` resolve uniquely to
 * `CORE_ENTITY_TYPES`, while genuinely unrelated root sets remain `ambiguous` (fail-closed).
 */
export function resolveCanonicalLiteralSet(
  catalog: DomainLiteralCatalog,
  unionLiterals: readonly string[],
  targetLiteral: string,
  typeAliasName?: string | null,
): CanonicalLiteralMatch {
  if (unionLiterals.length === 0) return { status: "none" };
  const nonAliasCandidates = catalog.entries.filter(
    (entry) =>
      entry.isAliasOf === null &&
      entry.valueSet.has(targetLiteral) &&
      unionLiterals.every((lit) => entry.valueSet.has(lit)),
  );
  if (nonAliasCandidates.length === 0) return { status: "none" };

  // 1. Exact TypeScript alias match wins cleanly (disambiguates e.g. AskSynthesisDepth vs McpResponseFormat).
  const aliasMatched = matchByTypeAlias(nonAliasCandidates, typeAliasName);
  if (aliasMatched) {
    const owner = aliasMatched.isDerivedSubset ? getRootEntry(catalog, aliasMatched) : aliasMatched;
    return buildUniqueMatch(owner, targetLiteral, unionLiterals.length);
  }

  // 2. Exact matches on non-derived root sets (e.g. InkadeErrorCode vs SyncPushErrorCode, PublicSiteSourceType).
  const exactRoots = nonAliasCandidates.filter(
    (entry) => !entry.isDerivedSubset && entry.values.length === unionLiterals.length,
  );
  if (exactRoots.length === 1 && exactRoots[0]) {
    return buildUniqueMatch(exactRoots[0], targetLiteral, unionLiterals.length);
  }
  if (exactRoots.length > 1) {
    return { status: "ambiguous", candidates: exactRoots };
  }

  // 3. Never infer a multi-member domain LiteralSet from a singleton literal without an exact alias or 1-element root.
  if (unionLiterals.length < 2) {
    return { status: "none" };
  }

  // 4. Collapse all subset candidates to their root canonical owners (eliminates derived subset noise).
  const rootCandidates = pruneSpreadingSupersets(collapseToRoots(catalog, nonAliasCandidates));
  if (rootCandidates.length === 1 && rootCandidates[0]) {
    return buildUniqueMatch(rootCandidates[0], targetLiteral, unionLiterals.length);
  }
  return { status: "ambiguous", candidates: rootCandidates };
}

/**
 * Returns canonical (non-alias) `LiteralSet` entries containing every literal in `elementValues`.
 * Prefers non-derived root sets when multiple candidates share the same root canonical owner.
 */
export function resolveSubsetCatalogMatches(
  catalog: DomainLiteralCatalog,
  elementValues: readonly string[],
): readonly DomainLiteralSetEntry[] {
  if (elementValues.length < 2) return [];
  const matches = catalog.entries.filter(
    (entry) => entry.isAliasOf === null && elementValues.every((val) => entry.valueSet.has(val)),
  );
  if (matches.length === 0) return [];
  const exactRoots = matches.filter(
    (entry) => !entry.isDerivedSubset && entry.values.length === elementValues.length,
  );
  if (exactRoots.length > 0) return exactRoots;
  return pruneSpreadingSupersets(collapseToRoots(catalog, matches));
}

export function normalizeCatalogRelPath(repoRoot: string, filePath: string): string {
  return relative(resolve(repoRoot), resolve(filePath)).replaceAll("\\", "/");
}
