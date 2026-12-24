import {
  asUserId,
  AUDIT_PRINCIPAL_KINDS,
  CONTENT_TRUST_TIERS,
  createEntityChangedPayload,
  matchesEntityTypePattern,
  TOKEN_PERMISSIONS,
  WORKFLOW_SCOPE_TYPES,
  type ActorType,
  type AdeThreadBinding,
  type AuditUndoPayload,
  type ContentTrustTier,
  type EntityRef,
  type InkadeEntityChangeAction,
  type Space,
  type SpaceId,
  type TaskAssignmentRecord,
  type TaskId,
  type TaskRecord,
  type ThreadBindingId,
  type UserId,
  type WakeReason,
  type WorkflowScopeType,
  type WorkflowStateCategory,
  type WorkflowStateRecord,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AuditService } from "../audit-service.ts";
import { isWorkspaceOwnerPrincipal } from "../scope-guard.ts";

export interface TaskWakeEvent {
  readonly eventType:
    | Extract<WakeReason, "task_delegated">
    | Extract<WakeReason, "cancel_requested">;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly target: EntityRef;
  readonly bindingId: ThreadBindingId;
  readonly triggerActorType: ActorType;
  readonly triggerActorId: string | null;
  readonly prompt?: string | undefined;
  readonly reason?: string | undefined;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface TaskServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly sseHub: SseHub;
  readonly auditService?: AuditService | undefined;
  /**
   * Delegation wake dispatcher. Receives the outermost pipeline context so the bridge can defer
   * `rateLimiter` bookkeeping, long-poll notifications and SSE until the transaction commits.
   */
  readonly onWakeEvent?:
    | ((event: TaskWakeEvent, ctx?: ExecutionContext) => Promise<void> | void)
    | undefined;
}

export interface TaskDeleteResult {
  readonly deleted: true;
  readonly hard: boolean;
  readonly id: TaskId;
}

export interface TaskDelegationResult {
  readonly task: TaskRecord;
  readonly binding: AdeThreadBinding;
  readonly assignment: TaskAssignmentRecord;
}

export interface TaskReleaseDelegateResult {
  readonly task: TaskRecord;
  readonly binding: AdeThreadBinding | null;
}

export interface TaskCancelDelegateResult {
  readonly task: TaskRecord;
  readonly binding: AdeThreadBinding | null;
  readonly cancelState: "canceled" | "cancel_requested" | "released";
}

export interface TaskBatchUpdateResult {
  readonly updated: readonly TaskRecord[];
  readonly updatedCount: number;
}

const TRUST_TIER_ORDER: Readonly<Record<ContentTrustTier, number>> = {
  owner_authored: 4,
  collaborator_input: 3,
  agent_authored: 2,
  external_clip: 1,
  external_ingest: 0,
};

const SCOPE_PRECEDENCE: Readonly<Record<WorkflowScopeType, number>> = {
  project: 3,
  space: 2,
  workspace: 1,
};

export function resolveTaskAuthorTrustTier(principal: Principal): ContentTrustTier {
  if (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token) return CONTENT_TRUST_TIERS.byKey.AgentAuthored;
  return isWorkspaceOwnerPrincipal(principal) ? "owner_authored" : "collaborator_input";
}

export function pickMinimumTrustTier(
  a: ContentTrustTier,
  b: ContentTrustTier,
): ContentTrustTier {
  return TRUST_TIER_ORDER[a] <= TRUST_TIER_ORDER[b] ? a : b;
}

export function resolveReporterId(principal: Principal): UserId | null {
  return principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? asUserId(principal.userId) : null;
}

/**
 * Immutable principal preflight for lock-free `@inkade/core/schedule-runtime` (`chrono-node`)
 * quick-syntax parsing on task creation.
 *
 * Intentionally inspects zero mutable DB rows (`spaces`, `tasks`, `projects`) so atomic groups,
 * concurrent space creation, and child-space descendant grants can never drift between `prepare`
 * and `commit`. Any caller passing this check is strictly authorized to invoke task quick-syntax
 * resolution; commit-time authorization remains authoritative for space, tag, and relation scope.
 */
export function canPrepareTaskCreate(principal: Principal): boolean {
  const scope = principal.scope;
  if (
    scope.permission !== TOKEN_PERMISSIONS.byKey.Write &&
    scope.permission !== TOKEN_PERMISSIONS.byKey.Admin
  ) {
    return false;
  }
  if (scope.spaceIds !== "*" && scope.spaceIds.length === 0) return false;
  if (
    scope.allowedEntityTypes != null &&
    !scope.allowedEntityTypes.some((pattern) =>
      matchesEntityTypePattern(CORE_ENTITY_TYPES.byKey.Task, pattern),
    )
  ) {
    return false;
  }
  if (scope.tagAllowlist != null && scope.tagAllowlist.length === 0) return false;
  const trustTier = resolveTaskAuthorTrustTier(principal);
  if (scope.allowedTrustTiers != null && !scope.allowedTrustTiers.includes(trustTier)) {
    return false;
  }
  return true;
}

