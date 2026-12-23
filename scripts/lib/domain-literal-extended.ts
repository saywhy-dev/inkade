/**
 * Shared TypeChecker-backed detectors for Wave L1 domain-literal blind spots:
 *  - Blind spot 1: handwritten type-position string-literal unions (T1 exact / T2 subset / T3 strict superset)
 *  - Blind spot 2: v1 6-kind contextual write sites (excludes CallExpression positional arguments)
 *  - Blind spot 4: exported raw `as const` string arrays in `packages/core/src/**`
 *
 * Consumed by both `scripts/check-domain-literals.ts` and
 * `scripts/eslint-plugins/architecture/rules-domain-literals.ts` so both paths share one SSOT.
 *
 * Pure-data exemption arrays below are parsed statically by `scripts/lib/ratchet-config-lock.ts`
 * (monotonic only-shrink). Keep them literal with no computed expressions.
 */
import ts from "typescript";
import {
  DOMAIN_FIELD_NAME_RE,
  extractStringLiteralTypeInfo,
  isExcludedDomainLiteralFile,
  isInsideLiteralSetDefinition,
  isSqlSchemaExemptFile,
  resolveEligibleDomainLiterals,
  unwrapTsExpr,
} from "./domain-literal-analysis.ts";
import {
  resolveCanonicalLiteralSet,
  resolveSubsetCatalogMatches,
  type DomainLiteralCatalog,
  type DomainLiteralSetEntry,
} from "./domain-literal-catalog.ts";

/** Pure-data write-site exempt path prefixes locked monotonic (only-shrink) by `check:ratchet-lock`. */
export const WRITE_SITE_EXEMPT_PREFIXES = [
  "apps/server/src/release-probes/",
  "packages/ui/",
  "packages/i18n/",
] as const;

/** Pure-data write-site exempt exact files locked monotonic (only-shrink) by `check:ratchet-lock`. */
export const WRITE_SITE_EXEMPT_FILES = [
  "packages/core/src/entity-registry.ts",
  "packages/core/src/errors.ts",
  "packages/core/src/contracts/capture-source-pure.ts",
  "packages/core/src/sync/op-metadata.ts",
] as const;

/**
 * Pure-data whitelist of non-enum exported `as const` string arrays in `packages/core/src/**`
 * (metadata field keys, reserved frontmatter keys, forbidden prototype keys, manifest paths).
 * Locked monotonic (only-shrink) by `check:ratchet-lock`.
 */
export const CORE_NON_ENUM_STRING_ARRAYS = [
  {
    file: "packages/core/src/domain-constants-pure.ts",
    symbol: "OUTLINE_CONCURRENT_FIELDS",
    reason: "Sync outline concurrent merge field-name list, not a closed domain enum.",
  },
  {
    file: "packages/core/src/frontmatter.ts",
    symbol: "SYSTEM_FRONTMATTER_KEYS",
    reason: "Reserved YAML frontmatter property keys, not a domain enum.",
  },
  {
    file: "packages/core/src/types/space.ts",
    symbol: "FORBIDDEN_SPACE_ICON_KEYS",
    reason: "Blocked JS prototype keys for space icon lookup safety.",
  },
  {
    file: "packages/core/src/contracts/capture-source-pure.ts",
    symbol: "CAPTURE_SOURCE_META_KEYS",
    reason: "Metadata object field keys for capture provenance validation.",
  },
  {
    file: "packages/core/src/context-packs.ts",
    symbol: "CONNECT_BOUNDARY_BULLET_KEYS",
    reason: "UI copy bullet keys describing ADE connect boundary policies.",
  },
  {
    file: "packages/core/src/sync/protected-fields.ts",
    symbol: "SYNC_PROTECTED_SERVER_FIELDS",
    reason: "Server-managed field-name denylist rejected from sync mutations.",
  },
  {
    file: "packages/core/src/types/import.ts",
    symbol: "IMPORT_MANIFEST_PATHS",
    reason: "Workspace backup archive internal manifest file paths.",
  },
  {
    file: "packages/core/src/types/scope.ts",
    symbol: "TOKEN_SCOPE_FIELDS",
    reason: "TokenScope object field-name exhaustiveness verification list.",
  },
] as const;

