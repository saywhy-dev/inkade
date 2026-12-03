import type {
  CalendarEventCacheRecord,
  CalendarSubId,
  CalendarSubscription,
  CreateCalendarSubscriptionInput,
  UpdateCalendarSubscriptionInput,
} from "@inkade/core";

export interface CalendarRepo {
  listCalendarSubscriptions(workspaceId: string): Promise<readonly CalendarSubscription[]>;
  getCalendarSubscriptionById(
    workspaceId: string,
    subscriptionId: CalendarSubId | string,
  ): Promise<CalendarSubscription | null>;
  createCalendarSubscription(
    workspaceId: string,
    input: CreateCalendarSubscriptionInput,
    options?: { readonly id?: string | undefined },
  ): Promise<CalendarSubscription>;
  updateCalendarSubscription(
    workspaceId: string,
    subscriptionId: CalendarSubId | string,
    patch: UpdateCalendarSubscriptionInput & {
      readonly etag?: string | null | undefined;
      readonly lastModified?: string | null | undefined;
      readonly lastSyncedAt?: string | null | undefined;
      readonly lastError?: string | null | undefined;
    },
  ): Promise<CalendarSubscription>;
  deleteCalendarSubscription(
    workspaceId: string,
    subscriptionId: CalendarSubId | string,
  ): Promise<void>;
  replaceCalendarEventsCache(
    workspaceId: string,
    subscriptionId: CalendarSubId | string,
    events: readonly Omit<
      CalendarEventCacheRecord,
      "id" | "subscriptionId" | "workspaceId" | "updatedAt"
    >[],
  ): Promise<readonly CalendarEventCacheRecord[]>;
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
  >;
}
