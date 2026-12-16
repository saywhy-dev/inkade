import { describe, expect, test } from "bun:test";
import { resolveMcpToolWritePlan } from "./handlers/tool-command.ts";

describe("manage_object MCP write classification", () => {
  test("read subactions stay outside the write pipeline", () => {
    for (const [tool, action] of [
      ["manage_object_type", "list"],
      ["manage_object_type", "get"],
      ["manage_object", "list"],
      ["manage_object", "get"],
    ] as const) {
      const plan = resolveMcpToolWritePlan(tool, { action }, true);
      expect(plan.throughPipeline).toBe(false);
      expect(plan.mutating).toBe(false);
      expect(plan.mutatesSync).toBe(false);
    }
  });

  test("write subactions go through the pipeline with a sync poke", () => {
    for (const [tool, action] of [
      ["manage_object_type", "create"],
      ["manage_object_type", "update"],
      ["manage_object_type", "delete"],
      ["manage_object", "create"],
      ["manage_object", "update"],
      ["manage_object", "trash"],
      ["manage_object", "restore"],
      ["manage_object", "hard_delete"],
    ] as const) {
      const plan = resolveMcpToolWritePlan(tool, { action }, true);
      expect(plan.throughPipeline).toBe(true);
      expect(plan.mutating).toBe(true);
      expect(plan.mutatesSync).toBe(true);
    }
  });
});
