import { z } from "zod";
import {
  spaceIdSchema,
  spacePropertySchemaIdSchema,
  templateIdSchema,
  type SpaceId,
  type SpacePropertySchemaId,
  type TemplateId,
  type WorkspaceId,
} from "../ids.ts";
import { documentKindSchema, sortDirectionSchema } from "./common.ts";
import type { DocumentSummary } from "./document.ts";

export const PROPERTY_FIELD_TYPES = [
  "text",
  "number",
  "select",
  "multi_select",
  "date",
  "checkbox",
  "url",
  "relation_doc",
] as const;
export type PropertyFieldType = (typeof PROPERTY_FIELD_TYPES)[number];
export const propertyFieldTypeSchema = z.enum(PROPERTY_FIELD_TYPES);

export const PROPERTY_OPTION_COLORS = [
  "indigo",
  "blue",
  "teal",
  "emerald",
  "amber",
  "orange",
  "rose",
  "pink",
  "violet",
  "slate",
] as const;
export type PropertyOptionColor = (typeof PROPERTY_OPTION_COLORS)[number];
export const propertyOptionColorSchema = z.enum(PROPERTY_OPTION_COLORS);

export const PROPERTY_NUMBER_FORMATS = ["plain", "percent", "currency", "unit"] as const;
export type PropertyNumberFormat = (typeof PROPERTY_NUMBER_FORMATS)[number];
export const propertyNumberFormatSchema = z.enum(PROPERTY_NUMBER_FORMATS);

export const PROPERTY_KEY_REGEX = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;

export const propertyFieldOptionSchema = z.object({
  value: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(80),
  color: propertyOptionColorSchema.optional(),
});
export type PropertyFieldOption = z.infer<typeof propertyFieldOptionSchema>;

export const propertyFieldDefaultValueSchema = z
  .union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()])
  .optional();
export type PropertyFieldDefaultValue = z.infer<typeof propertyFieldDefaultValueSchema>;

export const propertyFieldDefinitionSchema = z.object({
  key: z
    .string()
    .trim()
    .regex(
      PROPERTY_KEY_REGEX,
      "Property key must start with a letter or '_' and contain only letters, digits, '_' or '-'",
    ),
  label: z.string().trim().min(1).max(80),
  type: propertyFieldTypeSchema,
  options: z.array(propertyFieldOptionSchema).max(100).default([]),
  numberFormat: propertyNumberFormatSchema.optional(),
  numberUnit: z.string().trim().max(16).optional(),
  defaultValue: propertyFieldDefaultValueSchema,
  showInTable: z.boolean().default(true),
  showInCard: z.boolean().default(true),
  requiredByAgent: z.boolean().default(false),
});
export type PropertyFieldDefinitionInput = z.input<typeof propertyFieldDefinitionSchema>;
export type PropertyFieldDefinition = z.infer<typeof propertyFieldDefinitionSchema>;

export interface SpacePropertySchema {
  readonly id: SpacePropertySchemaId;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId | null;
  readonly templateId: TemplateId | null;
  readonly fields: readonly PropertyFieldDefinition[];
  readonly updatedAt: string;
}

export const spacePropertySchemaFieldsArraySchema = z
  .array(propertyFieldDefinitionSchema)
  .max(60)
  .superRefine((fields, ctx) => {
    const seen = new Set<string>();
    fields.forEach((field, idx) => {
      const normalizedKey = field.key.trim();
      if (seen.has(normalizedKey)) {
        ctx.addIssue({
          code: "custom",
          path: [idx, "key"],
          message: `Duplicate property schema key "${normalizedKey}"`,
        });
      }
      seen.add(normalizedKey);
    });
  });

export const upsertSpacePropertySchemaInputSchema = z.object({
  templateId: templateIdSchema.nullable().optional(),
  fields: spacePropertySchemaFieldsArraySchema,
});
export type UpsertSpacePropertySchemaInput = z.input<typeof upsertSpacePropertySchemaInputSchema>;
export type ParsedUpsertSpacePropertySchemaInput = z.infer<
  typeof upsertSpacePropertySchemaInputSchema
>;

export interface PropertyValidationIssue {
  readonly key: string;
  readonly code:
    | "invalid_type"
    | "invalid_url"
    | "invalid_date"
    | "unknown_option"
    | "missing_required";
  readonly message: string;
}

