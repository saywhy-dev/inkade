import { z } from "zod";
import type { ScopeTargetEntityType, TokenPermission } from "../types/index.ts";
import { mcpOutputObject } from "./schemas.ts";
import type { McpToolset } from "./toolsets.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const INKADE_TOOL_ACTION_CATEGORIES = /*#__PURE__*/ defineLiteralSet([
  "read",
  "write",
  "ui",
  "remove",
  "governance",
]);
export type InkadeToolActionCategory = (typeof INKADE_TOOL_ACTION_CATEGORIES.values)[number];

export interface InkadeToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

export interface InkadeToolDefinition<
  TName extends string = string,
  TShape extends z.ZodRawShape = z.ZodRawShape,
  TOutShape extends z.ZodRawShape = z.ZodRawShape,
  TStrict = unknown,
> {
  readonly name: `inkade_${TName}`;
  readonly mcpName: TName;
  readonly title: string;
  readonly toolset: McpToolset;
  readonly description: string;
  readonly whenToUse: string;
  readonly requiredPermission: TokenPermission;
  readonly requiredEntityTypes?: readonly ScopeTargetEntityType[] | undefined;
  readonly actionCategory: InkadeToolActionCategory;
  readonly mutating: boolean;
  readonly inputShape: TShape;
  readonly inputSchema: z.ZodObject<TShape>;
  readonly strictInputSchema?: z.ZodType<TStrict> | undefined;
  readonly outputSchema: z.ZodObject<TOutShape>;
  readonly annotations: InkadeToolAnnotations;
}

export function defineToolDefinition<
  const TName extends string,
  TShape extends z.ZodRawShape,
  TOutShape extends z.ZodRawShape,
  TStrict = z.output<z.ZodObject<TShape>>,
>(spec: {
  readonly mcpName: TName;
  readonly title: string;
  readonly toolset: McpToolset;
  readonly description: string;
  readonly whenToUse: string;
  readonly requiredPermission: TokenPermission;
  readonly requiredEntityTypes?: readonly ScopeTargetEntityType[] | undefined;
  readonly actionCategory: InkadeToolActionCategory;
  readonly mutating: boolean;
  readonly inputShape: TShape;
  readonly refineInput?: (schema: z.ZodObject<TShape>) => z.ZodObject<TShape>;
  readonly strictInputSchema?: z.ZodType<TStrict> | undefined;
  readonly outputShape: TOutShape;
  readonly destructiveHint?: boolean | undefined;
  readonly idempotentHint?: boolean | undefined;
  readonly openWorldHint: boolean;
}): InkadeToolDefinition<TName, TShape, TOutShape, TStrict> {
  const baseInputSchema = z.object(spec.inputShape);
  const inputSchema = spec.refineInput ? spec.refineInput(baseInputSchema) : baseInputSchema;

  return {
    name: `inkade_${spec.mcpName}`,
    mcpName: spec.mcpName,
    title: spec.title,
    toolset: spec.toolset,
    description: spec.description,
    whenToUse: spec.whenToUse,
    requiredPermission: spec.requiredPermission,
    ...(spec.requiredEntityTypes ? { requiredEntityTypes: spec.requiredEntityTypes } : {}),
    actionCategory: spec.actionCategory,
    mutating: spec.mutating,
    inputShape: spec.inputShape,
    inputSchema,
    ...(spec.strictInputSchema ? { strictInputSchema: spec.strictInputSchema } : {}),
    outputSchema: mcpOutputObject(spec.outputShape),
    annotations: {
      readOnlyHint: !spec.mutating,
      destructiveHint: spec.destructiveHint ?? false,
      idempotentHint: spec.idempotentHint ?? !spec.mutating,
      openWorldHint: spec.openWorldHint,
    },
  };
}
