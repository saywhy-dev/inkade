import type {
  PropertyFieldDefinition,
  SpacePropertySchema,
  TemplateId,
  WorkspaceId,
} from "@inkade/core";

export interface UpsertSpacePropertySchemaRecordInput {
  readonly spaceId?: string | null | undefined;
  readonly templateId?: TemplateId | string | null | undefined;
  readonly fields: readonly PropertyFieldDefinition[];
}

export interface PropertySchemaRepo {
  listSpacePropertySchemas(workspaceId: string): Promise<readonly SpacePropertySchema[]>;
  getSpacePropertySchema(
    workspaceId: WorkspaceId,
    target: {
      readonly spaceId?: string | null | undefined;
      readonly templateId?: TemplateId | string | null | undefined;
    },
  ): Promise<SpacePropertySchema | null>;
  upsertSpacePropertySchema(
    workspaceId: WorkspaceId,
    input: UpsertSpacePropertySchemaRecordInput,
    options?: { readonly id?: string | undefined },
  ): Promise<SpacePropertySchema>;
}