export type TypeUnionViolationKind = "exact" | "subset" | "superset";

export type TypeUnionAnalysisResult =
  | {
      readonly status: "violation";
      readonly kind: TypeUnionViolationKind;
      readonly setName: string;
      readonly canonicalType: string;
      readonly literals: readonly string[];
    }
  | {
      readonly status: "ambiguous";
      readonly kind: TypeUnionViolationKind;
      readonly candidates: readonly string[];
      readonly literals: readonly string[];
    };

export type DomainWriteSiteKind =
  | "property_assignment"
  | "return_statement"
  | "assignment_expression"
  | "variable_declaration"
  | "parameter_default"
  | "jsx_attribute";

export interface DomainWriteSiteHit {
  readonly kind: DomainWriteSiteKind;
  readonly literal: string;
  readonly setName: string;
  readonly memberKey: string;
}

export interface CoreRawEnumArrayHit {
  readonly symbol: string;
  readonly line: number;
  readonly length: number;
  readonly sample: readonly string[];
}

const GENERIC_TWO_MEMBER_UNIONS: ReadonlySet<string> = new Set([
  "asc|desc",
  "in|out",
  "left|right",
  "min|max",
  "on|off",
  "open|close",
  "read|write",
  "show|hide",
  "start|end",
  "up|down",
  "yes|no",
]);

const DOMAIN_ALIAS_CONTEXT_RE =
  /(?:Permission|Scope|Access|Sort|Order|Dir|Direction|Status|Kind|Type|Mode|State|Filter|Action|Role|Policy|Tier|Visibility|Priority|Format|Target|Intent|Tab|Preset|View|Density|Paper|Font|Locale|Source|Group|Phase|Stage|Bucket|Slot|Strategy|Decision|Outcome|Risk|Urgency|Integrity|Operator)$/i;

const UI_OR_I18N_PATH_RE = /(?:^|\/)packages\/(?:ui|i18n)\//;

const CORE_NON_ENUM_KEY_SET: ReadonlySet<string> = new Set(
  CORE_NON_ENUM_STRING_ARRAYS.map((entry) => `${entry.file}::${entry.symbol}`),
);

