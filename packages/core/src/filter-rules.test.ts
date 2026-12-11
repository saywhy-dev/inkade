import { describe, expect, it } from "bun:test";
import {
  FILTER_RULE_OPERATORS,
  canonicalFilterRuleSchema,
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  mergeLegacyScalarParams,
  normalizeFilterRules,
} from "./filter-rules.ts";

describe("canonical filter rules", () => {
  it("exposes supported operators and validates canonical rules", () => {
    expect(FILTER_RULE_OPERATORS).toEqual(["is", "is_any_of", "is_not"]);
    const parsed = canonicalFilterRuleSchema.parse({
      dimId: "tag",
      operator: "is_any_of",
      values: ["roadmap", "design"],
    });
    expect(parsed.dimId).toBe("tag");
    expect(parsed.values).toEqual(["roadmap", "design"]);
  });

  it("normalizes rules by deduping values, stripping empties, and widening multi-value 'is'", () => {
    const normalized = normalizeFilterRules([
      { dimId: "tag", operator: "is", values: [" alpha ", "beta", "alpha", "  "] },
      { dimId: "kind", operator: "is_not", values: ["", "   "] },
      { dimId: "space", operator: "is", values: ["spc_1", "spc_1"] },
      { dimId: "priority", operator: "is_any_of", values: ["p1", "p2", "p1"] },
    ]);

    expect(normalized).toEqual([
      { dimId: "tag", operator: "is_any_of", values: ["alpha", "beta"] },
      { dimId: "space", operator: "is", values: ["spc_1"] },
      { dimId: "priority", operator: "is_any_of", values: ["p1", "p2"] },
    ]);
  });

  it("round-trips Unicode and punctuation values through URL-safe base64url JSON codec", () => {
    const rules = [
      { dimId: "tag", operator: "is_any_of" as const, values: ["工作/设计", "a:b;c,d"] },
      { dimId: "priority", operator: "is_not" as const, values: ["p4"] },
    ];
    const encoded = encodeFilterRulesToParam(rules);
    expect(encoded.length).toBeGreaterThan(0);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeFilterRulesFromParam(encoded)).toEqual(rules);
    expect(encodeFilterRulesToParam([{ dimId: "tag", operator: "is", values: [] }])).toBe("");
  });

  it("safely returns [] on invalid, corrupted, non-array, or oversized encoded payloads", () => {
    expect(decodeFilterRulesFromParam(null)).toEqual([]);
    expect(decodeFilterRulesFromParam(undefined)).toEqual([]);
    expect(decodeFilterRulesFromParam("")).toEqual([]);
    expect(decodeFilterRulesFromParam("not valid base64!@#")).toEqual([]);
    expect(decodeFilterRulesFromParam(btoa('{"not":"an-array"}').replace(/=/g, ""))).toEqual([]);
    expect(
      decodeFilterRulesFromParam(
        btoa(JSON.stringify([{ dimId: "tag", operator: "contains", values: ["x"] }])).replace(
          /=/g,
          "",
        ),
      ),
    ).toEqual([]);
    expect(decodeFilterRulesFromParam("a".repeat(20_000))).toEqual([]);
  });

  it("merges legacy scalar params without overwriting explicit rules for the same dimId", () => {
    const explicit = [
      { dimId: "tag", operator: "is_not" as const, values: ["archived"] },
      { dimId: "kind", operator: "is_any_of" as const, values: ["article", "clip"] },
    ];
    const merged = mergeLegacyScalarParams(explicit, {
      space: "spc_home",
      tag: "should-not-overwrite",
      kind: "outline",
      priority: "p1",
    });

    expect(merged).toEqual([
      { dimId: "tag", operator: "is_not", values: ["archived"] },
      { dimId: "kind", operator: "is_any_of", values: ["article", "clip"] },
      { dimId: "space", operator: "is", values: ["spc_home"] },
      { dimId: "priority", operator: "is", values: ["p1"] },
    ]);
  });
});