export interface PropertySchemaValidationResult {
  readonly valid: boolean;
  readonly normalizedProperties: Record<string, unknown>;
  readonly errors: readonly PropertyValidationIssue[];
  readonly warnings: readonly PropertyValidationIssue[];
  readonly missingRequired: readonly string[];
}

export const INKADE_VIEW_DISPLAY_MODES = ["table", "cards", "board"] as const;
export type InkadeViewDisplayMode = (typeof INKADE_VIEW_DISPLAY_MODES)[number];
export const inkadeViewDisplayModeSchema = z.enum(INKADE_VIEW_DISPLAY_MODES);

export const inkadeViewSortRuleSchema = z.object({
  field: z.string().trim().min(1).max(64),
  dir: sortDirectionSchema.default("desc"),
});
export type InkadeViewSortRule = z.infer<typeof inkadeViewSortRuleSchema>;

export const INKADE_VIEW_FILTER_OPS = [
  "eq",
  "neq",
  "contains",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
] as const;
export type InkadeViewFilterOp = (typeof INKADE_VIEW_FILTER_OPS)[number];

export const inkadeViewStructuredConditionSchema = z.object({
  op: z.enum(INKADE_VIEW_FILTER_OPS),
  value: z.unknown(),
});
export type InkadeViewStructuredCondition = z.infer<typeof inkadeViewStructuredConditionSchema>;

export const inkadeViewSpecSchema = z.object({
  mode: inkadeViewDisplayModeSchema.default("table"),
  spaceId: spaceIdSchema.optional(),
  kind: documentKindSchema.optional(),
  tag: z.string().trim().min(1).optional(),
  query: z.string().trim().optional(),
  pinnedOnly: z.boolean().optional(),
  unreadOnly: z.boolean().optional(),
  filter: z.record(z.string(), z.unknown()).optional(),
  columns: z.array(z.string().trim().min(1).max(64)).max(40).optional(),
  groupBy: z.string().trim().min(1).max(64).optional(),
  sort: z
    .union([inkadeViewSortRuleSchema, z.array(inkadeViewSortRuleSchema).max(5)])
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(24),
  offset: z.coerce.number().int().min(0).default(0),
});
export type InkadeViewSpecInput = z.input<typeof inkadeViewSpecSchema>;
export type InkadeViewSpec = z.infer<typeof inkadeViewSpecSchema>;

export const viewQueryRequestSchema = z.object({
  mode: inkadeViewDisplayModeSchema.optional(),
  spaceId: spaceIdSchema.optional(),
  kind: documentKindSchema.optional(),
  tag: z.string().trim().min(1).optional(),
  query: z.string().trim().optional(),
  pinnedOnly: z.boolean().optional(),
  unreadOnly: z.boolean().optional(),
  filter: z.record(z.string(), z.unknown()).optional(),
  columns: z.array(z.string().trim().min(1).max(64)).max(40).optional(),
  groupBy: z.string().trim().min(1).max(64).optional(),
  sort: z
    .union([inkadeViewSortRuleSchema, z.array(inkadeViewSortRuleSchema).max(5)])
    .optional(),
  sortRules: z.array(inkadeViewSortRuleSchema).max(5).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ViewQueryRequestInput = z.input<typeof viewQueryRequestSchema>;
export type ViewQueryRequest = z.infer<typeof viewQueryRequestSchema>;

export type ViewQueryDocumentItem = DocumentSummary & {
  readonly publicShareToken?: string | null | undefined;
};

export interface ViewQueryNumericAggregate {
  readonly field: string;
  readonly count: number;
  readonly sum: number;
  readonly avg: number;
}

export interface ViewQueryResponse {
  readonly documents: readonly ViewQueryDocumentItem[];
  readonly totalCount: number;
  readonly limit: number;
  readonly offset: number;
  readonly hasMore?: boolean | undefined;
  readonly schemaFields: readonly PropertyFieldDefinition[];
  readonly numericAggregates: readonly ViewQueryNumericAggregate[];
}

export const spacePropertySchemaMetaSchema = z.object({
  id: spacePropertySchemaIdSchema,
  spaceId: spaceIdSchema.nullable(),
  templateId: templateIdSchema.nullable(),
});
