import {
  ACTOR_TYPES,
  apiTokenIdSchema,
  asUserId,
  DEFAULT_LOCAL_OWNER_ID,
  INKADE_ERROR_CODES,
  InkadeError,
  type TokenScope,
  type TokenScopeInput,
  type HumanAgentActorType,
  type WakeEnvelope,
  type WorkspaceId,
  TOKEN_PERMISSIONS,
  WAKE_REASONS,
  WORKSPACE_ROLES,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { CommentMentionWakeEvent } from "../entity-comment-service.ts";
import type { TaskWakeEvent } from "../task/types.ts";
import type { WakeService } from "../wake-service.ts";

/**
 * Wake bridges sit between domain events (task delegation, comment mentions) and the wake queue.
 * They build the privileged internal principal themselves so domain services never hand a
 * synthesized token scope to the wake layer.
 */
const INTERNAL_WAKE_ADMIN_SCOPE: TokenScope = {
  permission: TOKEN_PERMISSIONS.byKey.Admin,
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
} satisfies TokenScopeInput & TokenScope;

function buildInternalWakePrincipal(
  workspaceId: WorkspaceId,
  actorType: HumanAgentActorType,
  actorId: string | null | undefined,
): Principal {
  if (actorType === ACTOR_TYPES.byKey.Agent && actorId) {
    const parsedToken = apiTokenIdSchema.safeParse(actorId);
    if (parsedToken.success) {
      return {
        kind: "token",
        tokenId: parsedToken.data,
        tokenName: "delegated-worker",
        workspaceId,
        scope: INTERNAL_WAKE_ADMIN_SCOPE,
        actorType: "agent",
        actorId: parsedToken.data,
      };
    }
  }
  const userId = asUserId(actorId?.trim() || DEFAULT_LOCAL_OWNER_ID);
  return {
    kind: "user",
    userId,
    workspaceId,
    workspaceRole: WORKSPACE_ROLES.byKey.Owner,
    scope: INTERNAL_WAKE_ADMIN_SCOPE,
    actorType: "human",
    actorId: userId,
  };
}

/**
 * A delegated task that trips the per-target wake rate limit must not fail the delegation
 * mutation that produced the event; every other wake error stays fatal.
 */
function isSwallowableWakeError(err: unknown): boolean {
  return err instanceof InkadeError && err.code === INKADE_ERROR_CODES.byKey.RateLimited;
}

export function createTaskWakeEventBridge(
  wake: WakeService,
): (event: TaskWakeEvent, ctx?: ExecutionContext) => Promise<void> {
  return async (event, ctx) => {
    const actorType = event.triggerActorType === ACTOR_TYPES.byKey.Agent ? "agent" : "human";
    const principal = buildInternalWakePrincipal(
      event.workspaceId,
      actorType,
      event.triggerActorId,
    );
    const title =
      typeof event.payload.title === "string" && event.payload.title.trim().length > 0
        ? event.payload.title.trim()
        : event.target.entityId;
    const isCancel = event.eventType === "cancel_requested";
    const summary = isCancel
      ? `Task delegation canceled: ${title}`.slice(0, 120)
      : `Task delegated: ${title}`.slice(0, 120);
    const messageText = isCancel
      ? event.reason?.trim() || `Cancel requested for delegated task "${title}".`
      : event.prompt?.trim() || `Delegated task "${title}" is ready for execution.`;

    try {
      await wake.enqueueWake(
        principal,
        {
          target: event.target,
          bindingId: event.bindingId,
          reason: event.eventType,
          senderKind: actorType === ACTOR_TYPES.byKey.Agent ? "system" : "owner",
          senderName: actorType === ACTOR_TYPES.byKey.Agent ? "Agent" : "Owner",
          summary,
          messageText,
        },
        ctx,
      );
    } catch (err) {
      if (!isSwallowableWakeError(err)) throw err;
    }
  };
}

export function createCommentMentionWakeBridge(
  wake: WakeService,
): (event: CommentMentionWakeEvent, ctx?: ExecutionContext) => Promise<WakeEnvelope | null> {
  return (event, ctx) => {
    const actorType = event.senderType === "agent" ? "agent" : "human";
    const principal = buildInternalWakePrincipal(
      event.workspaceId,
      actorType,
      event.senderActorId ?? event.comment.authorId,
    );
    const summary = `Mention on "${event.targetTitle}" by ${event.senderName}`.slice(0, 120);
    const messageText =
      event.prompt?.trim() || event.comment.bodyMarkdown.trim() || summary;

    return wake.enqueueWake(
      principal,
      {
        target: event.target,
        ...(event.binding ? { bindingId: event.binding.id } : {}),
        ...(event.bridgeSessionId ? { bridgeSessionId: event.bridgeSessionId } : {}),
        commentId: event.comment.id,
        reason: WAKE_REASONS.byKey.CommentMention,
        senderKind: event.senderType === "agent" ? "system" : event.senderType,
        senderName: event.senderName,
        summary,
        messageText,
      },
      ctx,
    );
  };
}
