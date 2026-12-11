import { Temporal } from "temporal-polyfill";
import { convertIcsCalendar } from "ts-ics";
import {
  InkadeError,
  type CalendarEventInstance,
  type CalendarSubId,
  type CalendarSubscription,
  type CreateCalendarSubscriptionInput,
  type ListCalendarEventsQuery,
  type ProjectId,
  type SpaceId,
  type TaskPriority,
  type TaskRecord,
  type TaskScheduleSlot,
  type UpdateCalendarSubscriptionInput,
  type WorkflowStateId,
} from "@inkade/core";
import type { CalendarRepo, SpaceRepo, TaskRepo } from "@inkade/db";
import {
  assertSafeExternalUrl,
  createSafeFetchTransport,
  readBytesWithLimit,
  safeFetchExternal,
  type DnsResolver,
  type FetchFn,
  type SafeFetchTransport,
} from "../lib/ssrf-fetch.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  buildCalendarEventCacheRecords,
  expandCachedCalendarEvents,
  ICS_FETCH_TIMEOUT_MS,
  MAX_ICS_BYTES,
  normalizeCalendarFeedUrl,
  parseWindowBoundary,
} from "./calendar-service-ics.ts";
import {
  assertScope,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
} from "./scope-guard.ts";

export interface CalendarServiceDeps {
  readonly calendarRepo: CalendarRepo;
  readonly spaceRepo: SpaceRepo;
  readonly taskRepo: TaskRepo;
  readonly sseHub: SseHub;
  readonly fetchFn?: FetchFn | undefined;
  readonly resolveDns?: DnsResolver | undefined;
  readonly allowLocalForTest?: boolean | undefined;
  readonly icsFetchTimeoutMs?: number | undefined;
}

export interface ListScheduledTasksQuery {
  readonly start: string;
  readonly end: string;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly includeCompleted?: boolean | undefined;
}

export interface CalendarScheduledTaskItem {
  readonly taskId: TaskRecord["id"];
  readonly taskKey: string | null;
  readonly spaceId: SpaceId;
  readonly projectId: ProjectId | null;
  readonly statusId: WorkflowStateId;
  readonly priority: TaskPriority;
  readonly title: string;
  readonly scheduledDate: string | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
  readonly dueDate: string | null;
  readonly dueTimeMin: number | null;
  readonly completedAt: string | null;
}

export interface CalendarScheduleOverview {
  readonly events: readonly CalendarEventInstance[];
  readonly tasks: readonly CalendarScheduledTaskItem[];
}

export class CalendarService {
  private readonly transport: SafeFetchTransport;
  private readonly icsFetchTimeoutMs: number;

  constructor(private readonly deps: CalendarServiceDeps) {
    this.transport = createSafeFetchTransport({
      fetchFn: deps.fetchFn,
      resolveDns: deps.resolveDns,
      allowLocalForTest: deps.allowLocalForTest,
    });
    this.icsFetchTimeoutMs = deps.icsFetchTimeoutMs ?? ICS_FETCH_TIMEOUT_MS;
  }

  private async assertSubscriptionPermission(
    principal: Principal,
    action: "read" | "write",
  ): Promise<void> {
    if (principal.scope.permission === "admin" && principal.scope.spaceIds === "*") {
      return;
    }
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    assertScope(
      principal.scope,
      action,
      { entityType: "space", spaceId: null },
      allSpaces,
    );
  }

  private publishCalendarEvent(
    principal: Principal,
    action: "created" | "updated" | "deleted" | "synced",
    subscriptionId: CalendarSubId,
  ): void {
    this.deps.sseHub.publish({
      type: "entity.changed",
      workspaceId: principal.workspaceId,
      spaceId: null,
      entityType: "space",
      entityId: subscriptionId,
      actorType: principal.actorType,
      payload: {
        entity: "space",
        action,
        entityId: subscriptionId,
        meta: { calendarSubscriptionId: subscriptionId },
      },
    });
  }

  async listSubscriptions(
    principal: Principal,
  ): Promise<readonly CalendarSubscription[]> {
    await this.assertSubscriptionPermission(principal, "read");
    return this.deps.calendarRepo.listCalendarSubscriptions(principal.workspaceId);
  }

