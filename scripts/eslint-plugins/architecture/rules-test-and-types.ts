import * as ts from "typescript";
import { isParenAsUnknownAsAssertion } from "../../lib/code-health-report.ts";
import type {
  AstNodeLike,
  EslintRuleContext,
  EslintRuleModule,
  ScopeLike,
  VariableLike,
} from "./ast-utils.ts";
import {
  getContextFilename,
  getContextSourceCode,
  getTsNodeForEslintNode,
  isTestFilePath,
  normalizePath,
  unwrapExpr,
} from "./ast-utils.ts";

const TEST_ROOTS = new Set(["test", "it", "describe"]);
const BANNED_TEST_MODIFIERS = new Set(["skip", "only", "todo", "skipIf", "onlyIf", "failIf"]);
const TEST_CHAIN_PASSTHROUGH = new Set(["concurrent", "sequential", "each", "extend"]);
const TEST_RUNNER_MODULES = new Set([
  "bun:test",
  "@playwright/test",
  "vitest",
  "node:test",
  "@jest/globals",
]);

const AS_NEVER_ALLOWLIST_SUFFIXES = [
  "/apps/web/src/features/shell/navigation.ts",
] as const;

function isAsNeverAllowlisted(normalizedPath: string): boolean {
  return AS_NEVER_ALLOWLIST_SUFFIXES.some(
    (suffix) => normalizedPath === suffix.slice(1) || normalizedPath.endsWith(suffix),
  );
}

function asAstList(value: unknown): readonly AstNodeLike[] {
  return Array.isArray(value) ? (value as readonly AstNodeLike[]) : [];
}

function getStaticStringValue(raw: AstNodeLike | null | undefined): string | null {
  const node = unwrapExpr(raw);
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node.type === "TemplateLiteral") {
    const exprs = asAstList(node.expressions);
    const quasis = asAstList(node.quasis);
    if (exprs.length === 0 && quasis.length > 0) {
      return quasis
        .map((q) => {
          const value = q.value as { cooked?: string; raw?: string } | undefined;
          return value && typeof value.cooked === "string" ? value.cooked : "";
        })
        .join("");
    }
  }
  return null;
}

function getStaticMemberName(node: AstNodeLike): string | null {
  const prop = unwrapExpr(node.property as AstNodeLike | undefined);
  if (!node.computed && prop?.type === "Identifier" && typeof prop.name === "string") {
    return prop.name;
  }
  if (node.computed) {
    return getStaticStringValue(prop);
  }
  return null;
}

function isReflectGetCall(node: AstNodeLike): { readonly target: AstNodeLike; readonly prop: string } | null {
  if (node.type !== "CallExpression") return null;
  const callee = unwrapExpr(node.callee as AstNodeLike | undefined);
  if (callee?.type !== "MemberExpression") return null;
  const obj = unwrapExpr(callee.object as AstNodeLike | undefined);
  if (obj?.type !== "Identifier" || obj.name !== "Reflect") return null;
  if (getStaticMemberName(callee) !== "get") return null;
  const args = asAstList(node.arguments);
  if (args.length < 2 || !args[0]) return null;
  const prop = getStaticStringValue(args[1]);
  if (prop === null) return null;
  return { target: args[0], prop };
}

function resolveMemberChain(expr: AstNodeLike | null | undefined): {
  readonly root: AstNodeLike;
  readonly members: readonly string[];
} | null {
  const members: string[] = [];
  let curr = unwrapExpr(expr);
  while (curr) {
    if (curr.type === "MemberExpression") {
      const name = getStaticMemberName(curr);
      if (name === null) return null;
      members.unshift(name);
      curr = unwrapExpr(curr.object as AstNodeLike | undefined);
      continue;
    }
    if (curr.type === "TaggedTemplateExpression") {
      curr = unwrapExpr(curr.tag as AstNodeLike | undefined);
      continue;
    }
    if (curr.type === "CallExpression") {
      const reflectGet = isReflectGetCall(curr);
      if (reflectGet) {
        members.unshift(reflectGet.prop);
        curr = unwrapExpr(reflectGet.target);
        continue;
      }
      curr = unwrapExpr(curr.callee as AstNodeLike | undefined);
      continue;
    }
    if (curr.type === "Identifier" && typeof curr.name === "string") {
      return { root: curr, members };
    }
    return null;
  }
  return null;
}

function getBindingKeyName(prop: AstNodeLike): string | null {
  if (prop.type !== "Property") return null;
  const key = prop.key as AstNodeLike | undefined;
  if (!prop.computed && key?.type === "Identifier" && typeof key.name === "string") {
    return key.name;
  }
  return getStaticStringValue(key);
}

