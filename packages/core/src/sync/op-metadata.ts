import { defineLiteralSet } from "../domain-literals.ts";
import { isCustomEntityType } from "../open-objects/custom-entity-type-pure.ts";
import type { OpenEntityType } from "../open-objects/types.ts";
import type { EntityType } from "../types/common.ts";
import type {
  ObjectLifecycleOp,
  ObjectPatchOp,
  ObjectUpsertOp,
  RelationMutateOp,
  SyncMutationOp,
} from "../types/sync.ts";

export const SYNC_OP_NAMES = /*#__PURE__*/ defineLiteralSet([
  "object.upsert",
  "object.patch",
  "object.lifecycle",
  "relation.mutate",
  "prose.patch",
  "outline.batch",
  "daily.append",
]);
export type SyncOpName = (typeof SYNC_OP_NAMES.values)[number];
type _AssertSyncOpNamesExact = Exclude<SyncMutationOp["op"], SyncOpName> extends never
  ? Exclude<SyncOpName, SyncMutationOp["op"]> extends never
    ? true
    : never
  : never;
const _assertSyncOpNamesExact: _AssertSyncOpNamesExact = true;
void _assertSyncOpNamesExact;

export type SyncOpTier = 1 | 2 | 3 | 4;
export type SyncOpServerGroup =
  | "document"
  | "outline"
  | "work_item"
  | "kernel"
  | "workspace_root"
  | "open_object";
export type SyncOpClientRewriteGroup = "doc_or_outline" | "work_item" | "collab_or_tag" | "other_root";
export type SyncOpDependencyGroup = "work_item" | "collab_schema" | "other";

export interface SyncOpFamilyMetadata {
  readonly op: SyncOpName;
  readonly defaultTier: SyncOpTier;
  readonly polymorphicEntityType: boolean;
  readonly supportsAliasRewrite: boolean;
  readonly canCreateOptimistically: boolean;
}

export interface SyncResolvedOpMetadata {
  readonly op: SyncOpName;
  readonly entityType: OpenEntityType;
  readonly tier: SyncOpTier;
  readonly serverGroup: SyncOpServerGroup;
  readonly clientRewriteGroup: SyncOpClientRewriteGroup;
  readonly dependencyGroup: SyncOpDependencyGroup;
  readonly staticPartitionKey?: string | undefined;
  readonly entityIdPartitionPrefix?: string | undefined;
  readonly optimisticCreatePrune?: boolean | undefined;
}

/**
 * Exhaustive compile-time registry of every Sync V3 `SyncMutationOp["op"]` family.
 * Any missing or unknown key in `SyncMutationOp["op"]` fails `tsc` compilation immediately.
 */
export const SYNC_OP_METADATA: { readonly [K in SyncOpName]: SyncOpFamilyMetadata } = {
  "object.upsert": {
    op: "object.upsert",
    defaultTier: 4,
    polymorphicEntityType: true,
    supportsAliasRewrite: true,
    canCreateOptimistically: true,
  },
  "object.patch": {
    op: "object.patch",
    defaultTier: 4,
    polymorphicEntityType: true,
    supportsAliasRewrite: true,
    canCreateOptimistically: false,
  },
  "object.lifecycle": {
    op: "object.lifecycle",
    defaultTier: 4,
    polymorphicEntityType: true,
    supportsAliasRewrite: true,
    canCreateOptimistically: false,
  },
  "relation.mutate": {
    op: "relation.mutate",
    defaultTier: 4,
    polymorphicEntityType: true,
    supportsAliasRewrite: true,
    canCreateOptimistically: true,
  },
  "prose.patch": {
    op: "prose.patch",
    defaultTier: 4,
    polymorphicEntityType: false,
    supportsAliasRewrite: true,
    canCreateOptimistically: false,
  },
  "outline.batch": {
    op: "outline.batch",
    defaultTier: 4,
    polymorphicEntityType: false,
    supportsAliasRewrite: true,
    canCreateOptimistically: false,
  },
  "daily.append": {
    op: "daily.append",
    defaultTier: 3,
    polymorphicEntityType: false,
    supportsAliasRewrite: true,
    canCreateOptimistically: false,
  },
};

export const SYNC_OP_KINDS = SYNC_OP_NAMES.values;

export function getSyncOpMetadata(op: SyncOpName): SyncOpFamilyMetadata {
  return SYNC_OP_METADATA[op];
}

type EntityOpRouting = Omit<SyncResolvedOpMetadata, "op" | "entityType">;

