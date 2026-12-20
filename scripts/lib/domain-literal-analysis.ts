import ts from "typescript";

export interface ExtractedLiteralTypeInfo {
  readonly literals: readonly string[];
  readonly hasWideString: boolean;
  readonly hasTemplateString: boolean;
  readonly hasStringIntersection: boolean;
  readonly hasAnyOrUnknown: boolean;
  readonly hasNumberOrOther: boolean;
  readonly hasNullOrUndefined: boolean;
  readonly typeAliasName: string | null;
}

const DOMAIN_FIELD_NAME_RE =
  /^(?:entityType|entity_type|openEntityType|objectType|object_type|targetType|target_type|srcType|src_type|dstType|dst_type|scopeType|scope_type|scopeRootType|scope_root_type|docKind|kind|defaultKind|default_kind|assetKind|asset_kind|sourceKind|source_kind|anchorKind|anchor_kind|principalKind|principal_kind|senderKind|sender_kind|triggerKind|trigger_kind|docStatus|doc_status|status|reanchorStatus|reanchor_status|deliveryStatus|delivery_status|lastStatus|last_status|statusCategory|status_category|op|opName|changelogOp|relation|relationKind|relation_kind|transition|lifecycle|visibility|trustTier|trust_tier|priority|role|actorType|actor_type|authorType|author_type|resolvedByType|lastEditedByType|serverLastEditedByType|category|permission|action|errorCode|error_code|lastErrorCode|reason|rebootstrapReason|executionMode|execution_mode|executionPath|execution_path|defaultLayout|default_layout|displayMode|display_mode|viewMode|view_mode|sortField|sort_field|sortDir|sortDirection|direction|transport|decision|bucket|dateBucket|date_bucket|slot|scheduleSlot|recurrenceMode|color|highlightColor|fieldType|field_type|matchType|match_type|sourceType|source_type|serverGroup|clientRewriteGroup|dependencyGroup|pullMode|authStatus|settlementStatus|outcome|format|exportFormat|importFormat|conflictStrategy|strategy|risk|urgency|steeringMode|approvalDecision|integrity|domain|operator|locale|originGroup|captureSource|source|boardGroup|syncClass|phase|stage|state|type_id|entitySubtype|entity_subtype|targetEntityType|target_entity_type|group)$/i;

const NON_DOMAIN_PROP_RE =
  /^(?:type|nodeType|tagName|eventType|contentType|mimeType|header|method|httpMethod|href|pathname|lastSegment|segment|queryKey|key|id|name|slug|className|testId|dataTestId|ariaLabel|roleAttr|keyCode|code|inputType|rel|encoding|charset|algorithm|protocol|scheme|env|platform|os|arch|theme|skin|icon|iconPack|variant|size|align|side|placement|orientation|position|edge|cursor)$/i;

const ROUTE_OR_MDAST_EXPR_RE =
  /queryKey|Segment|path|route|url|header|css|className|tagName|node\.type/i;

export function isExcludedDomainLiteralFile(relPath: string): boolean {
  const norm = relPath.replaceAll("\\", "/");
  if (!/\.[cm]?tsx?$/.test(norm) || norm.endsWith(".d.ts")) return true;
  if (/\.(?:test|spec)\.[cm]?tsx?$/.test(norm)) return true;
  if (
    /(?:^|\/)(?:__tests__|test-utils|test-helpers|fixtures|node_modules|dist|locales|web-dist)\//.test(
      norm,
    )
  ) {
    return true;
  }
  if (/\/src\/test\//.test(norm)) return true;
  if (norm === "packages/core/src/domain-literals.ts" || norm.endsWith("/packages/core/src/domain-literals.ts")) {
    return true;
  }
  return false;
}

export function isSqlSchemaExemptFile(relPath: string): boolean {
  const norm = relPath.replaceAll("\\", "/");
  return (
    /(?:^|\/)packages\/db\/src\/schema\/sqlite\/.*\.ts$/.test(norm) ||
    /(?:^|\/)packages\/db\/src\/migrations-inline\.ts$/.test(norm)
  );
}

