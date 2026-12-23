import {
  ADE_THREAD_STATUSES,
  AGENT_PENDING_REQUEST_KINDS,
  AUDIT_PRINCIPAL_KINDS,
  createId,
  DEFAULT_HOST_KIND,
  HUMAN_DECISION_URGENCIES,
  ID_PREFIXES,
  InkadeError,
  type AdeThreadBinding,
  type AgentPendingApproval,
  type EntityRef,
  type HumanDecisionUrgency,
  type OpenEntityType,
  type OutlineNodeId,
  type ThreadBindingId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { getAllWorkspaceSpaces } from "../scope-guard.ts";
import { authorizeTargetEntity } from "../entity-target-auth.ts";
import { auditBindingMutationOp, emitBindingSseOp, requireAuthorizedBindingOp, type BindingOpsDeps } from "./binding-ops.ts";

export interface RequestHumanDecisionInput {
  readonly target?: EntityRef | undefined;
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
  readonly bindingId?: ThreadBindingId | undefined;
  readonly nodeId?: OutlineNodeId | undefined;
  readonly question: string;
  readonly context?: string | undefined;
  readonly options?: readonly string[] | undefined;
  readonly urgency?: HumanDecisionUrgency | undefined;
}

export async function requestHumanDecisionOp(
  deps: BindingOpsDeps,
  principal: Principal,
  input: RequestHumanDecisionInput,
  ctx?: ExecutionContext,
): Promise<{ readonly binding: AdeThreadBinding; readonly questionId: string }> {
  const explicitTarget: EntityRef | undefined =
    input.target ??
    (input.targetType && input.targetId ? { entityType: input.targetType, entityId: input.targetId }
      : input.nodeId ? { entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: input.nodeId } : undefined);
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);

  let existing: AdeThreadBinding | null = null;
  if (input.bindingId) {
    const auth = await requireAuthorizedBindingOp(deps.kernel, principal, input.bindingId, "append", { allSpaces });
    existing = auth.binding;
    if (explicitTarget && (existing.target.entityType !== explicitTarget.entityType || existing.target.entityId !== explicitTarget.entityId)) {
      throw new InkadeError("FORBIDDEN", `Thread binding "${input.bindingId}" does not belong to ${explicitTarget.entityType} "${explicitTarget.entityId}"`);
    }
  }
  const resolvedTarget = explicitTarget ?? existing?.target;
  if (!resolvedTarget) {
    throw new InkadeError("VALIDATION_ERROR", "Either target or bindingId is required when requesting a human decision");
  }
  const { loaded } = await authorizeTargetEntity(deps.kernel, principal, resolvedTarget, "append", { allSpaces });
  const currentBindings = await deps.kernel.object.listThreadBindings(principal.workspaceId);
  const unresolvedCount = currentBindings.filter((b) => b.status === ADE_THREAD_STATUSES.byKey.WaitingInput && b.pendingApproval && !b.pendingApproval.decision).length;
  if (!existing) {
    existing = currentBindings.find(
      (b) =>
        b.target.entityType === resolvedTarget.entityType &&
        b.target.entityId === resolvedTarget.entityId &&
        b.status === ADE_THREAD_STATUSES.byKey.WaitingInput &&
        b.pendingApproval?.requestKind === AGENT_PENDING_REQUEST_KINDS.byKey.BlockingQuestion &&
        !b.pendingApproval.decision,
    ) ?? null;
    if (!existing && unresolvedCount >= 20) {
      throw new InkadeError("CONFLICT", "Too many unresolved human decision requests in Inbox Exceptions; resolve existing questions before opening new ones.");
    }
  }

  const urgency: HumanDecisionUrgency = input.urgency ?? "normal";
  const questionId = createId(ID_PREFIXES.approval);
  const pendingApproval: AgentPendingApproval = {
    id: questionId,
    action: input.question,
    risk: urgency === HUMAN_DECISION_URGENCIES.byKey.High ? "high" : "medium",
    requestKind: AGENT_PENDING_REQUEST_KINDS.byKey.BlockingQuestion,
    question: input.question,
    ...(input.context ? { context: input.context } : {}),
    ...(input.options && input.options.length > 0 ? { options: [...input.options] } : {}),
    urgency,
  };
  const now = new Date().toISOString();
  const binding = existing
    ? await deps.kernel.object.updateThreadBinding(principal.workspaceId, existing.id, {
        status: ADE_THREAD_STATUSES.byKey.WaitingInput,
        unreadResult: true,
        lastSummary: input.question,
        pendingApproval,
        lastSyncedAt: now,
      })
    : await deps.kernel.object.upsertThreadBinding(
        principal.workspaceId,
        {
          target: resolvedTarget,
          spaceId: loaded.spaceId,
          adeKind: DEFAULT_HOST_KIND,
          externalThreadId: `decision_${createId(ID_PREFIXES.agentStep)}`,
          title: input.question.slice(0, 120),
          status: ADE_THREAD_STATUSES.byKey.WaitingInput,
          lastSummary: input.question,
          unreadResult: true,
          pendingApproval,
        },
        { createdByTokenId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null },
      );
  await auditBindingMutationOp(deps.auditService, principal, loaded, binding.id, {
    action: "request_human_decision",
    summary: `Requested human decision on "${loaded.title}": ${input.question}`,
    reason: "Human decision request queued in Exceptions bucket",
  }, ctx);
  emitBindingSseOp(deps.sseHub, principal, loaded, "updated", binding.id, undefined, ctx);
  return { binding: { ...binding, targetTitle: loaded.title }, questionId };
}
