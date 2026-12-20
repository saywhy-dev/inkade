import { describe, expect, it } from "bun:test";
import {
  BRIEFING_PRESET_IDS,
  BRIEFING_PRESET_TEMPLATES,
  briefingPresetIdSchema,
} from "./briefing.ts";

describe("briefing presets", () => {
  it("exposes exactly three valid one-click presets with matching templates", () => {
    expect(BRIEFING_PRESET_IDS.values).toEqual([
      "morning_clips_rss",
      "daily_tasks_focus",
      "weekly_review",
    ]);
    expect(BRIEFING_PRESET_TEMPLATES.map((preset) => preset.id)).toEqual([...BRIEFING_PRESET_IDS.values]);
    for (const id of BRIEFING_PRESET_IDS.values) {
      expect(briefingPresetIdSchema.safeParse(id).success).toBe(true);
    }
  });

  it("keeps every preset on the fail-closed built-in path with a valid schedule", () => {
    for (const preset of BRIEFING_PRESET_TEMPLATES) {
      expect(preset.executionPath).toBe("builtin_rag");
      expect(preset.cronExpr.split(/\s+/)).toHaveLength(5);
      expect(preset.promptTemplate.length).toBeGreaterThan(20);
    }
  });
});