  async createSubscription(
    principal: Principal,
    input: CreateCalendarSubscriptionInput,
  ): Promise<{ readonly subscription: CalendarSubscription; readonly syncedCount: number }> {
    await this.assertSubscriptionPermission(principal, "write");
    const fetchUrl = normalizeCalendarFeedUrl(input.url);
    if (!this.transport.allowLocalForTest) {
      await assertSafeExternalUrl(fetchUrl, this.transport.resolveDns);
    }

    const created = await this.deps.calendarRepo.createCalendarSubscription(
      principal.workspaceId,
      input,
    );
    return this.syncSubscriptionInternal(principal, created, {
      throwOnNetworkError: false,
    });
  }

  async updateSubscription(
    principal: Principal,
    subscriptionId: CalendarSubId,
    input: UpdateCalendarSubscriptionInput,
  ): Promise<CalendarSubscription> {
    await this.assertSubscriptionPermission(principal, "write");
    if (input.url !== undefined && !this.transport.allowLocalForTest) {
      await assertSafeExternalUrl(
        normalizeCalendarFeedUrl(input.url),
        this.transport.resolveDns,
      );
    }
    const updated = await this.deps.calendarRepo.updateCalendarSubscription(
      principal.workspaceId,
      subscriptionId,
      input,
    );
    this.publishCalendarEvent(principal, "updated", updated.id);
    return updated;
  }

  async deleteSubscription(
    principal: Principal,
    subscriptionId: CalendarSubId,
  ): Promise<void> {
    await this.assertSubscriptionPermission(principal, "write");
    await this.deps.calendarRepo.deleteCalendarSubscription(
      principal.workspaceId,
      subscriptionId,
    );
    this.publishCalendarEvent(principal, "deleted", subscriptionId);
  }

  async refreshSubscription(
    principal: Principal,
    subscriptionId: CalendarSubId,
  ): Promise<{ readonly subscription: CalendarSubscription; readonly syncedCount: number }> {
    await this.assertSubscriptionPermission(principal, "write");
    const existing = await this.deps.calendarRepo.getCalendarSubscriptionById(
      principal.workspaceId,
      subscriptionId,
    );
    if (!existing) {
      throw new InkadeError(
        "NOT_FOUND",
        `Calendar subscription "${subscriptionId}" not found`,
      );
    }
    return this.syncSubscriptionInternal(principal, existing, {
      throwOnNetworkError: false,
    });
  }

  private async syncSubscriptionInternal(
    principal: Principal,
    sub: CalendarSubscription,
    options: { readonly throwOnNetworkError: boolean },
  ): Promise<{ readonly subscription: CalendarSubscription; readonly syncedCount: number }> {
    const normalizedUrl = normalizeCalendarFeedUrl(sub.url);
    const ts = new Date().toISOString();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.icsFetchTimeoutMs);

    try {
      const headers: Record<string, string> = {
        Accept: "text/calendar, text/plain;q=0.9, */*;q=0.8",
      };
      if (sub.etag) headers["If-None-Match"] = sub.etag;
      if (sub.lastModified) headers["If-Modified-Since"] = sub.lastModified;

      const { response } = await safeFetchExternal(normalizedUrl, {
        transport: this.transport,
        maxRedirects: 5,
        init: { method: "GET", headers, signal: controller.signal },
      });

      if (response.status === 304) {
        await response.body?.cancel().catch(() => {
          /* best-effort response drain on 304 Not Modified */
        });
        const updated = await this.deps.calendarRepo.updateCalendarSubscription(
          principal.workspaceId,
          sub.id,
          { lastSyncedAt: ts, lastError: null },
        );
        const existingEvents = await this.deps.calendarRepo.listCalendarEventsCache(
          principal.workspaceId,
          { subscriptionId: sub.id, onlyEnabledSubscriptions: false },
        );
        this.publishCalendarEvent(principal, "synced", sub.id);
        return { subscription: updated, syncedCount: existingEvents.length };
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => {
          /* best-effort response drain on non-OK calendar response */
        });
        throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
      }

      const bytes = await readBytesWithLimit(response, MAX_ICS_BYTES, {
        signal: controller.signal,
      });
      const rawText = new TextDecoder().decode(bytes);
      const parsed = convertIcsCalendar(undefined, rawText);
      const eventRecords = buildCalendarEventCacheRecords(parsed.events ?? []);