function normalizeRel(relPath: string): string {
  return relPath.replaceAll("\\", "/").replace(/^\.?\//, "");
}

/**
 * Per-dimension exemption for `inkade-arch/no-domain-type-union`.
 * Skips `packages/ui/**` and `packages/i18n/**` without disabling existing comparison/subset
 * scanning (preserving all 4 `ui_package_boundary` entries in `OPEN_STRING_REGISTRY`).
 */
export function isTypeUnionExemptFile(relPath: string): boolean {
  const norm = normalizeRel(relPath);
  if (isExcludedDomainLiteralFile(norm) || isSqlSchemaExemptFile(norm)) return true;
  return UI_OR_I18N_PATH_RE.test(norm);
}

/** Per-dimension exemption for `inkade-arch/no-domain-literal-write`. */
export function isWriteSiteExemptFile(relPath: string): boolean {
  const norm = normalizeRel(relPath);
  if (isExcludedDomainLiteralFile(norm) || isSqlSchemaExemptFile(norm)) return true;
  for (const prefix of WRITE_SITE_EXEMPT_PREFIXES) {
    if (norm.startsWith(prefix) || norm.includes(`/${prefix}`)) return true;
  }
  for (const file of WRITE_SITE_EXEMPT_FILES) {
    if (norm === file || norm.endsWith(`/${file}`)) return true;
  }
  return false;
}

function getCanonicalTypeName(entry: DomainLiteralSetEntry): string {
  return entry.tsTypeNames[0] ?? `${entry.exportName}["values"][number]`;
}

function getStringLiteralValue(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function unwrapParenthesizedType(node: ts.TypeNode): ts.TypeNode {
  let current = node;
  while (ts.isParenthesizedTypeNode(current)) current = current.type;
  return current;
}

function extractUnionStringMembers(node: ts.UnionTypeNode): string[] | null {
  const values = new Set<string>();
  const visitMembers = (unionNode: ts.UnionTypeNode): boolean => {
    for (const rawMember of unionNode.types) {
      const member = unwrapParenthesizedType(rawMember);
      if (ts.isUnionTypeNode(member)) {
        if (!visitMembers(member)) return false;
        continue;
      }
      if (
        member.kind === ts.SyntaxKind.UndefinedKeyword ||
        member.kind === ts.SyntaxKind.NullKeyword
      ) {
        continue;
      }
      if (ts.isLiteralTypeNode(member)) {
        if (member.literal.kind === ts.SyntaxKind.NullKeyword) continue;
        const lit = getStringLiteralValue(member.literal);
        if (lit === null) return false;
        values.add(lit);
        continue;
      }
      return false;
    }
    return true;
  };
  if (!visitMembers(node)) return null;
  const list = [...values];
  return list.length >= 2 ? list : null;
}

function isExcludedTypeUnionContext(node: ts.UnionTypeNode): boolean {
  let current: ts.Node = node;
  while (current.parent) {
    const parent = current.parent;
    if (ts.isParenthesizedTypeNode(parent)) {
      current = parent;
      continue;
    }
    if (ts.isUnionTypeNode(parent)) {
      return true;
    }
    if (ts.isTypeParameterDeclaration(parent) && parent.constraint === current) {
      return true;
    }
    if (ts.isTypeOperatorNode(parent) && parent.operator === ts.SyntaxKind.KeyOfKeyword) {
      return true;
    }
    if (ts.isIndexedAccessTypeNode(parent) && parent.indexType === current) {
      return true;
    }
    if (
      ts.isTypeReferenceNode(parent) &&
      parent.typeArguments !== undefined &&
      parent.typeArguments[1] === current &&
      ts.isIdentifier(parent.typeName) &&
      (parent.typeName.text === "Pick" || parent.typeName.text === "Omit")
    ) {
      return true;
    }
    break;
  }
  return false;
}

function readTypeUnionContextNames(node: ts.UnionTypeNode): {
  readonly typeAliasName: string | null;
  readonly fieldName: string | null;
} {
  let current: ts.Node = node;
  while (current.parent && ts.isParenthesizedTypeNode(current.parent)) {
    current = current.parent;
  }
  const parent = current.parent;
  if (!parent) return { typeAliasName: null, fieldName: null };
  if (ts.isTypeAliasDeclaration(parent)) {
    return { typeAliasName: parent.name.text, fieldName: null };
  }
  if (
    (ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent)) &&
    (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name))
  ) {
    return { typeAliasName: null, fieldName: parent.name.text };
  }
  if (ts.isParameter(parent) && ts.isIdentifier(parent.name)) {
    return { typeAliasName: null, fieldName: parent.name.text };
  }
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
    return { typeAliasName: null, fieldName: parent.name.text };
  }
  return { typeAliasName: null, fieldName: null };
}

function hasDomainContextForGenericPair(
  fieldName: string | null,
  typeAliasName: string | null,
  candidates: readonly DomainLiteralSetEntry[],
): boolean {
  if (fieldName !== null && DOMAIN_FIELD_NAME_RE.test(fieldName)) return true;
  if (typeAliasName === null) return false;
  if (DOMAIN_ALIAS_CONTEXT_RE.test(typeAliasName)) return true;
  for (const candidate of candidates) {
    if (candidate.tsTypeNames.some((name) => name === typeAliasName || typeAliasName.endsWith(name))) {
      return true;
    }
  }
  return false;
}

function matchCandidateByTypeAlias(
  candidates: readonly DomainLiteralSetEntry[],
  typeAliasName: string | null,
): DomainLiteralSetEntry | null {
  if (!typeAliasName) return null;
  for (const candidate of candidates) {
    if (candidate.tsTypeNames.includes(typeAliasName)) return candidate;
  }
  const suffixMatches = candidates.filter((candidate) =>
    candidate.tsTypeNames.some((name) => name.length >= 4 && typeAliasName.endsWith(name)),
  );
  return suffixMatches.length === 1 ? (suffixMatches[0] ?? null) : null;
}

