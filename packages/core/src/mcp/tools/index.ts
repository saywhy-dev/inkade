import type { z } from "zod";
import {
  ADE_MCP_TOOL_DEFINITIONS,
  manageThreadBindingStrictSchema,
  type ManageThreadBindingStrictInput,
} from "./ade.ts";
import { ADMIN_MCP_TOOL_DEFINITIONS } from "./admin.ts";
import {
  ARTIFACTS_MCP_TOOL_DEFINITIONS,
  upsertDocumentArtifactStrictSchema,
  type UpsertDocumentArtifactStrictInput,
} from "./artifacts.ts";
import {
  COMMENTS_MCP_TOOL_DEFINITIONS,
  manageCommentStrictSchema,
  type ManageCommentStrictInput,
} from "./comments.ts";
import { CORE_MCP_TOOL_DEFINITIONS } from "./core.ts";
import { DOCS_READ_MCP_TOOL_DEFINITIONS } from "./docs-read.ts";
import { DOCS_WRITE_MCP_TOOL_DEFINITIONS } from "./docs-write.ts";
import {
  ENTITIES_MCP_TOOL_DEFINITIONS,
  manageEntityLinkStrictSchema,
  manageObjectStrictSchema,
  manageObjectTypeStrictSchema,
  type ManageEntityLinkStrictInput,
  type ManageObjectStrictInput,
  type ManageObjectTypeStrictInput,
} from "./entities.ts";
import { OUTLINE_MCP_TOOL_DEFINITIONS } from "./outline.ts";
import {
  PROJECTS_MCP_TOOL_DEFINITIONS,
  manageProjectStrictSchema,
  type ManageProjectStrictInput,
} from "./projects.ts";
import {
  TASKS_MCP_TOOL_DEFINITIONS,
  manageTaskStrictSchema,
  type ManageTaskStrictInput,
} from "./tasks.ts";

export const INKADE_TOOL_DEFINITIONS_BY_NAME = {
  ...CORE_MCP_TOOL_DEFINITIONS,
  ...DOCS_READ_MCP_TOOL_DEFINITIONS,
  ...DOCS_WRITE_MCP_TOOL_DEFINITIONS,
  ...OUTLINE_MCP_TOOL_DEFINITIONS,
  ...TASKS_MCP_TOOL_DEFINITIONS,
  ...PROJECTS_MCP_TOOL_DEFINITIONS,
  ...COMMENTS_MCP_TOOL_DEFINITIONS,
  ...ENTITIES_MCP_TOOL_DEFINITIONS,
  ...ADE_MCP_TOOL_DEFINITIONS,
  ...ARTIFACTS_MCP_TOOL_DEFINITIONS,
  ...ADMIN_MCP_TOOL_DEFINITIONS,
} as const;

export type InkadeMcpToolName = keyof typeof INKADE_TOOL_DEFINITIONS_BY_NAME;

export const INKADE_TOOL_DEFINITIONS = Object.values(INKADE_TOOL_DEFINITIONS_BY_NAME) as readonly (
  typeof INKADE_TOOL_DEFINITIONS_BY_NAME[InkadeMcpToolName]
)[];

export const INKADE_MCP_TOOL_NAMES = Object.keys(
  INKADE_TOOL_DEFINITIONS_BY_NAME,
) as readonly InkadeMcpToolName[];

export type InkadeToolArgsMap = {
  readonly [K in InkadeMcpToolName]: z.infer<
    (typeof INKADE_TOOL_DEFINITIONS_BY_NAME)[K]["inputSchema"]
  >;
};

export type InkadeToolStrictArgsMap = {
  readonly [K in InkadeMcpToolName]: (typeof INKADE_TOOL_DEFINITIONS_BY_NAME)[K] extends {
    readonly strictInputSchema?: z.ZodType<infer TStrict> | undefined;
  }
    ? unknown extends TStrict
      ? InkadeToolArgsMap[K]
      : TStrict
    : InkadeToolArgsMap[K];
};

/**
 * Compile-time output contract map derived directly from each tool's Zod `outputSchema`.
 * Binding `McpToolHandlerMap` to `InkadeToolOutputMap[K]` guarantees handler return shapes
 * cannot silently drift from the advertised MCP 2025/2026 `outputSchema`.
 */
export type InkadeToolOutputMap = {
  readonly [K in InkadeMcpToolName]: z.input<
    (typeof INKADE_TOOL_DEFINITIONS_BY_NAME)[K]["outputSchema"]
  >;
};

export {
  manageCommentStrictSchema,
  manageEntityLinkStrictSchema,
  manageObjectStrictSchema,
  manageObjectTypeStrictSchema,
  manageProjectStrictSchema,
  manageTaskStrictSchema,
  manageThreadBindingStrictSchema,
  upsertDocumentArtifactStrictSchema,
  type ManageCommentStrictInput,
  type ManageEntityLinkStrictInput,
  type ManageObjectStrictInput,
  type ManageObjectTypeStrictInput,
  type ManageProjectStrictInput,
  type ManageTaskStrictInput,
  type ManageThreadBindingStrictInput,
  type UpsertDocumentArtifactStrictInput,
};
