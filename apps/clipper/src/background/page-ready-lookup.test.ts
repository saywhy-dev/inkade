import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { saveClipperSettingsForTests as saveClipperSettings } from "../test-helpers/seed-connection.ts";
import { initInkadeI18n } from "@inkade/i18n";

import { jsonResponse } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { handlePageReady } from "./handlers/page-and-pairing.ts";

describe("@inkade/clipper automatic page lookup privacy", () => {
  let webExt: InstalledWebExtMock;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    initInkadeI18n("zh-CN");
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve(undefined),
      tabsSendMessage: () => Promise.resolve(undefined),
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    webExt.restore();
    initInkadeI18n("zh-CN");
  });

  test("S11-F03: no automatic lookup happens while highlight auto-restore is off", async () => {
    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      token: "tok_privacy_off",
      autoRestoreHighlights: false,
      showFloatingToolbar: true,
    });
    const requested: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL) => {
      requested.push(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      return Promise.resolve(jsonResponse({ found: false, document: null, comments: [] }));
    }) as unknown as typeof globalThis.fetch;

    await handlePageReady(23, "https://example.com/toolbar-only?token=SECRET#frag");

    // The floating toolbar is still injected, but the visited URL never leaves the browser.
    expect(requested).toHaveLength(0);
    expect(webExt.executedScripts).toContainEqual({
      target: { tabId: 23 },
      files: ["content-page-ui.js"],
    });
  });

  test("S11-F03: pageReady lookups strip URL fragments and sensitive query params before contacting the server", async () => {
    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      token: "tok_privacy",
      autoRestoreHighlights: true,
      showFloatingToolbar: false,
    });
    const requested: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL) => {
      requested.push(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      return Promise.resolve(jsonResponse({ found: false, document: null, comments: [] }));
    }) as unknown as typeof globalThis.fetch;

    await handlePageReady(
      31,
      "https://example.com/reset?token=SECRET&code=oauth_code&page=2#access_token=frag",
    );

    expect(requested).toHaveLength(1);
    const lookupUrl = new URL(requested[0]!);
    const redacted = new URL(lookupUrl.searchParams.get("url") ?? "");
    expect(redacted.searchParams.get("token")).toBeNull();
    expect(redacted.searchParams.get("code")).toBeNull();
    // Non-sensitive query state survives so the lookup still matches the page.
    expect(redacted.searchParams.get("page")).toBe("2");
    expect(redacted.hash).toBe("");
    expect(requested[0]).not.toContain("SECRET");
    expect(requested[0]).not.toContain("oauth_code");
    expect(requested[0]).not.toContain("access_token");
  });
});
