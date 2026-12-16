import type { Hono } from "hono";
import { purgePristineSeedsRequestSchema } from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

export function registerMigrationRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const purgeCommand = restWriteCommand<
    Parameters<InkadeServices["migrationTarget"]["purgePristineSeeds"]>[1],
    Awaited<ReturnType<InkadeServices["migrationTarget"]["purgePristineSeeds"]>>
  >({
    kind: "migration.purge_pristine_seeds",
    auditAction: "purge_pristine_seeds",
    // Purged seeds delete documents, so peers must re-pull exactly like a document write.
    mutatesSync: true,
    write: (principal, input) =>
      services.migrationTarget.purgePristineSeeds(principal, input),
  });

  router.get("/migration/target-preflight", async (c) => {
    return c.json(await services.migrationTarget.preflight(c.get("principal")));
  });

  router.post(
    "/migration/pristine-seeds/purge",
    zValidate("json", purgePristineSeedsRequestSchema),
    async (c) => {
      const result = await services.commandPipeline.run(
        purgeCommand,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );
}
