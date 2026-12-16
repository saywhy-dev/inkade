import { createAdeWakeHandlers } from "./handlers/ade-wake.ts";
import { createArtifactAdminHandlers } from "./handlers/artifacts-admin.ts";
import { createCommentHandlers } from "./handlers/comments.ts";
import { createCoreSpaceHandlers } from "./handlers/core-spaces.ts";
import { createDocsPacksHandlers } from "./handlers/docs-packs.ts";
import { createEntityHandlers } from "./handlers/entities.ts";
import { createObjectHandlers } from "./handlers/objects.ts";
import { createOutlineTaskHandlers } from "./handlers/outline-tasks.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./handlers/types.ts";
import { createWorkItemHandlers } from "./handlers/work-items.ts";

export type { McpToolExecutionDeps, McpToolHandlerMap };

export function createMcpToolHandlers(deps: McpToolExecutionDeps): McpToolHandlerMap {
  return {
    ...createCoreSpaceHandlers(deps),
    ...createDocsPacksHandlers(deps),
    ...createOutlineTaskHandlers(deps),
    ...createWorkItemHandlers(deps),
    ...createCommentHandlers(deps),
    ...createEntityHandlers(deps),
    ...createObjectHandlers(deps),
    ...createAdeWakeHandlers(deps),
    ...createArtifactAdminHandlers(deps),
  };
}
