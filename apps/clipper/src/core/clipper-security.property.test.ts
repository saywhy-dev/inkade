import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { JSDOM } from "jsdom";
import { isSafeProxyFetchTarget } from "../background/handlers/page-and-pairing.ts";
import { sanitizeReaderHtml } from "../content/reader-sanitizer.ts";

const FC_OPTS = { seed: 42, numRuns: 100 } as const;

const octet = fc.integer({ min: 0, max: 255 });
const hex16 = fc.integer({ min: 0, max: 0xffff }).map((n) => n.toString(16));
const labelArb = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,10}[a-z0-9]$/);
const credArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,10}$/);

const blockedIpv4Arb = fc.oneof(
  fc.tuple(octet, octet, octet).map(([b, c, d]) => `0.${b}.${c}.${d}`),
  fc.tuple(octet, octet, octet).map(([b, c, d]) => `10.${b}.${c}.${d}`),
  fc.tuple(octet, octet, octet).map(([b, c, d]) => `127.${b}.${c}.${d}`),
  fc.tuple(fc.integer({ min: 64, max: 127 }), octet, octet).map(([b, c, d]) => `100.${b}.${c}.${d}`),
  fc.tuple(octet, octet).map(([c, d]) => `169.254.${c}.${d}`),
  fc.tuple(fc.integer({ min: 16, max: 31 }), octet, octet).map(([b, c, d]) => `172.${b}.${c}.${d}`),
  fc.tuple(octet, octet).map(([c, d]) => `192.0.${c}.${d}`),
  fc.tuple(octet, octet).map(([c, d]) => `192.168.${c}.${d}`),
  fc.tuple(fc.constantFrom(18, 19), octet, octet).map(([b, c, d]) => `198.${b}.${c}.${d}`),
  fc
    .tuple(fc.integer({ min: 224, max: 255 }), octet, octet, octet)
    .map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`),
);

const blockedIpv6Arb = fc.oneof(
  fc.constantFrom("::", "::1"),
  // IPv4-mapped IPv6
  blockedIpv4Arb.map((v4) => `::ffff:${v4}`),
  // NAT64 well-known 64:ff9b::/96 & local-use 64:ff9b:1::/48
  blockedIpv4Arb.map((v4) => `64:ff9b::${v4}`),
  fc.tuple(hex16, hex16).map(([h6, h7]) => `64:ff9b:1::${h6}:${h7}`),
  // Discard 100::/64
  fc.tuple(hex16, hex16).map(([h6, h7]) => `100::${h6}:${h7}`),
  // Teredo 2001:0::/32
  fc.tuple(hex16, hex16).map(([h2, h7]) => `2001:0:${h2}::${h7}`),
  // 6to4 embedding blocked IPv4
  blockedIpv4Arb.map((v4) => {
    const [a, b, c, d] = v4.split(".").map(Number) as [number, number, number, number];
    const h1 = ((a << 8) | b).toString(16);
    const h2 = ((c << 8) | d).toString(16);
    return `2002:${h1}:${h2}::1`;
  }),
  // ULA fc00::/7
  fc
    .tuple(fc.integer({ min: 0xfc00, max: 0xfdff }).map((n) => n.toString(16)), hex16)
    .map(([h0, h7]) => `${h0}::${h7}`),
  // Link-local fe80::/10
  fc
    .tuple(fc.integer({ min: 0xfe80, max: 0xfebf }).map((n) => n.toString(16)), hex16)
    .map(([h0, h7]) => `${h0}::${h7}`),
  // Multicast ff00::/8
  fc
    .tuple(fc.integer({ min: 0xff00, max: 0xffff }).map((n) => n.toString(16)), hex16)
    .map(([h0, h7]) => `${h0}::${h7}`),
);

const FORBIDDEN_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "meta",
  "link",
  "base",
  "noscript",
  "svg",
  "math",
]);

const URL_ATTRS = new Set(["href", "src", "srcset", "poster", "formaction", "xlink:href", "action"]);

function isSafeSanitizedUrl(raw: string): boolean {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, "").trim().toLowerCase();
  if (!cleaned || cleaned.startsWith("#")) return true;
  if (cleaned.startsWith("/")) return !cleaned.startsWith("//") && !cleaned.startsWith("/\\");
  if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) return true;
  if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=]+$/i.test(cleaned)) return true;
  return false;
}

describe("@inkade/clipper security boundaries (property-based)", () => {
  test("isSafeProxyFetchTarget returns false for all private/loopback/CGNAT/ULA/Teredo/NAT64/.local/.internal/userinfo URLs", () => {
    const schemeArb = fc.constantFrom("http", "https");
    const blockedUrlArb = fc.oneof(
      fc.tuple(schemeArb, blockedIpv4Arb).map(([s, ip]) => `${s}://${ip}/secret`),
      fc.tuple(schemeArb, blockedIpv6Arb).map(([s, ip]) => `${s}://[${ip}]/secret`),
      fc.constantFrom(
        "http://localhost/",
        "https://localhost./",
        "http://localhost:3000/api",
      ),
      labelArb.map((sub) => `https://${sub}.localhost/a`),
      labelArb.map((sub) => `https://${sub}.local/a`),
      labelArb.map((sub) => `https://${sub}.internal/a`),
      labelArb.map((sub) => `https://${sub}.home.arpa/a`),
      fc.tuple(credArb, labelArb).map(([u, h]) => `https://${u}@${h}.example.com/a`),
      fc.tuple(credArb, labelArb).map(([p, h]) => `https://:${p}@${h}.example.com/a`),
      fc.tuple(credArb, credArb, labelArb).map(([u, p, h]) => `https://${u}:${p}@${h}.example.com/a`),
      fc
        .tuple(fc.constantFrom("javascript", "file", "data", "ftp", "vbscript"), labelArb)
        .map(([s, h]) => `${s}://${h}.example.com/x`),
    );

    fc.assert(
      fc.property(blockedUrlArb, (url) => {
        expect(isSafeProxyFetchTarget(url)).toBe(false);
      }),
      FC_OPTS,
    );

    // Positive control: public domains and public IP literals stay allowed
    fc.assert(
      fc.property(
        fc.oneof(
          labelArb.map((host) => `https://${host}.example.com/article`),
          fc.constantFrom("https://1.1.1.1/a", "https://[2606:4700:4700::1111]/b"),
        ),
        (url) => {
          expect(isSafeProxyFetchTarget(url)).toBe(true);
        },
      ),
      FC_OPTS,
    );
  });

  test("sanitizeReaderHtml strips arbitrary script tags, event handlers, forbidden tags, and dangerous protocols", () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>");
    try {
      const safeTextArb = fc.stringMatching(/^[a-zA-Z0-9 _-]{1,18}$/);
      const eventAttrArb = fc.constantFrom(
        "onclick",
        "onerror",
        "onload",
        "onmouseover",
        "onfocus",
        "ontoggle",
      );
      const badUrlArb = fc.oneof(
        fc.constantFrom(
          "javascript:alert(1)",
          "JaVaScRiPt:alert(2)",
          "\tjavascript:alert(3)",
          "vbscript:msgbox(1)",
          "data:text/html;base64,PHNjcmlwdD4=",
          "data:image/svg+xml;base64,PHN2Zz4=",
          "//evil.example/x",
          "/\\evil.example/y",
          "file:///etc/passwd",
        ),
        fc
          .tuple(fc.constantFrom("javascript", "vbscript", "file", "blob"), safeTextArb)
          .map(([scheme, tail]) => `${scheme}:${tail.replace(/\s+/g, "")}`),
      );

      const hostileNodeArb = fc.oneof(
        safeTextArb.map((t) => `<script>window.__xss="${t}"</script>`),
        fc.tuple(eventAttrArb, safeTextArb).map(([ev, t]) => `<img src="x" ${ev}="alert(1)" alt="${t}">`),
        fc.tuple(badUrlArb, eventAttrArb, safeTextArb).map(
          ([u, ev, t]) => `<a href="${u}" ${ev}="alert(2)" style="color:red">${t}</a>`,
        ),
        fc.tuple(badUrlArb).map(([u]) => `<img srcset="${u} 1x, https://cdn.example.com/ok.png 2x" alt="x">`),
        fc.tuple(badUrlArb).map(([u]) => `<video poster="${u}"></video>`),
        safeTextArb.map((t) => `<iframe srcdoc="<script>alert(1)</script>">${t}</iframe>`),
        safeTextArb.map((t) => `<svg onload="alert(1)"><title>${t}</title></svg>`),
        safeTextArb.map((t) => `<object data="javascript:alert(1)">${t}</object>`),
        safeTextArb.map((t) => `<div srcdoc="<script>1</script>" style="position:fixed"><p>${t}</p></div>`),
        safeTextArb.map((t) => `<p>${t}</p>`),
      );

      fc.assert(
        fc.property(fc.array(hostileNodeArb, { minLength: 1, maxLength: 6 }), (nodes) => {
          const rawHtml = `<article>${nodes.join("")}</article>`;
          const clean = sanitizeReaderHtml(rawHtml, dom.window.document);

          const container = dom.window.document.createElement("div");
          container.innerHTML = clean;

          for (const el of container.querySelectorAll("*")) {
            const tag = el.tagName.toLowerCase();
            expect(FORBIDDEN_TAGS.has(tag)).toBe(false);

            for (const attr of Array.from(el.attributes)) {
              const name = attr.name.toLowerCase();
              expect(name.startsWith("on")).toBe(false);
              expect(name).not.toBe("style");
              expect(name).not.toBe("srcdoc");
              if (URL_ATTRS.has(name)) {
                if (name === "srcset") {
                  for (const entry of attr.value.split(",")) {
                    const part = entry.trim().split(/\s+/, 1)[0] ?? "";
                    expect(isSafeSanitizedUrl(part)).toBe(true);
                  }
                } else {
                  expect(isSafeSanitizedUrl(attr.value)).toBe(true);
                }
              }
            }
          }
        }),
        FC_OPTS,
      );
    } finally {
      dom.window.close();
    }
  });
});
