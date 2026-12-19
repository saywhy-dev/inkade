import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import {
  getContextFilename,
  getContextSourceCode,
  isDeclaredPackageExportEntrypoint,
  isTestFilePath,
  normalizePath,
  unwrapExpr,
} from "./ast-utils.ts";

const RULE_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ALLOWLISTED_ICON_PATH_RE = /^(?:packages\/ui\/src\/icons\/packs\/|apps\/mobile\/)/;

function toRepoRelativePath(context: EslintRuleContext, filename: string): string {
  if (!filename || filename === "<input>") return filename;
  const cwd = (context as { readonly cwd?: string }).cwd;
  let candidate = filename;
  if (!path.isAbsolute(filename)) {
    candidate = cwd
      ? path.resolve(cwd, filename)
      : path.posix.normalize(normalizePath(filename).replace(/^\.\//, ""));
  }
  if (!path.isAbsolute(candidate)) return candidate;
  const relFromRepo = normalizePath(path.relative(RULE_REPO_ROOT, candidate));
  if (!relFromRepo.startsWith("../") && relFromRepo !== "..") {
    return relFromRepo;
  }
  if (cwd) {
    const relFromCwd = normalizePath(path.relative(cwd, candidate));
    if (!relFromCwd.startsWith("../") && relFromCwd !== "..") {
      return relFromCwd;
    }
  }
  return relFromRepo;
}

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
          'Require zValidate("param", ...) or validateContractParam(...) middleware on all parameterized Hono routes under apps/server/src/routes/api-v1.ts and apps/server/src/routes/v1/**.',
      },
      schema: [],
      messages: {
        missingParamValidation:
          'Route "{{path}}" declares or reads URL path parameter(s) without zValidate("param", ...) or validateContractParam(...); validate params with a typed *ParamSchema before the handler.',
      },
    },
    create(context: EslintRuleContext) {
      const normalized = normalizePath(getContextFilename(context));
      if (
        !/(?:^|\/)apps\/server\/src\/routes\/(?:v1\/.*|api-v1)\.[cm]?tsx?$/.test(normalized) ||
        isTestFilePath(normalized)
      ) {
        return {};
      }
      const sourceCode = getContextSourceCode(context);
      const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete"]);
      const endpointPathByName = new Map<string, string>();

      const isObjectNode = (value: unknown): value is AstNodeLike =>
        typeof value === "object" &&
        value !== null &&
        typeof (value as { type?: unknown }).type === "string";

      const getPropertyName = (prop: AstNodeLike): string | null => {
        if (prop.type !== "Property" || prop.computed) return null;
        const key = prop.key as AstNodeLike | undefined;
        if (key?.type === "Identifier" && typeof key.name === "string") return key.name;
        if (key?.type === "Literal" && typeof key.value === "string") return key.value;
        return null;
      };

      const getObjectPathProperty = (expr: AstNodeLike | null | undefined): string | null => {
        const unwrapped = unwrapExpr(expr);
        if (unwrapped?.type !== "ObjectExpression") return null;
        const properties = (unwrapped.properties as readonly AstNodeLike[] | undefined) ?? [];
        for (const prop of properties) {
          if (getPropertyName(prop) !== "path") continue;
          if (prop.type !== "Property") continue;
          const value = unwrapExpr(prop.value as AstNodeLike | undefined);
          if (value?.type === "Literal" && typeof value.value === "string") {
            return value.value;
          }
        }
        return null;
      };

      const collectSameFileEndpointPaths = (program: AstNodeLike): void => {
        const body = (program.body as readonly AstNodeLike[] | undefined) ?? [];
        for (const stmt of body) {
          if (stmt.type !== "VariableDeclaration") continue;
          const declarations = (stmt.declarations as readonly AstNodeLike[] | undefined) ?? [];
          for (const declaration of declarations) {
            const id = declaration.id as AstNodeLike | undefined;
            if (id?.type !== "Identifier" || typeof id.name !== "string") continue;
            const init = unwrapExpr(declaration.init as AstNodeLike | undefined);
            let pathValue: string | null = null;
            if (init?.type === "ObjectExpression") {
              pathValue = getObjectPathProperty(init);
            } else if (init?.type === "CallExpression") {
              const args = (init.arguments as readonly AstNodeLike[] | undefined) ?? [];
              for (const arg of args) {
                const fromObject = getObjectPathProperty(arg);
                if (fromObject) {
                  pathValue = fromObject;
                  break;
                }
                const unwrappedArg = unwrapExpr(arg);
                if (
                  unwrappedArg?.type === "Literal" &&
                  typeof unwrappedArg.value === "string" &&
                  unwrappedArg.value.includes("/")
                ) {
                  pathValue = unwrappedArg.value;
                  break;
                }
              }
            }
            if (pathValue) endpointPathByName.set(id.name, pathValue);
          }
        }
      };

      const isParamValidatorCall = (arg: AstNodeLike): boolean => {
        const call = unwrapExpr(arg);
        if (call?.type !== "CallExpression") return false;
        const callee = unwrapExpr(call.callee as AstNodeLike | undefined);
        if (callee?.type === "Identifier" && typeof callee.name === "string") {
          if (callee.name === "validateContractParam") return true;
          if (callee.name !== "zValidate") return false;
          const innerArgs = (call.arguments as AstNodeLike[] | undefined) ?? [];
          const first = unwrapExpr(innerArgs[0]);
          return first?.type === "Literal" && first.value === "param";
        }
        if (callee?.type === "MemberExpression" && !callee.computed) {
          const prop = callee.property as AstNodeLike | undefined;
          return prop?.type === "Identifier" && prop.name === "validateContractParam";
        }
        return false;
      };

      const isV1SubpathCall = (node: AstNodeLike | null | undefined): node is AstNodeLike => {
        const unwrapped = unwrapExpr(node);
        if (unwrapped?.type !== "CallExpression") return false;
        const callee = unwrapExpr(unwrapped.callee as AstNodeLike | undefined);
        if (callee?.type === "Identifier" && callee.name === "v1Subpath") return true;
        if (callee?.type === "MemberExpression" && !callee.computed) {
          const prop = callee.property as AstNodeLike | undefined;
          return prop?.type === "Identifier" && prop.name === "v1Subpath";
        }
        return false;
      };

      const getV1SubpathEndpointPath = (call: AstNodeLike): string | null => {
        const args = (call.arguments as readonly AstNodeLike[] | undefined) ?? [];
        const first = unwrapExpr(args[0]);
        if (first?.type === "Identifier" && typeof first.name === "string") {
          return endpointPathByName.get(first.name) ?? null;
        }
        if (first?.type === "Literal" && typeof first.value === "string") return first.value;
        return null;
      };

      const containsDirectParamAccess = (root: AstNodeLike | null | undefined): boolean => {
        if (!root) return false;
        if (root.type === "CallExpression") {
          const callee = unwrapExpr(root.callee as AstNodeLike | undefined);
          if (callee?.type === "MemberExpression" && !callee.computed) {
            const prop = callee.property as AstNodeLike | undefined;
            if (prop?.type === "Identifier" && typeof prop.name === "string") {
              if (prop.name === "param") {
                const receiver = unwrapExpr(callee.object as AstNodeLike | undefined);
                const receiverProp = receiver?.property as AstNodeLike | undefined;
                if (
                  receiver?.type === "MemberExpression" &&
                  !receiver.computed &&
                  receiverProp?.type === "Identifier" &&
                  receiverProp.name === "req"
                ) {
                  return true;
                }
                if (receiver?.type === "Identifier" && receiver.name === "req") return true;
              }
              if (prop.name === "valid") {
                const args = (root.arguments as readonly AstNodeLike[] | undefined) ?? [];
                const first = unwrapExpr(args[0]);
                if (first?.type === "Literal" && first.value === "param") return true;
              }
            }
          }
        }
        for (const key of Object.keys(root)) {
          if (key === "parent") continue;
          const value = root[key];
          if (Array.isArray(value)) {
            for (const item of value) {
              if (isObjectNode(item) && containsDirectParamAccess(item)) return true;
            }
          } else if (isObjectNode(value) && containsDirectParamAccess(value)) {
            return true;
          }
        }
        return false;
      };

      const getPathDescription = (node: AstNodeLike): string => {
        if (node.type === "Literal" && typeof node.value === "string") return node.value;
        return sourceCode?.getText(node) ?? "dynamic route";
      };

      return {
        Program(node: AstNodeLike) {
          collectSameFileEndpointPaths(node);
        },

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
          if (!pathNode) return;

          let literalPath: string | null = null;
          if (pathNode.type === "Literal" && typeof pathNode.value === "string") {
            literalPath = pathNode.value;
          }
          const v1SubpathCall = isV1SubpathCall(pathNode) ? pathNode : null;
          const descriptorPath = v1SubpathCall ? getV1SubpathEndpointPath(v1SubpathCall) : null;
          const knownPath = literalPath ?? descriptorPath;
          const hasPathParams = knownPath !== null && /\/:[A-Za-z0-9_]+/.test(knownPath);
          const hasParamValidator = args.slice(1).some(isParamValidatorCall);
          if (hasParamValidator) return;

          const handlerArgs = args.slice(1);
          const hasDirectParamAccess = handlerArgs.some((arg) => containsDirectParamAccess(arg));
          if (!hasPathParams && !hasDirectParamAccess) return;

          context.report({
            node: pathNode,
            messageId: "missingParamValidation",
            data: { path: getPathDescription(pathNode) },
          });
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
      const repoRelative = toRepoRelativePath(context, getContextFilename(context));
      if (ALLOWLISTED_ICON_PATH_RE.test(repoRelative)) {
        return {};
      }
      const FORBIDDEN_ICON_LIB_RE =
        /^(?:@solar-icons\/react|lucide-react|@phosphor-icons\/react|pixelarticons)(?:\/|$)/;

      const checkSourceNode = (source: AstNodeLike | null | undefined): void => {
        const unwrapped = unwrapExpr(source);
        if (!unwrapped) return;
        let specifier: string | null = null;
        if (unwrapped.type === "Literal" && typeof unwrapped.value === "string") {
          specifier = unwrapped.value;
        } else if (unwrapped.type === "TemplateLiteral") {
          const exprs = (unwrapped.expressions as readonly AstNodeLike[] | undefined) ?? [];
          const quasis = (unwrapped.quasis as readonly AstNodeLike[] | undefined) ?? [];
          if (exprs.length === 0 && quasis.length > 0) {
            specifier = quasis
              .map((q) => ((q.value as { cooked?: string; raw?: string } | undefined)?.cooked ?? ""))
              .join("");
          }
        }
        if (specifier !== null && FORBIDDEN_ICON_LIB_RE.test(specifier)) {
          context.report({
            node: unwrapped,
            messageId: "directIconImport",
            data: { source: specifier },
          });
        }
      };

      return {
        ImportDeclaration(node: AstNodeLike) {
          checkSourceNode(node.source as AstNodeLike | undefined);
        },
        ExportNamedDeclaration(node: AstNodeLike) {
          checkSourceNode(node.source as AstNodeLike | undefined);
        },
        ExportAllDeclaration(node: AstNodeLike) {
          checkSourceNode(node.source as AstNodeLike | undefined);
        },
        ImportExpression(node: AstNodeLike) {
          checkSourceNode(node.source as AstNodeLike | undefined);
        },
        CallExpression(node: AstNodeLike) {
          const callee = unwrapExpr(node.callee as AstNodeLike | undefined);
          if (callee?.type === "Identifier" && callee.name === "require") {
            const args = (node.arguments as readonly AstNodeLike[] | undefined) ?? [];
            if (args.length >= 1) checkSourceNode(args[0]);
          }
        },
        TSExternalModuleReference(node: AstNodeLike) {
          checkSourceNode(node.expression as AstNodeLike | undefined);
        },
      };
    },
  },
};