export function isReleaseProbeFile(relPath: string): boolean {
  return /(?:^|\/)apps\/server\/src\/release-probes\//.test(relPath.replaceAll("\\", "/"));
}

export function unwrapTsExpr(node: ts.Expression): ts.Expression {
  let current = node;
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

function getStringLiteralText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function getExprPropOrIdentName(expr: ts.Expression): string | null {
  const unwrapped = unwrapTsExpr(expr);
  if (ts.isIdentifier(unwrapped)) return unwrapped.text;
  if (ts.isPropertyAccessExpression(unwrapped)) return unwrapped.name.text;
  if (ts.isElementAccessExpression(unwrapped)) {
    return getStringLiteralText(unwrapTsExpr(unwrapped.argumentExpression));
  }
  return null;
}

function getTypeAliasName(type: ts.Type): string | null {
  if (type.aliasSymbol) return type.aliasSymbol.getName();
  if (type.isUnion()) {
    for (const part of type.types) {
      if (part.getFlags() & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) {
        continue;
      }
      if (part.aliasSymbol) return part.aliasSymbol.getName();
    }
  }
  return null;
}

export function extractStringLiteralTypeInfo(
  type: ts.Type,
  checker: ts.TypeChecker,
): ExtractedLiteralTypeInfo {
  const literals = new Set<string>();
  let hasWideString = false;
  let hasTemplateString = false;
  let hasStringIntersection = false;
  let hasAnyOrUnknown = false;
  let hasNumberOrOther = false;
  let hasNullOrUndefined = false;
  const typeAliasName = getTypeAliasName(type);

  const visit = (t: ts.Type, depth: number): void => {
    if (depth > 4) {
      hasNumberOrOther = true;
      return;
    }
    const flags = t.getFlags();
    if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
      hasAnyOrUnknown = true;
      return;
    }
    if (flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) {
      hasNullOrUndefined = true;
      return;
    }
    if (t.isUnion()) {
      for (const part of t.types) visit(part, depth + 1);
      return;
    }
    if (t.isIntersection()) {
      const hasStr = t.types.some((p) => Boolean(p.getFlags() & ts.TypeFlags.String));
      const hasObj = t.types.some((p) =>
        Boolean(p.getFlags() & (ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive)),
      );
      if (hasStr && hasObj) {
        hasStringIntersection = true;
        return;
      }
      if (hasStr) {
        hasWideString = true;
        return;
      }
      hasNumberOrOther = true;
      return;
    }
    if (t.isStringLiteral()) {
      literals.add(t.value);
      return;
    }
    if (flags & ts.TypeFlags.TemplateLiteral) {
      hasTemplateString = true;
      return;
    }
    if (flags & ts.TypeFlags.String) {
      hasWideString = true;
      return;
    }
    hasNumberOrOther = true;
  };

  visit(checker.getBaseConstraintOfType(type) ?? type, 0);
  return {
    literals: [...literals],
    hasWideString,
    hasTemplateString,
    hasStringIntersection,
    hasAnyOrUnknown,
    hasNumberOrOther,
    hasNullOrUndefined,
    typeAliasName,
  };
}

/**
 * Returns the un-narrowed declared type of an expression so `if / else if` control-flow
 * narrowing never collapses a union down to a misleading single literal or partial branch.
 */
