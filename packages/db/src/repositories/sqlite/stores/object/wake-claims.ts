import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import {
  asThreadBindingId,
  createId,
  ID_PREFIXES,
  InkadeError,
  WAKE_DELIVERY_STATUSES,
  type AckWakeEventInput,
  type EntityRef,
  type WakeEnvelope,
  type WakeEventId,
  type WakeSourcePayload,
  type WorkspaceId,
} from "@inkade/core";
import { adeThreadBindings, objects, threadWakeEvents } from "../../../../schema/sqlite.ts";
import type { ClaimUnownedWakeEventsInput } from "../object.store.ts";
import { nowIso, type SqliteRepoContext } from "../../helpers/common.ts";
import { mapWakeEventRow } from "../../mappers/wake.ts";

export function markWakeEventsSkippedSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  wakeIds: readonly WakeEventId[],
): number {
  if (wakeIds.length === 0) return 0;
  const skipped = ctx.db
    .update(threadWakeEvents)
    .set({ deliveryStatus: "skipped" })
    .where(
      and(
        eq(threadWakeEvents.workspaceId, workspaceId),
        inArray(threadWakeEvents.id, [...wakeIds]),
        eq(threadWakeEvents.deliveryStatus, "pending"),
      ),
    )
    .returning({ id: threadWakeEvents.id })
    .all();
  return skipped.length;
}

export function skipPendingWakeEventsOnTrashedEntitiesSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  limit: number,
): number {
  const deadIds = ctx.db
    .select({ id: threadWakeEvents.id })
    .from(threadWakeEvents)
    .innerJoin(
      objects,
      and(
        eq(objects.typeId, threadWakeEvents.targetType),
        eq(objects.id, threadWakeEvents.targetId),
      ),
    )
    .where(
      and(
        eq(threadWakeEvents.workspaceId, workspaceId),
        eq(threadWakeEvents.deliveryStatus, "pending"),
        or(isNotNull(objects.trashedAt), isNotNull(threadWakeEvents.targetTrashedAt)),
      ),
    )
    .limit(limit)
    .all()
    .map((row) => row.id);
  if (deadIds.length === 0) return 0;

  const skipped = ctx.db
    .update(threadWakeEvents)
    .set({ deliveryStatus: "skipped" })
    .where(
      and(
        eq(threadWakeEvents.workspaceId, workspaceId),
        eq(threadWakeEvents.deliveryStatus, "pending"),
        inArray(threadWakeEvents.id, deadIds),
      ),
    )
    .returning({ id: threadWakeEvents.id })
    .all();
  return skipped.length;
}

export function expireStalePendingWakeEventsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  olderThanIso: string,
): number {
  const expired = ctx.db
    .update(threadWakeEvents)
    .set({ deliveryStatus: "expired" })
    .where(
      and(
        eq(threadWakeEvents.workspaceId, workspaceId),
        eq(threadWakeEvents.deliveryStatus, "pending"),
        lt(threadWakeEvents.createdAt, olderThanIso),
      ),
    )
    .returning({ id: threadWakeEvents.id })
    .all();
  return expired.length;
}

export function claimPendingWakeEventsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  wakeIds: readonly WakeEventId[],
  options?: { readonly markDelivered?: boolean | undefined },
): readonly WakeEnvelope[] {
  if (wakeIds.length === 0) return [];
  const markDelivered = options?.markDelivered !== false;

  return ctx.tx.runSyncAtomic(() => {
    const pendingRows = ctx.db
      .select()
      .from(threadWakeEvents)
      .where(
        and(
          eq(threadWakeEvents.workspaceId, workspaceId),
          inArray(threadWakeEvents.id, [...wakeIds]),
          eq(threadWakeEvents.deliveryStatus, "pending"),
        ),
      )
      .orderBy(asc(threadWakeEvents.createdAt))
      .all();

    if (pendingRows.length === 0) return [];
    if (!markDelivered) return pendingRows.map(mapWakeEventRow);

    const ts = nowIso();
    const claimedIds = pendingRows.map((row) => row.id);
    ctx.db
      .update(threadWakeEvents)
      .set({
        deliveryStatus: "delivered",
        deliveredAt: ts,
        attemptCount: sql`${threadWakeEvents.attemptCount} + 1`,
      })
      .where(
        and(
          eq(threadWakeEvents.workspaceId, workspaceId),
          inArray(threadWakeEvents.id, claimedIds),
          eq(threadWakeEvents.deliveryStatus, "pending"),
        ),
      )
      .run();

    const refreshed = ctx.db
      .select()
      .from(threadWakeEvents)
      .where(
        and(
          eq(threadWakeEvents.workspaceId, workspaceId),
          inArray(threadWakeEvents.id, claimedIds),
        ),
      )
      .orderBy(asc(threadWakeEvents.createdAt))
      .all();

    return refreshed.map(mapWakeEventRow);
  });
}

