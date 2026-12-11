import {
  CORE_ENTITY_TYPES,
  evaluateScopeAccess,
  type ApiTokenId,
  type EntityType,
  type InkadeEntityKind,
  type InkadeEvent,
  type Space,
  type TokenScope,
  type UserId,
} from "@inkade/core";

export interface SseSubscriberIdentity {
  readonly tokenId?: ApiTokenId | null | undefined;
  readonly userId?: UserId | null | undefined;
  readonly embedSessionId?: string | null | undefined;
}

const CORE_ENTITY_TYPE_SET = new Set<string>(CORE_ENTITY_TYPES);

function resolveEnvelopeEntityType(envelope: InkadeEvent): EntityType {
  if (envelope.entityType) {
    return envelope.entityType;
  }
  if (envelope.documentId) {
    return "document";
  }
  if (envelope.type === "entity.changed") {
    const kind: InkadeEntityKind = envelope.payload.entity;
    if (envelope.payload.target?.entityType) {
      return envelope.payload.target.entityType;
    }
    if (CORE_ENTITY_TYPE_SET.has(kind)) {
      return kind as EntityType;
    }
    if (kind === "template") return "document_template";
    if (kind === "preferences") return "user_preferences";
    if (kind === "artifact") return "document_artifact";
    return "space";
  }
  if (envelope.type === "wake.enqueued") {
    return envelope.payload.wake.target.entityType;
  }
  if (envelope.type === "wake.acked" && envelope.payload.target?.entityType) {
    return envelope.payload.target.entityType;
  }
  return "document";
}

function resolveCustomSubtype(envelope: InkadeEvent): string | undefined {
  if (envelope.type !== "entity.changed") {
    return undefined;
  }
  const sub = envelope.payload.entitySubtype;
  return typeof sub === "string" && sub.startsWith("custom:") ? sub : undefined;
}

export function isEventVisibleToScope(
  envelope: InkadeEvent,
  scope: TokenScope,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  subscriberIdentity?: SseSubscriberIdentity,
): boolean {
  if (envelope.type === "sync.poke") {
    if (envelope.payload.reason === "rest_write") {
      // Narrowly scoped tokens already receive scope-filtered domain events; suppress workspace-wide
      // REST pokes so out-of-scope entity writes never create a cross-space activity side-channel.
      const isUnrestricted =
        scope.spaceIds === "*" &&
        scope.tagAllowlist === undefined &&
        (!scope.allowedEntityTypes || scope.allowedEntityTypes.includes("*"));
      if (!isUnrestricted) {
        return false;
      }
    }
    return true;
  }

  if (
    envelope.type === "entity.changed" &&
    (envelope.payload.entity === "preferences" || envelope.payload.entity === "user_preferences")
  ) {
    const { targetTokenId, targetUserId, entityId } = envelope.payload;
    if (targetTokenId) {
      return subscriberIdentity?.tokenId === targetTokenId;
    }
    if (targetUserId) {
      return !subscriberIdentity?.tokenId && subscriberIdentity?.userId === targetUserId;
    }
    if (typeof entityId === "string") {
      if (entityId.startsWith("token:")) {
        return subscriberIdentity?.tokenId === entityId.slice("token:".length);
      }
      if (entityId.startsWith("user:")) {
        return (
          !subscriberIdentity?.tokenId &&
          subscriberIdentity?.userId === entityId.slice("user:".length)
        );
      }
    }
    return false;
  }

  if (envelope.type === "embed.shell_event") {
    if (envelope.spaceId !== null) {
      const entityType = resolveEnvelopeEntityType(envelope);
      const access = evaluateScopeAccess(
        scope,
        "read",
        {
          entityType,
          spaceId: envelope.spaceId,
          tags: envelope.tags,
        },
        allSpaces,
      );
      if (!access.allowed) {
        return false;
      }
    }
    if (
      envelope.payload.embedSessionId &&
      subscriberIdentity?.embedSessionId === envelope.payload.embedSessionId
    ) {
      return true;
    }
    if (
      envelope.payload.targetTokenId &&
      subscriberIdentity?.tokenId === envelope.payload.targetTokenId
    ) {
      return true;
    }
    if (
      envelope.payload.targetUserId &&
      subscriberIdentity?.userId === envelope.payload.targetUserId &&
      !subscriberIdentity.tokenId
    ) {
      return true;
    }
    return scope.permission === "admin" && scope.spaceIds === "*" && !subscriberIdentity?.tokenId;
  }

  if (envelope.spaceId === null) {
    return scope.permission === "admin" && scope.spaceIds === "*";
  }

  if (
    (envelope.type === "entity.changed" &&
      (envelope.payload.entity === "space" ||
        envelope.payload.entity === "briefing_job" ||
        (envelope.payload.entity === "briefing_run" && !envelope.documentId && !envelope.entityId))) ||
    envelope.type === "briefing.wakeup" ||
    ((envelope.type === "agent.tool.started" || envelope.type === "agent.tool.finished") &&
      !envelope.documentId &&
      !envelope.entityId)
  ) {
    return evaluateScopeAccess(
      scope,
      "read",
      {
        entityType: "space",
        spaceId: envelope.spaceId,
      },
      allSpaces,
    ).allowed;
  }

  const customSubtype = resolveCustomSubtype(envelope);
  return evaluateScopeAccess(
    scope,
    "read",
    {
      entityType: resolveEnvelopeEntityType(envelope),
      ...(customSubtype ? { entitySubtype: customSubtype } : {}),
      spaceId: envelope.spaceId,
      tags: envelope.tags,
    },
    allSpaces,
  ).allowed;
}