export function getUnNarrowedDeclaredType(
  expr: ts.Expression,
  checker: ts.TypeChecker,
): ts.Type {
  const unwrapped = unwrapTsExpr(expr);
  if (ts.isIdentifier(unwrapped)) {
    const sym = checker.getSymbolAtLocation(unwrapped);
    if (sym) {
      const decl = sym.valueDeclaration ?? sym.declarations?.[0];
      if (decl) return checker.getTypeOfSymbolAtLocation(sym, decl);
    }
  }
  if (ts.isPropertyAccessExpression(unwrapped)) {
    const rawObjType = checker.getTypeAtLocation(unwrapped.expression);
    const objType = checker.getBaseConstraintOfType(rawObjType) ?? rawObjType;
    const propName = unwrapped.name.text;
    const readProp = (candidate: ts.Type): ts.Type | null => {
      const prop = candidate.getProperty(propName);
      if (!prop) return null;
      return checker.getTypeOfSymbolAtLocation(prop, unwrapped);
    };
    if (objType.isUnion()) {
      const nonNull = objType.types.filter(
        (part) => !(part.getFlags() & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)),
      );
      const propTypes = nonNull
        .map((part) => readProp(part))
        .filter((pt): pt is ts.Type => pt !== null);
      if (propTypes.length === 1 && propTypes[0]) return propTypes[0];
    } else {
      const pt = readProp(objType);
      if (pt) return pt;
    }
  }
  return checker.getTypeAtLocation(unwrapped);
}

export function isPureStringLiteralUnion(info: ExtractedLiteralTypeInfo): boolean {
  return (
    info.literals.length > 0 &&
    !info.hasWideString &&
    !info.hasAnyOrUnknown &&
    !info.hasStringIntersection &&
    !info.hasNumberOrOther &&
    !info.hasTemplateString
  );
}

function isWildcardEntityPatternSentinel(value: string): boolean {
  return value === "*" || value.endsWith(":*");
}

/**
 * Returns discrete string literals eligible for canonical LiteralSet resolution.
 * Supports both closed literal unions and open-template unions (such as `OpenEntityType`,
 * `SyncObject{Upsert,Patch,Lifecycle}EntityType`, and `EntityTypePattern`) while excluding
 * wide `string`, `any`, `unknown`, `(string & {})`, and non-string unions.
 *
 * For template-literal unions:
 * - `targetLiteral` must appear as a discrete member in `info.literals` and exist in the
 *   catalog (so dynamic values like `"custom:invoice"` are never flagged).
 * - Only wildcard pattern sentinels (`"*"`, `"custom:*"`) are stripped before matching, so
 *   unrelated local template unions (e.g. `"task" | "custom_route" | \`route:${string}\``)
 *   stay unflagged instead of falsely collapsing to a core set.
 */
export function resolveEligibleDomainLiterals(
  info: ExtractedLiteralTypeInfo,
  targetLiteral: string,
  isKnownLiteral: (value: string) => boolean,
): readonly string[] | null {
  if (
    info.literals.length === 0 ||
    info.hasWideString ||
    info.hasAnyOrUnknown ||
    info.hasStringIntersection ||
    info.hasNumberOrOther
  ) {
    return null;
  }
  if (!info.hasTemplateString) {
    return info.literals;
  }
  if (!info.literals.includes(targetLiteral) || !isKnownLiteral(targetLiteral)) {
    return null;
  }
  const discreteBuiltIns = info.literals.filter((lit) => !isWildcardEntityPatternSentinel(lit));
  return discreteBuiltIns.length > 0 ? discreteBuiltIns : null;
}

export function isWideDomainFieldContext(
  peerExpr: ts.Expression,
  sf: ts.SourceFile,
  info: ExtractedLiteralTypeInfo,
): boolean {
  if (!info.hasWideString && !info.hasAnyOrUnknown) return false;
  if (info.hasStringIntersection) return false;
  const propName = getExprPropOrIdentName(peerExpr);
  if (!propName || !DOMAIN_FIELD_NAME_RE.test(propName)) return false;
  if (NON_DOMAIN_PROP_RE.test(propName)) return false;
  const exprText = unwrapTsExpr(peerExpr).getText(sf);
  if (ROUTE_OR_MDAST_EXPR_RE.test(exprText)) return false;
  return true;
}

