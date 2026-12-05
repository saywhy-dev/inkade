import { describe, expect, it } from "bun:test";
import { buildPublicShareUrl } from "./public-urls.ts";

describe("buildPublicShareUrl SSOT", () => {
  it("builds human-facing /share/<token> reader URLs and never points to JSON API routes", () => {
    expect(buildPublicShareUrl("https://notes.example.com/", "tok_abc/123")).toBe(
      "https://notes.example.com/share/tok_abc%2F123",
    );
    expect(buildPublicShareUrl("http://127.0.0.1:3456", "tok_xyz")).toBe(
      "http://127.0.0.1:3456/share/tok_xyz",
    );
    expect(buildPublicShareUrl("", "tok_xyz")).toBe("/share/tok_xyz");
    expect(buildPublicShareUrl("http://127.0.0.1:3456", "tok_xyz")).not.toContain("/api/v1/public/shares/");
  });
});