function evalConstBoolean(
  raw: AstNodeLike | null | undefined,
  constEnv: ReadonlyMap<string, boolean>,
): boolean | undefined {
  const expr = unwrapExpr(raw);
  if (!expr) return undefined;
  if (expr.type === "Literal" && typeof expr.value === "boolean") return expr.value;
  if (expr.type === "Identifier" && typeof expr.name === "string") {
    return constEnv.get(expr.name);
  }
  if (expr.type === "UnaryExpression" && expr.operator === "!") {
    const inner = evalConstBoolean(expr.argument as AstNodeLike | undefined, constEnv);
    return inner === undefined ? undefined : !inner;
  }
  if (expr.type === "LogicalExpression") {
    const left = evalConstBoolean(expr.left as AstNodeLike | undefined, constEnv);
    const right = evalConstBoolean(expr.right as AstNodeLike | undefined, constEnv);
    if (expr.operator === "&&") {
      if (left === false || right === false) return false;
      if (left === true && right === true) return true;
      return undefined;
    }
    if (expr.operator === "||") {
      if (left === true || right === true) return true;
      if (left === false && right === false) return false;
      return undefined;
    }
  }
  if (expr.type === "ConditionalExpression") {
    const testVal = evalConstBoolean(expr.test as AstNodeLike | undefined, constEnv);
    const cons = evalConstBoolean(expr.consequent as AstNodeLike | undefined, constEnv);
    const alt = evalConstBoolean(expr.alternate as AstNodeLike | undefined, constEnv);
    if (testVal === true) return cons;
    if (testVal === false) return alt;
    if (cons === true && alt === true) return true;
    if (cons === false && alt === false) return false;
    return undefined;
  }
  if (expr.type === "CallExpression") {
    const callee = unwrapExpr(expr.callee as AstNodeLike | undefined);
    const args = asAstList(expr.arguments);
    if (callee?.type === "Identifier" && callee.name === "Boolean" && args.length === 1) {
      const arg = unwrapExpr(args[0]);
      if (arg?.type === "Literal") return Boolean(arg.value);
      return evalConstBoolean(arg, constEnv);
    }
  }
  return undefined;
}

type ReturnOutcome = "always-true" | "returns-other" | "falls-through";

function evalStmtOutcome(stmt: AstNodeLike, constEnv: Map<string, boolean>): ReturnOutcome {
  if (stmt.type === "VariableDeclaration" && stmt.kind === "const") {
    for (const decl of asAstList(stmt.declarations)) {
      const id = decl.id as AstNodeLike | undefined;
      if (id?.type === "Identifier" && typeof id.name === "string") {
        const val = evalConstBoolean(decl.init as AstNodeLike | undefined, constEnv);
        if (val !== undefined) constEnv.set(id.name, val);
        else constEnv.delete(id.name);
      }
    }
    return "falls-through";
  }
  if (stmt.type === "VariableDeclaration") {
    for (const decl of asAstList(stmt.declarations)) {
      const id = decl.id as AstNodeLike | undefined;
      if (id?.type === "Identifier" && typeof id.name === "string") {
        constEnv.delete(id.name);
      }
    }
    return "falls-through";
  }
  if (stmt.type === "ReturnStatement") {
    return evalConstBoolean(stmt.argument as AstNodeLike | undefined, constEnv) === true
      ? "always-true"
      : "returns-other";
  }
  if (stmt.type === "BlockStatement") {
    return evalBlockOutcome(asAstList(stmt.body), new Map(constEnv));
  }
  if (stmt.type === "IfStatement") {
    const cond = evalConstBoolean(stmt.test as AstNodeLike | undefined, constEnv);
    const cons = evalStmtOutcome(stmt.consequent as AstNodeLike, new Map(constEnv));
    const alt = stmt.alternate
      ? evalStmtOutcome(stmt.alternate as AstNodeLike, new Map(constEnv))
      : "falls-through";
    if (cond === true) return cons;
    if (cond === false) return alt;
    if (cons === "returns-other" || alt === "returns-other") return "returns-other";
    if (cons === "always-true" && alt === "always-true") return "always-true";
    return "falls-through";
  }
  if (
    stmt.type === "ThrowStatement" ||
    stmt.type === "TryStatement" ||
    stmt.type === "SwitchStatement" ||
    stmt.type === "ForStatement" ||
    stmt.type === "ForInStatement" ||
    stmt.type === "ForOfStatement" ||
    stmt.type === "WhileStatement" ||
    stmt.type === "DoWhileStatement"
  ) {
    return "returns-other";
  }
  return "falls-through";
}