function findStrictSupersetMatches(
  catalog: DomainLiteralCatalog,
  literals: readonly string[],
  typeAliasName: string | null,
): readonly DomainLiteralSetEntry[] {
  const literalSet = new Set(literals);
  const matches: DomainLiteralSetEntry[] = [];
  for (const entry of catalog.entries) {
    if (entry.isAliasOf !== null || entry.isDerivedSubset || entry.values.length < 2) continue;
    const isStrictSmallSuperset =
      literals.length > entry.values.length &&
      literals.length - entry.values.length <= 3 &&
      entry.values.every((val) => literalSet.has(val));
    if (isStrictSmallSuperset) {
      matches.push(entry);
      continue;
    }
    if (typeAliasName !== null && entry.tsTypeNames.includes(typeAliasName)) {
      let overlap = 0;
      for (const val of entry.values) {
        if (literalSet.has(val)) overlap += 1;
      }
      if (overlap >= 2 && overlap / entry.values.length >= 0.75) {
        matches.push(entry);
      }
    }
  }
  return matches;
}

/**
 * Classifies a handwritten type-position string-literal union node into T1 (`exact`),
 * T2 (`subset`), T3 (`superset` with `<=3` extra sentinels or exact domain alias overlap),
 * or non-blocking `ambiguous`. Returns `null` when excluded or unrelated to `@inkade/core`.
 */
export function analyzeDomainTypeUnion(
  node: ts.UnionTypeNode,
  catalog: DomainLiteralCatalog,
  relPath: string,
): TypeUnionAnalysisResult | null {
  if (isTypeUnionExemptFile(relPath)) return null;
  if (isInsideLiteralSetDefinition(node) || isExcludedTypeUnionContext(node)) return null;

  const literals = extractUnionStringMembers(node);
  if (!literals) return null;

  const { typeAliasName, fieldName } = readTypeUnionContextNames(node);
  const nonAliasContaining = catalog.entries.filter(
    (entry) => entry.isAliasOf === null && literals.every((lit) => entry.valueSet.has(lit)),
  );
  const subsetMatches = resolveSubsetCatalogMatches(catalog, literals);

  if (subsetMatches.length > 0) {
    const exactMatch =
      subsetMatches.length === 1 &&
      subsetMatches[0] !== undefined &&
      !subsetMatches[0].isDerivedSubset &&
      subsetMatches[0].values.length === literals.length;
    const kind: TypeUnionViolationKind = exactMatch ? "exact" : "subset";

    if (literals.length === 2) {
      const sortedKey = [...literals].sort().join("|");
      if (
        GENERIC_TWO_MEMBER_UNIONS.has(sortedKey) &&
        !hasDomainContextForGenericPair(fieldName, typeAliasName, nonAliasContaining)
      ) {
        return null;
      }
    }

    if (subsetMatches.length === 1 && subsetMatches[0]) {
      const entry = subsetMatches[0];
      return {
        status: "violation",
        kind,
        setName: entry.exportName,
        canonicalType: getCanonicalTypeName(entry),
        literals,
      };
    }

    const aliasResolved = matchCandidateByTypeAlias(nonAliasContaining, typeAliasName);
    if (aliasResolved) {
      const resolvedKind: TypeUnionViolationKind =
        !aliasResolved.isDerivedSubset && aliasResolved.values.length === literals.length
          ? "exact"
          : "subset";
      return {
        status: "violation",
        kind: resolvedKind,
        setName: aliasResolved.exportName,
        canonicalType: getCanonicalTypeName(aliasResolved),
        literals,
      };
    }

    const exactDerivedSubsets = nonAliasContaining.filter(
      (entry) => entry.isDerivedSubset && entry.values.length === literals.length,
    );
    if (exactDerivedSubsets.length === 1 && exactDerivedSubsets[0]) {
      const entry = exactDerivedSubsets[0];
      return {
        status: "violation",
        kind: "subset",
        setName: entry.exportName,
        canonicalType: getCanonicalTypeName(entry),
        literals,
      };
    }

    return {
      status: "ambiguous",
      kind,
      candidates:
        exactDerivedSubsets.length > 1
          ? exactDerivedSubsets.map((entry) => entry.exportName)
          : subsetMatches.map((entry) => entry.exportName),
      literals,
    };
  }

  const supersetMatches = findStrictSupersetMatches(catalog, literals, typeAliasName);
  if (supersetMatches.length === 1 && supersetMatches[0]) {
    const entry = supersetMatches[0];
    return {
      status: "violation",
      kind: "superset",
      setName: entry.exportName,
      canonicalType: getCanonicalTypeName(entry),
      literals,
    };
  }
  if (supersetMatches.length > 1) {
    return {
      status: "ambiguous",
      kind: "superset",
      candidates: supersetMatches.map((entry) => entry.exportName),
      literals,
    };
  }
  return null;
}

