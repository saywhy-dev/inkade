import type { Hono } from "hono";
import { purgePristineSeedsRequestSchema } from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

export function registerMigrationRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/migration/target-preflight", async (c) => {
    return c.json(await services.migrationTarget.preflight(c.get("principal")));
  });

  router.post(
    "/migration/pristine-seeds/purge",
    zValidate("json", purgePristineSeedsRequestSchema),
    async (c) => {
      const result = await services.migrationTarget.purgePristineSeeds(
        c.get("principal"),
        c.req.valid("json"),
      );
      await services.publishRestSyncPoke(c.get("principal").workspaceId);
      return c.json(result);
    },
  );
}
