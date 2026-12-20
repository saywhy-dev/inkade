import { describe, expect, it } from "bun:test";
import {
  FILTER_RULE_OPERATORS,
  canonicalFilterRuleSchema,
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  mergeLegacyScalarParams,
  normalizeFilterRules,
} from "./filter-rules.ts";

function encodeBase64UrlRaw(text: string): string {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

describe("canonical filter rules", () => {
  it("exposes supported operators and validates canonical rules", () => {
    expect(FILTER_RULE_OPERATORS.values).toEqual(["is", "is_any_of", "is_not"]);
    const parsed = canonicalFilterRuleSchema.parse({
      dimId: "tag",
      operator: "is_any_of",
      values: ["roadmap", "design"],
    });
    expect(parsed.dimId).toBe("tag");
    expect(parsed.values).toEqual(["roadmap", "design"]);
  });

  it("normalizes rules by trimming, truncating, deduping, stripping empty dimId/values, capping 50 values, and widening multi-value 'is'", () => {
    const manyValues = Array.from({ length: 60 }, (_, idx) => `v_${idx}`);
    const longDim = "d".repeat(80);
    const longVal = "x".repeat(250);

    const normalized = normalizeFilterRules([
      { dimId: "   ", operator: "is", values: ["a"] },
      { dimId: "tag", operator: "is", values: [" alpha ", "beta", "alpha", "  "] },
      { dimId: "kind", operator: "is_not", values: ["", "   "] },
      { dimId: "space", operator: "is", values: ["spc_1", "spc_1"] },
      { dimId: "priority", operator: "is_any_of", values: ["p1", "p2", "p1"] },
      { dimId: `  ${longDim}  `, operator: "is_not", values: [` ${longVal} `] },
      { dimId: "bulk", operator: "is", values: manyValues },
    ]);

    expect(normalized).toEqual([
      { dimId: "tag", operator: "is_any_of", values: ["alpha", "beta"] },
      { dimId: "space", operator: "is", values: ["spc_1"] },
      { dimId: "priority", operator: "is_any_of", values: ["p1", "p2"] },
      { dimId: "d".repeat(64), operator: "is_not", values: ["x".repeat(200)] },
      { dimId: "bulk", operator: "is_any_of", values: manyValues.slice(0, 50) },
    ]);
  });

  it("round-trips Unicode and non-multiple-of-3 byte lengths through URL-safe base64url JSON codec", () => {
    const rules1 = [{ dimId: "a", operator: "is" as const, values: ["1"] }];
    const rules2 = [
      { dimId: "tag", operator: "is_any_of" as const, values: ["工作/设计", "a:b;c,d"] },
      { dimId: "priority", operator: "is_not" as const, values: ["p4"] },
    ];
    for (const rules of [rules1, rules2]) {
      const encoded = encodeFilterRulesToParam(rules);
      expect(encoded.length).toBeGreaterThan(0);
      expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(decodeFilterRulesFromParam(encoded)).toEqual(rules);
    }
    expect(encodeFilterRulesToParam([{ dimId: "tag", operator: "is", values: [] }])).toBe("");
  });

  it("safely returns [] on invalid, corrupted, non-UTF8, non-JSON, non-array, or boundary-oversized encoded payloads", () => {
    expect(decodeFilterRulesFromParam(null)).toEqual([]);
    expect(decodeFilterRulesFromParam(undefined)).toEqual([]);
    expect(decodeFilterRulesFromParam("")).toEqual([]);
    expect(decodeFilterRulesFromParam("   ")).toEqual([]);
    expect(decodeFilterRulesFromParam("not valid base64!@#")).toEqual([]);
    // Malformed UTF-8 byte sequence (0xFF)
    expect(decodeFilterRulesFromParam("_w")).toEqual([]);
    // Valid base64url, invalid JSON
    expect(decodeFilterRulesFromParam(encodeBase64UrlRaw("{invalid"))).toEqual([]);
    // Valid JSON, non-array
    expect(decodeFilterRulesFromParam(encodeBase64UrlRaw('{"not":"an-array"}'))).toEqual([]);
    // Invalid operator
    expect(
      decodeFilterRulesFromParam(
        encodeBase64UrlRaw(JSON.stringify([{ dimId: "tag", operator: "contains", values: ["x"] }])),
      ),
    ).toEqual([]);
    // Oversized exact boundary (16_384 valid chars accepted/decoded vs 16_385 rejected)
    expect(decodeFilterRulesFromParam("a".repeat(16_385))).toEqual([]);
    expect(decodeFilterRulesFromParam("a".repeat(16_384))).toEqual([]);
  });

  it("merges V1 & V2 scalar params without overwriting explicit rules for the same dimId", () => {
    const explicit = [
      { dimId: "tag", operator: "is_not" as const, values: ["archived"] },
      { dimId: "kind", operator: "is_any_of" as const, values: ["article", "clip"] },
      { dimId: "project", operator: "is" as const, values: ["prj_explicit"] },
    ];
    const merged = mergeLegacyScalarParams(explicit, {
      space: null,
      spaceId: "spc_home",
      tag: "should-not-overwrite",
      kind: "outline",
      entityType: "task",
      projectId: "prj_ignored",
      statusId: "wst_in_progress",
      assigneeId: "act_agent_1",
      priority: "p1",
    });

    expect(merged).toEqual([
      { dimId: "tag", operator: "is_not", values: ["archived"] },
      { dimId: "kind", operator: "is_any_of", values: ["article", "clip"] },
      { dimId: "project", operator: "is", values: ["prj_explicit"] },
      { dimId: "space", operator: "is", values: ["spc_home"] },
      { dimId: "entityType", operator: "is", values: ["task"] },
      { dimId: "statusId", operator: "is", values: ["wst_in_progress"] },
      { dimId: "assigneeId", operator: "is", values: ["act_agent_1"] },
      { dimId: "priority", operator: "is", values: ["p1"] },
    ]);

    const trimmedEmpty = mergeLegacyScalarParams([], {
      space: "  spc_trim  ",
      tag: "   ",
      project: "prj_direct",
    });
    expect(trimmedEmpty).toEqual([
      { dimId: "space", operator: "is", values: ["spc_trim"] },
      { dimId: "project", operator: "is", values: ["prj_direct"] },
    ]);
  });
});
