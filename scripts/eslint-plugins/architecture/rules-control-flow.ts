import * as ts from "typescript";
import { isFunctionBoundary } from "../../lib/catch-logging-audit.ts";
import { FUNCTION_LINE_SOFT_WALL, measureFunctionSpan } from "../../lib/code-health-report.ts";
import { classifyWorkaroundTernary } from "../../lib/code-smell-metrics.ts";
import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import {
  getContextFilename,
  getContextSourceCode,
  getTsNodeForEslintNode,
  isTestFilePath,
  normalizePath,
  unwrapExpr,
} from "./ast-utils.ts";

function inspectVoidChain(expr: AstNodeLike | null | undefined): {
  readonly sawCatch: boolean;
  readonly sawThen: boolean;
  readonly sawMutateAsync: boolean;
} {
  let curr = unwrapExpr(expr);
  let sawCatch = false;
  let sawThen = false;
  let sawMutateAsync = false;
  while (curr) {
    const callee = curr.callee as AstNodeLike | undefined;
    const prop = callee?.property as AstNodeLike | undefined;
    if (
      curr.type === "CallExpression" &&
      callee?.type === "MemberExpression" &&
      prop?.type === "Identifier" &&
      typeof prop.name === "string"
    ) {
      const name = prop.name;
      if (name === "catch") {
        sawCatch = true;
      } else if (name === "then") {
        sawThen = true;
        const args = curr.arguments as unknown[] | undefined;
        if ((args?.length ?? 0) >= 2) {
          sawCatch = true;
        }
      } else if (name === "mutateAsync") {
        sawMutateAsync = true;
      }
      curr = unwrapExpr(callee.object as AstNodeLike | undefined);
      continue;
    }
    break;
  }
  return { sawCatch, sawThen, sawMutateAsync };
}

function hasUnguardedAwait(node: AstNodeLike | null | undefined, insideTry = false): boolean {
  if (!node || typeof node !== "object") return false;
  if (node.type === "AwaitExpression") return !insideTry;
  if (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  ) {
    return false;
  }
  if (node.type === "TryStatement") {
    const guardedByCatch = Boolean(node.handler);
    if (hasUnguardedAwait(node.block as AstNodeLike | undefined, insideTry || guardedByCatch)) return true;
    const handler = node.handler as AstNodeLike | undefined;
    if (handler && hasUnguardedAwait(handler.body as AstNodeLike | undefined, insideTry)) return true;
    if (node.finalizer && hasUnguardedAwait(node.finalizer as AstNodeLike | undefined, insideTry)) return true;
    return false;
  }
  for (const key of Object.keys(node)) {
    if (key === "parent") continue;
    const val = node[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (item && typeof item === "object" && hasUnguardedAwait(item as AstNodeLike, insideTry)) return true;
      }
    } else if (val && typeof val === "object" && typeof (val as AstNodeLike).type === "string") {
      if (hasUnguardedAwait(val as AstNodeLike, insideTry)) return true;
    }
  }
  return false;
}

function isInsideJsxEventAttribute(node: AstNodeLike): boolean {
  let curr = node.parent ?? null;
  while (curr) {
    const nameNode = curr.name as AstNodeLike | undefined;
    if (
      curr.type === "JSXAttribute" &&
      nameNode?.type === "JSXIdentifier" &&
      typeof nameNode.name === "string" &&
      /^on[A-Z]/.test(nameNode.name)
    ) {
      return true;
    }
    curr = curr.parent ?? null;
  }
  return false;
}