export function isNonDomainNarrowOverlap(
  peerExpr: ts.Expression,
  unionLength: number,
  isExact: boolean,
): boolean {
  const propName = getExprPropOrIdentName(peerExpr);
  if (!propName || !NON_DOMAIN_PROP_RE.test(propName)) return false;
  return !isExact && unionLength <= 2;
}

export function isInsideLiteralSetDefinition(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (
      ts.isCallExpression(current) &&
      ts.isIdentifier(current.expression) &&
      (current.expression.text === "defineLiteralSet" ||
        current.expression.text === "defineLiteralSubset")
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

export function isStringLikeType(type: ts.Type, checker: ts.TypeChecker): boolean {
  const base = checker.getBaseConstraintOfType(type) ?? type;
  if ((base.getFlags() & ts.TypeFlags.String) !== 0 || base.isStringLiteral()) return true;
  if (base.isUnion()) {
    return base.types.every((part) =>
      Boolean(
        part.getFlags() &
          (ts.TypeFlags.String |
            ts.TypeFlags.StringLiteral |
            ts.TypeFlags.Null |
            ts.TypeFlags.Undefined),
      ),
    );
  }
  return false;
}

export function isMapLikeType(type: ts.Type, checker: ts.TypeChecker): boolean {
  const text = checker.typeToString(type);
  return /^(?:Readonly)?Map</.test(text);
}

function isSetLikeType(type: ts.Type, checker: ts.TypeChecker): boolean {
  const text = checker.typeToString(type);
  return /^(?:Readonly)?Set</.test(text);
}

export function extractArrayElementStringLiteralType(
  recvType: ts.Type,
  checker: ts.TypeChecker,
): ExtractedLiteralTypeInfo | null {
  const base = checker.getBaseConstraintOfType(recvType) ?? recvType;
  const text = checker.typeToString(base);
  if (
    !checker.isArrayType(base) &&
    !checker.isTupleType(base) &&
    !text.startsWith("readonly ") &&
    !text.startsWith("ReadonlyArray<")
  ) {
    return null;
  }
  const elemType = checker.getIndexTypeOfType(base, ts.IndexKind.Number);
  if (!elemType) return null;
  return extractStringLiteralTypeInfo(elemType, checker);
}

export function extractSetElementStringLiteralType(
  recvType: ts.Type,
  checker: ts.TypeChecker,
): ExtractedLiteralTypeInfo | null {
  if (!isSetLikeType(recvType, checker)) return null;
  const ref = recvType as ts.TypeReference;
  const typeArgs = checker.getTypeArguments(ref);
  if (!typeArgs[0]) return null;
  return extractStringLiteralTypeInfo(typeArgs[0], checker);
}

/**
 * Resolves a single-step immutable `const tmp = "document"` binding in the enclosing symbol
 * declaration to prevent trivial aliasing bypasses of literal checks.
 */
export function resolveConstStringBinding(
  expr: ts.Expression,
  checker: ts.TypeChecker,
): string | null {
  const unwrapped = unwrapTsExpr(expr);
  const direct = getStringLiteralText(unwrapped);
  if (direct !== null) return direct;
  if (!ts.isIdentifier(unwrapped)) return null;

  const sym = checker.getSymbolAtLocation(unwrapped);
  const decl = sym?.valueDeclaration;
  if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer) return null;
  const varDeclList = decl.parent;
  if (!ts.isVariableDeclarationList(varDeclList)) return null;
  if ((varDeclList.flags & ts.NodeFlags.Const) === 0) return null;
  return getStringLiteralText(unwrapTsExpr(decl.initializer));
}

export function collectStaticStringArrayElements(
  elements: readonly ts.Expression[],
): string[] | null {
  if (elements.length < 2) return null;
  const values: string[] = [];
  for (const elem of elements) {
    const lit = getStringLiteralText(unwrapTsExpr(elem));
    if (lit === null) return null;
    values.push(lit);
  }
  const unique = [...new Set(values)];
  return unique.length >= 2 ? unique : null;
}
