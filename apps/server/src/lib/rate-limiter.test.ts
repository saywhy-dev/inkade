import { describe, expect, test } from "bun:test";
import {
  recordRequestPeerIp,
  resolveRateLimitClientKey,
} from "./rate-limiter.ts";

describe("rate limit client key resolution", () => {
  test("untrusted proxies cannot split a bucket with forged forwarded headers", () => {
    const req = new Request("http://localhost/api/auth/sign-in/email", {
      headers: {
        "x-forwarded-for": "203.0.113.1, 198.51.100.1",
        "x-real-ip": "198.51.100.2",
      },
    });
    expect(resolveRateLimitClientKey(req)).toBe("anonymous");
    expect(resolveRateLimitClientKey(req, "anon", false)).toBe("anon");
  });

  test("trusted proxies bucket by the first forwarded client IP", () => {
    const req = new Request("http://localhost/api/auth/sign-in/email", {
      headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1", "x-real-ip": "198.51.100.9" },
    });
    expect(resolveRateLimitClientKey(req, "anonymous", true)).toBe("203.0.113.7");
    const realIpOnly = new Request("http://localhost/api/auth/sign-in/email", {
      headers: { "x-real-ip": "198.51.100.9" },
    });
    expect(resolveRateLimitClientKey(realIpOnly, "anonymous", true)).toBe("198.51.100.9");
  });

  test("the real socket peer IP is preferred over the shared fallback", () => {
    const req = new Request("http://localhost/api/auth/sign-in/email", {
      headers: { "x-forwarded-for": "203.0.113.42" },
    });
    recordRequestPeerIp(req, "127.0.0.1");
    expect(resolveRateLimitClientKey(req)).toBe("peer:127.0.0.1");
    expect(resolveRateLimitClientKey(req, "anonymous", true)).toBe("203.0.113.42");
  });
});
