import { describe, expect, test } from "bun:test";
import {
  resolveForwardedBaseUrl,
  resolveForwardedHost,
  resolveForwardedOrigin,
  resolveProxyTrustFromEnv,
  resolveTrustProxyFromEnv,
  sanitizeForwardedHostValue,
  sanitizeForwardedPrefix,
  sanitizeForwardedProtoValue,
} from "./forwarded-origin.ts";

function request(headers: Record<string, string> = {}): Request {
  return new Request("http://127.0.0.1:4317/site/garden/feed.xml", { headers });
}

describe("forwarded origin trust boundary", () => {
  test("trustProxy=false ignores every X-Forwarded-* header", () => {
    const req = request({
      "x-forwarded-host": "attacker.example",
      "x-forwarded-proto": "https",
      "x-forwarded-prefix": "/evil",
      host: "internal.example",
    });
    expect(resolveForwardedOrigin(req, undefined, { trustProxy: false })).toBe(
      "http://127.0.0.1:4317",
    );
    expect(resolveForwardedHost(req, undefined, { trustProxy: false })).toBe("internal.example");
    expect(resolveForwardedBaseUrl(req, "", undefined, { trustProxy: false })).toEqual({
      origin: "http://127.0.0.1:4317",
      prefix: "",
      baseUrl: "http://127.0.0.1:4317",
    });
  });

  test("trustProxy defaults to INKADE_TRUST_PROXY, so an unset flag never trusts headers", () => {
    expect(resolveTrustProxyFromEnv({})).toBe(false);
    expect(resolveTrustProxyFromEnv({ INKADE_TRUST_PROXY: "false" })).toBe(false);
    expect(resolveTrustProxyFromEnv({ INKADE_TRUST_PROXY: "0" })).toBe(false);
    expect(resolveTrustProxyFromEnv({ INKADE_TRUST_PROXY: "yes" })).toBe(false);
    expect(resolveTrustProxyFromEnv({ INKADE_TRUST_PROXY: "true" })).toBe(true);

    const previous = process.env.INKADE_TRUST_PROXY;
    try {
      delete process.env.INKADE_TRUST_PROXY;
      const req = request({ "x-forwarded-host": "attacker.example" });
      expect(resolveForwardedOrigin(req)).toBe("http://127.0.0.1:4317");
    } finally {
      if (previous === undefined) delete process.env.INKADE_TRUST_PROXY;
      else process.env.INKADE_TRUST_PROXY = previous;
    }
  });

  test("documented INKADE_TRUST_PROXY=<hops> enables forwarding trust and selects the hop count", () => {
    expect(resolveProxyTrustFromEnv({ INKADE_TRUST_PROXY: "1" })).toEqual({
      trustProxy: true,
      trustedProxyHops: 1,
    });
    expect(resolveProxyTrustFromEnv({ INKADE_TRUST_PROXY: " 3 " })).toEqual({
      trustProxy: true,
      trustedProxyHops: 3,
    });
    expect(resolveProxyTrustFromEnv({ INKADE_TRUST_PROXY: "true" })).toEqual({
      trustProxy: true,
      trustedProxyHops: 1,
    });
    expect(
      resolveProxyTrustFromEnv({
        INKADE_TRUST_PROXY: "true",
        INKADE_TRUSTED_PROXY_HOPS: "4",
      }),
    ).toEqual({ trustProxy: true, trustedProxyHops: 4 });
    expect(
      resolveProxyTrustFromEnv({
        INKADE_TRUST_PROXY: "2",
        INKADE_TRUSTED_PROXY_HOPS: "4",
      }),
    ).toEqual({ trustProxy: true, trustedProxyHops: 4 });
    expect(resolveProxyTrustFromEnv({ INKADE_TRUST_PROXY: "999" }).trustedProxyHops).toBe(16);
    for (const raw of ["", "0", "false", "-1", "abc", "1.5"]) {
      expect(resolveProxyTrustFromEnv({ INKADE_TRUST_PROXY: raw }).trustProxy).toBe(false);
    }
  });

  test("trustProxy=true honours a syntactically valid forwarded host", () => {
    const req = request({
      "x-forwarded-host": "Docs.Example.com:8443",
      "x-forwarded-proto": "https",
    });
    expect(resolveForwardedOrigin(req, undefined, { trustProxy: true })).toBe(
      "https://docs.example.com:8443",
    );
    expect(resolveForwardedHost(req, undefined, { trustProxy: true })).toBe(
      "docs.example.com:8443",
    );
  });

  test("a poisoned X-Forwarded-Proto can never inject a scheme", () => {
    for (const proto of ["javascript", "data", "file", "https://evil", "HTTP/1.1", ""]) {
      const req = request({
        "x-forwarded-host": "honest.example",
        "x-forwarded-proto": proto,
      });
      const origin = resolveForwardedOrigin(req, undefined, { trustProxy: true });
      expect(origin).toBe("http://honest.example");
      expect(origin).not.toContain("javascript");
    }
    expect(sanitizeForwardedProtoValue("javascript")).toBeUndefined();
    expect(sanitizeForwardedProtoValue("HTTPS")).toBe("https");
    expect(sanitizeForwardedProtoValue("http, https")).toBe("http");
  });

  test("malformed forwarded hosts are rejected instead of throwing or being echoed", () => {
    const hostile = [
      'attacker.example"><script>alert(1)</script><x a="',
      "attacker.example/<script>",
      "user@attacker.example",
      "javascript://attacker.example",
      "attacker.example:99999",
      "attacker.example:not-a-port",
      "attacker .example",
      ".attacker.example",
      "attacker..example",
      "attacker.example/path",
      "[::1]extra",
      `${"a".repeat(64)}.example`,
    ];
    for (const host of hostile) {
      const req = request({ "x-forwarded-host": host });
      const origin = resolveForwardedOrigin(req, undefined, { trustProxy: true });
      expect(origin).toBe("http://127.0.0.1:4317");
      expect(origin).not.toContain("script");
      expect(sanitizeForwardedHostValue(host)).toBeUndefined();
    }
  });

  test("a hostile Host header is rejected for host checks", () => {
    const req = request({ host: 'attacker.example"><script>' });
    expect(resolveForwardedHost(req, undefined, { trustProxy: false })).toBe("127.0.0.1:4317");
  });

  test("valid host shapes are normalised and IPv6 literals survive", () => {
    expect(sanitizeForwardedHostValue("Honest.Example")).toBe("honest.example");
    expect(sanitizeForwardedHostValue("localhost:3000")).toBe("localhost:3000");
    expect(sanitizeForwardedHostValue("_dmarc-mta1.internal")).toBe("_dmarc-mta1.internal");
    expect(sanitizeForwardedHostValue("[::1]:8080")).toBe("[::1]:8080");
    expect(sanitizeForwardedHostValue("[2001:db8::1]")).toBe("[2001:db8::1]");
    expect(sanitizeForwardedHostValue("2001:db8::1")).toBeUndefined();
  });

  test("forwarded prefix stays sanitised and cannot smuggle a scheme", () => {
    expect(sanitizeForwardedPrefix("/inkade")).toBe("/inkade");
    expect(sanitizeForwardedPrefix("/inkade/")).toBe("/inkade");
    expect(sanitizeForwardedPrefix("//evil.example")).toBe("");
    expect(sanitizeForwardedPrefix("/a//b")).toBe("");
    expect(sanitizeForwardedPrefix("/a<script>")).toBe("");
    expect(sanitizeForwardedPrefix("https://evil")).toBe("");

    const req = request({
      "x-forwarded-host": "honest.example",
      "x-forwarded-prefix": "//evil.example",
    });
    expect(resolveForwardedBaseUrl(req, "/inkade", undefined, { trustProxy: true })).toEqual({
      origin: "http://honest.example",
      prefix: "/inkade",
      baseUrl: "http://honest.example/inkade",
    });
  });
});
