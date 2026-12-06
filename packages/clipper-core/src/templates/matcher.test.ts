import { describe, expect, test } from "bun:test";
import { clipperTemplateSchema } from "@inkade/core";
import { matchTemplateForPage } from "./matcher.ts";

describe("@inkade/clipper-core templates/matcher", () => {
  test("returns null when no templates are enabled", () => {
    const disabled = clipperTemplateSchema.parse({
      id: "tpl_off",
      name: "Disabled",
      enabled: false,
      triggers: [{ type: "url-prefix", pattern: "https://example.com" }],
    });
    expect(matchTemplateForPage([disabled], { url: "https://example.com" })).toEqual({
      template: null,
      autoMatched: false,
    });
  });

  test("scores regex > schema-type > glob > url specificity within equal priority, while higher priority wins", () => {
    const urlTpl = clipperTemplateSchema.parse({
      id: "tpl_url",
      name: "URL Prefix",
      priority: 10,
      triggers: [{ type: "url-prefix", pattern: "https://news.example.com/" }],
    });
    const globTpl = clipperTemplateSchema.parse({
      id: "tpl_glob",
      name: "Glob",
      priority: 10,
      triggers: [{ type: "glob", pattern: "https://news.example.com/*" }],
    });
    const schemaTpl = clipperTemplateSchema.parse({
      id: "tpl_schema",
      name: "Schema",
      priority: 10,
      triggers: [{ type: "schema-type", pattern: "NewsArticle" }],
    });
    const regexTpl = clipperTemplateSchema.parse({
      id: "tpl_regex",
      name: "Regex",
      priority: 10,
      triggers: [{ type: "regex", pattern: "^https://news\\.example\\.com/posts/\\d+$" }],
    });

    expect(
      matchTemplateForPage([urlTpl, globTpl, schemaTpl, regexTpl], {
        url: "https://news.example.com/posts/42",
        schemaTypes: ["NewsArticle"],
      }).template?.id,
    ).toBe("tpl_regex");

    expect(
      matchTemplateForPage([urlTpl, globTpl, schemaTpl], {
        url: "https://news.example.com/posts/42",
        schemaTypes: ["NewsArticle"],
      }).template?.id,
    ).toBe("tpl_schema");

    const higherPriorityUrl = clipperTemplateSchema.parse({
      ...urlTpl,
      id: "tpl_priority_win",
      priority: 11,
    });
    expect(
      matchTemplateForPage([regexTpl, higherPriorityUrl], {
        url: "https://news.example.com/posts/42",
      }).template?.id,
    ).toBe("tpl_priority_win");
  });

  test("falls back to first trigger-less template before highest-priority triggered template", () => {
    const triggered = clipperTemplateSchema.parse({
      id: "tpl_trig",
      name: "Triggered",
      priority: 100,
      triggers: [{ type: "url-prefix", pattern: "https://other.example.com" }],
    });
    const triggerless = clipperTemplateSchema.parse({
      id: "tpl_default",
      name: "Default",
      priority: 1,
      triggers: [],
    });

    expect(matchTemplateForPage([triggered, triggerless], { url: "https://unmatched.dev" })).toEqual({
      template: triggerless,
      autoMatched: false,
    });
    expect(matchTemplateForPage([triggered], { url: "https://unmatched.dev" })).toEqual({
      template: triggered,
      autoMatched: false,
    });
  });
});
