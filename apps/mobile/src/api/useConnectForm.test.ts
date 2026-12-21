import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { asUserId, asWorkspaceId } from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import React, { act } from "react";
import {
  createRoot,
  flushMicrotasks,
  installMobileJsdomSession,
} from "../test-utils/rn-dom-queries.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";

let extractClipboardServerUrl: typeof import("./useConnectForm.ts")["extractClipboardServerUrl"];
let useConnectForm: typeof import("./useConnectForm.ts")["useConnectForm"];

beforeAll(async () => {
  await ensureRnModuleMocks();
  initInkadeI18n("en-US");
  ({ extractClipboardServerUrl, useConnectForm } = await import("./useConnectForm.ts"));
});

describe("extractClipboardServerUrl", () => {
  test("normalizes valid http(s) clipboard URLs", () => {
    expect(
      extractClipboardServerUrl("https://notes.example.com///", "http://127.0.0.1:3456"),
    ).toBe("https://notes.example.com");
    expect(
      extractClipboardServerUrl("  http://192.168.1.20:3456/  ", "http://127.0.0.1:3456"),
    ).toBe("http://192.168.1.20:3456");
    expect(
      extractClipboardServerUrl("https://notes.example.com/sub/", "http://127.0.0.1:3456"),
    ).toBe("https://notes.example.com/sub");
  });

  test("extracts the first http(s) URL embedded in clipboard text", () => {
    expect(
      extractClipboardServerUrl(
        "Inkade server: https://notes.example.com/app/.",
        "http://127.0.0.1:3456",
      ),
    ).toBe("https://notes.example.com/app");
  });

  test("rejects non-http(s) and invalid clipboard text", () => {
    const current = "http://127.0.0.1:3456";
    for (const raw of [
      "",
      "   ",
      "not a url",
      "ftp://notes.example.com",
      "javascript:alert(1)",
      "mailto:ops@example.com",
      "https://",
      "http://[invalid",
      "https://notes.example.com:99999",
      "://missing-scheme",
    ]) {
      expect(extractClipboardServerUrl(raw, current)).toBeNull();
    }
  });

  test("rejects URLs identical to currentServerUrl after normalization", () => {
    expect(
      extractClipboardServerUrl("https://notes.example.com/", "https://notes.example.com"),
    ).toBeNull();
    expect(
      extractClipboardServerUrl("HTTPS://Notes.Example.com///", "https://notes.example.com"),
    ).toBeNull();
    expect(
      extractClipboardServerUrl("https://notes.example.com/sub/", "https://notes.example.com/sub"),
    ).toBeNull();
    expect(
      extractClipboardServerUrl("http://127.0.0.1:3456", "http://127.0.0.1:3456/"),
    ).toBeNull();
  });

  test("keeps URLs that differ from currentServerUrl by path or host", () => {
    expect(
      extractClipboardServerUrl("https://notes.example.com/other", "https://notes.example.com"),
    ).toBe("https://notes.example.com/other");
    expect(
      extractClipboardServerUrl("https://notes.example.com", "https://other.example.com"),
    ).toBe("https://notes.example.com");
    expect(extractClipboardServerUrl("https://notes.example.com", "")).toBe(
      "https://notes.example.com",
    );
  });

  test("handleConnect aborts without saving credentials when loadCredentials rejects", async () => {
    const cleanupDom = installMobileJsdomSession();
    const credentialsMod = await import("../storage/credentials.ts");
    const saveSpy = spyOn(credentialsMod, "saveCredentials").mockResolvedValue();
    const loadSpy = spyOn(credentialsMod, "loadCredentials").mockImplementation(() =>
      Promise.reject(new Error("Keychain read fault")),
    );
    const prevFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith("/api/v1/health")) {
          return Promise.resolve(
            new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaceId: asWorkspaceId("ws_conn"),
              serverInstanceId: "srv_conn",
              principalKind: "user",
              tokenId: null,
              tokenName: "Owner",
              userId: asUserId("usr_conn"),
              scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
              visibleSpaces: [],
              effectiveSummary: {
                permission: "admin",
                allowedSpaceIds: "*",
                includeDescendants: true,
                tagAllowlist: null,
                allowedEntityTypes: null,
                allowedTrustTiers: null,
                denyHardDelete: false,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      },
      { preconnect: prevFetch.preconnect },
    );
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };

    let latestHook!: ReturnType<typeof useConnectForm>;
    function Harness() {
      latestHook = useConnectForm();
      return null;
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          React.createElement(InkadeI18nProvider, null, React.createElement(Harness)),
        );
        await flushMicrotasks();
      });
      await act(async () => {
        latestHook.setField("serverUrl", "https://reconnect.inkade.test");
        latestHook.setField("authMode", "local-auto");
        await flushMicrotasks();
      });
      await act(async () => {
        await latestHook.handleConnect();
        await flushMicrotasks();
      });
      expect(saveSpy).not.toHaveBeenCalled();
      expect(latestHook.form.localError).toContain("Connection failed");
      expect(
        warnings.some((entry) =>
          String(entry[0]).includes("aborting to avoid blind overwrite"),
        ),
      ).toBe(true);
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
      console.warn = origWarn;
      loadSpy.mockRestore();
      saveSpy.mockRestore();
      globalThis.fetch = prevFetch;
      cleanupDom.restore();
    }
  });
});
