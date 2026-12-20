import {
  ENTITY_REGISTRY,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  SYNC_CLASS_A_ENTITY_TYPES,
  WORKFLOW_SCOPE_TYPES,
  type EntityDependencyTier,
} from "@inkade/core";
import type { DocumentPayloadPlan } from "./attachments.ts";
import { emitProgress, recordMappedExistingEntity } from "./state.ts";
import {
  pushDocumentArtifactTier,
  pushDocumentAssetTier,
  pushTaskReminderTier,
} from "./tiers-class-b.ts";
import {
  pushObjectTypeTier,
  pushPreferencesTier,
  pushPropertySchemasSubset,
  pushSavedViewTier,
  pushSpaceTier,
  pushTemplateTier,
  pushWorkflowStatesSubset,
  pushWorkspaceTagTier,
} from "./tiers-core.ts";
import {
  pushOutlineTier,
  pushTaskTier,
} from "./tiers-detail.ts";
import {
  pushEntityCommentTier,
  pushEntityLinkTier,
  pushEntityTagTier,
  pushObjectBlobTier,
} from "./tiers-kernel.ts";
import {
  attestAndLinkDeferredGuidance,
  pushCustomObjectTier,
  pushDocumentTier,
  pushProjectMilestoneTier,
  pushProjectTier,
} from "./tiers-work.ts";
import type {
  ClassAEntityType,
  MigratedEntitiesBreakdown,
  MigrationContext,
} from "./types.ts";

interface ClassAMigrationManifestEntry {
  readonly entityType: ClassAEntityType;
  readonly dependencyTier: EntityDependencyTier;
}

/**
 * Compile-time + runtime exhaustive manifest linking all 18 Class A entity types
 * from `@inkade/core`'s `ENTITY_REGISTRY` in topological dependency tier order.
 */
export const CLASS_A_MIGRATION_MANIFEST: Readonly<Record<ClassAEntityType, ClassAMigrationManifestEntry>> = {
  workspace: { entityType: "workspace", dependencyTier: ENTITY_REGISTRY.workspace.dependencyTier },
  object_type: { entityType: "object_type", dependencyTier: ENTITY_REGISTRY.object_type.dependencyTier },
  space: { entityType: "space", dependencyTier: ENTITY_REGISTRY.space.dependencyTier },
  workflow_state: { entityType: "workflow_state", dependencyTier: ENTITY_REGISTRY.workflow_state.dependencyTier },
  entity_property_schema: {
    entityType: "entity_property_schema",
    dependencyTier: ENTITY_REGISTRY.entity_property_schema.dependencyTier,
  },
  document_template: {
    entityType: "document_template",
    dependencyTier: ENTITY_REGISTRY.document_template.dependencyTier,
  },
  saved_view: { entityType: "saved_view", dependencyTier: ENTITY_REGISTRY.saved_view.dependencyTier },
  workspace_tag: { entityType: "workspace_tag", dependencyTier: ENTITY_REGISTRY.workspace_tag.dependencyTier },
  user_preferences: {
    entityType: "user_preferences",
    dependencyTier: ENTITY_REGISTRY.user_preferences.dependencyTier,
  },
  project: { entityType: "project", dependencyTier: ENTITY_REGISTRY.project.dependencyTier },
  project_milestone: {
    entityType: "project_milestone",
    dependencyTier: ENTITY_REGISTRY.project_milestone.dependencyTier,
  },
  document: { entityType: "document", dependencyTier: ENTITY_REGISTRY.document.dependencyTier },
  task: { entityType: "task", dependencyTier: ENTITY_REGISTRY.task.dependencyTier },
  outline_node: { entityType: "outline_node", dependencyTier: ENTITY_REGISTRY.outline_node.dependencyTier },
  entity_tag: { entityType: "entity_tag", dependencyTier: ENTITY_REGISTRY.entity_tag.dependencyTier },
  entity_comment: {
    entityType: "entity_comment",
    dependencyTier: ENTITY_REGISTRY.entity_comment.dependencyTier,
  },
  entity_link: { entityType: "entity_link", dependencyTier: ENTITY_REGISTRY.entity_link.dependencyTier },
  object_blob: {
    entityType: "object_blob",
    dependencyTier: ENTITY_REGISTRY.object_blob.dependencyTier,
  },
};

const TOTAL_PROGRESS_STEPS = 19;

function recordWorkspaceMapping(ctx: MigrationContext): number {
  if (!ctx.localBundle.workspace) return 0;
  recordMappedExistingEntity(ctx.state, "workspace", ctx.targetWorkspaceId);
  return 1;
}

