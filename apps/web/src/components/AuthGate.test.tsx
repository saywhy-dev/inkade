import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { InkadeApiError } from "@inkade/sdk";
import { act } from "react";
import {
  EMBED_SESSION_ID_KEY,
  EMBED_SESSION_TOKEN_KEY,
  getStoredBearerToken,
  resetInkadeClient,
  setStoredBearerToken,
  TOKEN_STORAGE_KEY,
} from "../lib/api.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../test-utils/render-with-app.tsx";
import { PANE_WIDTH_BOUNDS } from "../features/shell/workspace-commands.ts";
import { AuthGate } from "./AuthGate.tsx";
import { readAuthSkeletonChrome } from "./auth/AuthLoadingSkeleton.tsx";

function setNativeInputValue(input: HTMLInputElement, nextValue: string): void {
  const win = input.ownerDocument.defaultView ?? window;
  const descriptor = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, nextValue);
  input.dispatchEvent(new win.Event("input", { bubbles: true }));
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
}

describe("AuthGate embed ticket race, 401 token cleanup, and first-run setup", () => {
  let harness: WebDomHarness | null = null;
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    setStoredBearerToken(null);
    resetInkadeClient();
    harness?.cleanup();
    harness = null;
  });

  it("does not persist embed access token or session id when unmounted before embedTicket exchange resolves", async () => {
    harness = installWebDomHarness({
      url: "http://localhost/?embed=1&embedTicket=tkt_race_123",
      locale: "en-US",
    });

    let resolveTicket!: (res: Response) => void;
    const ticketFetchPromise = new Promise<Response>((resolve) => {
      resolveTicket = resolve;
    });
    let exchangeCalled = false;

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/embed-ticket/exchange")) {
        exchangeCalled = true;
        return ticketFetchPromise;
      }
      return Promise.resolve(
        new Response(JSON.stringify({ initialized: true, authMode: "better-auth" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }) as typeof fetch;
    resetInkadeClient();

    const client = createTestInkadeClient(() =>
      Promise.resolve(
        new Response(JSON.stringify({ initialized: true, authMode: "better-auth" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    const handle = await renderWithApp(
      <AuthGate>
        <div data-testid="app-body">App Ready</div>
      </AuthGate>,
      { container: harness.container, client, queryClient: createTestQueryClient() },
    );

    let unmounted = false;
    try {
      await waitForCondition(() => exchangeCalled, { label: "embed ticket exchange started" });

      // Unmount BEFORE the exchange response comes back
      await handle.unmount();
      unmounted = true;

      resolveTicket(
        new Response(
          JSON.stringify({
            accessToken: "ink_emb_leaked_token",
            embedSessionId: "esid_leaked",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      await new Promise((r) => setTimeout(r, 15));

      expect(window.sessionStorage.getItem(EMBED_SESSION_TOKEN_KEY)).toBeNull();
      expect(window.sessionStorage.getItem(EMBED_SESSION_ID_KEY)).toBeNull();
      expect(getStoredBearerToken()).toBeUndefined();
    } finally {
      if (!unmounted) {
        await handle.unmount();
      }
    }
  });

  it("clears localStorage bearer token when token sign-in fails with 401", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Invalid bearer token" } }),
            { status: 401, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ initialized: true, authMode: "better-auth" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }) as typeof fetch;
    resetInkadeClient();

    const client = createTestInkadeClient();
    client.bootstrap.status = () =>
      Promise.resolve({
        initialized: true,
        authMode: "better-auth",
        allowSignup: false,
      } as never);
    client.auth.whoami = () =>
      Promise.reject(new InkadeApiError(401, "UNAUTHORIZED", "Not authenticated"));

    const handle = await renderWithApp(
      <AuthGate>
        <div data-testid="app-body">App Ready</div>
      </AuthGate>,
      { container: harness.container, client, queryClient: createTestQueryClient() },
    );

    try {
      // Wait for sign-in tabs to render and switch to the Token tab
      const tokenTab = await waitForCondition(
        () =>
          Array.from(harness!.container.querySelectorAll<HTMLElement>('[role="tab"]')).find((el) =>
            /token/i.test(el.textContent ?? ""),
          ),
        { label: "token sign-in tab" },
      );

      await act(async () => {
        tokenTab.click();
        await Promise.resolve();
      });

      const tokenInput = await waitForCondition(
        () => harness!.container.querySelector<HTMLInputElement>('input[placeholder="ink_..."]'),
        { label: "bearer token input" },
      );

      await act(async () => {
        setNativeInputValue(tokenInput, "ink_invalid_401_token");
        await Promise.resolve();
      });

      const submitBtn = harness.container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      await act(async () => {
        submitBtn.click();
        await Promise.resolve();
      });

      await waitForCondition(
        () => harness!.container.textContent?.includes("Invalid bearer token") ?? false,
        { label: "401 token error shown" },
      );

      expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
      expect(getStoredBearerToken()).toBeUndefined();
    } finally {
      await handle.unmount();
    }
  });

  it("renders FirstRunSetupView when bootstrap reports initialized: false (needsSetup)", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const client = createTestInkadeClient();
    client.bootstrap.status = () =>
      Promise.resolve({
        initialized: false,
        authMode: "better-auth",
        allowSignup: true,
      } as never);

    const handle = await renderWithApp(
      <AuthGate>
        <div data-testid="app-body">Should Not Render Yet</div>
      </AuthGate>,
      { container: harness.container, client, queryClient: createTestQueryClient() },
    );

    try {
      await waitForCondition(
        () =>
          harness!.container.querySelector<HTMLInputElement>('input[type="email"]') !== null &&
          harness!.container.querySelector<HTMLInputElement>('input[type="password"]') !== null,
        { label: "first-run owner setup form rendered" },
      );

      expect(harness.container.querySelector('[data-testid="app-body"]')).toBeNull();
      // First-run setup has owner name + email + password and NO sign-in/token tablist
      expect(harness.container.querySelector('[role="tablist"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("uses unified PANE_WIDTH_BOUNDS.sidebar defaultWidth for AuthLoadingSkeleton", () => {
    const chrome = readAuthSkeletonChrome();
    expect(chrome.sidebarWidth).toBe(PANE_WIDTH_BOUNDS.sidebar.defaultWidth);
    expect(chrome.sidebarWidth).toBe(244);
  });
});
