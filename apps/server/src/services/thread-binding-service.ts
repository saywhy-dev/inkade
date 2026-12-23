import {
  ADE_THREAD_STATUSES,
  AUDIT_PRINCIPAL_KINDS,
  createId,
  DEFAULT_HOST_KIND,
  ID_PREFIXES,
  InkadeError,
  TOKEN_PERMISSIONS,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type AgentActivityItem,
  type AgentActivityKind,
  type ApproveThreadBindingInput,
  type ClaimThreadBindingInput,
  type CreateThreadBindingInput,
  type SteerThreadBindingInput,
  type ThreadBindingId,
  type UpdateThreadBindingInput,
} from "@inkade/core";
import type { ObjectStore } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { SlidingWindowRateLimiter } from "../lib/rate-limiter.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import { getAllWorkspaceSpaces } from "./scope-guard.ts";
import {
  ackCancelBindingOp,
  approveBindingOp,
  archiveBindingOp,
  auditBindingMutationOp,
  completeBindingOp,
  emitBindingSseOp,
  requestCancelBindingOp,
  requireAuthorizedBindingOp,
  retryBindingOp,
  steerBindingOp,
  undoApprovalOp,
  type AckCancelBindingInput,
  type BindingOpsDeps,
  type RequestCancelBindingInput,
  type ThreadBindingServiceKernel,
} from "./wake/binding-ops.ts";
import { requestHumanDecisionOp, type RequestHumanDecisionInput } from "./wake/decision-ops.ts";
import { promoteDelegatedTaskOnRunningBindingInTx } from "./task/delegation.ts";
import {
  authorizeTargetEntity,
  batchLoadEntityTargets,
  evaluateLoadedTargetAccess,
  formatEntityRefKey,
} from "./entity-target-auth.ts";
import type { WakeService } from "./wake-service.ts";

export type {
  AckCancelBindingInput,
  RequestCancelBindingInput,
  ThreadBindingServiceKernel,
} from "./wake/binding-ops.ts";
export type { RequestHumanDecisionInput } from "./wake/decision-ops.ts";

/** Thread-binding listing options derived from the concrete store signature (no port mirror). */
type ListThreadBindingsOptions = Parameters<ObjectStore["listThreadBindings"]>[1];

const DEFAULT_STEER_RATE_LIMIT_MAX_PER_MIN = 20;
const DEFAULT_STEER_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_LEASE_DURATION_SEC = 1_800;

function isReadOrAppendPrincipal(principal: Principal): boolean {
  return principal.scope.permission === TOKEN_PERMISSIONS.byKey.Read || principal.scope.permission === TOKEN_PERMISSIONS.byKey.Append;
}

function hasPendingApprovalDecisionFields(
  pendingApproval: CreateThreadBindingInput["pendingApproval"],
): boolean {
  if (!pendingApproval) return false;
  return (
    (pendingApproval.decision !== undefined && pendingApproval.decision !== null) ||
    (pendingApproval.decisionNote !== undefined && pendingApproval.decisionNote !== null) ||
    (pendingApproval.decidedAt !== undefined && pendingApproval.decidedAt !== null)
  );
}

function isApprovalGatedBinding(binding: AdeThreadBinding): boolean {
  return (
    binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput ||
    (binding.pendingApproval !== undefined &&
      binding.pendingApproval !== null &&
      binding.pendingApproval.decision == null)
  );
}

