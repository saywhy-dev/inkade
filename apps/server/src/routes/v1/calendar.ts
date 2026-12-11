import type { Hono } from "hono";
import { z } from "zod";
import {
  calendarSubIdSchema,
  createCalendarSubscriptionInputSchema,
  listCalendarEventsQuerySchema,
  updateCalendarSubscriptionInputSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

const calendarSubParamSchema = z.object({
  subscriptionId: calendarSubIdSchema,
});

export function registerCalendarRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/calendar-subscriptions", async (c) => {
    const subscriptions = await services.calendar.listSubscriptions(c.get("principal"));
    return c.json({ subscriptions });
  });

  router.post(
    "/calendar-subscriptions",
    zValidate("json", createCalendarSubscriptionInputSchema),
    async (c) => {
      const result = await services.calendar.createSubscription(
        c.get("principal"),
        c.req.valid("json"),
      );
      return c.json(result, 201);
    },
  );

  router.patch(
    "/calendar-subscriptions/:subscriptionId",
    zValidate("param", calendarSubParamSchema),
    zValidate("json", updateCalendarSubscriptionInputSchema),
    async (c) => {
      const { subscriptionId } = c.req.valid("param");
      const subscription = await services.calendar.updateSubscription(
        c.get("principal"),
        subscriptionId,
        c.req.valid("json"),
      );
      return c.json({ subscription });
    },
  );

  router.delete(
    "/calendar-subscriptions/:subscriptionId",
    zValidate("param", calendarSubParamSchema),
    async (c) => {
      const { subscriptionId } = c.req.valid("param");
      await services.calendar.deleteSubscription(c.get("principal"), subscriptionId);
      return c.json({ deleted: true, subscriptionId });
    },
  );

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
}
