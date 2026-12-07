import { and, desc, eq } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  type SpacePropertySchema,
  type TemplateId,
} from "@inkade/core";
import { documentTemplates, spacePropertySchemas, spaces } from "../../schema/sqlite.ts";
import type {
  PropertySchemaRepo,
  UpsertSpacePropertySchemaRecordInput,
} from "../ports/property-schema.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { mapSpacePropertySchemaRow } from "./mappers/index.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

export class SqlitePropertySchemaRepo implements PropertySchemaRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listSpacePropertySchemas(workspaceId: string): Promise<readonly SpacePropertySchema[]> {
    return syncToPromise(() => {
      const rows = this.ctx.db
        .select()
        .from(spacePropertySchemas)
        .where(eq(spacePropertySchemas.workspaceId, workspaceId))
        .orderBy(desc(spacePropertySchemas.updatedAt))
        .all();
      return rows.map(mapSpacePropertySchemaRow);
    });
  }

  getSpacePropertySchema(
    workspaceId: string,
    target: {
      readonly spaceId?: string | null | undefined;
      readonly templateId?: TemplateId | string | null | undefined;
    },
  ): Promise<SpacePropertySchema | null> {
    return syncToPromise(() => {
      const hasSpace = Boolean(target.spaceId);
      const hasTemplate = Boolean(target.templateId);
      if (hasSpace === hasTemplate) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          "Specify either spaceId or templateId to resolve a property schema",
        );
      }
      const row = hasSpace
        ? this.ctx.db
            .select()
            .from(spacePropertySchemas)
            .where(
              and(
                eq(spacePropertySchemas.workspaceId, workspaceId),
                eq(spacePropertySchemas.spaceId, target.spaceId!),
              ),
            )
            .get()
        : this.ctx.db
            .select()
            .from(spacePropertySchemas)
            .where(
              and(
                eq(spacePropertySchemas.workspaceId, workspaceId),
                eq(spacePropertySchemas.templateId, target.templateId!),
              ),
            )
            .get();
      return row ? mapSpacePropertySchemaRow(row) : null;
    });
  }

  upsertSpacePropertySchema(
    workspaceId: string,
    input: UpsertSpacePropertySchemaRecordInput,
    options?: { readonly id?: string | undefined },
  ): Promise<SpacePropertySchema> {
    return this.ctx.tx.runAtomic(() => {
      const hasSpace = Boolean(input.spaceId);
      const hasTemplate = Boolean(input.templateId);
      if (hasSpace === hasTemplate) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          "Specify either spaceId or templateId when saving a property schema",
        );
      }

      if (hasSpace) {
        const space = this.ctx.db
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, input.spaceId!)))
          .get();
        if (!space) {
          throw new InkadeError("NOT_FOUND", `Space "${input.spaceId}" not found`);
        }
      } else {
        const template = this.ctx.db
          .select({ id: documentTemplates.id })
          .from(documentTemplates)
          .where(
            and(
              eq(documentTemplates.workspaceId, workspaceId),
              eq(documentTemplates.id, input.templateId!),
            ),
          )
          .get();
        if (!template) {
          throw new InkadeError("NOT_FOUND", `Template "${input.templateId}" not found`);
        }
      }

      const existing = hasSpace
        ? this.ctx.db
            .select()
            .from(spacePropertySchemas)
            .where(
              and(
                eq(spacePropertySchemas.workspaceId, workspaceId),
                eq(spacePropertySchemas.spaceId, input.spaceId!),
              ),
            )
            .get()
        : this.ctx.db
            .select()
            .from(spacePropertySchemas)
            .where(
              and(
                eq(spacePropertySchemas.workspaceId, workspaceId),
                eq(spacePropertySchemas.templateId, input.templateId!),
              ),
            )
            .get();

      const ts = nowIso();
      const fieldsJson = JSON.stringify(input.fields);
      if (existing) {
        this.ctx.db
          .update(spacePropertySchemas)
          .set({ fieldsJson, updatedAt: ts })
          .where(eq(spacePropertySchemas.id, existing.id))
          .run();
        recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
          {
            entityType: "space_property_schema",
            entityId: existing.id,
            op: "put",
            spaceId: existing.spaceId,
            occurredAt: ts,
          },
        ]);
        return mapSpacePropertySchemaRow({ ...existing, fieldsJson, updatedAt: ts });
      }

      const row: typeof spacePropertySchemas.$inferSelect = {
        id: options?.id ?? createId(ID_PREFIXES.spacePropertySchema),
        workspaceId,
        spaceId: input.spaceId ?? null,
        templateId: input.templateId ?? null,
        fieldsJson,
        updatedAt: ts,
      };
      this.ctx.db.insert(spacePropertySchemas).values(row).run();
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "space_property_schema",
          entityId: row.id,
          op: "put",
          spaceId: row.spaceId,
          occurredAt: ts,
        },
      ]);
      return mapSpacePropertySchemaRow(row);
    });
  }
}
