import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import {
  getContextFilename,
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
  if (node.type === "AwaitExpression") {
    return !insideTry;
  }
  // Do not descend into nested functions
  if (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  ) {
    return false;
  }
  if (node.type === "TryStatement") {
    const guardedByCatch = Boolean(node.handler);
    if (hasUnguardedAwait(node.block as AstNodeLike | undefined, insideTry || guardedByCatch)) {
      return true;
    }
    const handler = node.handler as AstNodeLike | undefined;
    if (handler && hasUnguardedAwait(handler.body as AstNodeLike | undefined, insideTry)) {
      return true;
    }
    if (node.finalizer && hasUnguardedAwait(node.finalizer as AstNodeLike | undefined, insideTry)) {
      return true;
    }
    return false;
  }
  for (const key of Object.keys(node)) {
    if (key === "parent") continue;
    const val = node[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (item && typeof item === "object" && hasUnguardedAwait(item as AstNodeLike, insideTry)) {
          return true;
        }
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

export const hygieneRules: Record<string, EslintRuleModule> = {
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
      if (isTestFilePath(normalized)) {
        return {};
      }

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
          if (idNode?.type !== "Identifier" || typeof idNode.name !== "string" || !node.init) {
            return;
          }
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
};