function isIgnoreExpectedErrorCallee(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
): boolean {
  const callee = unwrapTsExpr(call.expression);
  if (ts.isIdentifier(callee) && callee.text === "ignoreExpectedError") return true;
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "ignoreExpectedError") {
    return true;
  }
  const rawSymbol = checker.getSymbolAtLocation(callee);
  if (!rawSymbol) return false;
  const symbol =
    (rawSymbol.flags & ts.SymbolFlags.Alias) !== 0
      ? checker.getAliasedSymbol(rawSymbol)
      : rawSymbol;
  if (symbol.getName() !== "ignoreExpectedError") return false;
  const declFile = symbol.valueDeclaration?.getSourceFile().fileName.replaceAll("\\", "/") ?? "";
  return declFile.includes("packages/core/src/errors.ts");
}

function isInsideIgnoreExpectedErrorReasonArg(
  node: ts.Node,
  checker: ts.TypeChecker,
): boolean {
  let current: ts.Node = node;
  while (current.parent) {
    const parent = current.parent;
    if (ts.isCallExpression(parent) && parent.arguments[1] === current) {
      if (isIgnoreExpectedErrorCallee(parent, checker)) return true;
    }
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isConditionalExpression(parent)
    ) {
      current = parent;
      continue;
    }
    break;
  }
  return false;
}

interface WriteSiteContext {
  readonly kind: DomainWriteSiteKind;
  readonly container: ts.Node;
  readonly fallbackExpr: ts.Expression;
}

export interface DomainLiteralCheckerCaches {
  readonly jsxAttrTypeByTagSym: WeakMap<ts.Symbol, Map<string, ts.Type | null>>;
  readonly intrinsicJsxAttrType: Map<string, ts.Type | null>;
  readonly nonGenericTagCacheable: WeakMap<ts.Symbol, boolean>;
  readonly jsxNamespaceKeyByFile: WeakMap<ts.SourceFile, string>;
}

export function createDomainLiteralCheckerCaches(): DomainLiteralCheckerCaches {
  return {
    jsxAttrTypeByTagSym: new WeakMap(),
    intrinsicJsxAttrType: new Map(),
    nonGenericTagCacheable: new WeakMap(),
    jsxNamespaceKeyByFile: new WeakMap(),
  };
}

const JSX_IMPORT_SOURCE_PRAGMA_RE = /@jsxImportSource\s+(\S+)/;
const JSX_PRAGMA_RE = /@jsx\s+(\S+)/;
const JSX_RUNTIME_PRAGMA_RE = /@jsxRuntime\s+(\S+)/;

function getJsxNamespaceCacheKey(
  opening: ts.JsxOpeningLikeElement,
  caches: DomainLiteralCheckerCaches,
): string {
  const sourceFile = opening.getSourceFile();
  const cached = caches.jsxNamespaceKeyByFile.get(sourceFile);
  if (cached !== undefined) return cached;
  const headerEnd = sourceFile.statements[0]?.getStart(sourceFile) ?? sourceFile.text.length;
  const header = sourceFile.text.slice(0, headerEnd);
  const importSource = JSX_IMPORT_SOURCE_PRAGMA_RE.exec(header)?.[1];
  const jsxFactory = JSX_PRAGMA_RE.exec(header)?.[1];
  const jsxRuntime = JSX_RUNTIME_PRAGMA_RE.exec(header)?.[1];
  const parts: string[] = [];
  if (importSource) parts.push(`importSource=${importSource}`);
  if (jsxFactory) parts.push(`jsx=${jsxFactory}`);
  if (jsxRuntime) parts.push(`runtime=${jsxRuntime}`);
  const key = parts.length > 0 ? parts.join("|") : "React";
  caches.jsxNamespaceKeyByFile.set(sourceFile, key);
  return key;
}

