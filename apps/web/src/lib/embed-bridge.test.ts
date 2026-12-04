import { describe, expect, test } from "bun:test";
import { resolveParentOriginFromReferrer } from "./embed-bridge.ts";

describe("embed bridge parent origin resolution", () => {
  test("returns the exact http(s) origin of the embedding document", () => {
    expect(resolveParentOriginFromReferrer("https://ide.example/app?tab=1#x")).toBe(
      "https://ide.example",
    );
    expect(resolveParentOriginFromReferrer("http://127.0.0.1:5210/host.html")).toBe(
      "http://127.0.0.1:5210",
    );
  });

  test("never falls back to a wildcard target origin", () => {
    const referrers = [
      "",
      undefined,
      null,
      "null",
      "about:blank",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "not a url",
    ];
    let refusals = 0;
    for (const referrer of referrers) {
      const resolved = resolveParentOriginFromReferrer(referrer);
      expect(resolved).not.toBe("*");
      if (resolved === null) refusals += 1;
    }
    expect(refusals).toBe(referrers.length);
  });
});
