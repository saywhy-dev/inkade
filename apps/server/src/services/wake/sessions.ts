import {
  ID_PREFIXES,
  InkadeError,
  type ApiTokenId,
  type BridgeSessionRecord,
  type HeartbeatBridgeSessionInput,
  type WorkspaceId,
} from "@inkade/core";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import { BRIDGE_TOKEN_CAPABILITY_KEY, type WakeServiceRepos } from "./types.ts";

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
  repos: Pick<WakeServiceRepos, "wakeRepo">,
  workspaceId: WorkspaceId,
  externalThreadId: string | null | undefined,
): Promise<BridgeSessionRecord | null> {
  if (!externalThreadId) return null;
  const sessions = await repos.wakeRepo.listBridgeSessions(workspaceId, {
    includeOffline: true,
  });
  return sessions.find((s) => s.externalThreadId === externalThreadId) ?? null;
}

/**
 * True when the session was registered by a different token, so a forged
 * `x-inkade-session-id` header can never open somebody else's queue.
 */
export async function isForeignSessionOp(
  repos: Pick<WakeServiceRepos, "wakeRepo">,
  principal: Principal,
  externalThreadId: string | null | undefined,
): Promise<boolean> {
  if (principal.kind !== "token") return false;
  const ownerTokenId = ownerTokenIdOfSession(
    await findRegisteredSessionOp(repos, principal.workspaceId, externalThreadId),
  );
  return ownerTokenId !== null && ownerTokenId !== principal.tokenId;
}

export async function heartbeatBridgeSessionOp(
  repos: Pick<WakeServiceRepos, "wakeRepo">,
  sseHub: SseHub,
  principal: Principal,
  input: HeartbeatBridgeSessionInput,
): Promise<{ readonly session: BridgeSessionRecord; readonly created: boolean }> {
  const existingOwnerTokenId = ownerTokenIdOfSession(
    await findRegisteredSessionOp(repos, principal.workspaceId, input.externalThreadId),
  );
  if (
    existingOwnerTokenId !== null &&
    principal.kind === "token" &&
    existingOwnerTokenId !== principal.tokenId
  ) {
    throw new InkadeError(
      "FORBIDDEN",
      `Bridge session "${input.externalThreadId}" is bound to another API token`,
    );
  }

  // The registering token owns the thread; a human heartbeat keeps an existing binding.
  const ownerTokenId = principal.kind === "token" ? principal.tokenId : existingOwnerTokenId;
  const capabilities =
    ownerTokenId === null
      ? input.capabilities
      : { ...input.capabilities, [BRIDGE_TOKEN_CAPABILITY_KEY]: ownerTokenId };

  const result = await repos.wakeRepo.upsertBridgeSession(principal.workspaceId, {
    ...input,
    ...(capabilities !== undefined ? { capabilities } : {}),
  });
  sseHub.publish({
    type: "bridge.session.updated",
    workspaceId: principal.workspaceId,
    spaceId: null,
    actorType: principal.actorType,
    payload: {
      action: result.session.status === "offline" ? "offline" : "heartbeat",
      session: result.session,
    },
  });
  return result;
}
