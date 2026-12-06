import { and, desc, eq } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  type AckWakeEventInput,
  type BridgeSessionRecord,
  type HeartbeatBridgeSessionInput,
  type ListBridgeSessionsInput,
  type WakeEnvelope,
} from "@inkade/core";
import { bridgeSessions } from "../../schema/sqlite.ts";
import type {
  ClaimUnownedWakeEventsInput,
  EnqueueWakeEventRepoInput,
  ListPendingWakeEventsOptions,
  WakeRepo,
} from "../ports/wake.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { mapBridgeSessionRow } from "./mappers/index.ts";
import {
  ackWakeEventSync,
  claimPendingWakeEventsSync,
  claimUnownedWakeEventsSync,
  expireStalePendingWakeEventsSync,
  hasPendingUnownedWakeEventsSync,
  markWakeEventsSkippedSync,
  skipPendingWakeEventsOnTrashedDocumentsSync,
} from "./wake-claims.ts";
import {
  countRecentWakeEventsSync,
  enqueueOrCoalesceWakeEventSync,
  getWakeEventByIdSync,
  listPendingWakeEventsSync,
} from "./wake-events.ts";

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
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const existing = this.ctx.db
        .select()
        .from(bridgeSessions)
        .where(
          and(
            eq(bridgeSessions.workspaceId, workspaceId),
            eq(bridgeSessions.harnessName, input.harnessName),
            eq(bridgeSessions.externalThreadId, input.externalThreadId),
          ),
        )
        .get();

      if (existing) {
        this.ctx.db
          .update(bridgeSessions)
          .set({
            adeKind: input.adeKind,
            workspacePath:
              input.workspacePath !== undefined ? input.workspacePath : existing.workspacePath,
            pid: input.pid !== undefined ? input.pid : existing.pid,
            capabilitiesJson:
              input.capabilities !== undefined
                ? JSON.stringify(input.capabilities)
                : existing.capabilitiesJson,
            status: input.status ?? "online",
            lastSeenAt: ts,
          })
          .where(eq(bridgeSessions.id, existing.id))
          .run();

        const refreshed = this.ctx.db
          .select()
          .from(bridgeSessions)
          .where(eq(bridgeSessions.id, existing.id))
          .get();
        if (!refreshed) {
          throw new InkadeError("INTERNAL_ERROR", "Failed to read updated bridge session");
        }
        return { session: mapBridgeSessionRow(refreshed), created: false };
      }

      const row: typeof bridgeSessions.$inferSelect = {
        id: createId(ID_PREFIXES.bridgeSession),
        workspaceId,
        harnessName: input.harnessName,
        adeKind: input.adeKind,
        externalThreadId: input.externalThreadId,
        workspacePath: input.workspacePath ?? null,
        pid: input.pid ?? null,
        capabilitiesJson: JSON.stringify(input.capabilities ?? {}),
        status: input.status ?? "online",
        lastSeenAt: ts,
        createdAt: ts,
      };
      this.ctx.db.insert(bridgeSessions).values(row).run();
      return { session: mapBridgeSessionRow(row), created: true };
    });
  }

  getBridgeSessionById(
    workspaceId: string,
    sessionId: string,
  ): Promise<BridgeSessionRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(bridgeSessions)
        .where(and(eq(bridgeSessions.workspaceId, workspaceId), eq(bridgeSessions.id, sessionId)))
        .get();
      return row ? mapBridgeSessionRow(row) : null;
    });
  }

  listBridgeSessions(
    workspaceId: string,
    options?: ListBridgeSessionsInput,
  ): Promise<readonly BridgeSessionRecord[]> {
    return syncToPromise(() => {
      const conditions = [eq(bridgeSessions.workspaceId, workspaceId)];
      if (options?.status) {
        conditions.push(eq(bridgeSessions.status, options.status));
      } else if (options?.includeOffline === false) {
        conditions.push(eq(bridgeSessions.status, "online"));
      }
      if (options?.harnessName) {
        conditions.push(eq(bridgeSessions.harnessName, options.harnessName));
      }
      if (options?.adeKind) {
        conditions.push(eq(bridgeSessions.adeKind, options.adeKind));
      }

      return this.ctx.db
        .select()
        .from(bridgeSessions)
        .where(and(...conditions))
        .orderBy(desc(bridgeSessions.lastSeenAt))
        .all()
        .map(mapBridgeSessionRow);
    });
  }
}
