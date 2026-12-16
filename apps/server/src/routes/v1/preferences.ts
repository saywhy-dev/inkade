import type { Hono } from "hono";
import { userPreferencesPatchSchema } from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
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
    write: (principal, input, execCtx) =>
      services.preferences.updatePreferences(principal, input, execCtx),
  });

  router.get("/preferences", async (c) => {
    const record = await services.preferences.getPreferences(c.get("principal"));
    return c.json(record);
  });

  router.patch("/preferences", zValidate("json", userPreferencesPatchSchema), async (c) => {
    const record = await services.commandPipeline.run(
      updateCommand,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(record);
  });
}