export const controlFlowRules: Record<string, EslintRuleModule> = {
  "no-unhandled-mutate-async": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow `void ...mutateAsync(...)`, `void ...then(...)` without `.catch(...)`, and JSX event handlers calling `void asyncFn()` whose body has unguarded `await` expressions.",
      },
      schema: [],
      messages: {
        unhandledMutateAsync:
          "Do not discard a `.mutateAsync(...)` promise with `void` without `.catch(...)`; use `.mutate(...)` for fire-and-forget mutations or attach `.catch(...)`.",
        unhandledVoidThen:
          "Do not discard a `void ...then(...)` chain without `.catch(...)` or a rejection handler, which leaks unhandledrejection/pageerror on failure.",
        unhandledVoidAsyncHandler:
          "Do not call `void {{name}}(...)` from a JSX handler when `{{name}}` is an async function with unguarded `await`; wrap its body in try/catch or attach `.catch(...)`.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestFilePath(normalized)) return {};

      const unguardedAsyncFnNames = new Set<string>();
      const pendingVoidIdentCalls: Array<{ readonly node: AstNodeLike; readonly name: string }> = [];

      const recordAsyncFnIfUnguarded = (name: string | null, fnNode: AstNodeLike | undefined) => {
        if (!name || !fnNode?.async || !fnNode.body) return;
        if (hasUnguardedAwait(fnNode.body as AstNodeLike, false)) {
          unguardedAsyncFnNames.add(name);
        }
      };

      return {
        FunctionDeclaration(node: AstNodeLike) {
          const idNode = node.id as AstNodeLike | undefined;
          if (idNode?.type === "Identifier" && typeof idNode.name === "string") {
            recordAsyncFnIfUnguarded(idNode.name, node);
          }
        },
        VariableDeclarator(node: AstNodeLike) {
          const idNode = node.id as AstNodeLike | undefined;
          if (idNode?.type !== "Identifier" || typeof idNode.name !== "string" || !node.init) return;
          let init = unwrapExpr(node.init as AstNodeLike);
          const initCallee = init?.callee as AstNodeLike | undefined;
          const initArgs = init?.arguments as AstNodeLike[] | undefined;
          if (
            init?.type === "CallExpression" &&
            initCallee?.type === "Identifier" &&
            initCallee.name === "useCallback" &&
            initArgs?.[0]
          ) {
            init = unwrapExpr(initArgs[0]);
          }
          if (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression") {
            recordAsyncFnIfUnguarded(idNode.name, init);
          }
        },
        UnaryExpression(node: AstNodeLike) {
          if (node.operator !== "void") return;
          const argExpr = node.argument as AstNodeLike | undefined;
          const { sawCatch, sawThen, sawMutateAsync } = inspectVoidChain(argExpr);
          if (sawMutateAsync && !sawCatch) {
            context.report({ node, messageId: "unhandledMutateAsync" });
            return;
          }
          if (sawThen && !sawCatch) {
            context.report({ node, messageId: "unhandledVoidThen" });
            return;
          }
          const arg = unwrapExpr(argExpr);
          const callee = arg?.callee as AstNodeLike | undefined;
          if (
            !sawCatch &&
            arg?.type === "CallExpression" &&
            callee?.type === "Identifier" &&
            typeof callee.name === "string" &&
            isInsideJsxEventAttribute(node)
          ) {
            pendingVoidIdentCalls.push({ node, name: callee.name });
          }
        },
        "Program:exit"() {
          for (const entry of pendingVoidIdentCalls) {
            if (unguardedAsyncFnNames.has(entry.name)) {
              context.report({
                node: entry.node,
                messageId: "unhandledVoidAsyncHandler",
                data: { name: entry.name },
              });
            }
          }
        },
      };
    },
  },

  "no-silent-catch": {
    meta: {
      type: "problem",
      docs: {
        description: "Disallow empty catch {} and .catch(() => {}) blocks without explanatory comments.",
      },
      schema: [],
      messages: {
        silentCatch:
          "Empty catch handler without explanation or error handling is forbidden; report the error or add a brief /* reason */ comment inside the catch block.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestFilePath(normalized)) return {};
      const sourceCode = getContextSourceCode(context);
      const hasBodyComment = (blockNode: AstNodeLike): boolean =>
        (sourceCode?.getCommentsInside?.(blockNode)?.length ?? 0) > 0;

      return {
        CatchClause(node: AstNodeLike) {
          const body = node.body as AstNodeLike | undefined;
          const stmts = (body?.body as unknown[] | undefined) ?? [];
          if (body && stmts.length === 0 && !hasBodyComment(body)) {
            context.report({ node, messageId: "silentCatch" });
          }
        },
        CallExpression(node: AstNodeLike) {
          const callee = node.callee as AstNodeLike | undefined;
          const prop = callee?.property as AstNodeLike | undefined;
          if (callee?.type !== "MemberExpression" || prop?.type !== "Identifier" || prop.name !== "catch") return;
          const fn = (node.arguments as AstNodeLike[] | undefined)?.[0];
          if (!fn || (fn.type !== "ArrowFunctionExpression" && fn.type !== "FunctionExpression")) return;
          const body = fn.body as AstNodeLike | undefined;
          if (body?.type === "BlockStatement" && ((body.body as unknown[] | undefined)?.length ?? 0) === 0 && !hasBodyComment(body)) {
            context.report({ node, messageId: "silentCatch" });
          }
        },
      };
    },
  },

  "no-ternary-fallback-evasion": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow workaround ternary fallbacks (x ? x : empty / typeof-string ternaries) classified by the shared classifyWorkaroundTernary SSOT helper.",
      },
      schema: [],
      messages: {
        workaroundTernary:
          "Workaround ternary fallback ({{kind}}) detected. Replace it with an explicit nullish/existence check, an early return, or a typed helper instead of duplicating the tested value with an empty fallback.",
      },
    },
    create(context: EslintRuleContext) {
      return {
        ConditionalExpression(node: AstNodeLike) {
          const tsNode = getTsNodeForEslintNode(context, node);
          if (!tsNode || !ts.isConditionalExpression(tsNode)) return;
          const kind = classifyWorkaroundTernary(tsNode, tsNode.getSourceFile());
          if (kind) {
            context.report({ node, messageId: "workaroundTernary", data: { kind } });
          }
        },
      };
    },
  },

  "max-function-span-250": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow functions spanning more than 250 lines using the shared measureFunctionSpan SSOT helper (same measurement as oversizedFunctions250).",
      },
      schema: [],
      messages: {
        functionTooLong:
          "Function spans {{span}} lines (L{{start}}-L{{end}}) and exceeds the 250-line soft wall. Extract cohesive helpers so the function fits within 250 lines.",
      },
    },
    create(context: EslintRuleContext) {
      const checkedTsNodes = new Set<ts.Node>();
      const checkFunction = (node: AstNodeLike): void => {
        const tsNode = getTsNodeForEslintNode(context, node);
        if (!tsNode || checkedTsNodes.has(tsNode) || !isFunctionBoundary(tsNode)) return;
        checkedTsNodes.add(tsNode);
        const span = measureFunctionSpan(tsNode, tsNode.getSourceFile());
        if (span.span > FUNCTION_LINE_SOFT_WALL) {
          context.report({
            node,
            messageId: "functionTooLong",
            data: {
              span: String(span.span),
              start: String(span.startLine),
              end: String(span.endLine),
            },
          });
        }
      };
      return {
        FunctionDeclaration: checkFunction,
        FunctionExpression: checkFunction,
        ArrowFunctionExpression: checkFunction,
      };
    },
  },

  "no-deep-ternary": {
    meta: {
      type: "suggestion",
      docs: {
        description: "Disallow deeply nested conditional expressions (depth >= 4); extract lookup tables or early returns.",
      },
      schema: [],
      messages: {
        deepTernary:
          "Avoid deeply nested conditional expression (depth {{depth}} >= 4); extract a lookup table or helper function with early returns.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestFilePath(normalized)) return {};
      const measureDepth = (expr: AstNodeLike | null | undefined): number => {
        if (!expr || expr.type !== "ConditionalExpression") return 0;
        return 1 + Math.max(
          measureDepth(expr.consequent as AstNodeLike | undefined),
          measureDepth(expr.alternate as AstNodeLike | undefined),
        );
      };
      return {
        ConditionalExpression(node: AstNodeLike) {
          if (node.parent?.type === "ConditionalExpression") return;
          const depth = measureDepth(node);
          if (depth >= 4) {
            context.report({ node, messageId: "deepTernary", data: { depth: String(depth) } });
          }
        },
      };
    },
  },
};