export function getSortedClassATypes(): readonly ClassAEntityType[] {
  return [...SYNC_CLASS_A_ENTITY_TYPES.values].sort(
    (a, b) => CLASS_A_MIGRATION_MANIFEST[a].dependencyTier - CLASS_A_MIGRATION_MANIFEST[b].dependencyTier,
  );
}

export async function pushAllEntityTiers(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
  uploadedAttachmentCount: number,
): Promise<MigratedEntitiesBreakdown> {
  let completedSteps = 0;
  const advance = (label: string): void => {
    completedSteps += 1;
    emitProgress(ctx.input.onProgress, {
      phase: "pushing_entities",
      done: completedSteps,
      total: TOTAL_PROGRESS_STEPS,
      currentItem: label,
    });
  };

  // Tier 0: workspace
  const workspaces = recordWorkspaceMapping(ctx);
  advance("workspace");

  // Tier 1: custom object_type definitions strictly precede entity_property_schema and custom:* objects; space (without guidanceDocId until Tier 4 documents exist)
  const objectTypes = await pushObjectTypeTier(ctx, advance);
  const spaces = await pushSpaceTier(ctx, advance);

  // Tier 2: workspace/space-scoped metadata & templates
  const baseWorkflowStates = ctx.localBundle.workflowStates.filter((w) => w.scopeType !== WORKFLOW_SCOPE_TYPES.byKey.Project);
  const projectWorkflowStates = ctx.localBundle.workflowStates.filter((w) => w.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project);
  const baseSchemas = ctx.localBundle.entityPropertySchemas.filter(
    (s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace || s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space,
  );
  const templateSchemas = ctx.localBundle.entityPropertySchemas.filter(
    (s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Template,
  );
  const projectSchemas = ctx.localBundle.entityPropertySchemas.filter(
    (s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project,
  );

  const baseWsCount = await pushWorkflowStatesSubset(ctx, "workflow_state", baseWorkflowStates, advance);
  const baseSchemaCount = await pushPropertySchemasSubset(ctx, "entity_property_schema", baseSchemas, advance);
  const documentTemplates = await pushTemplateTier(ctx, advance);
  const tplSchemaCount = await pushPropertySchemasSubset(ctx, "entity_property_schema_template", templateSchemas);
  const workspaceTags = await pushWorkspaceTagTier(ctx, advance);
  const userPreferences = await pushPreferencesTier(ctx, advance);

  // Tier 3: project + project-scoped workflow_states & property_schemas
  const projects = await pushProjectTier(ctx, advance);
  const projWsCount = await pushWorkflowStatesSubset(ctx, "workflow_state_project", projectWorkflowStates);
  const projSchemaCount = await pushPropertySchemasSubset(ctx, "entity_property_schema_project", projectSchemas);

  // Tier 4: project_milestone, document, owner-attested guidance refs, saved_view, dynamic custom:* open objects
  const projectMilestones = await pushProjectMilestoneTier(ctx, advance);
  const documents = await pushDocumentTier(ctx, docPlan, advance);
  await attestAndLinkDeferredGuidance(ctx, docPlan);
  const savedViews = await pushSavedViewTier(ctx, advance);
  const customObjects = await pushCustomObjectTier(ctx, advance);

  // Tier 5: task (before outline_node so embeddedEntity task refs resolve), outline_node, & Class B artifacts/assets
  const tasks = await pushTaskTier(ctx, advance);
  const outlineNodes = await pushOutlineTier(ctx, docPlan, advance);
  const documentArtifacts = await pushDocumentArtifactTier(ctx);
  const documentAssets = await pushDocumentAssetTier(ctx);

  // Tier 6: entity_tag, entity_comment, entity_link, object_blob, & Class B task_reminder
  const entityTags = await pushEntityTagTier(ctx, advance);
  const entityComments = await pushEntityCommentTier(ctx, advance);
  const entityLinks = await pushEntityLinkTier(ctx, advance);
  const objectBlobs = await pushObjectBlobTier(ctx, advance);
  const taskReminders = await pushTaskReminderTier(ctx);

  return {
    workspaces,
    objectTypes,
    spaces,
    workflowStates: baseWsCount + projWsCount,
    projects,
    projectMilestones,
    documents,
    customObjects,
    outlineNodes,
    tasks,
    entityTags,
    entityComments,
    entityLinks,
    objectBlobs,
    entityPropertySchemas: baseSchemaCount + tplSchemaCount + projSchemaCount,
    documentTemplates,
    savedViews,
    workspaceTags,
    userPreferences,
    attachments: uploadedAttachmentCount,
    taskReminders,
    documentAssets,
    documentArtifacts,
  };
}
