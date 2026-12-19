import type { Hono } from "hono";
import { userPreferencesPatchSchema } from "@inkade/core";
import {
  GET_PREFERENCES_ENDPOINT,
  PATCH_PREFERENCES_ENDPOINT,
} from "@inkade/core/contracts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

export function registerPreferencesRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const updateCommand = restWriteCommand<
    Parameters<InkadeServices["preferences"]["updatePreferences"]>[1],
    Awaited<ReturnType<InkadeServices["preferences"]["updatePreferences"]>>
  >({
    kind: "preferences.update",
    auditAction: "update_preferences",
    mutatesSync: true,
    write: (principal, input, execCtx) =>
      services.preferences.updatePreferences(principal, input, execCtx),
  });

  router.get(v1Subpath(GET_PREFERENCES_ENDPOINT), async (c) => {
    const record = await services.preferences.getPreferences(c.get("principal"));
    return contractJson(c, GET_PREFERENCES_ENDPOINT, record);
  });

  router.patch(
    v1Subpath(PATCH_PREFERENCES_ENDPOINT),
    validateContractJson(PATCH_PREFERENCES_ENDPOINT, userPreferencesPatchSchema),
    async (c) => {
      const record = await services.commandPipeline.run(
        updateCommand,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, PATCH_PREFERENCES_ENDPOINT, record);
    },
  );
}