function isUnsafeCacheablePropsType(
  type: ts.Type,
  seen: Set<ts.Type> = new Set(),
): boolean {
  if (seen.has(type)) return false;
  seen.add(type);
  if (
    (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Conditional)) !== 0
  ) {
    return true;
  }
  if (type.isUnion()) return true;
  if (type.isIntersection()) {
    return type.types.some((member) => isUnsafeCacheablePropsType(member, seen));
  }
  return false;
}

function isCacheableComponentSymbol(
  tagSym: ts.Symbol,
  tagNode: ts.JsxTagNameExpression,
  checker: ts.TypeChecker,
  caches: DomainLiteralCheckerCaches,
): boolean {
  const cached = caches.nonGenericTagCacheable.get(tagSym);
  if (cached !== undefined) return cached;
  const tagType = checker.getTypeAtLocation(tagNode);
  const callSigs = checker.getSignaturesOfType(tagType, ts.SignatureKind.Call);
  const constructSigs = checker.getSignaturesOfType(tagType, ts.SignatureKind.Construct);
  let singleSig: ts.Signature | undefined;
  if (callSigs.length === 1 && constructSigs.length === 0) {
    singleSig = callSigs[0];
  } else if (callSigs.length === 0 && constructSigs.length === 1) {
    singleSig = constructSigs[0];
  }
  let cacheable = false;
  if (singleSig) {
    const typeParams = singleSig.getTypeParameters();
    const hasGenerics = typeParams !== undefined && typeParams.length > 0;
    const propsParam = singleSig.parameters[0];
    if (!hasGenerics && propsParam) {
      const propsType = checker.getTypeOfSymbolAtLocation(
        propsParam,
        propsParam.valueDeclaration ?? tagNode,
      );
      cacheable = !isUnsafeCacheablePropsType(propsType);
    }
  }
  caches.nonGenericTagCacheable.set(tagSym, cacheable);
  return cacheable;
}

function resolveJsxAttributeExpectedType(
  litNode: ts.StringLiteralLike,
  ctx: WriteSiteContext,
  checker: ts.TypeChecker,
  caches?: DomainLiteralCheckerCaches,
): ts.Type | null {
  const attr = ctx.container as ts.JsxAttribute;
  const attrsNode = attr.parent;
  if (caches && attrsNode && ts.isJsxAttributes(attrsNode) && attrsNode.parent) {
    const opening = attrsNode.parent;
    if (
      (ts.isJsxOpeningElement(opening) || ts.isJsxSelfClosingElement(opening)) &&
      (!opening.typeArguments || opening.typeArguments.length === 0)
    ) {
      const attrName = attr.name.getText();
      if (ts.isIdentifier(opening.tagName) && /^[a-z]/.test(opening.tagName.text)) {
        const jsxNsKey = getJsxNamespaceCacheKey(opening, caches);
        const key = `${jsxNsKey}\0${opening.tagName.text}\0${attrName}`;
        if (caches.intrinsicJsxAttrType.has(key)) {
          return caches.intrinsicJsxAttrType.get(key) ?? null;
        }
        const computed =
          checker.getContextualType(litNode) ??
          checker.getContextualType(ctx.fallbackExpr) ??
          (attr.initializer && ts.isExpression(attr.initializer)
            ? (checker.getContextualType(attr.initializer) ?? null)
            : null);
        caches.intrinsicJsxAttrType.set(key, computed);
        return computed;
      }
      const rawTagSym = checker.getSymbolAtLocation(opening.tagName);
      const tagSym =
        rawTagSym && (rawTagSym.flags & ts.SymbolFlags.Alias) !== 0
          ? checker.getAliasedSymbol(rawTagSym)
          : rawTagSym;
      if (tagSym && isCacheableComponentSymbol(tagSym, opening.tagName, checker, caches)) {
        let attrMap = caches.jsxAttrTypeByTagSym.get(tagSym);
        if (!attrMap) {
          attrMap = new Map();
          caches.jsxAttrTypeByTagSym.set(tagSym, attrMap);
        }
        if (attrMap.has(attrName)) {
          return attrMap.get(attrName) ?? null;
        }
        const computed =
          checker.getContextualType(litNode) ??
          checker.getContextualType(ctx.fallbackExpr) ??
          (attr.initializer && ts.isExpression(attr.initializer)
            ? (checker.getContextualType(attr.initializer) ?? null)
            : null);
        attrMap.set(attrName, computed);
        return computed;
      }
    }
  }
  const direct = checker.getContextualType(litNode) ?? checker.getContextualType(ctx.fallbackExpr);
  if (direct) return direct;
  return attr.initializer && ts.isExpression(attr.initializer)
    ? (checker.getContextualType(attr.initializer) ?? null)
    : null;
}

