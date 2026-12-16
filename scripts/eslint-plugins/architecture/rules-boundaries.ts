import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import {
  getContextFilename,
  isDeclaredPackageExportEntrypoint,
  isTestFilePath,
  normalizePath,
} from "./ast-utils.ts";

export const boundaryRules: Record<string, EslintRuleModule> = {
  "no-reexport-shim": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow pure re-export shim files outside legitimate package/subpath index entrypoints.",
      },
      schema: [],
      messages: {
        noReexportShim:
          "Pure re-export shim files are forbidden outside package entrypoints; import the canonical module directly.",
      },
    },
    create(context: EslintRuleContext) {
      const filename = getContextFilename(context);
      const normalized = normalizePath(filename);
      if (
        /(?:^|\/)index\.[cm]?tsx?$/.test(normalized) ||
        isTestFilePath(normalized) ||
        isDeclaredPackageExportEntrypoint(filename)
      ) {
        return {};
      }

      return {
        Program(node: AstNodeLike) {
          const body = node.body as AstNodeLike[] | undefined;
          if (!body || body.length === 0) return;

          let hasReexport = false;
          for (const stmt of body) {
            if (stmt.type === "ExportAllDeclaration") {
              hasReexport = true;
              continue;
            }
            if (stmt.type === "ExportNamedDeclaration" && stmt.source !== null) {
              hasReexport = true;
              continue;
            }
            if (stmt.type === "ImportDeclaration") {
              continue;
            }
            return;
          }

          if (hasReexport) {
            context.report({
              node,
              messageId: "noReexportShim",
            });
          }
        },
      };
    },
  },

  "no-runtime-in-types-file": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow declaring runtime helper functions in pure types/schema files under packages/core/src/types/** and apps/web/src/features/*/types.ts.",
      },
      schema: [],
      messages: {
        noRuntimeInTypes:
          'Do not declare runtime function "{{name}}" in pure types/schema module; move helpers into normalizers.ts, ids.ts, or a sibling runtime module.',
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (isTestFilePath(normalized)) return {};
      const isPureTypesFile =
        /(?:^|\/)packages\/core\/src\/types\/.*\.ts$/.test(normalized) ||
        /(?:^|\/)apps\/web\/src\/features\/[^/]+\/types\.ts$/.test(normalized);
      if (!isPureTypesFile) return {};

      return {
        FunctionDeclaration(node: AstNodeLike) {
          const id = node.id as AstNodeLike | undefined;
          const name = typeof id?.name === "string" ? id.name : "<anonymous>";
          context.report({ node, messageId: "noRuntimeInTypes", data: { name } });
        },
        VariableDeclarator(node: AstNodeLike) {
          const id = node.id as AstNodeLike | undefined;
          const init = node.init as AstNodeLike | undefined;
          if (!init) return;
          if (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression") {
            const name = id?.type === "Identifier" && typeof id.name === "string" ? id.name : "<anonymous>";
            context.report({ node, messageId: "noRuntimeInTypes", data: { name } });
          }
        },
      };
    },
  },

  "no-http-path-in-db": {
    meta: {
      type: "problem",
      docs: {
        description: "Disallow hardcoded /api/v1/ HTTP transport paths inside packages/db/src/**.",
      },
      schema: [],
      messages: {
        noHttpPathInDb:
          'Do not hardcode HTTP route "{{value}}" in @inkade/db; keep REST paths exclusively in apps/server and @inkade/sdk.',
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (!/(?:^|\/)packages\/db\/src\//.test(normalized) || isTestFilePath(normalized)) {
        return {};
      }
      const API_PATH_RE = /(?:^|https?:\/\/[^/]+)\/api\/v1\//;
      return {
        Literal(node: AstNodeLike) {
          if (typeof node.value === "string" && API_PATH_RE.test(node.value)) {
            context.report({ node, messageId: "noHttpPathInDb", data: { value: node.value.slice(0, 48) } });
          }
        },
        TemplateLiteral(node: AstNodeLike) {
          const quasis = (node.quasis as AstNodeLike[] | undefined) ?? [];
          for (const q of quasis) {
            const val = q.value as { cooked?: unknown; raw?: unknown } | undefined;
            let text = "";
            if (typeof val?.cooked === "string") {
              text = val.cooked;
            } else if (typeof val?.raw === "string") {
              text = val.raw;
            }
            if (API_PATH_RE.test(text)) {
              context.report({ node, messageId: "noHttpPathInDb", data: { value: text.slice(0, 48) } });
              return;
            }
          }
        },
      };
    },
  },

  "require-zod-route-params": {
    meta: {
      type: "problem",
      docs: {
        description:
          'Require zValidate("param", ...) middleware on all parameterized Hono routes under apps/server/src/routes/v1/**.',
      },
      schema: [],
      messages: {
        missingParamValidation:
          'Route "{{path}}" declares URL path parameter(s) without zValidate("param", ...); validate params with a typed *ParamSchema before the handler.',
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (!/(?:^|\/)apps\/server\/src\/routes\/v1\//.test(normalized) || isTestFilePath(normalized)) {
        return {};
      }
      const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete"]);
      const isZValidateParamCall = (arg: AstNodeLike): boolean => {
        if (arg.type !== "CallExpression") return false;
        const callee = arg.callee as AstNodeLike | undefined;
        if (callee?.type !== "Identifier" || callee.name !== "zValidate") return false;
        const innerArgs = (arg.arguments as AstNodeLike[] | undefined) ?? [];
        return innerArgs[0]?.type === "Literal" && innerArgs[0].value === "param";
      };

      return {
        CallExpression(node: AstNodeLike) {
          const callee = node.callee as AstNodeLike | undefined;
          const prop = callee?.property as AstNodeLike | undefined;
          if (
            callee?.type !== "MemberExpression" ||
            prop?.type !== "Identifier" ||
            typeof prop.name !== "string" ||
            !HTTP_METHODS.has(prop.name)
          ) {
            return;
          }
          const args = (node.arguments as AstNodeLike[] | undefined) ?? [];
          if (args.length < 2) return;
          const pathNode = args[0];
          if (pathNode?.type !== "Literal" || typeof pathNode.value !== "string") return;
          if (!/\/:[A-Za-z0-9_]+/.test(pathNode.value)) return;
          const hasParamValidator = args.slice(1).some(isZValidateParamCall);
          if (!hasParamValidator) {
            context.report({
              node: pathNode,
              messageId: "missingParamValidation",
              data: { path: pathNode.value },
            });
          }
        },
      };
    },
  },

  "no-direct-icon-library-import": {
    meta: {
      type: "problem",
      docs: {
        description:
          "Disallow importing raw third-party icon libraries outside packages/ui/src/icons/packs/** and apps/mobile/**.",
      },
      schema: [],
      messages: {
        directIconImport:
          'Direct icon library import "{{source}}" is forbidden outside packages/ui/src/icons/packs/**; import semantic icons from "@inkade/ui/icons" instead.',
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (
        /(?:^|\/)packages\/ui\/src\/icons\/packs\//.test(normalized) ||
        /(?:^|\/)apps\/mobile\//.test(normalized)
      ) {
        return {};
      }
      const FORBIDDEN_ICON_LIB_RE =
        /^(?:@solar-icons\/react|lucide-react|@phosphor-icons\/react|pixelarticons)(?:\/|$)/;

      return {
        ImportDeclaration(node: AstNodeLike) {
          const source = node.source as AstNodeLike | undefined;
          if (source?.type !== "Literal" || typeof source.value !== "string") return;
          if (FORBIDDEN_ICON_LIB_RE.test(source.value)) {
            context.report({
              node: source,
              messageId: "directIconImport",
              data: { source: source.value },
            });
          }
        },
      };
    },
  },
};
