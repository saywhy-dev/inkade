import { describe, expect, test } from "bun:test";
import vm from "node:vm";
import fc from "fast-check";
import {
  buildMobileEditorBootstrapScript,
  classifyWebViewNavigation,
  resolveShellRouteUrl,
} from "./web-shell-bridge.ts";

const FC_OPTS = { seed: 42, numRuns: 100 } as const;

const baseUrlArb = fc.constantFrom(
  "https://inkade.example.com",
  "https://inkade.example.com/",
  "http://127.0.0.1:4173",
  "https://notes.example.org:8443///",
);

describe("@inkade/mobile web-shell-bridge (property-based)", () => {
  test("resolveShellRouteUrl never escapes baseUrl origin for arbitrary or adversarial paths", () => {
    const pathArb = fc.oneof(
      fc.string({ maxLength: 80 }),
      fc.constantFrom(
        null,
        undefined,
        "",
        "   ",
        "//evil.example/phish",
        "https://evil.example/steal",
        "http://evil.example/steal",
        "javascript:alert(1)",
        "/\\evil.example/backslash",
        "/daily\r\nX-Injected: 1",
        "/docs/doc_1?tab=preview#top",
        "/../../etc/passwd",
        "/@evil.example/foo",
      ),
      fc.stringMatching(/^\/[a-zA-Z0-9/_?&=#.-]{0,40}$/),
    );

    fc.assert(
      fc.property(baseUrlArb, pathArb, (baseUrl, candidatePath) => {
        const resolved = resolveShellRouteUrl(baseUrl, candidatePath);
        const expectedOrigin = new URL(baseUrl).origin;
        const parsed = new URL(resolved);

        expect(parsed.origin).toBe(expectedOrigin);
        expect(/[\r\n]/.test(resolved)).toBe(false);
      }),
      FC_OPTS,
    );
  });

  test("classifyWebViewNavigation always blocks dangerous protocols and malformed URLs", () => {
    const dangerousProtocolArb = fc.constantFrom(
      "javascript",
      "JaVaScRiPt",
      "data",
      "DATA",
      "file",
      "FILE",
      "vbscript",
      "VbScRiPt",
      "blob",
      "BLOB",
    );
    const payloadArb = fc.stringMatching(/^[a-zA-Z0-9(),;:/._-]{0,30}$/);
    const padArb = fc.constantFrom("", " ", "\t", "  ");

    const blockedNavArb = fc.oneof(
      fc
        .tuple(padArb, dangerousProtocolArb, payloadArb, padArb)
        .map(([l, proto, body, r]) => `${l}${proto}:${body}${r}`),
      fc.constantFrom("", "   ", "not-a-url", "about:srcdoc", "about:config", "://broken"),
    );

    fc.assert(
      fc.property(blockedNavArb, baseUrlArb, (reqUrl, baseUrl) => {
        expect(classifyWebViewNavigation(reqUrl, baseUrl)).toBe("block");
      }),
      FC_OPTS,
    );

    // Positive controls: same-origin stays in WebView, external http(s) opens externally
    const slugArb = fc.stringMatching(/^[a-z0-9_-]{1,12}$/);
    fc.assert(
      fc.property(baseUrlArb, slugArb, (baseUrl, slug) => {
        const cleanBase = baseUrl.replace(/\/+$/, "");
        expect(classifyWebViewNavigation(`${cleanBase}/docs/${slug}`, baseUrl)).toBe(
          "allow_in_webview",
        );
        expect(classifyWebViewNavigation("about:blank", baseUrl)).toBe("allow_in_webview");
        expect(classifyWebViewNavigation(`https://external-${slug}.example.net/`, baseUrl)).toBe(
          "open_external",
        );
      }),
      FC_OPTS,
    );
  });

  test("buildMobileEditorBootstrapScript parses cleanly in node:vm, never leaks tokens, and never overrides window.fetch", () => {
    const adversarialStringArb = fc.oneof(
      fc.string({ maxLength: 80 }),
      fc.constantFrom(
        "</script><script>alert(1)</script>",
        "</SCRIPT>",
        "<!-- comment -->",
        "\"'; window.pwned = true; //",
        "line1\nline2\r\nline3\u2028sep\u2029para",
        "\\\\\"'`${1+1}`",
      ),
    );

    fc.assert(
      fc.property(
        adversarialStringArb,
        fc.option(adversarialStringArb, { nil: null }),
        (platform, locale) => {
          const scriptSource = buildMobileEditorBootstrapScript({
            platform,
            locale,
          });

          // Must never allow closing an inline <script> tag, inject auth tokens, or hijack fetch
          expect(/<\/script/i.test(scriptSource)).toBe(false);
          expect(scriptSource).not.toContain("inkade:auth-token");
          expect(scriptSource).not.toContain("window.fetch");
          expect(scriptSource).not.toContain("__INKADE_MOBILE_BRIDGE__");
          expect(scriptSource).not.toContain("__INKADE_MOBILE_SHELL__");

          // Must compile and execute cleanly in a fresh VM sandbox without syntax/runtime errors
          const compiled = new vm.Script(scriptSource);
          const storage = new Map<string, string>();
          const dataset: Record<string, string> = {};
          const originalFetch = () => Promise.resolve(new Response("ok"));
          const sandboxWindow: Record<string, unknown> = {
            fetch: originalFetch,
            localStorage: {
              setItem: (k: string, v: string) => storage.set(k, v),
              removeItem: (k: string) => storage.delete(k),
            },
          };
          const ctx = vm.createContext({
            window: sandboxWindow,
            document: { documentElement: { dataset } },
          });

          const result: unknown = compiled.runInContext(ctx);
          expect(result).toBe(true);

          expect(dataset.mobileEditor).toBe("true");
          expect(dataset.mobilePlatform).toBe(platform);
          expect(sandboxWindow.fetch).toBe(originalFetch);
          expect(sandboxWindow.__INKADE_MOBILE_BRIDGE__).toBeUndefined();
          expect(sandboxWindow.__INKADE_MOBILE_SHELL__).toBeUndefined();
          expect(storage.has("inkade:auth-token")).toBe(false);

          if (locale) {
            expect(storage.get("inkade:locale")).toBe(locale);
          } else {
            expect(storage.has("inkade:locale")).toBe(false);
          }
        },
      ),
      FC_OPTS,
    );
  });
});
