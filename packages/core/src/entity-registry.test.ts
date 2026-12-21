import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  ALL_TAG_REFERENCE_SITES,
  CORE_ENTITY_TYPES,
  CVR_ROOT_ENTITY_TYPES,
  ENTITY_REGISTRY,
  ENTITY_TYPE_MANIFEST_HASH,
  SPACE_SCOPED_ENTITY_TYPES,
  WORKSPACE_SCOPED_ENTITY_TYPES,
  assertRegistryComplete,
  getEntityDescriptor,
  getEntitySyncMetadata,
  isKnownSyncEntityType,
  validateEntityRegistry,
  type EntityModuleDescriptor,
  type ValidateEntityRegistryInput,
} from "./entity-registry.ts";
import { fileURLToPath } from "node:url";
import { ID_PREFIXES } from "./ids-pure.ts";
import {
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  PROTOCOL_LITE_CLASS_A_ENTITY_TYPES,
  PROTOCOL_LITE_CLASS_B_ENTITY_TYPES,
  PROTOCOL_LITE_ENTITY_TYPES,
  PROTOCOL_LITE_ID_PREFIXES,
  PROTOCOL_LITE_MANIFEST_HASH,
  PROTOCOL_LITE_SYNC_PROTOCOL_VERSION,
} from "./protocol-lite.ts";
import {
  AUDIT_UNDO_PAYLOAD_MAX_BYTES,
  SYNC_CLASS_A_ENTITY_TYPES,
  SYNC_CLASS_B_ENTITY_TYPES,
  SYNC_DERIVED_ENTITY_TYPES,
  SYNC_ENTITY_TYPES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_SCHEMA_VERSION,
  TOKEN_SCOPE_FIELDS,
  auditUndoPayloadSchema,
  createEntityCommentInputSchema,
  createEntityLinkInputSchema,
  createProjectInputSchema,
  createTaskInputSchema,
  createWorkflowStateInputSchema,
  deleteWorkflowStateInputSchema,
  entityRefSchema,
  entityTypePatternSchema,
  tokenScopeSchema,
} from "./types/index.ts";

