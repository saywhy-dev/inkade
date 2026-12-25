import {
  ACTOR_TYPES,
  AUDIT_PRINCIPAL_KINDS,
  CONTENT_TRUST_TIERS,
  IMPORT_CONFLICT_POLICIES,
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  asUserId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  ENTITY_LINK_REANCHOR_STATUSES,
  evaluateScopeAccess,
  computeGuidanceContentHash,
  InkadeError,
  isCustomEntityType,
  validateGuidanceAttestation,
  WORKFLOW_STATE_CATEGORIES,
  type ContentTrustTier,
  type DocumentId,
  type EntityLinkRecord,
  type ImportManifestDiagnostic,
  type OpenEntityType,
  type ProjectRecord,
  type SCOPE_ACTIONS,
  type Space,
  type SpaceId,
  type TaskRecord,
  type WORKFLOW_SCOPE_TYPES,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { defineCommand } from "../../../application/command-contract.ts";
import type { Principal } from "../../../types.ts";
import { loadEntityTargetRecord, toLoadedScopeTarget } from "../../entity-target-auth.ts";
import {
  resolveUniqueImportProjectKeyPrefix,
  resolveUniqueImportProjectSlug,
} from "../../project-helpers.ts";
import {
  assertScope,
  hasScopeAccess,
  isWorkspaceOwnerPrincipal,
  loadAuthorizedProject,
} from "../../scope-guard.ts";
import { pickMinimumTrustTier, resolveTaskAuthorTrustTier } from "../../task/types.ts";
import { recordImportDiagnostic } from "../diagnostics.ts";
import type {
  ParsedImportProjectCandidate,
  ParsedImportRelationCandidate,
  ParsedImportTaskCandidate,
} from "../types.ts";
import type { ImportCommitContext } from "./context.ts";
import type { ImportRollbackLedger } from "./rollback.ts";
import { resolveProjectedImportSpace } from "./space-tree.ts";

function resolveTargetSpaceWithFallback(
  ctx: ImportCommitContext,
  sourceSpaceId: string | null,
  spaces: readonly Space[],
  importedSpaceIdBySourceId: ReadonlyMap<string, SpaceId> = ctx.importedSpaceIdBySourceId,
): { readonly spaceId: SpaceId; readonly fellBackToRoot: boolean } {
  return resolveProjectedImportSpace(
    sourceSpaceId,
    spaces,
    importedSpaceIdBySourceId,
    ctx.rootSpace.id,
  );
}

export function resolveRestoredTaskTrustTier(
  principal: Principal,
  candidateTrustTier: ContentTrustTier | undefined,
): ContentTrustTier {
  const authorTier =
    principal.actorType === ACTOR_TYPES.byKey.Agent
      ? "agent_authored"
      : resolveTaskAuthorTrustTier(principal);
  if (!candidateTrustTier) return authorTier;
  return pickMinimumTrustTier(authorTier, candidateTrustTier);
}

function recordTasksDiagnostic(
  ctx: ImportCommitContext,
  entryPath: string,
  severity: ImportManifestDiagnostic["severity"],
  code: ImportManifestDiagnostic["code"],
  message: string,
): void {
  recordImportDiagnostic(ctx.manifestDiagnostics, ctx.warnings, {
    manifestPath: "_inkade/tasks.json",
    severity,
    code,
    entryPath,
    message,
  });
}

function recordRelationsError(
  ctx: ImportCommitContext,
  entryPath: string,
  message: string,
): void {
  recordImportDiagnostic(ctx.manifestDiagnostics, ctx.warnings, {
    manifestPath: "_inkade/relations.json",
    severity: "error",
    code: "denied_link",
    entryPath,
    message,
  });
}

function resolveProjectDocumentRef(
  ctx: ImportCommitContext,
  rawDocId: string | undefined,
  entryPath: string,
  label: string,
): DocumentId | undefined {
  if (!rawDocId) return undefined;
  const mapped = ctx.importedDocIdBySourceId.get(rawDocId);
  if (mapped) return mapped;
  recordTasksDiagnostic(
    ctx,
    entryPath,
    "error",
    "missing_document",
    `Project referenced a ${label} document absent from this backup; restored without that link.`,
  );
  return undefined;
}

/**
 * Shared zero-escalation guidance resolver for imported Projects and Spaces.
 * Only an owner user importing an already `owner_authored` article whose sole rejection is
 * `missing_attestation` may auto-attest; untrusted sources (`external_clip`, `agent_authored`, etc.)
 * are never escalated and fail closed with an error diagnostic driving `completeness: "partial"`.
 */
export async function resolveImportedGuidanceDocRef(
  kernel: InkadeDbKernel,
  ctx: ImportCommitContext,
  rawDocId: string | undefined,
  options: {
    readonly layerKind:
      | typeof WORKFLOW_SCOPE_TYPES.byKey.Space
      | typeof WORKFLOW_SCOPE_TYPES.byKey.Project;
    readonly manifestPath: ImportManifestDiagnostic["manifestPath"];
    readonly entryPath: string;
    readonly label: string;
  },
): Promise<DocumentId | undefined> {
  if (!rawDocId) return undefined;
  const recordDiag = (
    code: ImportManifestDiagnostic["code"],
    message: string,
  ): void => {
    recordImportDiagnostic(ctx.manifestDiagnostics, ctx.warnings, {
      manifestPath: options.manifestPath,
      severity: "error",
      code,
      entryPath: options.entryPath,
      message,
    });
  };
  const mapped = ctx.importedDocIdBySourceId.get(rawDocId);
  if (!mapped) {
    recordDiag(
      "missing_document",
      `${options.label} referenced a guidance document absent from this backup; restored without that guidance link.`,
    );
    return undefined;
  }
  const doc = await kernel.proseTree.getDocumentById(ctx.principal.workspaceId, mapped);
  if (!doc || doc.trashedAt !== null || doc.kind !== DOCUMENT_KINDS.byKey.Article) {
    recordDiag(
      "invalid_entry",
      `${options.label} guidance document is missing, trashed, or not an article; restored without that guidance link.`,
    );
    return undefined;
  }
  const contentHash = computeGuidanceContentHash(doc.title, doc.contentMarkdown);
  const rejection = validateGuidanceAttestation({
    layerKind: options.layerKind,
    scopeId: doc.id,
    docId: doc.id,
    title: doc.title,
    contentMarkdown: doc.contentMarkdown,
    contentHash,
    trustTier: doc.trustTier,
    ownerAttestedAt: doc.ownerAttestedAt ?? null,
    ownerAttestedHash: doc.ownerAttestedHash ?? null,
    trashedAt: doc.trashedAt,
    documentKind: doc.kind,
  });
  if (!rejection) return mapped;
  const canAutoAttest =
    rejection.reason === "missing_attestation" &&
    doc.trustTier === CONTENT_TRUST_TIERS.byKey.OwnerAuthored &&
    isWorkspaceOwnerPrincipal(ctx.principal) &&
    ctx.principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User;
  if (!canAutoAttest) {
    recordDiag(
      "invalid_entry",
      `${options.label} guidance document rejected (${rejection.reason}) and cannot be auto-attested without escalating trust tier; restored without that guidance link.`,
    );
    return undefined;
  }
  try {
    const previousUpdatedAt = doc.updatedAt;
    await kernel.proseTree.attestDocumentOwner(ctx.principal.workspaceId, mapped, {
      attestedBy: ctx.principal.userId,
      attestedHash: contentHash,
      attestedAt: previousUpdatedAt,
    });
    await kernel.proseTree.restoreDocumentUpdatedAt(
      ctx.principal.workspaceId,
      mapped,
      previousUpdatedAt,
    );
    return mapped;
  } catch (err) {
    recordDiag(
      "invalid_entry",
      `${options.label} guidance document could not be restored: ${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}

async function resolveProjectGuidanceDocRef(
  kernel: InkadeDbKernel,
  ctx: ImportCommitContext,
  rawDocId: string | undefined,
  entryPath: string,
): Promise<DocumentId | undefined> {
  return resolveImportedGuidanceDocRef(kernel, ctx, rawDocId, {
    layerKind: "project",
    manifestPath: "_inkade/tasks.json",
    entryPath,
    label: "Project",
  });
}

function orderTasksTopologically(
  tasks: readonly ParsedImportTaskCandidate[],
): readonly ParsedImportTaskCandidate[] {
  const byId = new Map(tasks.map((task) => [task.sourceId, task]));
  const ordered: ParsedImportTaskCandidate[] = [];
  const state = new Map<string, "visiting" | "done">();

  const visit = (task: ParsedImportTaskCandidate): void => {
    const status = state.get(task.sourceId);
    if (status === "done" || status === "visiting") return;
    state.set(task.sourceId, "visiting");
    if (task.sourceParentTaskId) {
      const parent = byId.get(task.sourceParentTaskId);
      if (parent) visit(parent);
    }
    state.set(task.sourceId, "done");
    ordered.push(task);
  };

  for (const task of tasks) visit(task);
  return ordered;
}

function resolveWorkflowStatusId(
  states: readonly WorkflowStateRecord[],
  rawStatusId: string | null,
  completedAt: string | null,
  canceledAt: string | null,
): WorkflowStateId | undefined {
  if (rawStatusId) {
    const exact = states.find((s) => s.id === rawStatusId);
    if (exact) return exact.id;
    const lower = rawStatusId.toLowerCase();
    const byName = states.find((s) => s.name.trim().toLowerCase() === lower);
    if (byName) return byName.id;
    if (lower === "todo" || lower === "unstarted") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Unstarted)?.id;
    }
    if (lower === "backlog") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Backlog)?.id;
    }
    if (lower === "in_progress" || lower === "active" || lower === "doing" || lower === "started") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Started)?.id;
    }
    if (lower === "done" || lower === "completed") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed)?.id;
    }
    if (lower === "canceled" || lower === "cancelled") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled)?.id;
    }
  }
  if (completedAt) {
    return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed)?.id;
  }
  if (canceledAt) {
    return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled)?.id;
  }
  return undefined;
}

interface ImportedProjectOutcome {
  readonly project: ProjectRecord;
  readonly action: "created" | "skipped" | "overwritten";
}

function normalizeImportWrite<T>(work: Promise<T>, label: string): Promise<T> {
  return work.then(
    (value) => value,
    (err: unknown) => {
      if (err instanceof Error && err.name === "ZodError") {
        throw new InkadeError("VALIDATION_ERROR", `Invalid imported ${label}: ${err.message}`);
      }
      throw err;
    },
  );
}

function createProjectCommand(ctx: ImportCommitContext) {
  return defineCommand<
    {
      readonly candidate: ParsedImportProjectCandidate;
      readonly spaceId: SpaceId;
      readonly entryPath: string;
    },
    undefined,
    ImportedProjectOutcome
  >({
    kind: "import.project.create",
    mutatesSync: true,
    auditAction: "import.project.create",
    pokeReason: "import.committed",
    auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
    commit: async ({ kernel, principal, input }) => {
      const { candidate, spaceId, entryPath } = input;
      assertScope(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.Project, spaceId }, ctx.allSpaces);
      const existing = candidate.slug
        ? await kernel.work.getProjectBySlug(principal.workspaceId, candidate.slug)
        : null;
      if (existing && ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Skip) {
        await loadAuthorizedProject(kernel, principal, existing.id, "read", {
          allSpaces: ctx.allSpaces,
        });
        recordTasksDiagnostic(
          ctx,
          entryPath,
          "warning",
          "conflict_resolved",
          `Skipped project "${candidate.name}" because slug "${existing.slug}" already exists.`,
        );
        return { project: existing, action: "skipped" };
      }
      const descriptionDocId = resolveProjectDocumentRef(
        ctx,
        candidate.descriptionDocId,
        entryPath,
        "description",
      );
      const guidanceDocId = await resolveProjectGuidanceDocRef(
        kernel,
        ctx,
        candidate.guidanceDocId,
        entryPath,
      );
      if (existing && ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Overwrite) {
        await loadAuthorizedProject(kernel, principal, existing.id, "write", {
          allSpaces: ctx.allSpaces,
        });
        let updated = await normalizeImportWrite(
          kernel.work.updateProject(principal.workspaceId, existing.id, {
            spaceId,
            name: candidate.name,
            summary: candidate.summary,
            status: candidate.status,
            sortOrder: candidate.sortOrder,
            ...(candidate.icon ? { icon: candidate.icon } : {}),
            ...(candidate.color ? { color: candidate.color } : {}),
            ...(candidate.leadId ? { leadId: candidate.leadId } : {}),
            ...(descriptionDocId ? { descriptionDocId } : {}),
            ...(guidanceDocId ? { guidanceDocId } : {}),
            ...(candidate.startDate ? { startDate: candidate.startDate } : {}),
            ...(candidate.targetDate ? { targetDate: candidate.targetDate } : {}),
            ...(candidate.properties ? { properties: candidate.properties } : {}),
          }),
          "project",
        );
        if (candidate.archivedAt) {
          updated = await normalizeImportWrite(
            kernel.work.archiveProject(principal.workspaceId, existing.id, candidate.archivedAt),
            "project",
          );
        } else if (candidate.archived) {
          updated = await normalizeImportWrite(
            kernel.work.archiveProject(principal.workspaceId, existing.id),
            "project",
          );
        }
        recordTasksDiagnostic(
          ctx,
          entryPath,
          "warning",
          "conflict_resolved",
          `Overwrote existing project "${existing.slug}" with imported "${candidate.name}".`,
        );
        return { project: updated, action: "overwritten" };
      }
      const slug = await resolveUniqueImportProjectSlug(
        kernel,
        principal,
        candidate.slug,
        candidate.name,
      );
      const keyPrefix = await resolveUniqueImportProjectKeyPrefix(
        kernel,
        principal,
        candidate.name,
        candidate.keyPrefix,
      );
      if (candidate.slug && candidate.slug !== slug) {
        recordTasksDiagnostic(
          ctx,
          entryPath,
          "warning",
          "conflict_resolved",
          `Renamed project slug "${candidate.slug}" to "${slug}" to avoid an existing project conflict.`,
        );
      }
      let created = await normalizeImportWrite(
        kernel.work.createProject(principal.workspaceId, {
          spaceId,
          slug,
          keyPrefix,
          name: candidate.name,
          summary: candidate.summary,
          status: candidate.status,
          sortOrder: candidate.sortOrder,
          ...(candidate.icon ? { icon: candidate.icon } : {}),
          ...(candidate.color ? { color: candidate.color } : {}),
          ...(candidate.leadId ? { leadId: candidate.leadId } : {}),
          ...(descriptionDocId ? { descriptionDocId } : {}),
          ...(guidanceDocId ? { guidanceDocId } : {}),
          ...(candidate.startDate ? { startDate: candidate.startDate } : {}),
          ...(candidate.targetDate ? { targetDate: candidate.targetDate } : {}),
          ...(candidate.properties ? { properties: candidate.properties } : {}),
        }),
        "project",
      );
      if (candidate.archivedAt) {
        created = await normalizeImportWrite(
          kernel.work.archiveProject(principal.workspaceId, created.id, candidate.archivedAt),
          "project",
        );
      } else if (candidate.archived) {
        created = await normalizeImportWrite(
          kernel.work.archiveProject(principal.workspaceId, created.id),
          "project",
        );
      }
      return { project: created, action: "created" };
    },
  });
}

async function restoreTaskTimestampsAndTrash(
  kernel: InkadeDbKernel,
  workspaceId: Principal["workspaceId"],
  created: TaskRecord,
  candidate: ParsedImportTaskCandidate,
): Promise<TaskRecord> {
  let latest = created;
  if (candidate.completedAt || candidate.canceledAt) {
    latest = await kernel.work.updateTask(workspaceId, created.id, {}, {
      completedAt: candidate.completedAt,
      canceledAt: candidate.canceledAt,
    });
  }
  if (candidate.trashedAt) {
    await kernel.work.trashTaskTree(workspaceId, created.id, candidate.trashedAt);
  }
  return latest;
}

function createTaskCommand(
  ctx: ImportCommitContext,
  workflowStates: readonly WorkflowStateRecord[],
) {
  return defineCommand<
    {
      readonly candidate: ParsedImportTaskCandidate;
      readonly spaceId: SpaceId;
      readonly projectId: ReturnType<typeof asProjectId> | null;
      readonly parentTaskId: ReturnType<typeof asTaskId> | null;
    },
    undefined,
    TaskRecord
  >({
    kind: "import.task.create",
    mutatesSync: true,
    auditAction: "import.task.create",
    pokeReason: "import.committed",
    auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
    commit: async ({ kernel, principal, input }) => {
      const { candidate, spaceId, projectId, parentTaskId } = input;
      const trustTier = resolveRestoredTaskTrustTier(principal, candidate.trustTier);
      assertScope(
        principal.scope,
        "write",
        { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId, tags: [...candidate.tags], trustTier },
        ctx.allSpaces,
      );
      const statusId = resolveWorkflowStatusId(
        workflowStates,
        candidate.statusId,
        candidate.completedAt,
        candidate.canceledAt,
      );
      const created = await normalizeImportWrite(
        kernel.work.createTask(
          principal.workspaceId,
          {
            spaceId,
            projectId,
            parentTaskId,
            title: candidate.title,
            descriptionMarkdown: candidate.descriptionMarkdown,
            tags: [...candidate.tags],
            parseQuickSyntax: false,
            ...(statusId ? { statusId } : {}),
            ...(candidate.priority ? { priority: candidate.priority } : {}),
            ...(candidate.orderKey ? { orderKey: candidate.orderKey } : {}),
            ...(candidate.sourceKind ? { sourceKind: candidate.sourceKind } : {}),
            ...(candidate.assigneeId ? { assigneeId: candidate.assigneeId } : {}),
            ...(candidate.estimate !== undefined ? { estimate: candidate.estimate } : {}),
            ...(candidate.timezone ? { timezone: candidate.timezone } : {}),
            ...(candidate.scheduledDate ? { scheduledDate: candidate.scheduledDate } : {}),
            ...(candidate.scheduledEndDate ? { scheduledEndDate: candidate.scheduledEndDate } : {}),
            ...(candidate.scheduledSlot ? { scheduledSlot: candidate.scheduledSlot } : {}),
            ...(candidate.scheduledStartMin !== undefined
              ? { scheduledStartMin: candidate.scheduledStartMin }
              : {}),
            ...(candidate.durationMin !== undefined ? { durationMin: candidate.durationMin } : {}),
            ...(candidate.dueDate ? { dueDate: candidate.dueDate } : {}),
            ...(candidate.dueTimeMin !== undefined ? { dueTimeMin: candidate.dueTimeMin } : {}),
            ...(candidate.recurrenceRule ? { recurrenceRule: candidate.recurrenceRule } : {}),
            ...(candidate.recurrenceMode ? { recurrenceMode: candidate.recurrenceMode } : {}),
            ...(candidate.properties ? { properties: candidate.properties } : {}),
          },
          {
            trustTier,
            ...(candidate.reporterId ? { reporterId: asUserId(candidate.reporterId) } : {}),
          },
        ),
        "task",
      );
      return restoreTaskTimestampsAndTrash(kernel, principal.workspaceId, created, candidate);
    },
  });
}

interface ResolvedRelationEndpoint {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly spaceId: SpaceId;
}

function mapSourceEntityId(
  ctx: ImportCommitContext,
  objectIdMap: ReadonlyMap<string, string> | null,
  entityType: OpenEntityType,
  rawId: string,
): { readonly mappedId: string; readonly wasMapped: boolean } {
  if (entityType === CORE_ENTITY_TYPES.byKey.Space) {
    const mapped = ctx.importedSpaceIdBySourceId.get(rawId);
    return { mappedId: mapped ?? rawId, wasMapped: mapped !== undefined };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
    const mapped = ctx.importedDocIdBySourceId.get(rawId);
    return { mappedId: mapped ?? rawId, wasMapped: mapped !== undefined };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    const mapped = ctx.outlineNodeIdBySourceId.get(rawId);
    return { mappedId: mapped ?? rawId, wasMapped: mapped !== undefined };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Project) {
    const mapped = ctx.importedProjectIdBySourceId.get(rawId);
    return { mappedId: mapped ?? rawId, wasMapped: mapped !== undefined };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Task) {
    const mapped = ctx.importedTaskIdBySourceId.get(rawId);
    return { mappedId: mapped ?? rawId, wasMapped: mapped !== undefined };
  }
  if (isCustomEntityType(entityType)) {
    const mapped = objectIdMap?.get(rawId);
    return { mappedId: mapped ?? rawId, wasMapped: mapped !== undefined };
  }
  return { mappedId: rawId, wasMapped: false };
}

async function resolveRelationEndpoint(
  ctx: ImportCommitContext,
  objectIdMap: ReadonlyMap<string, string> | null,
  entityType: OpenEntityType,
  rawId: string,
  action: typeof SCOPE_ACTIONS.byKey.Read | typeof SCOPE_ACTIONS.byKey.Write,
): Promise<ResolvedRelationEndpoint | null> {
  const { mappedId, wasMapped } = mapSourceEntityId(ctx, objectIdMap, entityType, rawId);
  if (!wasMapped) return null;
  if (entityType === CORE_ENTITY_TYPES.byKey.Space) {
    const space = ctx.allSpaces.find((s) => s.id === mappedId && s.archivedAt === null);
    if (!space) return null;
    const ok =
      evaluateScopeAccess(
        ctx.principal.scope,
        action,
        { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: space.id },
        ctx.allSpaces,
      ).allowed &&
      hasScopeAccess(
        ctx.principal.scope,
        action,
        { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, spaceId: space.id },
        ctx.allSpaces,
      );
    return ok ? { entityType, entityId: space.id, spaceId: space.id } : null;
  }

  let normalizedId = mappedId;
  if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
    normalizedId = asDocumentId(mappedId);
  } else if (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    normalizedId = asOutlineNodeId(mappedId);
  } else if (entityType === CORE_ENTITY_TYPES.byKey.Project) {
    normalizedId = asProjectId(mappedId);
  } else if (entityType === CORE_ENTITY_TYPES.byKey.Task) {
    normalizedId = asTaskId(mappedId);
  }

  try {
    const loaded = await loadEntityTargetRecord(
      ctx.deps.kernel,
      ctx.principal.workspaceId,
      { entityType, entityId: normalizedId },
      "links",
    );
    if (!loaded) return null;
    const scopeTarget = toLoadedScopeTarget(loaded);
    if (!hasScopeAccess(ctx.principal.scope, action, scopeTarget, ctx.allSpaces)) return null;
    if (
      !hasScopeAccess(
        ctx.principal.scope,
        action,
        { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, spaceId: loaded.spaceId, tags: loaded.tags },
        ctx.allSpaces,
      )
    ) {
      return null;
    }
    return { entityType, entityId: loaded.target.entityId, spaceId: loaded.spaceId };
  } catch (err) {
    if (err instanceof InkadeError) return null;
    throw err;
  }
}

function createRelationCommand(ctx: ImportCommitContext) {
  return defineCommand<
    {
      readonly candidate: ParsedImportRelationCandidate;
      readonly src: ResolvedRelationEndpoint;
      readonly dst: ResolvedRelationEndpoint | null;
    },
    undefined,
    EntityLinkRecord
  >({
    kind: "import.relation.create",
    mutatesSync: true,
    auditAction: "import.relation.create",
    pokeReason: "import.committed",
    auditTarget: ({ input }) => ({ spaceId: input.src.spaceId }),
    commit: async ({ kernel, principal, input }) => {
      const { candidate, src, dst } = input;
      assertScope(
        principal.scope,
        "write",
        { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, spaceId: src.spaceId },
        ctx.allSpaces,
      );
      const created = await kernel.object.createLink(principal.workspaceId, {
        srcType: src.entityType,
        srcId: src.entityId,
        srcSpaceId: src.spaceId,
        dstType: dst ? dst.entityType : candidate.dstType,
        dstId: dst ? dst.entityId : null,
        dstSpaceId: dst ? dst.spaceId : null,
        ...(dst === null && candidate.dstUnresolvedKey
          ? { dstUnresolvedKey: candidate.dstUnresolvedKey }
          : {}),
        relationKind: candidate.relationKind,
        ...(candidate.anchor ? { anchor: candidate.anchor } : {}),
      });
      if (candidate.reanchorStatus && candidate.reanchorStatus !== ENTITY_LINK_REANCHOR_STATUSES.byKey.Anchored) {
        const updated = await kernel.object.updateReanchorStatus(
          principal.workspaceId,
          created.id,
          candidate.reanchorStatus,
        );
        return updated ?? created;
      }
      return created;
    },
  });
}

/**
 * Restores `_inkade/tasks.json` (projects before tasks with ID remapping) and
 * `_inkade/relations.json` (cross-entity links after all targets exist) through CommandPipeline.
 */
export async function commitImportedTasksAndRelations(
  ctx: ImportCommitContext,
  objectIdMap: ReadonlyMap<string, string> | null,
  rollback?: ImportRollbackLedger,
): Promise<{
  readonly restoredProjects: number;
  readonly restoredTasks: number;
  readonly restoredLinks: number;
}> {
  let restoredProjects = 0;
  let restoredTasks = 0;
  let restoredLinks = 0;

  const tasksBundle = ctx.bundle.tasksBundle;
  if (tasksBundle && (tasksBundle.projects.length > 0 || tasksBundle.tasks.length > 0)) {
    const projectCmd = createProjectCommand(ctx);
    for (const [index, candidate] of tasksBundle.projects.entries()) {
      const entryPath = `_inkade/tasks.json#projects[${index}]`;
      const resolvedSpace = resolveTargetSpaceWithFallback(
        ctx,
        candidate.sourceSpaceId,
        ctx.allSpaces,
      );
      if (resolvedSpace.fellBackToRoot) {
        recordTasksDiagnostic(
          ctx,
          entryPath,
          "warning",
          "export_warning",
          "Project referenced an unknown or archived space and was restored into the target root space.",
        );
      }
      const outcome = await ctx.commandPipeline.run(
        projectCmd,
        ctx.principal,
        { candidate, spaceId: resolvedSpace.spaceId, entryPath },
        ctx.execCtx,
      );
      if (outcome.action === "created") {
        rollback?.createdProjectIds.push(outcome.project.id);
      }
      ctx.importedProjectIdBySourceId.set(candidate.sourceId, outcome.project.id);
      if (outcome.action !== "skipped") restoredProjects += 1;
    }

    const workflowStates = await ctx.deps.kernel.work.listWorkflowStates(ctx.principal.workspaceId);
    const taskCmd = createTaskCommand(ctx, workflowStates);
    const taskIndexBySourceId = new Map(
      tasksBundle.tasks.map((task, index) => [task.sourceId, index] as const),
    );
    for (const candidate of orderTasksTopologically(tasksBundle.tasks)) {
      const entryPath = `_inkade/tasks.json#tasks[${taskIndexBySourceId.get(candidate.sourceId) ?? 0}]`;
      const resolvedSpace = resolveTargetSpaceWithFallback(
        ctx,
        candidate.sourceSpaceId,
        ctx.allSpaces,
      );
      if (resolvedSpace.fellBackToRoot) {
        recordTasksDiagnostic(
          ctx,
          entryPath,
          "warning",
          "export_warning",
          "Task referenced an unknown or archived space and was restored into the target root space.",
        );
      }
      const spaceId = resolvedSpace.spaceId;
      let projectId: ReturnType<typeof asProjectId> | null = null;
      if (candidate.sourceProjectId) {
        const mappedProject = ctx.importedProjectIdBySourceId.get(candidate.sourceProjectId);
        if (mappedProject) {
          projectId = mappedProject;
        } else {
          recordTasksDiagnostic(
            ctx,
            entryPath,
            "error",
            "invalid_entry",
            "Task referenced a project absent from this backup; restored without project link.",
          );
        }
      }
      let parentTaskId: ReturnType<typeof asTaskId> | null = null;
      if (candidate.sourceParentTaskId) {
        const mappedParent = ctx.importedTaskIdBySourceId.get(candidate.sourceParentTaskId);
        if (mappedParent) {
          parentTaskId = mappedParent;
        } else {
          recordTasksDiagnostic(
            ctx,
            entryPath,
            "error",
            "invalid_entry",
            "Task referenced a parent task absent from this backup; restored as top-level task.",
          );
        }
      }
      const created = await ctx.commandPipeline.run(
        taskCmd,
        ctx.principal,
        { candidate, spaceId, projectId, parentTaskId },
        ctx.execCtx,
      );
      rollback?.createdTaskIds.push(created.id);
      ctx.importedTaskIdBySourceId.set(candidate.sourceId, created.id);
      restoredTasks += 1;
    }
  }

  const relations = ctx.bundle.relationsBundle;
  if (relations && relations.length > 0) {
    const relationCmd = createRelationCommand(ctx);
    for (const [index, candidate] of relations.entries()) {
      const entryPath = `_inkade/relations.json#links[${index}]`;
      const src = await resolveRelationEndpoint(
        ctx,
        objectIdMap,
        candidate.srcType,
        candidate.srcId,
        "write",
      );
      if (!src) {
        recordRelationsError(
          ctx,
          entryPath,
          "Skipped relation link because its source endpoint is missing or outside the caller's scope.",
        );
        continue;
      }
      let dst: ResolvedRelationEndpoint | null = null;
      if (candidate.dstId) {
        dst = await resolveRelationEndpoint(
          ctx,
          objectIdMap,
          candidate.dstType,
          candidate.dstId,
          "read",
        );
        if (!dst && !candidate.dstUnresolvedKey) {
          recordRelationsError(
            ctx,
            entryPath,
            "Skipped relation link because its target endpoint is missing or outside the caller's scope.",
          );
          continue;
        }
      }
      const createdLink = await ctx.commandPipeline.run(
        relationCmd,
        ctx.principal,
        { candidate, src, dst },
        ctx.execCtx,
      );
      rollback?.createdLinkIds.push(createdLink.id);
      restoredLinks += 1;
    }
  }

  return { restoredProjects, restoredTasks, restoredLinks };
}
