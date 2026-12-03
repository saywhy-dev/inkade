import fs from "node:fs";
import path from "node:path";

const packageExportsCache = new Map();

function collectExportTargets(exportsField, pkgDir, out) {
  if (!exportsField) return;
  if (typeof exportsField === "string") {
    out.add(path.resolve(pkgDir, exportsField));
    return;
  }
  if (typeof exportsField === "object") {
    for (const value of Object.values(exportsField)) {
      collectExportTargets(value, pkgDir, out);
    }
  }
}

function getDeclaredPackageExportTargets(filePath) {
  let dir = path.dirname(path.resolve(filePath));
  while (true) {
    const pkgJsonPath = path.join(dir, "package.json");
    if (fs.existsSync(pkgJsonPath)) {
      if (packageExportsCache.has(pkgJsonPath)) {
        return packageExportsCache.get(pkgJsonPath);
      }
      const targets = new Set();
      try {
        const raw = fs.readFileSync(pkgJsonPath, "utf8");
        const parsed = JSON.parse(raw);
        collectExportTargets(parsed.exports, dir, targets);
      } catch {
        // Ignore unreadable package.json; treat as no declared exports.
      }
      packageExportsCache.set(pkgJsonPath, targets);
      return targets;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return new Set();
    }
    dir = parent;
  }
}

function isDeclaredPackageExportEntrypoint(filePath) {
  if (!filePath || filePath === "<input>") return false;
  const resolved = path.resolve(filePath);
  return getDeclaredPackageExportTargets(resolved).has(resolved);
}

const TASK_OR_CARD_COMPONENT_PATTERN =
  /(?:Task|Board|Library|Queue|Card|List|Header|Daily|Thread|Inbox)[^/]*\.[cm]?tsx?$/i;
const CHROME_TOOLBAR_PATTERN =
  /(?:Header|Toolbar|Topbar|Sidebar|Nav|Rail|Chrome|Breadcrumb)[^/]*\.[cm]?tsx?$/i;
const PRIORITY_STRIPE_WIDTH_REGEX = /\bborder-l-(?:2|4|\[[234]px\])\b/;
const PRIORITY_STRIPE_COLOR_REGEX =
  /\bborder-(?:l-)?(?:primary|destructive|amber|red|emerald|sky|violet|yellow|orange|green|blue|rose|indigo|teal)(?:-\d{2,3})?(?:\/\d{1,3})?\b/;

function isTestFilePath(normalizedPath) {
  return /\.(?:test|spec)\.[cm]?tsx?$/.test(normalizedPath);
}

function hasJsxAncestorTag(context, node, tagName) {
  const sourceCode = context.sourceCode ?? context.getSourceCode?.();
  const ancestors = sourceCode?.getAncestors
    ? sourceCode.getAncestors(node)
    : (context.getAncestors?.() ?? []);
  return ancestors.some(
    (ancestor) =>
      ancestor.type === "JSXElement" &&
      ancestor.openingElement?.name?.type === "JSXIdentifier" &&
      ancestor.openingElement.name.name === tagName,
  );
}

function checkPriorityStripeText(context, node, text) {
  if (!text || text.includes("data-outline-note")) return;
  if (
    !PRIORITY_STRIPE_WIDTH_REGEX.test(text) ||
    !PRIORITY_STRIPE_COLOR_REGEX.test(text)
  ) {
    return;
  }
  if (hasJsxAncestorTag(context, node, "blockquote")) return;
  context.report({
    node,
    messageId: "noPriorityStripeClass",
  });
}

