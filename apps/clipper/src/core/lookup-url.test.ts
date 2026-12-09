import { describe, expect, test } from "bun:test";
import { isSensitiveQueryParam, stripSensitiveUrlQuery } from "./lookup-url.ts";

describe("@inkade/clipper clip lookup URL redaction", () => {
  test("S11-F03: strips fragments and sensitive query params before a background lookup", () => {
    const raw =
      "https://example.com/reset?token=SECRET&Code=oauth_code&state=xyz&page=2&apikey=abc#access_token=frag";
    const sanitized = stripSensitiveUrlQuery(raw);
    const parsed = new URL(sanitized);
    expect(parsed.hash).toBe("");
    expect(parsed.searchParams.get("token")).toBeNull();
    expect(parsed.searchParams.get("Code")).toBeNull();
    expect(parsed.searchParams.get("state")).toBeNull();
    expect(parsed.searchParams.get("apikey")).toBeNull();
    // Non-sensitive query state survives so the clip lookup still matches the page.
    expect(parsed.searchParams.get("page")).toBe("2");
    expect(parsed.pathname).toBe("/reset");
    expect(sanitized).not.toContain("SECRET");
    expect(sanitized).not.toContain("oauth_code");
  });

  test("keeps ordinary clip URLs untouched and rejects non-fetchable schemes", () => {
    expect(stripSensitiveUrlQuery("https://example.com/post")).toBe("https://example.com/post");
    expect(stripSensitiveUrlQuery("https://example.com/post?ref=hn#section-2")).toBe(
      "https://example.com/post?ref=hn",
    );
    expect(stripSensitiveUrlQuery("chrome://extensions")).toBe("");
    expect(stripSensitiveUrlQuery("javascript:alert(1)")).toBe("");
    expect(stripSensitiveUrlQuery("not a url")).toBe("");
  });

  test("matches sensitive names case-insensitively", () => {
    for (const name of ["token", "TOKEN", "Access_Token", "sig", "SIGNATURE", "reset_token"]) {
      expect(isSensitiveQueryParam(name)).toBe(true);
    }
    for (const name of ["page", "ref", "utm_source", "q"]) {
      expect(isSensitiveQueryParam(name)).toBe(false);
    }
  });
});
