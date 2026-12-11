import type {
  AckWakeEventInput,
  AdeKind,
  ApiTokenId,
  BridgeSessionRecord,
  EntityCommentId,
  EntityRef,
  EntityType,
  HeartbeatBridgeSessionInput,
  ListBridgeSessionsInput,
  SpaceId,
  ThreadBindingId,
  WakeEnvelope,
  WakeEventId,
  WakeReason,
  WakeSenderKind,
  WakeSourcePayload,
  WorkspaceId,
} from "@inkade/core";

export interface CoalescedWakeFields {
  readonly senderKind: WakeSenderKind;
  readonly senderName: string;
  readonly summary: string;
  readonly formattedPromptText: string;
  readonly sourcePayload: WakeSourcePayload;
}

export interface EnqueueWakeEventRepoInput {
  readonly id?: WakeEventId | undefined;
  readonly bindingId: ThreadBindingId | null;
  readonly targetType: EntityType;
  readonly targetId: string;
  readonly targetTitle: string;
  readonly targetTrashedAt?: string | null | undefined;
  readonly commentId?: EntityCommentId | null | undefined;
  readonly rootWakeId?: WakeEventId | null | undefined;
  readonly hop?: number | undefined;
  readonly senderPrincipalId?: string | null | undefined;
  readonly targetAdeKind: AdeKind | null;
  readonly targetExternalThreadId: string | null;
  readonly targetWorkspacePath: string | null;
  readonly targetTokenId?: ApiTokenId | null | undefined;
  readonly senderKind: WakeSenderKind;
  readonly senderName: string;
  readonly reason: WakeReason;
  readonly summary: string;
  readonly formattedPromptText: string;
  readonly sourcePayload: WakeSourcePayload;
  readonly dedupeKey: string | null;
  readonly coalesceSinceIso?: string | null | undefined;
  readonly createdAt?: string | undefined;
  readonly onCoalesce?: ((existing: WakeEnvelope) => CoalescedWakeFields) | undefined;
}

export interface ListPendingWakeEventsOptions {
  readonly adeKind?: string | undefined;
  readonly externalThreadId?: string | undefined;
  readonly workspacePath?: string | undefined;
  readonly bindingId?: ThreadBindingId | undefined;
  readonly targetType?: EntityType | undefined;
  readonly targetId?: string | undefined;
  /** `null` matches unowned events, a token id matches that token's queue. */
  readonly targetTokenId?: ApiTokenId | null | undefined;
  /** Drops events whose target entity is in the trash, joined in SQL, so they cannot head-of-line block. */
  readonly excludeTrashedEntities?: boolean | undefined;
  /** Restricts events to entities in these spaces, joined via `entity_roots` in SQL. Empty matches nothing. */
  readonly allowedSpaceIds?: readonly SpaceId[] | undefined;
  readonly limit?: number | undefined;
}

export interface ClaimUnownedWakeEventsInput {
  readonly target: EntityRef;
  readonly bindingId: ThreadBindingId | null;
  readonly adeKind: AdeKind;
  readonly externalThreadId: string;
  readonly workspacePath?: string | null | undefined;
  readonly fallbackBindingTitle?: string | undefined;
  readonly buildTransferPrompt: (wake: WakeEnvelope) => string;
}

export interface WakeRepo {
  countRecentWakeEvents(
    workspaceId: WorkspaceId,
    filter: {
      readonly bindingId?: ThreadBindingId | null | undefined;
      readonly targetType?: EntityType | undefined;
      readonly targetId?: string | undefined;
      readonly rootWakeId?: WakeEventId | undefined;
      readonly senderPrincipalId?: string | undefined;
      readonly sinceIso: string;
    },
  ): Promise<number>;
  enqueueOrCoalesceWakeEvent(
    workspaceId: WorkspaceId,
    input: EnqueueWakeEventRepoInput,
  ): Promise<{ readonly wake: WakeEnvelope; readonly coalesced: boolean }>;
  listPendingWakeEvents(
    workspaceId: WorkspaceId,
    options?: ListPendingWakeEventsOptions,
  ): Promise<readonly WakeEnvelope[]>;
  /** Moves pending events to `skipped` without delivering them; returns how many left the queue. */
  markWakeEventsSkipped(workspaceId: WorkspaceId, wakeIds: readonly WakeEventId[]): Promise<number>;
  /** Skips up to `limit` pending events whose target entity is trashed; returns how many left the queue. */
  skipPendingWakeEventsOnTrashedEntities(workspaceId: WorkspaceId, limit: number): Promise<number>;
  /** Expires pending events created before `olderThanIso`; returns how many left the queue. */
  expireStalePendingWakeEvents(workspaceId: WorkspaceId, olderThanIso: string): Promise<number>;
  claimPendingWakeEvents(
    workspaceId: WorkspaceId,
    wakeIds: readonly WakeEventId[],
    options?: { readonly markDelivered?: boolean | undefined },
  ): Promise<readonly WakeEnvelope[]>;
  getWakeEventById(workspaceId: WorkspaceId, wakeId: WakeEventId): Promise<WakeEnvelope | null>;
  ackWakeEvent(
    workspaceId: WorkspaceId,
    wakeId: WakeEventId,
    input: AckWakeEventInput,
  ): Promise<WakeEnvelope>;
  hasPendingUnownedWakeEvents(workspaceId: WorkspaceId, target: EntityRef): Promise<boolean>;
  claimUnownedWakeEvents(
    workspaceId: WorkspaceId,
    input: ClaimUnownedWakeEventsInput,
  ): Promise<readonly WakeEnvelope[]>;
  upsertBridgeSession(
    workspaceId: WorkspaceId,
    input: HeartbeatBridgeSessionInput,
  ): Promise<{ readonly session: BridgeSessionRecord; readonly created: boolean }>;
  getBridgeSessionById(
    workspaceId: WorkspaceId,
    sessionId: string,
  ): Promise<BridgeSessionRecord | null>;
  listBridgeSessions(
    workspaceId: WorkspaceId,
    options?: ListBridgeSessionsInput,
  ): Promise<readonly BridgeSessionRecord[]>;
}
