import {
  workspaceHealthApplyInputSchema,
  workspaceHealthScanInputSchema,
} from "@inkade/core";
import type { Hono } from "hono";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

export function registerMaintenanceRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.post(
    "/maintenance/health-scan",
    zValidate("json", workspaceHealthScanInputSchema),
    async (c) => {
      const principal = c.get("principal");
      const body = c.req.valid("json");
      const result = await services.workspaceHealth.scanHealth(principal, body);
      return c.json(result);
    },
  );

  router.post(
    "/maintenance/health-apply",
    zValidate("json", workspaceHealthApplyInputSchema),
    async (c) => {
      const principal = c.get("principal");
      const body = c.req.valid("json");
      const result = await services.workspaceHealth.applyHealthAction(
        principal,
        body,
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );
}