export async function pickApplicableWorkflowState(
  kernel: Pick<InkadeDbKernel, "work">,
  workspaceId: WorkspaceId,
  spaceId: SpaceId,
  projectId: string | null | undefined,
  categories: readonly WorkflowStateCategory[],
): Promise<WorkflowStateRecord | null> {
  let states = await kernel.work.listWorkflowStates(workspaceId);
  if (states.length === 0) {
    states = await kernel.work.ensureWorkspaceDefaultStates(workspaceId);
  }
  const eligible = states
    .filter((s) => {
      if (!categories.includes(s.category)) return false;
      if (s.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) return true;
      if (s.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space) return s.scopeId === spaceId;
      return projectId != null && s.scopeId === projectId;
    })
    .sort((a, b) => {
      const catDiff = categories.indexOf(a.category) - categories.indexOf(b.category);
      if (catDiff !== 0) return catDiff;
      const scopeDiff = SCOPE_PRECEDENCE[b.scopeType] - SCOPE_PRECEDENCE[a.scopeType];
      if (scopeDiff !== 0) return scopeDiff;
      return a.position - b.position;
    });
  return eligible[0] ?? null;
}

export function isWorkflowStateAllowedForTask(
  state: WorkflowStateRecord,
  spaceId: SpaceId,
  projectId: string | null,
): boolean {
  if (state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) return true;
  if (state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space) return state.scopeId === spaceId;
  return projectId !== null && state.scopeId === projectId;
}

/**
 * Emits one `task` entity-change frame.
 *
 * Inside a `CommandPipeline` (`ctx.postCommit` present) the frame is queued and only fires after
 * the outermost transaction commits, so a rolled-back task write emits zero SSE frames. Direct
 * service calls outside the pipeline keep the original synchronous behaviour.
 */
export function publishTaskEvent(
  deps: Pick<TaskServiceDeps, "sseHub">,
  principal: Principal,
  action: InkadeEntityChangeAction,
  task: Pick<TaskRecord, "id" | "spaceId" | "projectId" | "tags">,
  ctx?: ExecutionContext,
  meta?: Readonly<Record<string, unknown>>,
): void {
  if (ctx?.suppressSse) return;
  const publish = () => publishTaskEventNow(deps, principal, action, task, meta);
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueSse(publish);
    return;
  }
  publish();
}

function publishTaskEventNow(
  deps: Pick<TaskServiceDeps, "sseHub">,
  principal: Principal,
  action: InkadeEntityChangeAction,
  task: Pick<TaskRecord, "id" | "spaceId" | "projectId" | "tags">,
  meta?: Readonly<Record<string, unknown>>,
): void {
  deps.sseHub.publish({
    type: "entity.changed",
    workspaceId: principal.workspaceId,
    spaceId: task.spaceId,
    entityType: CORE_ENTITY_TYPES.byKey.Task,
    entityId: task.id,
    tags: task.tags,
    actorType: principal.actorType,
    payload: createEntityChangedPayload({
      entity: "task",
      action,
      entityId: task.id,
      taskId: task.id,
      projectId: task.projectId,
      target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id },
      meta: meta ?? null,
    }),
  });
}

/** Builds a strict schema-valid `task_restore` undo snapshot from a pre-mutation task record. */
export function buildTaskRestoreUndoPayload(before: TaskRecord): AuditUndoPayload {
  return {
    kind: "task_restore",
    taskId: before.id,
    spaceId: before.spaceId,
    priorTrashedAt: before.trashedAt,
    priorFields: {
      title: before.title,
      ...(before.descriptionMarkdown.length <= 32_768
        ? { descriptionMarkdown: before.descriptionMarkdown }
        : {}),
      statusId: before.statusId,
      priority: before.priority,
      projectId: before.projectId,
      milestoneId: before.milestoneId,
      scheduledDate: before.scheduledDate,
      scheduledEndDate: before.scheduledEndDate ?? null,
      dueDate: before.dueDate,
      assigneeId: before.assigneeId,
      version: before.version,
    },
  };
}

/** Builds a schema-valid `task_delete` undo payload for newly created tasks. */
export function buildTaskDeleteUndoPayload(taskId: TaskId): AuditUndoPayload {
  return {
    kind: "task_delete",
    taskId,
  };
}

export async function recordTaskAudit(
  deps: TaskServiceDeps,
  principal: Principal,
  options: {
    readonly action: string;
    readonly spaceId: SpaceId | null;
    readonly summary: string;
    readonly entityId?: TaskId | undefined;
    readonly entityVersionBefore?: number | null | undefined;
    readonly entityVersionAfter?: number | null | undefined;
    readonly reversible?: boolean | undefined;
    readonly undoPayload?: AuditUndoPayload | null | undefined;
    readonly recordImmediately?: boolean | undefined;
  },
  ctx?: ExecutionContext,
): Promise<void> {
  if (!deps.auditService || ctx?.suppressAudit) return;
  const resource = options.entityId ? `task:${options.entityId}` : "task";
  const payload = {
    action: options.action,
    resource,
    spaceId: options.spaceId,
    summary: options.summary,
    ...(options.entityId !== undefined
      ? { entityType: "task" as const, entityId: options.entityId }
      : {}),
    ...(options.entityVersionBefore !== undefined
      ? { entityVersionBefore: options.entityVersionBefore }
      : {}),
    ...(options.entityVersionAfter !== undefined
      ? { entityVersionAfter: options.entityVersionAfter }
      : {}),
    ...(options.reversible !== undefined ? { reversible: options.reversible } : {}),
    ...(options.undoPayload !== undefined ? { undoPayload: options.undoPayload } : {}),
  };
  if (options.recordImmediately || ctx?.auditSink?.recorded) {
    await deps.auditService.recordCapturedEvent(principal, payload, ctx);
    return;
  }
  await deps.auditService.captureOrRecord(
    principal,
    {
      fallbackAction: options.action,
      fallbackResource: resource,
      ...payload,
    },
    ctx,
  );
}

export function resolveVisibleSpacesMap(
  allSpaces: readonly Space[],
): Map<SpaceId, Space> {
  return new Map(allSpaces.map((s) => [s.id, s]));
}