function evalBlockOutcome(stmts: readonly AstNodeLike[], constEnv: Map<string, boolean>): ReturnOutcome {
  for (const stmt of stmts) {
    const outcome = evalStmtOutcome(stmt, constEnv);
    if (outcome !== "falls-through") return outcome;
  }
  return "falls-through";
}

function bodyAlwaysReturnsTrue(body: AstNodeLike | null | undefined): boolean {
  if (!body) return false;
  if (body.type !== "BlockStatement") {
    return evalConstBoolean(body, new Map()) === true;
  }
  return evalBlockOutcome(asAstList(body.body), new Map()) === "always-true";
}

function unwrapCurriedCallee(expr: AstNodeLike | null | undefined): AstNodeLike | null | undefined {
  let target = unwrapExpr(expr);
  while (target?.type === "CallExpression") {
    if (isReflectGetCall(target)) break;
    target = unwrapExpr(target.callee as AstNodeLike | undefined);
  }
  return target;
}

type BindingKind = "root" | "namespace" | "modifier";

function resolveIdentifierVariable(
  sourceCode: { getScope?(node: unknown): ScopeLike } | undefined,
  ident: AstNodeLike,
): { readonly found: boolean; readonly variable: VariableLike | null } {
  if (ident.type !== "Identifier" || typeof ident.name !== "string") {
    return { found: false, variable: null };
  }
  if (!sourceCode?.getScope) return { found: false, variable: null };
  let scope: ScopeLike | null = sourceCode.getScope(ident);
  while (scope) {
    for (const ref of scope.references) {
      if (ref.identifier === ident) {
        return { found: true, variable: ref.resolved ?? null };
      }
    }
    scope = scope.upper;
  }
  scope = sourceCode.getScope(ident);
  while (scope) {
    const candidate = scope.set.get(ident.name);
    if (candidate && candidate.defs.some((def) => def.name === ident)) {
      return { found: true, variable: candidate };
    }
    scope = scope.upper;
  }
  return { found: false, variable: null };
}

function getImportedSourceForVariable(variable: VariableLike): {
  readonly isTestRunner: boolean;
  readonly isNamespace: boolean;
  readonly importedName: string;
} | null {
  for (const def of variable.defs) {
    if (def.type !== "ImportBinding") continue;
    const decl = def.parent;
    const source = (decl?.source as AstNodeLike | undefined)?.value;
    const spec = def.node;
    if (typeof source !== "string") continue;
    if (!TEST_RUNNER_MODULES.has(source)) {
      return { isTestRunner: false, isNamespace: false, importedName: "" };
    }
    if (spec?.type === "ImportNamespaceSpecifier") {
      return { isTestRunner: true, isNamespace: true, importedName: "" };
    }
    if (spec?.type === "ImportSpecifier") {
      const imported = spec.imported as AstNodeLike | undefined;
      const importedName =
        imported?.type === "Identifier" && typeof imported.name === "string"
          ? imported.name
          : getStaticStringValue(imported);
      if (importedName === null) continue;
      return { isTestRunner: true, isNamespace: false, importedName };
    }
  }
  return null;
}

