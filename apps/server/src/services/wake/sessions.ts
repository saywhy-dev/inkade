import {
  AUDIT_PRINCIPAL_KINDS,
  ID_PREFIXES,
  InkadeError,
  type ApiTokenId,
  type BridgeSessionRecord,
  type EntityRef,
  type HeartbeatBridgeSessionInput,
  type ListBridgeSessionsInput,
  type WorkspaceId,
} from "@inkade/core";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { getAllWorkspaceSpaces } from "../scope-guard.ts";
import {
  batchLoadEntityTargets,
  evaluateLoadedTargetAccess,
  formatEntityRefKey,
} from "../entity-target-auth.ts";
import { BRIDGE_TOKEN_CAPABILITY_KEY, type WakeServiceKernel } from "./types.ts";

/** The token that registered a bridge session owns every wake addressed to that thread. */
export function ownerTokenIdOfSession(
  session: BridgeSessionRecord | null | undefined,
): ApiTokenId | null {
  const raw = session?.capabilities[BRIDGE_TOKEN_CAPABILITY_KEY];
  return typeof raw === "string" && raw.startsWith(`${ID_PREFIXES.apiToken}_`)
    ? (raw as ApiTokenId)
    : null;
}

export async function findRegisteredSessionOp(
  kernel: Pick<WakeServiceKernel, "object">,
  workspaceId: WorkspaceId,
  externalThreadId: string | null | undefined,
): Promise<BridgeSessionRecord | null> {
  if (!externalThreadId) return null;
  const sessions = await kernel.object.listBridgeSessions(workspaceId, {
    includeOffline: true,
  });
  return sessions.find((s) => s.externalThreadId === externalThreadId) ?? null;
}

/**
 * True when the session was registered by a different token, so a forged
 * `x-inkade-session-id` header can never open somebody else's queue.
 */
export async function isForeignSessionOp(
  kernel: Pick<WakeServiceKernel, "object">,
  principal: Principal,
  externalThreadId: string | null | undefined,
): Promise<boolean> {
  if (principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.Token) return false;
  const ownerTokenId = ownerTokenIdOfSession(
    await findRegisteredSessionOp(kernel, principal.workspaceId, externalThreadId),
  );
  return ownerTokenId !== null && ownerTokenId !== principal.tokenId;
}

/**
 * Fail-closed ownership guard for any write path that targets a concrete bridge session: a token
 * may never bind, enqueue to, or steer a session registered by another token.
 */
export function assertBridgeSessionNotForeign(
  principal: Principal,
  session: BridgeSessionRecord | null | undefined,
): void {
  if (principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.Token) return;
  const ownerTokenId = ownerTokenIdOfSession(session);
  if (ownerTokenId !== null && ownerTokenId !== principal.tokenId) {
    throw new InkadeError(
      "FORBIDDEN",
      `Bridge session "${session?.externalThreadId ?? "unknown"}" is bound to another API token`,
    );
  }
}

/**
 * Lists bridge sessions visible to the caller. Token principals only see sessions they registered,
 * plus unowned sessions and sessions bound to an entity inside their own read scope.
 */
export async function listVisibleBridgeSessionsOp(
  kernel: WakeServiceKernel,
  principal: Principal,
  options?: ListBridgeSessionsInput,
): Promise<readonly BridgeSessionRecord[]> {
  const sessions = await kernel.object.listBridgeSessions(principal.workspaceId, options);
  if (principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.Token || sessions.length === 0) return sessions;

  const bindings = await kernel.object.listThreadBindings(principal.workspaceId);
  const boundTargetByThreadKey = new Map<string, EntityRef>();
  for (const binding of bindings) {
    boundTargetByThreadKey.set(`${binding.adeKind}::${binding.externalThreadId}`, binding.target);
  }

  const allSpaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
  const targetCache = await batchLoadEntityTargets(kernel, principal.workspaceId, [
    ...boundTargetByThreadKey.values(),
  ]);

  return sessions.filter((session) => {
    const ownerTokenId = ownerTokenIdOfSession(session);
    if (ownerTokenId === principal.tokenId) return true;
    const boundTarget = boundTargetByThreadKey.get(
      `${session.adeKind}::${session.externalThreadId}`,
    );
    // Unbound sessions stay discoverable only while nobody owns them (they are claimable).
    if (!boundTarget) return ownerTokenId === null;
    const loaded = targetCache.get(formatEntityRefKey(boundTarget));
    return evaluateLoadedTargetAccess(principal, loaded, "read", allSpaces);
  });
}

export async function heartbeatBridgeSessionOp(
  kernel: Pick<WakeServiceKernel, "object">,
  sseHub: SseHub,
  principal: Principal,
  input: HeartbeatBridgeSessionInput,
  ctx?: ExecutionContext,
): Promise<{ readonly session: BridgeSessionRecord; readonly created: boolean }> {
  const existingOwnerTokenId = ownerTokenIdOfSession(
    await findRegisteredSessionOp(kernel, principal.workspaceId, input.externalThreadId),
  );
  if (
    existingOwnerTokenId !== null &&
    principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token &&
    existingOwnerTokenId !== principal.tokenId
  ) {
    throw new InkadeError(
      "FORBIDDEN",
      `Bridge session "${input.externalThreadId}" is bound to another API token`,
    );
  }

  // The registering token owns the thread; a human heartbeat keeps an existing binding.
  const ownerTokenId = principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : existingOwnerTokenId;
  const capabilities =
    ownerTokenId === null
      ? input.capabilities
      : { ...input.capabilities, [BRIDGE_TOKEN_CAPABILITY_KEY]: ownerTokenId };

  const result = await kernel.object.upsertBridgeSession(principal.workspaceId, {
    ...input,
    ...(capabilities !== undefined ? { capabilities } : {}),
  });
  const publish = () =>
    sseHub.publish({
      type: "bridge.session.updated",
      workspaceId: principal.workspaceId,
      spaceId: null,
      actorType: principal.actorType,
      payload: {
        action: "heartbeat",
        session: result.session,
      },
    });
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueSse(publish);
  } else {
    publish();
  }
  return result;
}