const UPSERT_ROUTING: Readonly<Record<Exclude<ObjectUpsertOp["entityType"], `custom:${string}`>, EntityOpRouting>> = {
  object_type: { tier: 1, serverGroup: "workspace_root", clientRewriteGroup: "other_root", dependencyGroup: "collab_schema", staticPartitionKey: "topo:object_types", optimisticCreatePrune: true },
  space: { tier: 1, serverGroup: "workspace_root", clientRewriteGroup: "other_root", dependencyGroup: "other", staticPartitionKey: "topo:spaces" },
  workflow_state: { tier: 1, serverGroup: "work_item", clientRewriteGroup: "work_item", dependencyGroup: "work_item", entityIdPartitionPrefix: "wf", optimisticCreatePrune: true },
  project: { tier: 2, serverGroup: "work_item", clientRewriteGroup: "work_item", dependencyGroup: "work_item", entityIdPartitionPrefix: "prj", optimisticCreatePrune: true },
  project_milestone: { tier: 2, serverGroup: "work_item", clientRewriteGroup: "work_item", dependencyGroup: "work_item", optimisticCreatePrune: true },
  document: { tier: 3, serverGroup: "document", clientRewriteGroup: "doc_or_outline", dependencyGroup: "other" },
  task: { tier: 3, serverGroup: "work_item", clientRewriteGroup: "work_item", dependencyGroup: "work_item", entityIdPartitionPrefix: "tsk", optimisticCreatePrune: true },
  document_template: { tier: 2, serverGroup: "workspace_root", clientRewriteGroup: "other_root", dependencyGroup: "other", entityIdPartitionPrefix: "tpl", optimisticCreatePrune: true },
  saved_view: { tier: 4, serverGroup: "workspace_root", clientRewriteGroup: "other_root", dependencyGroup: "other", entityIdPartitionPrefix: "view", optimisticCreatePrune: true },
  workspace_tag: { tier: 2, serverGroup: "workspace_root", clientRewriteGroup: "other_root", dependencyGroup: "other", entityIdPartitionPrefix: "tag" },
  document_asset: { tier: 4, serverGroup: "workspace_root", clientRewriteGroup: "doc_or_outline", dependencyGroup: "other" },
};

const PATCH_ROUTING: Readonly<Record<Exclude<ObjectPatchOp["entityType"], `custom:${string}`>, EntityOpRouting>> = {
  document: { tier: 4, serverGroup: "document", clientRewriteGroup: "doc_or_outline", dependencyGroup: "other", entityIdPartitionPrefix: "doc" },
  task: { tier: 4, serverGroup: "work_item", clientRewriteGroup: "work_item", dependencyGroup: "work_item", entityIdPartitionPrefix: "tsk" },
  project: { tier: 3, serverGroup: "work_item", clientRewriteGroup: "work_item", dependencyGroup: "work_item", entityIdPartitionPrefix: "prj" },
  user_preferences: { tier: 4, serverGroup: "workspace_root", clientRewriteGroup: "other_root", dependencyGroup: "other", staticPartitionKey: "prefs:self" },
  object_type: { tier: 1, serverGroup: "workspace_root", clientRewriteGroup: "other_root", dependencyGroup: "collab_schema", staticPartitionKey: "topo:object_types" },
};

const LIFECYCLE_ROUTING: Readonly<Record<Exclude<ObjectLifecycleOp["entityType"], `custom:${string}`>, EntityOpRouting>> = {
  object_type: { tier: 1, serverGroup: "workspace_root", clientRewriteGroup: "other_root", dependencyGroup: "collab_schema", staticPartitionKey: "topo:object_types" },
  space: { tier: 1, serverGroup: "workspace_root", clientRewriteGroup: "other_root", dependencyGroup: "other", staticPartitionKey: "topo:spaces" },
  workflow_state: { tier: 1, serverGroup: "work_item", clientRewriteGroup: "work_item", dependencyGroup: "work_item", entityIdPartitionPrefix: "wf" },
  project: { tier: 3, serverGroup: "work_item", clientRewriteGroup: "work_item", dependencyGroup: "work_item", entityIdPartitionPrefix: "prj" },
  project_milestone: { tier: 3, serverGroup: "work_item", clientRewriteGroup: "work_item", dependencyGroup: "work_item" },
  document: { tier: 4, serverGroup: "document", clientRewriteGroup: "doc_or_outline", dependencyGroup: "other", entityIdPartitionPrefix: "doc" },
  task: { tier: 4, serverGroup: "work_item", clientRewriteGroup: "work_item", dependencyGroup: "work_item", entityIdPartitionPrefix: "tsk" },
  document_template: { tier: 2, serverGroup: "workspace_root", clientRewriteGroup: "other_root", dependencyGroup: "other", entityIdPartitionPrefix: "tpl" },
  saved_view: { tier: 4, serverGroup: "workspace_root", clientRewriteGroup: "other_root", dependencyGroup: "other", entityIdPartitionPrefix: "view" },
  document_asset: { tier: 4, serverGroup: "workspace_root", clientRewriteGroup: "doc_or_outline", dependencyGroup: "other" },
};

