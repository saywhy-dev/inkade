import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import {
  ANY_HOST_KIND,
  asWakeEventId,
  createId,
  ID_PREFIXES,
  InkadeError,
  WAKE_REASONS,
  type OpenEntityType,
  type WakeEnvelope,
  type WakeEventId,
  type WakeSourcePayload,
  type WorkspaceId,
  WAKE_DELIVERY_STATUSES,
} from "@inkade/core";
import { objects, threadWakeEvents } from "../../../../schema/sqlite.ts";
import type {
  EnqueueWakeEventRepoInput,
  ListPendingWakeEventsOptions,
} from "../object.store.ts";
import { nowIso, type SqliteRepoContext } from "../../helpers/common.ts";
import { mapWakeEventRow } from "../../mappers/wake.ts";

export function countRecentWakeEventsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  filter: {
    readonly bindingId?: string | null | undefined;
    readonly targetType?: OpenEntityType | undefined;
    readonly targetId?: string | undefined;
    readonly rootWakeId?: WakeEventId | undefined;
    readonly senderPrincipalId?: string | undefined;
    readonly sinceIso: string;
  },
): number {
  const conditions = [
    eq(threadWakeEvents.workspaceId, workspaceId),
    gte(threadWakeEvents.createdAt, filter.sinceIso),
  ];
  if (filter.bindingId) {
    conditions.push(eq(threadWakeEvents.bindingId, filter.bindingId));
  } else if (filter.targetType && filter.targetId) {
    conditions.push(eq(threadWakeEvents.targetType, filter.targetType));
    conditions.push(eq(threadWakeEvents.targetId, filter.targetId));
    conditions.push(isNull(threadWakeEvents.bindingId));
  }
  if (filter.rootWakeId) {
    conditions.push(eq(threadWakeEvents.rootWakeId, filter.rootWakeId));
  }
  if (filter.senderPrincipalId) {
    conditions.push(eq(threadWakeEvents.senderPrincipalId, filter.senderPrincipalId));
  }

  const row = ctx.db
    .select({ count: sql<number>`count(*)` })
    .from(threadWakeEvents)
    .where(and(...conditions))
    .get();
  return Number(row?.count ?? 0);
}

export function enqueueOrCoalesceWakeEventSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  input: EnqueueWakeEventRepoInput,
): { readonly wake: WakeEnvelope; readonly coalesced: boolean } {
  return ctx.tx.runSyncAtomic(() => {
    const canCoalesce =
      Boolean(input.dedupeKey) &&
      Boolean(input.coalesceSinceIso) &&
      (input.reason === WAKE_REASONS.byKey.CommentSent || input.reason === WAKE_REASONS.byKey.Steering);

    if (canCoalesce && input.dedupeKey && input.coalesceSinceIso) {
      const existing = ctx.db
        .select()
        .from(threadWakeEvents)
        .where(
          and(
            eq(threadWakeEvents.workspaceId, workspaceId),
            eq(threadWakeEvents.dedupeKey, input.dedupeKey),
            eq(threadWakeEvents.deliveryStatus, "pending"),
            gte(threadWakeEvents.createdAt, input.coalesceSinceIso),
            inArray(threadWakeEvents.reason, ["comment_sent", "steering"]),
          ),
        )
        .orderBy(desc(threadWakeEvents.createdAt))
        .limit(1)
        .get();

      if (existing) {
        const mappedExisting = mapWakeEventRow(existing);
        const coalescedFields = input.onCoalesce
          ? input.onCoalesce(mappedExisting)
          : {
              senderKind: input.senderKind,
              senderName: input.senderName,
              summary: input.summary,
              formattedPromptText: input.formattedPromptText,
              sourcePayload: input.sourcePayload,
            };

        ctx.db
          .update(threadWakeEvents)
          .set({
            senderKind: coalescedFields.senderKind,
            senderName: coalescedFields.senderName,
            summary: coalescedFields.summary,
            formattedPromptText: coalescedFields.formattedPromptText,
            sourcePayloadJson: JSON.stringify(coalescedFields.sourcePayload),
          })
          .where(eq(threadWakeEvents.id, existing.id))
          .run();

        const refreshed = ctx.db
          .select()
          .from(threadWakeEvents)
          .where(eq(threadWakeEvents.id, existing.id))
          .get();
        if (!refreshed) {
          throw new InkadeError("INTERNAL_ERROR", "Failed to read coalesced wake event");
        }
        return { wake: mapWakeEventRow(refreshed), coalesced: true };
      }
    }

    const id = input.id ?? createId(ID_PREFIXES.wakeEvent);
    const createdAt = input.createdAt ?? nowIso();
    const normalizedPayload: WakeSourcePayload = {
      ...input.sourcePayload,
      wakeId: asWakeEventId(id),
      createdAt,
    };

    const row: typeof threadWakeEvents.$inferSelect = {
      id,
      workspaceId,
      bindingId: input.bindingId,
      targetType: input.targetType,
      targetId: input.targetId,
      targetTitle: input.targetTitle,
      targetTrashedAt: input.targetTrashedAt ?? null,
      commentId: input.commentId ?? null,
      rootWakeId: input.rootWakeId ?? null,
      hop: input.hop ?? 0,
      senderPrincipalId: input.senderPrincipalId ?? null,
      targetAdeKind: input.targetAdeKind,
      targetExternalThreadId: input.targetExternalThreadId,
      targetWorkspacePath: input.targetWorkspacePath,
      targetTokenId: input.targetTokenId ?? null,
      senderKind: input.senderKind,
      senderName: input.senderName,
      reason: input.reason,
      summary: input.summary,
      formattedPromptText: input.formattedPromptText,
      sourcePayloadJson: JSON.stringify(normalizedPayload),
      deliveryStatus: WAKE_DELIVERY_STATUSES.byKey.Pending,
      dedupeKey: input.dedupeKey,
      attemptCount: 0,
      lastError: null,
      createdAt,
      deliveredAt: null,
      ackedAt: null,
    };
    ctx.db.insert(threadWakeEvents).values(row).run();
    return { wake: mapWakeEventRow(row), coalesced: false };
  });
}

