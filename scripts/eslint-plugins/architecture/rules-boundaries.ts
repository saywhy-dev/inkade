import fs from "node:fs";
import path from "node:path";
import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import {
  getContextFilename,
  isDeclaredPackageExportEntrypoint,
  isTestFilePath,
  normalizePath,
} from "./ast-utils.ts";
import {
  createImportCycleRule,
  extractRelativeImportSpecifiers,
} from "./cycle-rule.ts";

function collectTsFilesInDir(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFilesInDir(full));
    } else if (/\.[cm]?tsx?$/.test(entry.name) && !isTestFilePath(entry.name)) {
      files.push(full);
    }
  }
  return files;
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

  "no-service-cycle": createImportCycleRule({
    description: "Disallow direct or transitive circular imports between apps/server/src/services modules.",
    messageId: "serviceCycle",
    message:
      "Circular dependency detected across server services: {{cycle}}. Extract shared primitives to @inkade/core, ../lib/*, or ./scope-guard.ts.",
    resolveScope(rawFilename, normalized) {
      if (
        !/(?:^|\/)apps\/server\/src\/services\/[^/]+\.ts$/.test(normalized) ||
        isTestFilePath(normalized) ||
        normalized.endsWith("/index.ts")
      ) {
        return null;
      }

      const servicesDir = path.dirname(rawFilename);
      const currentNode = path.basename(rawFilename);

      const resolveSiblingService = (specifier: string): string | null => {
        if (!specifier.startsWith("./")) return null;
        const rawRel = specifier.slice(2);
        if (rawRel.includes("/")) return null;
        const candidate = rawRel.endsWith(".ts") ? rawRel : `${rawRel}.ts`;
        if (candidate === "index.ts" || isTestFilePath(candidate)) return null;
        return fs.existsSync(path.join(servicesDir, candidate)) ? candidate : null;
      };

      return {
        cacheKey: `service:${servicesDir}`,
        currentNode,
        allowSelfEdge: true,
        resolveImportFromCurrent: resolveSiblingService,
        buildAdjacencyGraph() {
          const graph = new Map<string, readonly string[]>();
          for (const entry of fs.readdirSync(servicesDir)) {
            if (!entry.endsWith(".ts") || entry === "index.ts" || isTestFilePath(entry)) {
              continue;
            }
            const edges = new Set<string>();
            for (const spec of extractRelativeImportSpecifiers(path.join(servicesDir, entry))) {
              const target = resolveSiblingService(spec);
              if (target) edges.add(target);
            }
            graph.set(entry, [...edges]);
          }
          return graph;
        },
      };
    },
  }),

  "no-feature-cycle": createImportCycleRule({
    description: "Disallow circular dependencies between feature slices under apps/web/src/features.",
    messageId: "featureCycle",
    message:
      "Circular dependency detected across web features: {{cycle}}. Extract shared helpers into apps/web/src/features/shell or apps/web/src/lib.",
    resolveScope(rawFilename, normalized) {
      const matchFeature = normalized.match(/(?:^|\/)apps\/web\/src\/features\/([^/]+)\//);
      if (!matchFeature || !matchFeature[1] || isTestFilePath(normalized)) {
        return null;
      }

      const currentNode = matchFeature[1];
      const marker = "/apps/web/src/features/";
      const idx = normalized.indexOf(marker);
      const featuresRoot =
        idx >= 0
          ? normalized.slice(0, idx + marker.length - 1)
          : path.resolve(path.dirname(rawFilename));
      const normRoot = normalizePath(featuresRoot);
      const fileDir = path.dirname(rawFilename);

      const resolveTargetFeature = (fromDir: string, specifier: string): string | null => {
        if (!specifier.startsWith(".")) return null;
        const resolved = normalizePath(path.resolve(fromDir, specifier));
        if (!resolved.startsWith(`${normRoot}/`)) return null;
        const sub = resolved.slice(normRoot.length + 1);
        const featureName = sub.split("/")[0];
        return featureName && featureName !== "" ? featureName : null;
      };

      return {
        cacheKey: `feature:${normRoot}`,
        currentNode,
        allowSelfEdge: false,
        resolveImportFromCurrent: (spec) => resolveTargetFeature(fileDir, spec),
        buildAdjacencyGraph() {
          const graph = new Map<string, readonly string[]>();
          for (const featureEntry of fs.readdirSync(featuresRoot, { withFileTypes: true })) {
            if (!featureEntry.isDirectory()) continue;
            const featureName = featureEntry.name;
            const featureDir = path.join(featuresRoot, featureName);
            const edges = new Set<string>();
            for (const filePath of collectTsFilesInDir(featureDir)) {
              const fDir = path.dirname(filePath);
              for (const spec of extractRelativeImportSpecifiers(filePath)) {
                const targetFeature = resolveTargetFeature(fDir, spec);
                if (targetFeature && targetFeature !== featureName) {
                  edges.add(targetFeature);
                }
              }
            }
            graph.set(featureName, [...edges]);
          }
          return graph;
        },
      };
    },
  }),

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
