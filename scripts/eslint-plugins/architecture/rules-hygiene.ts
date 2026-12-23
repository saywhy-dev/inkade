import { isForbiddenMathRandom } from "../../lib/code-hygiene-guards.ts";
import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import {
  getContextFilename,
  getObjectPropertyName,
  getRepoRelativePath,
  getTsNodeForEslintNode,
  isTestFilePath,
  normalizePath,
  unwrapExpr,
} from "./ast-utils.ts";

function isOverFetchLimitProperty(node: AstNodeLike): boolean {
  if (getObjectPropertyName(node) !== "limit") return false;
  const val = unwrapExpr(node.value as AstNodeLike | undefined);
  if (!val) return false;
  if (val.type === "Literal" && typeof val.value === "number" && val.value >= 500) return true;
  if (val.type !== "CallExpression") return false;
  const callee = unwrapExpr(val.callee as AstNodeLike | undefined);
  const obj = callee?.object as AstNodeLike | undefined;
  const prop = callee?.property as AstNodeLike | undefined;
  if (callee?.type !== "MemberExpression" || callee.computed || obj?.name !== "Math" || prop?.name !== "max") {
    return false;
  }
  return ((val.arguments as readonly AstNodeLike[] | undefined) ?? []).some((raw) => {
    const arg = unwrapExpr(raw);
    return arg?.type === "Literal" && typeof arg.value === "number" && arg.value >= 100;
  });
}

function exprMentionsPaginationSize(node: AstNodeLike | null | undefined): boolean {
  const expr = unwrapExpr(node);
  if (!expr) return false;
  if (expr.type === "Identifier" && typeof expr.name === "string") {
    return /(?:limit|pageSize|page_size)/i.test(expr.name);
  }
  if (expr.type === "MemberExpression") {
    return exprMentionsPaginationSize(expr.property as AstNodeLike | undefined) || exprMentionsPaginationSize(expr.object as AstNodeLike | undefined);
  }
  if (expr.type === "BinaryExpression" || expr.type === "LogicalExpression") {
    return exprMentionsPaginationSize(expr.left as AstNodeLike | undefined) || exprMentionsPaginationSize(expr.right as AstNodeLike | undefined);
  }
  if (expr.type === "ConditionalExpression") {
    return exprMentionsPaginationSize(expr.consequent as AstNodeLike | undefined) || exprMentionsPaginationSize(expr.alternate as AstNodeLike | undefined);
  }
  if (expr.type === "CallExpression") {
    return ((expr.arguments as readonly AstNodeLike[] | undefined) ?? []).some((a) => exprMentionsPaginationSize(a));
  }
  return false;
}

function isPaginationSliceZeroCall(node: AstNodeLike): boolean {
  const callee = unwrapExpr(node.callee as AstNodeLike | undefined);
  const prop = callee?.property as AstNodeLike | undefined;
  if (callee?.type !== "MemberExpression" || callee.computed || prop?.type !== "Identifier" || prop.name !== "slice") {
    return false;
  }
  const args = (node.arguments as readonly AstNodeLike[] | undefined) ?? [];
  const startArg = args.length === 2 ? unwrapExpr(args[0]) : undefined;
  return startArg?.type === "Literal" && startArg.value === 0 && exprMentionsPaginationSize(args[1]);
}

