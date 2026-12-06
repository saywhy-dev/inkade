import { describe, expect, test } from "bun:test";
import {
  diagnoseTemplateSyntax,
  evaluateTriggerRulePreview,
  parseTemplateTokens,
  parseVariableExpression,
  serializeVariableExpression,
} from "./template-catalog.ts";

describe("@inkade/editor/template catalog & diagnostics", () => {
  test("parses variable, AI prompt, and control tokens accurately", () => {
    const src =
      '# {{title | truncate: 80}}\n{{"Summarize in 3 bullets"}}\n{% if author %}\nBy {{author}}\n{% endif %}';
    const tokens = parseTemplateTokens(src);
    expect(tokens.map((t) => t.kind)).toEqual([
      "variable",
      "prompt",
      "control",
      "variable",
      "control",
    ]);
    expect(tokens[0]?.inner).toBe("title | truncate: 80");
    expect(tokens[1]?.inner).toBe('"Summarize in 3 bullets"');
    expect(tokens[2]?.inner).toBe("if author");
  });

  test("round-trips variable filter pipelines while respecting pipes inside quotes", () => {
    const parsed = parseVariableExpression('title | replace: "a|b", "c" | truncate: 60 | trim');
    expect(parsed.root).toBe("title");
    expect(parsed.filters).toEqual([
      { name: "replace", args: '"a|b", "c"' },
      { name: "truncate", args: "60" },
      { name: "trim", args: "" },
    ]);
    expect(serializeVariableExpression(parsed)).toBe(
      '{{title | replace: "a|b", "c" | truncate: 60 | trim}}',
    );
  });

  test("diagnoses unclosed delimiters, unbalanced blocks, and unknown filters", () => {
    expect(diagnoseTemplateSyntax("{{title | trim}}")).toEqual([]);
    const issues = diagnoseTemplateSyntax("{{title | made_up_filter}} {% if author %} {{oops");
    expect(issues.map((i) => i.code)).toContain("unknown-filter");
    expect(issues.map((i) => i.code)).toContain("unbalanced-block");
    expect(issues.map((i) => i.code)).toContain("unclosed-mustache");
  });

  test("validates trigger rules and matches active URLs", () => {
    expect(
      evaluateTriggerRulePreview("url-prefix", "https://github.com/", "https://github.com/saywhy-dev/inkade"),
    ).toMatchObject({ valid: true, matched: true });
    expect(
      evaluateTriggerRulePreview("glob", "https://*.zhihu.com/question/*", "https://www.zhihu.com/question/123"),
    ).toMatchObject({ valid: true, matched: true });
    expect(evaluateTriggerRulePreview("regex", "[unclosed", "https://example.com")).toMatchObject({
      valid: false,
      matched: false,
    });
  });
});
