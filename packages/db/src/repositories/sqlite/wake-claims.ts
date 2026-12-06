import { and, asc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import {
  asThreadBindingId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type AckWakeEventInput,
  type WakeEnvelope,
  type WakeSourcePayload,
} from "@inkade/core";
import { adeThreadBindings, documents, threadWakeEvents } from "../../schema/sqlite.ts";
import type { ClaimUnownedWakeEventsInput } from "../ports/wake.port.ts";
import { nowIso, type SqliteRepoContext } from "./helpers.ts";
import { mapWakeEventRow } from "./mappers/index.ts";

export function markWakeEventsSkippedSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  wakeIds: readonly string[],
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

/**
 * Drops pending events whose document is in the trash. The queue head is never purged
 * otherwise, so deleted documents would grow the table forever. Bounded per call so an
 * interactive poll never pays for a large backlog in one go.
 */
export function skipPendingWakeEventsOnTrashedDocumentsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  limit: number,
): number {
  const deadIds = ctx.db
    .select({ id: threadWakeEvents.id })
    .from(threadWakeEvents)
    .innerJoin(documents, eq(documents.id, threadWakeEvents.documentId))
    .where(
      and(
        eq(threadWakeEvents.workspaceId, workspaceId),
        eq(threadWakeEvents.deliveryStatus, "pending"),
        isNotNull(documents.trashedAt),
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
  workspaceId: string,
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
  workspaceId: string,
  wakeIds: readonly string[],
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
  workspaceId: string,
  wakeId: string,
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
        ackedAt: status === "acked" ? ts : current.ackedAt,
        lastError: status === "failed" ? (input.error ?? "Delivery failed") : null,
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
  workspaceId: string,
  documentId: string,
): boolean {
  const row = ctx.db
    .select({ id: threadWakeEvents.id })
    .from(threadWakeEvents)
    .where(
      and(
        eq(threadWakeEvents.workspaceId, workspaceId),
        eq(threadWakeEvents.documentId, documentId),
        isNull(threadWakeEvents.bindingId),
        eq(threadWakeEvents.deliveryStatus, "pending"),
      ),
    )
    .limit(1)
    .get();
  return row !== undefined;
}

export function claimUnownedWakeEventsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  input: ClaimUnownedWakeEventsInput,
): readonly WakeEnvelope[] {
  return ctx.tx.runSyncAtomic(() => {
    const pendingRows = ctx.db
      .select()
      .from(threadWakeEvents)
      .where(
        and(
          eq(threadWakeEvents.workspaceId, workspaceId),
          eq(threadWakeEvents.documentId, input.documentId),
          isNull(threadWakeEvents.bindingId),
          eq(threadWakeEvents.deliveryStatus, "pending"),
        ),
      )
      .orderBy(asc(threadWakeEvents.createdAt))
      .all();

    if (pendingRows.length === 0) return [];

    let resolvedBindingId = input.bindingId;
    if (!resolvedBindingId) {
      const existingBinding = ctx.db
        .select({ id: adeThreadBindings.id })
        .from(adeThreadBindings)
        .where(
          and(
            eq(adeThreadBindings.workspaceId, workspaceId),
            eq(adeThreadBindings.adeKind, input.adeKind),
            eq(adeThreadBindings.externalThreadId, input.externalThreadId),
          ),
        )
        .get();
      if (existingBinding) {
        resolvedBindingId = existingBinding.id;
      } else {
        const ts = nowIso();
        const newBindingId = createId(ID_PREFIXES.threadBinding);
        ctx.db
          .insert(adeThreadBindings)
          .values({
            id: newBindingId,
            workspaceId,
            documentId: input.documentId,
            nodeId: null,
            selectionAnchorJson: null,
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
            pendingApprovalJson: null,
            steeringQueueJson: null,
          })
          .run();
        resolvedBindingId = newBindingId;
      }
    }

    const transferredIds: string[] = [];
    for (const row of pendingRows) {
      const mapped = mapWakeEventRow(row);
      const nextPrompt = input.buildTransferPrompt(mapped);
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
          formattedPromptText: nextPrompt,
          sourcePayloadJson: JSON.stringify(nextSourcePayload),
        })
        .where(eq(threadWakeEvents.id, row.id))
        .run();
      transferredIds.push(row.id);
    }

    const refreshed = ctx.db
      .select()
      .from(threadWakeEvents)
      .where(inArray(threadWakeEvents.id, transferredIds))
      .orderBy(asc(threadWakeEvents.createdAt))
      .all();

    return refreshed.map(mapWakeEventRow);
  });
}
