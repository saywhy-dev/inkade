import { createAdeWakeHandlers } from "./handlers/ade-wake.ts";
import { createArtifactAdminHandlers } from "./handlers/artifacts-admin.ts";
import { createCoreSpaceHandlers } from "./handlers/core-spaces.ts";
import { createDocsPacksHandlers } from "./handlers/docs-packs.ts";
import { createHighlightHandlers } from "./handlers/highlights.ts";
import { createOutlineTaskHandlers } from "./handlers/outline-tasks.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./handlers/types.ts";

export type { McpToolExecutionDeps, McpToolHandlerMap };

export function createMcpToolHandlers(deps: McpToolExecutionDeps): McpToolHandlerMap {
  return {
    ...createCoreSpaceHandlers(deps),
    ...createDocsPacksHandlers(deps),
    ...createOutlineTaskHandlers(deps),
    ...createHighlightHandlers(deps),
    ...createAdeWakeHandlers(deps),
    ...createArtifactAdminHandlers(deps),
  };
}