      await this.deps.calendarRepo.replaceCalendarEventsCache(
        principal.workspaceId,
        sub.id,
        eventRecords,
      );
      const updated = await this.deps.calendarRepo.updateCalendarSubscription(
        principal.workspaceId,
        sub.id,
        {
          etag: response.headers.get("etag") ?? null,
          lastModified: response.headers.get("last-modified") ?? null,
          lastSyncedAt: ts,
          lastError: null,
        },
      );
      this.publishCalendarEvent(principal, "synced", sub.id);
      return { subscription: updated, syncedCount: eventRecords.length };
    } catch (error) {
      if (options.throwOnNetworkError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const failed = await this.deps.calendarRepo.updateCalendarSubscription(
        principal.workspaceId,
        sub.id,
        { lastError: message.slice(0, 500) },
      );
      return { subscription: failed, syncedCount: 0 };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async listEvents(
    principal: Principal,
    query: ListCalendarEventsQuery,
  ): Promise<readonly CalendarEventInstance[]> {
    await this.assertSubscriptionPermission(principal, "read");
    const windowStart = parseWindowBoundary(query.start, false);
    const windowEnd = parseWindowBoundary(query.end, true);
    if (Temporal.Instant.compare(windowStart, windowEnd) >= 0) {
      return [];
    }

    const cached = await this.deps.calendarRepo.listCalendarEventsCache(
      principal.workspaceId,
      {
        subscriptionId: query.subscriptionId,
        onlyEnabledSubscriptions: true,
      },
    );
    return expandCachedCalendarEvents(cached, windowStart, windowEnd);
  }

  async listScheduledTasks(
    principal: Principal,
    query: ListScheduledTasksQuery,
  ): Promise<readonly CalendarScheduledTaskItem[]> {
    const startKey = query.start.trim().slice(0, 10);
    const endKey = query.end.trim().slice(0, 10);
    if (!startKey || !endKey || startKey > endKey) {
      return [];
    }

    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    if (query.spaceId) {
      if (!allSpaces.some((s) => s.id === query.spaceId)) {
        throw new InkadeError("NOT_FOUND", `Space "${query.spaceId}" not found`);
      }
      assertScope(
        principal.scope,
        "read",
        { entityType: "task", spaceId: query.spaceId },
        allSpaces,
      );
    }

    const pushdown = buildEntityScopePushdown(principal, allSpaces, "task");
    if (pushdown.isEmpty) {
      return [];
    }

    const results: CalendarScheduledTaskItem[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await this.deps.taskRepo.listTasks(principal.workspaceId, {
        spaceId: query.spaceId,
        projectId: query.projectId,
        includeCompleted: query.includeCompleted ?? false,
        cursor,
        limit: 200,
        scope: pushdown.filter,
      });
      for (const task of res.tasks) {
        const primaryDate = task.scheduledDate ?? task.dueDate;
        const inScheduledRange =
          task.scheduledDate !== null &&
          task.scheduledDate >= startKey &&
          task.scheduledDate <= endKey;
        const inDueRange =
          task.dueDate !== null &&
          task.dueDate >= startKey &&
          task.dueDate <= endKey;
        if (!primaryDate || (!inScheduledRange && !inDueRange)) continue;
        results.push({
          taskId: task.id,
          taskKey: task.taskKey,
          spaceId: task.spaceId,
          projectId: task.projectId,
          statusId: task.statusId,
          priority: task.priority,
          title: task.title,
          scheduledDate: task.scheduledDate,
          scheduledSlot: task.scheduledSlot,
          scheduledStartMin: task.scheduledStartMin,
          durationMin: task.durationMin,
          dueDate: task.dueDate,
          dueTimeMin: task.dueTimeMin,
          completedAt: task.completedAt,
        });
      }
      if (!res.hasMore || !res.nextCursor) break;
      cursor = res.nextCursor;
    }

    return results.sort((a, b) => {
      const da = a.scheduledDate ?? a.dueDate ?? "";
      const db = b.scheduledDate ?? b.dueDate ?? "";
      return (
        da.localeCompare(db) ||
        (a.scheduledStartMin ?? Number.MAX_SAFE_INTEGER) -
          (b.scheduledStartMin ?? Number.MAX_SAFE_INTEGER) ||
        a.taskId.localeCompare(b.taskId)
      );
    });
  }

  async getScheduleOverview(
    principal: Principal,
    query: ListScheduledTasksQuery & { readonly subscriptionId?: CalendarSubId | undefined },
  ): Promise<CalendarScheduleOverview> {
    const tasks = await this.listScheduledTasks(principal, query);
    let events: readonly CalendarEventInstance[] = [];
    if (principal.scope.spaceIds === "*") {
      events = await this.listEvents(principal, {
        start: query.start,
        end: query.end,
        subscriptionId: query.subscriptionId,
      });
    }
    return { events, tasks };
  }
}
