import { describe, expect, test } from "bun:test";
import {
  DEFAULT_TRUSTED_PROXY_HOPS,
  recordRequestPeerIp,
  resolveRateLimitClientKey,
  resolveTrustedProxyHops,
  selectForwardedClientIp,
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

  test("trusted proxies bucket by the address our own proxy appended, not the client-supplied prefix", () => {
    // Append-mode proxies keep the client-supplied left-most entry untouched.
    const req = new Request("http://localhost/api/auth/sign-in/email", {
      headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1", "x-real-ip": "198.51.100.9" },
    });
    expect(resolveRateLimitClientKey(req, "anonymous", true)).toBe("10.0.0.1");
    const realIpOnly = new Request("http://localhost/api/auth/sign-in/email", {
      headers: { "x-real-ip": "198.51.100.9" },
    });
    expect(resolveRateLimitClientKey(realIpOnly, "anonymous", true)).toBe("198.51.100.9");
  });

  test("rotating the client-controlled XFF prefix never mints a fresh bucket", () => {
    const keys = new Set<string>();
    for (let i = 1; i <= 12; i += 1) {
      const req = new Request("http://localhost/api/auth/sign-in/email", {
        headers: { "x-forwarded-for": `198.51.100.${i}, 203.0.113.200` },
      });
      recordRequestPeerIp(req, "10.9.9.9");
      keys.add(resolveRateLimitClientKey(req, "anonymous", true));
    }
    expect([...keys]).toEqual(["203.0.113.200"]);
  });

  test("a multi-hop chain selects the hop count from the right", () => {
    expect(selectForwardedClientIp("1.1.1.1, 2.2.2.2, 3.3.3.3", 1)).toBe("3.3.3.3");
    expect(selectForwardedClientIp("1.1.1.1, 2.2.2.2, 3.3.3.3", 2)).toBe("2.2.2.2");
    expect(selectForwardedClientIp("1.1.1.1, 2.2.2.2, 3.3.3.3", 3)).toBe("1.1.1.1");
    // A hop count deeper than the chain saturates at the oldest entry instead of throwing.
    expect(selectForwardedClientIp("1.1.1.1, 2.2.2.2", 9)).toBe("1.1.1.1");
    expect(selectForwardedClientIp("", 1)).toBeUndefined();
    expect(selectForwardedClientIp("not-an-ip", 1)).toBeUndefined();
  });

  test("hop count honours INKADE_TRUSTED_PROXY_HOPS with a clamped default", () => {
    expect(resolveTrustedProxyHops({})).toBe(DEFAULT_TRUSTED_PROXY_HOPS);
    expect(DEFAULT_TRUSTED_PROXY_HOPS).toBe(1);
    expect(resolveTrustedProxyHops({ INKADE_TRUSTED_PROXY_HOPS: "2" })).toBe(2);
    expect(resolveTrustedProxyHops({ INKADE_TRUSTED_PROXY_HOPS: "0" })).toBe(
      DEFAULT_TRUSTED_PROXY_HOPS,
    );
    expect(resolveTrustedProxyHops({ INKADE_TRUSTED_PROXY_HOPS: "-3" })).toBe(
      DEFAULT_TRUSTED_PROXY_HOPS,
    );
    expect(resolveTrustedProxyHops({ INKADE_TRUSTED_PROXY_HOPS: "999" })).toBe(16);
    expect(resolveTrustedProxyHops({ INKADE_TRUSTED_PROXY_HOPS: "abc" })).toBe(
      DEFAULT_TRUSTED_PROXY_HOPS,
    );
  });

  test("hop count follows the documented INKADE_TRUST_PROXY=<hops> value", () => {
    expect(resolveTrustedProxyHops({ INKADE_TRUST_PROXY: "3" })).toBe(3);
    expect(resolveTrustedProxyHops({ INKADE_TRUST_PROXY: "true" })).toBe(1);
    expect(resolveTrustedProxyHops({ INKADE_TRUST_PROXY: "false" })).toBe(1);
    expect(
      resolveTrustedProxyHops({
        INKADE_TRUST_PROXY: "3",
        INKADE_TRUSTED_PROXY_HOPS: "2",
      }),
    ).toBe(2);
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
