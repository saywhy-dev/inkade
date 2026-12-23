import {
  AUDIT_PRINCIPAL_KINDS,
  BRIDGE_SESSION_STATUSES,
  ID_PREFIXES,
  InkadeError,
  type ApiTokenId,
  type BridgeSessionRecord,
  type BridgeSessionStatus,
  type EntityRef,
  type HeartbeatBridgeSessionInput,
  type ListBridgeSessionsInput,
  type WorkspaceId,
} from "@inkade/core";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { BridgeRequestContext, ExecutionContext } from "../../application/execution-context.ts";
import { getAllWorkspaceSpaces } from "../scope-guard.ts";
import {
  batchLoadEntityTargets,
  evaluateLoadedTargetAccess,
  formatEntityRefKey,
} from "../entity-target-auth.ts";
import { BRIDGE_TOKEN_CAPABILITY_KEY, type WakeServiceKernel } from "./types.ts";

/** Watch daemons send heartbeats every 30s; mark stale after 3 minutes. */
const WATCH_BRIDGE_SESSION_TTL_MS = 3 * 60 * 1_000;
/** Request-driven MCP sessions refresh `lastSeenAt` on each valid `/mcp` request. */
const MCP_BRIDGE_SESSION_TTL_MS = 15 * 60 * 1_000;
/** Event-driven hook sessions have no background keepalive daemon, so keep a 60m standby window. */
const HOOK_BRIDGE_SESSION_TTL_MS = 60 * 60 * 1_000;
/** Throttle repeated MCP `lastSeenAt` refreshes to avoid SQLite write amplification on chatty streams. */
const BRIDGE_TOUCH_THROTTLE_MS = 30 * 1_000;

/**
 * Evaluates a bridge session's effective online/offline status according to its transport tier:
 * - `capabilities.watch === true`: strict 3m heartbeat TTL
 * - `capabilities.hookDialect` (without watch): 60m standby grace window until `SessionEnd`
 * - otherwise (MCP/request-driven): 15m TTL refreshed by valid MCP requests
 */
function resolveBridgeSessionEffectiveStatus(
  session: BridgeSessionRecord,
  nowMs: number = Date.now(),
): BridgeSessionStatus {
  if (session.status !== BRIDGE_SESSION_STATUSES.byKey.Online) {
    return BRIDGE_SESSION_STATUSES.byKey.Offline;
  }
  const lastSeenMs = Date.parse(session.lastSeenAt);
  if (!Number.isFinite(lastSeenMs)) {
    return BRIDGE_SESSION_STATUSES.byKey.Offline;
  }
  const ageMs = Math.max(0, nowMs - lastSeenMs);
  if (session.capabilities.watch === true) {
    return ageMs > WATCH_BRIDGE_SESSION_TTL_MS
      ? BRIDGE_SESSION_STATUSES.byKey.Offline
      : BRIDGE_SESSION_STATUSES.byKey.Online;
  }
  const hasHookDialect =
    typeof session.capabilities.hookDialect === "string" &&
    session.capabilities.hookDialect.trim().length > 0;
  if (hasHookDialect) {
    return ageMs > HOOK_BRIDGE_SESSION_TTL_MS
      ? BRIDGE_SESSION_STATUSES.byKey.Offline
      : BRIDGE_SESSION_STATUSES.byKey.Online;
  }
  return ageMs > MCP_BRIDGE_SESSION_TTL_MS
    ? BRIDGE_SESSION_STATUSES.byKey.Offline
    : BRIDGE_SESSION_STATUSES.byKey.Online;
}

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
  nowMs: number = Date.now(),
): Promise<readonly BridgeSessionRecord[]> {
  const rawSessions = await kernel.object.listBridgeSessions(principal.workspaceId, {
    ...(options?.harnessName !== undefined ? { harnessName: options.harnessName } : {}),
    ...(options?.adeKind !== undefined ? { adeKind: options.adeKind } : {}),
    includeOffline: true,
  });
  const projected = rawSessions
    .map((session): BridgeSessionRecord => {
      const effectiveStatus = resolveBridgeSessionEffectiveStatus(session, nowMs);
      return effectiveStatus === session.status ? session : { ...session, status: effectiveStatus };
    })
    .filter((session) => {
      if (options?.status) return session.status === options.status;
      if (options?.includeOffline === false) return session.status === BRIDGE_SESSION_STATUSES.byKey.Online;
      return true;
    });
  if (principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.Token || projected.length === 0) return projected;

  const bindings = await kernel.object.listThreadBindings(principal.workspaceId);
  const boundTargetByThreadKey = new Map<string, EntityRef>();
  for (const binding of bindings) {
    boundTargetByThreadKey.set(`${binding.adeKind}::${binding.externalThreadId}`, binding.target);
  }

  const allSpaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
  const targetCache = await batchLoadEntityTargets(kernel, principal.workspaceId, [
    ...boundTargetByThreadKey.values(),
  ]);

  return projected.filter((session) => {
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

/**
 * Refreshes `lastSeenAt` for an existing bridge session on valid MCP requests without creating
 * phantom rows or overriding another token's ownership.
 */
export async function touchBridgeSessionOp(
  kernel: Pick<WakeServiceKernel, "object">,
  principal: Principal,
  bridgeContext: BridgeRequestContext | undefined,
): Promise<boolean> {
  const sessionId = bridgeContext?.sessionId?.trim();
  if (!sessionId) return false;
  const existing = await findRegisteredSessionOp(kernel, principal.workspaceId, sessionId);
  if (!existing) return false;
  if (existing.status !== BRIDGE_SESSION_STATUSES.byKey.Online) {
    return false;
  }
  const ownerTokenId = ownerTokenIdOfSession(existing);
  if (
    ownerTokenId !== null &&
    principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token &&
    ownerTokenId !== principal.tokenId
  ) {
    return false;
  }
  const workspacePathChanged =
    bridgeContext?.workspacePath !== undefined &&
    bridgeContext.workspacePath !== existing.workspacePath;
  const lastSeenMs = Date.parse(existing.lastSeenAt);
  if (
    !workspacePathChanged &&
    Number.isFinite(lastSeenMs) &&
    Date.now() - lastSeenMs < BRIDGE_TOUCH_THROTTLE_MS
  ) {
    return true;
  }
  await kernel.object.upsertBridgeSession(principal.workspaceId, {
    harnessName: existing.harnessName,
    adeKind: existing.adeKind,
    externalThreadId: existing.externalThreadId,
    ...(bridgeContext?.workspacePath !== undefined ? { workspacePath: bridgeContext.workspacePath } : {}),
    capabilities: existing.capabilities,
    status: BRIDGE_SESSION_STATUSES.byKey.Online,
  });
  return true;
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
