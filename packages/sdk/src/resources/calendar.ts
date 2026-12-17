import type {
  CalendarEventInstance,
  CalendarScheduleOverview,
  CalendarScheduledTaskItem,
  CalendarSubId,
  CalendarSubscription,
  ListScheduledTasksQuery,
} from "@inkade/core";
import {
  CALENDAR_EVENTS_LIST_ENDPOINT,
  CALENDAR_FEED_ICS_ENDPOINT,
  CALENDAR_FEED_TOKEN_CREATE_ENDPOINT,
  CALENDAR_SCHEDULE_OVERVIEW_ENDPOINT,
  CALENDAR_SUBSCRIPTIONS_CREATE_ENDPOINT,
  CALENDAR_SUBSCRIPTIONS_DELETE_ENDPOINT,
  CALENDAR_SUBSCRIPTIONS_LIST_ENDPOINT,
  CALENDAR_SUBSCRIPTIONS_REFRESH_ENDPOINT,
  CALENDAR_SUBSCRIPTIONS_UPDATE_ENDPOINT,
  type CalendarEventsListQuery,
  type CalendarFeedIcsUrlOptions as CoreCalendarFeedIcsUrlOptions,
  type CalendarScheduleOverviewClientQuery,
  type CreateCalendarFeedTokenWireResponse,
  type CreateCalendarSubscriptionBodyInput,
  type SyncCalendarSubscriptionResponse as CoreSyncCalendarSubscriptionResponse,
  type UpdateCalendarSubscriptionBodyInput,
} from "@inkade/core/contracts";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export type SyncCalendarSubscriptionResponse = CoreSyncCalendarSubscriptionResponse;

/** Query for `GET /api/v1/calendar/schedule-overview` (tasks + external events). */
export type CalendarScheduleOverviewQuery = CalendarScheduleOverviewClientQuery;

/** Optional bounds/scope for the outbound ICS subscription URL. */
export type CalendarFeedIcsUrlOptions = CoreCalendarFeedIcsUrlOptions;

export type CreateCalendarFeedTokenResponse = CreateCalendarFeedTokenWireResponse & {
  readonly feedUrl: string;
};

export interface CalendarResource {
  listSubscriptions(): Promise<readonly CalendarSubscription[]>;
  createSubscription(
    input: CreateCalendarSubscriptionBodyInput,
  ): Promise<SyncCalendarSubscriptionResponse>;
  updateSubscription(
    subscriptionId: CalendarSubId,
    input: UpdateCalendarSubscriptionBodyInput,
  ): Promise<CalendarSubscription>;
  deleteSubscription(subscriptionId: CalendarSubId): Promise<void>;
  refreshSubscription(subscriptionId: CalendarSubId): Promise<SyncCalendarSubscriptionResponse>;
  listEvents(query: CalendarEventsListQuery): Promise<readonly CalendarEventInstance[]>;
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
  ): Promise<CalendarScheduleOverview> =>
    transport.requestContract(CALENDAR_SCHEDULE_OVERVIEW_ENDPOINT, { query: queryParams });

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
    return `${config.baseUrl}${CALENDAR_FEED_ICS_ENDPOINT.path}${query}`;
  };

  return {
    async listSubscriptions() {
      const res = await transport.requestContract(CALENDAR_SUBSCRIPTIONS_LIST_ENDPOINT, {});
      return res.subscriptions;
    },

    createSubscription(input) {
      return transport.requestContract(CALENDAR_SUBSCRIPTIONS_CREATE_ENDPOINT, {
        body: input,
      });
    },

    async updateSubscription(subscriptionId, input) {
      const res = await transport.requestContract(CALENDAR_SUBSCRIPTIONS_UPDATE_ENDPOINT, {
        params: { subscriptionId },
        body: input,
      });
      return res.subscription;
    },

    async deleteSubscription(subscriptionId) {
      await transport.requestContract(CALENDAR_SUBSCRIPTIONS_DELETE_ENDPOINT, {
        params: { subscriptionId },
      });
    },

    refreshSubscription(subscriptionId) {
      return transport.requestContract(CALENDAR_SUBSCRIPTIONS_REFRESH_ENDPOINT, {
        params: { subscriptionId },
      });
    },

    async listEvents(queryParams) {
      const res = await transport.requestContract(CALENDAR_EVENTS_LIST_ENDPOINT, {
        query: queryParams,
      });
      return res.events;
    },

    async listScheduledTasks(queryParams) {
      const overview = await getScheduleOverview(queryParams);
      return overview.tasks;
    },

    getScheduleOverview,

    getFeedIcsUrl,

    async createFeedToken(options = {}) {
      const issued = await transport.requestContract(CALENDAR_FEED_TOKEN_CREATE_ENDPOINT, {});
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
