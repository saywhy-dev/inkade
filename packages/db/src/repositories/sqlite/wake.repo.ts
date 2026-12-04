import type {
  AckWakeEventInput,
  BridgeSessionRecord,
  HeartbeatBridgeSessionInput,
  ListBridgeSessionsInput,
  WakeEnvelope,
} from "@inkade/core";
import type {
  ClaimUnownedWakeEventsInput,
  EnqueueWakeEventRepoInput,
  ListPendingWakeEventsOptions,
  WakeRepo,
} from "../ports/wake.port.ts";
import { syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import {
  ackWakeEventSync,
  claimPendingWakeEventsSync,
  claimUnownedWakeEventsSync,
  countRecentWakeEventsSync,
  enqueueOrCoalesceWakeEventSync,
  expireStalePendingWakeEventsSync,
  getBridgeSessionByIdSync,
  getWakeEventByIdSync,
  hasPendingUnownedWakeEventsSync,
  listBridgeSessionsSync,
  listPendingWakeEventsSync,
  markWakeEventsSkippedSync,
  skipPendingWakeEventsOnTrashedDocumentsSync,
  upsertBridgeSessionSync,
} from "./wake-helpers.ts";

export class SqliteWakeRepo implements WakeRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  countRecentWakeEvents(
    workspaceId: string,
    filter: {
      readonly bindingId?: string | null | undefined;
      readonly documentId?: string | undefined;
      readonly sinceIso: string;
    },
  ): Promise<number> {
    return syncToPromise(() => countRecentWakeEventsSync(this.ctx, workspaceId, filter));
  }

  enqueueOrCoalesceWakeEvent(
    workspaceId: string,
    input: EnqueueWakeEventRepoInput,
  ): Promise<{ readonly wake: WakeEnvelope; readonly coalesced: boolean }> {
    return this.ctx.tx.runAtomic(() => enqueueOrCoalesceWakeEventSync(this.ctx, workspaceId, input));
  }

  listPendingWakeEvents(
    workspaceId: string,
    options?: ListPendingWakeEventsOptions,
  ): Promise<readonly WakeEnvelope[]> {
    return syncToPromise(() => listPendingWakeEventsSync(this.ctx, workspaceId, options));
  }

  markWakeEventsSkipped(workspaceId: string, wakeIds: readonly string[]): Promise<number> {
    return this.ctx.tx.runAtomic(() => markWakeEventsSkippedSync(this.ctx, workspaceId, wakeIds));
  }

  skipPendingWakeEventsOnTrashedDocuments(workspaceId: string, limit: number): Promise<number> {
    return this.ctx.tx.runAtomic(() =>
      skipPendingWakeEventsOnTrashedDocumentsSync(this.ctx, workspaceId, limit),
    );
  }

  expireStalePendingWakeEvents(workspaceId: string, olderThanIso: string): Promise<number> {
    return this.ctx.tx.runAtomic(() =>
      expireStalePendingWakeEventsSync(this.ctx, workspaceId, olderThanIso),
    );
  }

  claimPendingWakeEvents(
    workspaceId: string,
    wakeIds: readonly string[],
    options?: { readonly markDelivered?: boolean | undefined },
  ): Promise<readonly WakeEnvelope[]> {
    return this.ctx.tx.runAtomic(() => claimPendingWakeEventsSync(this.ctx, workspaceId, wakeIds, options));
  }

  getWakeEventById(workspaceId: string, wakeId: string): Promise<WakeEnvelope | null> {
    return syncToPromise(() => getWakeEventByIdSync(this.ctx, workspaceId, wakeId));
  }

  ackWakeEvent(
    workspaceId: string,
    wakeId: string,
    input: AckWakeEventInput,
  ): Promise<WakeEnvelope> {
    return this.ctx.tx.runAtomic(() => ackWakeEventSync(this.ctx, workspaceId, wakeId, input));
  }

  hasPendingUnownedWakeEvents(workspaceId: string, documentId: string): Promise<boolean> {
    return syncToPromise(() => hasPendingUnownedWakeEventsSync(this.ctx, workspaceId, documentId));
  }

  claimUnownedWakeEvents(
    workspaceId: string,
    input: ClaimUnownedWakeEventsInput,
  ): Promise<readonly WakeEnvelope[]> {
    return this.ctx.tx.runAtomic(() => claimUnownedWakeEventsSync(this.ctx, workspaceId, input));
  }

  upsertBridgeSession(
    workspaceId: string,
    input: HeartbeatBridgeSessionInput,
  ): Promise<{ readonly session: BridgeSessionRecord; readonly created: boolean }> {
    return this.ctx.tx.runAtomic(() => upsertBridgeSessionSync(this.ctx, workspaceId, input));
  }

  getBridgeSessionById(
    workspaceId: string,
    sessionId: string,
  ): Promise<BridgeSessionRecord | null> {
    return syncToPromise(() => getBridgeSessionByIdSync(this.ctx, workspaceId, sessionId));
  }

  listBridgeSessions(
    workspaceId: string,
    options?: ListBridgeSessionsInput,
  ): Promise<readonly BridgeSessionRecord[]> {
    return syncToPromise(() => listBridgeSessionsSync(this.ctx, workspaceId, options));
  }
}
