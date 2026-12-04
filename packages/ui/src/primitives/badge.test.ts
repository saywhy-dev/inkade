import { describe, expect, it } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Badge } from "./index.ts";

describe("badge", () => {
  it("keeps the sm/default/lg height ramp on the Control UI badge contract", () => {
    const smHtml = renderToStaticMarkup(React.createElement(Badge, { size: "sm" }, "Admin"));
    const defaultHtml = renderToStaticMarkup(React.createElement(Badge, null, "Workspace"));
    const lgHtml = renderToStaticMarkup(React.createElement(Badge, { size: "lg" }, "Featured"));

    for (const html of [smHtml, defaultHtml, lgHtml]) {
      expect(html).toContain('data-control-ui="badge"');
      expect(html).toContain('data-control-family="badge"');
    }

    expect(smHtml).toContain('data-size="sm"');
    expect(smHtml).toContain("h-4.5");
    expect(defaultHtml).toContain('data-size="md"');
    expect(defaultHtml).toContain("h-5");
    expect(lgHtml).toContain("h-5.5");
  });

  it("maps semantic variants to Control UI color + variant axes", () => {
    const colorOf = (props: Record<string, unknown>): string =>
      /data-color="([a-z]+)"/.exec(renderToStaticMarkup(React.createElement(Badge, props, "x")))?.[1] ??
      "";

    expect(colorOf({ variant: "default" })).toBe("primary");
    expect(colorOf({ variant: "secondary" })).toBe("neutral");
    expect(colorOf({ variant: "info" })).toBe("blue");
    expect(colorOf({ variant: "success" })).toBe("green");
    expect(colorOf({ variant: "warning" })).toBe("yellow");
    expect(colorOf({ variant: "error" })).toBe("red");
    expect(colorOf({ variant: "destructive" })).toBe("red");

    const outlineHtml = renderToStaticMarkup(
      React.createElement(Badge, { variant: "outline" }, "Tag"),
    );
    expect(outlineHtml).toContain('data-variant="outline"');
    expect(outlineHtml).toContain('data-color="neutral"');
  });

  it("supports an explicit color and a render target", () => {
    const linkHtml = renderToStaticMarkup(
      React.createElement(Badge, { color: "purple", render: React.createElement("a", { href: "#" }) }, "x"),
    );
    expect(linkHtml).toContain('data-color="purple"');
    expect(linkHtml).toContain('href="#"');
  });
});
