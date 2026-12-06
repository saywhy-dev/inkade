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

function isTestFilePath(normalizedPath) {
  return /\.(?:test|spec)\.[cm]?tsx?$/.test(normalizedPath);
}

const CYCLE_GRAPH_CACHE_TTL_MS = 5_000;
const serviceCycleGraphCache = new Map();
const featureCycleGraphCache = new Map();

function getOrBuildCachedGraph(cache, key, buildGraph) {
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && now - cached.builtAt < CYCLE_GRAPH_CACHE_TTL_MS) {
    return cached.graph;
  }
  const graph = buildGraph();
  cache.set(key, { builtAt: now, graph });
  return graph;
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

        const ensureGraph = () =>
          getOrBuildCachedGraph(serviceCycleGraphCache, servicesDir, () => {
            const builtGraph = new Map();
            for (const entry of fs.readdirSync(servicesDir)) {
              if (!entry.endsWith(".ts") || entry === "index.ts" || isTestFilePath(entry)) {
                continue;
              }
              builtGraph.set(entry, parseFileImports(path.join(servicesDir, entry)));
            }
            return builtGraph;
          });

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
    "no-feature-cycle": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Disallow circular dependencies between feature slices under apps/web/src/features.",
        },
        schema: [],
        messages: {
          featureCycle:
            "Circular dependency detected across web features: {{cycle}}. Extract shared helpers into apps/web/src/features/shell or apps/web/src/lib.",
        },
      },
      create(context) {
        const filename = context.filename ?? context.getFilename?.() ?? "";
        const normalized = filename.replace(/\\/g, "/");
        const matchFeature = normalized.match(/(?:^|\/)apps\/web\/src\/features\/([^/]+)\//);
        if (!matchFeature || isTestFilePath(normalized)) {
          return {};
        }

        const currentFeature = matchFeature[1];
        const marker = "/apps/web/src/features/";
        const idx = normalized.indexOf(marker);
        const featuresRoot =
          idx >= 0
            ? normalized.slice(0, idx + marker.length - 1)
            : path.resolve(path.dirname(filename));
        const fileDir = path.dirname(filename);

        const resolveTargetFeature = (fromDir, specifier) => {
          if (typeof specifier !== "string" || !specifier.startsWith(".")) return null;
          const resolved = path.resolve(fromDir, specifier).replace(/\\/g, "/");
          const normRoot = featuresRoot.replace(/\\/g, "/");
          if (!resolved.startsWith(`${normRoot}/`)) return null;
          const sub = resolved.slice(normRoot.length + 1);
          const featureName = sub.split("/")[0];
          return featureName && featureName !== "" ? featureName : null;
        };

        const collectFiles = (dir) => {
          const files = [];
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              files.push(...collectFiles(full));
            } else if (/\.[cm]?tsx?$/.test(entry.name) && !isTestFilePath(entry.name)) {
              files.push(full);
            }
          }
          return files;
        };

        const ensureFeatureGraph = () =>
          getOrBuildCachedGraph(featureCycleGraphCache, featuresRoot, () => {
            const builtGraph = new Map();
            for (const featureEntry of fs.readdirSync(featuresRoot, { withFileTypes: true })) {
              if (!featureEntry.isDirectory()) continue;
              const featureName = featureEntry.name;
              const featureDir = path.join(featuresRoot, featureName);
              const edges = new Set();
              for (const filePath of collectFiles(featureDir)) {
                let source = "";
                try {
                  source = fs.readFileSync(filePath, "utf8");
                } catch {
                  continue;
                }
                const stripped = source
                  .replace(/\/\*[\s\S]*?\*\//g, "")
                  .replace(/(^|[^:])\/\/.*$/gm, "$1");
                const fDir = path.dirname(filePath);
                const re = /\b(?:import|export)\b[\s\S]*?\bfrom\s*["'](\.[^"']+)["']/g;
                let m;
                while ((m = re.exec(stripped)) !== null) {
                  const targetFeature = resolveTargetFeature(fDir, m[1]);
                  if (targetFeature && targetFeature !== featureName) {
                    edges.add(targetFeature);
                  }
                }
              }
              builtGraph.set(featureName, edges);
            }
            return builtGraph;
          });

        const findFeaturePathBack = (startFeature, goalFeature) => {
          const adj = ensureFeatureGraph();
          const visited = new Set();
          const stack = [[startFeature, [startFeature]]];
          while (stack.length > 0) {
            const [node, trail] = stack.pop();
            if (node === goalFeature) return trail;
            if (visited.has(node)) continue;
            visited.add(node);
            for (const next of adj.get(node) ?? []) {
              if (!visited.has(next)) {
                stack.push([next, [...trail, next]]);
              }
            }
          }
          return null;
        };

        const checkSourceNode = (astNode, sourceNode) => {
          const targetFeature = resolveTargetFeature(fileDir, sourceNode?.value);
          if (!targetFeature || targetFeature === currentFeature) return;
          const back = findFeaturePathBack(targetFeature, currentFeature);
          if (back) {
            context.report({
              node: sourceNode ?? astNode,
              messageId: "featureCycle",
              data: { cycle: [currentFeature, ...back].join(" -> ") },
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
    "no-canvas-width-on-split": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Disallow hand-rolled canvasWidth max-w-* classes or wrapping MasterListPane split views with workspaceCanvasWidth; require WidthScope via resolveWidthContainerClass.",
        },
        schema: [],
        messages: {
          noHandRolledCanvasWidth:
            "Do not hand-roll canvasWidth max-w-* classes or apply workspaceCanvasWidth directly on split-pane/board views. Use resolveWidthContainerClass(scope: WidthScope) from apps/web/src/features/shell/geometry.ts.",
        },
      },
      create(context) {
        const filename = context.filename ?? context.getFilename?.() ?? "";
        const normalized = filename.replace(/\\/g, "/");
        if (
          !normalized.endsWith(".tsx") &&
          !normalized.endsWith(".ts")
        ) {
          return {};
        }
        if (
          normalized.endsWith("/features/shell/geometry.ts") ||
          isTestFilePath(normalized)
        ) {
          return {};
        }

        const sourceCode = context.sourceCode ?? context.getSourceCode?.();
        const isCanvasWidthExpr = (node) => {
          if (!node) return false;
          if (node.type === "Identifier") {
            return node.name === "canvasWidth" || node.name === "workspaceCanvasWidth";
          }
          if (node.type === "MemberExpression" && !node.computed && node.property?.type === "Identifier") {
            return (
              node.property.name === "canvasWidth" ||
              node.property.name === "workspaceCanvasWidth"
            );
          }
          return false;
        };

        const containsHandRolledMaxWidth = (node) => {
          if (!node || !sourceCode) return false;
          const text = sourceCode.getText(node);
          if (/\bresolveWidthContainerClass\b/.test(text)) return false;
          return /\bmax-w-(?!full\b|none\b|\[(?:calc|min|var)\()/.test(text);
        };

        const reportedNodes = new Set();
        const reportOnce = (node) => {
          if (reportedNodes.has(node)) return;
          reportedNodes.add(node);
          context.report({
            node,
            messageId: "noHandRolledCanvasWidth",
          });
        };

        return {
          BinaryExpression(node) {
            if (node.operator !== "===" && node.operator !== "!==") return;
            const leftIsCanvas = isCanvasWidthExpr(node.left);
            const rightIsCanvas = isCanvasWidthExpr(node.right);
            if (!leftIsCanvas && !rightIsCanvas) return;

            const literal = leftIsCanvas ? node.right : node.left;
            if (
              literal?.type !== "Literal" ||
              (literal.value !== "centered" && literal.value !== "fluid")
            ) {
              return;
            }

            // Walk up to the enclosing JSX className attribute or utility call (cn/clsx) so sibling args like cn("mx-auto max-w-[960px]", canvasWidth === "centered" ? ...) are also caught
            let scopeNode = node.parent;
            let bestReportNode = null;
            while (scopeNode) {
              if (
                scopeNode.type === "LogicalExpression" ||
                scopeNode.type === "ConditionalExpression" ||
                scopeNode.type === "CallExpression" ||
                scopeNode.type === "TemplateLiteral"
              ) {
                if (containsHandRolledMaxWidth(scopeNode)) {
                  bestReportNode = scopeNode;
                }
              } else if (scopeNode.type === "JSXAttribute") {
                if (
                  scopeNode.name?.type === "JSXIdentifier" &&
                  scopeNode.name.name === "className" &&
                  containsHandRolledMaxWidth(scopeNode.value)
                ) {
                  bestReportNode = scopeNode;
                }
                break;
              } else if (
                scopeNode.type === "VariableDeclarator" ||
                scopeNode.type === "ReturnStatement" ||
                scopeNode.type === "BlockStatement"
              ) {
                break;
              }
              scopeNode = scopeNode.parent;
            }

            if (bestReportNode) {
              reportOnce(bestReportNode);
            }
          },
          JSXOpeningElement(node) {
            if (node.name?.type !== "JSXIdentifier" || node.name.name !== "MasterListPane") {
              return;
            }
            let curr = node.parent?.parent;
            while (curr) {
              if (curr.type === "JSXElement" && curr.openingElement) {
                for (const attr of curr.openingElement.attributes ?? []) {
                  if (
                    attr.type === "JSXAttribute" &&
                    attr.name?.type === "JSXIdentifier" &&
                    attr.name.name === "className"
                  ) {
                    const attrText = sourceCode.getText(attr.value);
                    if (/\bresolveWidthContainerClass\b/.test(attrText)) {
                      return;
                    }
                    if (containsHandRolledMaxWidth(attr.value)) {
                      reportOnce(attr);
                      return;
                    }
                  }
                }
              }
              curr = curr.parent;
            }
          },
        };
      },
    },
    "no-segmented-data-checked": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Disallow legacy data-checked on SegmentedControlItem; require explicit pressed prop so data-pressed and aria-pressed stay in sync.",
        },
        schema: [],
        messages: {
          noSegmentedDataChecked:
            "Use the explicit pressed={boolean} prop on <SegmentedControlItem> instead of data-checked so data-pressed and aria-pressed stay synchronized.",
        },
      },
      create(context) {
        const filename = context.filename ?? context.getFilename?.() ?? "";
        const normalized = filename.replace(/\\/g, "/");
        if (!normalized.endsWith(".tsx") || isTestFilePath(normalized)) {
          return {};
        }

        return {
          JSXOpeningElement(node) {
            if (
              node.name?.type !== "JSXIdentifier" ||
              node.name.name !== "SegmentedControlItem"
            ) {
              return;
            }
            for (const attr of node.attributes ?? []) {
              if (
                attr.type === "JSXAttribute" &&
                attr.name?.type === "JSXIdentifier" &&
                attr.name.name === "data-checked"
              ) {
                context.report({
                  node: attr,
                  messageId: "noSegmentedDataChecked",
                });
              }
            }
          },
        };
      },
    },
    "no-unstable-react-table-data": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Require memoized data/columns references and explicit autoResetPageIndex: false on non-paginated useReactTable calls to prevent TanStack Table v8 microtask render loops.",
        },
        schema: [],
        messages: {
          unstableProp:
            "Pass a useMemo-stabilized reference to useReactTable({ {{prop}} }) instead of an inline allocating expression; unstable references trigger TanStack Table v8 microtask render storms.",
          missingAutoResetPageIndex:
            "Pass autoResetPageIndex: false to useReactTable(...) unless getPaginationRowModel is configured, preventing TanStack Table v8 RowPagination microtask re-render loops.",
        },
      },
      create(context) {
        const ALLOCATING_ARRAY_METHODS = new Set([
          "map",
          "filter",
          "slice",
          "concat",
          "flat",
          "flatMap",
          "toSorted",
          "toReversed",
          "from",
          "values",
          "keys",
          "entries",
        ]);

        const isUnstableExpression = (expr) => {
          if (!expr) return false;
          if (expr.type === "TSAsExpression" || expr.type === "TSSatisfiesExpression" || expr.type === "TSNonNullExpression") {
            return isUnstableExpression(expr.expression);
          }
          if (expr.type === "ArrayExpression" || expr.type === "ObjectExpression") {
            return true;
          }
          if (expr.type === "LogicalExpression") {
            return isUnstableExpression(expr.left) || isUnstableExpression(expr.right);
          }
          if (expr.type === "ConditionalExpression") {
            return isUnstableExpression(expr.consequent) || isUnstableExpression(expr.alternate);
          }
          if (expr.type === "CallExpression") {
            if (
              expr.callee?.type === "MemberExpression" &&
              expr.callee.property?.type === "Identifier" &&
              ALLOCATING_ARRAY_METHODS.has(expr.callee.property.name)
            ) {
              return true;
            }
          }
          return false;
        };

        return {
          CallExpression(node) {
            const isReactTableCall =
              (node.callee?.type === "Identifier" && node.callee.name === "useReactTable") ||
              (node.callee?.type === "MemberExpression" &&
                node.callee.property?.type === "Identifier" &&
                node.callee.property.name === "useReactTable");
            if (!isReactTableCall) return;

            const config = node.arguments?.[0];
            if (!config || config.type !== "ObjectExpression") return;

            let hasPaginationModel = false;
            let hasExplicitAutoResetFalse = false;

            for (const prop of config.properties ?? []) {
              if (prop.type !== "Property" || prop.computed) continue;
              const keyName =
                prop.key?.type === "Identifier"
                  ? prop.key.name
                  : prop.key?.type === "Literal"
                    ? String(prop.key.value)
                    : null;
              if (!keyName) continue;

              if ((keyName === "data" || keyName === "columns") && isUnstableExpression(prop.value)) {
                context.report({
                  node: prop.value,
                  messageId: "unstableProp",
                  data: { prop: keyName },
                });
              } else if (keyName === "getPaginationRowModel") {
                hasPaginationModel = true;
              } else if (
                keyName === "autoResetPageIndex" &&
                prop.value?.type === "Literal" &&
                prop.value.value === false
              ) {
                hasExplicitAutoResetFalse = true;
              }
            }

            if (!hasPaginationModel && !hasExplicitAutoResetFalse) {
              context.report({
                node: config,
                messageId: "missingAutoResetPageIndex",
              });
            }
          },
        };
      },
    },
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
      create(context) {
        const filename = context.filename ?? context.getFilename?.() ?? "";
        const normalized = filename.replace(/\\/g, "/");
        if (isTestFilePath(normalized)) {
          return {};
        }

        const unwrapExpr = (expr) => {
          let curr = expr;
          while (
            curr &&
            (curr.type === "ChainExpression" ||
              curr.type === "TSAsExpression" ||
              curr.type === "TSNonNullExpression" ||
              curr.type === "ParenthesizedExpression")
          ) {
            curr = curr.expression;
          }
          return curr;
        };

        const inspectVoidChain = (expr) => {
          let curr = unwrapExpr(expr);
          let sawCatch = false;
          let sawThen = false;
          let sawMutateAsync = false;
          while (curr) {
            if (
              curr.type === "CallExpression" &&
              curr.callee?.type === "MemberExpression" &&
              curr.callee.property?.type === "Identifier"
            ) {
              const name = curr.callee.property.name;
              if (name === "catch") {
                sawCatch = true;
              } else if (name === "then") {
                sawThen = true;
                if ((curr.arguments?.length ?? 0) >= 2) {
                  sawCatch = true;
                }
              } else if (name === "mutateAsync") {
                sawMutateAsync = true;
              }
              curr = unwrapExpr(curr.callee.object);
              continue;
            }
            break;
          }
          return { sawCatch, sawThen, sawMutateAsync };
        };

        const hasUnguardedAwait = (node, insideTry = false) => {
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
            if (hasUnguardedAwait(node.block, insideTry || guardedByCatch)) return true;
            if (node.handler && hasUnguardedAwait(node.handler.body, insideTry)) return true;
            if (node.finalizer && hasUnguardedAwait(node.finalizer, insideTry)) return true;
            return false;
          }
          for (const key of Object.keys(node)) {
            if (key === "parent") continue;
            const val = node[key];
            if (Array.isArray(val)) {
              for (const item of val) {
                if (item && typeof item === "object" && hasUnguardedAwait(item, insideTry)) {
                  return true;
                }
              }
            } else if (val && typeof val === "object" && typeof val.type === "string") {
              if (hasUnguardedAwait(val, insideTry)) return true;
            }
          }
          return false;
        };

        const isInsideJsxEventAttribute = (node) => {
          let curr = node.parent;
          while (curr) {
            if (
              curr.type === "JSXAttribute" &&
              curr.name?.type === "JSXIdentifier" &&
              /^on[A-Z]/.test(curr.name.name)
            ) {
              return true;
            }
            curr = curr.parent;
          }
          return false;
        };

        const unguardedAsyncFnNames = new Set();
        const pendingVoidIdentCalls = [];

        const recordAsyncFnIfUnguarded = (name, fnNode) => {
          if (!name || !fnNode?.async || !fnNode.body) return;
          if (hasUnguardedAwait(fnNode.body, false)) {
            unguardedAsyncFnNames.add(name);
          }
        };

        return {
          FunctionDeclaration(node) {
            if (node.id?.type === "Identifier") {
              recordAsyncFnIfUnguarded(node.id.name, node);
            }
          },
          VariableDeclarator(node) {
            if (node.id?.type !== "Identifier" || !node.init) return;
            let init = unwrapExpr(node.init);
            if (
              init?.type === "CallExpression" &&
              init.callee?.type === "Identifier" &&
              init.callee.name === "useCallback" &&
              init.arguments?.[0]
            ) {
              init = unwrapExpr(init.arguments[0]);
            }
            if (
              init?.type === "ArrowFunctionExpression" ||
              init?.type === "FunctionExpression"
            ) {
              recordAsyncFnIfUnguarded(node.id.name, init);
            }
          },
          UnaryExpression(node) {
            if (node.operator !== "void") return;
            const { sawCatch, sawThen, sawMutateAsync } = inspectVoidChain(node.argument);
            if (sawMutateAsync && !sawCatch) {
              context.report({ node, messageId: "unhandledMutateAsync" });
              return;
            }
            if (sawThen && !sawCatch) {
              context.report({ node, messageId: "unhandledVoidThen" });
              return;
            }
            const arg = unwrapExpr(node.argument);
            if (
              !sawCatch &&
              arg?.type === "CallExpression" &&
              arg.callee?.type === "Identifier" &&
              isInsideJsxEventAttribute(node)
            ) {
              pendingVoidIdentCalls.push({ node, name: arg.callee.name });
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
    "no-native-form-controls": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Disallow raw HTML <select>, non-file raw <input>, and browser-native date/time/color picker types on <input>/<Input>; require @inkade/ui Select, Input, DatePicker, and TimePicker.",
        },
        schema: [],
        messages: {
          noNativeSelect:
            "Do not render raw HTML <select>; use Select / SelectTrigger / SelectPopup / SelectItem from @inkade/ui instead.",
          noRawInput:
            "Do not render raw HTML <input> (except hidden type=\"file\"); use Input from @inkade/ui instead.",
          noNativePickerType:
            "Do not use browser-native type=\"{{pickerType}}\"; use DatePicker or TimePicker from @inkade/ui instead.",
        },
      },
      create(context) {
        const filename = context.filename ?? context.getFilename?.() ?? "";
        const normalized = filename.replace(/\\/g, "/");
        if (
          !normalized.endsWith(".tsx") ||
          isTestFilePath(normalized) ||
          (!/(?:^|\/)apps\/web\/src\//.test(normalized) &&
            !/(?:^|\/)packages\/editor\/src\//.test(normalized))
        ) {
          return {};
        }

        const INLINE_CANVAS_INPUT_ALLOWLIST = [
          "/packages/editor/src/article/node-views/ToggleNodeView.tsx",
          "/packages/editor/src/article/node-views/ImageNodeView.tsx",
        ];
        const isAllowedCanvasInput = INLINE_CANVAS_INPUT_ALLOWLIST.some((suffix) =>
          normalized.endsWith(suffix),
        );

        const FORBIDDEN_PICKER_TYPES = new Set([
          "date",
          "time",
          "datetime-local",
          "month",
          "week",
          "color",
        ]);

        const collectStringLiterals = (expr, out) => {
          if (!expr) return;
          if (expr.type === "Literal" && typeof expr.value === "string") {
            out.push(expr.value);
            return;
          }
          if (expr.type === "TemplateLiteral" && expr.expressions.length === 0) {
            out.push(expr.quasis.map((q) => q.value.cooked ?? q.value.raw).join(""));
            return;
          }
          if (expr.type === "ConditionalExpression") {
            collectStringLiterals(expr.consequent, out);
            collectStringLiterals(expr.alternate, out);
            return;
          }
          if (expr.type === "LogicalExpression") {
            collectStringLiterals(expr.left, out);
            collectStringLiterals(expr.right, out);
            return;
          }
          if (
            expr.type === "TSAsExpression" ||
            expr.type === "TSSatisfiesExpression" ||
            expr.type === "TSNonNullExpression" ||
            expr.type === "ParenthesizedExpression"
          ) {
            collectStringLiterals(expr.expression, out);
          }
        };

        const getStaticAttrStrings = (openingEl, attrName) => {
          const values = [];
          for (const attr of openingEl.attributes ?? []) {
            if (attr.type !== "JSXAttribute" || attr.name?.name !== attrName) continue;
            if (attr.value?.type === "Literal" && typeof attr.value.value === "string") {
              values.push(attr.value.value);
            } else if (attr.value?.type === "JSXExpressionContainer") {
              collectStringLiterals(attr.value.expression, values);
            }
          }
          return values;
        };

        return {
          JSXOpeningElement(node) {
            if (node.name?.type !== "JSXIdentifier") return;
            const tag = node.name.name;

            if (tag === "select") {
              context.report({ node, messageId: "noNativeSelect" });
              return;
            }

            if (tag === "input" || tag === "Input") {
              const typeVals = getStaticAttrStrings(node, "type");
              const forbiddenType = typeVals.find((val) => FORBIDDEN_PICKER_TYPES.has(val));
              if (forbiddenType) {
                context.report({
                  node,
                  messageId: "noNativePickerType",
                  data: { pickerType: forbiddenType },
                });
                return;
              }
              const isFileOnly = typeVals.length === 1 && typeVals[0] === "file";
              if (tag === "input" && !isFileOnly && !isAllowedCanvasInput) {
                context.report({ node, messageId: "noRawInput" });
              }
            }
          },
        };
      },
    },
  },
};
