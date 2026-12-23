import {
  CORE_ENTITY_TYPES,
  evaluateScopeAccess,
  TOKEN_PERMISSIONS,
  type ApiTokenId,
  type ContentTrustTier,
  type InkadeEntityKind,
  type InkadeEvent,
  type OpenEntityType,
  type ScopeTarget,
  type Space,
  type SpaceId,
  type TokenScope,
  type UserId,
} from "@inkade/core";

export interface SseSubscriberIdentity {
  readonly tokenId?: ApiTokenId | null | undefined;
  readonly userId?: UserId | null | undefined;
  readonly embedSessionId?: string | null | undefined;
}

const CORE_ENTITY_TYPE_SET = new Set<string>(CORE_ENTITY_TYPES.values);

function resolveEnvelopeEntityType(envelope: InkadeEvent): OpenEntityType {
  if (envelope.entityType) {
    return envelope.entityType;
  }
  if (envelope.documentId) {
    return CORE_ENTITY_TYPES.byKey.Document;
  }
  if (envelope.type === "entity.changed") {
    const kind: InkadeEntityKind = envelope.payload.entity;
    if (envelope.payload.target?.entityType) {
      return envelope.payload.target.entityType;
    }
    if (CORE_ENTITY_TYPE_SET.has(kind)) {
      return kind as OpenEntityType;
    }
    if (kind === "template") return CORE_ENTITY_TYPES.byKey.DocumentTemplate;
    if (kind === "preferences") return CORE_ENTITY_TYPES.byKey.UserPreferences;
    if (kind === "artifact") return CORE_ENTITY_TYPES.byKey.DocumentArtifact;
    return CORE_ENTITY_TYPES.byKey.Space;
  }
  if (envelope.type === "wake.enqueued") {
    return envelope.payload.wake.target.entityType;
  }
  if (envelope.type === "wake.acked" && envelope.payload.target?.entityType) {
    return envelope.payload.target.entityType;
  }
  return CORE_ENTITY_TYPES.byKey.Document;
}

function resolveCustomSubtype(envelope: InkadeEvent): string | undefined {
  if (envelope.type !== "entity.changed") {
    return undefined;
  }
  const sub = envelope.payload.entitySubtype;
  return typeof sub === "string" && sub.startsWith("custom:") ? sub : undefined;
}

function visibleToScope(
  scope: TokenScope,
  entityType: OpenEntityType,
  spaceId: SpaceId | null,
  tags: readonly string[] | undefined,
  entitySubtype: string | undefined,
  trustTier: string | undefined,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
): boolean {
  const target = {
    entityType,
    ...(entitySubtype !== undefined ? { entitySubtype } : {}),
    spaceId,
    ...(tags !== undefined ? { tags } : {}),
    ...(trustTier !== undefined ? { trustTier: trustTier as ContentTrustTier } : {}),
  } as ScopeTarget;
  return evaluateScopeAccess(scope, "read", target, allSpaces).allowed;
}

const RESTRICTED_TOKEN_SUPPRESSED_POKE_REASONS = new Set<string>([
  "rest_write",
  "mcp_write",
  "calendar_refresh",
  "briefing",
  "ingest",
  "rollback",
  "system_write",
]);

function isUnrestrictedSyncPokeScope(scope: TokenScope): boolean {
  return (
    scope.spaceIds === "*" &&
    scope.tagAllowlist === undefined &&
    (!scope.allowedEntityTypes || scope.allowedEntityTypes.includes("*"))
  );
}

function isSyncPokeVisible(
  envelope: Extract<InkadeEvent, { readonly type: "sync.poke" }>,
  scope: TokenScope,
): boolean {
  const isUnrestricted = isUnrestrictedSyncPokeScope(scope);
  if (envelope.payload.reason === "sync_push" && !isUnrestricted) {
    // D3: a sync_push poke is only evidence of activity in a space the token may read.
    // Missing/empty `affectedSpaceIds` fails closed for restricted tokens.
    const affectedSpaceIds = (
      envelope.payload as { readonly affectedSpaceIds?: readonly string[] | undefined }
    ).affectedSpaceIds;
    const intersects =
      affectedSpaceIds !== undefined &&
      affectedSpaceIds.length > 0 &&
      (scope.spaceIds === "*" ||
        affectedSpaceIds.some((spaceId) => (scope.spaceIds as readonly string[]).includes(spaceId)));
    if (!intersects) return false;
  }
  if (
    envelope.payload.reason !== undefined &&
    RESTRICTED_TOKEN_SUPPRESSED_POKE_REASONS.has(envelope.payload.reason)
  ) {
    // Narrowly scoped tokens already receive scope-filtered domain events; suppress workspace-wide
    // write pokes so out-of-scope entity writes never create a cross-space activity side-channel.
    return isUnrestricted;
  }
  return true;
}

function isPreferencesEventVisible(
  payload: Extract<InkadeEvent, { readonly type: "entity.changed" }>["payload"],
  subscriberIdentity: SseSubscriberIdentity | undefined,
): boolean {
  const { targetTokenId, targetUserId, entityId } = payload;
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

function isEmbedShellEventVisible(
  envelope: Extract<InkadeEvent, { readonly type: "embed.shell_event" }>,
  scope: TokenScope,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  subscriberIdentity: SseSubscriberIdentity | undefined,
): boolean {
  if (envelope.spaceId !== null) {
    const entityType = resolveEnvelopeEntityType(envelope);
    const access = visibleToScope(
      scope,
      entityType,
      envelope.spaceId,
      envelope.tags,
      undefined,
      envelope.trustTier,
      allSpaces,
    );
    if (!access) {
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
  return scope.permission === TOKEN_PERMISSIONS.byKey.Admin && scope.spaceIds === "*" && !subscriberIdentity?.tokenId;
}

function isSpaceScopedEnvelope(envelope: InkadeEvent): boolean {
  if (envelope.type === "briefing.wakeup") return true;
  if (
    envelope.type === "entity.changed" &&
    (envelope.payload.entity === "space" ||
      envelope.payload.entity === "briefing_job" ||
      (envelope.payload.entity === "briefing_run" && !envelope.documentId && !envelope.entityId))
  ) {
    return true;
  }
  return (
    (envelope.type === "agent.tool.started" || envelope.type === "agent.tool.finished") &&
    !envelope.documentId &&
    !envelope.entityId
  );
}

export function isEventVisibleToScope(
  envelope: InkadeEvent,
  scope: TokenScope,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  subscriberIdentity?: SseSubscriberIdentity,
): boolean {
  if (envelope.type === "sync.poke") {
    return isSyncPokeVisible(envelope, scope);
  }
  if (
    envelope.type === "entity.changed" &&
    (envelope.payload.entity === "preferences" || envelope.payload.entity === "user_preferences")
  ) {
    return isPreferencesEventVisible(envelope.payload, subscriberIdentity);
  }
  if (envelope.type === "embed.shell_event") {
    return isEmbedShellEventVisible(envelope, scope, allSpaces, subscriberIdentity);
  }
  if (envelope.spaceId === null) {
    return scope.permission === TOKEN_PERMISSIONS.byKey.Admin && scope.spaceIds === "*";
  }
  if (isSpaceScopedEnvelope(envelope)) {
    return evaluateScopeAccess(
      scope,
      "read",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Space,
        spaceId: envelope.spaceId,
      },
      allSpaces,
    ).allowed;
  }
  return visibleToScope(
    scope,
    resolveEnvelopeEntityType(envelope),
    envelope.spaceId,
    envelope.tags,
    resolveCustomSubtype(envelope),
    envelope.trustTier,
    allSpaces,
  );
}