describe("@inkade/core EntityRegistry, protocol-lite & V3 foundation contracts", () => {
  test("assertRegistryComplete passes and aligns 1:1 with protocol-lite and i18n entities", async () => {
    expect(() => assertRegistryComplete()).not.toThrow();

    expect(SYNC_CLASS_A_ENTITY_TYPES.values).toHaveLength(18);
    expect(SYNC_CLASS_B_ENTITY_TYPES.values).toHaveLength(8);
    expect(SYNC_DERIVED_ENTITY_TYPES).toEqual(["entity_property_index"]);
    expect(SYNC_ENTITY_TYPES.values).toHaveLength(26);
    expect(CORE_ENTITY_TYPES.values).toHaveLength(27);

    expect(SYNC_MIN_PROTOCOL_VERSION).toBe(4);
    expect(SYNC_MAX_PROTOCOL_VERSION).toBe(4);
    expect(SYNC_SCHEMA_VERSION).toBe(4);
    expect(PROTOCOL_LITE_SYNC_PROTOCOL_VERSION).toBe(4);
    expect(LOCAL_SYNC_STORAGE_VERSION).toBe(4);
    expect(LEGACY_LOCAL_SYNC_STORAGE_VERSION).toBe(3);

    expect(ENTITY_TYPE_MANIFEST_HASH).toMatch(/^[0-9a-f]{64}$/);
    expect(ENTITY_TYPE_MANIFEST_HASH).toBe(PROTOCOL_LITE_MANIFEST_HASH);
    expect(PROTOCOL_LITE_CLASS_A_ENTITY_TYPES.values).toEqual(SYNC_CLASS_A_ENTITY_TYPES.values);
    expect(PROTOCOL_LITE_CLASS_B_ENTITY_TYPES.values).toEqual(SYNC_CLASS_B_ENTITY_TYPES.values);
    expect(PROTOCOL_LITE_ENTITY_TYPES.values).toEqual(SYNC_ENTITY_TYPES.values);
    expect(SYNC_CLASS_A_ENTITY_TYPES.values).toContain("object_type");
    expect(SYNC_CLASS_A_ENTITY_TYPES.values).toContain("object_blob");
    expect(SYNC_CLASS_A_ENTITY_TYPES.values).not.toContain("entity_attachment");

    const protocolLiteSource = await Bun.file(
      fileURLToPath(new URL("./protocol-lite.ts", import.meta.url)),
    ).text();
    const protocolLiteImports = new Bun.Transpiler({ loader: "ts" }).scanImports(
      protocolLiteSource,
    );
    expect(protocolLiteImports).toEqual([
      { kind: "import-statement", path: "./domain-literals.ts" },
    ]);
    const domainLiteralsSource = await Bun.file(
      fileURLToPath(new URL("./domain-literals.ts", import.meta.url)),
    ).text();
    expect(new Bun.Transpiler({ loader: "ts" }).scanImports(domainLiteralsSource)).toEqual([]);
    expect(protocolLiteSource).not.toMatch(/from\s+["']zod["']/i);

    for (const [k, v] of Object.entries(PROTOCOL_LITE_ID_PREFIXES)) {
      expect(ID_PREFIXES[k as keyof typeof ID_PREFIXES]).toBe(v);
    }

    for (const entityType of CORE_ENTITY_TYPES.values) {
      const descriptor = getEntityDescriptor(entityType);
      expect(descriptor.labelKey).toBe(`entities.${entityType}`);
    }
  });

  test("dependency tiers, CVR roots, scopes, and tag reference sites are accurately declared", () => {
    expect(ENTITY_REGISTRY.workspace.dependencyTier).toBe(0);
    expect(ENTITY_REGISTRY.object_type.dependencyTier).toBe(1);
    expect(ENTITY_REGISTRY.object_type.syncClass).toBe("A");
    expect(ENTITY_REGISTRY.object_type.supportsTagScope).toBe(false);
    expect(ENTITY_REGISTRY.object_type.spaceScoped).toBe(false);
    expect(ENTITY_REGISTRY.space.dependencyTier).toBe(1);
    expect(ENTITY_REGISTRY.workflow_state.dependencyTier).toBe(2);
    expect(ENTITY_REGISTRY.entity_property_schema.dependencyTier).toBe(2);
    expect(ENTITY_REGISTRY.document_template.dependencyTier).toBe(2);
    expect(ENTITY_REGISTRY.workspace_tag.dependencyTier).toBe(2);
    expect(ENTITY_REGISTRY.user_preferences.dependencyTier).toBe(2);
    expect(ENTITY_REGISTRY.project.dependencyTier).toBe(3);
    expect(ENTITY_REGISTRY.project_milestone.dependencyTier).toBe(4);
    expect(ENTITY_REGISTRY.document.dependencyTier).toBe(4);
    expect(ENTITY_REGISTRY.outline_node.dependencyTier).toBe(5);
    expect(ENTITY_REGISTRY.task.dependencyTier).toBe(5);
    expect(ENTITY_REGISTRY.entity_tag.dependencyTier).toBe(6);
    expect(ENTITY_REGISTRY.entity_comment.dependencyTier).toBe(6);
    expect(ENTITY_REGISTRY.entity_link.dependencyTier).toBe(6);
    expect(ENTITY_REGISTRY.object_blob.dependencyTier).toBe(6);
    expect(ENTITY_REGISTRY.task_reminder.dependencyTier).toBe(6);
    expect(ENTITY_REGISTRY.focus_session.dependencyTier).toBe(6);

    const customMeta = getEntitySyncMetadata("custom:media_asset");
    expect(customMeta).not.toBeNull();
    expect(customMeta?.syncClass).toBe("A");
    expect(customMeta?.supportsTagScope).toBe(true);
    expect(customMeta?.dependencyTier).toBe(4);
    expect(customMeta?.cvrRoot).toBe(true);
    expect(customMeta?.cascadeOnDelete.map((r) => r.entityType)).toEqual([
      "entity_tag",
      "entity_comment",
      "entity_link",
      "object_blob",
      "thread_binding",
    ]);
    expect(getEntitySyncMetadata("object_type")).toBe(ENTITY_REGISTRY.object_type);
    expect(getEntitySyncMetadata("object_blob")).toBe(ENTITY_REGISTRY.object_blob);
    expect(getEntitySyncMetadata("entity_attachment")).toBeNull();
    expect(getEntitySyncMetadata("custom:BAD")).toBeNull();
    expect(getEntitySyncMetadata("__proto__")).toBeNull();
    expect(isKnownSyncEntityType("object_type")).toBe(true);
    expect(isKnownSyncEntityType("object_blob")).toBe(true);
    expect(isKnownSyncEntityType("custom:media_asset")).toBe(true);
    expect(isKnownSyncEntityType("entity_attachment")).toBe(false);
    expect(isKnownSyncEntityType("entity_property_index")).toBe(false);
    expect(isKnownSyncEntityType("custom:BAD")).toBe(false);

    expect(CVR_ROOT_ENTITY_TYPES).toEqual(["space", "project", "document", "task"]);
    expect(SPACE_SCOPED_ENTITY_TYPES).toContain("task");
    expect(SPACE_SCOPED_ENTITY_TYPES).toContain("entity_comment");
    expect(WORKSPACE_SCOPED_ENTITY_TYPES).toHaveLength(CORE_ENTITY_TYPES.values.length);

    const tagTables = new Set(ALL_TAG_REFERENCE_SITES.map((s) => s.table));
    expect(tagTables.has("entity_tags")).toBe(true);
    expect(tagTables.has("workspace_tags")).toBe(true);
    expect(tagTables.has("api_tokens")).toBe(true);
    expect(tagTables.has("context_packs")).toBe(true);
    expect(tagTables.has("saved_views")).toBe(true);
    expect(tagTables.has("entity_property_index")).toBe(true);
  });

  test("V2 Zod schemas validate EntityRef, EntityTypePattern, TokenScope, Workflow, Project, Task, Link, Comment, and AuditUndoPayload", () => {
    expect(entityRefSchema.parse({ entityType: "task", entityId: "tsk_1" })).toEqual({
      entityType: "task",
      entityId: "tsk_1",
    });
    expect(entityTypePatternSchema.parse("*")).toBe("*");
    expect(entityTypePatternSchema.parse("custom:*")).toBe("custom:*");
    expect(entityTypePatternSchema.parse("custom:invoice")).toBe("custom:invoice");
    expect(entityTypePatternSchema.safeParse("custom:BAD!").success).toBe(false);
    expect(() => z.toJSONSchema(entityTypePatternSchema)).not.toThrow();

    expect(TOKEN_SCOPE_FIELDS).toEqual([
      "permission",
      "spaceIds",
      "includeDescendants",
      "tagAllowlist",
      "allowedEntityTypes",
      "allowedTrustTiers",
      "denyHardDelete",
      "allowGovernanceMutation",
    ]);
    const parsedScope = tokenScopeSchema.parse({
      permission: "write",
      spaceIds: "*",
      allowedEntityTypes: ["document", "task", "custom:spec"],
    });
    expect(parsedScope.allowedEntityTypes).toEqual(["document", "task", "custom:spec"]);

    expect(
      createWorkflowStateInputSchema.safeParse({
        scopeType: "space",
        scopeId: null,
        name: "Todo",
        category: "unstarted",
      }).success,
    ).toBe(false);
    expect(
      String(deleteWorkflowStateInputSchema.parse({ fallbackStateId: "wst_fallback1" }).fallbackStateId),
    ).toBe("wst_fallback1");

    expect(
      createProjectInputSchema.parse({ spaceId: "spc_1", name: "Kernel V2", keyPrefix: "ink" })
        .keyPrefix,
    ).toBe("INK");
    expect(
      createTaskInputSchema.parse({ spaceId: "spc_1", title: "Ship M1" }).sourceKind,
    ).toBe("native");
    expect(
      createEntityLinkInputSchema.safeParse({
        srcType: "document",
        srcId: "doc_1",
        dstType: "task",
      }).success,
    ).toBe(false);
    expect(
      createEntityCommentInputSchema.safeParse({
        targetType: "task",
        targetId: "tsk_1",
        anchorKind: "entity",
        bodyMarkdown: "",
      }).success,
    ).toBe(false);

    expect(AUDIT_UNDO_PAYLOAD_MAX_BYTES).toBe(65_536);
    expect(
      auditUndoPayloadSchema.safeParse({
        kind: "task_delete",
        taskId: "tsk_1",
        extraField: "disallowed_by_strict",
      }).success,
    ).toBe(false);
    expect(
      auditUndoPayloadSchema.parse({
        kind: "workflow_state_delete",
        stateId: "wst_old",
        fallbackStateId: "wst_new",
      }).kind,
    ).toBe("workflow_state_delete");
  });

  test("validateEntityRegistry rejects every descriptor and protocol-lite drift fail-closed", () => {
    const baseInput = (): ValidateEntityRegistryInput => ({
      registry: { ...ENTITY_REGISTRY },
      protocolLite: {
        syncProtocolVersion: PROTOCOL_LITE_SYNC_PROTOCOL_VERSION,
        classAEntityTypes: [...PROTOCOL_LITE_CLASS_A_ENTITY_TYPES.values],
        classBEntityTypes: [...PROTOCOL_LITE_CLASS_B_ENTITY_TYPES.values],
        entityTypes: [...PROTOCOL_LITE_ENTITY_TYPES.values],
        idPrefixes: { ...PROTOCOL_LITE_ID_PREFIXES },
        manifestHash: PROTOCOL_LITE_MANIFEST_HASH,
      },
      idPrefixes: { ...ID_PREFIXES },
      manifestHash: ENTITY_TYPE_MANIFEST_HASH,
    });

    expect(() => validateEntityRegistry(baseInput())).not.toThrow();

    const extraKey = baseInput();
    expect(() =>
      validateEntityRegistry({
        ...extraKey,
        registry: { ...extraKey.registry, bogus: ENTITY_REGISTRY.task },
      }),
    ).toThrow(/key count/);

    const missingEntry = baseInput();
    const withoutTask = { ...missingEntry.registry };
    delete withoutTask.task;
    expect(() =>
      validateEntityRegistry({
        ...missingEntry,
        registry: { ...withoutTask, placeholder: ENTITY_REGISTRY.task },
      }),
    ).toThrow(/Missing ENTITY_REGISTRY descriptor/);

    const badEntityType = baseInput();
    expect(() =>
      validateEntityRegistry({
        ...badEntityType,
        registry: {
          ...badEntityType.registry,
          task: { ...ENTITY_REGISTRY.task, entityType: "document" } as unknown as EntityModuleDescriptor,
        },
      }),
    ).toThrow(/Mismatched entityType/);

    const badLabelKey = baseInput();
    expect(() =>
      validateEntityRegistry({
        ...badLabelKey,
        registry: {
          ...badLabelKey.registry,
          task: { ...ENTITY_REGISTRY.task, labelKey: "entities.document" } as unknown as EntityModuleDescriptor,
        },
      }),
    ).toThrow(/Mismatched labelKey/);

    const unknownPrefix = baseInput();
    expect(() =>
      validateEntityRegistry({
        ...unknownPrefix,
        registry: {
          ...unknownPrefix.registry,
          task: { ...ENTITY_REGISTRY.task, idPrefix: "zzz" as never },
        },
      }),
    ).toThrow(/Unknown idPrefix/);

    const duplicatePrefix = baseInput();
    expect(() =>
      validateEntityRegistry({
        ...duplicatePrefix,
        registry: {
          ...duplicatePrefix.registry,
          task: { ...ENTITY_REGISTRY.task, idPrefix: ID_PREFIXES.document },
        },
      }),
    ).toThrow(/Duplicate idPrefix/);

    const badCascade = baseInput();
    expect(() =>
      validateEntityRegistry({
        ...badCascade,
        registry: {
          ...badCascade.registry,
          task: {
            ...ENTITY_REGISTRY.task,
            cascadeOnDelete: [{ entityType: "entity_property_index" as never, viaField: "entityId" }],
          },
        },
      }),
    ).toThrow(/not syncable/);

    const badVersion = baseInput();
    expect(() =>
      validateEntityRegistry({
        ...badVersion,
        protocolLite: { ...badVersion.protocolLite, syncProtocolVersion: 3 },
      }),
    ).toThrow(/protocol-lite version 4/);

    const badClassA = baseInput();
    expect(() =>
      validateEntityRegistry({
        ...badClassA,
        protocolLite: { ...badClassA.protocolLite, classAEntityTypes: ["workspace"] },
      }),
    ).toThrow(/classA/);

    const badClassB = baseInput();
    expect(() =>
      validateEntityRegistry({
        ...badClassB,
        protocolLite: { ...badClassB.protocolLite, classBEntityTypes: [] },
      }),
    ).toThrow(/classB/);

    const badCombined = baseInput();
    expect(() =>
      validateEntityRegistry({
        ...badCombined,
        protocolLite: {
          ...badCombined.protocolLite,
          entityTypes: [...PROTOCOL_LITE_CLASS_B_ENTITY_TYPES.values, ...PROTOCOL_LITE_CLASS_A_ENTITY_TYPES.values],
        },
      }),
    ).toThrow(/combined entity list/);

    const badPrefixParity = baseInput();
    expect(() =>
      validateEntityRegistry({
        ...badPrefixParity,
        protocolLite: {
          ...badPrefixParity.protocolLite,
          idPrefixes: { ...badPrefixParity.protocolLite.idPrefixes, task: "bad" },
        },
      }),
    ).toThrow(/ID prefix "task"/);

    const badHash = baseInput();
    expect(() =>
      validateEntityRegistry({
        ...badHash,
        protocolLite: { ...badHash.protocolLite, manifestHash: "0".repeat(64) },
      }),
    ).toThrow(/PROTOCOL_LITE_MANIFEST_HASH/);
  });
});