const RELATION_ROUTING: Readonly<Record<RelationMutateOp["relation"], EntityOpRouting>> = {
  entity_comment: { tier: 4, serverGroup: "kernel", clientRewriteGroup: "collab_or_tag", dependencyGroup: "collab_schema", entityIdPartitionPrefix: "cmt" },
  entity_link: { tier: 4, serverGroup: "kernel", clientRewriteGroup: "collab_or_tag", dependencyGroup: "collab_schema", entityIdPartitionPrefix: "lnk" },
  entity_tag: { tier: 4, serverGroup: "kernel", clientRewriteGroup: "collab_or_tag", dependencyGroup: "collab_schema" },
  object_blob: { tier: 4, serverGroup: "kernel", clientRewriteGroup: "collab_or_tag", dependencyGroup: "collab_schema" },
  entity_property_schema: { tier: 2, serverGroup: "kernel", clientRewriteGroup: "other_root", dependencyGroup: "collab_schema", entityIdPartitionPrefix: "eps" },
  thread_binding: { tier: 4, serverGroup: "kernel", clientRewriteGroup: "collab_or_tag", dependencyGroup: "collab_schema", entityIdPartitionPrefix: "bnd" },
};

const RELATION_OPTIMISTIC_CREATE_ACTIONS: ReadonlySet<string> = new Set([
  "create",
  "attach",
  "bind",
  "upsert",
]);

const CUSTOM_OBJECT_UPSERT_ROUTING: EntityOpRouting = {
  tier: 4,
  serverGroup: "open_object",
  clientRewriteGroup: "other_root",
  dependencyGroup: "other",
  entityIdPartitionPrefix: "obj",
  optimisticCreatePrune: true,
};

const CUSTOM_OBJECT_MUTATE_ROUTING: EntityOpRouting = {
  tier: 4,
  serverGroup: "open_object",
  clientRewriteGroup: "other_root",
  dependencyGroup: "other",
  entityIdPartitionPrefix: "obj",
};

/**
 * Resolves runtime dispatch, dependency tier, partition prefix, and optimistic-prune metadata
 * for any concrete Sync V3 `SyncMutationOp` (covering both built-in and `custom:*` entities).
 */
export function resolveSyncOpMetadata(op: SyncMutationOp): SyncResolvedOpMetadata {
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ObjectUpsert: {
      const routing = isCustomEntityType(op.entityType)
        ? CUSTOM_OBJECT_UPSERT_ROUTING
        : UPSERT_ROUTING[op.entityType];
      return { op: op.op, entityType: op.entityType, ...routing };
    }
    case SYNC_OP_NAMES.byKey.ObjectPatch: {
      const routing = isCustomEntityType(op.entityType)
        ? CUSTOM_OBJECT_MUTATE_ROUTING
        : PATCH_ROUTING[op.entityType];
      return { op: op.op, entityType: op.entityType, ...routing };
    }
    case SYNC_OP_NAMES.byKey.ObjectLifecycle: {
      const routing = isCustomEntityType(op.entityType)
        ? CUSTOM_OBJECT_MUTATE_ROUTING
        : LIFECYCLE_ROUTING[op.entityType];
      return { op: op.op, entityType: op.entityType, ...routing };
    }
    case SYNC_OP_NAMES.byKey.RelationMutate: {
      const routing = RELATION_ROUTING[op.relation];
      const optimisticCreatePrune = RELATION_OPTIMISTIC_CREATE_ACTIONS.has(op.action);
      return {
        op: op.op,
        entityType: op.relation,
        ...routing,
        ...(optimisticCreatePrune ? { optimisticCreatePrune: true } : {}),
      };
    }
    case SYNC_OP_NAMES.byKey.ProsePatch:
      return {
        op: op.op,
        entityType: "document",
        tier: 4,
        serverGroup: "document",
        clientRewriteGroup: "doc_or_outline",
        dependencyGroup: "other",
        entityIdPartitionPrefix: "doc",
      };
    case SYNC_OP_NAMES.byKey.OutlineBatch:
      return {
        op: op.op,
        entityType: "document",
        tier: 4,
        serverGroup: "outline",
        clientRewriteGroup: "doc_or_outline",
        dependencyGroup: "other",
        entityIdPartitionPrefix: "doc",
      };
    case SYNC_OP_NAMES.byKey.DailyAppend:
      return {
        op: op.op,
        entityType: "document",
        tier: 3,
        serverGroup: "outline",
        clientRewriteGroup: "doc_or_outline",
        dependencyGroup: "other",
      };
  }
}

/** Formats a Sync V4 discriminated mutation op into a compact readable label. */
export function formatSyncMutationLabel(op: SyncMutationOp): string {
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert || op.op === SYNC_OP_NAMES.byKey.ObjectPatch) {
    return `${op.op}:${op.entityType}`;
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
    return `${op.transition}:${op.entityType}`;
  }
  if (op.op === SYNC_OP_NAMES.byKey.RelationMutate) {
    return `${op.relation}.${op.action}`;
  }
  return op.op;
}

export const SYNC_CREATE_OP_BY_ENTITY: Readonly<Partial<Record<EntityType, SyncOpName>>> = {
  object_type: "object.upsert",
  space: "object.upsert",
  workflow_state: "object.upsert",
  project: "object.upsert",
  project_milestone: "object.upsert",
  document: "object.upsert",
  task: "object.upsert",
  document_template: "object.upsert",
  saved_view: "object.upsert",
  entity_comment: "relation.mutate",
  entity_link: "relation.mutate",
  entity_tag: "relation.mutate",
  object_blob: "relation.mutate",
  entity_property_schema: "relation.mutate",
  thread_binding: "relation.mutate",
};
