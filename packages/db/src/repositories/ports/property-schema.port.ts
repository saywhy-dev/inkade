import type { PropertyFieldDefinition, SpacePropertySchema, TemplateId } from "@inkade/core";

export interface UpsertSpacePropertySchemaRecordInput {
  readonly spaceId?: string | null | undefined;
  readonly templateId?: TemplateId | string | null | undefined;
  readonly fields: readonly PropertyFieldDefinition[];
}

export interface PropertySchemaRepo {
  listSpacePropertySchemas(workspaceId: string): Promise<readonly SpacePropertySchema[]>;
  getSpacePropertySchema(
    workspaceId: string,
    target: {
      readonly spaceId?: string | null | undefined;
      readonly templateId?: TemplateId | string | null | undefined;
    },
  ): Promise<SpacePropertySchema | null>;
  upsertSpacePropertySchema(
    workspaceId: string,
    input: UpsertSpacePropertySchemaRecordInput,
    options?: { readonly id?: string | undefined },
  ): Promise<SpacePropertySchema>;
}
