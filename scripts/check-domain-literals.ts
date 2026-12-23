#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  collectStaticStringArrayElements,
  extractArrayElementStringLiteralType,
  extractDeclaredLiteralTypeInfo,
  extractSetElementStringLiteralType,
  extractStringLiteralTypeInfo,
  isExcludedDomainLiteralFile,
  isInsideLiteralSetDefinition,
  isMapLikeType,
  isNonDomainNarrowOverlap,
  isPureStringLiteralUnion,
  isReleaseProbeFile,
  isSqlSchemaExemptFile,
  isStringLikeType,
  isWideDomainFieldContext,
  resolveConstStringBinding,
  resolveEligibleDomainLiterals,
  unwrapTsExpr,
} from "./lib/domain-literal-analysis.ts";
import {
  getDomainLiteralCatalog,
  normalizeCatalogRelPath,
  resolveCanonicalLiteralSet,
  resolveSubsetCatalogMatches,
  type DomainLiteralCatalog,
} from "./lib/domain-literal-catalog.ts";
import {
  analyzeDomainLiteralWrite,
  analyzeDomainTypeUnion,
  createDomainLiteralCheckerCaches,
  scanCoreRawEnumArrays,
  type DomainLiteralCheckerCaches,
} from "./lib/domain-literal-extended.ts";
import {
  findOpenStringRegistryEntry,
  OPEN_STRING_REGISTRY,
  type OpenStringRegistryEntry,
} from "./lib/domain-literal-open-strings.ts";
import {
  createSharedTsProgramCache,
  type SharedTsProgramCache,
} from "./lib/shared-ts-program-cache.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Zero-slack monotonic upper bounds locked by `check:ratchet-lock` (measured in Wave L1). */
export const MAX_DOMAIN_TYPE_UNION_HITS = 0;
export const MAX_AMBIGUOUS_TYPE_UNION_HITS = 0;
export const MAX_CORE_RAW_ENUM_HITS = 0;
export const MAX_DOMAIN_WRITE_SITE_HITS = 0;

export const WORKSPACE_PACKAGES = [
  "packages/core",
  "packages/i18n",
  "packages/clipper-core",
  "packages/db",
  "packages/sync-engine",
  "packages/migration-core",
  "packages/sdk",
  "packages/client-runtime",
  "packages/ade-kit",
  "packages/cli",
  "packages/ui",
  "packages/editor",
  "packages/editor-host",
  "apps/server",
  "apps/web",
  "apps/clipper",
  "apps/desktop",
  "apps/mobile",
] as const;

export interface AuditSample {
  readonly pkg: string;
  readonly file: string;
  readonly line: number;
  readonly kind: string;
  readonly detail: string;
}

export interface DomainLiteralAuditReport {
  readonly catalogSummary: {
    readonly totalLiteralSets: number;
    readonly rootLiteralSets: number;
    readonly derivedSubsets: number;
    readonly aliases: number;
    readonly pureSets: number;
    readonly workerSafeSets: number;
    readonly protocolLiteSets: number;
    readonly clipperLiteSets: number;
    readonly editorLiteSets: number;
  };
  readonly scannedPackages: readonly string[];
  readonly scannedFiles: number;
  readonly bucketAHits: {
    readonly total: number;
    readonly byPackage: Readonly<Record<string, number>>;
    readonly samples: readonly AuditSample[];
  };
  readonly ambiguousBucketAHits: {
    readonly total: number;
    readonly byPackage: Readonly<Record<string, number>>;
    readonly samples: readonly AuditSample[];
  };
  readonly duplicateSubsetHits: {
    readonly total: number;
    readonly byPackage: Readonly<Record<string, number>>;
    readonly samples: readonly AuditSample[];
  };
  readonly unregisteredBucketBHits: {
    readonly total: number;
    readonly byPackage: Readonly<Record<string, number>>;
    readonly samples: readonly AuditSample[];
  };
  readonly matchedRegistryCount: number;
  readonly staleRegistryEntries: readonly OpenStringRegistryEntry[];
  readonly missingExhaustiveSwitches: {
    readonly total: number;
    readonly sites: readonly AuditSample[];
  };
  readonly typeUnionHits: {
    readonly total: number;
    readonly byKind: Readonly<Record<string, number>>;
    readonly byPackage: Readonly<Record<string, number>>;
    readonly samples: readonly AuditSample[];
  };
  readonly ambiguousTypeUnions: {
    readonly total: number;
    readonly byPackage: Readonly<Record<string, number>>;
    readonly samples: readonly AuditSample[];
  };
  readonly coreRawEnumArrays: {
    readonly total: number;
    readonly sites: readonly AuditSample[];
  };
  readonly writeSiteHits: {
    readonly total: number;
    readonly byPackage: Readonly<Record<string, number>>;
    readonly bySet: Readonly<Record<string, number>>;
    readonly byKind: Readonly<Record<string, number>>;
    readonly byPackageSetKind: Readonly<Record<string, number>>;
    readonly samples: readonly AuditSample[];
  };
}