export function ackWakeEventSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  wakeId: WakeEventId,
  input: AckWakeEventInput,
): WakeEnvelope {
  return ctx.tx.runSyncAtomic(() => {
    const current = ctx.db
      .select()
      .from(threadWakeEvents)
      .where(and(eq(threadWakeEvents.workspaceId, workspaceId), eq(threadWakeEvents.id, wakeId)))
      .get();
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Wake event "${wakeId}" not found`);
    }

    const status = input.status ?? "acked";
    const ts = nowIso();
    ctx.db
      .update(threadWakeEvents)
      .set({
        deliveryStatus: status,
        ackedAt: status === WAKE_DELIVERY_STATUSES.byKey.Acked ? ts : current.ackedAt,
        lastError: status === WAKE_DELIVERY_STATUSES.byKey.Failed ? (input.error ?? "Delivery failed") : null,
      })
      .where(eq(threadWakeEvents.id, wakeId))
      .run();

    const refreshed = ctx.db
      .select()
      .from(threadWakeEvents)
      .where(eq(threadWakeEvents.id, wakeId))
      .get();
    if (!refreshed) {
      throw new InkadeError("INTERNAL_ERROR", "Failed to read acknowledged wake event");
    }
    return mapWakeEventRow(refreshed);
  });
}

export function hasPendingUnownedWakeEventsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  target: EntityRef,
): boolean {
  const row = ctx.db
    .select({ id: threadWakeEvents.id })
    .from(threadWakeEvents)
    .where(
      and(
        eq(threadWakeEvents.workspaceId, workspaceId),
        eq(threadWakeEvents.targetType, target.entityType),
        eq(threadWakeEvents.targetId, target.entityId),
        isNull(threadWakeEvents.bindingId),
        eq(threadWakeEvents.deliveryStatus, "pending"),
      ),
    )
    .limit(1)
    .get();
  return row !== undefined;
}

function resolveOrCreateClaimBindingSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  input: ClaimUnownedWakeEventsInput,
): string {
  if (input.bindingId) return input.bindingId;

  const existingBinding = ctx.db
    .select({ id: adeThreadBindings.id })
    .from(adeThreadBindings)
    .where(
      and(
        eq(adeThreadBindings.workspaceId, workspaceId),
        eq(adeThreadBindings.adeKind, input.adeKind),
        eq(adeThreadBindings.externalThreadId, input.externalThreadId),
        isNull(adeThreadBindings.releasedAt),
      ),
    )
    .get();
  if (existingBinding) return existingBinding.id;

  const root = ctx.db
    .select({ spaceId: objects.spaceId })
    .from(objects)
    .where(
      and(
        eq(objects.workspaceId, workspaceId),
        eq(objects.typeId, input.target.entityType),
        eq(objects.id, input.target.entityId),
      ),
    )
    .get();
  if (!root?.spaceId) {
    throw new InkadeError("NOT_FOUND", `Entity root space for ${input.target.entityType}:${input.target.entityId} not found`);
  }

  const ts = nowIso();
  const newBindingId = createId(ID_PREFIXES.threadBinding);
  ctx.db
    .insert(adeThreadBindings)
    .values({
      id: newBindingId,
      workspaceId,
      spaceId: root.spaceId,
      targetType: input.target.entityType,
      targetId: input.target.entityId,
      anchorJson: null,
      adeKind: input.adeKind,
      externalWorkspaceId: input.workspacePath ?? null,
      externalThreadId: input.externalThreadId,
      deepLink: null,
      title: input.fallbackBindingTitle ?? "Agent Session",
      status: "running",
      lastSummary: "Claimed unowned wake request",
      unreadResult: false,
      lastSyncedAt: ts,
      createdAt: ts,
      runningSince: ts,
      parentBindingId: null,
      progressStepsJson: null,
      activitiesJson: "[]",
      pendingApprovalJson: null,
      steeringQueueJson: null,
      lastAckAt: null,
      cancelRequestedAt: null,
      leaseExpiresAt: null,
      releasedAt: null,
    })
    .run();
  return newBindingId;
}

export function claimUnownedWakeEventsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  input: ClaimUnownedWakeEventsInput,
): readonly WakeEnvelope[] {
  return ctx.tx.runSyncAtomic(() => {
    const pendingRows = ctx.db
      .select()
      .from(threadWakeEvents)
      .where(
        and(
          eq(threadWakeEvents.workspaceId, workspaceId),
          eq(threadWakeEvents.targetType, input.target.entityType),
          eq(threadWakeEvents.targetId, input.target.entityId),
          isNull(threadWakeEvents.bindingId),
          eq(threadWakeEvents.deliveryStatus, "pending"),
        ),
      )
      .orderBy(asc(threadWakeEvents.createdAt))
      .all();

    if (pendingRows.length === 0) return [];
    const resolvedBindingId = resolveOrCreateClaimBindingSync(ctx, workspaceId, input);
    const transferredIds: string[] = [];
    for (const row of pendingRows) {
      const mapped = mapWakeEventRow(row);
      const nextSourcePayload: WakeSourcePayload = {
        ...mapped.sourcePayload,
        bindingId: asThreadBindingId(resolvedBindingId),
      };
      ctx.db
        .update(threadWakeEvents)
        .set({
          bindingId: resolvedBindingId,
          targetAdeKind: input.adeKind,
          targetExternalThreadId: input.externalThreadId,
          targetWorkspacePath: input.workspacePath ?? row.targetWorkspacePath,
          formattedPromptText: input.buildTransferPrompt(mapped),
          sourcePayloadJson: JSON.stringify(nextSourcePayload),
        })
        .where(eq(threadWakeEvents.id, row.id))
        .run();
      transferredIds.push(row.id);
    }

    return ctx.db
      .select()
      .from(threadWakeEvents)
      .where(inArray(threadWakeEvents.id, transferredIds))
      .orderBy(asc(threadWakeEvents.createdAt))
      .all()
      .map(mapWakeEventRow);
  });
}