function assertAppendCallerBindingMutationAllowed(
  principal: Principal,
  existing: AdeThreadBinding | null | undefined,
  mutation: {
    readonly status?: AdeThreadStatus | undefined;
    readonly pendingApproval?: CreateThreadBindingInput["pendingApproval"];
  },
): void {
  if (!isReadOrAppendPrincipal(principal)) return;

  if (hasPendingApprovalDecisionFields(mutation.pendingApproval)) {
    throw new InkadeError(
      "FORBIDDEN",
      `token permission "${principal.scope.permission}" cannot record or alter approval decisions on thread bindings`,
    );
  }

  if (!existing) return;

  if (
    existing.pendingApproval &&
    existing.pendingApproval.decision == null &&
    mutation.pendingApproval !== undefined
  ) {
    throw new InkadeError(
      "FORBIDDEN",
      `token permission "${principal.scope.permission}" cannot clear or replace an unresolved pendingApproval`,
    );
  }

  if (existing.pendingApproval != null && mutation.pendingApproval === null) {
    throw new InkadeError(
      "FORBIDDEN",
      `token permission "${principal.scope.permission}" cannot clear existing pendingApproval`,
    );
  }

  if (
    isApprovalGatedBinding(existing) &&
    mutation.status !== undefined &&
    mutation.status !== ADE_THREAD_STATUSES.byKey.WaitingInput
  ) {
    throw new InkadeError(
      "FORBIDDEN",
      `token permission "${principal.scope.permission}" cannot transition an approval-gated thread binding from "${existing.status}" to "${mutation.status}"`,
    );
  }
}

export interface AppendThreadActivityInput {
  readonly id?: string | undefined;
  readonly kind: AgentActivityKind;
  readonly summary: string;
  readonly detail?: string | null | undefined;
  readonly createdAt?: string | undefined;
  readonly meta?: Record<string, unknown> | undefined;
}

export interface RenewThreadLeaseInput {
  readonly leaseDurationSec?: number | undefined;
  readonly leaseExpiresAt?: string | undefined;
  readonly status?: AdeThreadStatus | undefined;
  readonly lastSummary?: string | null | undefined;
}

export interface ReleaseThreadBindingInput {
  readonly status?: AdeThreadStatus | undefined;
  readonly lastSummary?: string | null | undefined;
  readonly releasedAt?: string | undefined;
}

export class ThreadBindingService {
  private readonly steerRateLimiter = new SlidingWindowRateLimiter({
    maxRequests: DEFAULT_STEER_RATE_LIMIT_MAX_PER_MIN,
    windowMs: DEFAULT_STEER_RATE_LIMIT_WINDOW_MS,
    message: "Thread steering rate limit exceeded. Please wait before sending again.",
  });

  constructor(
    private readonly kernel: ThreadBindingServiceKernel,
    private readonly sseHub: SseHub,
    private readonly auditService?: AuditService,
    private readonly wakeService?: WakeService,
  ) {}

  private opsDeps(): BindingOpsDeps {
    return {
      kernel: this.kernel,
      sseHub: this.sseHub,
      auditService: this.auditService,
      wakeService: this.wakeService,
      steerRateLimiter: this.steerRateLimiter,
    };
  }

  setSteerRateLimitForTest(options: {
    readonly maxRequests?: number | undefined;
    readonly windowMs?: number | undefined;
    readonly now?: (() => number) | undefined;
  }): void {
    this.steerRateLimiter.configure(options);
  }

  async listBindings(
    principal: Principal,
    options?: ListThreadBindingsOptions,
  ): Promise<readonly AdeThreadBinding[]> {
    const allSpaces =
      options?.targetType && options.targetId
        ? (
            await authorizeTargetEntity(
              this.kernel,
              principal,
              { entityType: options.targetType, entityId: options.targetId },
              "read",
            )
          ).allSpaces
        : await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);

    const bindings = await this.kernel.object.listThreadBindings(principal.workspaceId, options);
    if (bindings.length === 0) return [];

