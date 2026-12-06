import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { parseHTML } from "linkedom";
import { InkadeError } from "@inkade/core";
import { isAllowedCorsOrigin } from "../auth/origin-policy.ts";
import { sanitizeForwardedPrefix } from "../lib/forwarded-origin.ts";
import { isSafeArchiveEntryPath } from "../lib/safe-unzip.ts";
import {
  isPrivateOrReservedIp,
  resolveSafeExternalUrl,
} from "../lib/ssrf-fetch.ts";
import {
  decodeYjsSyncMessage,
  encodeYjsSyncMessage,
} from "../realtime/yjs-sync.ts";
import { renderGardenMarkdownToHtml } from "../lib/garden-export/index.ts";

const FC_OPTS = { seed: 42, numRuns: 100 } as const;
const FC_SLOW_OPTS = { seed: 42, numRuns: 80 } as const;

const octet = fc.integer({ min: 0, max: 255 });
const hex16 = fc
  .integer({ min: 0, max: 0xffff })
  .map((n) => n.toString(16));
const labelArb = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,10}[a-z0-9]$/);
const pathSegmentArb = fc.stringMatching(/^[a-zA-Z0-9._-]{1,12}$/);

const blockedIpv4Arb = fc.oneof(
  // 0.0.0.0/8 unspecified/current
  fc.tuple(octet, octet, octet).map(([b, c, d]) => `0.${b}.${c}.${d}`),
  // 10.0.0.0/8 RFC1918
  fc.tuple(octet, octet, octet).map(([b, c, d]) => `10.${b}.${c}.${d}`),
  // 100.64.0.0/10 CGNAT
  fc
    .tuple(fc.integer({ min: 64, max: 127 }), octet, octet)
    .map(([b, c, d]) => `100.${b}.${c}.${d}`),
  // 127.0.0.0/8 loopback
  fc.tuple(octet, octet, octet).map(([b, c, d]) => `127.${b}.${c}.${d}`),
  // 169.254.0.0/16 link-local & cloud metadata
  fc.tuple(octet, octet).map(([c, d]) => `169.254.${c}.${d}`),
  // 172.16.0.0/12 RFC1918
  fc
    .tuple(fc.integer({ min: 16, max: 31 }), octet, octet)
    .map(([b, c, d]) => `172.${b}.${c}.${d}`),
  // 192.168.0.0/16 RFC1918
  fc.tuple(octet, octet).map(([c, d]) => `192.168.${c}.${d}`),
  // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  fc
    .tuple(fc.integer({ min: 224, max: 255 }), octet, octet, octet)
    .map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`),
);

const publicIpv4Arb = fc.constantFrom(
  "1.1.1.1",
  "8.8.8.8",
  "9.9.9.9",
  "93.184.216.34",
  "151.101.1.69",
);

const blockedIpv6Arb = fc.oneof(
  // Unspecified & loopback
  fc.constantFrom("::", "::1", "0:0:0:0:0:0:0:0", "0:0:0:0:0:0:0:1"),
  // Link-local fe80::/10 (with optional zone id)
  fc
    .tuple(
      fc.integer({ min: 0xfe80, max: 0xfebf }).map((n) => n.toString(16)),
      hex16,
      hex16,
      fc.constantFrom("", "%eth0", "%en0"),
    )
    .map(([h0, h6, h7, zone]) => `${h0}::${h6}:${h7}${zone}`),
  // Unique local fc00::/7
  fc
    .tuple(
      fc.integer({ min: 0xfc00, max: 0xfdff }).map((n) => n.toString(16)),
      hex16,
      hex16,
    )
    .map(([h0, h6, h7]) => `${h0}::${h6}:${h7}`),
  // Multicast ff00::/8
  fc
    .tuple(
      fc.integer({ min: 0xff00, max: 0xffff }).map((n) => n.toString(16)),
      hex16,
    )
    .map(([h0, h7]) => `${h0}::${h7}`),
  // NAT64 well-known 64:ff9b::/96 (even when embedding public IPv4)
  fc
    .oneof(blockedIpv4Arb, publicIpv4Arb)
    .map((v4) => `64:ff9b::${v4}`),
  // NAT64 local-use 64:ff9b:1::/48
  fc.tuple(hex16, hex16).map(([h6, h7]) => `64:ff9b:1::${h6}:${h7}`),
  // 6to4 2002::/16
  fc.tuple(hex16, hex16, hex16).map(([h1, h2, h7]) => `2002:${h1}:${h2}::${h7}`),
  // Teredo 2001:0::/32
  fc.tuple(hex16, hex16).map(([h2, h7]) => `2001:0:${h2}::${h7}`),
  // IPv4-mapped IPv6 embedding blocked IPv4
  blockedIpv4Arb.map((v4) => `::ffff:${v4}`),
);

const SAFE_GARDEN_URL_PATTERN =
  /^(?:https?:|mailto:|tel:|data:image\/(?:png|jpeg|gif|webp)[;,])/i;

function isSafeRenderedGardenUrl(rawValue: string): boolean {
  const normalized = rawValue.replace(/[\u0000-\u0020]+/g, "").trim();
  if (!normalized) return true;
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(normalized);
  if (!schemeMatch) return true;
  return SAFE_GARDEN_URL_PATTERN.test(normalized);
}

describe("server security boundaries (property-based)", () => {
  test("ssrf-fetch: any private/loopback/CGNAT/link-local/NAT64/6to4/Teredo/IPv4-mapped IP fails closed", async () => {
    const blockedIpArb = fc.oneof(blockedIpv4Arb, blockedIpv6Arb);

    await fc.assert(
      fc.asyncProperty(blockedIpArb, async (ip) => {
        expect(isPrivateOrReservedIp(ip)).toBe(true);
        expect(isPrivateOrReservedIp(`[${ip}]`)).toBe(true);

        // Zone-less IP literal URL must reject before DNS is ever queried
        const cleanZone = ip.includes("%") ? ip.slice(0, ip.indexOf("%")) : ip;
        const hostLiteral = cleanZone.includes(":") ? `[${cleanZone}]` : cleanZone;
        let dnsCalled = false;
        let directErr: unknown = null;
        try {
          await resolveSafeExternalUrl(`http://${hostLiteral}/probe`, () => {
            dnsCalled = true;
            return Promise.resolve(["93.184.216.34"]);
          });
        } catch (err) {
          directErr = err;
        }
        expect(directErr).toBeInstanceOf(InkadeError);
        expect((directErr as InkadeError).code).toBe("FORBIDDEN");
        expect(dnsCalled).toBe(false);

        // Public hostname whose DNS resolves to any blocked IP must also fail closed
        let dnsErr: unknown = null;
        try {
          await resolveSafeExternalUrl("https://rebind-check.example/data", () =>
            Promise.resolve([ip]),
          );
        } catch (err) {
          dnsErr = err;
        }
        expect(dnsErr).toBeInstanceOf(InkadeError);
        expect((dnsErr as InkadeError).code).toBe("FORBIDDEN");
      }),
      FC_OPTS,
    );

    // Positive control: public IPv4, public IPv6, and IPv4-mapped public IPv4 remain allowed
    fc.assert(
      fc.property(
        fc.oneof(
          publicIpv4Arb,
          publicIpv4Arb.map((v4) => `::ffff:${v4}`),
          fc.constantFrom("2606:4700:4700::1111", "2001:4860:4860::8888"),
        ),
        (ip) => {
          expect(isPrivateOrReservedIp(ip)).toBe(false);
        },
      ),
      FC_OPTS,
    );
  });

  test("ssrf-fetch: any URL with userinfo, non-http(s) scheme, or internal host fails closed", async () => {
    const schemeArb = fc.constantFrom(
      "ftp",
      "file",
      "javascript",
      "data",
      "gopher",
      "ws",
      "wss",
      "mailto",
      "dict",
    );
    const credTokenArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,10}$/);
    const blockedUrlArb = fc.oneof(
      // Non-http(s) schemes
      fc.tuple(schemeArb, labelArb).map(([s, h]) => `${s}://${h}.example/path`),
      // Embedded username only
      fc.tuple(credTokenArb, labelArb).map(([u, h]) => `https://${u}@${h}.example/path`),
      // Embedded password only
      fc.tuple(credTokenArb, labelArb).map(([p, h]) => `https://:${p}@${h}.example/path`),
      // Embedded username + password
      fc
        .tuple(credTokenArb, credTokenArb, labelArb)
        .map(([u, p, h]) => `https://${u}:${p}@${h}.example/path`),
      // Blocked internal hostnames / suffixes
      fc.oneof(
        fc.constantFrom(
          "http://localhost/x",
          "http://localhost.localdomain/x",
          "http://metadata.google.internal/x",
          "http://metadata.azure.internal/x",
          "http://metadata/x",
          "http://instance-data/x",
          "http://0.0.0.0/x",
        ),
        labelArb.map((sub) => `http://${sub}.localhost/x`),
        labelArb.map((sub) => `http://${sub}.local/x`),
        labelArb.map((sub) => `http://${sub}.internal/x`),
      ),
    );

    await fc.assert(
      fc.asyncProperty(blockedUrlArb, async (url) => {
        let dnsCalled = false;
        let caught: unknown = null;
        try {
          await resolveSafeExternalUrl(url, () => {
            dnsCalled = true;
            return Promise.resolve(["93.184.216.34"]);
          });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(InkadeError);
        expect(["FORBIDDEN", "VALIDATION_ERROR"]).toContain((caught as InkadeError).code);
        expect(dnsCalled).toBe(false);
      }),
      FC_OPTS,
    );
  });

  test("safe-unzip: isSafeArchiveEntryPath rejects traversal, leading slash, drive prefix, backslash, and control chars", () => {
    const safeSegArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,10}$/);
    const ctrlCharArb = fc
      .oneof(fc.integer({ min: 0, max: 0x1f }), fc.constant(0x7f))
      .map((code) => String.fromCharCode(code));
    const driveLetterArb = fc.constantFrom(..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ".split(""));

    const unsafePathArb = fc.oneof(
      // Contains `..` segment anywhere
      fc
        .tuple(
          fc.array(safeSegArb, { maxLength: 3 }),
          fc.array(safeSegArb, { maxLength: 3 }),
          fc.constantFrom("", "/"),
        )
        .map(([pre, post, trail]) => [...pre, "..", ...post].join("/") + trail),
      // Leading slash(es)
      fc
        .tuple(fc.integer({ min: 1, max: 3 }), fc.array(safeSegArb, { minLength: 1, maxLength: 3 }))
        .map(([slashes, segs]) => "/".repeat(slashes) + segs.join("/")),
      // Windows drive prefix
      fc
        .tuple(driveLetterArb, fc.constantFrom("", "/", "\\"), safeSegArb)
        .map(([drive, sep, seg]) => `${drive}:${sep}${seg}`),
      // Backslash anywhere
      fc.tuple(safeSegArb, safeSegArb).map(([a, b]) => `${a}\\${b}`),
      // Control character anywhere inside non-empty path
      fc.tuple(safeSegArb, ctrlCharArb, safeSegArb).map(([a, c, b]) => `${a}${c}${b}`),
      // `.` segment or empty segment
      fc.oneof(
        fc.constantFrom("", "   ", ".", "./a.md", "a/./b.md", "a//b.md"),
        safeSegArb.map((s) => `${s}/./file.md`),
      ),
    );

    fc.assert(
      fc.property(unsafePathArb, (badPath) => {
        expect(isSafeArchiveEntryPath(badPath)).toBe(false);
      }),
      FC_OPTS,
    );

    // Positive control: clean relative paths stay accepted
    fc.assert(
      fc.property(
        fc.array(safeSegArb, { minLength: 1, maxLength: 4 }),
        fc.boolean(),
        (segs, trailingSlash) => {
          const path = segs.join("/") + (trailingSlash ? "/" : "");
          expect(isSafeArchiveEntryPath(path)).toBe(true);
        },
      ),
      FC_OPTS,
    );
  });

  test("app.ts: isAllowedCorsOrigin rejects userinfo, suffix spoofing, unlisted ports, and null", () => {
    const allowlist = [
      "https://app.inkade.example:8443",
      "https://*.trusted.example:4443",
    ] as const;

    const credArb = fc.stringMatching(/^[a-z0-9]{1,8}$/);
    const badPortArb = fc
      .integer({ min: 1, max: 65535 })
      .filter((p) => p !== 8443 && p !== 4443);

    const rejectedOriginArb = fc.oneof(
      // null origin variants
      fc.constantFrom("null", "NULL", "  null  ", "", "   "),
      // Userinfo injection
      fc.tuple(credArb, credArb).map(([u, p]) => `https://${u}:${p}@app.inkade.example:8443`),
      fc.tuple(credArb, labelArb).map(([u, sub]) => `https://${u}@${sub}.trusted.example:4443`),
      // Suffix / prefix domain spoofing
      labelArb.map((prefix) => `https://${prefix}app.inkade.example:8443`),
      labelArb.map((suffix) => `https://app.inkade.example.${suffix}.com:8443`),
      labelArb.map((prefix) => `https://${prefix}trusted.example:4443`),
      fc.constant("https://trusted.example:4443"),
      // Unlisted ports or default port mismatch
      badPortArb.map((port) => `https://app.inkade.example:${port}`),
      fc.tuple(labelArb, badPortArb).map(([sub, port]) => `https://${sub}.trusted.example:${port}`),
      fc.constant("https://app.inkade.example"),
      // Scheme downgrade or trailing path/query
      fc.constantFrom(
        "http://app.inkade.example:8443",
        "https://app.inkade.example:8443/path",
        "https://app.inkade.example:8443?q=1",
        "javascript:alert(1)",
      ),
    );

    fc.assert(
      fc.property(rejectedOriginArb, (origin) => {
        expect(isAllowedCorsOrigin(origin, allowlist)).toBe(false);
      }),
      FC_OPTS,
    );

    // Positive control: exact allowlisted origin and valid wildcard subdomains pass
    fc.assert(
      fc.property(labelArb, (sub) => {
        expect(isAllowedCorsOrigin("https://app.inkade.example:8443", allowlist)).toBe(true);
        expect(isAllowedCorsOrigin(`https://${sub}.trusted.example:4443`, allowlist)).toBe(true);
      }),
      FC_OPTS,
    );
  });

  test("forwarded-origin: sanitizeForwardedPrefix is idempotent and never outputs //, ://, quotes, whitespace, or angle brackets", () => {
    const prefixInputArb = fc.oneof(
      fc.string({ maxLength: 64 }),
      fc
        .array(pathSegmentArb, { minLength: 1, maxLength: 4 })
        .map((segs) => `/${segs.join("/")}`),
      fc
        .tuple(
          fc.constantFrom("", "/", "//", "https://evil.com", " /inkade", "/a\"b", "/a'b", "/a<script>"),
          fc.string({ maxLength: 24 }),
        )
        .map(([pre, tail]) => `${pre}${tail}`),
    );

    fc.assert(
      fc.property(prefixInputArb, (raw) => {
        const once = sanitizeForwardedPrefix(raw);
        const twice = sanitizeForwardedPrefix(once);
        expect(twice).toBe(once);
        expect(once).not.toContain("//");
        expect(once).not.toContain("://");
        expect(once).not.toContain('"');
        expect(once).not.toContain("'");
        expect(once).not.toContain("<");
        expect(once).not.toContain(">");
        expect(/\s/.test(once)).toBe(false);
        if (once.length > 0) {
          expect(once.startsWith("/")).toBe(true);
          expect(once.endsWith("/")).toBe(false);
        }
      }),
      FC_OPTS,
    );
  });

  test("yjs-sync: decodeYjsSyncMessage(encodeYjsSyncMessage(type, payload)) round-trips identically", () => {
    const msgTypeArb = fc.oneof(
      fc.integer({ min: 0, max: 16 }),
      fc.integer({ min: 17, max: 0x0fffffff }),
    );
    const payloadArb = fc.uint8Array({ minLength: 0, maxLength: 512 });

    fc.assert(
      fc.property(msgTypeArb, payloadArb, (msgType, payload) => {
        const encoded = encodeYjsSyncMessage(msgType, payload);
        const decoded = decodeYjsSyncMessage(encoded);
        expect(decoded).not.toBeNull();
        expect(decoded!.msgType).toBe(msgType);
        expect(Buffer.compare(decoded!.payload, payload)).toBe(0);
      }),
      FC_OPTS,
    );
  });

  test("garden-export: adversarial Markdown + inline HTML yields zero dangerous protocols, zero on* handlers, and zero <script> tags", async () => {
    const dangerousUrlArb = fc.oneof(
      fc.constantFrom(
        "javascript:alert(1)",
        "JaVaScRiPt:alert(2)",
        "java\tscript:alert(3)",
        "javascript&#58;alert(4)",
        "javascript&colon;alert(5)",
        "java%0Ascript:alert(6)",
        "vbscript:msgbox(1)",
        "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
        "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
        "file:///etc/passwd",
        "blob:https://evil.example/id",
      ),
      fc
        .tuple(
          fc.constantFrom("javascript", "vbscript", "file", "blob", "ftp", "data"),
          fc.stringMatching(/^[a-z0-9()/_-]{1,16}$/),
        )
        .map(([scheme, body]) => `${scheme}:${body}`),
    );
    const eventAttrArb = fc.constantFrom(
      "onclick",
      "onerror",
      "onload",
      "onmouseover",
      "onfocus",
      "onanimationstart",
    );
    const safeWordArb = fc.stringMatching(/^[a-zA-Z0-9 _-]{1,16}$/);

    const fragmentArb = fc.oneof(
      fc.tuple(safeWordArb, dangerousUrlArb).map(([txt, url]) => `[${txt}](${url})`),
      fc.tuple(safeWordArb, dangerousUrlArb).map(([alt, url]) => `![${alt}](${url})`),
      fc.tuple(safeWordArb, eventAttrArb).map(
        ([txt, ev]) => `<img src="x" ${ev}="alert(1)" alt="${txt}">`,
      ),
      fc.tuple(safeWordArb).map(([txt]) => `<script>alert("${txt}")</script>`),
      fc.tuple(safeWordArb, eventAttrArb, dangerousUrlArb).map(
        ([txt, ev, url]) =>
          `<details open ${ev}="alert(1)"><summary ${ev}="alert(2)">${txt}</summary><a href="${url}">x</a></details>`,
      ),
      fc.tuple(safeWordArb, dangerousUrlArb).map(
        ([txt, url]) => `<a href="${url}" onmouseover="alert(1)">${txt}</a>`,
      ),
      fc.tuple(safeWordArb).map(([txt]) => `<svg onload="alert(1)"><text>${txt}</text></svg>`),
      fc.tuple(safeWordArb).map(([txt]) => `Safe paragraph: ${txt}`),
    );

    await fc.assert(
      fc.asyncProperty(fc.array(fragmentArb, { minLength: 1, maxLength: 6 }), async (fragments) => {
        const md = fragments.join("\n\n");
        const html = await renderGardenMarkdownToHtml(md);

        const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
        expect(document.querySelectorAll("script").length).toBe(0);

        for (const el of document.querySelectorAll("*")) {
          for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            expect(name.startsWith("on")).toBe(false);
            if (name === "href" || name === "src") {
              expect(isSafeRenderedGardenUrl(attr.value)).toBe(true);
            }
          }
        }
      }),
      FC_SLOW_OPTS,
    );
  });
});