interface ParsedCliArgs {
  readonly json: boolean;
  readonly strict: boolean;
  readonly packages: readonly string[] | null;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let json = false;
  let strict = false;
  let packages: string[] | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const nextArg = argv[i + 1];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--strict") {
      strict = true;
    } else if (arg === "--packages" && nextArg) {
      packages = nextArg
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      i += 1;
    } else if (arg?.startsWith("--packages=")) {
      packages = arg
        .slice("--packages=".length)
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
    }
  }
  return { json, strict, packages };
}

function loadTsConfig(tsconfigPath: string): ts.ParsedCommandLine {
  const configFile = ts.readConfigFile(tsconfigPath, (path) => readFileSync(path, "utf8"));
  if (configFile.error) {
    throw new Error(
      `Failed reading ${tsconfigPath}: ${ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n")}`,
    );
  }
  return ts.parseJsonConfigFileContent(configFile.config, ts.sys, dirname(tsconfigPath), {
    noEmit: true,
    skipLibCheck: true,
    incremental: false,
  });
}

function getLine(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function getEnclosingDeclName(node: ts.Node): string | null {
  let current: ts.Node | undefined = node;
  while (current) {
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name)) {
      return current.name.text;
    }
    if (ts.isFunctionDeclaration(current) && current.name) {
      return current.name.text;
    }
    current = current.parent;
  }
  return null;
}

