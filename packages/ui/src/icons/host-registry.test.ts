import { afterAll, describe, expect, it } from "bun:test";
import { initInkadeI18n } from "@inkade/i18n";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  HOST_BRAND_REGISTRY,
  HostBrandIcon,
  KNOWN_BRAND_HOST_KINDS,
  normalizeHostSlug,
  resolveHostBrand,
} from "./host-registry.tsx";
import { AdePlatformBadge } from "../primitives/domain-badges.tsx";

describe("HOST_BRAND_REGISTRY", () => {
  afterAll(() => {
    initInkadeI18n("zh-CN");
  });

  it("includes http_url, bb_paseo, bb, and paseo in KNOWN_BRAND_HOST_KINDS without drift", () => {
    for (const alias of [
      "claude_code",
      "claude-code",
      "cursor",
      "codex",
      "antigravity",
      "github_copilot",
      "opencode",
      "pi",
      "gemini",
      "mcp",
      "http_url",
      "bb_paseo",
      "bb",
      "paseo",
    ]) {
      expect(KNOWN_BRAND_HOST_KINDS.has(alias)).toBe(true);
      expect(resolveHostBrand(alias)).not.toBeNull();
    }
    expect(resolveHostBrand("any")).toBeNull();
    expect(resolveHostBrand("generic")).toBeNull();
    expect(normalizeHostSlug("  Claude-Code  ")).toBe("claude-code");
    expect(normalizeHostSlug("invalid slug!")).toBe("any");
  });

  it("renders HostBrandIcon for every registered alias and unknown fallback", () => {
    for (const entry of HOST_BRAND_REGISTRY) {
      for (const alias of entry.aliases) {
        const html = renderToStaticMarkup(
          React.createElement(HostBrandIcon, { kind: alias, variant: "mono" }),
        );
        expect(html).toContain("<svg");
      }
    }
    const fallbackHtml = renderToStaticMarkup(
      React.createElement(HostBrandIcon, { kind: "custom_unknown" }),
    );
    expect(fallbackHtml).toContain("<svg");
  });

  it("renders brand logo (not dot) in AdePlatformBadge for bb/paseo/http_url and localizes any/generic", () => {
    for (const kind of ["bb", "paseo", "bb_paseo", "http_url"]) {
      const html = renderToStaticMarkup(React.createElement(AdePlatformBadge, { kind }));
      expect(html).toContain("<svg");
      expect(html).not.toContain("rounded-full");
    }

    initInkadeI18n("zh-CN");
    const anyZhHtml = renderToStaticMarkup(React.createElement(AdePlatformBadge, { kind: "any" }));
    expect(anyZhHtml).toContain("任意宿主");
    expect(anyZhHtml).toContain("rounded-full");

    initInkadeI18n("en-US");
    const anyEnHtml = renderToStaticMarkup(React.createElement(AdePlatformBadge, { kind: "any" }));
    expect(anyEnHtml).toContain("Any Host");
    const genericEnHtml = renderToStaticMarkup(
      React.createElement(AdePlatformBadge, { kind: "generic" }),
    );
    expect(genericEnHtml).toContain("Agent");
  });
});