    const targetCache = await batchLoadEntityTargets(
      this.kernel,
      principal.workspaceId,
      bindings.map((b) => b.target),
    );
    const visible: AdeThreadBinding[] = [];
    for (const binding of bindings) {
      const loaded = targetCache.get(formatEntityRefKey(binding.target));
      if (!loaded || !evaluateLoadedTargetAccess(principal, loaded, "read", allSpaces)) continue;
      visible.push({ ...binding, targetTitle: loaded.title });
    }
    return visible;
  }

  async getBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    options?: { readonly consumeSteering?: boolean | undefined },
    ctx?: ExecutionContext,
  ): Promise<{ readonly binding: AdeThreadBinding; readonly mutatedSync: boolean }> {
    const consumeSteering = options?.consumeSteering === true;
    const { binding, loaded } = await requireAuthorizedBindingOp(
      this.kernel,
      principal,
      bindingId,
      consumeSteering ? "append" : "read",
    );
    if (consumeSteering) {
      const result = await this.kernel.tx.runInTx(async () => {
        const current = await this.kernel.object.getThreadBindingById(
          principal.workspaceId,
          bindingId,
        );
        if (!current?.steeringQueue?.some((n) => !n.deliveredAt)) {
          return { updated: current ?? binding, mutated: false };
        }
        const now = new Date().toISOString();
        const updated = await this.kernel.object.updateThreadBinding(
          principal.workspaceId,
          bindingId,
          {
            steeringQueue: current.steeringQueue.map((note) =>
              !note.deliveredAt ? { ...note, deliveredAt: now } : note,
            ),
            lastSyncedAt: now,
          },
        );
        return { updated, mutated: true };
      });
      if (result.mutated) {
        emitBindingSseOp(
          this.sseHub,
          principal,
          loaded,
          "updated",
          result.updated.id,
          undefined,
          ctx,
        );
      }
      return { binding: { ...result.updated, targetTitle: loaded.title }, mutatedSync: result.mutated };
    }
    return { binding, mutatedSync: false };
  }

  async upsertBinding(
    principal: Principal,
    input: CreateThreadBindingInput,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    const [{ loaded, allSpaces }, existing] = await Promise.all([
      authorizeTargetEntity(this.kernel, principal, input.target, "append"),
      this.kernel.object.getThreadBindingByExternal(
        principal.workspaceId,
        input.adeKind ?? DEFAULT_HOST_KIND,
        input.externalThreadId,
      ),
    ]);
    if (
      existing &&
      (existing.target.entityType !== loaded.target.entityType ||
        existing.target.entityId !== loaded.target.entityId)
    ) {
      // Require write access on the currently bound entity before re-parenting an existing session.
      await authorizeTargetEntity(this.kernel, principal, existing.target, "append", {
        allowTrashed: true,
        allSpaces,
      });
    }
    assertAppendCallerBindingMutationAllowed(principal, existing, {
      status: input.status,
      pendingApproval: input.pendingApproval,
    });
    const binding = await this.kernel.tx.runInTx(async () => {
      const row = await this.kernel.object.upsertThreadBinding(
        principal.workspaceId,
        {
          ...input,
          target: loaded.target,
          spaceId: input.spaceId ?? loaded.spaceId,
        },
        { createdByTokenId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null },
      );
      await promoteDelegatedTaskOnRunningBindingInTx(this.kernel, principal.workspaceId, row);
      return row;
    });
    emitBindingSseOp(
      this.sseHub,
      principal,
      loaded,
      existing ? "updated" : "created",
      binding.id,
      undefined,
      ctx,
    );
    return { ...binding, targetTitle: loaded.title };
  }

  async updateBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: UpdateThreadBindingInput,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    const { binding, loaded } = await requireAuthorizedBindingOp(
      this.kernel,
      principal,
      bindingId,
      "append",
    );
    const normalizedInput: UpdateThreadBindingInput =
      input.status === undefined && input.pendingApproval && !input.pendingApproval.decision
        ? { ...input, status: ADE_THREAD_STATUSES.byKey.WaitingInput }
        : input;
    assertAppendCallerBindingMutationAllowed(principal, binding, {
      status: normalizedInput.status,
      pendingApproval: normalizedInput.pendingApproval,
    });
    const updated = await this.kernel.tx.runInTx(async () => {
      const row = await this.kernel.object.updateThreadBinding(
        principal.workspaceId,
        bindingId,
        normalizedInput,
      );
      await promoteDelegatedTaskOnRunningBindingInTx(this.kernel, principal.workspaceId, row);
      return row;
    });
    await auditBindingMutationOp(this.auditService, principal, loaded, bindingId, {
      action: "thread.binding.update",
      summary: `Updated thread binding "${updated.title}"`,
      reason: "Thread binding metadata update",
    }, ctx);
    emitBindingSseOp(this.sseHub, principal, loaded, "updated", updated.id, undefined, ctx);
    return { ...updated, targetTitle: loaded.title };
  }

  async appendActivity(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: AppendThreadActivityInput,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    const { binding, loaded } = await requireAuthorizedBindingOp(this.kernel, principal, bindingId, "append");
    if (binding.releasedAt !== null) {
      throw new InkadeError("CONFLICT", `Thread binding "${bindingId}" has already been released`);
    }
    const activity: AgentActivityItem = {
      id: input.id?.trim() || createId(ID_PREFIXES.agentStep),
      kind: input.kind,
      summary: input.summary.trim(),
      ...(input.detail !== undefined ? { detail: input.detail } : {}),
      createdAt: input.createdAt ?? new Date().toISOString(),
      ...(input.meta !== undefined ? { meta: input.meta } : {}),
    };
    const updated = await this.kernel.object.appendThreadActivity(
      principal.workspaceId,
      bindingId,
      activity,
    );
    await auditBindingMutationOp(this.auditService, principal, loaded, bindingId, {
      action: "thread.binding.activity",
      summary: activity.summary.slice(0, 120),
      reason: "Thread activity item appended",
    }, ctx);
    emitBindingSseOp(this.sseHub, principal, loaded, "updated", updated.id, undefined, ctx);
    return { ...updated, targetTitle: loaded.title };
  }

  async renewLease(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: RenewThreadLeaseInput = {},
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    const { binding, loaded } = await requireAuthorizedBindingOp(this.kernel, principal, bindingId, "append");
    if (binding.releasedAt !== null) {
      throw new InkadeError("CONFLICT", `Thread binding "${bindingId}" has already been released`);
    }
    assertAppendCallerBindingMutationAllowed(principal, binding, { status: input.status });
    const durationSec = input.leaseDurationSec ?? DEFAULT_LEASE_DURATION_SEC;
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      throw new InkadeError("VALIDATION_ERROR", "leaseDurationSec must be a positive number");
    }
    const now = new Date();
    const leaseExpiresAt = input.leaseExpiresAt ?? new Date(now.getTime() + durationSec * 1_000).toISOString();
    const updated = await this.kernel.tx.runInTx(async () => {
      const row = await this.kernel.object.updateThreadBinding(principal.workspaceId, bindingId, {
        leaseExpiresAt,
        lastSyncedAt: now.toISOString(),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.lastSummary !== undefined ? { lastSummary: input.lastSummary } : {}),
      });
      await promoteDelegatedTaskOnRunningBindingInTx(this.kernel, principal.workspaceId, row);
      return row;
    });
    await auditBindingMutationOp(this.auditService, principal, loaded, bindingId, {
      action: "thread.binding.heartbeat",
      summary: `Renewed lease for "${updated.title}"`,
      reason: "Thread lease heartbeat",
    }, ctx);
    emitBindingSseOp(this.sseHub, principal, loaded, "updated", updated.id, undefined, ctx);
    return { ...updated, targetTitle: loaded.title };
  }

  async releaseBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: ReleaseThreadBindingInput = {},
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    const { binding, loaded } = await requireAuthorizedBindingOp(this.kernel, principal, bindingId, "append", {
      allowTrashed: true,
    });
    assertAppendCallerBindingMutationAllowed(principal, binding, { status: input.status });
    const releasedAt = input.releasedAt ?? new Date().toISOString();
    const updated = await this.kernel.tx.runInTx(async () => {
      if (input.status !== undefined || input.lastSummary !== undefined) {
        await this.kernel.object.updateThreadBinding(principal.workspaceId, bindingId, {
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.lastSummary !== undefined ? { lastSummary: input.lastSummary } : {}),
          lastSyncedAt: releasedAt,
        });
      }
      return this.kernel.object.releaseThreadBinding(principal.workspaceId, bindingId, releasedAt);
    });
    await auditBindingMutationOp(this.auditService, principal, loaded, bindingId, {
      action: "thread.binding.release",
      summary: `Released thread binding "${updated.title}"`,
      reason: "Thread binding released",
    }, ctx);
    emitBindingSseOp(this.sseHub, principal, loaded, "updated", updated.id, { releasedAt: updated.releasedAt }, ctx);
    return { ...updated, targetTitle: loaded.title };
  }

  requestCancel(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: RequestCancelBindingInput = {},
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    return requestCancelBindingOp(this.opsDeps(), principal, bindingId, input, ctx);
  }

  ackCancel(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: AckCancelBindingInput = {},
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    return ackCancelBindingOp(this.opsDeps(), principal, bindingId, input, ctx);
  }

  approveBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: ApproveThreadBindingInput,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    return approveBindingOp(this.opsDeps(), principal, bindingId, input, ctx);
  }

  steerBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: SteerThreadBindingInput,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    return steerBindingOp(this.opsDeps(), principal, bindingId, input, ctx);
  }

  retryBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    return retryBindingOp(this.opsDeps(), principal, bindingId, ctx);
  }

  undoApproval(
    principal: Principal,
    bindingId: ThreadBindingId,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    return undoApprovalOp(this.opsDeps(), principal, bindingId, ctx);
  }

  completeBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    return completeBindingOp(this.opsDeps(), principal, bindingId, ctx);
  }

  archiveBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    return archiveBindingOp(this.opsDeps(), principal, bindingId, ctx);
  }

  async claimBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: ClaimThreadBindingInput,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    const { loaded, claimed, transferredWakes } = await this.kernel.tx.runInTx(async () => {
      const auth = await requireAuthorizedBindingOp(this.kernel, principal, bindingId, "append");
      assertAppendCallerBindingMutationAllowed(principal, auth.binding, {
        status: input.status ?? "running",
      });
      const claimedRow = await this.kernel.object.claimThreadBinding(
        principal.workspaceId,
        bindingId,
        input,
      );
      await promoteDelegatedTaskOnRunningBindingInTx(this.kernel, principal.workspaceId, claimedRow);
      const wakes = this.wakeService
        ? await this.wakeService.claimUnownedForBinding(
            principal,
            claimedRow,
            { deferPublish: true },
            ctx,
          )
        : [];
      return { loaded: auth.loaded, claimed: claimedRow, transferredWakes: wakes };
    });
    emitBindingSseOp(this.sseHub, principal, loaded, "claimed", claimed.id, undefined, ctx);
    if (transferredWakes.length > 0 && this.wakeService) {
      this.wakeService.publishTransferredWakes(loaded, principal, transferredWakes, ctx);
    }
    return { ...claimed, targetTitle: loaded.title };
  }

  requestHumanDecision(
    principal: Principal,
    input: RequestHumanDecisionInput,
    ctx?: ExecutionContext,
  ): Promise<{ readonly binding: AdeThreadBinding; readonly questionId: string }> {
    return requestHumanDecisionOp(this.opsDeps(), principal, input, ctx);
  }

  async deleteBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    ctx?: ExecutionContext,
  ): Promise<void> {
    const { loaded } = await requireAuthorizedBindingOp(this.kernel, principal, bindingId, "soft_delete", {
      allowTrashed: true,
    });
    await this.kernel.object.deleteThreadBinding(principal.workspaceId, bindingId);
    emitBindingSseOp(this.sseHub, principal, loaded, "deleted", bindingId, undefined, ctx);
  }
}