function bumpCounter(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

function pushSample(list: AuditSample[], sample: AuditSample, maxLen = 40): void {
  if (list.length < maxLen) list.push(sample);
}

interface ScanMutableState {
  readonly catalog: DomainLiteralCatalog;
  readonly matchedRegistry: Set<OpenStringRegistryEntry>;
  readonly bucketAByPkg: Record<string, number>;
  readonly bucketASamples: AuditSample[];
  readonly ambigByPkg: Record<string, number>;
  readonly ambigSamples: AuditSample[];
  readonly dupByPkg: Record<string, number>;
  readonly dupSamples: AuditSample[];
  readonly bucketBByPkg: Record<string, number>;
  readonly bucketBSamples: AuditSample[];
  readonly missingSwitchSites: AuditSample[];
  readonly typeUnionByKind: Record<string, number>;
  readonly typeUnionByPkg: Record<string, number>;
  readonly typeUnionSamples: AuditSample[];
  readonly ambigTypeUnionByPkg: Record<string, number>;
  readonly ambigTypeUnionSamples: AuditSample[];
  readonly coreRawEnumSites: AuditSample[];
  readonly writeSiteByPkg: Record<string, number>;
  readonly writeSiteBySet: Record<string, number>;
  readonly writeSiteByKind: Record<string, number>;
  readonly writeSiteByPkgSetKind: Record<string, number>;
  readonly writeSiteSamples: AuditSample[];
  bucketATotal: number;
  ambigTotal: number;
  dupTotal: number;
  bucketBTotal: number;
  typeUnionTotal: number;
  ambigTypeUnionTotal: number;
  writeSiteTotal: number;
  scannedFiles: number;
}

function recordPeerComparison(
  state: ScanMutableState,
  pkg: string,
  relPath: string,
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
  kind: string,
  lit: string,
  peerExpr: ts.Expression,
  wholeNode: ts.Node,
): void {
  if (isInsideLiteralSetDefinition(wholeNode)) return;
  const valueEntries = state.catalog.valueToEntries.get(lit);
  if (!valueEntries || valueEntries.length === 0) return;

  const unwrappedPeer = unwrapTsExpr(peerExpr);
  if (ts.isTypeOfExpression(unwrappedPeer)) return;

  const peerText = unwrappedPeer.getText(sf).trim();
  const regEntry = findOpenStringRegistryEntry(relPath, peerText, lit);
  if (regEntry) {
    state.matchedRegistry.add(regEntry);
    return;
  }

  const info = extractDeclaredLiteralTypeInfo(unwrappedPeer, checker);

  const eligibleLiterals = resolveEligibleDomainLiterals(
    info,
    lit,
    (value) => state.catalog.valueToEntries.has(value),
  );
  if (eligibleLiterals) {
    const match = resolveCanonicalLiteralSet(state.catalog, eligibleLiterals, lit, info.typeAliasName);
    if (match.status === "unique") {
      if (isNonDomainNarrowOverlap(unwrappedPeer, eligibleLiterals.length, match.isExact)) return;
      state.bucketATotal += 1;
      bumpCounter(state.bucketAByPkg, pkg);
      pushSample(state.bucketASamples, {
        pkg,
        file: relPath,
        line: getLine(sf, wholeNode),
        kind,
        detail: `${peerText} === "${lit}" -> ${match.entry.exportName}.byKey.${match.key}`,
      });
      return;
    }
    if (match.status === "ambiguous") {
      if (isNonDomainNarrowOverlap(unwrappedPeer, eligibleLiterals.length, false)) return;
      state.ambigTotal += 1;
      bumpCounter(state.ambigByPkg, pkg);
      pushSample(state.ambigSamples, {
        pkg,
        file: relPath,
        line: getLine(sf, wholeNode),
        kind,
        detail: `${peerText} === "${lit}" -> [${match.candidates.map((c) => c.exportName).join(", ")}]`,
      });
      return;
    }
    return;
  }

  if (!isReleaseProbeFile(relPath) && isWideDomainFieldContext(unwrappedPeer, sf, info)) {
    state.bucketBTotal += 1;
    bumpCounter(state.bucketBByPkg, pkg);
    pushSample(state.bucketBSamples, {
      pkg,
      file: relPath,
      line: getLine(sf, wholeNode),
      kind,
      detail: `${peerText} (${checker.typeToString(checker.getTypeAtLocation(unwrappedPeer)).slice(0, 48)}) vs "${lit}"`,
    });
  }
}

function recordSubsetArray(
  state: ScanMutableState,
  pkg: string,
  relPath: string,
  sf: ts.SourceFile,
  kind: string,
  node: ts.Node,
  elements: readonly ts.Expression[],
): void {
  if (isInsideLiteralSetDefinition(node)) return;
  const values = collectStaticStringArrayElements(elements);
  if (!values) return;
  const matches = resolveSubsetCatalogMatches(state.catalog, values);
  if (matches.length === 0) return;

  const enclosingName = getEnclosingDeclName(node);
  if (enclosingName) {
    const regEntry = findOpenStringRegistryEntry(relPath, enclosingName);
    if (regEntry) {
      state.matchedRegistry.add(regEntry);
      return;
    }
  }

  state.dupTotal += 1;
  bumpCounter(state.dupByPkg, pkg);
  pushSample(state.dupSamples, {
    pkg,
    file: relPath,
    line: getLine(sf, node),
    kind,
    detail: `[${values.slice(0, 4).join(", ")}${values.length > 4 ? ", ..." : ""}] -> ${matches.map((m) => m.exportName).join(", ")}`,
  });
}

function getDirectStringLiteral(expr: ts.Expression): string | null {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text;
  }
  return null;
}

