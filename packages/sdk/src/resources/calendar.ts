import type {
  ApiTokenId,
  CalendarEventInstance,
  CalendarScheduleOverview,
  CalendarScheduledTaskItem,
  CalendarSubId,
  CalendarSubscription,
  CreateCalendarSubscriptionInput,
  ListCalendarEventsQuery,
  ListScheduledTasksQuery,
  ProjectId,
  SpaceId,
  UpdateCalendarSubscriptionInput,
} from "@inkade/core";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export interface SyncCalendarSubscriptionResponse {
  readonly subscription: CalendarSubscription;
  readonly syncedCount: number;
}

/** Query for `GET /api/v1/calendar/schedule-overview` (tasks + external events). */
export interface CalendarScheduleOverviewQuery extends ListScheduledTasksQuery {
  readonly subscriptionId?: CalendarSubId | undefined;
}

/** Optional bounds/scope for the outbound ICS subscription URL. */
export interface CalendarFeedIcsUrlOptions {
  readonly start?: string | undefined;
  readonly end?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly includeCompleted?: boolean | undefined;
  readonly timezone?: string | undefined;
  readonly token?: string | undefined;
}

export interface CreateCalendarFeedTokenResponse {
  readonly tokenId: ApiTokenId;
  readonly rawToken: string;
  readonly expiresAt: string;
  readonly feedUrl: string;
}

export interface CalendarResource {
  listSubscriptions(): Promise<readonly CalendarSubscription[]>;
  createSubscription(
    input: CreateCalendarSubscriptionInput,
  ): Promise<SyncCalendarSubscriptionResponse>;
  updateSubscription(
    subscriptionId: CalendarSubId,
    input: UpdateCalendarSubscriptionInput,
  ): Promise<CalendarSubscription>;
  deleteSubscription(subscriptionId: CalendarSubId): Promise<void>;
  refreshSubscription(subscriptionId: CalendarSubId): Promise<SyncCalendarSubscriptionResponse>;
  listEvents(query: ListCalendarEventsQuery): Promise<readonly CalendarEventInstance[]>;
  /** Scoped tasks scheduled/due inside the inclusive `YYYY-MM-DD` window. */
  listScheduledTasks(
    query: ListScheduledTasksQuery,
  ): Promise<readonly CalendarScheduledTaskItem[]>;
  /** Single range projection consumed by the Agenda view (tasks + enabled external events). */
  getScheduleOverview(query: CalendarScheduleOverviewQuery): Promise<CalendarScheduleOverview>;
  /**
   * Absolute URL of the outbound read-only ICS feed for this client's transport, ready to paste
   * into Apple Calendar / Google Calendar / Thunderbird.
   */
  getFeedIcsUrl(options?: CalendarFeedIcsUrlOptions): string;
  /** Issues a dedicated read-only, task-scoped subscription token and returns its ICS URL. */
  createFeedToken(options?: Omit<CalendarFeedIcsUrlOptions, "token">): Promise<CreateCalendarFeedTokenResponse>;
}

export function createCalendarResource(transport: InkadeHttpTransport): CalendarResource {
  const getScheduleOverview = (
    queryParams: CalendarScheduleOverviewQuery,
  ): Promise<CalendarScheduleOverview> => {
    const query = buildQuery({
      start: queryParams.start,
      end: queryParams.end,
      spaceId: queryParams.spaceId,
      projectId: queryParams.projectId,
      includeCompleted: queryParams.includeCompleted,
      subscriptionId: queryParams.subscriptionId,
      timezone: queryParams.timezone,
    });
    return transport.requestJson<CalendarScheduleOverview>(
      `/api/v1/calendar/schedule-overview${query}`,
    );
  };

  const getFeedIcsUrl = (options: CalendarFeedIcsUrlOptions = {}): string => {
    const config = transport.getConnectionConfig();
    const authToken = options.token?.trim() || undefined;
    const query = buildQuery({
      start: options.start,
      end: options.end,
      spaceId: options.spaceId,
      projectId: options.projectId,
      includeCompleted: options.includeCompleted,
      timezone: options.timezone,
      token: authToken,
    });
    return `${config.baseUrl}/api/v1/calendar/feed.ics${query}`;
  };

  return {
    async listSubscriptions() {
      const res = await transport.requestJson<{
        readonly subscriptions: readonly CalendarSubscription[];
      }>("/api/v1/calendar-subscriptions");
      return res.subscriptions;
    },

    createSubscription(input) {
      return transport.requestJson<SyncCalendarSubscriptionResponse>(
        "/api/v1/calendar-subscriptions",
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      );
    },

    async updateSubscription(subscriptionId, input) {
      const res = await transport.requestJson<{ readonly subscription: CalendarSubscription }>(
        `/api/v1/calendar-subscriptions/${encodeURIComponent(subscriptionId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(input),
        },
      );
      return res.subscription;
    },

    async deleteSubscription(subscriptionId) {
      await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/calendar-subscriptions/${encodeURIComponent(subscriptionId)}`,
        { method: "DELETE" },
      );
    },

    refreshSubscription(subscriptionId) {
      return transport.requestJson<SyncCalendarSubscriptionResponse>(
        `/api/v1/calendar-subscriptions/${encodeURIComponent(subscriptionId)}/refresh`,
        { method: "POST" },
      );
    },

    async listEvents(queryParams) {
      const query = buildQuery({
        start: queryParams.start,
        end: queryParams.end,
        subscriptionId: queryParams.subscriptionId,
        timezone: queryParams.timezone,
      });
      const res = await transport.requestJson<{
        readonly events: readonly CalendarEventInstance[];
      }>(`/api/v1/calendar-events${query}`);
      return res.events;
    },

    async listScheduledTasks(queryParams) {
      const overview = await getScheduleOverview(queryParams);
      return overview.tasks;
    },

    getScheduleOverview,

    getFeedIcsUrl,

    async createFeedToken(options = {}) {
      const issued = await transport.requestJson<{
        readonly tokenId: ApiTokenId;
        readonly rawToken: string;
        readonly expiresAt: string;
      }>("/api/v1/calendar/feed-token", {
        method: "POST",
        body: JSON.stringify({}),
      });
      const authToken = issued.rawToken.trim();
      if (!authToken) {
        throw new Error("Calendar feed token response did not include rawToken");
      }
      return {
        ...issued,
        feedUrl: getFeedIcsUrl({ ...options, token: authToken }),
      };
    },
  };
}