function resolveWriteSiteContext(litNode: ts.StringLiteralLike): WriteSiteContext | null {
  let current: ts.Expression = litNode;
  while (current.parent) {
    const parent = current.parent;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isNonNullExpression(parent)
    ) {
      current = parent;
      continue;
    }
    if (ts.isPropertyAssignment(parent) && parent.initializer === current) {
      return { kind: "property_assignment", container: parent, fallbackExpr: current };
    }
    if (ts.isReturnStatement(parent) && parent.expression === current) {
      return { kind: "return_statement", container: parent, fallbackExpr: current };
    }
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.right === current
    ) {
      return { kind: "assignment_expression", container: parent, fallbackExpr: current };
    }
    if (ts.isVariableDeclaration(parent) && parent.initializer === current) {
      return { kind: "variable_declaration", container: parent, fallbackExpr: current };
    }
    if (ts.isParameter(parent) && parent.initializer === current) {
      return { kind: "parameter_default", container: parent, fallbackExpr: current };
    }
    if (ts.isJsxAttribute(parent) && parent.initializer === current) {
      return { kind: "jsx_attribute", container: parent, fallbackExpr: current };
    }
    if (
      ts.isJsxExpression(parent) &&
      parent.expression === current &&
      parent.parent !== undefined &&
      ts.isJsxAttribute(parent.parent)
    ) {
      return { kind: "jsx_attribute", container: parent.parent, fallbackExpr: current };
    }
    return null;
  }
  return null;
}

function unwrapPromiseType(type: ts.Type, checker: ts.TypeChecker): ts.Type {
  const symbol = type.getSymbol() ?? type.aliasSymbol;
  if (symbol && symbol.getName() === "Promise") {
    const args = checker.getTypeArguments(type as ts.TypeReference);
    if (args[0]) return args[0];
  }
  return type;
}

function resolveEnclosingReturnType(
  returnNode: ts.Node,
  checker: ts.TypeChecker,
): ts.Type | null {
  let current: ts.Node | undefined = returnNode.parent;
  while (current) {
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isFunctionExpression(current) ||
      ts.isArrowFunction(current) ||
      ts.isMethodDeclaration(current) ||
      ts.isGetAccessorDeclaration(current)
    ) {
      if (!current.type) return null;
      const declared = checker.getTypeFromTypeNode(current.type);
      return current.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.AsyncKeyword)
        ? unwrapPromiseType(declared, checker)
        : declared;
    }
    current = current.parent;
  }
  return null;
}

function resolveExpectedWriteType(
  litNode: ts.StringLiteralLike,
  ctx: WriteSiteContext,
  checker: ts.TypeChecker,
  caches?: DomainLiteralCheckerCaches,
): ts.Type | null {
  if (ctx.kind === "jsx_attribute") {
    return resolveJsxAttributeExpectedType(litNode, ctx, checker, caches);
  }
  const directContextual =
    checker.getContextualType(litNode) ?? checker.getContextualType(ctx.fallbackExpr);
  if (directContextual) return directContextual;

  switch (ctx.kind) {
    case "assignment_expression": {
      const assign = ctx.container as ts.BinaryExpression;
      const sym = checker.getSymbolAtLocation(unwrapTsExpr(assign.left));
      if (sym) {
        const decl = sym.valueDeclaration ?? sym.declarations?.[0];
        if (decl) return checker.getTypeOfSymbolAtLocation(sym, decl);
      }
      return checker.getTypeAtLocation(assign.left);
    }
    case "variable_declaration": {
      const decl = ctx.container as ts.VariableDeclaration;
      return decl.type ? checker.getTypeFromTypeNode(decl.type) : null;
    }
    case "parameter_default": {
      const param = ctx.container as ts.ParameterDeclaration;
      return param.type ? checker.getTypeFromTypeNode(param.type) : null;
    }
    case "return_statement":
      return resolveEnclosingReturnType(ctx.container, checker);
    case "property_assignment":
      return null;
  }
}