function visitBinaryNode(
  state: ScanMutableState,
  pkg: string,
  relPath: string,
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
  node: ts.BinaryExpression,
): void {
  const op = node.operatorToken.kind;
  if (
    op !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
    op !== ts.SyntaxKind.ExclamationEqualsEqualsToken &&
    op !== ts.SyntaxKind.EqualsEqualsToken &&
    op !== ts.SyntaxKind.ExclamationEqualsToken
  ) {
    return;
  }
  const left = unwrapTsExpr(node.left);
  const right = unwrapTsExpr(node.right);
  const directLeft = getDirectStringLiteral(left);
  const directRight = getDirectStringLiteral(right);
  // Both direct literals, or the only literal side is outside the catalog -> recordPeerComparison is a no-op.
  if (directLeft !== null && directRight !== null) return;
  if (directRight !== null && !state.catalog.valueToEntries.has(directRight)) return;
  if (directLeft !== null && !state.catalog.valueToEntries.has(directLeft)) return;
  const leftLit = directLeft ?? resolveConstStringBinding(left, checker);
  const rightLit = directRight ?? resolveConstStringBinding(right, checker);
  if (rightLit !== null && leftLit === null) {
    recordPeerComparison(state, pkg, relPath, sf, checker, "binary", rightLit, left, node);
  } else if (leftLit !== null && rightLit === null) {
    recordPeerComparison(state, pkg, relPath, sf, checker, "binary", leftLit, right, node);
  }
}

function visitSwitchNode(
  state: ScanMutableState,
  pkg: string,
  relPath: string,
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
  node: ts.SwitchStatement,
): void {
  const disc = unwrapTsExpr(node.expression);
  const discInfo = extractStringLiteralTypeInfo(checker.getTypeAtLocation(disc), checker);
  let hasDefault = false;
  let hasNonLiteralCase = false;
  const covered = new Set<string>();

  for (const clause of node.caseBlock.clauses) {
    if (ts.isDefaultClause(clause)) {
      hasDefault = true;
      continue;
    }
    const lit = resolveConstStringBinding(clause.expression, checker);
    if (lit !== null) {
      covered.add(lit);
      recordPeerComparison(state, pkg, relPath, sf, checker, "switch_case", lit, disc, clause);
    } else {
      hasNonLiteralCase = true;
    }
  }

  if (discInfo.literals.length >= 2 && isPureStringLiteralUnion(discInfo) && !hasDefault && !hasNonLiteralCase) {
    const missing = discInfo.literals.filter((val) => !covered.has(val));
    if (missing.length > 0) {
      state.missingSwitchSites.push({
        pkg,
        file: relPath,
        line: getLine(sf, node),
        kind: "switch",
        detail: `missing [${missing.join(", ")}]`,
      });
    }
  }
}

function recordMembershipMatch(
  state: ScanMutableState,
  pkg: string,
  relPath: string,
  sf: ts.SourceFile,
  node: ts.Node,
  kind: "includes" | "set_has",
  elemInfo: ReturnType<typeof extractStringLiteralTypeInfo> | null,
  lit: string,
): void {
  const eligibleLiterals = elemInfo
    ? resolveEligibleDomainLiterals(elemInfo, lit, (value) => state.catalog.valueToEntries.has(value))
    : null;
  if (!elemInfo || !eligibleLiterals) return;
  const match = resolveCanonicalLiteralSet(state.catalog, eligibleLiterals, lit, elemInfo.typeAliasName);
  if (match.status === "unique") {
    state.bucketATotal += 1;
    bumpCounter(state.bucketAByPkg, pkg);
    pushSample(state.bucketASamples, {
      pkg,
      file: relPath,
      line: getLine(sf, node),
      kind,
      detail: `"${lit}" -> ${match.entry.exportName}.byKey.${match.key}`,
    });
  } else if (match.status === "ambiguous") {
    state.ambigTotal += 1;
    bumpCounter(state.ambigByPkg, pkg);
    pushSample(state.ambigSamples, {
      pkg,
      file: relPath,
      line: getLine(sf, node),
      kind,
      detail: `"${lit}" -> [${match.candidates.map((c) => c.exportName).join(", ")}]`,
    });
  }
}

