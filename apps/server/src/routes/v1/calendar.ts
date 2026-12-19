import type { Hono } from "hono";
import { Temporal } from "temporal-polyfill";
import {
  createCalendarSubscriptionInputSchema,
  listCalendarEventsQuerySchema,
  updateCalendarSubscriptionInputSchema,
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
} from "@inkade/core/contracts";
import {
  calendarIcsFeedRouteQuerySchema,
  calendarScheduleOverviewRouteQuerySchema,
  calendarSubParamSchema,
} from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import { sanitizeTimeZone } from "../../services/calendar-timezone.ts";
import { serializeTasksToIcsFeed } from "../../services/calendar-ics-export.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { defineCommand } from "../../application/command-contract.ts";
import {
  contractJson,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
  v1Subpath,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

/** Outbound feed window when the client does not pin explicit bounds. */
const FEED_WINDOW_PAST_DAYS = 30;
const FEED_WINDOW_FUTURE_DAYS = 365;

const ICS_FEED_FILENAME = "inkade-schedule.ics";

function resolveFeedWindow(query: {
  readonly start?: string | undefined;
  readonly end?: string | undefined;
  readonly timezone?: string | undefined;
}): { readonly start: string; readonly end: string } {
  const tz = sanitizeTimeZone(query.timezone);
  const today = Temporal.Now.plainDateISO(tz);
  return {
    start: query.start ?? today.subtract({ days: FEED_WINDOW_PAST_DAYS }).toString(),
    end: query.end ?? today.add({ days: FEED_WINDOW_FUTURE_DAYS }).toString(),
  };
}

export function registerCalendarRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const { commandPipeline } = services;

  // SSRF/DNS validation runs in the lock-free `prepare`; the commit persists only the row, and the
  // initial ICS refresh happens strictly AFTER the write lock is released so the wire contract
  // (`{ subscription, syncedCount }`) stays byte-identical with zero HTTP inside `BEGIN IMMEDIATE`.
  const createSubscriptionCommand = defineCommand<
    Parameters<InkadeServices["calendar"]["createSubscription"]>[1],
    void,
    Awaited<ReturnType<InkadeServices["calendar"]["createSubscription"]>>
  >({
    kind: "calendar.subscription.create",
    auditAction: "create_calendar_subscription",
    mutating: true,
    mutatesSync: false,
    prepare: async ({ principal, input }) => {
      await services.calendar.assertSubscriptionWriteAccess(principal);
      await services.calendar.validateSubscriptionUrl(input.url);
    },
    commit: ({ principal, input, execCtx }) =>
      services.calendar.createSubscription(principal, input, execCtx, {
        skipUrlValidation: true,
        skipInitialRefresh: true,
      }),
  });

  const updateSubscriptionCommand = defineCommand<
    {
      readonly subscriptionId: Parameters<InkadeServices["calendar"]["updateSubscription"]>[1];
    } & Parameters<InkadeServices["calendar"]["updateSubscription"]>[2],
    void,
    { readonly subscription: Awaited<ReturnType<InkadeServices["calendar"]["updateSubscription"]>> }
  >({
    kind: "calendar.subscription.update",
    auditAction: "update_calendar_subscription",
    mutating: true,
    mutatesSync: false,
    prepare: async ({ principal, input }) => {
      await services.calendar.assertSubscriptionWriteAccess(principal);
      if (input.url !== undefined) await services.calendar.validateSubscriptionUrl(input.url);
    },
    commit: async ({ principal, input, execCtx }) => {
      const { subscriptionId, ...patch } = input;
      return {
        subscription: await services.calendar.updateSubscription(
          principal,
          subscriptionId,
          patch,
          execCtx,
          { skipUrlValidation: true },
        ),
      };
    },
  });

  const deleteSubscriptionCommand = restWriteCommand<
    { readonly subscriptionId: Parameters<InkadeServices["calendar"]["deleteSubscription"]>[1] },
    { readonly deleted: true; readonly subscriptionId: string }
  >({
    kind: "calendar.subscription.delete",
    auditAction: "delete_calendar_subscription",
    mutatesSync: true,
    write: async (principal, input, execCtx) => {
      await services.calendar.deleteSubscription(principal, input.subscriptionId, execCtx);
      return { deleted: true, subscriptionId: input.subscriptionId };
    },
  });

  const createFeedTokenCommand = restWriteCommand<
    Record<string, never>,
    Awaited<ReturnType<InkadeServices["calendar"]["createFeedToken"]>>
  >({
    kind: "calendar.create_feed_token",
    auditAction: "create_calendar_feed_token",
    mutatesSync: false,
    write: (principal) => services.calendar.createFeedToken(principal),
  });

  router.get(v1Subpath(CALENDAR_SUBSCRIPTIONS_LIST_ENDPOINT), async (c) => {
    const subscriptions = await services.calendar.listSubscriptions(c.get("principal"));
    return contractJson(c, CALENDAR_SUBSCRIPTIONS_LIST_ENDPOINT, { subscriptions });
  });

  router.post(
    v1Subpath(CALENDAR_SUBSCRIPTIONS_CREATE_ENDPOINT),
    validateContractJson(CALENDAR_SUBSCRIPTIONS_CREATE_ENDPOINT, createCalendarSubscriptionInputSchema),
    async (c) => {
      const principal = c.get("principal");
      const created = await commandPipeline.run(
        createSubscriptionCommand,
        principal,
        c.req.valid("json"),
        c.get("execCtx"),
      );
      const refreshed = await services.calendar.refreshSubscription(
        principal,
        created.subscription.id,
      );
      return contractJson(
        c,
        CALENDAR_SUBSCRIPTIONS_CREATE_ENDPOINT,
        { subscription: refreshed.subscription, syncedCount: refreshed.syncedCount },
        201,
      );
    },
  );

  router.patch(
    v1Subpath(CALENDAR_SUBSCRIPTIONS_UPDATE_ENDPOINT),
    validateContractParam(CALENDAR_SUBSCRIPTIONS_UPDATE_ENDPOINT, calendarSubParamSchema),
    validateContractJson(CALENDAR_SUBSCRIPTIONS_UPDATE_ENDPOINT, updateCalendarSubscriptionInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        updateSubscriptionCommand,
        c.get("principal"),
        {
          subscriptionId: c.req.valid("param").subscriptionId,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, CALENDAR_SUBSCRIPTIONS_UPDATE_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(CALENDAR_SUBSCRIPTIONS_DELETE_ENDPOINT),
    validateContractParam(CALENDAR_SUBSCRIPTIONS_DELETE_ENDPOINT, calendarSubParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        deleteSubscriptionCommand,
        c.get("principal"),
        { subscriptionId: c.req.valid("param").subscriptionId },
        c.get("execCtx"),
      );
      return contractJson(c, CALENDAR_SUBSCRIPTIONS_DELETE_ENDPOINT, result);
    },
  );

  // Already a lock-free `DomainCommand` internally: never wrap it in an outer `openTx: true`.
  router.post(
    v1Subpath(CALENDAR_SUBSCRIPTIONS_REFRESH_ENDPOINT),
    validateContractParam(CALENDAR_SUBSCRIPTIONS_REFRESH_ENDPOINT, calendarSubParamSchema),
    async (c) => {
      const { subscriptionId } = c.req.valid("param");
      const result = await services.calendar.refreshSubscription(
        c.get("principal"),
        subscriptionId,
      );
      return contractJson(c, CALENDAR_SUBSCRIPTIONS_REFRESH_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(CALENDAR_EVENTS_LIST_ENDPOINT),
    validateContractQuery(CALENDAR_EVENTS_LIST_ENDPOINT, listCalendarEventsQuerySchema),
    async (c) => {
      const events = await services.calendar.listEvents(c.get("principal"), c.req.valid("query"));
      return contractJson(c, CALENDAR_EVENTS_LIST_ENDPOINT, { events });
    },
  );

  /**
   * Unified range projection for the Agenda view: scoped tasks plus enabled external calendar
   * events. Scope enforcement lives entirely inside `CalendarService`.
   */
  router.get(
    v1Subpath(CALENDAR_SCHEDULE_OVERVIEW_ENDPOINT),
    validateContractQuery(CALENDAR_SCHEDULE_OVERVIEW_ENDPOINT, calendarScheduleOverviewRouteQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const overview = await services.calendar.getScheduleOverview(c.get("principal"), {
        start: query.start,
        end: query.end,
        spaceId: query.spaceId,
        projectId: query.projectId,
        includeCompleted: query.includeCompleted !== false,
        subscriptionId: query.subscriptionId,
        timezone: query.timezone,
      });
      return contractJson(c, CALENDAR_SCHEDULE_OVERVIEW_ENDPOINT, overview);
    },
  );

  /**
   * Outbound read-only ICS feed. Tasks are read through `listScheduledTasks`, which applies the
   * 6-mouth fail-closed SQL scope pushdown, so an out-of-scope space/tag/trust tier can never leak.
   */
  router.get(
    v1Subpath(CALENDAR_FEED_ICS_ENDPOINT),
    validateContractQuery(CALENDAR_FEED_ICS_ENDPOINT, calendarIcsFeedRouteQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const window = resolveFeedWindow(query);
      const tasks = await services.calendar.listScheduledTasks(c.get("principal"), {
        start: window.start,
        end: window.end,
        spaceId: query.spaceId,
        projectId: query.projectId,
        includeCompleted: query.includeCompleted !== false,
        timezone: query.timezone,
      });
      const ics = serializeTasksToIcsFeed(tasks, {
        calendarName: "Inkade Schedule",
        timezone: sanitizeTimeZone(query.timezone),
      });
      return c.body(ics, 200, {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": `inline; filename="${ICS_FEED_FILENAME}"`,
        "Cache-Control": "private, max-age=60",
      });
    },
  );

  router.post(v1Subpath(CALENDAR_FEED_TOKEN_CREATE_ENDPOINT), async (c) => {
    const issued = await commandPipeline.run(
      createFeedTokenCommand,
      c.get("principal"),
      {},
      c.get("execCtx"),
    );
    return contractJson(c, CALENDAR_FEED_TOKEN_CREATE_ENDPOINT, issued, 201);
  });
}
