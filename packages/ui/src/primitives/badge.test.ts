import { describe, expect, it } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Badge, badgeVariants } from "./badge.tsx";

describe("badge", () => {
  it("uses unified rounded-sm radius and smooth height steps across sm, default, and lg", () => {
    const smHtml = renderToStaticMarkup(
      React.createElement(Badge, { size: "sm" }, "Admin"),
    );
    const defaultHtml = renderToStaticMarkup(
      React.createElement(Badge, null, "Workspace"),
    );
    const lgHtml = renderToStaticMarkup(
      React.createElement(Badge, { size: "lg" }, "Featured"),
    );

    expect(smHtml).toContain("rounded-sm");
    expect(smHtml).toContain("h-4.5");
    expect(smHtml).toContain("px-1.5");
    expect(smHtml).toContain("text-[11px]");

    expect(defaultHtml).toContain("rounded-sm");
    expect(defaultHtml).toContain("h-5");
    expect(defaultHtml).toContain("px-1.5");
    expect(defaultHtml).toContain("text-[11px]");

    expect(lgHtml).toContain("rounded-sm");
    expect(lgHtml).toContain("h-5.5");
    expect(lgHtml).toContain("px-2");
    expect(lgHtml).toContain("text-xs");
  });

  it("renders borderless static status variants and keeps outline bordered only by opt-in", () => {
    const borderlessVariants = [
      "default",
      "secondary",
      "info",
      "success",
      "warning",
      "error",
      "destructive",
    ] as const;

    for (const variant of borderlessVariants) {
      const classes = badgeVariants({ variant });
      expect(classes).toContain("border-transparent");
      expect(classes).toContain("rounded-sm");
      expect(classes).not.toContain("ring-offset-1");
      expect(classes).not.toContain("ring-2");
    }

    expect(badgeVariants({ variant: "outline" })).toContain("border-input");
    expect(badgeVariants({ variant: "info" })).not.toBe(
      badgeVariants({ variant: "warning" }),
    );
  });
});