function readLegacyPaginationAllowlist(context: EslintRuleContext): readonly string[] {
  const withOpts = context as EslintRuleContext & { readonly options?: readonly unknown[] };
  const first = withOpts.options?.[0];
  if (!first || typeof first !== "object" || Array.isArray(first)) return [];
  const rawList = (first as { readonly legacyAllowlist?: unknown }).legacyAllowlist;
  if (!Array.isArray(rawList)) return [];
  return rawList.filter((e): e is string => typeof e === "string" && e.length > 0).map((e) => normalizePath(e).replace(/^\.?\//, ""));
}

function getMemberPropertyName(node: AstNodeLike): string | null {
  if (node.type !== "MemberExpression") return null;
  const prop = unwrapExpr(node.property as AstNodeLike | undefined);
  if (!node.computed && prop?.type === "Identifier" && typeof prop.name === "string") {
    return prop.name;
  }
  if (node.computed && prop?.type === "Literal" && typeof prop.value === "string") {
    return prop.value;
  }
  return null;
}

const SEARCH_INDEX_NAME_PATTERN = /(?:searchIndex|ftsIndex|ftsSearch|^fts$)/i;

function isSearchIndexExpr(
  expr: AstNodeLike | null | undefined,
  aliasedIndexVars: ReadonlySet<string>,
): boolean {
  const target = unwrapExpr(expr);
  if (!target) return false;
  if (target.type === "Identifier" && typeof target.name === "string") {
    return aliasedIndexVars.has(target.name) || SEARCH_INDEX_NAME_PATTERN.test(target.name);
  }
  if (target.type === "MemberExpression") {
    const propName = getMemberPropertyName(target);
    return propName !== null && SEARCH_INDEX_NAME_PATTERN.test(propName);
  }
  return false;
}

function collectObjectDestructurePropertyIds(
  pattern: AstNodeLike | null | undefined,
  propName: string,
  out: Set<string>,
): void {
  if (!pattern || pattern.type !== "ObjectPattern") return;
  const props = (pattern.properties as readonly AstNodeLike[] | undefined) ?? [];
  for (const prop of props) {
    if (prop.type !== "Property" || getObjectPropertyName(prop) !== propName) continue;
    const val = prop.value as AstNodeLike | undefined;
    if (val?.type === "Identifier" && typeof val.name === "string") {
      out.add(val.name);
    }
  }
}

const MOBILE_SECURE_TOKEN_ALLOWLIST = [
  "/apps/mobile/src/api/mobile-client-factory.ts",
  "/apps/mobile/src/storage/credentials.ts",
  "/apps/mobile/src/api/useConnectForm.ts",
  "/apps/mobile/src/api/mobile-session-storage.ts",
  "/apps/mobile/src/api/mobile-session-transitions.ts",
  "/apps/mobile/src/api/mobile-session-adapter.ts",
  "/apps/mobile/src/api/mobile-session-lifecycle.ts",
  "/apps/mobile/src/shell/bootstrap-logic.ts",
] as const;

function isMobileSecureTokenAllowlisted(normalizedPath: string): boolean {
  return MOBILE_SECURE_TOKEN_ALLOWLIST.some(
    (suffix) => normalizedPath.endsWith(suffix) || normalizedPath === suffix.slice(1),
  );
}

function isNonTestAppSearchTarget(normalizedPath: string): boolean {
  if (!/(?:^|\/)apps\/(?:web\/src|mobile\/(?:src|app))\//.test(normalizedPath)) return false;
  if (isTestFilePath(normalizedPath)) return false;
  return !/(?:^|\/)(?:test-utils|__tests__|__mocks__)\//.test(normalizedPath);
}

function isNonTestMobileSrcTarget(normalizedPath: string): boolean {
  if (!/(?:^|\/)apps\/mobile\/src\//.test(normalizedPath)) return false;
  if (isTestFilePath(normalizedPath)) return false;
  return !/(?:^|\/)(?:test-utils|__tests__|__mocks__)\//.test(normalizedPath);
}

export const hygieneRules: Record<string, EslintRuleModule> = {
  "no-raw-sentinel-literals": {
    meta: {
      type: "problem",
      docs: {
        description:
          'Disallow magic UI sentinel strings ("__none__", "__all__", "__unassigned__", "__unspecified__") outside OptionalSelect/FilterSelect.',
      },
      schema: [],
      messages: {
        rawSentinel:
          'Do not duplicate magic sentinel string "{{value}}"; use OptionalSelect or FilterSelect from @inkade/ui/composites instead.',
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestFilePath(normalized) || normalized.endsWith("packages/ui/src/composites/optional-select.tsx")) {
        return {};
      }
      const SENTINELS = new Set(["__none__", "__all__", "__unassigned__", "__unspecified__"]);
      return {
        Literal(node: AstNodeLike) {
          if (typeof node.value === "string" && SENTINELS.has(node.value)) {
            context.report({ node, messageId: "rawSentinel", data: { value: node.value } });
          }
        },
        TemplateLiteral(node: AstNodeLike) {
          const exprs = (node.expressions as unknown[] | undefined) ?? [];
          if (exprs.length > 0) return;
          const quasis = (node.quasis as AstNodeLike[] | undefined) ?? [];
          const val = quasis.map((q) => ((q.value as { cooked?: string; raw?: string })?.cooked ?? "")).join("");
          if (SENTINELS.has(val)) {
            context.report({ node, messageId: "rawSentinel", data: { value: val } });
          }
        },
      };
    },
  },

  "no-raw-storage-or-undo": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow importing deleted lib/undo or directly accessing localStorage outside apps/web/src/lib/storage.ts and preferences-store.ts.",
      },
      schema: [],
      messages: {
        noLegacyUndo: "Do not import deleted lib/undo; use toastManager / UndoToast primitives from @inkade/ui or features/shell/notifier.ts.",
        noRawStorage: "Do not access localStorage directly; use typed helpers in apps/web/src/lib/storage.ts.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (
        !/(?:^|\/)apps\/web\/src\//.test(normalized) ||
        isTestFilePath(normalized) ||
        normalized.endsWith("/apps/web/src/lib/storage.ts") ||
        normalized.endsWith("/apps/web/src/features/shell/preferences-store.ts")
      ) {
        return {};
      }
      const STORAGE_METHODS = new Set(["getItem", "setItem", "removeItem", "clear"]);
      return {
        ImportDeclaration(node: AstNodeLike) {
          const src = (node.source as AstNodeLike | undefined)?.value;
          if (typeof src === "string" && /(?:^|\/)lib\/undo(?:\.ts)?$/.test(src)) {
            context.report({ node: node.source ?? node, messageId: "noLegacyUndo" });
          }
        },
        MemberExpression(node: AstNodeLike) {
          const prop = node.property as AstNodeLike | undefined;
          const obj = node.object as AstNodeLike | undefined;
          if (node.computed || prop?.type !== "Identifier" || typeof prop.name !== "string") return;
          if (!STORAGE_METHODS.has(prop.name)) return;
          const isDirectLocalStorage = obj?.type === "Identifier" && obj.name === "localStorage";
          const isWindowLocalStorage =
            obj?.type === "MemberExpression" &&
            (obj.object as AstNodeLike | undefined)?.type === "Identifier" &&
            ((obj.object as AstNodeLike).name === "window" || (obj.object as AstNodeLike).name === "globalThis") &&
            (obj.property as AstNodeLike | undefined)?.name === "localStorage";
          if (isDirectLocalStorage || isWindowLocalStorage) {
            context.report({ node, messageId: "noRawStorage" });
          }
        },
      };
    },
  },

  "no-inline-debounce-callback": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow unstable callbacks at React boundaries: inline arrow/function expressions passed to useDebounceCallback (usehooks-ts v3 memoizes on [func, delay, options]) and freshly created functions/objects inside useEffect/useLayoutEffect/useMemo/useCallback dependency arrays, which re-run the effect (or bridge handshake) on every render.",
      },
      schema: [],
      messages: {
        inlineDebounceCallback:
          "Wrap the callback passed to useDebounceCallback in useCallback (or pass a stable function reference); an inline function rebuilds the debounced callback on every render and resets timers/effects.",
        unstableEffectDependency:
          "Dependency {{dep}} in {{hook}} is re-created every render, so the effect/bridge re-enters on every commit. Hoist it (module constant), memoize it with useMemo/useCallback, or read it through a ref.",
      },
    },
    create(context: EslintRuleContext) {
      const HOOKS_WITH_DEPS = new Set(["useEffect", "useLayoutEffect", "useMemo", "useCallback", "useImperativeHandle"]);
      const UNSTABLE_DEP_TYPES = new Set([
        "ArrowFunctionExpression",
        "FunctionExpression",
        "ObjectExpression",
        "ArrayExpression",
        "NewExpression",
      ]);

      return {
        CallExpression(node: AstNodeLike) {
          const callee = unwrapExpr(node.callee as AstNodeLike | undefined);
          if (!callee || callee.type !== "Identifier" || typeof callee.name !== "string") {
            return;
          }
          if (callee.name === "useDebounceCallback") {
            const firstArg = unwrapExpr((node.arguments as readonly AstNodeLike[] | undefined)?.[0]);
            if (
              firstArg?.type === "ArrowFunctionExpression" ||
              firstArg?.type === "FunctionExpression"
            ) {
              context.report({ node: firstArg, messageId: "inlineDebounceCallback" });
            }
            return;
          }
          if (!HOOKS_WITH_DEPS.has(callee.name)) return;

          const args = (node.arguments as readonly AstNodeLike[] | undefined) ?? [];
          const depsArray = unwrapExpr(args[args.length - 1]);
          if (!depsArray || depsArray.type !== "ArrayExpression") return;
          for (const element of (depsArray.elements as readonly AstNodeLike[] | undefined) ?? []) {
            if (!element) continue;
            if (!UNSTABLE_DEP_TYPES.has(element.type)) continue;
            context.report({
              node: element,
              messageId: "unstableEffectDependency",
              data: { dep: element.type, hook: callee.name },
            });
          }
        },
      };
    },
  },

  "no-inline-iso-slice": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow inline .toISOString().slice(0, 10) UTC date truncation outside features/shell/dates.ts.",
      },
      schema: [],
      messages: {
        noInlineIsoSlice:
          "Do not slice ISO dates inline with .slice(0, 10); use formatLocalIsoDate/todayLocalDateString from @inkade/core or formatTimestamp from features/shell/dates.ts.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (
        (!/(?:^|\/)apps\/web\/src\//.test(normalized) &&
          !/(?:^|\/)apps\/clipper\/src\//.test(normalized) &&
          !/(?:^|\/)apps\/mobile\/(?:app|src)\//.test(normalized)) ||
        isTestFilePath(normalized) ||
        normalized.endsWith("/apps/web/src/features/shell/dates.ts")
      ) {
        return {};
      }
      const isSliceTen = (callNode: AstNodeLike): AstNodeLike | null => {
        const callee = callNode.callee as AstNodeLike | undefined;
        const prop = callee?.property as AstNodeLike | undefined;
        if (callee?.type !== "MemberExpression" || prop?.type !== "Identifier" || prop.name !== "slice") return null;
        const args = (callNode.arguments as AstNodeLike[] | undefined) ?? [];
        if (args.length !== 2 || args[0]?.type !== "Literal" || args[0].value !== 0 || args[1]?.type !== "Literal" || args[1].value !== 10) {
          return null;
        }
        return (callee.object as AstNodeLike | undefined) ?? null;
      };
      return {
        CallExpression(node: AstNodeLike) {
          const target = unwrapExpr(isSliceTen(node));
          if (!target) return;
          const callee = target.callee as AstNodeLike | undefined;
          if (
            target.type === "CallExpression" &&
            callee?.type === "MemberExpression" &&
            (callee.property as AstNodeLike | undefined)?.name === "toISOString"
          ) {
            context.report({ node, messageId: "noInlineIsoSlice" });
          }
        },
      };
    },
  },

  "no-raw-clipper-keys": {
    meta: {
      type: "problem",
      docs: {
        description: 'Disallow hardcoded "inkade:clipper:*" storage key literals outside apps/clipper/src/shared/storage/area.ts.',
      },
      schema: [],
      messages: {
        rawClipperKey:
          'Do not hardcode "inkade:clipper:*" storage keys; define and import them from apps/clipper/src/shared/storage/area.ts.',
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (
        !/(?:^|\/)apps\/clipper\/src\//.test(normalized) ||
        isTestFilePath(normalized) ||
        normalized.endsWith("/apps/clipper/src/shared/storage/area.ts")
      ) {
        return {};
      }
      const KEY_PREFIX = "inkade:clipper:";
      return {
        Literal(node: AstNodeLike) {
          if (typeof node.value === "string" && node.value.startsWith(KEY_PREFIX)) {
            context.report({ node, messageId: "rawClipperKey" });
          }
        },
        TemplateLiteral(node: AstNodeLike) {
          const quasis = (node.quasis as AstNodeLike[] | undefined) ?? [];
          const first = ((quasis[0]?.value as { cooked?: string; raw?: string })?.cooked ?? "");
          if (first.startsWith(KEY_PREFIX)) {
            context.report({ node, messageId: "rawClipperKey" });
          }
        },
      };
    },
  },

  "no-memory-pagination": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow over-fetching (limit >= 500 or Math.max(>= 100, ...)) combined with in-memory .slice(0, limit/pageSize) pagination inside server services.",
      },
      schema: [
        {
          type: "object",
          properties: { legacyAllowlist: { type: "array", items: { type: "string" } } },
          additionalProperties: false,
        },
      ],
      messages: {
        memoryPagination:
          "Do not over-fetch (limit >= 500 or Math.max(>= 100, ...)) and paginate in memory with .slice(0, limit/pageSize); push filtering and cursor/SQL pagination into @inkade/db.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (!/(?:^|\/)apps\/server\/src\/services\/.*\.ts$/.test(normalized) || isTestFilePath(normalized)) return {};
      const allowlist = readLegacyPaginationAllowlist(context);
      if (allowlist.some((entry) => normalized === entry || normalized.endsWith(`/${entry}`))) return {};
      const stack: Array<{ overFetchCount: number; readonly sliceNodes: AstNodeLike[] }> = [];
      const enter = (): void => { stack.push({ overFetchCount: 0, sliceNodes: [] }); };
      const exit = (): void => {
        const frame = stack.pop();
        if (!frame || frame.overFetchCount === 0) return;
        for (const sliceNode of frame.sliceNodes) context.report({ node: sliceNode, messageId: "memoryPagination" });
      };
      return {
        FunctionDeclaration: enter,
        "FunctionDeclaration:exit": exit,
        FunctionExpression: enter,
        "FunctionExpression:exit": exit,
        ArrowFunctionExpression: enter,
        "ArrowFunctionExpression:exit": exit,
        Property(node: AstNodeLike) {
          const frame = stack[stack.length - 1];
          if (frame && isOverFetchLimitProperty(node)) frame.overFetchCount += 1;
        },
        CallExpression(node: AstNodeLike) {
          const frame = stack[stack.length - 1];
          if (frame && isPaginationSliceZeroCall(node)) frame.sliceNodes.push(node);
        },
      };
    },
  },

  "no-app-n-plus-one-search": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow calling searchIndex.search() in apps/web or apps/mobile non-test code; use single-SQL searchIndex.searchEnriched() or @inkade/client-runtime useInstantHybridSearch.",
      },
      schema: [],
      messages: {
        nPlusOneSearch:
          "Do not call searchIndex.search() in app code (triggers N+1 replicaStore.getEntity lookups). Use single-SQL searchIndex.searchEnriched() or @inkade/client-runtime useInstantHybridSearch instead.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (!isNonTestAppSearchTarget(normalized)) return {};
      const aliasedIndexVars = new Set<string>();
      const aliasedSearchFns = new Set<string>();
      return {
        VariableDeclarator(node: AstNodeLike) {
          const init = unwrapExpr(node.init as AstNodeLike | undefined);
          const id = node.id as AstNodeLike | undefined;
          if (!init || !id) return;
          if (id.type === "Identifier" && typeof id.name === "string" && isSearchIndexExpr(init, aliasedIndexVars)) {
            aliasedIndexVars.add(id.name);
            return;
          }
          if (id.type === "ObjectPattern") {
            collectObjectDestructurePropertyIds(id, "searchIndex", aliasedIndexVars);
            collectObjectDestructurePropertyIds(id, "ftsIndex", aliasedIndexVars);
            if (isSearchIndexExpr(init, aliasedIndexVars)) {
              collectObjectDestructurePropertyIds(id, "search", aliasedSearchFns);
            }
          }
        },
        CallExpression(node: AstNodeLike) {
          const callee = unwrapExpr(node.callee as AstNodeLike | undefined);
          if (!callee) return;
          if (
            callee.type === "MemberExpression" &&
            getMemberPropertyName(callee) === "search" &&
            isSearchIndexExpr(callee.object as AstNodeLike | undefined, aliasedIndexVars)
          ) {
            context.report({ node, messageId: "nPlusOneSearch" });
            return;
          }
          if (
            callee.type === "Identifier" &&
            typeof callee.name === "string" &&
            aliasedSearchFns.has(callee.name)
          ) {
            context.report({ node, messageId: "nPlusOneSearch" });
          }
        },
      };
    },
  },

  "no-mobile-hot-path-secure-token": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow calling getSecureToken() or loadCredentials() directly in apps/mobile/src/** hot paths outside credential management, session lifecycle, and client factory modules.",
      },
      schema: [],
      messages: {
        hotPathSecureToken:
          "Do not call getSecureToken() or loadCredentials() directly on mobile request hot paths (bypasses the in-memory token cache and hits Keychain). Consume the cached client factory / injected options.getSecureToken() instead.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (!isNonTestMobileSrcTarget(normalized) || isMobileSecureTokenAllowlisted(normalized)) {
        return {};
      }
      const isHttpTransport =
        normalized.endsWith("/apps/mobile/src/api/mobile-http-transport.ts") ||
        normalized === "apps/mobile/src/api/mobile-http-transport.ts";
      return {
        CallExpression(node: AstNodeLike) {
          const callee = unwrapExpr(node.callee as AstNodeLike | undefined);
          if (!callee) return;
          if (
            callee.type === "Identifier" &&
            (callee.name === "getSecureToken" || callee.name === "loadCredentials")
          ) {
            context.report({ node, messageId: "hotPathSecureToken" });
            return;
          }
          if (callee.type === "MemberExpression") {
            const propName = getMemberPropertyName(callee);
            if (propName !== "getSecureToken" && propName !== "loadCredentials") return;
            const receiver = unwrapExpr(callee.object as AstNodeLike | undefined);
            if (isHttpTransport && propName === "getSecureToken" && receiver?.type === "Identifier" && receiver.name === "options") {
              return;
            }
            context.report({ node, messageId: "hotPathSecureToken" });
          }
        },
      };
    },
  },

  "no-router-react-lazy": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow React.lazy, lazy(), or lazyNamed() in apps/web/src/router* so TanStack Router defaultPreload='intent' can preload route chunks via lazyRouteComponent or .lazy().",
      },
      schema: [],
      messages: {
        routerReactLazy:
          "Do not use React.lazy, lazy(), or lazyNamed() in Web router definitions (breaks TanStack Router intent preloading). Use lazyRouteComponent(...) or route.lazy(...) from @tanstack/react-router instead.",
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestFilePath(normalized)) {
        return {};
      }
      const isRouterTarget =
        normalized === "apps/web/src/router.tsx" ||
        normalized.endsWith("/apps/web/src/router.tsx") ||
        normalized.startsWith("apps/web/src/router/") ||
        normalized.includes("/apps/web/src/router/");
      const isLazyNamedModule =
        normalized === "apps/web/src/router/lazy-named.ts" ||
        normalized.endsWith("/apps/web/src/router/lazy-named.ts");
      if (!isRouterTarget || isLazyNamedModule) {
        return {};
      }

      return {
        ImportDeclaration(node: AstNodeLike) {
          const source = unwrapExpr(node.source as AstNodeLike | undefined);
          const sourceVal = source?.type === "Literal" && typeof source.value === "string" ? source.value : "";
          const specifiers = (node.specifiers as readonly AstNodeLike[] | undefined) ?? [];
          for (const spec of specifiers) {
            if (spec.type !== "ImportSpecifier") continue;
            const imported = spec.imported as AstNodeLike | undefined;
            const importedName = imported?.type === "Identifier" && typeof imported.name === "string" ? imported.name : "";
            if (importedName === "lazyNamed" || (importedName === "lazy" && sourceVal === "react")) {
              context.report({ node: spec, messageId: "routerReactLazy" });
            }
          }
        },
        CallExpression(node: AstNodeLike) {
          const callee = unwrapExpr(node.callee as AstNodeLike | undefined);
          if (!callee) return;
          if (callee.type === "Identifier" && (callee.name === "lazy" || callee.name === "lazyNamed")) {
            context.report({ node, messageId: "routerReactLazy" });
            return;
          }
          if (callee.type === "MemberExpression") {
            const propName = getMemberPropertyName(callee);
            if (propName !== "lazy") return;
            const receiver = unwrapExpr(callee.object as AstNodeLike | undefined);
            if (receiver?.type === "Identifier" && receiver.name === "React") {
              context.report({ node, messageId: "routerReactLazy" });
            }
          }
        },
      };
    },
  },

  "no-math-random-id": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow Math.random() outside the locked MATH_RANDOM_ALLOWLIST by delegating to the shared isForbiddenMathRandom helper.",
      },
      schema: [],
      messages: {
        mathRandomId:
          "Do not use Math.random() for IDs or security-sensitive values. Use crypto.randomUUID()/getRandomValues() or a typed domain ID generator; only the locked jitter/contract allowlist is exempt.",
      },
    },
    create(context: EslintRuleContext) {
      const relPath = getRepoRelativePath(context);
      return {
        MemberExpression(node: AstNodeLike) {
          const tsNode = getTsNodeForEslintNode(context, node);
          if (tsNode && isForbiddenMathRandom(relPath, tsNode)) {
            context.report({ node, messageId: "mathRandomId" });
          }
        },
      };
    },
  },
};
