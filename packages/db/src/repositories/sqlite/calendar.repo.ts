import { and, asc, eq } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  type CalendarEventCacheRecord,
  type CalendarSubId,
  type CalendarSubscription,
  type CreateCalendarSubscriptionInput,
  type UpdateCalendarSubscriptionInput,
} from "@inkade/core";
import { calendarEventsCache, calendarSubscriptions } from "../../schema/sqlite.ts";
import type { CalendarRepo } from "../ports/calendar.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapCalendarEventCacheRow, mapCalendarSubscriptionRow } from "./mappers/workspace.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

export class SqliteCalendarRepo implements CalendarRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listCalendarSubscriptions(workspaceId: string): Promise<readonly CalendarSubscription[]> {
    return syncToPromise(() => {
      const rows = this.ctx.db
        .select()
        .from(calendarSubscriptions)
        .where(eq(calendarSubscriptions.workspaceId, workspaceId))
        .orderBy(asc(calendarSubscriptions.createdAt), asc(calendarSubscriptions.id))
        .all();
      return rows.map(mapCalendarSubscriptionRow);
    });
  }

  getCalendarSubscriptionById(
    workspaceId: string,
    subscriptionId: CalendarSubId | string,
  ): Promise<CalendarSubscription | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(calendarSubscriptions)
        .where(
          and(
            eq(calendarSubscriptions.workspaceId, workspaceId),
            eq(calendarSubscriptions.id, subscriptionId),
          ),
        )
        .get();
      return row ? mapCalendarSubscriptionRow(row) : null;
    });
  }

  createCalendarSubscription(
    workspaceId: string,
    input: CreateCalendarSubscriptionInput,
    options?: { readonly id?: string | undefined },
  ): Promise<CalendarSubscription> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const row: typeof calendarSubscriptions.$inferSelect = {
        id: options?.id ?? createId(ID_PREFIXES.calendarSub),
        workspaceId,
        name: input.name,
        url: input.url,
        color: input.color ?? "#3b82f6",
        enabled: input.enabled ?? true,
        etag: null,
        lastModified: null,
        lastSyncedAt: null,
        lastError: null,
        createdAt: ts,
        updatedAt: ts,
      };
      this.ctx.db.insert(calendarSubscriptions).values(row).run();
      return mapCalendarSubscriptionRow(row);
    });
  }

  updateCalendarSubscription(
    workspaceId: string,
    subscriptionId: CalendarSubId | string,
    patch: UpdateCalendarSubscriptionInput & {
      readonly etag?: string | null | undefined;
      readonly lastModified?: string | null | undefined;
      readonly lastSyncedAt?: string | null | undefined;
      readonly lastError?: string | null | undefined;
    },
  ): Promise<CalendarSubscription> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select()
        .from(calendarSubscriptions)
        .where(
          and(
            eq(calendarSubscriptions.workspaceId, workspaceId),
            eq(calendarSubscriptions.id, subscriptionId),
          ),
        )
        .get();
      if (!existing) {
        throw new InkadeError("NOT_FOUND", `Calendar subscription "${subscriptionId}" not found`);
      }
      const ts = nowIso();
      this.ctx.db
        .update(calendarSubscriptions)
        .set({
          name: patch.name ?? existing.name,
          url: patch.url ?? existing.url,
          color: patch.color ?? existing.color,
          enabled: patch.enabled ?? existing.enabled,
          etag: patch.etag !== undefined ? patch.etag : existing.etag,
          lastModified: patch.lastModified !== undefined ? patch.lastModified : existing.lastModified,
          lastSyncedAt: patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : existing.lastSyncedAt,
          lastError: patch.lastError !== undefined ? patch.lastError : existing.lastError,
          updatedAt: ts,
        })
        .where(eq(calendarSubscriptions.id, subscriptionId))
        .run();
      const updated = this.ctx.db
        .select()
        .from(calendarSubscriptions)
        .where(eq(calendarSubscriptions.id, subscriptionId))
        .get();
      if (!updated) {
        throw new InkadeError("INTERNAL_ERROR", "Failed to load updated calendar subscription");
      }
      return mapCalendarSubscriptionRow(updated);
    });
  }

  deleteCalendarSubscription(
    workspaceId: string,
    subscriptionId: CalendarSubId | string,
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select({ id: calendarSubscriptions.id })
        .from(calendarSubscriptions)
        .where(
          and(
            eq(calendarSubscriptions.workspaceId, workspaceId),
            eq(calendarSubscriptions.id, subscriptionId),
          ),
        )
        .get();
      if (!existing) {
        throw new InkadeError("NOT_FOUND", `Calendar subscription "${subscriptionId}" not found`);
      }
      const previousEvents = this.ctx.db
        .select({ id: calendarEventsCache.id })
        .from(calendarEventsCache)
        .where(eq(calendarEventsCache.subscriptionId, subscriptionId))
        .all();
      this.ctx.db
        .delete(calendarSubscriptions)
        .where(eq(calendarSubscriptions.id, subscriptionId))
        .run();
      if (previousEvents.length > 0) {
        recordSyncChangeSync(
          this.ctx.sqlite,
          workspaceId,
          previousEvents.map((ev) => ({
            entityType: "calendar_event" as const,
            entityId: ev.id,
            op: "del" as const,
            scopeRootType: "calendar_event" as const,
            scopeRootId: ev.id,
          })),
        );
      }
    });
  }

  replaceCalendarEventsCache(
    workspaceId: string,
    subscriptionId: CalendarSubId | string,
    events: readonly Omit<
      CalendarEventCacheRecord,
      "id" | "subscriptionId" | "workspaceId" | "updatedAt"
    >[],
  ): Promise<readonly CalendarEventCacheRecord[]> {
    return this.ctx.tx.runAtomic(() => {
      const sub = this.ctx.db
        .select({ id: calendarSubscriptions.id })
        .from(calendarSubscriptions)
        .where(
          and(
            eq(calendarSubscriptions.workspaceId, workspaceId),
            eq(calendarSubscriptions.id, subscriptionId),
          ),
        )
        .get();
      if (!sub) {
        throw new InkadeError("NOT_FOUND", `Calendar subscription "${subscriptionId}" not found`);
      }
      const previousEvents = this.ctx.db
        .select({ id: calendarEventsCache.id })
        .from(calendarEventsCache)
        .where(eq(calendarEventsCache.subscriptionId, subscriptionId))
        .all();
      this.ctx.db
        .delete(calendarEventsCache)
        .where(eq(calendarEventsCache.subscriptionId, subscriptionId))
        .run();
      const ts = nowIso();
      const inserted: (typeof calendarEventsCache.$inferSelect)[] = events.map((ev) => ({
        id: createId(ID_PREFIXES.calendarEvent),
        subscriptionId,
        workspaceId,
        uid: ev.uid,
        title: ev.title,
        description: ev.description ?? null,
        location: ev.location ?? null,
        startAt: ev.startAt,
        endAt: ev.endAt,
        allDay: ev.allDay,
        timezone: ev.timezone ?? null,
        rrule: ev.rrule ?? null,
        exdatesJson: JSON.stringify(ev.exdates ?? []),
        rawSummaryJson: "{}",
        updatedAt: ts,
      }));
      if (inserted.length > 0) {
        this.ctx.db.insert(calendarEventsCache).values(inserted).run();
      }
      const syncEntries = [
        ...previousEvents.map((ev) => ({
          entityType: "calendar_event" as const,
          entityId: ev.id,
          op: "del" as const,
          scopeRootType: "calendar_event" as const,
          scopeRootId: ev.id,
          occurredAt: ts,
        })),
        ...inserted.map((ev) => ({
          entityType: "calendar_event" as const,
          entityId: ev.id,
          op: "put" as const,
          scopeRootType: "calendar_event" as const,
          scopeRootId: ev.id,
          occurredAt: ts,
        })),
      ];
      if (syncEntries.length > 0) {
        recordSyncChangeSync(this.ctx.sqlite, workspaceId, syncEntries);
      }
      return inserted.map(mapCalendarEventCacheRow);
    });
  }

  listCalendarEventsCache(
    workspaceId: string,
    options?: {
      readonly subscriptionId?: CalendarSubId | string | undefined;
      readonly onlyEnabledSubscriptions?: boolean | undefined;
    },
  ): Promise<
    readonly (CalendarEventCacheRecord & {
      readonly subscriptionName: string;
      readonly color: string;
    })[]
  > {
    return syncToPromise(() => {
      const conds = [eq(calendarEventsCache.workspaceId, workspaceId)];
      if (options?.subscriptionId) {
        conds.push(eq(calendarEventsCache.subscriptionId, options.subscriptionId));
      }
      if (options?.onlyEnabledSubscriptions !== false) {
        conds.push(eq(calendarSubscriptions.enabled, true));
      }
      const rows = this.ctx.db
        .select({
          event: calendarEventsCache,
          subscriptionName: calendarSubscriptions.name,
          color: calendarSubscriptions.color,
        })
        .from(calendarEventsCache)
        .innerJoin(
          calendarSubscriptions,
          eq(calendarEventsCache.subscriptionId, calendarSubscriptions.id),
        )
        .where(and(...conds))
        .orderBy(asc(calendarEventsCache.startAt), asc(calendarEventsCache.id))
        .all();

      return rows.map((row) => ({
        ...mapCalendarEventCacheRow(row.event),
        subscriptionName: row.subscriptionName,
        color: row.color,
      }));
    });
  }
}

export function createSqliteCalendarRepo(ctx: SqliteRepoContext): CalendarRepo {
  return new SqliteCalendarRepo(ctx);
}