/**
 * Checks a string literal in one of the v1 6 contextual write-site AST positions
 * (`PropertyAssignment`, `ReturnStatement`, `AssignmentExpression`, `VariableDeclaration` init,
 * `Parameter` default, `JsxAttribute`). Explicitly excludes `CallExpression` positional args
 * and defensively exempts `ignoreExpectedError`'s second argument by resolved symbol.
 */
export function analyzeDomainLiteralWrite(
  litNode: ts.StringLiteralLike,
  checker: ts.TypeChecker,
  catalog: DomainLiteralCatalog,
  relPath: string,
  caches?: DomainLiteralCheckerCaches,
): DomainWriteSiteHit | null {
  if (isWriteSiteExemptFile(relPath)) return null;
  const value = litNode.text;
  if (!catalog.valueToEntries.has(value)) return null;
  const ctx = resolveWriteSiteContext(litNode);
  if (!ctx) return null;
  if (isInsideLiteralSetDefinition(litNode)) return null;
  if (isInsideIgnoreExpectedErrorReasonArg(litNode, checker)) return null;

  const expectedType = resolveExpectedWriteType(litNode, ctx, checker, caches);
  if (!expectedType) return null;

  const info = extractStringLiteralTypeInfo(expectedType, checker);
  const eligible = resolveEligibleDomainLiterals(info, value, (lit) =>
    catalog.valueToEntries.has(lit),
  );
  if (!eligible) return null;

  const match = resolveCanonicalLiteralSet(catalog, eligible, value, info.typeAliasName);
  if (match.status !== "unique") return null;

  return {
    kind: ctx.kind,
    literal: value,
    setName: match.entry.exportName,
    memberKey: match.key,
  };
}

function unwrapAsConstArray(initializer: ts.Expression): ts.ArrayLiteralExpression | null {
  let current = initializer;
  while (ts.isParenthesizedExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  if (!ts.isAsExpression(current)) return null;
  if (
    !ts.isTypeReferenceNode(current.type) ||
    !ts.isIdentifier(current.type.typeName) ||
    current.type.typeName.text !== "const"
  ) {
    return null;
  }
  const inner = unwrapTsExpr(current.expression);
  return ts.isArrayLiteralExpression(inner) ? inner : null;
}

/**
 * Audits exported `2..30`-element pure string `as const` arrays in `packages/core/src/**`
 * that are not wrapped in `defineLiteralSet` / `defineLiteralSubset` and not whitelisted in
 * `CORE_NON_ENUM_STRING_ARRAYS`.
 */
export function scanCoreRawEnumArrays(
  sf: ts.SourceFile,
  relPath: string,
): CoreRawEnumArrayHit[] {
  const norm = normalizeRel(relPath);
  if (!norm.startsWith("packages/core/src/")) return [];
  if (norm === "packages/core/src/domain-literals.ts") return [];
  const hits: CoreRawEnumArrayHit[] = [];

  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    const mods = ts.getModifiers(stmt);
    if (!mods?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const arrayExpr = unwrapAsConstArray(decl.initializer);
      if (!arrayExpr) continue;
      if (arrayExpr.elements.length < 2 || arrayExpr.elements.length > 30) continue;
      const values: string[] = [];
      let allStrings = true;
      for (const rawElem of arrayExpr.elements) {
        if (!ts.isExpression(rawElem)) {
          allStrings = false;
          break;
        }
        const lit = getStringLiteralValue(unwrapTsExpr(rawElem));
        if (lit === null) {
          allStrings = false;
          break;
        }
        values.push(lit);
      }
      if (!allStrings) continue;
      const symbol = decl.name.text;
      if (CORE_NON_ENUM_KEY_SET.has(`${norm}::${symbol}`)) continue;
      const line = sf.getLineAndCharacterOfPosition(decl.getStart(sf)).line + 1;
      hits.push({
        symbol,
        line,
        length: values.length,
        sample: values.slice(0, 4),
      });
    }
  }
  return hits;
}