export const testAndTypeRules: Record<string, EslintRuleModule> = {
  "no-skipped-or-focused-tests": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow test/it/describe .skip, .only, .todo, .skipIf, .onlyIf, and .failIf including .each/.extend/.concurrent/.sequential chains, bracket access, Reflect.get, alias destructuring, re-assignments, object wrappers, and ImportNamespaceSpecifier.",
      },
      schema: [],
      messages: {
        bannedTestControl:
          "Never commit test/it/describe .skip, .only, .todo, .skipIf, .onlyIf, or .failIf (including .each/.extend/.concurrent/.sequential chains, bracket access, Reflect.get, namespace imports, destructured aliases, re-assignments, or object wrappers). Fix or remove the test instead.",
      },
    },
    create(context: EslintRuleContext) {
      const sourceCode = getContextSourceCode(context);
      const rootVars = new Set<VariableLike>();
      const namespaceVars = new Set<VariableLike>();
      const modifierVars = new Set<VariableLike>();
      const objectProps = new Map<VariableLike, Map<string, BindingKind>>();
      const pendingDeclarators: AstNodeLike[] = [];
      const pendingAssignments: AstNodeLike[] = [];
      const pendingCalls: AstNodeLike[] = [];
      const reportedNodes = new Set<AstNodeLike>();

      const reportOnce = (node: AstNodeLike): void => {
        if (reportedNodes.has(node)) return;
        reportedNodes.add(node);
        context.report({ node, messageId: "bannedTestControl" });
      };

      const lookupVar = (ident: AstNodeLike): VariableLike | null =>
        resolveIdentifierVariable(sourceCode, ident).variable;

      const setObjectProp = (objVar: VariableLike, path: string, kind: BindingKind): boolean => {
        let map = objectProps.get(objVar);
        if (!map) {
          map = new Map<string, BindingKind>();
          objectProps.set(objVar, map);
        }
        if (map.get(path) === kind) return false;
        map.set(path, kind);
        return true;
      };

      const classifyRootIdent = (ident: AstNodeLike): BindingKind | null => {
        if (ident.type !== "Identifier" || typeof ident.name !== "string") return null;
        const resolved = resolveIdentifierVariable(sourceCode, ident);
        if (resolved.variable) {
          if (namespaceVars.has(resolved.variable)) return "namespace";
          if (rootVars.has(resolved.variable)) return "root";
          if (modifierVars.has(resolved.variable)) return "modifier";
          const importInfo = getImportedSourceForVariable(resolved.variable);
          if (importInfo !== null) {
            if (!importInfo.isTestRunner) return null;
            if (importInfo.isNamespace) {
              namespaceVars.add(resolved.variable);
              return "namespace";
            }
            if (TEST_ROOTS.has(importInfo.importedName)) {
              rootVars.add(resolved.variable);
              return "root";
            }
            return null;
          }
          return null;
        }
        // Truly unbound global (e.g. `test`, `it`, `describe` in Bun/Vitest globals mode).
        return TEST_ROOTS.has(ident.name) ? "root" : null;
      };

      const hasBannedModifier = (members: readonly string[]): boolean =>
        members
          .filter((member) => !TEST_CHAIN_PASSTHROUGH.has(member))
          .some((member) => BANNED_TEST_MODIFIERS.has(member));

      const matchObjectPropsChain = (
        props: ReadonlyMap<string, BindingKind>,
        members: readonly string[],
        modifierAlreadyReported: boolean,
      ): { readonly kind: BindingKind; readonly isAlreadyModifierCall?: boolean } | null => {
        for (let len = members.length; len >= 1; len -= 1) {
          const prefix = members.slice(0, len).join(".");
          const kind = props.get(prefix);
          if (!kind) continue;
          const rest = members.slice(len);
          if (kind === "modifier") {
            return modifierAlreadyReported ? { kind: "modifier", isAlreadyModifierCall: true } : { kind: "modifier" };
          }
          const effectiveMembers = kind === "namespace" ? rest.slice(1) : rest;
          if (kind === "namespace" && (!rest[0] || !TEST_ROOTS.has(rest[0]))) return null;
          if (effectiveMembers.length === 0 || effectiveMembers.every((m) => TEST_CHAIN_PASSTHROUGH.has(m))) {
            return { kind: "root" };
          }
          return hasBannedModifier(effectiveMembers) ? { kind: "modifier" } : null;
        }
        return null;
      };

      const isNonReflectCall = (expr: AstNodeLike): boolean =>
        expr.type === "CallExpression" && !isReflectGetCall(expr);

      const collectObjectLiteralMap = (
        objExpr: AstNodeLike,
        prefix: string,
        out: Map<string, BindingKind>,
      ): void => {
        for (const prop of asAstList(objExpr.properties)) {
          if (prop.type !== "Property") continue;
          const key = getBindingKeyName(prop);
          if (!key) continue;
          const path = prefix ? `${prefix}.${key}` : key;
          const value = unwrapExpr(prop.value as AstNodeLike | undefined);
          if (!value) continue;
          if (value.type === "ObjectExpression") {
            collectObjectLiteralMap(value, path, out);
            continue;
          }
          if (isNonReflectCall(value)) continue;
          const classified = classifyExpr(value);
          if (!classified) continue;
          out.set(path, classified.kind);
        }
      };

      const classifyMemberChainOnObjectLiteral = (
        expr: AstNodeLike,
      ): { readonly kind: BindingKind; readonly isAlreadyModifierCall?: boolean } | null => {
        const members: string[] = [];
        let curr: AstNodeLike | null | undefined = unwrapExpr(expr);
        while (curr) {
          if (curr.type === "MemberExpression") {
            const name = getStaticMemberName(curr);
            if (name === null) return null;
            members.unshift(name);
            curr = unwrapExpr(curr.object as AstNodeLike | undefined);
            continue;
          }
          if (curr.type === "TaggedTemplateExpression") {
            curr = unwrapExpr(curr.tag as AstNodeLike | undefined);
            continue;
          }
          if (curr.type === "CallExpression") {
            const reflectGet = isReflectGetCall(curr);
            if (reflectGet) {
              members.unshift(reflectGet.prop);
              curr = unwrapExpr(reflectGet.target);
              continue;
            }
            curr = unwrapExpr(curr.callee as AstNodeLike | undefined);
            continue;
          }
          if (curr.type === "ObjectExpression" && members.length > 0) {
            const props = new Map<string, BindingKind>();
            collectObjectLiteralMap(curr, "", props);
            return matchObjectPropsChain(props, members, false);
          }
          return null;
        }
        return null;
      };

      const classifyExpr = (
        expr: AstNodeLike | null | undefined,
      ): { readonly kind: BindingKind; readonly isAlreadyModifierCall?: boolean } | null => {
        const unwrapped = unwrapExpr(expr);
        if (!unwrapped) return null;
        if (unwrapped.type === "Identifier") {
          const kind = classifyRootIdent(unwrapped);
          if (!kind) return null;
          return kind === "modifier" ? { kind, isAlreadyModifierCall: true } : { kind };
        }
        const chain = resolveMemberChain(unwrapped);
        if (!chain) return classifyMemberChainOnObjectLiteral(unwrapped);
        const rootVar = lookupVar(chain.root);
        if (rootVar) {
          const props = objectProps.get(rootVar);
          if (props && chain.members.length > 0) {
            const matched = matchObjectPropsChain(props, chain.members, true);
            if (matched) return matched;
          }
        }
        const rootKind = classifyRootIdent(chain.root);
        if (!rootKind) return null;
        if (rootKind === "modifier") {
          return { kind: "modifier", isAlreadyModifierCall: true };
        }
        const effectiveMembers = rootKind === "namespace" ? chain.members.slice(1) : chain.members;
        if (rootKind === "namespace") {
          const firstMember = chain.members[0];
          if (firstMember === undefined) return { kind: "namespace" };
          if (!TEST_ROOTS.has(firstMember)) return null;
        }
        if (
          effectiveMembers.length === 0 ||
          effectiveMembers.every((m) => TEST_CHAIN_PASSTHROUGH.has(m))
        ) {
          return { kind: "root" };
        }
        return hasBannedModifier(effectiveMembers) ? { kind: "modifier" } : null;
      };

      const addVarKind = (variable: VariableLike | null, kind: BindingKind): boolean => {
        if (!variable) return false;
        let targetSet = modifierVars;
        if (kind === "namespace") {
          targetSet = namespaceVars;
        } else if (kind === "root") {
          targetSet = rootVars;
        }
        if (targetSet.has(variable)) return false;
        targetSet.add(variable);
        return true;
      };

      const hasObjectSubtree = (
        sourceMap: ReadonlyMap<string, BindingKind> | undefined,
        prefix: string,
      ): boolean => {
        if (!sourceMap) return false;
        const dotPrefix = prefix ? `${prefix}.` : "";
        for (const entryKey of sourceMap.keys()) {
          if (!dotPrefix || entryKey.startsWith(dotPrefix)) return true;
        }
        return false;
      };

      const copyObjectSubtree = (
        sourceMap: ReadonlyMap<string, BindingKind>,
        prefix: string,
        targetVar: VariableLike,
        excludedKeys?: ReadonlySet<string>,
      ): boolean => {
        let changed = false;
        const dotPrefix = prefix ? `${prefix}.` : "";
        for (const [entryKey, entryKind] of sourceMap.entries()) {
          if (dotPrefix && !entryKey.startsWith(dotPrefix)) continue;
          const relKey = dotPrefix ? entryKey.slice(dotPrefix.length) : entryKey;
          if (!relKey) continue;
          const firstSeg = relKey.split(".")[0];
          if (firstSeg !== undefined && excludedKeys?.has(firstSeg)) continue;
          if (setObjectProp(targetVar, relKey, entryKind)) changed = true;
        }
        return changed;
      };

      const inspectObjectLiteral = (
        objExpr: AstNodeLike,
        targetVar: VariableLike,
        prefix: string,
      ): boolean => {
        let changed = false;
        for (const prop of asAstList(objExpr.properties)) {
          if (prop.type !== "Property") continue;
          const key = getBindingKeyName(prop);
          if (!key) continue;
          const path = prefix ? `${prefix}.${key}` : key;
          const value = unwrapExpr(prop.value as AstNodeLike | undefined);
          if (!value) continue;
          if (value.type === "ObjectExpression") {
            if (inspectObjectLiteral(value, targetVar, path)) changed = true;
            continue;
          }
          if (isNonReflectCall(value)) continue;
          const classified = classifyExpr(value);
          if (!classified) continue;
          if (setObjectProp(targetVar, path, classified.kind)) changed = true;
          if (classified.kind === "modifier" && !classified.isAlreadyModifierCall) {
            reportOnce(prop);
          }
        }
        return changed;
      };

      const bindRootModifierProp = (prop: AstNodeLike, value: AstNodeLike): boolean => {
        let targetIdent: AstNodeLike | null = null;
        if (value.type === "Identifier") {
          targetIdent = value;
        } else if (
          value.type === "AssignmentPattern" &&
          (value.left as AstNodeLike | undefined)?.type === "Identifier"
        ) {
          targetIdent = value.left as AstNodeLike;
        }
        const changed = targetIdent ? addVarKind(lookupVar(targetIdent), "modifier") : false;
        reportOnce(prop);
        return changed;
      };

      const bindRestProperty = (
        prop: AstNodeLike,
        sourceKind: BindingKind,
        excludedKeys: ReadonlySet<string>,
        sourceObjectMap?: ReadonlyMap<string, BindingKind> | null,
        sourceObjectPrefix = "",
      ): boolean => {
        const arg = prop.argument as AstNodeLike | undefined;
        if (!arg) return false;
        if (!sourceObjectMap) return bindPattern(arg, sourceKind, prop);
        if (arg.type === "Identifier") {
          const restVar = lookupVar(arg);
          return restVar ? copyObjectSubtree(sourceObjectMap, sourceObjectPrefix, restVar, excludedKeys) : false;
        }
        return arg.type === "ObjectPattern"
          ? bindPattern(arg, sourceKind, prop, sourceObjectMap, sourceObjectPrefix)
          : false;
      };

      const bindNamedProperty = (
        prop: AstNodeLike,
        key: string,
        value: AstNodeLike,
        sourceKind: BindingKind,
        sourceObjectMap?: ReadonlyMap<string, BindingKind> | null,
        sourceObjectPrefix = "",
      ): boolean => {
        if (sourceObjectMap) {
          const subPath = sourceObjectPrefix ? `${sourceObjectPrefix}.${key}` : key;
          const propKind = sourceObjectMap.get(subPath);
          if (propKind) return bindPattern(value, propKind, prop);
          return hasObjectSubtree(sourceObjectMap, subPath)
            ? bindPattern(value, "root", prop, sourceObjectMap, subPath)
            : false;
        }
        if (sourceKind === "namespace" && TEST_ROOTS.has(key)) {
          return bindPattern(value, "root", prop);
        }
        if (sourceKind !== "root") return false;
        if (BANNED_TEST_MODIFIERS.has(key)) return bindRootModifierProp(prop, value);
        return TEST_CHAIN_PASSTHROUGH.has(key) && value.type === "ObjectPattern"
          ? bindPattern(value, "root", prop)
          : false;
      };

      const bindPattern = (
        pattern: AstNodeLike | null | undefined,
        sourceKind: BindingKind,
        reportNode: AstNodeLike,
        sourceObjectMap?: ReadonlyMap<string, BindingKind> | null,
        sourceObjectPrefix = "",
      ): boolean => {
        if (!pattern) return false;
        if (pattern.type === "AssignmentPattern") {
          return bindPattern(
            pattern.left as AstNodeLike | undefined,
            sourceKind,
            reportNode,
            sourceObjectMap,
            sourceObjectPrefix,
          );
        }
        if (pattern.type === "Identifier") {
          if (sourceObjectMap && hasObjectSubtree(sourceObjectMap, sourceObjectPrefix)) {
            const targetVar = lookupVar(pattern);
            return targetVar ? copyObjectSubtree(sourceObjectMap, sourceObjectPrefix, targetVar) : false;
          }
          const changed = addVarKind(lookupVar(pattern), sourceKind);
          if (sourceKind === "modifier") reportOnce(reportNode);
          return changed;
        }
        if (pattern.type !== "ObjectPattern") return false;
        const props = asAstList(pattern.properties);
        const excludedKeys = new Set(
          props.filter((p) => p.type === "Property").map(getBindingKeyName).filter((k): k is string => k !== null),
        );
        let changed = false;
        for (const prop of props) {
          if (prop.type === "RestElement") {
            if (bindRestProperty(prop, sourceKind, excludedKeys, sourceObjectMap, sourceObjectPrefix)) changed = true;
            continue;
          }
          if (prop.type !== "Property") continue;
          const key = getBindingKeyName(prop);
          const value = prop.value as AstNodeLike | undefined;
          if (key && value && bindNamedProperty(prop, key, value, sourceKind, sourceObjectMap, sourceObjectPrefix)) {
            changed = true;
          }
        }
        return changed;
      };

      const propagateSubtreeAlias = (
        target: AstNodeLike,
        source: AstNodeLike,
        reportNode: AstNodeLike,
      ): boolean => {
        const chain = resolveMemberChain(source);
        if (!chain || chain.members.length === 0) return false;
        const srcVar = lookupVar(chain.root);
        const srcMap = srcVar ? objectProps.get(srcVar) : undefined;
        const prefix = chain.members.join(".");
        if (!srcMap || !hasObjectSubtree(srcMap, prefix)) return false;
        return bindPattern(target, "root", reportNode, srcMap, prefix);
      };

      const propagateDeclarator = (decl: AstNodeLike): boolean => {
        const id = decl.id as AstNodeLike | undefined;
        const init = unwrapExpr(decl.init as AstNodeLike | undefined);
        if (!id || !init) return false;
        if (init.type === "ObjectExpression") {
          if (id.type === "Identifier") {
            const targetVar = lookupVar(id);
            return targetVar ? inspectObjectLiteral(init, targetVar, "") : false;
          }
          if (id.type === "ObjectPattern") {
            const tempMap = new Map<string, BindingKind>();
            collectObjectLiteralMap(init, "", tempMap);
            return tempMap.size > 0 ? bindPattern(id, "root", decl, tempMap) : false;
          }
          return false;
        }
        if (init.type === "Identifier" && id.type === "ObjectPattern") {
          const initVar = lookupVar(init);
          const initMap = initVar ? objectProps.get(initVar) : undefined;
          if (initMap) {
            return bindPattern(id, "root", decl, initMap);
          }
        }
        if (isNonReflectCall(init)) {
          const classifiedCall = classifyExpr(init);
          if (classifiedCall?.kind === "modifier") {
            // Leave reporting to Program:exit so `const res = test.skip(...)` reports exactly once.
            return false;
          }
        }
        const classified = classifyExpr(init);
        if (!classified) {
          return init.type === "MemberExpression"
            ? propagateSubtreeAlias(id, init, decl)
            : false;
        }
        if (classified.kind === "modifier" && classified.isAlreadyModifierCall) {
          if (id.type === "Identifier") return addVarKind(lookupVar(id), "modifier");
          return false;
        }
        return bindPattern(id, classified.kind, decl);
      };

      const propagateAssignment = (assign: AstNodeLike): boolean => {
        const left = assign.left as AstNodeLike | undefined;
        const right = unwrapExpr(assign.right as AstNodeLike | undefined);
        if (!left || !right) return false;
        if (left.type === "MemberExpression") {
          const targetChain = resolveMemberChain(left);
          if (!targetChain || targetChain.members.length === 0) return false;
          const objVar = lookupVar(targetChain.root);
          if (!objVar) return false;
          const path = targetChain.members.join(".");
          if (right.type === "ObjectExpression") {
            return inspectObjectLiteral(right, objVar, path);
          }
          if (isNonReflectCall(right)) {
            const classifiedCall = classifyExpr(right);
            if (classifiedCall?.kind === "modifier") return false;
          }
          const classified = classifyExpr(right);
          if (!classified) return false;
          const changed = setObjectProp(objVar, path, classified.kind);
          if (classified.kind === "modifier" && !classified.isAlreadyModifierCall) {
            reportOnce(assign);
          }
          return changed;
        }
        if (right.type === "ObjectExpression") {
          if (left.type === "Identifier") {
            const targetVar = lookupVar(left);
            return targetVar ? inspectObjectLiteral(right, targetVar, "") : false;
          }
          if (left.type === "ObjectPattern") {
            const tempMap = new Map<string, BindingKind>();
            collectObjectLiteralMap(right, "", tempMap);
            return tempMap.size > 0 ? bindPattern(left, "root", assign, tempMap) : false;
          }
          return false;
        }
        if (isNonReflectCall(right)) {
          const classifiedCall = classifyExpr(right);
          if (classifiedCall?.kind === "modifier") {
            return false;
          }
        }
        const classified = classifyExpr(right);
        if (!classified) {
          return right.type === "MemberExpression"
            ? propagateSubtreeAlias(left, right, assign)
            : false;
        }
        if (classified.kind === "modifier" && classified.isAlreadyModifierCall) {
          if (left.type === "Identifier") return addVarKind(lookupVar(left), "modifier");
          return false;
        }
        return bindPattern(left, classified.kind, assign);
      };

      return {
        ImportDeclaration(node: AstNodeLike) {
          const source = (node.source as AstNodeLike | undefined)?.value;
          if (typeof source !== "string" || !TEST_RUNNER_MODULES.has(source)) return;
          for (const spec of asAstList(node.specifiers)) {
            const local = spec.local as AstNodeLike | undefined;
            if (!local) continue;
            const localVar = lookupVar(local);
            if (!localVar) continue;
            if (spec.type === "ImportNamespaceSpecifier") {
              namespaceVars.add(localVar);
              continue;
            }
            if (spec.type === "ImportSpecifier") {
              const imported = spec.imported as AstNodeLike | undefined;
              const importedName =
                imported?.type === "Identifier" && typeof imported.name === "string"
                  ? imported.name
                  : getStaticStringValue(imported);
              if (importedName !== null && TEST_ROOTS.has(importedName)) {
                rootVars.add(localVar);
              }
            }
          }
        },
        VariableDeclarator(node: AstNodeLike) {
          pendingDeclarators.push(node);
        },
        AssignmentExpression(node: AstNodeLike) {
          pendingAssignments.push(node);
        },
        CallExpression(node: AstNodeLike) {
          pendingCalls.push(node);
        },
        "Program:exit"() {
          // Fixed-point pass resolves forward, chained, and reverse alias/destructuring flows.
          let changed = true;
          while (changed) {
            changed = false;
            for (const decl of pendingDeclarators) {
              if (propagateDeclarator(decl)) changed = true;
            }
            for (const assign of pendingAssignments) {
              if (propagateAssignment(assign)) changed = true;
            }
          }

          for (const call of pendingCalls) {
            const parent = call.parent;
            if (parent?.type === "CallExpression" && parent.callee === call) {
              continue;
            }
            const target = unwrapCurriedCallee(call.callee as AstNodeLike | undefined);
            if (!target) continue;
            const classified = classifyExpr(target);
            if (classified?.kind === "modifier" && !classified.isAlreadyModifierCall) {
              reportOnce(call);
            }
          }
        },
      };
    },
  },

  "no-as-never": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow `as never` and `<never>x` type assertions in production code outside explicitly allowlisted third-party adapters and deferred sites.",
      },
      schema: [],
      messages: {
        noAsNever:
          "Avoid `as never` / `<never>` type assertions (and never convert them to `as unknown as`). Narrow the type properly or route through the typed adapter.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestFilePath(normalized) || isAsNeverAllowlisted(normalized)) {
        return {};
      }
      const checkNeverAssertion = (node: AstNodeLike): void => {
        const typeAnnotation = node.typeAnnotation as AstNodeLike | undefined;
        if (typeAnnotation?.type === "TSNeverKeyword") {
          context.report({ node, messageId: "noAsNever" });
        }
      };
      return {
        TSAsExpression: checkNeverAssertion,
        TSTypeAssertion: checkNeverAssertion,
      };
    },
  },

  "no-wrapped-double-cast": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow parenthesized `(x as unknown) as T` double casts using the shared code-health-report helper.",
      },
      schema: [],
      messages: {
        wrappedDoubleCast:
          "Avoid `(x as unknown) as T`: it erases type safety through an intermediate unknown assertion. Use an explicit type guard, schema parser, or typed adapter instead.",
      },
    },
    create(context: EslintRuleContext) {
      const checkCast = (node: AstNodeLike): void => {
        const tsNode = getTsNodeForEslintNode(context, node);
        if (!tsNode || (!ts.isAsExpression(tsNode) && !ts.isTypeAssertionExpression(tsNode))) return;
        if (isParenAsUnknownAsAssertion(tsNode)) {
          context.report({ node, messageId: "wrappedDoubleCast" });
        }
      };
      return {
        TSAsExpression: checkCast,
        TSTypeAssertion: checkCast,
      };
    },
  },

  "no-constant-true-type-predicate": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow type predicate functions (`x is T`) whose body unconditionally returns `true`, defeating TypeScript narrowing.",
      },
      schema: [],
      messages: {
        constantTruePredicate:
          "Type predicate unconditionally returns `true`, which bypasses runtime narrowing. Validate the value shape or remove the type predicate.",
      },
    },
    create(context: EslintRuleContext) {
      const checkFn = (node: AstNodeLike): void => {
        const returnType = node.returnType as AstNodeLike | undefined;
        const typeAnnotation = returnType?.typeAnnotation as AstNodeLike | undefined;
        if (!typeAnnotation || typeAnnotation.type !== "TSTypePredicate") return;
        if (typeAnnotation.asserts === true) return;
        if (bodyAlwaysReturnsTrue(node.body as AstNodeLike | undefined)) {
          context.report({ node, messageId: "constantTruePredicate" });
        }
      };
      return {
        FunctionDeclaration: checkFn,
        FunctionExpression: checkFn,
        ArrowFunctionExpression: checkFn,
      };
    },
  },
};
