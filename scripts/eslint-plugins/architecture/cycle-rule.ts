import fs from "node:fs";
import type { AstNodeLike, EslintRuleContext, EslintRuleModule } from "./ast-utils.ts";
import { getContextFilename, normalizePath } from "./ast-utils.ts";

const CYCLE_GRAPH_CACHE_TTL_MS = 5_000;

interface CachedGraphEntry {
  readonly builtAt: number;
  readonly graph: Map<string, readonly string[]>;
}

const sharedCycleGraphCache = new Map<string, CachedGraphEntry>();

function getOrBuildCachedGraph(
  cacheKey: string,
  buildGraph: () => Map<string, readonly string[]>,
): Map<string, readonly string[]> {
  const now = Date.now();
  const cached = sharedCycleGraphCache.get(cacheKey);
  if (cached && now - cached.builtAt < CYCLE_GRAPH_CACHE_TTL_MS) {
    return cached.graph;
  }
  const graph = buildGraph();
  sharedCycleGraphCache.set(cacheKey, { builtAt: now, graph });
  return graph;
}

function findPathBack(
  adj: ReadonlyMap<string, readonly string[]>,
  startNode: string,
  goalNode: string,
): string[] | null {
  const visited = new Set<string>();
  const stack: Array<readonly [string, string[]]> = [[startNode, [startNode]]];
  while (stack.length > 0) {
    const top = stack.pop();
    if (!top) break;
    const [node, trail] = top;
    if (node === goalNode) return trail;
    if (visited.has(node)) continue;
    visited.add(node);
    for (const next of adj.get(node) ?? []) {
      if (!visited.has(next)) {
        stack.push([next, [...trail, next]]);
      }
    }
  }
  return null;
}

export function extractRelativeImportSpecifiers(filePath: string): string[] {
  let source = "";
  try {
    source = fs.readFileSync(filePath, "utf8");
  } catch {
    return [];
  }
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
  const specifiers: string[] = [];
  const re = /\b(?:import|export)\b[\s\S]*?\bfrom\s*["'](\.[^"']+)["']/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stripped)) !== null) {
    if (match[1]) specifiers.push(match[1]);
  }
  return specifiers;
}

export interface CycleRuleScope {
  readonly cacheKey: string;
  readonly currentNode: string;
  readonly allowSelfEdge?: boolean;
  resolveImportFromCurrent(specifier: string): string | null;
  buildAdjacencyGraph(): Map<string, readonly string[]>;
}

export interface CreateCycleRuleOptions {
  readonly description: string;
  readonly messageId: string;
  readonly message: string;
  readonly resolveScope: (
    rawFilename: string,
    normalizedFilename: string,
  ) => CycleRuleScope | null;
}

/**
 * Shared graph-caching + DFS cycle detector parameterizing service-level and feature-level import cycle rules.
 */
export function createImportCycleRule(options: CreateCycleRuleOptions): EslintRuleModule {
  return {
    meta: {
      type: "problem",
      docs: { description: options.description },
      schema: [],
      messages: { [options.messageId]: options.message },
    },
    create(context: EslintRuleContext) {
      const rawFilename = getContextFilename(context);
      const normalized = normalizePath(rawFilename);
      const scope = options.resolveScope(rawFilename, normalized);
      if (!scope) return {};

      const checkSourceNode = (astNode: AstNodeLike, sourceNode: AstNodeLike | undefined) => {
        const rawSpec = typeof sourceNode?.value === "string" ? sourceNode.value : null;
        if (!rawSpec) return;
        const target = scope.resolveImportFromCurrent(rawSpec);
        if (!target) return;

        if (target === scope.currentNode) {
          if (scope.allowSelfEdge) {
            context.report({
              node: sourceNode ?? astNode,
              messageId: options.messageId,
              data: { cycle: `${scope.currentNode} -> ${scope.currentNode}` },
            });
          }
          return;
        }

        const adj = getOrBuildCachedGraph(scope.cacheKey, () => scope.buildAdjacencyGraph());
        const pathBack = findPathBack(adj, target, scope.currentNode);
        if (pathBack) {
          context.report({
            node: sourceNode ?? astNode,
            messageId: options.messageId,
            data: { cycle: [scope.currentNode, ...pathBack].join(" -> ") },
          });
        }
      };

      return {
        ImportDeclaration(node: AstNodeLike) {
          checkSourceNode(node, node.source as AstNodeLike | undefined);
        },
        ExportNamedDeclaration(node: AstNodeLike) {
          if (node.source) checkSourceNode(node, node.source as AstNodeLike | undefined);
        },
        ExportAllDeclaration(node: AstNodeLike) {
          checkSourceNode(node, node.source as AstNodeLike | undefined);
        },
      };
    },
  };
}
