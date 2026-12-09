import { describe, expect, test } from "bun:test";
import { classifyWebViewNavigation } from "../shell/web-shell-bridge.ts";
import { resolveMobileExternalLaunchUrl } from "./editor-external-link-policy.ts";

const BUNDLED_ORIGIN = "https://appassets.androidplatform.net";

// Mirrors the WebView `onShouldStartLoadWithRequest` policy the editor host applies before
// `resolveMobileExternalLaunchUrl` decides whether `Linking.openURL` may run.
function resolveWebViewLaunch(requestUrl: string): string | null {
  const policy = classifyWebViewNavigation(requestUrl, BUNDLED_ORIGIN, {
    bundledOrigin: BUNDLED_ORIGIN,
  });
  if (policy === "allow_in_webview") return null;
  if (policy !== "open_external") return null;
  return resolveMobileExternalLaunchUrl(requestUrl);
}

describe("mobile WebView open_external policy (S12-P2-4)", () => {
  test("allows ordinary http(s) links", () => {
    expect(resolveMobileExternalLaunchUrl("https://inkade.app/docs?x=1")).toBe(
      "https://inkade.app/docs?x=1",
    );
    expect(resolveMobileExternalLaunchUrl("  http://example.com/a  ")).toBe(
      "http://example.com/a",
    );
    expect(resolveWebViewLaunch("https://example.com/article")).toBe("https://example.com/article");
  });

  test("allows explicitly safe mailto/tel targets", () => {
    expect(resolveMobileExternalLaunchUrl("mailto:hello@inkade.app")).toBe("mailto:hello@inkade.app");
    expect(resolveMobileExternalLaunchUrl("tel:+8613800138000")).toBe("tel:+8613800138000");
    expect(resolveWebViewLaunch("mailto:hello@inkade.app")).toBe("mailto:hello@inkade.app");
  });

  test("rejects OS/app schemes that previously reached Linking.openURL", () => {
    const blocked = [
      "intent://scan/#Intent;scheme=zxing;end",
      "content://com.android.providers.media.documents/document/image%3A1",
      "inkade://doc/doc_1",
      "market://details?id=com.example.app",
      "file:///data/local/tmp/evil.html",
      "javascript:alert(1)",
      "data:text/html,<h1>x</h1>",
      "vbscript:msgbox(1)",
    ];

    for (const url of blocked) {
      expect(resolveMobileExternalLaunchUrl(url)).toBeNull();
      expect(resolveWebViewLaunch(url)).toBeNull();
    }
  });

  test("rejects empty, whitespace-smuggling, and script-y mailto bodies", () => {
    expect(resolveMobileExternalLaunchUrl("")).toBeNull();
    expect(resolveMobileExternalLaunchUrl("   ")).toBeNull();
    expect(resolveMobileExternalLaunchUrl("mailto:")).toBeNull();
    expect(resolveMobileExternalLaunchUrl("tel:   ")).toBeNull();
    expect(resolveMobileExternalLaunchUrl("mailto:hello@inkade.app\njavascript:alert(1)")).toBeNull();
    expect(resolveMobileExternalLaunchUrl("tel:+1 380 0138")).toBeNull();
  });
});