export function listPendingWakeEventsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  options?: ListPendingWakeEventsOptions,
): readonly WakeEnvelope[] {
  const conditions = [
    eq(threadWakeEvents.workspaceId, workspaceId),
    eq(threadWakeEvents.deliveryStatus, "pending"),
  ];
  if (options?.bindingId) conditions.push(eq(threadWakeEvents.bindingId, options.bindingId));
  if (options?.targetType) conditions.push(eq(threadWakeEvents.targetType, options.targetType));
  if (options?.targetId) conditions.push(eq(threadWakeEvents.targetId, options.targetId));
  if (options?.targetTokenId !== undefined) {
    conditions.push(
      options.targetTokenId === null
        ? isNull(threadWakeEvents.targetTokenId)
        : eq(threadWakeEvents.targetTokenId, options.targetTokenId),
    );
  }
  if (options?.allowedSpaceIds !== undefined && options.allowedSpaceIds.length === 0) {
    return [];
  }
  if (options?.excludeTrashedEntities) {
    conditions.push(isNull(objects.trashedAt));
    conditions.push(isNull(threadWakeEvents.targetTrashedAt));
  }
  if (options?.allowedSpaceIds) {
    conditions.push(inArray(objects.spaceId, [...options.allowedSpaceIds]));
  }
  if (options?.externalThreadId) {
    conditions.push(eq(threadWakeEvents.targetExternalThreadId, options.externalThreadId));
  }
  if (options?.adeKind && options.adeKind !== ANY_HOST_KIND) {
    const cond = or(
      eq(threadWakeEvents.targetAdeKind, options.adeKind),
      eq(threadWakeEvents.targetAdeKind, ANY_HOST_KIND),
      isNull(threadWakeEvents.targetAdeKind),
    );
    if (cond) conditions.push(cond);
  }
  if (options?.workspacePath) {
    const cond = or(
      eq(threadWakeEvents.targetWorkspacePath, options.workspacePath),
      isNull(threadWakeEvents.targetWorkspacePath),
    );
    if (cond) conditions.push(cond);
  }

  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
  const rows = ctx.db
    .select({ ...getTableColumns(threadWakeEvents) })
    .from(threadWakeEvents)
    .innerJoin(
      objects,
      and(
        eq(objects.typeId, threadWakeEvents.targetType),
        eq(objects.id, threadWakeEvents.targetId),
      ),
    )
    .where(and(...conditions))
    .orderBy(asc(threadWakeEvents.createdAt))
    .limit(limit)
    .all();

  return rows.map(mapWakeEventRow);
}

export function getWakeEventByIdSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  wakeId: WakeEventId,
): WakeEnvelope | null {
  const row = ctx.db
    .select()
    .from(threadWakeEvents)
    .where(and(eq(threadWakeEvents.workspaceId, workspaceId), eq(threadWakeEvents.id, wakeId)))
    .get();
  return row ? mapWakeEventRow(row) : null;
}
