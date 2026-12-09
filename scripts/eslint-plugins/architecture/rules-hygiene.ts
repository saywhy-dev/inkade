import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import {
  getContextFilename,
  isTestFilePath,
  normalizePath,
  unwrapExpr,
} from "./ast-utils.ts";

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
        "TemplateLiteral",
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
          "Disallow inline .toISOString().slice(0, 10) or date .slice(0, 10) outside features/shell/dates.ts.",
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
      const DATE_IDENT_RE =
        /^(?:iso|date|day|timestamp|(?:iso|date|day|time|created|updated|start|started|end|ended|due|scheduled)(?:Date|Iso|Day|At|Timestamp|String|[A-Z0-9_].*)?|(?:[a-z][a-zA-Z0-9]*)(?:Date|Iso|Timestamp|At))$/;
      const resolveIdentName = (target: AstNodeLike): string | null => {
        if (target.type === "Identifier" && typeof target.name === "string") {
          return target.name;
        }
        const prop = target.property as AstNodeLike | undefined;
        if (target.type === "MemberExpression" && typeof prop?.name === "string") {
          return prop.name;
        }
        return null;
      };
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
          if (
            target.type === "CallExpression" &&
            (target.callee as AstNodeLike | undefined)?.type === "MemberExpression" &&
            ((target.callee as AstNodeLike).property as AstNodeLike | undefined)?.name === "toISOString"
          ) {
            context.report({ node, messageId: "noInlineIsoSlice" });
            return;
          }
          const identName = resolveIdentName(target);
          if (identName && DATE_IDENT_RE.test(identName)) {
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
};
