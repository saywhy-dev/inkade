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
};