export const inkadeArchitecturePlugin = {
  meta: {
    name: "inkade-arch",
    version: "0.1.0",
  },
  rules: {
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
      create(context) {
        const filename = context.filename ?? context.getFilename?.() ?? "";
        const normalized = filename.replace(/\\/g, "/");
        if (
          /(?:^|\/)index\.[cm]?tsx?$/.test(normalized) ||
          isTestFilePath(normalized) ||
          isDeclaredPackageExportEntrypoint(filename)
        ) {
          return {};
        }

        return {
          Program(node) {
            if (!node.body || node.body.length === 0) return;

            let hasReexport = false;
            for (const stmt of node.body) {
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
    "no-priority-left-stripe": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Disallow decorative priority/status left accent stripes (barClass or colored border-l-2/border-l-4) on task cards and rows.",
        },
        schema: [],
        messages: {
          noBarClass:
            "Remove decorative priority stripe styling (`barClass`); use calm inline priority/status indicators instead.",
          noPriorityStripeClass:
            "Avoid colored `border-l-2`/`border-l-4` priority or status stripes on cards/rows; reserve left hairlines for quote blocks and indent guides.",
        },
      },
      create(context) {
        const filename = context.filename ?? context.getFilename?.() ?? "";
        const normalized = filename.replace(/\\/g, "/");
        if (isTestFilePath(normalized)) {
          return {};
        }

        const checkStripeClasses = TASK_OR_CARD_COMPONENT_PATTERN.test(normalized);
        return {
          Property(node) {
            if (node.computed) return;
            const keyName =
              node.key.type === "Identifier"
                ? node.key.name
                : node.key.type === "Literal"
                  ? String(node.key.value)
                  : null;
            if (keyName === "barClass") {
              context.report({ node, messageId: "noBarClass" });
            }
          },
          MemberExpression(node) {
            if (
              !node.computed &&
              node.property.type === "Identifier" &&
              node.property.name === "barClass"
            ) {
              context.report({ node, messageId: "noBarClass" });
            }
          },
          Literal(node) {
            if (!checkStripeClasses || typeof node.value !== "string") return;
            checkPriorityStripeText(context, node, node.value);
          },
          TemplateElement(node) {
            if (!checkStripeClasses) return;
            checkPriorityStripeText(context, node, node.value?.raw ?? "");
          },
        };
      },
    },
    "no-toolbar-odometer": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Disallow animated NumberTicker odometer widgets inside headers, toolbars, sidebars, and navigation chrome.",
        },
        schema: [],
        messages: {
          noToolbarOdometer:
            "`NumberTicker` is forbidden inside headers, toolbars, sidebars, and navigation chrome; render calm tabular-nums counts instead.",
        },
      },
      create(context) {
        const filename = context.filename ?? context.getFilename?.() ?? "";
        const normalized = filename.replace(/\\/g, "/");
        if (isTestFilePath(normalized) || !CHROME_TOOLBAR_PATTERN.test(normalized)) {
          return {};
        }

        return {
          ImportDeclaration(node) {
            for (const spec of node.specifiers) {
              if (
                (spec.type === "ImportSpecifier" &&
                  spec.imported.type === "Identifier" &&
                  spec.imported.name === "NumberTicker") ||
                spec.local.name === "NumberTicker"
              ) {
                context.report({ node: spec, messageId: "noToolbarOdometer" });
              }
            }
          },
          JSXOpeningElement(node) {
            if (
              node.name.type === "JSXIdentifier" &&
              node.name.name === "NumberTicker"
            ) {
              context.report({ node, messageId: "noToolbarOdometer" });
            }
          },
        };
      },
    },
    "no-service-cycle": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Disallow direct or transitive circular imports between apps/server/src/services modules.",
        },
        schema: [],
        messages: {
          serviceCycle:
            "Circular dependency detected across server services: {{cycle}}. Extract shared primitives to @inkade/core, ../lib/*, or ./scope-guard.ts.",
        },
      },
      create(context) {
        const filename = context.filename ?? context.getFilename?.() ?? "";
        const normalized = filename.replace(/\\/g, "/");
        if (
          !/(?:^|\/)apps\/server\/src\/services\/[^/]+\.ts$/.test(normalized) ||
          isTestFilePath(normalized) ||
          normalized.endsWith("/index.ts")
        ) {
          return {};
        }

        const servicesDir = path.dirname(filename);
        const currentFile = path.basename(filename);

        const resolveSiblingService = (specifier) => {
          if (typeof specifier !== "string" || !specifier.startsWith("./")) {
            return null;
          }
          const rawRel = specifier.slice(2);
          if (rawRel.includes("/")) return null;
          const candidate = rawRel.endsWith(".ts") ? rawRel : `${rawRel}.ts`;
          if (candidate === "index.ts" || isTestFilePath(candidate)) return null;
          return fs.existsSync(path.join(servicesDir, candidate)) ? candidate : null;
        };

        const parseFileImports = (targetPath) => {
          let source = "";
          try {
            source = fs.readFileSync(targetPath, "utf8");
          } catch {
            return [];
          }
          const stripped = source
            .replace(/\/\*[\s\S]*?\*\//g, "")
            .replace(/(^|[^:])\/\/.*$/gm, "$1");
          const deps = new Set();
          const re = /\b(?:import|export)\b[\s\S]*?\bfrom\s*["'](\.[^"']+)["']/g;
          let match;
          while ((match = re.exec(stripped)) !== null) {
            const resolved = resolveSiblingService(match[1]);
            if (resolved) deps.add(resolved);
          }
          return [...deps];
        };

        let graph = null;
        const ensureGraph = () => {
          if (graph) return graph;
          graph = new Map();
          for (const entry of fs.readdirSync(servicesDir)) {
            if (!entry.endsWith(".ts") || entry === "index.ts" || isTestFilePath(entry)) {
              continue;
            }
            graph.set(entry, parseFileImports(path.join(servicesDir, entry)));
          }
          return graph;
        };

        const findPathBack = (startNode, targetNode) => {
          const adj = ensureGraph();
          const visited = new Set();
          const stack = [[startNode, [startNode]]];
          while (stack.length > 0) {
            const [node, trail] = stack.pop();
            if (node === targetNode) {
              return trail;
            }
            if (visited.has(node)) continue;
            visited.add(node);
            const nextList = adj.get(node) ?? [];
            for (const next of nextList) {
              if (!visited.has(next)) {
                stack.push([next, [...trail, next]]);
              }
            }
          }
          return null;
        };

        const checkSourceNode = (astNode, sourceNode) => {
          const target = resolveSiblingService(sourceNode?.value);
          if (!target) return;
          if (target === currentFile) {
            context.report({
              node: sourceNode ?? astNode,
              messageId: "serviceCycle",
              data: { cycle: `${currentFile} -> ${currentFile}` },
            });
            return;
          }
          const pathBack = findPathBack(target, currentFile);
          if (pathBack) {
            context.report({
              node: sourceNode ?? astNode,
              messageId: "serviceCycle",
              data: { cycle: [currentFile, ...pathBack].join(" -> ") },
            });
          }
        };

        return {
          ImportDeclaration(node) {
            checkSourceNode(node, node.source);
          },
          ExportNamedDeclaration(node) {
            if (node.source) checkSourceNode(node, node.source);
          },
          ExportAllDeclaration(node) {
            checkSourceNode(node, node.source);
          },
        };
      },
    },
  },
};
