import type { Hono } from "hono";
import { purgePristineSeedsRequestSchema } from "@inkade/core";
import {
  GET_MIGRATION_TARGET_PREFLIGHT_ENDPOINT,
  POST_MIGRATION_PURGE_PRISTINE_SEEDS_ENDPOINT,
} from "@inkade/core/contracts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
} from "../contract-route.ts";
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

  router.get(v1Subpath(GET_MIGRATION_TARGET_PREFLIGHT_ENDPOINT), async (c) => {
    const preflight = await services.migrationTarget.preflight(c.get("principal"));
    return contractJson(c, GET_MIGRATION_TARGET_PREFLIGHT_ENDPOINT, preflight);
  });

  router.post(
    v1Subpath(POST_MIGRATION_PURGE_PRISTINE_SEEDS_ENDPOINT),
    validateContractJson(POST_MIGRATION_PURGE_PRISTINE_SEEDS_ENDPOINT, purgePristineSeedsRequestSchema),
    async (c) => {
      const result = await services.commandPipeline.run(
        purgeCommand,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_MIGRATION_PURGE_PRISTINE_SEEDS_ENDPOINT, result);
    },
  );
}
