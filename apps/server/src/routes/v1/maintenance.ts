import {
  workspaceHealthApplyInputSchema,
  workspaceHealthScanInputSchema,
} from "@inkade/core";
import type { Hono } from "hono";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

export function registerMaintenanceRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const applyCommand = restWriteCommand<
    Parameters<InkadeServices["workspaceHealth"]["applyHealthAction"]>[1],
    Awaited<ReturnType<InkadeServices["workspaceHealth"]["applyHealthAction"]>>
  >({
    kind: "maintenance.health_apply",
    auditAction: "apply_health_action",
    mutatesSync: true,
    write: (principal, input, execCtx) =>
      services.workspaceHealth.applyHealthAction(principal, input, execCtx),
  });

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
      const result = await services.commandPipeline.run(
        applyCommand,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );
}
