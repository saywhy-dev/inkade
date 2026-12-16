import { and, desc, eq } from "drizzle-orm";
import { createId, ID_PREFIXES, InkadeError, type AckWakeEventInput, type BridgeSessionRecord, type EntityRef, type OpenEntityType, type HeartbeatBridgeSessionInput, type ListBridgeSessionsInput, type ThreadBindingId, type WakeEnvelope, type WakeEventId, type WorkspaceId } from "@inkade/core";
import { bridgeSessions } from "../../../../schema/sqlite.ts";
import type { ClaimUnownedWakeEventsInput, EnqueueWakeEventRepoInput, ListPendingWakeEventsOptions } from "../object.store.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";
import { mapBridgeSessionRow } from "../../mappers/wake.ts";
import { ackWakeEventSync, claimPendingWakeEventsSync, claimUnownedWakeEventsSync, expireStalePendingWakeEventsSync, hasPendingUnownedWakeEventsSync, markWakeEventsSkippedSync, skipPendingWakeEventsOnTrashedEntitiesSync } from "./wake-claims.ts";
import { countRecentWakeEventsSync, enqueueOrCoalesceWakeEventSync, getWakeEventByIdSync, listPendingWakeEventsSync } from "./wake-events.ts";

export function createWakeStore(ctx: SqliteRepoContext) {
  return {
    countRecentWakeEvents(
      workspaceId: WorkspaceId,
      filter: {
        readonly bindingId?: ThreadBindingId | null | undefined;
        readonly targetType?: OpenEntityType | undefined;
        readonly targetId?: string | undefined;
        readonly rootWakeId?: WakeEventId | undefined;
        readonly senderPrincipalId?: string | undefined;
        readonly sinceIso: string;
      },
    ): Promise<number> {
      return syncToPromise(() => countRecentWakeEventsSync(ctx, workspaceId, filter));
    },

    enqueueOrCoalesceWakeEvent(
      workspaceId: WorkspaceId,
      input: EnqueueWakeEventRepoInput,
    ): Promise<{ readonly wake: WakeEnvelope; readonly coalesced: boolean }> {
      return ctx.tx.runAtomic(() =>
        enqueueOrCoalesceWakeEventSync(ctx, workspaceId, input),
      );
    },

    listPendingWakeEvents(
      workspaceId: WorkspaceId,
      options?: ListPendingWakeEventsOptions,
    ): Promise<readonly WakeEnvelope[]> {
      return syncToPromise(() => listPendingWakeEventsSync(ctx, workspaceId, options));
    },

    markWakeEventsSkipped(
      workspaceId: WorkspaceId,
      wakeIds: readonly WakeEventId[],
    ): Promise<number> {
      return ctx.tx.runAtomic(() => markWakeEventsSkippedSync(ctx, workspaceId, wakeIds));
    },

    skipPendingWakeEventsOnTrashedEntities(workspaceId: WorkspaceId, limit: number): Promise<number> {
      return ctx.tx.runAtomic(() =>
        skipPendingWakeEventsOnTrashedEntitiesSync(ctx, workspaceId, limit),
      );
    },

    expireStalePendingWakeEvents(workspaceId: WorkspaceId, olderThanIso: string): Promise<number> {
      return ctx.tx.runAtomic(() =>
        expireStalePendingWakeEventsSync(ctx, workspaceId, olderThanIso),
      );
    },

    claimPendingWakeEvents(
      workspaceId: WorkspaceId,
      wakeIds: readonly WakeEventId[],
      options?: { readonly markDelivered?: boolean | undefined },
    ): Promise<readonly WakeEnvelope[]> {
      return ctx.tx.runAtomic(() =>
        claimPendingWakeEventsSync(ctx, workspaceId, wakeIds, options),
      );
    },

    getWakeEventById(workspaceId: WorkspaceId, wakeId: WakeEventId): Promise<WakeEnvelope | null> {
      return syncToPromise(() => getWakeEventByIdSync(ctx, workspaceId, wakeId));
    },

    ackWakeEvent(
      workspaceId: WorkspaceId,
      wakeId: WakeEventId,
      input: AckWakeEventInput,
    ): Promise<WakeEnvelope> {
      return ctx.tx.runAtomic(() => ackWakeEventSync(ctx, workspaceId, wakeId, input));
    },

    hasPendingUnownedWakeEvents(workspaceId: WorkspaceId, target: EntityRef): Promise<boolean> {
      return syncToPromise(() => hasPendingUnownedWakeEventsSync(ctx, workspaceId, target));
    },

    claimUnownedWakeEvents(
      workspaceId: WorkspaceId,
      input: ClaimUnownedWakeEventsInput,
    ): Promise<readonly WakeEnvelope[]> {
      return ctx.tx.runAtomic(() => claimUnownedWakeEventsSync(ctx, workspaceId, input));
    },

    upsertBridgeSession(
      workspaceId: WorkspaceId,
      input: HeartbeatBridgeSessionInput,
    ): Promise<{ readonly session: BridgeSessionRecord; readonly created: boolean }> {
      return ctx.tx.runAtomic(() => {
        const ts = nowIso();
        const existing = ctx.db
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
          ctx.db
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

          const refreshed = ctx.db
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
        ctx.db.insert(bridgeSessions).values(row).run();
        return { session: mapBridgeSessionRow(row), created: true };
      });
    },

    getBridgeSessionById(
      workspaceId: WorkspaceId,
      sessionId: string,
    ): Promise<BridgeSessionRecord | null> {
      return syncToPromise(() => {
        const row = ctx.db
          .select()
          .from(bridgeSessions)
          .where(and(eq(bridgeSessions.workspaceId, workspaceId), eq(bridgeSessions.id, sessionId)))
          .get();
        return row ? mapBridgeSessionRow(row) : null;
      });
    },

    listBridgeSessions(
      workspaceId: WorkspaceId,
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

        return ctx.db
          .select()
          .from(bridgeSessions)
          .where(and(...conditions))
          .orderBy(desc(bridgeSessions.lastSeenAt))
          .all()
          .map(mapBridgeSessionRow);
      });
    }
  };
}
