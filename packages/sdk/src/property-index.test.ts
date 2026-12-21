import { describe, expect, test } from "bun:test";
import {
  asEntityPropertySchemaId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asTemplateId,
  asWorkspaceId,
  type EntityPropertySchema,
} from "@inkade/core";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import { derivePropertyIndex } from "./property-index.ts";

describe("derivePropertyIndex (pure client-side projection)", () => {
  const workspaceId = asWorkspaceId("ws_1");
  const rootSpaceId = asSpaceId("spc_root");
  const childSpaceId = asSpaceId("spc_child");
  const projectId = asProjectId("prj_1");

  const schemas: EntityPropertySchema[] = [
    {
      id: asEntityPropertySchemaId("eps_ws"),
      workspaceId,
      spaceId: null,
      entityType: "task",
      scopeType: "workspace",
      scopeId: null,
      schemaVersion: 1,
      updatedAt: "2026-12-10T00:00:00.000Z",
      fields: [
        {
          key: "effort",
          label: "Effort",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
        {
          key: "area",
          label: "Area",
          type: "select",
          options: [
            { value: "backend", label: "Backend" },
            { value: "sdk", label: "SDK" },
          ],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
    },
    {
      id: asEntityPropertySchemaId("eps_prj"),
      workspaceId,
      spaceId: childSpaceId,
      entityType: "task",
      scopeType: "project",
      scopeId: projectId,
      schemaVersion: 3,
      updatedAt: "2026-12-10T01:00:00.000Z",
      fields: [
        {
          key: "area",
          label: "Area Override",
          type: "multi_select",
          options: [
            { value: "kernel", label: "Kernel" },
            { value: "sdk", label: "SDK" },
          ],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
        {
          key: "shipped",
          label: "Shipped",
          type: "checkbox",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
    },
  ];

  test("derives fixed-point numeric, multi_select, and checkbox rows from StoredSyncEntity with inheritance override", () => {
    const entity: StoredSyncEntity = {
      key: "task:tsk_1",
      entityType: "task",
      entityId: "tsk_1",
      spaceId: childSpaceId,
      scopeRootType: "task",
      scopeRootId: "tsk_1",
      syncSeq: 12,
      version: 2,
      updatedAt: "2026-12-10T02:00:00.000Z",
      data: {
        id: asTaskId("tsk_1"),
        workspaceId,
        spaceId: childSpaceId,
        projectId,
        properties: {
          effort: 2.5,
          area: ["Kernel", "sdk"],
          shipped: true,
        },
      },
    };

    const rows = derivePropertyIndex(entity, schemas, {
      spaceChainIds: [rootSpaceId, childSpaceId],
    });

    expect(rows).toEqual([
      {
        workspaceId,
        spaceId: childSpaceId,
        entityType: "task",
        entityId: "tsk_1",
        fieldKey: "effort",
        valueIndex: 0,
        valueText: null,
        valueNum: 2.5,
        valueNumInt: 25000,
        valueDate: null,
        valueBool: null,
        schemaVersion: 3,
        updatedAt: "2026-12-10T02:00:00.000Z",
      },
      {
        workspaceId,
        spaceId: childSpaceId,
        entityType: "task",
        entityId: "tsk_1",
        fieldKey: "area",
        valueIndex: 0,
        valueText: "kernel",
        valueNum: null,
        valueNumInt: null,
        valueDate: null,
        valueBool: null,
        schemaVersion: 3,
        updatedAt: "2026-12-10T02:00:00.000Z",
      },
      {
        workspaceId,
        spaceId: childSpaceId,
        entityType: "task",
        entityId: "tsk_1",
        fieldKey: "area",
        valueIndex: 1,
        valueText: "sdk",
        valueNum: null,
        valueNumInt: null,
        valueDate: null,
        valueBool: null,
        schemaVersion: 3,
        updatedAt: "2026-12-10T02:00:00.000Z",
      },
      {
        workspaceId,
        spaceId: childSpaceId,
        entityType: "task",
        entityId: "tsk_1",
        fieldKey: "shipped",
        valueIndex: 0,
        valueText: null,
        valueNum: null,
        valueNumInt: null,
        valueDate: null,
        valueBool: true,
        schemaVersion: 3,
        updatedAt: "2026-12-10T02:00:00.000Z",
      },
    ]);
  });

  test("supports explicit schema layers and returns empty array when properties are absent", () => {
    const empty = derivePropertyIndex(
      {
        id: "doc_1",
        entityType: "document",
        workspaceId,
        spaceId: rootSpaceId,
        properties: null,
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
      {
        workspace: [
          {
            key: "due",
            label: "Due",
            type: "date",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
        ],
      },
    );
    expect(empty).toEqual([]);

    const rows = derivePropertyIndex(
      {
        id: "doc_1",
        entityType: "document",
        workspaceId,
        spaceId: rootSpaceId,
        properties: { due: "2026-12-31" },
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
      {
        workspace: [
          {
            key: "due",
            label: "Due",
            type: "date",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
        ],
      },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.valueDate).toBe("2026-12-31");
  });

  test("P2-3: template-scoped property schemas do not match when templateId is omitted", () => {
    const tplId = asTemplateId("tpl_alpha");
    const tplSchema: EntityPropertySchema = {
      id: asEntityPropertySchemaId("eps_tpl"),
      workspaceId,
      spaceId: null,
      entityType: "document",
      scopeType: "template",
      scopeId: tplId,
      schemaVersion: 1,
      updatedAt: "2026-12-10T00:00:00.000Z",
      fields: [
        {
          key: "templateField",
          label: "Template Field",
          type: "text",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
    };
    const docEntity = {
      id: "doc_tpl_test",
      entityType: "document" as const,
      workspaceId,
      spaceId: rootSpaceId,
      properties: { templateField: "hello" },
      updatedAt: "2026-12-10T00:00:00.000Z",
    };

    expect(derivePropertyIndex(docEntity, [tplSchema])).toEqual([]);
    expect(derivePropertyIndex(docEntity, [tplSchema], { templateId: null })).toEqual([]);
    expect(derivePropertyIndex(docEntity, [tplSchema], { templateId: asTemplateId("tpl_other") })).toEqual([]);
    const matched = derivePropertyIndex(docEntity, [tplSchema], { templateId: tplId });
    expect(matched).toHaveLength(1);
    expect(matched[0]?.fieldKey).toBe("templateField");
    expect(matched[0]?.valueText).toBe("hello");
  });

  test("falls back to data.spaceId, ignores null-scoped schemas, and enforces scope precedence regardless of array order", () => {
    const nullSpaceSchema: EntityPropertySchema = {
      id: asEntityPropertySchemaId("eps_null_space"),
      workspaceId,
      spaceId: null,
      entityType: "task",
      scopeType: "space",
      scopeId: null,
      schemaVersion: 1,
      updatedAt: "2026-12-10T00:00:00.000Z",
      fields: [
        {
          key: "orphanSpace",
          label: "Orphan Space",
          type: "text",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
    };
    const nullProjectSchema: EntityPropertySchema = {
      ...nullSpaceSchema,
      id: asEntityPropertySchemaId("eps_null_prj"),
      scopeType: "project",
      scopeId: null,
      fields: [
        {
          key: "orphanProject",
          label: "Orphan Project",
          type: "text",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
    };
    const storedWithRecordSpace: StoredSyncEntity = {
      key: "task:tsk_space_fb",
      entityType: "task",
      entityId: "tsk_space_fb",
      spaceId: null,
      scopeRootType: "task",
      scopeRootId: "tsk_space_fb",
      syncSeq: 1,
      version: 1,
      updatedAt: "2026-12-10T02:00:00.000Z",
      data: {
        id: asTaskId("tsk_space_fb"),
        workspaceId,
        spaceId: childSpaceId,
        projectId,
        properties: {
          area: ["kernel"],
          orphanSpace: "skip",
          orphanProject: "skip",
        },
      },
    };

    // Reverse schema order so project schema appears before workspace schema
    const rows = derivePropertyIndex(storedWithRecordSpace, [
      schemas[1]!,
      schemas[0]!,
      nullSpaceSchema,
      nullProjectSchema,
    ]);
    expect(rows.map((r) => [r.spaceId, r.fieldKey, r.valueText])).toEqual([
      [childSpaceId, "area", "kernel"],
    ]);

    const noProjectRows = derivePropertyIndex(
      {
        id: "tsk_no_prj",
        entityType: "task",
        workspaceId,
        spaceId: childSpaceId,
        projectId: null,
        properties: { orphanProject: "skip" },
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
      [nullProjectSchema],
    );
    expect(noProjectRows).toEqual([]);
  });
});