function visitCallNode(
  state: ScanMutableState,
  pkg: string,
  relPath: string,
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
  node: ts.CallExpression,
): void {
  const callee = unwrapTsExpr(node.expression);
  if (!ts.isPropertyAccessExpression(callee)) return;
  const firstArg = node.arguments[0];
  if (!firstArg) return;
  const method = callee.name.text;
  const receiver = unwrapTsExpr(callee.expression);
  const arg0 = unwrapTsExpr(firstArg);

  if (method === "enum" && ts.isIdentifier(receiver) && receiver.text === "z" && ts.isArrayLiteralExpression(arg0)) {
    recordSubsetArray(state, pkg, relPath, sf, "z_enum", arg0, arg0.elements);
    return;
  }
  if (method === "includes") {
    if (ts.isArrayLiteralExpression(receiver)) {
      recordSubsetArray(state, pkg, relPath, sf, "inline_includes", receiver, receiver.elements);
      return;
    }
    const lit = resolveConstStringBinding(arg0, checker);
    if (lit === null || !state.catalog.valueToEntries.has(lit)) return;
    const recvType = checker.getTypeAtLocation(receiver);
    if (isStringLikeType(recvType, checker)) return;
    recordMembershipMatch(state, pkg, relPath, sf, node, "includes", extractArrayElementStringLiteralType(recvType, checker), lit);
    return;
  }
  if (method === "has") {
    const lit = resolveConstStringBinding(arg0, checker);
    if (lit === null || !state.catalog.valueToEntries.has(lit)) return;
    const recvType = checker.getTypeAtLocation(receiver);
    if (isMapLikeType(recvType, checker)) return;
    recordMembershipMatch(state, pkg, relPath, sf, node, "set_has", extractSetElementStringLiteralType(recvType, checker), lit);
  }
}

