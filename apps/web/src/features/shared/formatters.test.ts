import { describe, expect, it } from "bun:test";
import {
  formatElapsedDuration,
  formatShortId,
  formatTaskDurationLabel,
} from "./formatters.ts";

const mockT = ((key: string, params?: Record<string, string | number>) => {
  if (key === "tasks.durationHours") return `${params?.hours ?? 0}h`;
  if (key === "tasks.durationMinutes") return `${params?.minutes ?? 0}m`;
  if (key === "agentControl.stepDurationMs") return `${params?.ms ?? 0}ms`;
  if (key === "agentControl.stepDurationSec") return `${params?.sec ?? 0}s`;
  return key;
}) as unknown as Parameters<typeof formatTaskDurationLabel>[1];

describe("shared formatters", () => {
  it("formats task durations in hours on 30-min multiples and minutes otherwise", () => {
    expect(formatTaskDurationLabel(30, mockT)).toBe("30m");
    expect(formatTaskDurationLabel(45, mockT)).toBe("45m");
    expect(formatTaskDurationLabel(60, mockT)).toBe("1h");
    expect(formatTaskDurationLabel(90, mockT)).toBe("1.5h");
  });

  it("formats short IDs to 8 characters consistently", () => {
    expect(formatShortId("bind_123456789")).toBe("bind_123");
    expect(formatShortId("abc")).toBe("abc");
  });

  it("formats elapsed ms cleanly with a single threshold", () => {
    expect(formatElapsedDuration(0, mockT)).toBe("0ms");
    expect(formatElapsedDuration(180, mockT)).toBe("180ms");
    expect(formatElapsedDuration(1400, mockT)).toBe("1.4s");
    expect(formatElapsedDuration(-10, mockT)).toBe("0ms");
  });
});
