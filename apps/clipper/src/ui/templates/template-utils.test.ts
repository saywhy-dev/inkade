import { describe, expect, test } from "bun:test";
import { initInkadeI18n, t } from "@inkade/i18n";
import { createTemplateEditorSchema } from "./template-utils.ts";

const VALID_TEMPLATE_FORM = {
  name: "Liquid guard",
  description: "",
  enabled: true,
  priority: 0,
  triggers: [],
  behavior: "create" as const,
  targetSpaceId: "",
  mirrorImages: true,
  saveHtmlSnapshot: true,
  titleTemplate: "{{title}}",
  tagsTemplate: "",
  contentTemplate: "{{content}}",
  propertiesJson: "[]",
  appendToDaily: false,
  dailyLineTemplate: "",
};

describe("@inkade/clipper template editor Liquid validation", () => {
  test("S11-F02: saving a template with broken Liquid syntax is rejected before it can wedge a clip", () => {
    initInkadeI18n("en-US");
    const schema = createTemplateEditorSchema(t);

    expect(schema.safeParse(VALID_TEMPLATE_FORM).success).toBe(true);

    const broken = schema.safeParse({
      ...VALID_TEMPLATE_FORM,
      contentTemplate: "{% if author %}hello",
    });
    expect(broken.success).toBe(false);
    const messages = broken.success ? [] : broken.error.issues.map((issue) => issue.message);
    expect(messages).toHaveLength(1);
    // Either the plain or the line/column variant of the localized syntax error.
    expect(messages[0]).toContain("Template syntax error");

    const brokenTitle = schema.safeParse({
      ...VALID_TEMPLATE_FORM,
      titleTemplate: "hello {{ title",
    });
    expect(brokenTitle.success).toBe(false);
    initInkadeI18n("zh-CN");
  });
});
