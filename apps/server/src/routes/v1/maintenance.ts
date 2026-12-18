import {
  workspaceHealthApplyInputSchema,
  workspaceHealthScanInputSchema,
} from "@inkade/core";
import {
  POST_MAINTENANCE_HEALTH_APPLY_ENDPOINT,
  POST_MAINTENANCE_HEALTH_SCAN_ENDPOINT,
} from "@inkade/core/contracts";
import type { Hono } from "hono";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
} from "../contract-route.ts";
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
    v1Subpath(POST_MAINTENANCE_HEALTH_SCAN_ENDPOINT),
    validateContractJson(POST_MAINTENANCE_HEALTH_SCAN_ENDPOINT, workspaceHealthScanInputSchema),
    async (c) => {
      const principal = c.get("principal");
      const body = c.req.valid("json");
      const result = await services.workspaceHealth.scanHealth(principal, body);
      return contractJson(c, POST_MAINTENANCE_HEALTH_SCAN_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_MAINTENANCE_HEALTH_APPLY_ENDPOINT),
    validateContractJson(POST_MAINTENANCE_HEALTH_APPLY_ENDPOINT, workspaceHealthApplyInputSchema),
    async (c) => {
      const result = await services.commandPipeline.run(
        applyCommand,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_MAINTENANCE_HEALTH_APPLY_ENDPOINT, result);
    },
  );
}
