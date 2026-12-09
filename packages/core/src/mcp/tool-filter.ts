import { PERMISSION_RANK } from "../scope.ts";
import type { DocumentKind, TokenPermission, TokenScope } from "../types/index.ts";
import type { McpToolset } from "./toolsets.ts";

export interface ScopeFilterableTool {
  readonly requiredPermission: TokenPermission;
  readonly requiredKinds?: readonly DocumentKind[] | undefined;
}

export interface ToolsetFilterableTool<TName extends string = string> extends ScopeFilterableTool {
  readonly mcpName: TName;
  readonly toolset: McpToolset;
}

/**
 * Checks whether a single tool definition is permitted under the caller's TokenScope
 * (permission rank + optional allowedKinds intersection).
 */
export function isToolPermittedByScope(
  scope: Pick<TokenScope, "permission" | "allowedKinds">,
  tool: ScopeFilterableTool,
): boolean {
  if (PERMISSION_RANK[tool.requiredPermission] > PERMISSION_RANK[scope.permission]) {
    return false;
  }
  // `allowedKinds !== undefined` is restricted. An empty array is the documented zero-scope deny-all
  // (`evaluateScopeAccess` / `hasEmptyWriteScope`), so no tool survives it — including kind-less
  // space/admin writes that would otherwise slip past the kind intersection below.
  if (scope.allowedKinds !== undefined) {
    if (scope.allowedKinds.length === 0) return false;
    if (tool.requiredKinds && tool.requiredKinds.length > 0) {
      const allowedSet = new Set<DocumentKind>(scope.allowedKinds);
      if (!tool.requiredKinds.some((kind) => allowedSet.has(kind))) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Filters tool definitions permitted for the given token scope's permission level & allowed kinds.
 */
export function filterToolSpecsByScope<T extends ScopeFilterableTool>(
  scope: Pick<TokenScope, "permission" | "allowedKinds">,
  tools: readonly T[],
): readonly T[] {
  return tools.filter((tool) => isToolPermittedByScope(scope, tool));
}

/**
 * Filters tool definitions belonging to the requested active McpToolsets.
 */
export function filterToolSpecsByToolsets<T extends Pick<ToolsetFilterableTool, "toolset">>(
  toolsets: readonly McpToolset[],
  tools: readonly T[],
): readonly T[] {
  const allowed = new Set<McpToolset>(toolsets);
  return tools.filter((tool) => allowed.has(tool.toolset));
}

/**
 * Computes visible tools and hidden tool partitions for a given caller scope & requested toolsets.
 */
export function selectVisibleMcpTools<
  TName extends string,
  T extends ToolsetFilterableTool<TName>,
>(
  scope: Pick<TokenScope, "permission" | "allowedKinds">,
  toolsets: readonly McpToolset[],
  tools: readonly T[],
): {
  readonly visible: readonly T[];
  readonly hiddenByScope: ReadonlySet<T["mcpName"]>;
  readonly hiddenByToolset: ReadonlySet<T["mcpName"]>;
} {
  const toolsetSet = new Set<McpToolset>(toolsets);
  const visible: T[] = [];
  const hiddenByScope = new Set<T["mcpName"]>();
  const hiddenByToolset = new Set<T["mcpName"]>();

  for (const tool of tools) {
    if (!isToolPermittedByScope(scope, tool)) {
      hiddenByScope.add(tool.mcpName);
      continue;
    }
    if (!toolsetSet.has(tool.toolset)) {
      hiddenByToolset.add(tool.mcpName);
      continue;
    }
    visible.push(tool);
  }

  return { visible, hiddenByScope, hiddenByToolset };
}
