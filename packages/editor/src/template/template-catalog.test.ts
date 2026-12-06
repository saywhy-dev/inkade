import { Schema } from "@tiptap/pm/model";
import { describe, expect, test } from "bun:test";
import { unescapeTemplateMustaches } from "../markdown/code-mask.ts";
import { lineDocToText, textToLineDoc } from "./LiquidTemplateEditor.tsx";
import {
  diagnoseTemplateSyntax,
  evaluateTriggerRulePreview,
  parseTemplateTokens,
  parseVariableExpression,
  serializeVariableExpression,
} from "./template-catalog.ts";

const PLAIN_LINE_SCHEMA = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*" },
    text: {},
  },
});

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

  test("round-trips multi-line Liquid + Markdown templates losslessly through plain-line ProseMirror doc", () => {
    const sample = [
      "{% if description %}",
      '{{description | callout:"NOTE"}}',
      "{% endif %}",
      "",
      "## Key Excerpts",
      "> {{author}} · {{published | date:\"YYYY-MM-DD\"}}",
      "",
      "{{content}}",
      "{% if highlights %}",
      "### Highlights",
      "{{highlights}}",
      "{% endif %}",
    ].join("\n");

    const json = textToLineDoc(sample, false);
    const pmDoc = PLAIN_LINE_SCHEMA.nodeFromJSON(json);
    expect(lineDocToText(pmDoc, false)).toBe(sample);

    const singleLine = textToLineDoc("{{title}}\n{{author}}", true);
    const singlePmDoc = PLAIN_LINE_SCHEMA.nodeFromJSON(singleLine);
    expect(lineDocToText(singlePmDoc, true)).toBe("{{title}} {{author}}");
  });

  test("unescapes Liquid variable and control delimiters after markdown serialization", () => {
    expect(unescapeTemplateMustaches('\\{\\{description | callout:"NOTE"\\}\\}')).toBe(
      '{{description | callout:"NOTE"}}',
    );
    expect(unescapeTemplateMustaches("\\{\\% if highlights \\%\\}")).toBe("{% if highlights %}");
  });
});
