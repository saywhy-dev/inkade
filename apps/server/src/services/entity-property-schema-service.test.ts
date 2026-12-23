import { afterEach, describe, expect, test } from "bun:test";
import { asSpaceId, asTemplateId, asUserId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  cleanupAllTestServers,
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
} from "../test/harness.ts";

afterEach(cleanupAllTestServers);

describe("EntityPropertySchemaService explicit spaceId & template null-space handling", () => {
  test("allows template property schemas with spaceId: null or omitted", async () => {
    const { instance } = await createTestApp();
    const owner = makeOwnerPrincipal();
    const templateId = asTemplateId("tpl_schema_null_space");

    const withNull = await instance.services.entityPropertySchema.upsertSchema(owner, {
      entityType: "document",
      scopeType: "template",
      scopeId: templateId,
      spaceId: null,
      fields: [{ key: "stage", label: "Stage", type: "text", options: [] }],
    });
    expect(withNull.scopeType).toBe("template");
    expect(withNull.scopeId).toBe(templateId);
    expect(withNull.spaceId).toBeNull();

    const withOmitted = await instance.services.entityPropertySchema.upsertSchema(owner, {
      entityType: "document",
      scopeType: "template",
      scopeId: asTemplateId("tpl_schema_omitted_space"),
      fields: [{ key: "owner", label: "Owner", type: "text", options: [] }],
    });
    expect(withOmitted.scopeType).toBe("template");
    expect(withOmitted.spaceId).toBeNull();
  });

  test("rejects explicit cross-workspace, archived, and unauthorized spaceId values", async () => {
    const { instance } = await createTestApp();
    const owner = makeOwnerPrincipal();

    const otherWorkspace = await instance.kernel.workspaceAuth.createWorkspace({
      name: "Other Workspace",
      slug: "other-ws-schema-test",
      ownerUserId: asUserId("usr_foreign_owner"),
    });
    const foreignSpace = await instance.kernel.workspaceAuth.createSpace(otherWorkspace.id, {
      name: "Foreign Space",
      parentId: null,
    });

    const archivedSpace = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      name: "Archived Space",
    });
    await instance.kernel.workspaceAuth.archiveSpace(owner.workspaceId, archivedSpace.id);

    const allowedSpace = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      name: "Allowed Space",
    });
    const restrictedSpace = await instance.kernel.workspaceAuth.createSpace(owner.workspaceId, {
      name: "Restricted Space",
    });

    const sampleFields = [{ key: "priorityTag", label: "Priority Tag", type: "text" as const, options: [] }];

    // Cross-workspace spaceId rejected for template and space scopes.
    await expectInkadeError(
      instance.services.entityPropertySchema.upsertSchema(owner, {
        entityType: "document",
        scopeType: "template",
        scopeId: asTemplateId("tpl_foreign_space"),
        spaceId: foreignSpace.id,
        fields: sampleFields,
      }),
      { status: 404, code: "NOT_FOUND" },
    );

    await expectInkadeError(
      instance.services.entityPropertySchema.upsertSchema(owner, {
        entityType: "document",
        scopeType: "space",
        scopeId: allowedSpace.id,
        spaceId: asSpaceId(foreignSpace.id),
        fields: sampleFields,
      }),
      { status: 404, code: "NOT_FOUND" },
    );

    // Archived spaceId rejected for template and space scopes.
    await expectInkadeError(
      instance.services.entityPropertySchema.upsertSchema(owner, {
        entityType: "document",
        scopeType: "template",
        scopeId: asTemplateId("tpl_archived_space"),
        spaceId: archivedSpace.id,
        fields: sampleFields,
      }),
      { status: 409, code: "CONFLICT" },
    );

    await expectInkadeError(
      instance.services.entityPropertySchema.upsertSchema(owner, {
        entityType: "document",
        scopeType: "space",
        scopeId: archivedSpace.id,
        spaceId: archivedSpace.id,
        fields: sampleFields,
      }),
      { status: 409, code: "CONFLICT" },
    );

    // Explicit spaceId without write permission rejected.
    const scopedWriter = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [allowedSpace.id],
      },
      { workspaceId: owner.workspaceId },
    );
    await expectInkadeError(
      instance.services.entityPropertySchema.upsertSchema(scopedWriter, {
        entityType: "document",
        scopeType: "space",
        scopeId: allowedSpace.id,
        spaceId: restrictedSpace.id,
        fields: sampleFields,
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    // Active authorized explicit spaceId still succeeds.
    const valid = await instance.services.entityPropertySchema.upsertSchema(owner, {
      entityType: "document",
      scopeType: "template",
      scopeId: asTemplateId("tpl_valid_active_space"),
      spaceId: DEFAULT_SPACE_IDS.research,
      fields: sampleFields,
    });
    expect(valid.spaceId).toBe(DEFAULT_SPACE_IDS.research);
  });
});
