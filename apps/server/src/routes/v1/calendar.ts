import type { Hono } from "hono";
import { z } from "zod";
import { Temporal } from "temporal-polyfill";
import {
  calendarSubIdSchema,
  calendarIcsFeedQuerySchema,
  calendarScheduleOverviewQuerySchema,
  createCalendarSubscriptionInputSchema,
  listCalendarEventsQuerySchema,
  updateCalendarSubscriptionInputSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import { sanitizeTimeZone } from "../../services/calendar-service-ics.ts";
import { serializeTasksToIcsFeed } from "../../services/calendar-ics-export.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { defineCommand } from "../../application/command-contract.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

const calendarSubParamSchema = z.object({
  subscriptionId: calendarSubIdSchema,
});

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
    write: (principal) => services.calendar.createFeedToken(principal),
  });

  router.get("/calendar-subscriptions", async (c) => {
    const subscriptions = await services.calendar.listSubscriptions(c.get("principal"));
    return c.json({ subscriptions });
  });

  router.post(
    "/calendar-subscriptions",
    zValidate("json", createCalendarSubscriptionInputSchema),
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
      return c.json(
        { subscription: refreshed.subscription, syncedCount: refreshed.syncedCount },
        201,
      );
    },
  );

  router.patch(
    "/calendar-subscriptions/:subscriptionId",
    zValidate("param", calendarSubParamSchema),
    zValidate("json", updateCalendarSubscriptionInputSchema),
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
      return c.json(result);
    },
  );

  router.delete(
    "/calendar-subscriptions/:subscriptionId",
    zValidate("param", calendarSubParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        deleteSubscriptionCommand,
        c.get("principal"),
        { subscriptionId: c.req.valid("param").subscriptionId },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  // Already a lock-free `DomainCommand` internally: never wrap it in an outer `openTx: true`.
  router.post(
    "/calendar-subscriptions/:subscriptionId/refresh",
    zValidate("param", calendarSubParamSchema),
    async (c) => {
      const { subscriptionId } = c.req.valid("param");
      const result = await services.calendar.refreshSubscription(
        c.get("principal"),
        subscriptionId,
      );
      return c.json(result);
    },
  );

  router.get(
    "/calendar-events",
    zValidate("query", listCalendarEventsQuerySchema),
    async (c) => {
      const events = await services.calendar.listEvents(c.get("principal"), c.req.valid("query"));
      return c.json({ events });
    },
  );

  /**
   * Unified range projection for the Agenda view: scoped tasks plus enabled external calendar
   * events. Scope enforcement lives entirely inside `CalendarService`.
   */
  router.get(
    "/calendar/schedule-overview",
    zValidate("query", calendarScheduleOverviewQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const overview = await services.calendar.getScheduleOverview(c.get("principal"), {
        start: query.start,
        end: query.end,
        spaceId: query.spaceId,
        projectId: query.projectId,
        includeCompleted: query.includeCompleted !== "false",
        subscriptionId: query.subscriptionId,
        timezone: query.timezone,
      });
      return c.json(overview);
    },
  );

  /**
   * Outbound read-only ICS feed. Tasks are read through `listScheduledTasks`, which applies the
   * 6-mouth fail-closed SQL scope pushdown, so an out-of-scope space/tag/trust tier can never leak.
   */
  router.get(
    "/calendar/feed.ics",
    zValidate("query", calendarIcsFeedQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const window = resolveFeedWindow(query);
      const tasks = await services.calendar.listScheduledTasks(c.get("principal"), {
        start: window.start,
        end: window.end,
        spaceId: query.spaceId,
        projectId: query.projectId,
        includeCompleted: query.includeCompleted !== "false",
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

  router.post("/calendar/feed-token", async (c) => {
    const issued = await commandPipeline.run(
      createFeedTokenCommand,
      c.get("principal"),
      {},
      c.get("execCtx"),
    );
    return c.json(issued, 201);
  });
}
