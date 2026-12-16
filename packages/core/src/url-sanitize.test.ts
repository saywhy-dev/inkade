import { describe, expect, test } from "bun:test";
import { rehypeSafeUrlAttributes, sanitizeHastUrlAttributes } from "./url.ts";

interface MockHastNode {
  type: "root" | "element" | "text";
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: MockHastNode[];
  value?: string;
}

describe("HAST URL attribute sanitization (sanitizeHastUrlAttributes / rehypeSafeUrlAttributes)", () => {
  test("strips dangerous protocols (including case, entity, percent, and control-char obfuscations) across a[href], img[src], and formaction", () => {
    const dangerousUrls = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "java\nscript:alert(1)",
      "java\tscript:alert(1)",
      "java\u0000script:alert(1)",
      "&#106;avascript:alert(1)",
      "javascript&colon;alert(1)",
      "%6aavascript:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "file:///etc/passwd",
    ];

    for (const badUrl of dangerousUrls) {
      const tree: MockHastNode = {
        type: "root",
        children: [
          {
            type: "element",
            tagName: "a",
            properties: { href: badUrl, title: "keep-me" },
            children: [],
          },
          {
            type: "element",
            tagName: "A",
            properties: { HREF: badUrl },
            children: [],
          },
          {
            type: "element",
            tagName: "img",
            properties: { src: badUrl, alt: "diagram" },
            children: [],
          },
          {
            type: "element",
            tagName: "form",
            properties: { action: badUrl, formaction: badUrl },
            children: [
              {
                type: "element",
                tagName: "button",
                properties: { formAction: badUrl, type: "submit" },
                children: [],
              },
              {
                type: "element",
                tagName: "input",
                properties: { formaction: badUrl, type: "image" },
                children: [],
              },
            ],
          },
          {
            type: "element",
            tagName: "object",
            properties: { data: badUrl },
            children: [],
          },
          {
            type: "element",
            tagName: "use",
            properties: { xlinkHref: badUrl },
            children: [],
          },
        ],
      };

      sanitizeHastUrlAttributes(tree);

      const [anchor, upperAnchor, img, form, obj, useEl] = tree.children!;
      expect(anchor?.properties?.href).toBeUndefined();
      expect(anchor?.properties?.title).toBe("keep-me");
      expect(upperAnchor?.properties?.HREF).toBeUndefined();
      expect(img?.properties?.src).toBeUndefined();
      expect(img?.properties?.alt).toBe("diagram");
      expect(form?.properties?.action).toBeUndefined();
      expect(form?.properties?.formaction).toBeUndefined();
      expect(form?.children?.[0]?.properties?.formAction).toBeUndefined();
      expect(form?.children?.[0]?.properties?.type).toBe("submit");
      expect(form?.children?.[1]?.properties?.formaction).toBeUndefined();
      expect(obj?.properties?.data).toBeUndefined();
      expect(useEl?.properties?.xlinkHref).toBeUndefined();
    }
  });

  test("preserves compliant https:, mailto:, #anchor, relative paths, and raster data images via rehype plugin", () => {
    const tree: MockHastNode = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "a",
          properties: { href: "https://inkade.app/docs" },
        },
        {
          type: "element",
          tagName: "a",
          properties: { href: "mailto:hello@inkade.app" },
        },
        {
          type: "element",
          tagName: "a",
          properties: { href: "#section-2" },
        },
        {
          type: "element",
          tagName: "img",
          properties: { src: "data:image/png;base64,iVBORw0KGgo=" },
        },
        {
          type: "element",
          tagName: "img",
          properties: { src: "./assets/cover.webp" },
        },
        {
          type: "element",
          tagName: "button",
          properties: { formAction: "https://inkade.app/submit" },
        },
        {
          type: "element",
          tagName: "div",
          properties: { href: "javascript:alert(1)" },
          children: [
            {
              type: "element",
              tagName: "iframe",
              properties: { src: "javascript:alert(1)" },
            },
          ],
        },
      ],
    };

    const transformer = rehypeSafeUrlAttributes();
    transformer(tree);

    expect(tree.children?.[0]?.properties?.href).toBe("https://inkade.app/docs");
    expect(tree.children?.[1]?.properties?.href).toBe("mailto:hello@inkade.app");
    expect(tree.children?.[2]?.properties?.href).toBe("#section-2");
    expect(tree.children?.[3]?.properties?.src).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(tree.children?.[4]?.properties?.src).toBe("./assets/cover.webp");
    expect(tree.children?.[5]?.properties?.formAction).toBe("https://inkade.app/submit");
    expect(tree.children?.[6]?.children?.[0]?.properties?.src).toBeUndefined();
  });

  test("handles non-object trees and non-string/empty properties without throwing", () => {
    expect(() => sanitizeHastUrlAttributes(null)).not.toThrow();
    expect(() => sanitizeHastUrlAttributes(undefined)).not.toThrow();
    expect(() => sanitizeHastUrlAttributes("raw")).not.toThrow();

    const tree: MockHastNode = {
      type: "element",
      tagName: "a",
      properties: { href: "", dataCount: 123, rel: ["noopener"] },
    };
    sanitizeHastUrlAttributes(tree);
    expect(tree.properties?.href).toBeUndefined();
    expect(tree.properties?.dataCount).toBe(123);
    expect(tree.properties?.rel).toEqual(["noopener"]);
  });
});
