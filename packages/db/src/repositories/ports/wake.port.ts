import type {
  AckWakeEventInput,
  AdeKind,
  BridgeSessionRecord,
  HeartbeatBridgeSessionInput,
  ListBridgeSessionsInput,
  WakeEnvelope,
  WakeEventId,
  WakeReason,
  WakeSenderKind,
  WakeSourcePayload,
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
  readonly bindingId: string | null;
  readonly documentId: string;
  readonly targetAdeKind: AdeKind | null;
  readonly targetExternalThreadId: string | null;
  readonly targetWorkspacePath: string | null;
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
  readonly bindingId?: string | undefined;
  readonly documentId?: string | undefined;
  readonly limit?: number | undefined;
}

export interface ClaimUnownedWakeEventsInput {
  readonly documentId: string;
  readonly bindingId: string | null;
  readonly adeKind: string;
  readonly externalThreadId: string;
  readonly workspacePath?: string | null | undefined;
  readonly fallbackBindingTitle?: string | undefined;
  readonly buildTransferPrompt: (wake: WakeEnvelope) => string;
}

export interface WakeRepo {
  countRecentWakeEvents(
    workspaceId: string,
    filter: {
      readonly bindingId?: string | null | undefined;
      readonly documentId?: string | undefined;
      readonly sinceIso: string;
    },
  ): Promise<number>;
  enqueueOrCoalesceWakeEvent(
    workspaceId: string,
    input: EnqueueWakeEventRepoInput,
  ): Promise<{ readonly wake: WakeEnvelope; readonly coalesced: boolean }>;
  listPendingWakeEvents(
    workspaceId: string,
    options?: ListPendingWakeEventsOptions,
  ): Promise<readonly WakeEnvelope[]>;
  claimPendingWakeEvents(
    workspaceId: string,
    wakeIds: readonly string[],
    options?: { readonly markDelivered?: boolean | undefined },
  ): Promise<readonly WakeEnvelope[]>;
  getWakeEventById(workspaceId: string, wakeId: string): Promise<WakeEnvelope | null>;
  ackWakeEvent(
    workspaceId: string,
    wakeId: string,
    input: AckWakeEventInput,
  ): Promise<WakeEnvelope>;
  hasPendingUnownedWakeEvents(workspaceId: string, documentId: string): Promise<boolean>;
  claimUnownedWakeEvents(
    workspaceId: string,
    input: ClaimUnownedWakeEventsInput,
  ): Promise<readonly WakeEnvelope[]>;
  upsertBridgeSession(
    workspaceId: string,
    input: HeartbeatBridgeSessionInput,
  ): Promise<{ readonly session: BridgeSessionRecord; readonly created: boolean }>;
  getBridgeSessionById(
    workspaceId: string,
    sessionId: string,
  ): Promise<BridgeSessionRecord | null>;
  listBridgeSessions(
    workspaceId: string,
    options?: ListBridgeSessionsInput,
  ): Promise<readonly BridgeSessionRecord[]>;
}