function scanSourceFile(
  state: ScanMutableState,
  pkg: string,
  relPath: string,
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
  checkerCaches: DomainLiteralCheckerCaches,
): void {
  if (pkg === "packages/core") {
    for (const hit of scanCoreRawEnumArrays(sf, relPath)) {
      state.coreRawEnumSites.push({
        pkg,
        file: relPath,
        line: hit.line,
        kind: "core_raw_enum_array",
        detail: `${hit.symbol} (${hit.length}): [${hit.sample.join(", ")}]`,
      });
    }
  }

  const visit = (node: ts.Node): void => {
    if (ts.isUnionTypeNode(node)) {
      const result = analyzeDomainTypeUnion(node, state.catalog, relPath);
      if (result?.status === "violation") {
        state.typeUnionTotal += 1;
        bumpCounter(state.typeUnionByKind, result.kind);
        bumpCounter(state.typeUnionByPkg, pkg);
        pushSample(state.typeUnionSamples, {
          pkg,
          file: relPath,
          line: getLine(sf, node),
          kind: `type_union_${result.kind}`,
          detail: `[${result.literals.slice(0, 4).join(", ")}${result.literals.length > 4 ? ", ..." : ""}] -> ${result.setName} (${result.canonicalType})`,
        });
      } else if (result?.status === "ambiguous") {
        state.ambigTypeUnionTotal += 1;
        bumpCounter(state.ambigTypeUnionByPkg, pkg);
        pushSample(state.ambigTypeUnionSamples, {
          pkg,
          file: relPath,
          line: getLine(sf, node),
          kind: `type_union_ambig_${result.kind}`,
          detail: `[${result.literals.slice(0, 4).join(", ")}${result.literals.length > 4 ? ", ..." : ""}] -> [${result.candidates.join(", ")}]`,
        });
      }
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const hit = analyzeDomainLiteralWrite(node, checker, state.catalog, relPath, checkerCaches);
      if (hit) {
        state.writeSiteTotal += 1;
        bumpCounter(state.writeSiteByPkg, pkg);
        bumpCounter(state.writeSiteBySet, hit.setName);
        bumpCounter(state.writeSiteByKind, hit.kind);
        bumpCounter(state.writeSiteByPkgSetKind, `${pkg}::${hit.setName}::${hit.kind}`);
        pushSample(state.writeSiteSamples, {
          pkg,
          file: relPath,
          line: getLine(sf, node),
          kind: hit.kind,
          detail: `"${hit.literal}" -> ${hit.setName}.byKey.${hit.memberKey}`,
        });
      }
    }

    if (ts.isBinaryExpression(node)) {
      visitBinaryNode(state, pkg, relPath, sf, checker, node);
    } else if (ts.isSwitchStatement(node)) {
      visitSwitchNode(state, pkg, relPath, sf, checker, node);
    } else if (ts.isCallExpression(node)) {
      visitCallNode(state, pkg, relPath, sf, checker, node);
    } else if (ts.isNewExpression(node)) {
      const expr = unwrapTsExpr(node.expression);
      const arg0 = node.arguments?.[0] ? unwrapTsExpr(node.arguments[0]) : null;
      if (ts.isIdentifier(expr) && expr.text === "Set" && arg0 && ts.isArrayLiteralExpression(arg0)) {
        recordSubsetArray(state, pkg, relPath, sf, "new_set", arg0, arg0.elements);
      }
    } else if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = unwrapTsExpr(node.initializer);
      if (ts.isArrayLiteralExpression(init)) {
        recordSubsetArray(state, pkg, relPath, sf, "array", node, init.elements);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
}

function resolveProgramGroupKey(
  pkg: string,
  tsconfigPath: string,
  parsed: ts.ParsedCommandLine,
): string {
  const rawExtends =
    typeof parsed.raw === "object" && parsed.raw !== null && "extends" in parsed.raw
      ? (parsed.raw as { readonly extends?: unknown }).extends
      : undefined;
  if (rawExtends !== "../../tsconfig.base.json" || parsed.options.paths || parsed.options.baseUrl) {
    return `isolated:${tsconfigPath}`;
  }
  if (parsed.options.jsx === ts.JsxEmit.ReactJSX || pkg === "packages/sync-engine") {
    return "base-react";
  }
  return "base-node";
}

function mergeGroupCompilerOptions(
  target: ts.CompilerOptions,
  next: ts.CompilerOptions,
): ts.CompilerOptions {
  const libs = new Set([...(target.lib ?? []), ...(next.lib ?? [])]);
  const types = new Set([...(target.types ?? []), ...(next.types ?? [])]);
  return {
    ...target,
    ...(libs.size > 0 ? { lib: [...libs] } : {}),
    ...(types.size > 0 ? { types: [...types] } : {}),
    ...(target.jsx !== undefined || next.jsx !== undefined
      ? { jsx: next.jsx ?? target.jsx }
      : {}),
  };
}

interface ProgramGroupPlan {
  readonly fileNames: Set<string>;
  options: ts.CompilerOptions;
  readonly pkgOrder: string[];
  readonly pkgs: Set<string>;
}

export function auditDomainLiterals(
  repoRoot: string = REPO_ROOT,
  packageFilter: readonly string[] | null = null,
  sharedCache: SharedTsProgramCache = createSharedTsProgramCache(repoRoot),
): DomainLiteralAuditReport {
  const catalog = getDomainLiteralCatalog(repoRoot);
  const selectedPackages = packageFilter
    ? WORKSPACE_PACKAGES.filter((pkg) => packageFilter.includes(pkg))
    : [...WORKSPACE_PACKAGES];

  const state: ScanMutableState = {
    catalog,
    matchedRegistry: new Set(),
    bucketAByPkg: {},
    bucketASamples: [],
    ambigByPkg: {},
    ambigSamples: [],
    dupByPkg: {},
    dupSamples: [],
    bucketBByPkg: {},
    bucketBSamples: [],
    missingSwitchSites: [],
    typeUnionByKind: {},
    typeUnionByPkg: {},
    typeUnionSamples: [],
    ambigTypeUnionByPkg: {},
    ambigTypeUnionSamples: [],
    coreRawEnumSites: [],
    writeSiteByPkg: {},
    writeSiteBySet: {},
    writeSiteByKind: {},
    writeSiteByPkgSetKind: {},
    writeSiteSamples: [],
    bucketATotal: 0,
    ambigTotal: 0,
    dupTotal: 0,
    bucketBTotal: 0,
    typeUnionTotal: 0,
    ambigTypeUnionTotal: 0,
    writeSiteTotal: 0,
    scannedFiles: 0,
  };

  const scannedRelPaths = new Set<string>();
  const isEligibleRelPath = (pkg: string, relPath: string): boolean => {
    if (!relPath.startsWith(`${pkg}/`)) return false;
    if (isExcludedDomainLiteralFile(relPath) || isSqlSchemaExemptFile(relPath)) return false;
    if (pkg === "packages/editor-host" && !relPath.startsWith("packages/editor-host/src/")) {
      return false;
    }
    return true;
  };

  // Coalesce compatible workspace tsconfigs into shared ts.Programs (`base-node`, `base-react`)
  // while keeping Expo (`apps/mobile`) and any custom/fixture tsconfigs isolated.
  const groups = new Map<string, ProgramGroupPlan>();
  for (const pkg of selectedPackages) {
    const tsconfigCandidates = [
      resolve(repoRoot, pkg, "tsconfig.json"),
      resolve(repoRoot, pkg, "tsconfig.verify.json"),
    ];
    for (const tsconfigPath of tsconfigCandidates) {
      if (!existsSync(tsconfigPath)) continue;
      const parsed = loadTsConfig(tsconfigPath);
      const hasEligiblePackageFile = parsed.fileNames.some((absFile) =>
        isEligibleRelPath(pkg, normalizeCatalogRelPath(repoRoot, absFile)),
      );
      if (!hasEligiblePackageFile) continue;

      const groupKey = resolveProgramGroupKey(pkg, tsconfigPath, parsed);
      const existing = groups.get(groupKey);
      if (existing) {
        for (const f of parsed.fileNames) existing.fileNames.add(f);
        existing.options = mergeGroupCompilerOptions(existing.options, parsed.options);
        if (!existing.pkgs.has(pkg)) {
          existing.pkgs.add(pkg);
          existing.pkgOrder.push(pkg);
        }
      } else {
        groups.set(groupKey, {
          fileNames: new Set(parsed.fileNames),
          options: { ...parsed.options },
          pkgOrder: [pkg],
          pkgs: new Set([pkg]),
        });
      }
    }
  }

  for (const group of groups.values()) {
    const program = ts.createProgram(
      [...group.fileNames],
      group.options,
      sharedCache.createHost(group.options),
    );
    const checker = program.getTypeChecker();
    const checkerCaches = createDomainLiteralCheckerCaches();

    for (const sf of program.getSourceFiles()) {
      const relPath = normalizeCatalogRelPath(repoRoot, sf.fileName);
      if (scannedRelPaths.has(relPath)) continue;
      const ownerPkg = group.pkgOrder.find((pkg) => isEligibleRelPath(pkg, relPath));
      if (!ownerPkg) continue;
      scannedRelPaths.add(relPath);
      state.scannedFiles += 1;
      scanSourceFile(state, ownerPkg, relPath, sf, checker, checkerCaches);
    }
  }

  const staleRegistryEntries = OPEN_STRING_REGISTRY.filter((entry) => {
    const belongsToSelected =
      !packageFilter || selectedPackages.some((pkg) => entry.file.startsWith(`${pkg}/`));
    if (!belongsToSelected) return false;
    if (!existsSync(resolve(repoRoot, entry.file))) return true;
    return !state.matchedRegistry.has(entry);
  });

  const roots = catalog.entries.filter((e) => !e.isDerivedSubset && e.isAliasOf === null);
  const derived = catalog.entries.filter((e) => e.isDerivedSubset && e.isAliasOf === null);
  const aliases = catalog.entries.filter((e) => e.isAliasOf !== null);

  return {
    catalogSummary: {
      totalLiteralSets: catalog.entries.length,
      rootLiteralSets: roots.length,
      derivedSubsets: derived.length,
      aliases: aliases.length,
      pureSets: catalog.entries.filter((e) => e.exportedInPure).length,
      workerSafeSets: catalog.entries.filter((e) => e.exportedInWorkerSafe).length,
      protocolLiteSets: catalog.entries.filter((e) => e.exportedInProtocolLite).length,
      clipperLiteSets: catalog.entries.filter((e) => e.exportedInClipperLite).length,
      editorLiteSets: catalog.entries.filter((e) => e.exportedInEditorLite).length,
    },
    scannedPackages: selectedPackages,
    scannedFiles: state.scannedFiles,
    bucketAHits: {
      total: state.bucketATotal,
      byPackage: state.bucketAByPkg,
      samples: state.bucketASamples,
    },
    ambiguousBucketAHits: {
      total: state.ambigTotal,
      byPackage: state.ambigByPkg,
      samples: state.ambigSamples,
    },
    duplicateSubsetHits: {
      total: state.dupTotal,
      byPackage: state.dupByPkg,
      samples: state.dupSamples,
    },
    unregisteredBucketBHits: {
      total: state.bucketBTotal,
      byPackage: state.bucketBByPkg,
      samples: state.bucketBSamples,
    },
    matchedRegistryCount: state.matchedRegistry.size,
    staleRegistryEntries,
    missingExhaustiveSwitches: {
      total: state.missingSwitchSites.length,
      sites: state.missingSwitchSites,
    },
    typeUnionHits: {
      total: state.typeUnionTotal,
      byKind: state.typeUnionByKind,
      byPackage: state.typeUnionByPkg,
      samples: state.typeUnionSamples,
    },
    ambiguousTypeUnions: {
      total: state.ambigTypeUnionTotal,
      byPackage: state.ambigTypeUnionByPkg,
      samples: state.ambigTypeUnionSamples,
    },
    coreRawEnumArrays: {
      total: state.coreRawEnumSites.length,
      sites: state.coreRawEnumSites,
    },
    writeSiteHits: {
      total: state.writeSiteTotal,
      byPackage: state.writeSiteByPkg,
      bySet: state.writeSiteBySet,
      byKind: state.writeSiteByKind,
      byPackageSetKind: state.writeSiteByPkgSetKind,
      samples: state.writeSiteSamples,
    },
  };
}

function main(): void {
  const killTimer = setTimeout(() => {
    console.error("[check:domain-literals] FATAL: self-kill timeout (180s) reached");
    process.exit(124);
  }, 180_000);
  try {
    const args = parseCliArgs(process.argv.slice(2));
    const report = auditDomainLiterals(REPO_ROOT, args.packages);
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        `[check:domain-literals] catalog=${report.catalogSummary.totalLiteralSets} (roots=${report.catalogSummary.rootLiteralSets}, derived=${report.catalogSummary.derivedSubsets}, aliases=${report.catalogSummary.aliases}) scannedFiles=${report.scannedFiles}`,
      );
      console.log(
        `[check:domain-literals] bucketA=${report.bucketAHits.total} ambiguous=${report.ambiguousBucketAHits.total} duplicateSubsets=${report.duplicateSubsetHits.total} unregisteredBucketB=${report.unregisteredBucketBHits.total} staleRegistry=${report.staleRegistryEntries.length} missingSwitches=${report.missingExhaustiveSwitches.total}`,
      );
      console.log(
        `[check:domain-literals] typeUnions=${report.typeUnionHits.total}/${MAX_DOMAIN_TYPE_UNION_HITS} ambiguousTypeUnions=${report.ambiguousTypeUnions.total}/${MAX_AMBIGUOUS_TYPE_UNION_HITS} coreRawEnums=${report.coreRawEnumArrays.total}/${MAX_CORE_RAW_ENUM_HITS} writeSites=${report.writeSiteHits.total}/${MAX_DOMAIN_WRITE_SITE_HITS}`,
      );
      if (report.staleRegistryEntries.length > 0) {
        console.error("[check:domain-literals] stale OPEN_STRING_REGISTRY entries:");
        for (const entry of report.staleRegistryEntries) {
          console.error(`  - ${entry.file} :: ${entry.symbol}${entry.literal ? ` (${entry.literal})` : ""}`);
        }
      }
    }
    const failed =
      args.strict &&
      (report.bucketAHits.total > 0 ||
        report.ambiguousBucketAHits.total > 0 ||
        report.duplicateSubsetHits.total > 0 ||
        report.unregisteredBucketBHits.total > 0 ||
        report.staleRegistryEntries.length > 0 ||
        report.missingExhaustiveSwitches.total > 0 ||
        report.typeUnionHits.total > MAX_DOMAIN_TYPE_UNION_HITS ||
        report.ambiguousTypeUnions.total > MAX_AMBIGUOUS_TYPE_UNION_HITS ||
        report.coreRawEnumArrays.total > MAX_CORE_RAW_ENUM_HITS ||
        report.writeSiteHits.total > MAX_DOMAIN_WRITE_SITE_HITS);
    process.exit(failed ? 1 : 0);
  } finally {
    clearTimeout(killTimer);
  }
}

if (import.meta.main) {
  main();
}
