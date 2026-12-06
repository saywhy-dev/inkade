import { describe, expect, it } from "bun:test";
import type { PropertyFieldDefinition } from "@inkade/core";
import { formatDocumentPriorityLabel } from "../document-presenters.ts";

describe("Library table priority SSOT formatter", () => {
  const schemaPriorityField: PropertyFieldDefinition = {
    key: "priority",
    label: "Priority",
    type: "select",
    options: [
      { value: "high", label: "High", color: "rose" },
      { value: "medium", label: "Medium", color: "amber" },
      { value: "low", label: "Low", color: "blue" },
    ],
    showInTable: true,
    showInCard: true,
    requiredByAgent: false,
  };

  it("formats schema-driven priority options using option labels before falling back to scalar values", () => {
    expect(formatDocumentPriorityLabel({ properties: { priority: "high" } }, schemaPriorityField)).toBe("High");
    expect(formatDocumentPriorityLabel({ properties: { priority: "urgent" } }, schemaPriorityField)).toBe("urgent");
    expect(formatDocumentPriorityLabel({ properties: {} }, schemaPriorityField)).toBe("—");
  });

  it("falls back cleanly to built-in P1..P4 badges when no space priority schema exists", () => {
    expect(formatDocumentPriorityLabel({ properties: { priority: "p1" } }, null)).toBe("P1");
    expect(formatDocumentPriorityLabel({ properties: { priority: "p3" } }, undefined)).toBe("P3");
    expect(formatDocumentPriorityLabel({ properties: { priority: "high" } }, null)).toBe("—");
  });
});
